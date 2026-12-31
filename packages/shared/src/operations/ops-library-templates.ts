import { SlatesDesktopClient } from '../clients/desktop.js'
import { resolveAssetRefs } from './asset-refs.js'
import { desktopModelId } from './image-keys.js'
import { oldViewOf } from './old-names.js'
import { ASSET_UUID_ONLY, localFile, MEDIA_EXTENSIONS, ok, okWith, type Operation, type OperationResult, type ProjectRow, requireProjectIds, SHOT_PROJECT_DESCRIBE, STYLE_DESCRIBE, TEMPLATE_EXTENSIONS, UUID_RE } from './op-contract.js'
import { shotReader, type ShotSummary } from './shot-helpers.js'
import { WINNING_ADS } from './timeline-inputs.js'
import { z } from 'zod/v3'

async function requireLibraryRefs(desktop: SlatesDesktopClient, projectId: string | undefined, itemIds: string[], categoryIds: string[] = []): Promise<void> {
  if (!projectId || !(itemIds.length || categoryIds.length)) return
  const { items, categories } = await desktop.get<{ items: ProjectRow[]; categories: ProjectRow[] }>('/agent/library', { projectId })
  if (itemIds.length) requireProjectIds(projectId, 'Library item', itemIds, items)
  if (categoryIds.length) requireProjectIds(projectId, 'Library category', categoryIds, categories)
}

export const listLibrary: Operation<{ projectId: string }> = {
  id: 'slates_list_library',
  description:
    "List a project's Library: its categories (user-named; each is kind 'thing' = used as @name in prompts, or 'look' = used as #name) and every saved reference in them. Each item carries `mention` — exactly what to type in a prompt to attach it (a bare name is prose and attaches nothing) — plus its image, source and voice asset ids.",
  input: z.object({ projectId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('library', 'the Library')
    // The app owns the category filters and the original row shapes (identityAssetId, referenceAssetId, ...).
    const view = oldViewOf(input)
    const route = view === 'character' ? '/agent/characters' : view === 'environment' ? '/agent/environments' : view === 'style' ? '/agent/styles' : '/agent/library'
    return ok(await ctx.desktop().get(route, { projectId: input.projectId }))
  },
}

export const createLibraryItem: Operation<{
  projectId: string
  categoryId: string
  name: string
  description?: string
  style?: string
  imageAssetId?: string
}> = {
  id: 'slates_create_library_item',
  description:
    'Save a reference to the Library: a person, a location, a product, a prop, a look. Names share ONE namespace per sigil: a name whose handle is already taken comes back suffixed ("Candle 2"), so read `mention` from the result instead of assuming it. Pass imageAssetId (UUID or badge code) to bind its picture in the same call.',
  input: z.object({
    projectId: z.string().uuid(),
    categoryId: z.union([z.enum(['characters', 'locations', 'looks']), z.string().uuid()]).describe("'characters', 'locations' or 'looks' files it in the project's own category of that kind, made when missing. For any other category, its id from slates_list_library."),
    name: z.string().min(1).max(120),
    description: z.string().optional(),
    style: z.string().max(200).optional().describe(STYLE_DESCRIBE('Read by the tools that make its pictures. Omitted, they keep the medium of the picture they start from.')),
    imageAssetId: z.string().min(1).optional().describe('The one image a mention attaches. UUID or badge code ("IMG-A8").'),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('library', 'the Library')
    const desktop = ctx.desktop()
    const { imageAssetId, categoryId, ...body } = input
    // Resolved BEFORE the create, so an unknown code fails without leaving an
    // item behind.
    const resolved = imageAssetId ? await resolveAssetRefs(ctx, input.projectId, [imageAssetId]) : null
    const image = imageAssetId && resolved ? { imageAssetId: resolved.id(imageAssetId) } : {}
    // The app finds or makes the category behind these three. The look one takes no style, and none of them answers with the mention.
    const made = categoryId === 'characters' ? (await desktop.post<{ character: { id: string } }>('/agent/characters', body)).character
      : categoryId === 'locations' ? (await desktop.post<{ environment: { id: string } }>('/agent/environments', body)).environment
        : categoryId === 'looks' ? (await desktop.post<{ style: { id: string } }>('/agent/styles', body)).style
          : null
    if (made) {
      const view = oldViewOf(input)
      if (view) return imageAssetId ? updateTypedItem(desktop, view, made.id, image) : ok({ [view]: made })
      return ok(await desktop.post('/agent/library/items/update', { id: made.id, data: { ...(input.style ? { style: input.style } : {}), ...image } }))
    }
    await requireLibraryRefs(desktop, input.projectId, [], [categoryId])
    const created = await desktop.post<{ item: { id: string } }>('/agent/library/items', { ...body, categoryId })
    if (!imageAssetId) return ok(created)
    return ok(await desktop.post('/agent/library/items/update', { id: created.item.id, data: image }))
  },
}

// These routes check the kind at the write itself, even with no open project,
// and return the same typed row as the old list.
async function updateTypedItem(desktop: SlatesDesktopClient, view: ReturnType<typeof oldViewOf>, id: string, change: {
  name?: string; description?: string; style?: string; imageAssetId?: string | null; sheetAssetId?: null; voiceAssetId?: string | null
}): Promise<OperationResult> {
  const { name, description, style, imageAssetId, sheetAssetId, voiceAssetId } = change
  if (view === 'style') return ok(await desktop.post('/agent/styles/update', { id, data: { name, description, imageAssetId } }))
  if (view === 'environment') return ok(await desktop.post('/agent/environments/update', { id, data: { name, description, style, referenceAssetId: imageAssetId } }))
  if (view !== 'character') throw new Error('Unknown Library item kind.')
  return ok(await desktop.post('/agent/characters/update', {
    id, data: { name, description, style, identityAssetId: imageAssetId, expressionAssetId: sheetAssetId, voiceAssetId },
  }))
}

export const updateLibraryItem: Operation<{
  projectId?: string
  itemId: string
  name?: string
  description?: string
  style?: string
  categoryId?: string
  retagShots?: boolean
  imageAssetId?: string | null
  sheetAssetId?: null
  voiceAssetId?: string | null
  extraAssetIds?: string[]
  palette?: string[]
}> = {
  id: 'slates_update_library_item',
  description:
    "Update a Library item: rename it, move it to another category (categoryId), bind its picture (imageAssetId) or its voice (voiceAssetId, an audio asset; a thing in a location category composes as an environment and carries none). null clears an asset; the asset itself stays. Moving between a 'thing' and a 'look' category flips the sigil (@ ↔ #), and moving a thing into or out of a 'location'-template category changes what it composes as. A rename changes its handle. In every case each saved Shot that mentions the item is rewritten to match (the mention in its prompt, and its mention id), and the result's `move` reports `shotsMentioning`, `shotsRetagged` and the old and new `mention`: tell the user what changed. Pass retagShots:false to leave Shots alone; they then show the item as missing until it is mentioned again. Moving it back, or renaming it back, undoes the rewrite. extraAssetIds sets the item's extra pictures (the whole ordered list; [] clears; a mention still sends only its picture) and palette its colours (up to six; [] clears; shown and read, never sent to a model).",
  input: z.object({
    projectId: z.string().uuid().optional().describe("The item's project, which asset codes are read in. Defaults to the open project."),
    itemId: z.string().uuid(),
    name: z.string().min(1).max(120).optional(),
    description: z.string().optional(),
    style: z.string().max(200).optional().describe(STYLE_DESCRIBE('Omit to keep the stored one.')),
    categoryId: z.string().uuid().optional(),
    retagShots: z.boolean().optional().describe('Only with categoryId or name. Default true: Shots that mention the item follow a move or a rename that changes how it is mentioned.'),
    imageAssetId: z.string().min(1).nullable().optional().describe('UUID or badge code; null clears.'),
    sheetAssetId: z.null().optional().describe("null drops a character's expression sheet: pass it when the new picture is of a different face, or to leave the character with no picture at all."),
    voiceAssetId: z.string().min(1).nullable().optional().describe('An AUDIO asset, UUID or badge code; null detaches.'),
    extraAssetIds: z.array(z.string().min(1)).max(24).optional().describe('More pictures of it, in order: UUIDs or badge codes of pictures in this project. [] clears.'),
    palette: z.array(z.string().min(1)).max(6).optional().describe('Its colours: #rrggbb, #rgb or rgb(r, g, b). [] clears.'),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('library', 'the Library')
    if (input.extraAssetIds !== undefined || input.palette !== undefined) {
      await ctx.desktop().requireCapability('product-intake', "a Library item's extra pictures and colours")
    }
    const { projectId: _project, itemId: _item, retagShots: _retag, ...change } = input
    if (Object.values(change).every((value) => value === undefined)) throw new Error('Nothing to change: give a field to update.')
    await requireLibraryRefs(ctx.desktop(), input.projectId, [input.itemId], input.categoryId ? [input.categoryId] : [])
    // With a project named, every asset is one of its own. With none only a code needs the list, and the app checks that an id belongs to the item's project.
    const refs = [input.imageAssetId, input.voiceAssetId, ...(input.extraAssetIds ?? [])].filter((r): r is string => typeof r === 'string')
    const resolved = await resolveAssetRefs(ctx, input.projectId, input.projectId ? refs : refs.filter((r) => !UUID_RE.test(r.trim())))
    const assetId = (ref: string): string => resolved.get(ref)?.id ?? ref.trim()
    const asset = (ref: string | null | undefined): string | null | undefined => (typeof ref === 'string' ? assetId(ref) : ref)
    const view = oldViewOf(input)
    if (view) {
      if (input.categoryId || input.retagShots !== undefined || input.extraAssetIds || input.palette ||
          (view !== 'character' && (input.sheetAssetId !== undefined || input.voiceAssetId !== undefined)) ||
          (view === 'style' && input.style !== undefined)) throw new Error('Use slates_update_library_item for those fields.')
      return updateTypedItem(ctx.desktop(), view, input.itemId, { ...change, imageAssetId: asset(input.imageAssetId), voiceAssetId: asset(input.voiceAssetId) })
    }
    return ok(
      await ctx.desktop().post('/agent/library/items/update', {
        id: input.itemId,
        retagShots: input.retagShots,
        data: {
          name: input.name,
          description: input.description,
          style: input.style,
          categoryId: input.categoryId,
          // Sent only when given: the route treats presence as intent, and an
          // explicit null is the clear.
          ...(input.imageAssetId !== undefined ? { imageAssetId: asset(input.imageAssetId) } : {}),
          ...(input.sheetAssetId !== undefined ? { sheetAssetId: input.sheetAssetId } : {}),
          ...(input.voiceAssetId !== undefined ? { voiceAssetId: asset(input.voiceAssetId) } : {}),
          ...(input.extraAssetIds !== undefined ? { extraAssetIds: input.extraAssetIds.map(assetId) } : {}),
          ...(input.palette !== undefined ? { palette: input.palette } : {}),
        },
      })
    )
  },
}

export const deleteLibraryItem: Operation<{ itemId: string; kind?: 'thing' | 'look' }> = {
  id: 'slates_delete_library_item',
  description: 'Delete a Library item. Saved Shots that mention it stop attaching it, so tell the user how many. Its images and voice clip stay in the project as ordinary assets.',
  input: z.object({
    itemId: z.string().uuid(),
    kind: z.enum(['thing', 'look']).optional().describe('Delete it only if it is this kind.'),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('library', 'the Library')
    // The app checks the kind as it deletes on the first two, and takes any kind on the last.
    const named = { id: input.itemId }
    if (input.kind === 'look') return ok(await ctx.desktop().post('/agent/styles/delete', named))
    if (input.kind === 'thing') return ok(await ctx.desktop().post('/agent/characters/delete', named))
    return ok(await ctx.desktop().post('/agent/library/items/delete', named))
  },
}

export const manageLibraryCategory: Operation<{
  action: 'create' | 'rename' | 'set-behaviour' | 'reorder' | 'delete'
  projectId?: string
  categoryId?: string
  name?: string
  kind?: 'thing' | 'look'
  template?: 'person' | 'location' | null
  retagShots?: boolean
  orderedIds?: string[]
}> = {
  id: 'slates_manage_library_category',
  description:
    "Create, rename, change what it is (set-behaviour), reorder or delete a Library category. Categories are the USER's labels (\"Products\", \"Mascots\"); never invent ones they did not ask for. create: projectId + name + kind ('thing' = used as @name in prompts, 'look' = used as #name), optional template ('person' | 'location'; the app asks \"Is this a subject, a place, or a look?\" — a 'location' category's things compose as environments and carry no voice; every other thing composes as a character). set-behaviour: categoryId + kind + template (null for no template); retagShots defaults to true and rewrites affected shot mentions to match. The result reports affected items and rewritten shots. rename: categoryId + name. reorder: projectId + orderedIds (every category id, in the new order). delete: categoryId — refused while the category holds items.",
  input: z.object({
    action: z.enum(['create', 'rename', 'set-behaviour', 'reorder', 'delete']),
    projectId: z.string().uuid().optional(),
    categoryId: z.string().uuid().optional(),
    name: z.string().min(1).max(40).optional().describe("Up to 40 characters, as the app's name field."),
    kind: z.enum(['thing', 'look']).optional(),
    template: z.enum(['person', 'location']).nullable().optional(),
    retagShots: z.boolean().optional(),
    orderedIds: z.array(z.string().uuid()).optional(),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('library', 'the Library')
    await requireLibraryRefs(ctx.desktop(), input.projectId, [], input.action === 'reorder' ? input.orderedIds : input.categoryId ? [input.categoryId] : [])
    switch (input.action) {
      case 'create':
        return ok(await ctx.desktop().post('/agent/library/categories', { projectId: input.projectId, name: input.name, kind: input.kind, template: input.template }))
      case 'set-behaviour':
        if (!input.categoryId || !input.kind || input.template === undefined) throw new Error('set-behaviour requires categoryId, kind and template (null for none)')
        return ok(await ctx.desktop().post('/agent/library/categories/update', { id: input.categoryId, kind: input.kind, template: input.template, retagShots: input.retagShots }))
      case 'reorder':
        return ok(await ctx.desktop().post('/agent/library/categories/update', { projectId: input.projectId, orderedIds: input.orderedIds }))
      case 'delete':
        return ok(await ctx.desktop().post('/agent/library/categories/delete', { id: input.categoryId }))
      default:
        return ok(await ctx.desktop().post('/agent/library/categories/update', { id: input.categoryId, name: input.name }))
    }
  },
}

export const copyLibraryItemToProject: Operation<{ itemId: string; targetProjectId: string }> = {
  id: 'slates_copy_library_item_to_project',
  description:
    "Copy a Library item into another project: the item AND duplicates of its picture, source and voice, filed in the target's category of the same name (made when missing). The original is untouched. Use this to reuse a character or product across projects; use slates_move_entity_to_project to take it out of this one instead.",
  input: z.object({ itemId: z.string().uuid(), targetProjectId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('library', 'the Library')
    return ok(await ctx.desktop().post('/agent/library/items/copy-to-project', { id: input.itemId, targetProjectId: input.targetProjectId }))
  },
}

// ── Templates ───────────────────────────────────────────────────────────
// A `.slatestemplate` file is a portable storyboard, scene or single Shot: the
// recipes, their script words, their references and the Library items they
// mention. It holds no takes, and importing one generates and spends nothing.

export const getTemplate: Operation<{ path?: string }> = {
  id: 'slates_get_template',
  description:
    "Read a Slates template file without changing anything. With `path`: what it holds (scenes, shots, library items, the models its shots are set to) and its SWAP SLOTS — every Library item (`item:i1`, labelled with its mention, e.g. @candle, with `extras` (its count of extra pictures) and `palette`) and every directly attached reference (`asset:a3`, with its roles) that slates_import_template can point at one of the project's own assets instead. Without `path`: the templates in the user's templates folder, plus any starter templates the app ships.",
  input: z.object({ path: localFile('path', TEMPLATE_EXTENSIONS).optional().describe('Absolute path of a .slatestemplate file. Omit to list saved templates.') }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('templates', 'templates')
    if (!input.path) return ok(await ctx.desktop().get('/agent/templates'))
    return ok(await ctx.desktop().get('/agent/templates/inspect', { path: input.path }))
  },
}

export const exportTemplate: Operation<{
  projectId: string
  path: string
  storyboardId?: string
  sceneId?: string
  shotId?: string
  name?: string
  description?: string
}> = {
  id: 'slates_export_template',
  description:
    "Save a board, a scene or one Shot as a template file someone else can start from. Give exactly one of storyboardId, sceneId or shotId. The file carries each Shot's full recipe (prompt, model, settings, reference roles, script words) plus the reference files and the Library items the Shots mention, each with its picture, extra pictures and colours; it carries no takes. The project is untouched. A file saved outside the user's templates folder is not in the template list (slates_get_template without path); the user opens it with Open a file. Returns the path, the counts and a warning for any reference whose file is missing.",
  input: z.object({
    projectId: z.string().uuid(),
    path: localFile('path', TEMPLATE_EXTENSIONS).describe('Absolute path to write, ending in .slatestemplate. Its folder is created if needed.'),
    storyboardId: z.string().uuid().optional(),
    sceneId: z.string().uuid().optional(),
    shotId: z.string().min(1).optional().describe('A Shot id or code (SHOT-A3).'),
    name: z.string().optional().describe("The template's name. Defaults to the board's, scene's or Shot's."),
    description: z.string().optional(),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('templates', 'templates')
    const named = [input.storyboardId, input.sceneId, input.shotId].filter(Boolean).length
    if (named !== 1) throw new Error('Give exactly one of storyboardId, sceneId or shotId.')
    return ok(await ctx.desktop().post('/agent/templates/export', input))
  },
}

export const importTemplate: Operation<{
  projectId: string
  path: string
  sceneIndices?: number[]
  storyboardId?: string
  sceneId?: string
  swaps?: Record<string, string>
  useTemplateCategories?: boolean
}> = {
  id: 'slates_import_template',
  description:
    "Add a template to a project. A board template becomes a new board; a scene template becomes a new scene of `storyboardId` (default: the most recently edited board); a single-Shot template is filed like any new Shot (into `sceneId` when given, else the last scene of `storyboardId` or of the most recently edited board). Its reference files become new assets of this project and its Library items are created here (a taken name is suffixed and the imported prompts are rewritten to match; see `renamed`). `swaps` maps a slot key from slates_get_template to an asset of THIS project (id or code) of the slot's type: the item takes that picture, or every Shot that attached the template's reference attaches it instead, and the template's own file for that slot is not imported. Generates nothing and spends nothing: price and fire the returned shotIds with slates_generate_from_shots, after the user approves the prices.",
  input: z.object({
    projectId: z.string().uuid(),
    path: localFile('path', TEMPLATE_EXTENSIONS).describe('Absolute path of the .slatestemplate file.'),
    sceneIndices: z.array(z.number().int().min(0)).min(1).optional().describe('Import only these scene indices from the inspected parts, preserving their order. Omit for the whole template.'),
    storyboardId: z.string().uuid().optional(),
    sceneId: z.string().uuid().optional(),
    swaps: z.record(z.string().min(1)).optional().describe('{ "item:i1": "IMG-A12", "asset:a3": "<asset id>" }. An item swap also leaves out the template\'s extra pictures and colours for it.'),
    useTemplateCategories: z
      .boolean()
      .optional()
      .describe("Remove the project's untouched default Library categories the template does not use. Only acts on a project whose Library is empty; defaults to true on a project with no board."),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('templates', 'templates')
    const swaps: Record<string, string> = {}
    if (input.swaps) {
      const resolved = await resolveAssetRefs(ctx, input.projectId, Object.values(input.swaps))
      for (const [slot, ref] of Object.entries(input.swaps)) swaps[slot] = resolved.get(ref)?.id ?? ref
    }
    return ok(await ctx.desktop().post('/agent/templates/import', { ...input, swaps }))
  },
}

// ── Start from a reference ad ───────────────────────────────────────────
// A finished ad becomes an ordinary board: one Shot per cut, each postered with
// its keyframe, the heard words on the Script page. Local and free, and the
// board generates nothing. Read and write are two tools so a host can
// auto-approve the read (mcp-server-design § Annotations).

export const getReferenceBreakdown: Operation<{ projectId: string; assetId: string }> = {
  id: 'slates_get_reference_breakdown',
  description:
    "Read a reference ad's cuts and words without changing anything: each cut's start, end and seconds, the words heard in it, and the reference's size, frame rate and form (a still, no voice, soft cuts). When slates_break_down_reference already saved this asset's frames, they come back too (framesSaved: true, each cut's keyframeCode and compositeCode, the first and last frame side by side); otherwise there are no pictures and the words are the stored transcript only. Free; writes nothing. To start from a reference, read it here, then break it down.",
  input: z
    .object({
      projectId: z.string().uuid(),
      assetId: z.string().min(1).describe('The reference video or picture in the project: its code (VID-V3) or id.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('reference-breakdown', 'breaking a reference ad into shots')
    const assetId = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId)
    return ok(await ctx.desktop().get('/agent/reference/breakdown', { projectId: input.projectId, assetId }))
  },
}

interface BreakdownRun {
  breakdown: { segments: unknown[]; sourceCode?: string | null }
  board: { storyboardId: string; shotCodes: string[]; timing: string[]; warnings: string[] } | null
  reused: boolean
  source: { url: string; kind: string; videoUrl: string } | null
}

export const breakDownReference: Operation<{
  projectId?: string
  assetId?: string
  filePath?: string
  url?: string
  adId?: string
  platform?: 'meta' | 'google'
  build?: boolean
  transcribe?: boolean
  name?: string
  model?: string
  cuts?: Array<{ index: number; description?: string; onScreenText?: string }>
  sections?: Array<{ label: string; fromCut: number }>
  roles?: Array<{ name: string; kind?: 'person' | 'location' | 'product'; itemId?: string; cuts: number[] }>
  jobId?: string
  cancel?: boolean
}> = {
  id: 'slates_break_down_reference',
  billable: false,
  description:
    "First read slates_get_prompting_guide (topic: slates-storyboard-from-script). Start from a reference ad: break a finished video into a new board with one Shot per cut, so the user can remake it with their own product. Each Shot is postered with its cut's keyframe (a poster only, never a reference or first frame), named by its seconds in the reference, and holds the words heard in that cut on the Script page. Nothing is generated and nothing spends: the result carries the board's quote, the Shot codes and each timing gap in words (a cut shorter than the model's shortest length). Local and free; the first transcription can take minutes. Name the reference by one of assetId, filePath, url or adId (an ad from slates_find_winning_ads): a url or an ad is fetched into the project's Media first. A url is an ad's page in the Meta Ad Library (facebook.com/ads/library/?id=...) or a video file's own address; TikTok Creative Center, YouTube and TikTok post links are refused with the reason (download the video, then pass filePath). build false saves each cut's keyframe and first-and-last composite to a frames folder and returns the cuts, without a board: look at them with slates_look_at_assets, then call again with build (the frames are reused) and `cuts` (each cut's description, written for the user's product, becomes its Shot's prompt; onScreenText becomes a direction line), `sections` (headings) and `roles` (who or what recurs; itemId points the role at the user's own Library item). A still becomes one Shot. Generate only after the user approves the quote (slates_generate_from_shots). To be able to stop a run, name it with jobId; cancel true with that jobId (and projectId, nothing else) stops it at its next step, removing its frames and any video it fetched, until its board build starts (too late then: the board is kept).",
  input: z
    .object({
      projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
      assetId: z.string().min(1).optional().describe('A video or picture already in the project: its code (VID-V3) or id.'),
      filePath: localFile('filePath', [...MEDIA_EXTENSIONS.video, ...MEDIA_EXTENSIONS.image]).optional().describe('An absolute path to a video or picture on this computer; it is imported first.'),
      url: z
        .string()
        .url()
        .optional()
        .describe('A link to the reference: a Meta Ad Library ad or a direct video file link, fetched and imported first. Creative Center and post links are refused with the reason.'),
      adId: z.string().trim().min(1).optional().describe('An ad from slates_find_winning_ads. To add cuts, sections or roles, or leave the words out, break it down with build false, then call again with the assetId it was fetched as.'),
      platform: z.enum(['meta', 'google']).optional().describe('Where the adId is from. Default meta.'),
      build: z.boolean().optional().describe('false: save the frames and return the cuts, with no board. Default true.'),
      transcribe: z.boolean().optional().describe('Hear the words when no transcript is stored. Default true.'),
      name: z.string().min(1).max(200).optional().describe("The board's name. Defaults to the reference's."),
      model: z.string().min(1).optional().describe("A video model id for every Shot; defaults to the app's default video model."),
      cuts: z
        .array(
          z
            .object({
              index: z.number().int().min(0).describe("The cut's index from the breakdown's segments."),
              description: z.string().max(4000).optional().describe("What this Shot shows, for the user's product: its prompt."),
              onScreenText: z.string().max(500).optional().describe('Words on screen in this cut, kept as a direction line, never sent as action.'),
            })
            .strict()
        )
        .optional(),
      sections: z
        .array(z.object({ label: z.string().min(1).max(120), fromCut: z.number().int().min(0) }).strict())
        .optional()
        .describe('Headings on the Script page, each before the cut it starts at (hook, problem, offer...).'),
      roles: z
        .array(
          z
            .object({
              name: z.string().min(1).max(80),
              kind: z.enum(['person', 'location', 'product']).optional(),
              itemId: z.string().min(1).optional().describe('A Library item of this project (slates_list_library) to use for the role.'),
              cuts: z.array(z.number().int().min(0)).describe('The cut indices the role appears in.'),
            })
            .strict()
        )
        .optional()
        .describe('Who or what recurs. Without itemId a role becomes a new Library item to fill in.'),
      jobId: z.string().min(1).max(200).optional().describe('A name for this run, so a later call with cancel can stop it.'),
      cancel: z.boolean().optional().describe('true: stop the run named by jobId instead of starting one.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('reference-breakdown', 'breaking a reference ad into shots')
    if (input.cancel) {
      if (!input.jobId) throw new Error('cancel stops a run by its jobId: give the jobId the breakdown was started with.')
      await ctx.desktop().requireCapability('reference-cancel', 'stopping a reference breakdown')
      const c = await ctx.desktop().post<{ jobId: string; cancelled: boolean }>('/agent/reference/cancel', { jobId: input.jobId, projectId: input.projectId })
      return ok(c, c.cancelled ? `Stopping breakdown ${c.jobId}: it ends at its next step, its frames and any fetched video removed.` : `Nothing to stop: no breakdown named ${c.jobId} is running, or it has reached its board build, which finishes and keeps the board.`)
    }
    if (input.jobId) await ctx.desktop().requireCapability('reference-cancel', 'naming a reference breakdown so it can be stopped')
    if ([input.assetId, input.filePath, input.url, input.adId].filter(Boolean).length !== 1) {
      throw new Error('Give exactly one of assetId (a video or picture in the project), filePath, url or adId (slates_find_winning_ads).')
    }
    if (input.platform && !input.adId) throw new Error('platform says where an adId is from: give the adId too, or leave platform out.')
    if (input.adId) {
      await ctx.desktop().requireCapability('winning-ads', WINNING_ADS)
      const alone = (['cuts', 'sections', 'roles', 'transcribe'] as const).filter((field) => input[field] !== undefined)
      if (alone.length) throw new Error(`${alone.join(', ')} cannot go with adId. Break the ad down with build false first, then call again with the assetId it was fetched as (breakdown.sourceAssetId) and ${alone.join(', ')}.`)
    }
    const assetId = input.assetId ? (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId) : input.assetId
    await requireLibraryRefs(ctx.desktop(), input.projectId, input.roles?.flatMap(role => role.itemId ?? []) ?? [])
    // Every Shot is stored under this id, as the desktop knows it (`desktopModelId`).
    const seat = await desktopModelId(ctx.desktop(), input.model, `a breakdown's Shots on ${input.model}`)
    const request = { ...input, assetId, model: seat.model, cancel: undefined }
    const r = await (input.adId
      ? ctx.desktop().post<BreakdownRun>('/agent/reference/winning-ads/breakdown', request)
      : ctx.desktop().post<BreakdownRun>('/agent/reference/breakdown', request))
    const cuts = r.breakdown.segments.length
    const fetched = r.source ? `Fetched the ${r.source.kind === 'meta' ? 'Meta Ad Library ad' : 'video link'} into Media as ${r.breakdown.sourceCode ?? 'a video'}. ` : ''
    const head = r.board
      ? `Board ${r.board.storyboardId} built: ${r.board.shotCodes.length} Shot${r.board.shotCodes.length === 1 ? '' : 's'} (${r.board.shotCodes.join(', ')}), nothing generated.${r.board.timing.length ? ` Timing: ${r.board.timing.join(' ')}` : ''}`
      : `${cuts} cut${cuts === 1 ? '' : 's'} found in ${r.breakdown.sourceCode ?? 'the reference'}; frames saved, no board yet.`
    return okWith(r, `${seat.note ? `${seat.note} ` : ''}${fetched}${head}`)
  },
}

// ── Product intake ──────────────────────────────────────────────────────
// A product page becomes Library items a remade ad's roles can use: the product
// (a thing, with its pictures) and its brand (a look, with its logo and colours).
// Read and write are two tools so a host can auto-approve the read.

export const getProductPage: Operation<{ url: string }> = {
  id: 'slates_get_product_page',
  description:
    "Read a product page without changing anything: the product's name, description, brand, slogan, price, pictures, logo candidates, the brand's declared colours and the page's bullet points, each with where it came from (json-ld product data, a Shopify store's product data, open-graph sharing tags, other meta tags, or the page's own pictures by size), plus notes on what the page lacks. The desktop fetches the page itself (public addresses only, no browser, nothing signed in). A page that builds itself with JavaScript, an ad library link, a post, or a link to a picture or video file is refused with the reason. Free; writes nothing. Read here first when the user names a product page, then make the product with slates_import_product.",
  input: z
    .object({
      url: z.string().url().describe("The product page, such as a shop's /products/... page."),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('product-intake', 'reading product pages')
    return ok(await ctx.desktop().get('/agent/library/intake', { url: input.url }))
  },
}

export const importProduct: Operation<{
  projectId: string
  url?: string
  html?: string
  filePaths?: string[]
  name?: string
  categoryId?: string
  itemId?: string
  brand?: boolean
  maxPictures?: number
}> = {
  id: 'slates_import_product',
  billable: false,
  description:
    "Add a product to the Library from its page, as the app's Add as product does: the product becomes a thing (in Products, or the things categoryId given) with the page's first picture as its picture, the next ones as its extra pictures and the page's bullet points, price and link as its notes; its brand becomes a look with the brand's logo as its picture and the page's and logo's colours as its palette. A look of the same name already in the Library is filled in where empty, never overwritten. Pictures land in a Media folder named after the product. Give url, filePaths (absolute paths to pictures on this computer, the product's first), or both. html is the page's HTML when you already have it (a page that builds itself with JavaScript, read in your own browser); url still names the page and its pictures are still fetched. itemId fills a thing already in the Library instead of making a product, as the card's Fill from the copied product page… does: the page's pictures go after its extra pictures (the first becomes its picture when it has none; a picture it holds is not added twice), its notes are filled only when empty, and its name and category stay; not with categoryId or name. Free; nothing is generated. The result gives the product and the brand with their mention (@name, #name) for prompts and for slates_break_down_reference roles (itemId), each picture and where it came from, each picture left out with its reason, and notes on what the page lacked.",
  input: z
    .object({
      projectId: z.string().uuid(),
      url: z.string().url().optional().describe('The product page.'),
      html: z.string().min(1).optional().describe("The page's HTML, read instead of fetching the page. Needs url."),
      filePaths: z.array(localFile('filePaths', MEDIA_EXTENSIONS.image)).optional().describe('Absolute paths to pictures of the product on this computer, first in the order given.'),
      name: z.string().min(1).max(120).optional().describe("The product's name. Defaults to the page's, else the first file's."),
      categoryId: z.string().uuid().optional().describe('A things category (slates_list_library) to file the product in. Defaults to Products.'),
      itemId: z.string().uuid().optional().describe('A thing already in the Library (slates_list_library) to fill from the page instead of making a product.'),
      brand: z.boolean().optional().describe('false: make no look for the brand. Default true.'),
      maxPictures: z.number().int().min(1).optional().describe('How many pictures to fetch from the page. Default 6; the desktop takes at most 12.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('product-intake', 'adding products from their pages')
    if (!input.url && !input.filePaths?.length) throw new Error('Give url (the product page), filePaths (pictures on this computer), or both.')
    if (input.html && !input.url) throw new Error('html needs url: the address the page came from.')
    if (input.itemId) {
      await ctx.desktop().requireCapability('product-fill', 'filling an item already in the Library from a product page')
      if (input.categoryId || input.name) throw new Error('itemId fills an item that keeps its name and category: leave out categoryId and name.')
    }
    await requireLibraryRefs(ctx.desktop(), input.projectId, input.itemId ? [input.itemId] : [], input.categoryId ? [input.categoryId] : [])
    const r = await ctx.desktop().post<{
      product: { name: string; mention: string }
      filled?: boolean
      brand: { name: string; mention: string } | null
      brandReused: boolean
      pictures: unknown[]
      skipped: unknown[]
      notes: string[]
    }>('/agent/library/intake', input)
    const brand = r.brand ? ` Its brand ${r.brand.mention} ${r.brandReused ? 'was already in the Library and was filled in' : 'is a new look'}.` : ''
    const left = r.skipped.length ? ` ${r.skipped.length} picture${r.skipped.length === 1 ? '' : 's'} left out (see skipped).` : ''
    const pictures = `${r.pictures.length} ${r.filled ? 'more ' : ''}picture${r.pictures.length === 1 ? '' : 's'}`
    const head = `${r.filled ? `Filled ${r.product.mention} with` : `Added ${r.product.mention} with`} ${pictures}.${brand}${left}${r.notes.length ? ` ${r.notes.join(' ')}` : ''}`
    return okWith(r, `${head}`)
  },
}

export const updateStoryboard: Operation<{
  storyboardId: string
  name?: string
  description?: string
}> = {
  id: 'slates_update_storyboard',
  description: 'Update a board\'s name and/or description.',
  input: z.object({
    storyboardId: z.string().uuid(),
    name: z.string().min(1).max(80).optional(),
    description: z.string().optional(),
  }),
  async run(input, ctx) {
    return ok(
      await ctx.desktop().post('/agent/storyboards/update', {
        id: input.storyboardId,
        data: { name: input.name, description: input.description },
      })
    )
  },
}

export const deleteStoryboard: Operation<{ storyboardId: string }> = {
  id: 'slates_delete_storyboard',
  description: 'Delete a board with all its scenes and Shots; the media they made stays, and a Shot that also sits on another board survives. The app cannot undo this, so confirm with the user first.',
  input: z.object({ storyboardId: z.string().uuid() }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/storyboards/delete', { id: input.storyboardId }))
  },
}

export const updateScene: Operation<{ sceneId: string; name?: string; position?: number }> = {
  id: 'slates_update_scene',
  description: 'Update a scene\'s name and/or position within its board.',
  input: z.object({
    sceneId: z.string().uuid(),
    name: z.string().min(1).max(120).optional(),
    position: z.number().int().min(0).optional(),
  }),
  async run(input, ctx) {
    return ok(
      await ctx.desktop().post('/agent/scenes/update', {
        id: input.sceneId,
        data: { name: input.name, position: input.position },
      })
    )
  },
}

export const deleteScene: Operation<{ sceneId: string }> = {
  id: 'slates_delete_scene',
  description: 'Delete a scene and every Shot in it; the pictures and clips they made stay in Media. The app cannot undo this, so confirm with the user first. To drop only the scene break and keep its Shots, use slates_merge_scene.',
  input: z.object({ sceneId: z.string().uuid() }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/scenes/delete', { id: input.sceneId }))
  },
}

export const reorderScenes: Operation<{ storyboardId: string; sceneIds: string[] }> = {
  id: 'slates_reorder_scenes',
  description:
    'Reorder the scenes of a board. Pass the COMPLETE list of the board\'s scene ids in the desired order.',
  input: z.object({
    storyboardId: z.string().uuid(),
    sceneIds: z.array(z.string().uuid()).min(1),
  }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/scenes/reorder', input))
  },
}

export const updateFrame: Operation<{
  frameId: string
  shotLabel?: string
  notes?: string
  assetId?: string | null
  sceneId?: string | null
  position?: number
  preferredClipId?: string | null
}> = {
  id: 'slates_update_frame',
  description:
    // ⚠️ `frameType` and `motionPrompt` are GONE. They were a weaker duplicate
    // of what the Shot in this slot already encodes — the image's role and the
    // beat's words — and they were backfilled into Shots on 2026-08-31. Use
    // slates_update_shot for either.
    'Move or reorder a Shot on its board, pick the take the timeline uses for it, or change its tile\'s label and notes. It also changes the bound asset (assetId=null unbinds) and the scene. A scene or position change carries the words in this slot with it on the Script page. preferredClipId picks the clip the timeline takes for this slot (a video asset id or VID code; null goes back to the newest linked video), as Use as › Timeline take in the take\'s menu does. The BEAT — its line, references, model, prompt and framing — lives on the Shot in this slot; use slates_update_shot for that.',
  input: z.object({
    frameId: z.string().uuid(),
    shotLabel: z.string().optional(),
    notes: z.string().optional(),
    assetId: z.string().uuid().nullable().optional().describe(ASSET_UUID_ONLY),
    sceneId: z.string().uuid().optional(),
    position: z.number().int().min(0).optional(),
    preferredClipId: z.string().min(1).nullable().optional().describe('The clip the timeline takes for this slot: a video asset id or badge code in the project; null clears it.'),
  }),
  async run(input, ctx) {
    // 1.6.0 takes the call and drops preferredClipId without a word.
    if (input.preferredClipId !== undefined) await ctx.desktop().requireCapability('frame-preferred-clip', 'choosing the clip a slot uses')
    return ok(
      await ctx.desktop().post('/agent/frames/update', {
        id: input.frameId,
        data: {
          shotLabel: input.shotLabel,
          notes: input.notes,
          assetId: input.assetId,
          sceneId: input.sceneId,
          position: input.position,
          preferredClipId: input.preferredClipId,
        },
      })
    )
  },
}

/**
 * Batch form of `slates_update_frame`.
 *
 * Writing a scene's worth of frames — motion prompts, shot labels — is ONE
 * logical edit. Doing it as N `slates_update_frame` calls costs N LLM
 * round-trips and makes the desktop refetch the whole storyboard N times for a
 * single intent. This is also where the storyboard's deleted "generate motion
 * prompts" button's capability went: the agent can be told "redo scene 3,
 * handheld", which that fixed-shape button never could.
 *
 * Hits `POST /agent/frames/batch-update`, which validates every id BEFORE the
 * first write and emits one broadcast for the batch.
 */
export const batchUpdateFrames: Operation<{
  updates: {
    frameId: string
    shotLabel?: string
    notes?: string
    assetId?: string | null
    sceneId?: string | null
    position?: number
    preferredClipId?: string | null
  }[]
}> = {
  id: 'slates_batch_update_frames',
  description:
    'Update MANY slots in one call — shot labels, notes, asset binding, scene/position, and preferredClipId (the clip the timeline takes for the slot: a video asset id or VID code, null to clear). Prefer this over repeated slates_update_frame when re-arranging a scene: it is one round-trip and one UI refresh, and every id is validated before anything is written, so the batch never lands half-applied. A scene or position change carries the words in each slot with it on the Script page. To write the BEATS themselves, use slates_create_shot / slates_update_shot.',
  input: z.object({
    updates: z
      .array(
        z.object({
          frameId: z.string().uuid(),
          shotLabel: z.string().optional(),
          notes: z.string().optional(),
          assetId: z.string().uuid().nullable().optional().describe(ASSET_UUID_ONLY),
          sceneId: z.string().uuid().optional(),
          position: z.number().int().min(0).optional(),
          preferredClipId: z.string().min(1).nullable().optional().describe('A video asset id or badge code in the project; null clears it.'),
        })
      )
      .min(1),
  }),
  async run(input, ctx) {
    // 1.6.0 takes the call and drops preferredClipId without a word.
    if (input.updates.some((u) => u.preferredClipId !== undefined)) await ctx.desktop().requireCapability('frame-preferred-clip', 'choosing the clip a slot uses')
    return ok(
      await ctx.desktop().post('/agent/frames/batch-update', {
        updates: input.updates.map((u) => ({
          id: u.frameId,
          data: {
            shotLabel: u.shotLabel,
            notes: u.notes,
            assetId: u.assetId,
            sceneId: u.sceneId,
            position: u.position,
            preferredClipId: u.preferredClipId,
          },
        })),
      })
    )
  },
}

/** Every slot on a project's boards. An exploration slot holds no Shot to ask about, so its project is known only this way. */
async function slotsOf(desktop: SlatesDesktopClient, projectId: string): Promise<Set<string>> {
  const { storyboards } = await desktop.get<{ storyboards: Array<{ id: string }> }>('/agent/storyboards', { projectId })
  const boards = await Promise.all(storyboards.map(({ id }) => desktop.get<{ scenes: Array<{ frames?: Array<{ id: string }> }> }>('/agent/scenes/full', { storyboardId: id })))
  return new Set(boards.flatMap(({ scenes }) => scenes.flatMap(({ frames = [] }) => frames.map(({ id }) => id))))
}

export const deleteShot: Operation<{ shotId?: string; frameId?: string; projectId?: string }> = {
  id: 'slates_delete_shot',
  description: "Delete a Shot from its board: name it by shotId, or by frameId, its slot on the board (which also removes an exploration slot). Its takes stay in Media. Nothing brings the Shot back: Ctrl+Z in the app undoes only a delete the user made there, so confirm with the user first.",
  input: z.object({
    shotId: z.string().min(1).optional().describe('The Shot: its code (SHOT-A3) or id. Give this or frameId.'),
    frameId: z.string().uuid().optional().describe('The slot (slates_get_storyboard_with_frames). Every Shot in it goes.'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
  }).strict(),
  async run(input, ctx) {
    if (!input.shotId === !input.frameId) throw new Error('Give one of shotId or frameId.')
    const desktop = ctx.desktop()
    const remove = (frameId: string) => desktop.post('/agent/frames/delete', { id: frameId })
    const shotsIn = async (frameId: string) => (await desktop.get<{ shots: ShotSummary[] }>('/agent/shots', { frameId })).shots
    if (input.frameId) {
      // The app deletes a slot by its id alone, so the project named here is checked against a Shot in it.
      const [first] = input.projectId ? await shotsIn(input.frameId) : []
      if (first) await shotReader(desktop, first.id, input.projectId)()
      else if (input.projectId && !(await slotsOf(desktop, input.projectId)).has(input.frameId)) throw new Error(`Nothing was deleted: slot ${input.frameId} is on no board of project ${input.projectId}.`)
      return ok(await remove(input.frameId))
    }
    // A read looks a code up in every project, and what follows is no read.
    if (!input.projectId && !UUID_RE.test(input.shotId!.trim())) throw new Error(`${input.shotId} is a code, unique only within its project: pass projectId too.`)
    const shot = await shotReader(desktop, input.shotId!, input.projectId)()
    const name = shot.code ?? shot.id
    const slots = shot.frameIds ?? []
    if (!slots.length) throw new Error(`${name} was not deleted: it has no slot on a board.`)
    // The app deletes a Shot by its slot, and a slot takes every Shot in it.
    const sharing = (await Promise.all(slots.map(shotsIn))).flat().filter((other) => other.id !== shot.id).map((other) => other.code ?? other.id)
    if (sharing.length) {
      throw new Error(`${name} was not deleted: it shares its slot with ${[...new Set(sharing)].join(', ')}, which would go too. Ask the user to delete it in the app, or pass the slot's frameId to delete them all.`)
    }
    // On two boards it has two slots, and it is gone only when both are.
    for (const frameId of slots) await remove(frameId)
    return ok({ deleted: shot.id, slots })
  },
}

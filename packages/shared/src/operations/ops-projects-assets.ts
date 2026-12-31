import { ANTIGRAVITY_IMAGE_ASPECT_RATIOS } from '../prompts/model-capabilities.js'
import { CHATGPT_FRAMING_RATIOS, toolModelFor } from '../prompts/model-facts.js'
import { SHEET_ADVISORY_PARAM, SHEET_EXPRESSION_PARAM, SHEET_REQUEST_ID_PARAM, askForExpression, buySheet, keepingTheSheet, sheetAdvisory, sheetAdvisoryAnswer, sheetNotes, sheetUnderway } from './film-craft.js'
import { oldViewOf } from './old-names.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v3'
import { ASSET_UUID_ONLY, CONFIRM_PARAM, MEDIA_EXTENSIONS, type Operation, type OperationContext, type OperationResult, UPLOAD_EXTENSIONS, UUID_RE, type VarietyReport, type WorkspaceProjects, absolutePath, approvedCreditsField, approvedSpend, askAgain, assetLabelField, assetNoteField, characterSheetInputCount, compactAsset, confirmGateSentence, describeResolvedRefs, describeVarietyReport, desktopModelId, folderBody, folderIdField, isGptImageModel, landed, localFile, ok, okWith, packContext, replyIdField, requestIdField, requestUuid, requireGuideRead, resolveAssetRefs, sheetConfirmGate, sheetItem, sheetSeatFor, uploadKind } from './ops-core.js'

// ── Projects ────────────────────────────────────────────────────

export const listProjects: Operation<Record<string, never>> = {
  id: 'slates_list_projects',
  description: 'Full records for every project in the desktop workspace, unbounded. To start a session use slates_get_workspace_state instead: the compact list, the active project and generation defaults.',
  input: z.object({}).strict(),
  async run(_input, ctx) {
    const r = await ctx.desktop().get<{ projects: unknown[] }>('/agent/projects')
    return ok(r)
  },
}


export const createProject: Operation<{ name: string }> = {
  id: 'slates_create_project',
  description: 'Create a new Slates project, only when the user asks for one; otherwise work in the current project (slates_get_workspace_state). Returns the new project record.',
  input: z.object({ name: z.string().min(1).max(120) }),
  async run(input, ctx) {
    const r = await ctx.desktop().post<{ project: unknown }>('/agent/projects', { name: input.name })
    return ok(r)
  },
}


export const openSampleProject: Operation<{ fresh?: boolean }> = {
  id: 'slates_open_sample_project',
  billable: false,
  description:
    "Get the finished sample project: a short video already cut on a timeline with its sound, titles and music, to look at, change and export. Use it for a new person with nothing made yet, or anyone who wants to see a finished timeline. It is the sample made earlier, just as they left it, or a new one when there is none (a few seconds). 0 credits. Show it with slates_set_view (projectId).",
  input: z
    .object({ fresh: z.boolean().optional().describe('true makes a clean copy beside the earlier one. Only when they ask for one.') })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('sample-project', 'the sample project')
    const r = await ctx.desktop().post<{ projectId: string; timelineId: string; created: boolean }>('/agent/projects/sample', input)
    return ok(r, `${r.created ? 'Made the sample project' : 'The sample project made earlier, as they left it'}: projectId ${r.projectId}, timelineId ${r.timelineId}.`)
  },
}


export const getProject: Operation<{ id: string }> = {
  id: 'slates_get_project',
  description: 'Get a Slates project by id.',
  input: z.object({ id: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    type Result = { project: unknown } & Pick<WorkspaceProjects, 'activePack' | 'ownedPaidPacks'>
    const { project, ...packs } = await desktop.hasCapability('director-packs')
      ? await desktop.get<Result>('/agent/projects/:projectId', undefined, { projectId: input.id })
      : await desktop.get<Result>('/agent/projects/get', { id: input.id })
    return ok({ project, ...await packContext(packs, ctx) })
  },
}


// Mirror the controlled facets in slates-api/src/lib/packs/taxonomy.ts.
const packSlug = z.string().max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)

const packFilters = z.object({
  craft: z.enum(['code-motion', 'generative-video', 'generative-image', 'editing-cuts', 'captions-type', 'blocking-3d', 'audio-sfx', 'ad-playbook']).optional(),
  useCase: z.enum(['product-ads', 'ugc-talking-head', 'saas-launch', 'cinema-film', 'social-reels', 'explainers', 'brand-logo', 'music-visuals']).optional(),
  vibe: z.enum(['cinematic', 'raw-handheld', 'minimal', 'editorial', 'kinetic', 'tactile-3d', 'liquid-glass', 'print-riso', 'hud-tech', 'high-energy']).optional(),
  aspect: z.enum(['9:16', '16:9', '1:1', '4:5']).optional(),
  credits: z.enum(['zero', 'low', 'ai-gen']).optional(),
  input: z.enum(['idea', 'product-photo', 'your-footage', 'script']).optional(),
  q: z.string().max(200).optional(),
  owned: z.boolean().optional().describe('True shows packs on the signed-in account.'),
}).strict()


export const listPacks: Operation<z.infer<typeof packFilters>> = {
  id: 'slates_list_packs',
  description: 'Browse Director Packs by creative craft, use case, vibe, aspect ratio, credit use, or required input. Returns pack summaries, ownership and Complete Collection upgrade information.',
  input: packFilters,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('director-packs', 'browsing Director Packs')
    return ok(await desktop.get('/agent/packs', input))
  },
}


export const getPack: Operation<{ slug: string }> = {
  id: 'slates_get_pack',
  description: 'Inspect a Director Pack by slug, including facets, contents, demos and quick brief. Packs on the signed-in account include their activation directive and guide names.',
  input: z.object({ slug: packSlug }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('director-packs', 'reading a Director Pack')
    return ok(await desktop.get('/agent/packs/:slug', undefined, { slug: input.slug }))
  },
}


export const setProjectPack: Operation<{ projectId: string; packId: string | null; brief?: Record<string, string> | null }> = {
  id: 'slates_set_project_pack',
  description: 'Set the active Director Pack on a project when the user asks to use it. Requires a pack the account owns. Add optional quick-brief answers by field key, or pass null as packId to clear the selection. This does not buy a pack or generate media.',
  input: z.object({
    projectId: z.string().uuid(),
    packId: packSlug.nullable(),
    brief: z.record(z.string().max(500)).refine((brief) => Object.keys(brief).length <= 10, 'Use at most 10 brief fields')
      .describe('Quick-brief answers, up to 10 fields of 500 characters each.').nullable().optional(),
  }).strict(),
  async run({ projectId, packId, brief }, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('director-packs', 'setting the project’s Director Pack')
    return ok(await desktop.post('/agent/projects/:projectId/pack', { packId, brief }, { projectId }))
  },
}


export const listAssets: Operation<{
  projectId: string
  type?: 'image' | 'video' | 'audio'
  search?: string
  limit?: number
}> = {
  id: 'slates_list_assets',
  description: 'List assets in a Slates project as compact rows (id, code, label, type) — newest first, default limit 50. Each asset carries its short code (IMG-A12 / VID-V3 / AUD-S1 — the badge the user sees on the gallery card) and label. When the user names an asset by code ("use IMG-A36 as the reference"), pass it as `search` to resolve the assetId. Always speak about assets by code + label, never by UUID. A favorited asset carries `isFavorite: true` (absent means not favorited). Generate results already return new asset ids, so do not list to find one you just created.',
  input: z.object({
    projectId: z.string().uuid(),
    type: z.enum(['image', 'video', 'audio']).optional().describe('Only this asset type'),
    search: z.string().optional().describe('Case-insensitive match on code or label (e.g. "IMG-A36" or "sunset")'),
    limit: z.number().int().min(1).max(500).optional().describe('Max rows (default 50, newest first)'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    const r = await desktop.get<{ assets: unknown[] }>('/agent/assets', {
      projectId: input.projectId,
    })
    // A picture still being made is not a row yet, and the newest row there is would be read as it.
    const making = await desktop
      .get<{ generations?: Array<{ status?: string }> }>('/agent/generation/list', { projectId: input.projectId, limit: 100 })
      .then(({ generations }) => (generations ?? []).filter((g) => g.status === 'pending' || g.status === 'processing').length, () => 0)
    const all = (r.assets ?? []).map(compactAsset)
    let rows = all
    if (input.type) rows = rows.filter((a) => a.type === input.type)
    if (input.search) {
      const q = input.search.toLowerCase()
      rows = rows.filter(
        (a) =>
          String(a.code ?? '').toLowerCase().includes(q) ||
          String(a.label ?? '').toLowerCase().includes(q)
      )
    }
    // Newest first, then cap. (created_at is ISO — lexicographic sort works.)
    rows = rows
      .slice()
      .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
    const limit = input.limit ?? 50
    const truncated = rows.length > limit
    rows = rows.slice(0, limit)
    return ok({
      total_matching: truncated ? undefined : rows.length,
      total_in_project: all.length,
      truncated,
      ...(making > 0 ? {
        still_generating: making,
        note: `${making} generation${making === 1 ? ' is' : 's are'} still being made and not in this list: no row here is that result. Wait for it with slates_get_generation_status, whose answer names the new asset.`,
      } : {}),
      assets: rows,
    })
  },
}


/** The most pictures one look returns, and how many stills a clip gives when nobody says. */
const LOOK_MAX = 8

const LOOK_FRAMES = 3


interface LookedAt { asset_id: string; code: string | null; label: string | null; file_path: string }

interface LookPicture { data: string; mimeType: string; bytes: number }


export const lookAtAssets: Operation<{ assets: string[]; projectId?: string; frames?: number; fullRes?: boolean }> = {
  id: 'slates_look_at_assets',
  description:
    `Look at pictures and clips from Media: the pixels come back, up to ${LOOK_MAX} in one call. A clip comes back as stills spread through it (frames; ${LOOK_FRAMES} each, fewer when assets share the ${LOOK_MAX}). ` +
    'Stills do not show motion, timing, lip sync or sound.',
  input: z.object({
    assets: z.array(z.string().min(1)).min(1).describe('Badge codes (IMG-A12, VID-V3) or asset ids.'),
    projectId: z.string().uuid().optional().describe('Default: the open one.'),
    frames: z.number().int().min(1).optional(),
    fullRes: z.boolean().optional().describe('One picture, at full size.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    // Asked for more than one call holds, it shows what fits and names the rest.
    const asked = [...new Set(input.assets.map((ref) => ref.trim()))]
    const refs = asked.slice(0, LOOK_MAX)
    // With a project named, everything asked for is in it. With none, an id may be from any project and only a code needs the list.
    const resolved = await resolveAssetRefs(ctx, input.projectId, input.projectId ? refs : refs.filter((ref) => !UUID_RE.test(ref)))
    const errors: Array<{ asset_id: string; error: string }> = []
    let refusal: unknown
    const orNote = <T,>(id: string, read: Promise<T>): Promise<T | null> => read.catch((error: unknown) => {
      refusal ??= error
      errors.push({ asset_id: id, error: error instanceof Error ? error.message : String(error) })
      return null
    })
    const ids = [...new Set(refs.map((ref) => resolved.get(ref)?.id ?? ref))]
    const kinds = new Map(await Promise.all(ids.map(async (id) =>
      [id, (await orNote(id, desktop.get<{ type: string | null }>('/agent/assets/path', { id })))?.type] as const)))
    const sounds = ids.filter((id) => kinds.get(id) === 'audio')
    const clips = ids.filter((id) => kinds.get(id) === 'video')
    const pictures = ids.filter((id) => kinds.get(id) !== undefined && !sounds.includes(id) && !clips.includes(id))
    for (const id of sounds) errors.push({ asset_id: id, error: 'a sound has nothing to look at: slates_get_asset_transcript reads its words, slates_get_audio_analysis measures it' })
    const frames = Math.max(1, Math.min(input.frames ?? LOOK_FRAMES, Math.floor((LOOK_MAX - pictures.length) / Math.max(1, clips.length))))

    const seen = new Map<string, { row: LookedAt & { duration_seconds?: number }; shown: Array<LookPicture & { timestamp_seconds?: number }> }>()
    const addPicture = ({ data, mimeType, bytes, ...row }: LookedAt & LookPicture): void => { seen.set(row.asset_id, { row, shown: [{ data, mimeType, bytes }] }) }
    if (pictures.length === 1) {
      const one = await orNote(pictures[0], desktop.get<LookedAt & LookPicture>('/agent/assets/image', { id: pictures[0], fullRes: input.fullRes ?? false }))
      if (one) addPicture(one)
    } else if (pictures.length) {
      const several = await desktop.post<{ images: Array<LookedAt & LookPicture>; errors: typeof errors }>('/agent/assets/batch-images', { ids: pictures })
      several.images.forEach(addPicture)
      errors.push(...several.errors)
    }
    for (const id of clips) {
      const clip = await orNote(id, desktop.get<LookedAt & { duration_seconds: number; frames: Array<LookPicture & { timestamp_seconds: number }> }>('/agent/assets/video-frames', { id, count: frames }))
      if (!clip) continue
      const { frames: shown, ...row } = clip
      seen.set(id, { row, shown })
    }
    if (!seen.size) throw refusal ?? new Error(errors.map((e) => `${e.asset_id}: ${e.error}`).join('; '))

    const images: LookPicture[] = []
    const said: string[] = []
    const assets = ids.flatMap((id) => {
      const found = seen.get(id)
      if (!found) return []
      const { row, shown } = found, first = images.length + 1
      images.push(...shown)
      const name = row.code ? `${row.code}${row.label ? ` (${row.label})` : ''}` : row.asset_id
      said.push(row.duration_seconds === undefined
        ? `Picture ${first}: ${name}.`
        : `Pictures ${first} to ${images.length}: ${name}, a ${row.duration_seconds}s clip, at ${shown.map((s) => `${s.timestamp_seconds}s`).join(', ')}.`)
      return [{ ...row, pictures: shown.map(({ data: _pixels, ...picture }) => picture) }]
    })
    for (const id of asked.slice(LOOK_MAX)) errors.push({ asset_id: id, error: `one call shows ${LOOK_MAX}: look at it in another` })
    const skipped = (errors.length ? ` Not shown: ${errors.map((e) => `${e.asset_id} (${e.error})`).join('; ')}.` : '') +
      (input.fullRes && images.length > 1 ? ' Full size is for one picture asked for alone.' : '')
    const view = oldViewOf(input)
    const thumbnails = () => assets.map(({ pictures, ...row }) => ({ ...row, ...pictures[0] }))
    const data = view === 'batch' ? { images: thumbnails(), errors }
      : view === 'image' ? thumbnails()[0]
        : view === 'frames' ? { ...seen.get(ids[0])?.row, frames: assets[0].pictures }
          : { assets, errors }
    return {
      text: `${said.join(' ')}${skipped} Use these names with the user: they match the badges in Media.`,
      images: images.map(({ data, mimeType }) => ({ data, mimeType })),
      data,
    }
  },
}


export const getChatGptStatus: Operation<Record<string, never>> = {
  id: 'slates_get_chatgpt_status',
  description: 'Check whether the local Codex host is installed, signed in with ChatGPT, and supports built-in image generation. Does not generate or charge Slates credits.',
  input: z.object({}),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('chatgpt-image-generation', 'ChatGPT image generation')
    return ok(await ctx.desktop().get('/agent/chatgpt/status'))
  },
}


export const connectChatGpt: Operation<Record<string, never>> = {
  id: 'slates_connect_chatgpt',
  description: 'Start Codex-managed ChatGPT sign-in and return a browser sign-in URL for the user. Call only when the user requests connecting their account. Never ask for credentials or tokens.',
  input: z.object({}),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('chatgpt-image-generation', 'ChatGPT image generation')
    return ok(await ctx.desktop().post('/agent/chatgpt/connect', {}))
  },
}


const ON_THEIR_PLAN = 'make it on their own plan as written (the sheet tool spends Slates credits)'


const CONNECTED_REQUEST_ID_PARAM = 'Leave out for a new image. The id an earlier call used returns what that call made, or its failure, and never makes a second one.'


export const generateChatGptImage: Operation<{
  projectId: string; requestId?: string; prompt: string; aspectRatio?: string; referenceAssetIds?: string[]; background?: boolean; folderId?: string | null; confirmAdvisory?: boolean
}> = {
  id: 'slates_generate_chatgpt_image',
  description: 'Generate an image through the local Codex host using the connected ChatGPT account, then save it in Slates with its exact submitted prompt, reference lineage and measured dimensions. Uses ChatGPT account limits, never Slates credits or a paid API fallback. Check slates_get_chatgpt_status first. No explicit image model, quality or size controls are exposed. Prompt may request visual properties without guaranteeing them. Background returns a generationId for slates_get_generation_status. After an error, start no new run unless the user asks.',
  input: z.object({ projectId: z.string().uuid(), prompt: z.string().min(1),
    requestId: requestIdField.optional().describe(CONNECTED_REQUEST_ID_PARAM),
    aspectRatio: z.enum(CHATGPT_FRAMING_RATIOS as [string, ...string[]]).optional().describe('Optional framing request appended verbally to the prompt, not an exact output-size guarantee.'),
    referenceAssetIds: z.array(z.string().min(1)).optional(), background: z.boolean().optional(), folderId: folderIdField,
    confirmAdvisory: z.boolean().optional().describe(SHEET_ADVISORY_PARAM) }),
  async run({ confirmAdvisory, ...input }, ctx) {
    requireGuideRead(ctx, 'ChatGPT images', 'slates-chatgpt-images')
    const sheet = confirmAdvisory ? null : sheetAdvisory([{ name: 'This prompt', prompt: input.prompt }], ON_THEIR_PLAN)
    if (sheet) return ok(sheetAdvisoryAnswer(sheet))
    const desktop = ctx.desktop()
    await desktop.requireCapability('chatgpt-image-generation', 'ChatGPT image generation')
    // A desktop before the folder rule ignores folderId and files at the root.
    if (input.folderId !== undefined) await desktop.requireCapability('media-folder', 'choosing the folder a result lands in')
    const refs = await resolveAssetRefs(ctx, input.projectId, input.referenceAssetIds ?? [])
    const requestId = input.requestId ? requestUuid('chatgpt', input.projectId, input.requestId) : randomUUID()
    const result = landed(await desktop.post<Record<string, unknown>>('/agent/generation/chatgpt-image', {
      ...input, requestId, referenceAssetIds: (input.referenceAssetIds ?? []).map(id => refs.id(id)),
    }).catch(askAgain(requestId)))
    return ok(result, JSON.stringify(result) + '\n' + describeResolvedRefs((input.referenceAssetIds ?? []).map(ref => ({ ref, role: 'reference image' })), refs))
  },
}


const antigravityImageInput = z.object({
  projectId: z.string().uuid(),
  prompt: z.string().min(1),
  aspectRatio: z.enum(ANTIGRAVITY_IMAGE_ASPECT_RATIOS).optional(),
  referenceAssetIds: z.array(z.string().min(1)).max(14).optional(),
  folderId: folderIdField,
  requestId: requestIdField.optional().describe(CONNECTED_REQUEST_ID_PARAM),
  confirmAdvisory: z.boolean().optional().describe(SHEET_ADVISORY_PARAM),
}).strict()


export const generateAntigravityImage: Operation<z.infer<typeof antigravityImageInput>> = {
  id: 'slates_generate_antigravity_image',
  description: 'Generate or edit an image through the connected Google Antigravity account and save it to the project. Uses the account’s quota.',
  input: antigravityImageInput,
  async run({ confirmAdvisory, ...input }, ctx) {
    const sheet = confirmAdvisory ? null : sheetAdvisory([{ name: 'This prompt', prompt: input.prompt }], ON_THEIR_PLAN)
    if (sheet) return ok(sheetAdvisoryAnswer(sheet))
    const desktop = ctx.desktop()
    await desktop.requireCapability('antigravity-images-v1', 'Antigravity Images')
    if (input.folderId !== undefined) await desktop.requireCapability('media-folder', 'choosing the folder a result lands in')
    const references = input.referenceAssetIds ?? []
    const refs = await resolveAssetRefs(ctx, input.projectId, references)
    const requestId = input.requestId ? requestUuid('antigravity', input.projectId, input.requestId) : randomUUID()
    const result = landed(await desktop.post<Record<string, unknown>>('/agent/generation/antigravity-image', {
      ...input, requestId, referenceAssetIds: references.map(ref => refs.id(ref)),
    }).catch(askAgain(requestId)))
    const echo = describeResolvedRefs(references.map(ref => ({ ref, role: 'reference image' })), refs)
    return ok({ ...result, requestId }, [JSON.stringify({ ...result, requestId }), echo].filter(Boolean).join('\n'))
  },
}


export const saveExternalImage: Operation<{
  projectId: string
  filePath?: string
  dataUrl?: string
  assetId?: string
  prompt: string
  generator: string
  model?: string
  negativePrompt?: string
  referenceAssetIds?: string[]
  requestedSettings?: Record<string, string | number | boolean>
}> = {
  id: 'slates_save_external_image',
  description: 'Save an image generated by an external host with its exact prompt, generator, reference images and measured dimensions. This does not generate or spend Slates credits. Pass filePath or dataUrl for a new result, or assetId to annotate an existing upload in place. Ordinary pasted or dragged files belong to slates_upload_reference_image. Only name a model if the host reported it; requestedSettings records requests, not verified output settings.',
  input: z.object({
    projectId: z.string().uuid(),
    filePath: localFile('filePath', MEDIA_EXTENSIONS.image).optional(),
    dataUrl: z.string().min(1).optional(),
    assetId: z.string().min(1).optional(),
    prompt: z.string().min(1),
    generator: z.string().min(1),
    model: z.string().min(1).optional(),
    negativePrompt: z.string().min(1).optional(),
    referenceAssetIds: z.array(z.string().min(1)).optional(),
    requestedSettings: z.record(z.union([z.string(), z.number().finite(), z.boolean()])).optional(),
  }).refine(d => [d.filePath, d.dataUrl, d.assetId].filter(Boolean).length === 1, {
    message: 'Pass exactly one of filePath, dataUrl or assetId',
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('external-image-metadata', 'external image generation metadata')
    const refs = await resolveAssetRefs(ctx, input.projectId, [
      ...(input.referenceAssetIds ?? []), ...(input.assetId ? [input.assetId] : []),
    ])
    const result = await desktop.post<{ asset: unknown }>('/agent/assets/external-image', {
      ...input,
      assetId: input.assetId ? refs.id(input.assetId) : undefined,
      referenceAssetIds: (input.referenceAssetIds ?? []).map(id => refs.id(id)),
    })
    return ok(result, JSON.stringify(result) + '\n' + describeResolvedRefs(
      (input.referenceAssetIds ?? []).map(ref => ({ ref, role: 'reference image' })), refs,
    ))
  },
}


export const uploadReferenceImage: Operation<{
  projectId: string
  filePath?: string
  dataUrl?: string
  type?: 'image' | 'video' | 'audio'
  folderId?: string | null
  label?: string
  note?: string
  withoutCopy?: boolean
}> = {
  id: 'slates_upload_reference_image',
  description:
    'Import your own footage, music, audio or photos from your computer into Media. Pass either filePath (absolute path to a local file) or dataUrl (base64 data: URL) — exactly one. Leave type out to use the file extension as a hint. Newer apps import an audio-only .mp4 as audio and refuse an audio import if the file has no sound. Use the returned asset.type; a clip and sound are probed on ingest, so duration (and for video, dimensions) are available immediately, and audio gets its waveform. A camera clip the timeline cannot play smoothly (ProRes, HEVC, 4K, sparse keyframes) answers proxy {state:"needed", reason}: tell the user and offer to make its proxy (slates_update_asset proxy:"make"), a lighter copy the timeline and Viewer play while export and generation read the original; make one only on their yes. With Make proxies automatically at import on, it answers proxy {state:"making", percent} instead (older Slates: playableCopy). dataUrl is image-only. Pass label to name it and note to record what it is; without them it is "Imported file". A picture derived from a project asset (edited, masked, upscaled or converted outside Slates) belongs in slates_save_external_image with referenceAssetIds, so its source and prompt are recorded.',
  input: z
    .object({
      projectId: z.string().uuid(),
      filePath: z.string().optional(),
      dataUrl: z.string().optional(),
      type: z
        .enum(['image', 'video', 'audio'])
        .optional()
        .describe('Omit to use the file extension as a hint. Data URLs are images. Read asset.type from the result.'),
      folderId: folderIdField,
      label: assetLabelField.optional(),
      note: assetNoteField.optional(),
      withoutCopy: z
        .boolean()
        .optional()
        .describe('filePath only. true for footage the user already keeps on this computer: Slates uses that file itself, so it takes no extra space. On another drive than the projects it is copied, and the answer says copied: true. Never for a file you made and may write again at the same path: that would change the earlier take.'),
    })
    .refine((d) => !!d.filePath !== !!d.dataUrl, {
      message: 'Pass exactly one of filePath or dataUrl',
    })
    .refine((d) => !d.withoutCopy || !!d.filePath, { message: 'withoutCopy needs filePath', path: ['withoutCopy'] })
    .superRefine((d, issues) => {
      if (!d.filePath) return
      const parsed = localFile('filePath', d.type ? UPLOAD_EXTENSIONS[d.type] : Object.values(UPLOAD_EXTENSIONS).flat()).safeParse(d.filePath)
      if (!parsed.success) parsed.error.issues.forEach((issue) => issues.addIssue({ ...issue, path: ['filePath'] }))
    }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    // A desktop before the folder rule ignores folderId and files at the root.
    if (input.folderId !== undefined) await desktop.requireCapability('media-folder', 'choosing the folder a result lands in')
    // A desktop before the name ignores label and note and imports it as "Imported file".
    if (input.label !== undefined || input.note !== undefined) await desktop.requireCapability('asset-naming', 'naming an upload')
    // A desktop before this ignores withoutCopy and copies the file.
    if (input.withoutCopy) await desktop.requireCapability('import-without-copy', 'using a file where it is, without a second copy')
    const naming = { ...(input.label !== undefined ? { label: input.label } : {}), ...(input.note !== undefined ? { note: input.note } : {}) }
    if (input.filePath) {
      const r = await desktop.post<{ asset: unknown; copied?: boolean }>('/agent/assets/upload', {
        projectId: input.projectId,
        filePath: input.filePath,
        type: input.type ?? uploadKind(input.filePath),
        ...folderBody(input.folderId),
        ...naming,
        ...(input.withoutCopy ? { withoutCopy: true } : {}),
      })
      return ok(r)
    }
    if (input.type === 'video' || input.type === 'audio') {
      throw new Error(
        `dataUrl uploads are image-only — pass a filePath to import ${input.type === 'audio' ? 'an audio file' : 'a video clip'}.`
      )
    }
    const r = await desktop.post<{ asset: unknown }>('/agent/assets/upload-base64', {
      projectId: input.projectId,
      dataUrl: input.dataUrl,
      ...folderBody(input.folderId),
      ...naming,
    })
    return ok(r)
  },
}


export const updateAsset: Operation<{ projectId: string; assetId: string; label?: string; note?: string; proxy?: 'make' | 'remove'; playOriginal?: boolean }> = {
  id: 'slates_update_asset',
  description:
    "Rename a file in Media, change its note, or make and remove its proxy (a light copy for smooth playback). The name shows with its code on its card and in lists; the note is stored as its prompt text. UUID or badge code. A note changes only an upload or a picture saved from an external host; a generated asset keeps the prompt that made it but can still be renamed. " +
    "For a clip, proxy:\"make\" makes its proxy (a lighter copy the timeline and the Viewer play; export reads the original; a failed one again) and proxy:\"remove\" deletes it; playOriginal:true plays the camera file and keeps the proxy, false goes back. Make one only when the user said yes: slates_get_timeline's notices say which clips need one. Answers the clip's proxy state.",
  input: z
    .object({
      projectId: z.string().uuid(),
      assetId: z.string().min(1),
      label: assetLabelField.optional(),
      note: assetNoteField.optional(),
      proxy: z.enum(['make', 'remove']).optional().describe("A clip's proxy: make it (only on the user's yes) or remove it."),
      playOriginal: z.boolean().optional().describe('A clip with a proxy: true plays the camera file instead, false the proxy again.'),
    })
    .strict()
    .refine((d) => d.label !== undefined || d.note !== undefined || d.proxy !== undefined || d.playOriginal !== undefined, {
      message: 'Pass a label, a note, proxy or playOriginal',
    }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    const naming = input.label !== undefined || input.note !== undefined
    const proxying = input.proxy !== undefined || input.playOriginal !== undefined
    if (naming) await desktop.requireCapability('asset-naming', 'naming an asset')
    if (proxying) await desktop.requireCapability('proxies', "a clip's proxy")
    const id = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId)
    const result: Record<string, unknown> = {}
    if (naming) {
      const { asset, noteLeftOut } = await desktop.post<{ asset: Record<string, unknown>; noteLeftOut?: string }>('/agent/assets/update', {
        assetId: id,
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      })
      result.asset = { ...compactAsset(asset), note: asset.prompt }
      if (noteLeftOut) result.noteLeftOut = noteLeftOut
    }
    if (proxying) {
      const { proxy } = await desktop.post<{ proxy: unknown }>('/agent/assets/proxy', {
        assetId: id,
        ...(input.proxy !== undefined ? { action: input.proxy } : {}),
        ...(input.playOriginal !== undefined ? { playOriginal: input.playOriginal } : {}),
      })
      result.assetId = id
      result.proxy = proxy
    }
    return ok(result)
  },
}


// ── Folders ─────────────────────────────────────────────────────

export const listFolders: Operation<{ projectId: string }> = {
  id: 'slates_list_folders',
  description: 'List asset folders in a project.',
  input: z.object({ projectId: z.string().uuid() }),
  async run(input, ctx) {
    return ok(await ctx.desktop().get('/agent/folders', { projectId: input.projectId }))
  },
}


export const createFolder: Operation<{ projectId: string; name: string }> = {
  id: 'slates_create_folder',
  description: 'Create a new asset folder in a project.',
  input: z.object({
    projectId: z.string().uuid(),
    name: z.string().min(1).max(120),
  }),
  async run(input, ctx) {
    return ok(
      await ctx
        .desktop()
        .post('/agent/folders', { projectId: input.projectId, name: input.name })
    )
  },
}


export const moveAssetsToFolder: Operation<{ assetIds: string[]; folderId: string | null }> = {
  id: 'slates_move_assets_to_folder',
  description: 'Move one or more assets into a folder, or to the project root (folderId=null).',
  input: z.object({
    assetIds: z.array(z.string().uuid()).min(1).describe(ASSET_UUID_ONLY),
    folderId: z.string().uuid().nullable(),
  }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/folders/move-assets', input))
  },
}


export const setAssetFavorite: Operation<{ assetId: string; favorite: boolean }> = {
  id: 'slates_set_asset_favorite',
  description:
    'Mark or unmark one asset as a favorite. The heart persists on the card in the app, and slates_list_assets reports it as isFavorite.',
  input: z.object({
    assetId: z.string().uuid().describe(ASSET_UUID_ONLY),
    favorite: z.boolean(),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('asset-favorite', 'favorites')
    return ok(await ctx.desktop().post('/agent/assets/favorite', input))
  },
}


export const exportAssets: Operation<{ assetIds: string[]; directory: string }> = {
  id: 'slates_export_assets',
  description:
    'Copy the ORIGINAL files of one or more assets (images, clips or audio) into a directory on this machine, named by their codes (IMG-A12.png). Never overwrites: a clash gets -2, -3. The project is untouched. Works for an image-only project with no shot, video or timeline. Returns each exported path and any asset whose file is missing.',
  input: z.object({
    assetIds: z.array(z.string().uuid()).min(1).describe(ASSET_UUID_ONLY),
    directory: absolutePath('directory').describe('Absolute path; created if it does not exist.'),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('asset-export', 'exporting media')
    return ok(await ctx.desktop().post('/agent/assets/export', input))
  },
}


export const listPins: Operation<{ projectId: string }> = {
  id: 'slates_list_pins',
  description:
    "List a project's pinned references: the images kept in the dock's Pinned section, one click from the prompt. A pin attaches nothing to a generation by itself.",
  input: z.object({ projectId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('pins', 'pinned references')
    return ok(await ctx.desktop().get('/agent/pins', { projectId: input.projectId }))
  },
}


export const pinReferences: Operation<{ projectId: string; assetIds: string[] }> = {
  id: 'slates_pin_references',
  description:
    'Pin one or more images to the dock\'s Pinned section (UUIDs or badge codes like IMG-A8). Already-pinned ones are reported, not doubled. Pinning keeps a picture at hand; pass it as a reference to a generation to actually use it.',
  input: z.object({
    projectId: z.string().uuid(),
    assetIds: z.array(z.string().min(1)).min(1).describe('Image assets, UUIDs or badge codes.'),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('pins', 'pinned references')
    const resolved = await resolveAssetRefs(ctx, input.projectId, input.assetIds)
    return ok(await ctx.desktop().post('/agent/pins', { projectId: input.projectId, assetIds: input.assetIds.map((r) => resolved.id(r)) }))
  },
}


export const unpinReference: Operation<{ projectId: string; assetId: string }> = {
  id: 'slates_unpin_reference',
  description: 'Take one image off the dock\'s Pinned section. The image stays in the project.',
  input: z.object({ projectId: z.string().uuid(), assetId: z.string().min(1).describe('UUID or badge code.') }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('pins', 'pinned references')
    const resolved = await resolveAssetRefs(ctx, input.projectId, [input.assetId])
    return ok(await ctx.desktop().post('/agent/pins/remove', { projectId: input.projectId, assetId: resolved.id(input.assetId) }))
  },
}


/** Asset ids for a move or a copy. An id names its asset in any project; a badge code only inside its own. */
async function idsInSource(ctx: OperationContext, sourceProjectId: string | undefined, refs: string[]): Promise<string[]> {
  if (sourceProjectId) {
    const resolved = await resolveAssetRefs(ctx, sourceProjectId, refs)
    return refs.map((ref) => resolved.get(ref)?.id ?? ref)
  }
  const codes = refs.filter((ref) => !UUID_RE.test(ref.trim()))
  if (codes.length) throw new Error(`${codes.join(', ')}: a badge code belongs to one project. Pass sourceProjectId, or the asset's id.`)
  return refs.map((ref) => ref.trim())
}


export const moveAssetsToProject: Operation<{
  sourceProjectId?: string
  assetIds: string[]
  targetProjectId: string
}> = {
  id: 'slates_move_assets_to_project',
  description:
    'Move assets (images, videos, audio) out of one project into another. The media files move on disk into the destination project folder — this is a real re-home, not a copy. Moved assets leave whatever gallery folder they were in and are issued fresh badge codes in the destination.',
  input: z.object({
    sourceProjectId: z.string().uuid().optional().describe('The project they are in now. Needed for badge codes; leave it out when every assetId is an id.'),
    assetIds: z.array(z.string().min(1)).min(1),
    targetProjectId: z.string().uuid(),
  }),
  async run(input, ctx) {
    if (input.sourceProjectId === input.targetProjectId) {
      throw new Error('sourceProjectId and targetProjectId are the same — nothing to move.')
    }
    const assetIds = await idsInSource(ctx, input.sourceProjectId, input.assetIds)
    const result = await ctx.desktop().post<{
      moved?: number
      externalClipRefs?: Array<{ projectId: string; projectName: string; clipCount: number }>
    }>('/agent/assets/move-to-project', {
      assetIds,
      targetProjectId: input.targetProjectId,
      // Sent so the route can ENFORCE it. resolveAssetRefs only validates
      // badge codes against the source project — a raw UUID passes straight
      // through, so without this a caller could move an asset out of a
      // project it never named.
      sourceProjectId: input.sourceProjectId,
    })

    // Timeline clips key media by PATH, so the move repointed edits in OTHER
    // projects at files that now live inside the destination — and deleting the
    // destination deletes those files. Say it in the TEXT, not just the data:
    // an agent summarising this result must be able to pass the warning on.
    const refs = result.externalClipRefs ?? []
    if (refs.length > 0) {
      const clips = refs.reduce((n, r) => n + r.clipCount, 0)
      const where = refs.map((r) => `"${r.projectName}"`).join(', ')
      return ok(
        result,
        `${JSON.stringify(result)}\n\n⚠️ ${clips} timeline clip(s) in ${where} now reference the moved ` +
          `file(s) inside the destination project. Deleting the destination project would break those ` +
          `edits. Tell the user — this is the one cross-project reference Slates allows.`
      )
    }
    return ok(result)
  },
}


export const copyAssetsToProject: Operation<{
  sourceProjectId?: string
  assetIds: string[]
  targetProjectId: string
}> = {
  id: 'slates_copy_assets_to_project',
  description:
    'Copy assets (images, videos, audio) from one project into another. The originals stay exactly where they are — new files, new rows, new badge codes in the destination. Use this instead of slates_move_assets_to_project when the asset is already in use where it lives: an image that is a character, location or look picture, or sits in a board frame, CANNOT be moved out (that would leave the other project pointing at a file it no longer owns), but it can always be copied. Lineage is not copied; the copy starts clean.',
  input: z.object({
    sourceProjectId: z.string().uuid().optional().describe('The project they are in now. Needed for badge codes; leave it out when every assetId is an id.'),
    assetIds: z.array(z.string().min(1)).min(1),
    targetProjectId: z.string().uuid(),
  }),
  async run(input, ctx) {
    if (input.sourceProjectId === input.targetProjectId) {
      throw new Error('sourceProjectId and targetProjectId are the same — nothing to copy.')
    }
    const assetIds = await idsInSource(ctx, input.sourceProjectId, input.assetIds)
    return ok(
      await ctx.desktop().post('/agent/assets/copy-to-project', {
        assetIds,
        targetProjectId: input.targetProjectId,
        // Enforced route-side for the same reason as the move op: resolveAssetRefs
        // only validates badge codes, so a raw UUID would otherwise let a caller
        // copy out of a project it never named.
        sourceProjectId: input.sourceProjectId,
      })
    )
  },
}


export const moveEntityToProject: Operation<{
  kind?: 'library' | 'character' | 'environment' | 'style'
  entityId: string
  targetProjectId: string
}> = {
  id: 'slates_move_entity_to_project',
  description:
    "Move a Library item (a character, location, product, look…) into another project, taking every image it references with it; it lands in the target's category of the same name. This is the fix when slates_move_assets_to_project refuses an asset because a Library item still uses it: the image can't leave on its own, but the whole item can. Refuses (rather than cascading) if one of its images is also used by something else; then use slates_copy_library_item_to_project to copy the whole item, or slates_copy_assets_to_project for the images alone. mentioningShots lists this project's Shots that mention it: they keep the words and fire without it until it comes back. Board frames are not movable this way; moving a frame's image out would empty the shot.",
  input: z.object({
    kind: z
      .enum(['library', 'character', 'environment', 'style'])
      .optional()
      .describe('Optional and ignored: every value means a Library item. Kept for older callers.'),
    entityId: z.string().uuid(),
    targetProjectId: z.string().uuid(),
  }),
  async run(input, ctx) {
    // 1.5.8 refuses an omitted or 'library' kind; only a legacy kind reaches it.
    if (input.kind === undefined || input.kind === 'library') {
      await ctx.desktop().requireCapability('library', 'the Library')
    }
    return ok(await ctx.desktop().post('/agent/entities/move-to-project', input))
  },
}


// ── The sheet tools: a picture made for a Library item ──────────

export const generateCharacterIdentity: Operation<{
  characterId: string
  projectId: string
  baseAssetId: string
  expression?: string
  userNotes?: string
  model?: 'nano-banana-3' | 'gpt-image-2-6-flare' | 'gpt-image-2-6-sunburst' | 'seedream-5-5'
  confirm?: boolean
  approvedCredits?: number
  requestId?: string
}> = {
  id: 'slates_generate_character_identity',
  billable: true,
  description:
    "Generate one identity sheet (a portrait plus front and back full-body views) from a base portrait and bind it as the item's canonical picture. Works on a character or any Library thing; the item must exist (slates_create_library_item). Craft: slates-character-identity. " +
    confirmGateSentence('a base portrait, which every call has'),
  input: z.object({
    characterId: z.string().uuid().describe('A character, or the id of any Library thing: both sheet tools run on any thing, and the result binds as its image.'),
    projectId: z.string().uuid(),
    baseAssetId: z.string().uuid().describe('The base portrait asset the identity is generated from. ' + ASSET_UUID_ONLY),
    expression: z.string().max(200).optional().describe(SHEET_EXPRESSION_PARAM),
    userNotes: z.string().optional().describe('Extra instruction, e.g. "use the woman on the left".'),
    model: z
      .enum(['nano-banana-3', 'gpt-image-2-6-flare', 'gpt-image-2-6-sunburst', 'seedream-5-5'])
      .optional()
      .describe(`Image model for the sheet. Omit for the sheet tool's seat (${toolModelFor('character-sheet')}), which is what the app's own button uses. A real person's sheet goes on nano-banana-3; otherwise pass another only to compare seats side by side.`),
    confirm: z.boolean().optional().describe(CONFIRM_PARAM),
    approvedCredits: approvedCreditsField,
    requestId: replyIdField.optional().describe(SHEET_REQUEST_ID_PARAM),
  }),
  run: keepingTheSheet(async (input, ctx) => {
    // 🚨 THE ROSTER GATE, WHICH THIS OP NEVER HAD. Its `model` enum offers
    // seats an older desktop does not know, and the handler resolves an unknown
    // id by falling back to the Google/Banana path — so the op would quote one
    // model's price and generate another, silently. Same failure `generateImage`
    // and `editImage` gate against; this op was simply missed when the gate was
    // introduced, and the 2.5 swap is what makes it reachable in practice.
    requireGuideRead(ctx, input.model ?? toolModelFor('character-sheet'))
    const face = askForExpression(await sheetItem(ctx, input), input)
    if (face) return ok(face, face.message)
    const desktopSeat = await desktopModelId(ctx.desktop(), input.model, `${input.model} character identity`)
    const sentModel = desktopSeat.model
    // 1.5.8 renders an unnamed model as Nano Banana 2 and every model at 2k, so
    // an unnamed or GPT Image seat needs a desktop that renders the seat quoted.
    if (!input.model || isGptImageModel(input.model)) {
      await ctx.desktop().requireCapability('sheet-tool-seats', 'sheet tools on the default image seat')
    }
    const seat = await sheetSeatFor(ctx.desktop(), 'character-sheet', input.model)
    const quote = await sheetConfirmGate(ctx, input, seat, () => characterSheetInputCount(ctx, input))
    if (quote) return quote
    approvedSpend(ctx)
    const made = await buySheet(ctx.desktop(), 'slates_generate_character_identity', '/agent/characters/generate-identity', {
      characterId: input.characterId,
      projectId: input.projectId,
      baseAssetIds: [input.baseAssetId],
      userNotes: sheetNotes(input),
      model: sentModel,
    }, input.requestId)
    const underway = sheetUnderway(made)
    if (underway) return ok(made, underway)
    const substitution = desktopSeat.note || seat.note
    return ok(made, `${substitution ? `${substitution} ` : ''}${JSON.stringify(made)}`)
  }),
}


export const generateEnvironmentPlate: Operation<{
  environmentId: string
  projectId: string
  baseAssetId?: string
  userNotes?: string
  confirm?: boolean
  approvedCredits?: number
  requestId?: string
}> = {
  id: 'slates_generate_environment_plate',
  billable: true,
  description:
    "Generate one clean, empty establishing image of a place from an optional base image and bind it as the item's canonical picture. Works on a location or any Library thing; the item must exist (slates_create_library_item). " +
    confirmGateSentence('a base image'),
  input: z.object({
    environmentId: z.string().uuid().describe('A location, or the id of any Library thing: both sheet tools run on any thing, and the result binds as its image.'),
    projectId: z.string().uuid(),
    baseAssetId: z
      .string()
      .uuid()
      .optional()
      .describe('Optional base image to establish from (e.g. a rough location shot).'),
    userNotes: z.string().optional(),
    confirm: z.boolean().optional().describe(CONFIRM_PARAM),
    approvedCredits: approvedCreditsField,
    requestId: replyIdField.optional().describe(SHEET_REQUEST_ID_PARAM),
  }),
  async run(input, ctx) {
    requireGuideRead(ctx, toolModelFor('environment-plate'))
    // 1.5.8 always renders the plate on Nano Banana 2 at 2k, never the seat quoted.
    await ctx.desktop().requireCapability('sheet-tool-seats', 'sheet tools on the default image seat')
    const seat = await sheetSeatFor(ctx.desktop(), 'environment-plate', undefined)
    // The plate's render sends the base image and nothing else.
    const quote = await sheetConfirmGate(ctx, input, seat, async () => (input.baseAssetId ? 1 : 0))
    if (quote) return quote
    approvedSpend(ctx)
    const made = await buySheet(ctx.desktop(), 'slates_generate_environment_plate', '/agent/environments/generate-plate', {
      environmentId: input.environmentId,
      projectId: input.projectId,
      baseAssetIds: input.baseAssetId ? [input.baseAssetId] : [],
      userNotes: input.userNotes,
    }, input.requestId)
    const underway = sheetUnderway(made)
    if (underway) return ok(made, underway)
    return ok(made, `${seat.note ? `${seat.note} ` : ''}${JSON.stringify(made)}`)
  },
}


// ── Storyboards ─────────────────────────────────────────────────

export const listStoryboards: Operation<{ projectId: string }> = {
  id: 'slates_list_storyboards',
  description: 'List the boards (storyboards) in a Slates project.',
  input: z.object({ projectId: z.string().uuid() }),
  async run(input, ctx) {
    return ok(await ctx.desktop().get('/agent/storyboards', { projectId: input.projectId }))
  },
}


export const createStoryboard: Operation<{
  projectId: string
  name: string
  description?: string
}> = {
  id: 'slates_create_storyboard',
  description:
    'Create a new board (storyboard) with a default first scene. Returns the board record.',
  input: z.object({
    projectId: z.string().uuid(),
    name: z.string().min(1).max(80),
    description: z.string().optional(),
  }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/storyboards', input))
  },
}


export const getStoryboardWithFrames: Operation<{ storyboardId: string }> = {
  id: 'slates_get_storyboard_with_frames',
  // 🚨 ONE BOARD, TWO READERS. Every frame carries its Shots — the same rows,
  // in the same order, that the user is looking at. Before this the agent got
  // scenes and frames with no Shots, so the user read an arranged board while
  // the agent read an unordered pile.
  description:
    "Deep-fetch a board: every scene, every slot, and the SHOT in each slot — its script line, references, model, params and takes — plus the piece's variety distribution. This is the same board, in the same order, that the user is reading.",
  input: z.object({ storyboardId: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    const [storyboard, scenes] = await Promise.all([
      desktop.get<{ storyboard: unknown }>('/agent/storyboards/get', { id: input.storyboardId }),
      desktop.get<{
        scenes: unknown[]
        variety: VarietyReport | null
        varietySummary: string
      }>('/agent/scenes/full', { storyboardId: input.storyboardId }),
    ])
    return okWith(
      { ...storyboard, scenes: scenes.scenes, variety: scenes.variety },
      describeVarietyReport(scenes.variety)
    )
  },
}


export const addScene: Operation<{ storyboardId: string; name: string; position?: number }> = {
  id: 'slates_add_scene',
  description: 'Add a new scene to a board.',
  input: z.object({
    storyboardId: z.string().uuid(),
    name: z.string().min(1).max(120),
    position: z.number().int().min(0).optional(),
  }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/scenes', input))
  },
}


export const addFrame: Operation<{
  projectId: string
  storyboardId: string
  sceneId: string
  assetId: string
  shotLabel?: string
  notes?: string
  position?: number
}> = {
  id: 'slates_add_frame',
  // ⚠️ THIS OP AND `slates_create_shot({ frameId })` NOW OVERLAP: two doors to
  // "put something in a scene". Naming the wart is cheaper than merging them
  // mid-release. Use THIS one only to park an existing picture; use
  // slates_create_shot to write a beat, which is almost always what you want.
  description:
    'Park an EXISTING image in a scene as a new slot. It creates a Shot for that picture automatically, because a scene is a list of Shots. To write a beat — line, references, model, prompt — use slates_create_shot instead; it needs no image and files itself.',
  input: z.object({
    projectId: z.string().uuid(),
    storyboardId: z.string().uuid(),
    sceneId: z.string().uuid(),
    assetId: z.string().uuid().describe(ASSET_UUID_ONLY),
    shotLabel: z.string().optional(),
    notes: z.string().optional(),
    position: z.number().int().min(0).optional(),
  }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/frames', input))
  },
}


// ── CRUD completion (agent API v1 routes — no capability check) ─

export const updateProject: Operation<{ id: string; name?: string; description?: string }> = {
  id: 'slates_update_project',
  description: 'Update a Slates project\'s name and/or description.',
  input: z.object({
    id: z.string().uuid(),
    name: z.string().min(1).max(120).optional(),
    description: z.string().optional(),
  }),
  async run(input, ctx) {
    return ok(
      await ctx.desktop().post('/agent/projects/update', {
        id: input.id,
        data: { name: input.name, description: input.description },
      })
    )
  },
}


export const deleteProject: Operation<{ id: string; confirm?: boolean }> = {
  id: 'slates_delete_project',
  description:
    'Permanently delete a Slates project, including its assets and boards. On newer apps only folders Slates can prove belong to the project are removed. Tell the user where foldersLeft (could not remove) and foldersNotTouched (may be backups) are. Newer apps refuse while the project is generating or saving a file. Set confirm=true only after the user explicitly agrees.',
  input: z.object({
    id: z.string().uuid(),
    confirm: z.boolean().optional().describe('Set true only after the user explicitly OKs the deletion.'),
  }),
  async run(input, ctx) {
    if (!input.confirm) {
      return ok({
        requires_confirm: true,
        message:
          'Deleting a project permanently removes its assets, boards and project files. Set confirm=true only after the user explicitly agrees.',
      })
    }
    const r = await ctx.desktop().post<{ deleted: string; foldersLeft?: string[]; foldersNotTouched?: string[] }>('/agent/projects/delete', { id: input.id })
    const left = r.foldersLeft?.length ? ` Could not remove: ${r.foldersLeft.join(', ')}.` : ''
    const backups = r.foldersNotTouched?.length ? ` May be backups and were left in place: ${r.foldersNotTouched.join(', ')}.` : ''
    return left || backups ? ok(r, `Project deleted.${left}${backups} Tell the user where these folders are.`) : ok(r)
  },
}


export const getProjectDirectory: Operation<{ id: string }> = {
  id: 'slates_get_project_directory',
  description:
    'Get the absolute on-disk folder of a Slates project — useful for choosing an export outputPath default (e.g. <dir>/exports/final.mp4).',
  input: z.object({ id: z.string().uuid() }),
  async run(input, ctx) {
    return ok(await ctx.desktop().get('/agent/projects/location', { id: input.id }))
  },
}


/** What both relocation routes answer: the folder the project now uses, and
 *  the one its files could not all be removed from, when that happened. */
function relocated(r: { directory?: string; leftBehind?: string }, done: string): OperationResult {
  const text = r.leftBehind
    ? `${done} to ${r.directory}. Some files could not be removed from ${r.leftBehind}, so both folders exist and the project uses the new one; tell the user, and delete the old folder once nothing holds it open. There is no undo for this move.`
    : `${done} to ${r.directory}.`
  return ok(r, text)
}


export const relocateProject: Operation<{ id: string }> = {
  id: 'slates_relocate_project',
  description:
    "Move a project stored in an older folder into the current projects folder (Settings › Storage's move): its files are copied, every path is pointed at the copy, then the old folder is removed. slates_get_project_directory says where it is now. slates_undo_relocate_project puts it back while Slates stays open. Refused while the project is generating.",
  input: z.object({ id: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('project-relocate', 'moving a project into the current projects folder')
    const r = await desktop.post<{ directory?: string; leftBehind?: string }>('/agent/projects/relocate', { id: input.id })
    const moved = relocated(r, 'Moved the project')
    return r.leftBehind ? moved : { ...moved, text: `${moved.text} slates_undo_relocate_project puts it back until Slates quits.` }
  },
}


export const undoRelocateProject: Operation<{ id: string }> = {
  id: 'slates_undo_relocate_project',
  description:
    "Put a project moved by slates_relocate_project (or Settings › Storage) back in the folder it came from. Works only for the last move, in the same run of Slates, and only while nothing has moved it since.",
  input: z.object({ id: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('project-relocate', 'moving a project back')
    return relocated(await desktop.post<{ directory?: string; leftBehind?: string }>('/agent/projects/relocate-undo', { id: input.id }), 'Moved the project back')
  },
}


export const deleteAsset: Operation<{ id: string }> = {
  id: 'slates_delete_asset',
  description:
    'Permanently delete an asset and its media file. Ask the user first. A newer app refuses if the file plays on a timeline, names the timelines and deletes nothing. Remove its clips first if the user still wants it gone. Slates 1.6.27 and older can delete the file and leave empty clips.',
  input: z.object({ id: z.string().uuid().describe(ASSET_UUID_ONLY) }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/assets/delete', { id: input.id }))
  },
}


export const renameFolder: Operation<{ folderId: string; name: string }> = {
  id: 'slates_rename_folder',
  description: 'Rename an asset folder.',
  input: z.object({
    folderId: z.string().uuid(),
    name: z.string().min(1).max(120),
  }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/folders/rename', { id: input.folderId, name: input.name }))
  },
}


export const deleteFolder: Operation<{ folderId: string }> = {
  id: 'slates_delete_folder',
  description: 'Delete an asset folder. Its files return to No folder. To delete individual files, call slates_delete_asset. The app\'s separate folder-with-files action can remove files without checking timelines.',
  input: z.object({ folderId: z.string().uuid() }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/folders/delete', { id: input.folderId }))
  },
}


export const setFolderCover: Operation<{ folderId: string; assetId: string | null }> = {
  id: 'slates_set_folder_cover',
  description: 'Set the cover image of an asset folder (or clear it with assetId=null).',
  input: z.object({
    folderId: z.string().uuid(),
    assetId: z.string().uuid().nullable().describe(ASSET_UUID_ONLY),
  }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/folders/set-cover', input))
  },
}

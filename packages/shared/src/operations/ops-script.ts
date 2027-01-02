import { resolveAssetRefs } from './asset-refs.js'
import { ok, okWith, type Operation, type OperationContext } from './op-contract.js'
import { namedShot, shotWritePrice } from './shot-helpers.js'
import { z } from 'zod/v3'

// ── The script (overhaul §4.9 "The script IS the shots", P2.4a) ───────
// A scene owns ONE continuous text and a Shot with words is a RANGE of it;
// the Shot's `line` mirrors the range. The agent edits the same document
// through the same operations the Script page uses (rule 8). Offsets are
// character positions into the scene's script as `slates_get_script_document` returns
// it; read before you write, because every edit moves what follows it.

const variationSchema = z.object({
  storyboardId: z.string().uuid(),
  expectedRevision: z.number().int().nonnegative().describe('The revision from slates_get_script_document; a stale one is refused.'),
  name: z.string().min(1),
  choices: z.array(z.object({ sectionId: z.string().uuid(), alternativeId: z.string().uuid() })).describe('One saved version per section, ids from slates_get_script_sections.'),
  arrangement: z.array(z.object({ sectionId: z.string().uuid(), alternativeId: z.string().uuid() })).optional(),
  itemOverrides: z.array(z.object({ from: z.string().uuid(), to: z.string().uuid(), voice: z.enum(['keep','replace']) })).optional()
    .describe("Swap one Library item for another of the same kind and role, a person for a person, a location for a location (item ids). voice keep: the replaced item's voice stays on the Shots it speaks in; replace: it does not carry over."),
  assetOverrides: z.array(z.object({ from: z.string().min(1), to: z.string().min(1) })).optional()
    .describe('Swap one asset for another of the same type (ids or badge codes).'),
  idempotencyKey: z.string().min(1).optional().describe('Required to create: a retry with the same key and choices returns the same Board.'),
})

export const previewScriptVariation: Operation<z.infer<typeof variationSchema>> = {
  id: 'slates_preview_script_variation', description: 'Preview explicit version choices (one saved version per section) and independent ID-based reference replacements without writes or generation. An optional ordered arrangement supports repetition and omission. Returns composed requests, custom-prompt/reference warnings, a quote, and a plan marking each shot reuse (a finished take with matching inputs exists) or new. Inspect only the combinations you need.',
  input: variationSchema,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents and variations')
    return ok(await ctx.desktop().post('/agent/script/variation-preview', await resolveVariationRefs(input, ctx)))
  },
}

export const createScriptVariation: Operation<z.infer<typeof variationSchema>> = {
  id: 'slates_create_script_variation', description: 'Materialize one reviewed variation as an independent Board with local shot IDs and lineage. Pass idempotencyKey: a retry with the same key returns the same Board. Returns a quote through the normal request service. No media generation or implicit take reuse.',
  input: variationSchema,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents and variations')
    return ok(await ctx.desktop().post('/agent/script/variation-create', await resolveVariationRefs(input, ctx)))
  },
}

async function resolveVariationRefs(input: z.infer<typeof variationSchema>, ctx: OperationContext): Promise<z.infer<typeof variationSchema>> {
  if (!input.assetOverrides?.length) return input
  const { storyboard } = await ctx.desktop().get<{ storyboard: { projectId: string } }>('/agent/storyboards/get', { id: input.storyboardId })
  const assets = await resolveAssetRefs(ctx, storyboard.projectId, input.assetOverrides.flatMap(o => [o.from, o.to]))
  return { ...input, assetOverrides: input.assetOverrides.map(o => ({ from: assets.id(o.from), to: assets.id(o.to) })) }
}

export const getScriptUses: Operation<{ sectionId: string }> = {
  id: 'slates_get_script_uses',
  description: 'Review each reused passage before updating it: current and proposed words, destination revision, and local-edit conflicts. Pass only explicitly selected non-conflicting uses to slates_update_script_section (updateUses). sectionId comes from slates_get_script_sections.',
  input: z.object({ sectionId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')
 return ok(await ctx.desktop().get('/agent/script/uses', input)) },
}

export const getShotInputs: Operation<{ projectId: string; shotId: string }> = {
  id: 'slates_get_shot_inputs',
  description: 'Read this Shot\'s take input history and the finished takes elsewhere in the project made from its exact inputs; add one free with slates_reuse_shot_take. Earlier and unknown inputs remain playable but never count as a match. No generation.',
  input: z.object({ projectId: z.string().uuid(), shotId: z.string() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')
 return ok(await ctx.desktop().get('/agent/shots/inputs', input)) },
}

export const reuseShotTake: Operation<{ projectId: string; shotId: string; assetId: string }> = {
  id: 'slates_reuse_shot_take',
  description: 'Explicitly link a take with matching saved request and recipe inputs to this shot. Keeps the original generation and independent shot recipe. Input changes are rechecked before reuse; costs no credits. Find candidates with slates_get_shot_inputs; slates_refile_take moves a take instead.',
  input: z.object({ projectId: z.string().uuid(), shotId: z.string(), assetId: z.string().describe('Asset UUID or badge code from compatibleTakes.') }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')

    const assets = await resolveAssetRefs(ctx, input.projectId, [input.assetId])
    const shotId = await namedShot(ctx.desktop(), input.shotId, input.projectId)
    return ok(await ctx.desktop().post('/agent/shots/reuse-take', { ...input, shotId, assetId: assets.id(input.assetId) }))
  },
}

export const getScriptSections: Operation<{ storyboardId: string }> = {
  id: 'slates_get_script_sections', description: 'Read free-named script sections, anchored fragments, saved versions and local-change state.',
  input: z.object({ storyboardId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')
 const data = await ctx.desktop().get('/agent/script/sections', input); return ok(data, 'Script sections read.') },
}

const sectionInput = z.object({
  storyboardId: z.string().uuid(),
  expectedRevision: z.number().int().min(0).describe('The revision from slates_get_script_document; a stale one is refused.'),
  action: z.enum(['create', 'alternative', 'choose', 'save', 'reuse', 'updateUses', 'rename', 'archive', 'tags']),
  sectionId: z.string().uuid().optional().describe('Every action except create.'),
  alternativeId: z.string().uuid().optional(),
  parentId: z.string().uuid().optional().describe('create: a section that contains this passage.'),
  label: z.string().optional().describe('The name: required for create and alternative, and for rename.'),
  tags: z.array(z.string()).max(20).optional().describe('Free tags for action tags; replaces the list.'),
  target: z.object({ sceneId: z.string().uuid(), at: z.number().int().min(0), expectedRevision: z.number().int().min(0) }).optional()
    .describe("reuse: the scene the copy goes into, the place in its text, and that board's document revision."),
  uses: z.array(z.object({ sectionId: z.string().uuid(), expectedRevision: z.number().int().min(0) })).optional()
    .describe('updateUses: the copies to update, with the revisions slates_get_script_uses returns.'),
  fragments: z.array(z.object({ sceneId: z.string().uuid(), start: z.number().int().min(0), end: z.number().int().min(0) })).optional()
    .describe('create: the passage, as ranges of scene text.'),
})

export const changeScriptSection: Operation<z.infer<typeof sectionInput>> = {
  id: 'slates_update_script_section', description: 'Create a free-named section from a selected passage, save the words now on the page as a new version (action alternative), save changes to the shown version (save) or choose another (choose), insert an editable copy (reuse), update unedited copies (updateUses), rename or archive a section or one version (alternativeId), or set its free tags (action tags). Choosing, archiving a section, reuse and updateUses first save the page\'s words and shot bindings into the version that was showing (the page is never unsaved; save remains for an explicit save), and only alternative starts a new version; archiving a section keeps its words, shots and media on the page. Uses the current document revision and never generates media. Partial crossing sections are refused.',
  input: sectionInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script-documents', 'script documents')
    const scope = input.target ? { sceneId: input.target.sceneId } : { storyboardId: input.storyboardId }
    const before = ['choose', 'reuse', 'archive'].includes(input.action) ? await scriptShotSnapshot(desktop, scope) : null
    const data = await desktop.post('/agent/script/sections', input)
    const price = await scriptWritePrice(desktop, scope, before)
    return ok(data, `Script section updated.${price}`)
  },
}

export const getScriptSuggestions: Operation<{ storyboardId: string }> = {
  id: 'slates_get_script_suggestions', description: 'Read suggested replacements on a script: pending ones first (stale when their words changed since), then recent accepted or dismissed ones.',
  input: z.object({ storyboardId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')
    return ok(await ctx.desktop().get('/agent/script/suggestions', input), 'Script suggestions read.') },
}

const suggestionInput = z.object({
  storyboardId: z.string().uuid(), expectedRevision: z.number().int().min(0), action: z.enum(['create', 'accept', 'dismiss']),
  suggestions: z.array(z.object({ sceneId: z.string().uuid(), start: z.number().int().min(0), end: z.number().int().min(0),
    original: z.string().describe('The exact words now at start to end.'), replacement: z.string(), note: z.string().max(500).optional().describe('One line on why.') })).min(1).max(20).optional(),
  suggestionId: z.string().uuid().optional(),
})

export const changeScriptSuggestions: Operation<z.infer<typeof suggestionInput>> = {
  id: 'slates_update_script_suggestions', description: 'Suggest better words for a passage without changing it; the person accepts or dismisses each one. Use create when asked to suggest or improve an exact passage; it can also accept or dismiss one for them. Each quotes the words it replaces; one whose words change later is stale and will not apply. Accepting is one undoable write. Never generates media.',
  input: suggestionInput,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')
    const desktop = ctx.desktop()
    const scope = { storyboardId: input.storyboardId }
    const before = input.action === 'accept' ? await scriptShotSnapshot(desktop, scope) : null
    const data = await desktop.post('/agent/script/suggestions', input)
    const price = await scriptWritePrice(desktop, scope, before)
    return ok(data, `Script suggestions updated.${price}`)
  },
}

const documentBlocks = z.array(z.object({
  id: z.string().min(1), kind: z.enum(['paragraph', 'heading', 'direction']),
  start: z.number().int().min(0).optional().describe('Leave start and end out: Slates places each block.'), end: z.number().int().min(0).optional(),
  label: z.string().optional(), level: z.union([z.literal(2), z.literal(3)]).optional().describe('For a heading; default 2.'),
  marks: z.array(z.object({ start: z.number().int().min(0), end: z.number().int().min(0), type: z.enum(['strong', 'em']) })).optional(),
}))

type ScriptScope = { sceneId: string } | { storyboardId: string }

type ScriptQuoteDocument = {
  scenes: Array<{ id: string; script: string }>
  shots: Array<{ id: string; sceneId: string; range: [number, number] | null; prompt: string; speaker: string }>
}

/** Compare words and recipe hints, so shifting unchanged text doesn't quote unrelated Shots. */
async function scriptShotSnapshot(
  desktop: ReturnType<OperationContext['desktop']>, scope: ScriptScope, document?: ScriptQuoteDocument,
): Promise<Map<string, string> | null> {
  try {
    if (!await desktop.hasCapability('board-quote')) return null
    if ('sceneId' in scope) {
      const { shots } = await desktop.get<{ shots: Array<{ id: string; line: string }> }>('/agent/script', scope)
      return new Map(shots.map(shot => [shot.id, shot.line]))
    }
    const { scenes, shots } = document ?? await desktop.get<ScriptQuoteDocument>('/agent/script/document', scope)
    const textByScene = new Map(scenes.map(scene => [scene.id, scene.script]))
    return new Map(shots.map(({ id, sceneId, range, prompt, speaker }) =>
      [id, JSON.stringify([range && textByScene.get(sceneId)?.slice(...range), prompt, speaker])]))
  } catch {
    return null
  }
}

async function scriptWritePrice(
  desktop: ReturnType<OperationContext['desktop']>, scope: ScriptScope, before: Map<string, string> | null,
  document?: ScriptQuoteDocument,
): Promise<string> {
  if (!before) return ''
  const after = await scriptShotSnapshot(desktop, scope, document)
  return shotWritePrice(desktop, [...(after ?? [])].filter(([id, line]) => before.get(id) !== line).map(([id]) => ({ id })))
}

export const getScriptDocument: Operation<{ storyboardId?: string; sceneId?: string }> = {
  id: 'slates_get_script_document',
  description: 'Read a script and its revision before editing. Give storyboardId for every scene, Shot and block anchor, and non-spoken heading or direction. Give sceneId for that scene’s text, its rev and the [start, end) offsets and codes of Shots with words. Offsets count UTF-16 characters into the text returned. A Shot with no range has no words on the page yet.',
  input: z.object({ storyboardId: z.string().uuid().optional(), sceneId: z.string().uuid().optional() })
    .refine(({ storyboardId, sceneId }) => storyboardId || sceneId, 'Give storyboardId for the whole board, or sceneId for one scene. slates_list_storyboards gives the board ids.'),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    // A scene beside its board is that scene.
    if (input.sceneId !== undefined) {
      await desktop.requireCapability('script', 'the Script page')
      const r = await desktop.get<{ script: string; shots: unknown[] }>('/agent/script', { sceneId: input.sceneId })
      return okWith(r, `${r.script.length} characters, ${r.shots.length} ranged Shot(s).`)
    }
    await desktop.requireCapability('script-documents', 'script documents')
    return okWith(await desktop.get('/agent/script/document', input), 'Script document read.')
  },
}

const scriptReplacement = z.object({
  sceneId: z.string().uuid(),
  at: z.number().int().min(0).describe('Character offset where the replacement starts.'),
  removed: z.number().int().min(0).describe('Characters to remove there. Use 0 to insert.'),
  text: z.string().describe("Replacement text. Use '' to delete. Blank lines separate paragraphs. Text before a Shot moves its range, text after leaves it, edits inside grow or shrink it. Text at the end extends it unless it starts a new line. Deleting all its words clears its range."),
})

const writeScriptDocumentInput = z.object({
  storyboardId: z.string().uuid().optional().describe('For a board edit: requires expectedRevision and edits.'),
  expectedRevision: z.number().int().min(0).optional().describe('Document revision from slates_get_script_document. Required for a board edit.'),
  edits: z.array(scriptReplacement).optional().describe('Ordered replacements for a board edit. Use [] for a board action with no text edits.'),
  structures: z.array(z.object({ sceneId: z.string().uuid(), blocks: documentBlocks })).optional(),
  move: z.object({ sceneId: z.string().uuid(), blockId: z.string(), delta: z.union([z.literal(-1), z.literal(1)]) }).optional(),
  makeShots: z.array(z.object({ sceneId: z.string().uuid(), start: z.number().int().min(0), end: z.number().int().min(0), waitingShotId: z.string().uuid().optional() })).optional(),
  restoreRevision: z.number().int().min(0).optional(), ensureScene: z.boolean().optional(),
  sceneAction: z.discriminatedUnion('kind', [z.object({ kind: z.literal('split'), sceneId: z.string().uuid(), at: z.number().int().min(0) }), z.object({ kind: z.literal('merge'), sceneId: z.string().uuid() })]).optional(),
  ...scriptReplacement.partial().shape,
  sceneId: scriptReplacement.shape.sceneId.optional().describe('For one replacement. The result includes the new rev and revision.'),
  rev: z.string().optional().describe('For a single scene: the text rev from slates_get_script_document or the last edit.'),
}).refine(({ sceneId, at, removed, text, rev, storyboardId, expectedRevision, edits, ...board }) => sceneId !== undefined
  ? at !== undefined && removed !== undefined && text !== undefined && storyboardId === undefined && edits === undefined && Object.values(board).every((value) => value === undefined)
  : storyboardId !== undefined && expectedRevision !== undefined && edits !== undefined && at === undefined && removed === undefined && text === undefined && rev === undefined,
'Give sceneId, at, removed and text for one replacement, or storyboardId, expectedRevision and edits for a board edit.')

// Give the agent the new text in the same turn. Never replay offsets measured on an earlier draft.
async function refreshConflict(desktop: ReturnType<OperationContext['desktop']>, scope: ScriptScope, error: unknown) {
  if (!(error instanceof Error) || !/SCRIPT_CONFLICT:|the script changed since you read it/i.test(error.message)) throw error
  const path = 'sceneId' in scope ? '/agent/script' : '/agent/script/document'
  const current = await desktop.get(path, scope).catch(() => { throw error })
  return okWith({ updated: false, requires_clarification: true, current },
    'The script changed. Nothing was written. Recalculate the edit from this current text and revision, then send it again.')
}

export const writeScriptDocument: Operation<z.infer<typeof writeScriptDocumentInput>> = {
  id: 'slates_update_script_document',
  description: 'Edit the script and move its Shot ranges with the words. For one replacement, give sceneId, at, removed and text. Pass rev or expectedRevision from the script read to catch a stale edit. For a board, give storyboardId, expectedRevision and edits. Stale writes are refused. The whole board edit follows these rules:\n- edits, structures and makeShots go together, applied in that order. move, sceneAction and restoreRevision each go alone, with edits empty. ensureScene creates an empty scene only if needed and ignores the rest of the call.\n- Offsets are UTF-16 and stay inside the scene’s text. Each edit counts from the text the edit before it left.\n- structures replaces a scene’s whole block list, one entry a scene, and fits its text after the edits. It needs at least one block, and block ids are unique across the document.\n- Give one paragraph for each line of the scene’s text, empty lines too, in order. A paragraph has no label, and Slates works out its start and end.\n- Headings and directions hold no script text: their words go in label, and they stand after the paragraph before them in the list. A heading has level 2 or 3.\n- marks are strong or em, with offsets counted inside their own paragraph or label.\n- A move swaps a block with the one beside it and carries its Shots. It is refused at either end, when a Shot runs across those paragraphs, or when it would separate a saved section.\n- restoreRevision puts back an earlier revision’s text and structure, and is refused when a scene added since holds media or Shots.',
  input: writeScriptDocumentInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    if (input.sceneId !== undefined) {
      await desktop.requireCapability('script', 'the Script page')
      const { sceneId, at, removed, text, rev, expectedRevision } = input
      const before = await scriptShotSnapshot(desktop, { sceneId })
      let r: { script: string }
      try {
        r = await desktop.post('/agent/script/edit', { sceneId, at, removed, text, rev, expectedRevision })
      } catch (error) {
        return refreshConflict(desktop, { sceneId }, error)
      }
      const price = await scriptWritePrice(desktop, { sceneId }, before)
      return ok(r, `Script is now ${r.script.length} characters; every Shot's line follows.${price}`)
    }
    await desktop.requireCapability('script-documents', 'script documents')
    const scope = { storyboardId: input.storyboardId! }
    const before = await scriptShotSnapshot(desktop, scope)
    let r: ScriptQuoteDocument
    try {
      r = await desktop.post('/agent/script/document', input)
    } catch (error) {
      return refreshConflict(desktop, scope, error)
    }
    const price = await scriptWritePrice(desktop, scope, before, r)
    return ok(r, `Script document updated.${price}`)
  },
}

// The document capability predates the Markdown and breakdown routes.
const SCRIPT_MARKDOWN_MIN_VERSION = '1.6.15'

export const readScriptMarkdown: Operation<{ storyboardId: string; readerId?: string }> = {
  id: 'slates_read_script_markdown',
  description: 'Read the board script as anchored Markdown, with its revision, scene and block offsets, Shot ranges, and new human edits. Advances the reader’s cursor. For edits or a shot breakdown, open the job’s playbook first, then read the script. Use slates_get_script_document for structured text and formatting without advancing the cursor.',
  input: z.object({
    storyboardId: z.string().uuid(),
    readerId: z.string().refine(id => id.trim().length > 0).optional()
      .describe('Reuse a stable reader ID to track human edits independently. Defaults to default.'),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'Reading script Markdown', SCRIPT_MARKDOWN_MIN_VERSION)
    return okWith(await ctx.desktop().post('/agent/script/read', input), 'Script Markdown read and reader cursor advanced.')
  },
}

export const proposeScriptMarkdown: Operation<{ storyboardId: string; boardRevision: number; markdown: string }> = {
  id: 'slates_propose_script_markdown',
  description: 'Suggest a rewrite of the whole script as a set of changes the person accepts or dismisses. It takes the board’s anchored Markdown, text and formatting. Returns the group ID and redlines, or a null group ID if nothing changed. Read with slates_read_script_markdown first and preserve scene anchors in order. For exact passage suggestions use slates_update_script_suggestions. For a direct text edit use slates_update_script_document.',
  input: z.object({
    storyboardId: z.string().uuid(),
    boardRevision: z.number().int().nonnegative().describe('The revision returned by slates_read_script_markdown. Stale revisions are refused.'),
    markdown: z.string().describe('The full revised Markdown, with the scene anchor comments in their original order.'),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'Proposing script Markdown edits', SCRIPT_MARKDOWN_MIN_VERSION)
    const data = await ctx.desktop().post<{ groupId: string | null }>('/agent/script/write', input)
    return ok(data, data.groupId ? 'Script Markdown edits proposed for review.' : 'The proposed Markdown matches the script.')
  },
}

const shotBreakdownInput = z.object({
  storyboardId: z.string().uuid(),
  boardRevision: z.number().int().nonnegative().describe('The revision returned by slates_read_script_markdown. Stale revisions are refused.'),
  ranges: z.array(z.object({ sceneId: z.string().uuid(), start: z.number().int().nonnegative(), end: z.number().int().positive() })).min(1)
    .describe('Non-overlapping UTF-16 ranges [start, end) in scene text. Include each affected Shot in full.'),
  options: z.array(z.object({
    name: z.string().refine(name => name.trim().length > 0),
    rationale: z.string(),
    cuts: z.array(z.object({ sceneId: z.string().uuid(), at: z.number().int().positive() }))
      .describe('UTF-16 cut offsets between words inside the affected ranges. An empty list leaves each range as one segment.'),
  })).min(2).refine(options => new Set(options.map(option => option.name)).size === options.length)
    .describe('At least two distinctly named cut options.'),
})

export const proposeShotBreakdown: Operation<z.infer<typeof shotBreakdownInput>> = {
  id: 'slates_propose_shot_breakdown',
  description: 'Save alternative ways to cut script passages into Shots for the creator to review in Slates. Returns the proposal ID, options, existing Shot ranges and a preview of settings each merge would discard. The script and Shots change only when the creator applies an option. For immediate Shot creation from ranges, use slates_update_script_document.',
  input: shotBreakdownInput,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'Proposing a shot breakdown', SCRIPT_MARKDOWN_MIN_VERSION)
    return ok(await ctx.desktop().post('/agent/script/propose-breakdown', input), 'Shot breakdown proposed for review.')
  },
}

export const makeShotFromScript: Operation<{
  sceneId: string
  start: number
  end: number
  waitingShotId?: string | null
  perParagraph?: boolean
}> = {
  id: 'slates_make_shot_from_script',
  description:
    "Turn a selected passage of a scene's script into Shots, as the Script page's popover does; get start and end offsets from slates_get_script_document with sceneId. The action follows what the selection touches: Make shot when the selection touches no Shot; Split when it lies inside one Shot (the Shot keeps its first piece and its takes, every other piece becomes a new Shot after it); Extend when it crosses one Shot's edge; Merge when it spans several (the first takes the whole span, including unshot text between them). The others give up their words. A Shot holding a take (finished or generating), a prompt, a reference or a picture stays and waits for text. A completely blank Shot is removed. Pass `waitingShotId` to give a Shot that has no words yet (made on the Board, split off a take) the selected text instead. `perParagraph: true` over several unshot paragraphs makes one Shot per paragraph. A new Shot is filed after every ranged Shot whose words start before it.",
  input: z.object({
    sceneId: z.string().uuid(),
    start: z.number().int().min(0),
    end: z.number().int().min(0),
    waitingShotId: z.string().nullable().optional().describe('A Shot with no words (id or SHOT-A code) that should take the selection.'),
    perParagraph: z.boolean().optional().describe('Over unshot text spanning several paragraphs: one Shot per paragraph.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script', 'the Script page')
    const r = await desktop.post<{
      action: { kind: string; label: string; shotIds?: string[] }
      shotId: string | null
      shot: Record<string, unknown> | null
      shotIds?: string[]
      shots?: Array<Record<string, unknown>>
      kept?: string[]
      removed?: string[]
    }>('/agent/script/make-shot', input)
    const kept = r.kept?.length ? ` ${r.kept.join(', ')} kept ${r.kept.length === 1 ? 'its takes and waits' : 'their takes and wait'} for text.` : ''
    const removed = r.removed?.length ? ` ${r.removed.length} empty Shot(s) removed.` : ''
    const made = r.shotIds ? `${r.shotIds.length} Shot(s) made, one per paragraph.` : `${r.action.label}: ${(r.shot?.code as string) || r.shotId || 'done'}.`
    const changed = (r.shotIds ?? r.action.shotIds ?? []).filter(id => !r.removed?.includes(id))
    const price = await shotWritePrice(desktop, r.shots ?? [r.shot, ...changed.map(id => ({ id }))])
    return ok(r, `${made}${kept}${removed}${price}`)
  },
}

export const breakScriptIntoShots: Operation<{ storyboardId?: string; sceneId?: string }> = {
  id: 'slates_break_script_into_shots',
  description:
    '"Break the script into shots": a Shot for every piece of text no Shot holds — one per paragraph — across a whole board, or one scene. Shots that already exist keep their words. This is the cut after the script is right; slates_paste_script is the step before it.',
  input: z.object({
    storyboardId: z.string().uuid().optional().describe('Every scene of this board.'),
    sceneId: z.string().uuid().optional().describe('Only this scene.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script', 'the Script page')
    const r = await desktop.post<{ shotIds: string[]; shots: Array<Record<string, unknown>> }>('/agent/script/break', input)
    const price = await shotWritePrice(desktop, r.shots ?? r.shotIds.map(id => ({ id })))
    return ok(r, `${r.shotIds.length} Shot(s) made from the unshot text.${price}`)
  },
}

export const splitScene: Operation<{ sceneId: string; lineStart: number; lineEnd: number; name?: string | null }> = {
  id: 'slates_split_scene',
  description:
    "Open a scene at a heading line: the text from `lineEnd` on moves into a NEW scene directly after this one, with its Shots and their slots; the heading line [lineStart, lineEnd) itself is consumed and `name` becomes the new scene's name. Use slates_paste_script to do this for every SCENE / INT. / EXT. / # line of a pasted script at once.",
  input: z.object({
    sceneId: z.string().uuid(),
    lineStart: z.number().int().min(0).describe('Offset where the heading line starts.'),
    lineEnd: z.number().int().min(0).describe('Offset just past the heading line (the newline after it is consumed too).'),
    name: z.string().nullable().optional().describe("The new scene's name. Omitted = 'Scene N'."),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script', 'the Script page')
    const r = await desktop.post<{ scene: { id: string; name: string } }>('/agent/script/split-scene', input)
    return ok(r, `Opened "${r.scene?.name ?? 'a scene'}" there; the text below moved into it.`)
  },
}

export const mergeScene: Operation<{ sceneId: string }> = {
  id: 'slates_merge_scene',
  description:
    "Join a scene to the one before it (Backspace in an emptied heading): the texts join with a blank line, every Shot keeps its words and its slot appends after the previous scene's. Only the scene row goes — no Shot does. Returns the offset in the joined script where this scene's text now starts.",
  input: z.object({ sceneId: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script', 'the Script page')
    const r = await desktop.post<{ sceneId: string; at: number; scene: { name: string } }>('/agent/script/merge-scene', input)
    return ok(r, `Joined into "${r.scene?.name ?? 'the previous scene'}" at offset ${r.at}.`)
  },
}

export const pasteScript: Operation<{ storyboardId?: string; sceneId?: string | null; text: string; at?: number }> = {
  id: 'slates_paste_script',
  description:
    "Dump a script in as TEXT, not Shots: the text lands in the scene's script (at its end by default), and lines reading `SCENE …`, `INT.` / `EXT.` / `I/E.` or `# Name` open scenes. No Shot is made — cutting is the writer's act or yours: slates_break_script_into_shots for one per paragraph, or slates_make_shot_from_script per selection. With no sceneId, a new scene at the end of the board takes the text (dropped again if the script opens with its own heading). Prefer this over slates_create_shot per paragraph: see the whole script, get it right, then cut it.",
  input: z.object({
    storyboardId: z.string().uuid().optional().describe('The board, when no scene is named.'),
    sceneId: z.string().uuid().nullable().optional().describe('The scene to paste into. Omitted = a new scene at the end.'),
    text: z.string().describe('The script. Blank lines separate paragraphs.'),
    at: z.number().int().min(0).optional().describe("Offset in the scene's script to paste at. Omitted = the end."),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script', 'the Script page')
    const r = await desktop.post<{ sceneId: string; at: number; scenes: Array<{ id: string; name: string }> }>('/agent/script/paste', input)
    return ok(r, `Pasted as text; the board now has ${r.scenes.length} scene(s). No Shot was made — break it into shots when it reads right.`)
  },
}

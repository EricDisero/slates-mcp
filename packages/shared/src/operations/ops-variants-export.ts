import { DesktopTimeoutError, SlatesDesktopClient } from '../clients/desktop.js'
import { requireFrameRates } from './frame-rates.js'
import { joinPictures, JOINS_SENT_ALONG } from './join-pictures.js'
import { absolutePath, creditsFromDollars, localFile, ok, type Operation, type OperationResult } from './op-contract.js'
import { describeSpeech, speechOf } from './speech-cuts.js'
import { AUDIO_BITRATES, audioBitrateInput, captionFileInput, deliveryAspectInput, exportEncodingInput, exportEncodingShape, exportTimelineTarget, requireSoundPrecision, RETIMING_AND_HEADLESS, SUBTITLE_FILES, taxonomyInput } from './timeline-inputs.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v3'

const legacyExportCutsInput = z.object({ projectId: z.string().uuid(), directory: absolutePath('directory'), manifestId: z.string().min(1).optional().describe('Names a legacy export, so the same id reattaches to it. Left out on a start, one is made and returned; status and cancel need it.'),
  action: z.enum(['start','status','cancel']).optional().describe('start (default) begins, or re-attaches to a running export; status reads it; cancel stops after the output being rendered.'),
  items: z.array(z.object({ timelineId: z.string().uuid(), format: z.enum(['mp4','xml']) }).strict()).min(1).optional().describe('Required to start.') }).strict()

// A pick from a cut's variant grid (desktop engine plan E3b; slate shared/variantSlots.ts normalizeVariantGridPick).
const variantGridPicks = z.record(z.string().uuid(), z.array(z.string().uuid())).describe('Slot id to the alternative ids picked in it; a slot left out takes all its alternatives.')

const variantGridAspects = z.array(deliveryAspectInput).min(1).describe("Delivery format ids; default the cut's own formats, else master.")

const adCopyInput = z.object({ destinationUrl: z.string().optional(), primaryText: z.string().optional(), headline: z.string().optional(), cta: z.string().optional() }).strict()

const batchExportCutsInput = z.object({
  version: z.literal(2).describe('Use version 2 with batchId and items for delivery-format batches. Omit version for legacy directory/manifestId requests.'),
  projectId: z.string().uuid(), batchId: z.string().min(1).describe('Required for version 2. Reuse this id and the same items to reattach or retry.'),
  exportRoot: z.string().optional().describe("Optional export root; the desktop remembers it and creates a fresh batch folder. A folder inside Slates' projects folder, slates_get_project_directory's included, is refused: omit this for the last one used, or Videos/Slates Exports."),
  items: z.array(z.object({ timelineId: z.string().uuid(), aspects: z.array(deliveryAspectInput).min(1).optional(),
    formats: z.array(z.enum(['mp4', 'xml'])).min(1).optional(), taxonomy: taxonomyInput.optional() }).strict()),
  variants: z.object({ timelineId: z.string().uuid().describe('The cut with the slots, or any timeline of its family.'), picks: variantGridPicks.optional(), aspects: variantGridAspects.optional() }).strict()
    .describe('A grid pick to export: each combination gets a variant row if it has none, and every variant exports in every format, beside any items. Requires variant-grid.').optional(),
  copy: adCopyInput.optional().describe('User-entered batch ad copy and destination defaults. Omission leaves them empty; never copy script or video text here.'),
  outputCopy: z.record(adCopyInput).optional().describe('Per-output ad copy overrides keyed by the desktop receipt output key.'),
}).strict()

// MCP requires an object at the schema root; the CLI also reads its shape for
// project defaults and flag coercion. Validate the two wire contracts intact.
const exportCutsInput = z.object({
  ...legacyExportCutsInput.partial().shape,
  ...batchExportCutsInput.partial().shape,
  projectId: z.string().uuid(),
  items: z.array(z.union([batchExportCutsInput.shape.items.element, legacyExportCutsInput.shape.items.unwrap().element])).optional().describe('Required for version 2 start/retry (may be [] beside variants) and legacy start. Version 2 selects existing timelineIds with aspects/formats/taxonomy; legacy selects timelineId/format.'),
}).strict().superRefine((input, ctx) => {
  const parsed = (input.version === 2 ? batchExportCutsInput : legacyExportCutsInput).safeParse(input)
  if (!parsed.success) for (const issue of parsed.error.issues) ctx.addIssue(issue)
  if (input.version !== 2 && !input.manifestId && (input.action === 'status' || input.action === 'cancel')) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['manifestId'], message: `${input.action} needs the manifestId the start answered` })
  if (input.items?.length === 0 && !(input.version === 2 && input.variants)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['items'], message: 'items needs at least one cut, unless version 2 names variants' })
})

export const exportCuts: Operation<z.infer<typeof exportCutsInput>> = {
  id: 'slates_export_cuts', description: 'Start or retry a background export of existing named cuts to local files without generating media or spending credits. Version 2 selects cuts × delivery aspects from slates_get_variant_grid and returns batchId, manifestPath and frozen named outputs immediately; poll slates_get_export_batch. Version 2 with variants (a pick read through slates_get_variants grid) and items [] exports every variant of a cut\'s slots in every picked format in one request, adding the rows a combination lacks: one body and ten hooks in four formats is forty named files. Each variant\'s picture is joined from parts rendered once per format and kept, so a shared body renders once and an unchanged export again renders nothing; an output cut at a seam carries segments (parts, reused), and one that rendered whole says why. Variants requires variant-grid. Repeating the same batchId and selection reattaches or retries unfinished outputs; completed files are checked and never overwritten. Naming, delivery and provenance are frozen by the desktop. CSV contains completed MP4s only and is unverified against a live Meta import. Missing takes are reported per cut, never filled. Version 2 requires ad-variant-export. Legacy directory/manifestId/items/action requests remain supported. For one cut, slates_export_video is enough.',
  billable: false,
  input: exportCutsInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('named-cuts', 'named cuts')
    if (input.version === 2) await desktop.requireCapability('ad-variant-export', 'ad variant batch export and retry')
    if (input.variants !== undefined) await desktop.requireCapability('variant-grid', 'exporting a variant grid pick')
    if (input.version === 2) return ok(await desktop.post('/agent/timeline/export-cuts', input))
    const manifestId = input.manifestId ?? randomUUID()
    return ok({ manifestId, ...await desktop.post<Record<string, unknown>>('/agent/timeline/export-cuts', { ...input, manifestId }) })
  },
}

/** An export's verification for the text a person or agent reads: passed or failed, and every issue. */
function exportVerificationText(v: { passed?: boolean; issues?: Array<{ severity?: string; message?: string }> } | null | undefined): string {
  if (!v) return ' Verification did not run: check the file before delivering it.'
  const issues = (v.issues ?? []).map((i) => `${i.severity ?? 'issue'}: ${i.message ?? 'unknown'}`).join(' ')
  return ` Verification ${v.passed ? 'passed' : 'FAILED'}${issues ? `: ${issues}` : '.'}`
}

/** What the app answers for a video it exported. */
interface VideoExportAnswer {
  success?: boolean
  canceled?: boolean
  notInReview?: string
  segments?: { parts: number; reused: number }
  outputPath?: string
  durationSec?: number
  fileSizeBytes?: number
  width?: number
  height?: number
  frameRate?: number
  clipCount?: number
  captionPath?: string | null
  captionKept?: string
  outputKept?: string
  tenBit?: boolean
  verification?: { passed?: boolean; issues?: Array<{ severity?: string; message?: string }>; frames?: Array<{ sec: number; data?: string; mimeType?: string }> } | null
}

/** One video export the app runs in the background (its `exportRuns.ts`). */
interface ExportRun {
  exportId: string
  projectId: string
  timelineId: string
  outputPath: string
  status: 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown'
  percent: number
  startedAt: string
  endedAt?: string
  result?: VideoExportAnswer
  error?: string
  note?: string
}

const soundFormat = (path: string): string | undefined => /\.(wav|mp3)$/i.exec(path)?.[1].toUpperCase()

/** A finished export in words, with the stills its check took and pictures of the sound at its speech joins. */
async function exportedAnswer(desktop: SlatesDesktopClient, where: { projectId?: string; timelineId?: string }, r: VideoExportAnswer, askedPath: string, verify: boolean): Promise<OperationResult> {
  if (r.canceled) return ok(r, 'The export was stopped. It left no output file.')
  const sound = soundFormat(r.outputPath ?? askedPath)
  if (sound) {
    const length = r.durationSec != null ? `${r.durationSec}s of ` : ''
    const size = r.fileSizeBytes != null ? ` ${r.fileSizeBytes} bytes.` : ''
    return ok({ ...r, checksLeft: false, speechChecked: false },
      `Exported ${length}sound (${sound}) to ${r.outputPath ?? askedPath}.${size}${r.outputKept ? ` ${r.outputKept} was left as it was.` : ''} Speech was not checked. Use slates_get_timeline${where.timelineId ? ` with timelineId ${where.timelineId}` : ''} to check speech on the timeline.`)
  }
  const check = await speechOf(desktop, where), speech = describeSpeech(check)
  const joins = await joinPictures(desktop, check, 1, JOINS_SENT_ALONG)
  const mb = r.fileSizeBytes != null ? (r.fileSizeBytes / (1024 * 1024)).toFixed(1) : '?'
  const frames = (r.verification?.frames ?? [])
    .filter((f): f is { sec: number; data: string; mimeType: string } => typeof f.data === 'string' && typeof f.mimeType === 'string')
    .map((f) => ({ data: f.data, mimeType: f.mimeType }))
  const images = [...frames, ...joins.images]
  const review = r.notInReview ? ` The video is saved. Slates could not put a copy in Review: ${r.notInReview}.` : ''
  const segments = r.segments ? ` Joined ${r.segments.parts} parts, reusing ${r.segments.reused}.` : ''
  const summary = `Exported ${r.durationSec ?? '?'}s ${/\.mov$/i.test(askedPath) ? 'MOV' : 'MP4'} (${mb} MB) to ${r.outputPath ?? askedPath}.${review}${segments}${r.outputKept ? ` ${r.outputKept} was left as it was.` : ''}${r.tenBit ? ' It kept 10 bits of colour.' : ''}${r.captionPath ? ` Captions: ${r.captionPath}.${r.captionKept ? ` ${r.captionKept} was already there and not ours, so it was left as it was.` : ''}` : r.captionPath === null ? ' No caption file: the timeline has no captions.' : ''}${verify ? exportVerificationText(r.verification) : ''}${speech ? `\n${speech}` : ''}${joins.text ? `\n${joins.text}${frames.length ? ` They come after the ${frames.length} frame(s).` : ''}` : ''}`
  if (images.length > 0) {
    const clean = {
      ...r,
      verification: r.verification ? {
        ...r.verification,
        frames: r.verification.frames?.map(({ data: _d, ...rest }) => rest),
      } : r.verification,
    }
    return { text: `${summary}\n${JSON.stringify(clean)}`, images, data: clean }
  }
  return ok(r, summary)
}

/** How much of a call may have gone on waiting for the export and still leave room for its checks, in a host that gives up after a minute. */
const CHECKS_FIT_MS = 25_000

export const getExportBatch: Operation<{ projectId: string; batchId?: string; exportId?: string; waitSeconds?: number }> = {
  id: 'slates_get_export_batch', description: 'How an export stands. Needs projectId, with exportId or batchId. exportId (from slates_export_video or slates_export_sound) with waitSeconds 45: waiting, running with its percent, completed with the file, its size and checks (checksLeft: true: ask once more for those), or failed with the reason. batchId (from slates_export_cuts): an ad variant batch, its receipts and per-output states, after a desktop restart too; neither id lists the saved batches in the project. Never starts or retries a render and never spends credits.',
  billable: false,
  input: z.object({
    projectId: z.string().uuid(),
    batchId: z.string().min(1).optional(),
    exportId: z.string().uuid().optional().describe('One export, from slates_export_video or slates_export_sound.'),
    waitSeconds: z.number().int().min(0).max(50).optional().describe('With exportId: wait up to this many seconds, returning early when it ends. Use 45.'),
  }).strict().refine((d) => !d.batchId || !d.exportId, { message: 'Pass batchId or exportId, not both' }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    if (input.exportId !== undefined) {
      await desktop.requireCapability('export-background', 'exports in the background')
      const asked = Date.now(), deadline = asked + (input.waitSeconds ?? 0) * 1000
      for (;;) {
        const run = await desktop.get<ExportRun>('/agent/timeline/export-cuts/status', { projectId: input.projectId, exportId: input.exportId })
        if (run.status === 'completed' && run.result) {
          // The checks listen to the whole cut and draw its joins: with the wait nearly used up, they would outlast the call.
          if (!run.result.canceled && !soundFormat(run.result.outputPath ?? run.outputPath) && Date.now() - asked > CHECKS_FIT_MS) {
            return ok({ exportId: run.exportId, status: run.status, outputPath: run.result.outputPath ?? run.outputPath, checksLeft: true },
              `The export is finished: ${run.result.outputPath ?? run.outputPath}. Its checks and the pictures of its speech joins are still to come: ask once more with the same exportId, without waitSeconds, before you call it good.`)
          }
          const done = { exportId: run.exportId, status: run.result.canceled ? 'cancelled' as const : run.status, ...run.result }
          return exportedAnswer(desktop, { projectId: run.projectId, timelineId: run.timelineId }, done, run.outputPath, run.result.verification !== undefined)
        }
        const going = run.status === 'waiting' || run.status === 'running'
        if (!going || Date.now() >= deadline) {
          return ok(run, run.status === 'running' ? `Exporting, ${run.percent}% done. Ask again with waitSeconds 45.`
            : run.status === 'waiting' ? 'Waiting for its turn: another export is ahead of it, or it is getting ready. Ask again with waitSeconds 45.'
              : run.status === 'failed' ? `The export failed: ${run.error}`
                : run.status === 'cancelled' ? 'The export was stopped before it finished.' : run.note)
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(2000, deadline - Date.now())))
      }
    }
    await desktop.requireCapability('ad-variant-export', 'ad variant export batch status and listing')
    if (input.batchId !== undefined) return ok(await desktop.get('/agent/timeline/export-cuts/status', input))
    return ok(await desktop.get('/agent/timeline/export-batches', { projectId: input.projectId }))
  },
}

export const cancelExportBatch: Operation<{ projectId: string; exportId?: string; batchId?: string; mode?: 'now' | 'after-current' }> = {
  id: 'slates_cancel_export_batch', description: 'Stop an export. exportId (from slates_export_video) stops that one video at once, waiting or drawing, and answers how it ended: cancelled with no file written, or completed when the file was already in place. batchId (from slates_export_cuts) stops an ad variant batch: mode now stops the output being made, after-current finishes it first; finished files and frozen names stay for a retry with slates_export_cuts. Never generates media or spends credits.',
  billable: false,
  input: z.object({
    projectId: z.string().uuid(),
    exportId: z.string().uuid().optional().describe('One video export, from slates_export_video. Takes no mode.'),
    batchId: z.string().min(1).optional().describe('An ad variant batch, from slates_export_cuts. Needs mode.'),
    mode: z.enum(['now', 'after-current']).optional(),
  }).strict()
    .refine((d) => !d.batchId !== !d.exportId, { message: 'Pass exactly one of exportId or batchId' })
    .refine((d) => !d.batchId || !!d.mode, { message: 'A batch needs mode: now or after-current' })
    .refine((d) => !d.exportId || d.mode !== 'after-current', { message: 'One video has nothing after it: leave mode out to stop it now' }),
  async run(input, ctx) {
    if (input.exportId !== undefined) {
      await ctx.desktop().requireCapability('export-stop', 'stopping one export')
      const run = await ctx.desktop().post<ExportRun>('/agent/timeline/export-cuts/cancel', { projectId: input.projectId, exportId: input.exportId })
      return ok(run, run.status === 'cancelled' ? 'The export is stopped. No file was written.'
        : run.status === 'completed' ? `The export had already finished: ${run.result?.outputPath ?? run.outputPath}.`
          : run.status === 'failed' ? `The export had already failed: ${run.error}`
            : run.status === 'unknown' ? run.note : 'The export is stopping. Ask slates_get_export_batch with this exportId how it ended.')
    }
    await ctx.desktop().requireCapability('ad-variant-export', 'ad variant export cancellation')
    return ok(await ctx.desktop().post('/agent/timeline/export-cuts/cancel', input))
  },
}

export const getVariantGrid: Operation<{ projectId: string }> = {
  id: 'slates_get_variant_grid', description: 'Read the variant grid of existing named cuts, recorded slot choices, missing takes and delivery format ids with actual dimensions. Shows absent combinations without creating them; missing-take prices are local quotes, never generation requests. Of the missing takes in a row, missingTakesMaking are being made and already paid for, and missingTakesHere are made and only need placing; missingTakeCredits prices the rest, null only when one of those has no price. Select existing timelineIds and returned aspects for slates_export_cuts. For a cut\'s slots (hooks, body, end card) crossed with formats, read slates_get_variants with grid.',
  billable: false,
  input: z.object({ projectId: z.string().uuid() }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('ad-variant-export', 'the ad variant grid and delivery catalog')
    return ok(await ctx.desktop().get('/agent/timeline/variant-grid', input))
  },
}

// Ad variants on one shared body (desktop engine plan E3b; the design heads slate's main/editor/variants.ts).
// The desktop's normalizeSeamSetting (slate shared/variantSlots.ts): frames 1 to 600 for j, l and crossfade; a cut takes none.
const seamSetting = z.union([
  z.literal('auto'),
  z.object({ kind: z.literal('cut'), frames: z.number().optional() }).strict(),
  z.object({ kind: z.enum(['j', 'l', 'crossfade']), frames: z.number().int().min(1).max(600) }).strict(),
]).describe("'auto' for the automatic pick, { kind: 'cut' }, or { kind, frames } with frames 1 to 600: j (the next slot's sound leads by frames), l (this slot's sound runs on), crossfade (its length).")

const variantChoices = z.record(z.string().uuid(), z.string().uuid()).describe('Slot id to alternative id. A slot left out plays its first alternative.')

const variantSeams = z.record(z.string().uuid(), seamSetting).describe('Keyed by the slot AFTER the seam.')

const getVariantsInput = z.object({
  projectId: z.string().uuid(),
  timelineId: z.string().uuid(),
  grid: z.object({ picks: variantGridPicks.optional(), aspects: variantGridAspects.optional() }).strict().optional()
    .describe("Add the grid for this pick: {} for every alternative in the cut's formats. Requires variant-grid."),
}).strict()

export const getVariants: Operation<z.infer<typeof getVariantsInput>> = {
  id: 'slates_get_variants',
  description: "Read a cut's ad variants: hooks, a shared body and an end card as slots laid end to end, each slot's alternatives (each a timeline: sequenceId, its length), and the variant rows, one alternative per slot, each built into an ordinary timeline (cutId) with its seams (J-cut, L-cut, crossfade or cut, who picked it and why, and what the media held back) and its state: current, edited by hand and left alone, or unbuilt, with behind once its sources changed since its timeline was built. The cut's own tracks are the bed under every variant. Any timeline of the family answers: the cut, a slot's sequence or a variant's timeline. With grid, it adds the grid for a pick of alternatives per slot and of delivery formats: each combination (name, variantId and cutId, null when no row has it yet), files (combinations × formats), the formats offered with their sizes, and missingTakes (shotIds of intended takes the picked alternatives lack; credits, what making them bills in all, the figure to quote; costs, dollars per take request; both null when unpriceable; making: Shots being made now, already paid for; here: Shots whose take is made and only needs placing; the grid never generates). Export that pick with slates_export_cuts variants. Reading writes nothing: a behind variant catches up when its timeline is opened (slates_get_timeline) or exported, after any slates_edit_variant_slots or slates_edit_variants call, and on rebuild, which also drops hand edits.",
  billable: false,
  input: getVariantsInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('ad-variants', 'ad variants on one shared body')
    const { grid, ...ids } = input
    if (grid === undefined) return ok(await desktop.get('/agent/timeline/variants', ids))
    await desktop.requireCapability('variant-grid', 'the variant grid: combinations, files and missing takes')
    return ok(withGridCredits(await desktop.get('/agent/timeline/variants', { ...ids, grid: true,
      picks: grid.picks === undefined ? undefined : JSON.stringify(grid.picks), aspects: grid.aspects?.join(',') })))
  },
}

/** The grid's missing takes in credits. A desktop before slate 9f9b9ea sends only `costs`, dollars per request,
 *  so their credits are summed here, each request rounded alone as it bills. */
function withGridCredits(answer: unknown): unknown {
  const takes = (answer as { grid?: { missingTakes?: { costs?: number[] | null; credits?: number | null } } } | null)?.grid?.missingTakes
  if (takes && takes.credits === undefined) {
    takes.credits = Array.isArray(takes.costs) ? takes.costs.reduce((sum, cost) => sum + creditsFromDollars(cost), 0) : null
  }
  return answer
}

const variantSlotsInput = z.object({
  projectId: z.string().uuid(),
  action: z.enum(['add', 'update', 'remove', 'add-alternative', 'update-alternative', 'remove-alternative']),
  timelineId: z.string().uuid().optional().describe('The cut: for add, and for add-alternative with slotName instead of slotId.'),
  slotId: z.string().uuid().optional().describe('For update, remove and add-alternative.'),
  slotName: z.string().min(1).max(80).optional().describe('add-alternative without slotId: makes this slot first.'),
  alternativeId: z.string().uuid().optional().describe('For update-alternative and remove-alternative.'),
  name: z.string().min(1).max(80).optional().describe("A slot's or an alternative's name. Defaults: Hook, Body, End card; '<slot> 1'."),
  at: z.number().int().min(0).optional().describe('add: the position among the slots.'),
  orderIndex: z.number().int().min(0).optional().describe('update or update-alternative: move it to this position.'),
  bedFrame: z.number().int().min(0).nullable().optional().describe("update: the bed frame this slot's first frame meets in every variant (one slot per cut); null clears it."),
  clipIds: z.array(z.string().uuid()).min(1).optional().describe('add-alternative: move these clips (and their linked sound) off the cut into a new sequence; what stays is the bed.'),
  sequenceId: z.string().uuid().optional().describe('add-alternative: an existing timeline of this project to hold as it is.'),
}).strict()

export const editVariantSlots: Operation<z.infer<typeof variantSlotsInput>> = {
  id: 'slates_edit_variant_slots',
  description: "Add, rename, move or remove a cut's ad-variant slots (hook, body, end card: names, never types) and their alternatives, as the Ad variants view in the Inspector does. add-alternative with clipIds collapses those clips off the cut into a new nested sequence, so the body exists once and a fix to it shows in every variant; the first slot made from clips, or one named Body, anchors the bed where its clips sat. Without clipIds or sequenceId it makes an empty sequence to fill with slates_add_clip_to_timeline (its sequenceId is the timelineId). Removing an alternative also removes the variant rows that pick it (removedVariantIds), each with its timeline unless edited by hand; removing a slot drops each row's pick for it. A removed slot's or alternative's own sequence stays, as an ordinary cut. Every unedited variant rebuilds after. Returns the whole set as slates_get_variants does, with the new slotId or alternativeId.",
  billable: false,
  input: variantSlotsInput,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('ad-variants', 'ad variants on one shared body')
    return ok(await ctx.desktop().post('/agent/timeline/variant-slots', input))
  },
}

const variantsInput = z.object({
  projectId: z.string().uuid(),
  action: z.enum(['add', 'update', 'remove', 'rebuild']),
  timelineId: z.string().uuid().optional().describe('add: the cut with the slots.'),
  variantId: z.string().uuid().optional().describe('update, remove and rebuild.'),
  combinations: z.boolean().optional().describe("add: one row per combination of the slots' alternatives not already a row."),
  rows: z.array(z.object({ name: z.string().min(1).max(80).optional(), choices: variantChoices.optional(), seams: variantSeams.optional() }).strict()).optional().describe('add: the rows to add; omit for one row of first alternatives.'),
  name: z.string().min(1).max(80).optional().describe('update: the row and its timeline take it.'),
  choices: variantChoices.optional().describe('update: merged into the row.'),
  seams: variantSeams.optional().describe("update: merged; 'auto' gives a seam back to the automatic pick."),
}).strict()

export const editVariants: Operation<z.infer<typeof variantsInput>> = {
  id: 'slates_edit_variants',
  description: "Add, change, rebuild or remove ad variant rows on a cut's slots, as the Ad variants view does. Each row picks one alternative per slot and is built into an ordinary timeline (cutId), named for ad export, ready for slates_export_cuts. Seams: the picture always cuts where slots meet; the sound is picked from the transcripts (L-cut when the outgoing line runs past its picture, J-cut when the next slot opens on speech, a short crossfade when both sides have sound on audio tracks, else a cut, a picture cut over the bed with no dialogue), or set by hand per seam; either way held to the media past the cut, with the reason in the result. A row's timeline catches up with its sources when opened, exported or after any slot or row action, unless edited by hand; rebuild takes the sources and drops the hand edits. remove deletes the row and its timeline unless edited by hand. Returns the whole set and the new variantIds.",
  billable: false,
  input: variantsInput,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('ad-variants', 'ad variants on one shared body')
    return ok(await ctx.desktop().post('/agent/timeline/variants', input))
  },
}

export const getRecipe: Operation<{ recipe: string; projectId?: string }> = {
  id: 'slates_get_recipe', description: 'Find what made an exported ad from its recipe ID, its full ad name or its file name (anything holding __r-<id>). Returns every export that carried the recipe (batch, export time, ad name, files per format, the timeline id and name, its taxonomy); then each clip with its timing and asset and, when generated, the model, prompt, references and key settings frozen at export, and the Shot and board it came from (Shot, board and asset names and labels are read as they are now, not frozen); then any timeline that still renders the recipe. Searches every project unless projectId is given. When nothing matches, notFound says why: exported before ad names carried a recipe ID, or the timeline changed and its export folder is unreachable. Read-only; never generates or spends.',
  billable: false,
  input: z.object({
    recipe: z.string().min(1).describe('The recipe ID (the characters after __r-), or a whole ad name, file name or path containing __r-<id>.'),
    projectId: z.string().uuid().optional().describe('Search only this project; omit to search every project.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('recipe-lookup', 'looking up the recipe behind an exported ad')
    return ok(await ctx.desktop().get('/agent/timeline/recipe', input))
  },
}

const reframeReportInput = z.object({ projectId: z.string().uuid(), timelineId: z.string().uuid(), aspect: deliveryAspectInput, clipId: z.string().uuid().optional() }).strict()

export const getReframeReport: Operation<z.infer<typeof reframeReportInput>> = {
  id: 'slates_get_reframe_report', description: 'Inspect effective delivery framing, computed dimensions, kept frame percentage, upscale and stale-take or missing-media warnings for a cut or one clip. Read before reframing; warnings never trigger generation or disable export.',
  billable: false,
  input: reframeReportInput,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('ad-variant-export', 'delivery framing reports')
    return ok(await ctx.desktop().get('/agent/timeline/reframe-report', input))
  },
}

const reframeClipInput = reframeReportInput.extend({ clipId: z.string().uuid(), framing: z.object({
  mode: z.enum(['fill', 'fit']).optional(), focusX: z.number().min(0).max(1).optional(),
  focusY: z.number().min(0).max(1).optional(), zoom: z.number().min(1).optional(),
}).strict().nullable().optional().describe('Normalized focus and zoom for this clip/aspect. Null resets the override; the desktop binds it to the current take. Required unless follow is set.'),
  follow: z.union([z.enum(['face', 'off']), z.object({ maskId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/) }).strict()]).optional().describe('"face" finds the face in the clip and keys its focusX/focusY to it (smooth, held where the face is lost; every format draws those keys, each keyframe editable by hand or with slates_set_clip_keyframes); { maskId } follows one of the clip\'s subject masks instead (slates_get_subject_mask lists them); "off" removes those keys. Runs on the computer and spends nothing.') })
  // Every follow form stands alone; the rule lives in the schema so each host applies it before run().
  .refine((d) => d.framing !== undefined || d.follow !== undefined, { message: 'Send framing (null resets it) or follow', path: ['framing'] })

export const reframeClip: Operation<z.infer<typeof reframeClipInput>> = {
  id: 'slates_reframe_clip', description: 'For a vertical cut that follows a face, first read slates_get_prompting_guide (topic: slates-cuts, query: "A vertical cut that follows the face"). Set or reset a clip framing override for one delivery aspect and return the desktop computed framing report. Changes focus, fill/fit and zoom without duplicating the timeline or generating media. follow: "face" makes a vertical cut follow a talking head, or { maskId } a subject mask (framing, when sent too, lands first) and answers follow: the clip keyframes, samples, found, still and the lost spans in seconds.',
  billable: false,
  input: reframeClipInput,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('ad-variant-export', 'clip delivery reframing')
    if (input.follow) await ctx.desktop().requireCapability('reframe-follow', 'following a face')
    if (typeof input.follow === 'object') await ctx.desktop().requireCapability('subject-follow', 'following a subject mask')
    return ok(await ctx.desktop().post('/agent/timeline/reframe', input))
  },
}

const EXPORT_RANGE = 'exporting part of a timeline'

const exportRangeInput = z.object({
  from: z.number().int().min(0).describe('First timeline frame.'),
  to: z.number().int().min(1).describe('The timeline frame it stops before; past the end is the end.'),
}).strict().refine((r) => r.to > r.from, { message: 'range: to must be after from' })
  .optional().describe('Only this part, in timeline frames (seconds times the timeline\'s frameRate). Omit for all of it.')

export const exportVideo: Operation<{
  projectId?: string
  timelineId?: string
  outputPath: string
  overwrite?: boolean
  aspect?: string
  audioBitrate?: typeof AUDIO_BITRATES[number]
  verify?: boolean
  verifyIncludeFrames?: boolean
  headless?: boolean
  captionFile?: z.infer<typeof captionFileInput>
  range?: z.infer<typeof exportRangeInput>
} & z.infer<typeof exportEncodingInput>> = {
  id: 'slates_export_video',
  billable: false,
  timelineOwnsProject: true,
  description:
    "Save the finished timeline as a video file you can post, upload or share. It matches the preview, with H.264 and AAC by default. Pass an absolute outputPath ending in .mp4 (.mov for ProRes). Use projectId for the default timeline or timelineId for a named cut. If you give both, the timeline must belong to that project. Slates opens the timeline's project, or headless: true renders without moving the window, for another project's cut or while the user is working. Camera files (ProRes, DNxHR, 10-bit) need no converting first. The answer says when it opened a project, decoded a camera file, or kept 10-bit colour. presetId picks platform settings. codec, videoBitrateMbps, fps and audioBitrate override defaults for this export. On newer apps, a taken name gets a numbered copy. overwrite: true replaces it. Older apps refuse an existing name without overwrite. An exportId means it is running. Poll slates_get_export_batch (waitSeconds 45), or stop it with slates_cancel_export_batch. Apps without background export answer when done. If that call times out, check the file before retrying. A stopped export can return canceled: true and leaves no output file. The finished reply waits for the Review copy, and notInReview means the video was saved but the project got no copy. segments reports parts and reused. Request verify for output checks and verifyIncludeFrames for sample frames. Use slates_reveal_file to show the result. The timeline needs video.",
  input: z
    .object({
      projectId: z.string().uuid().optional(),
      timelineId: z.string().uuid().optional(),
      outputPath: localFile('outputPath', ['mp4', 'mov'])
        .describe('Absolute path for the rendered file, ending in .mp4, or .mov for prores (e.g. C:\\Users\\you\\Videos\\ad.mp4 or /Users/you/ad.mp4). slates_get_project_directory gives a sensible default folder.'),
      overwrite: z.boolean().optional(),
      aspect: deliveryAspectInput.optional().describe('Optional delivery aspect from slates_get_variant_grid; requires ad-variant-export. Omission keeps existing export behavior.'),
      audioBitrate: audioBitrateInput.optional().describe(`This file's AAC sound in kb/s (${AUDIO_BITRATES.join(', ')}); omit for the timeline's Sound bitrate.`),
      verify: z.boolean().optional().describe('When true, inspects the rendered file for its length, LUFS loudness, silence, A/V drift, and unreadable, black or frozen frames. Requires editor-superpowers.'),
      verifyIncludeFrames: z.boolean().optional().describe('Also returns sampled output frames inline as images; turns verify on.'),
      headless: z.boolean().optional().describe('true renders out of sight: the window keeps the project and timeline it shows. Requires retiming-and-headless.'),
      captionFile: captionFileInput.describe("The captions as a file beside the video, under its name; null for none. Omit for the timeline's own setting. captionPath in the answer is that file, or null when the timeline has no captions."),
      range: exportRangeInput,
      ...exportEncodingShape,
    })
    .refine((d) => !!(d.projectId || d.timelineId), {
      message: 'Pass projectId or timelineId',
    }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('export', 'video export')
    if (input.presetId !== undefined || input.codec !== undefined || input.videoBitrateMbps !== undefined || input.fps !== undefined) {
      await desktop.requireCapability('export-encoding', 'platform presets and export encoding')
    }
    await requireFrameRates(desktop, input.fps)
    const verify = input.verify || input.verifyIncludeFrames ? true : input.verify
    if (verify) {
      await desktop.requireCapability('editor-superpowers', 'post-export verification')
    }
    if (input.codec !== undefined && (input.codec === 'prores') !== /\.mov$/i.test(input.outputPath)) {
      throw new Error('A prores export writes a .mov file and every other codec an .mp4: change outputPath to match.')
    }
    if (input.aspect !== undefined) await desktop.requireCapability('ad-variant-export', 'single video delivery export')
    if (input.audioBitrate !== undefined) await requireSoundPrecision(desktop)
    if (input.captionFile != null) await desktop.requireCapability('subtitle-files', SUBTITLE_FILES)
    // An older desktop ignores headless and would move the window.
    if (input.headless) await desktop.requireCapability('retiming-and-headless', RETIMING_AND_HEADLESS)
    // An older desktop ignores the range and would write the whole timeline.
    if (input.range) await desktop.requireCapability('export-range', EXPORT_RANGE)
    const background = await desktop.hasCapability('export-background')
    const target = await exportTimelineTarget(desktop, input)
    const r = await desktop.post<VideoExportAnswer & Partial<ExportRun>>('/agent/timeline/export-video', {
      ...target,
      outputPath: input.outputPath,
      overwrite: input.overwrite,
      aspect: input.aspect,
      audioBitrate: input.audioBitrate,
      presetId: input.presetId,
      codec: input.codec,
      videoBitrateMbps: input.videoBitrateMbps,
      fps: input.fps,
      verify,
      verifyIncludeFrames: input.verifyIncludeFrames,
      headless: input.headless,
      captionFile: input.captionFile,
      range: input.range,
      background: background || undefined,
    }).catch((error: unknown) => {
      if (error instanceof DesktopTimeoutError && !background) {
        error.message = `The export is most likely still running, not failed: this version of Slates answers only when the file is done, and a long cut takes many minutes. The file appears at ${input.outputPath} when it is finished: look for it there. Do not export again while Slates is still exporting.`
      }
      throw error
    })
    if (r.exportId) {
      return ok(r, `The export has started, exportId ${r.exportId}. It writes ${r.outputPath ?? input.outputPath}, and a long cut takes minutes: ask slates_get_export_batch with projectId ${r.projectId}, that exportId and waitSeconds 45 until it says completed or failed.${await desktop.hasCapability('export-stop') ? ' To stop it, call slates_cancel_export_batch with the same projectId and exportId.' : ''}`)
    }
    return exportedAnswer(desktop, input, r, input.outputPath, verify === true)
  },
}

export const exportSound: Operation<{
  projectId?: string; timelineId?: string; outputPath: string; overwrite?: boolean; audioBitrate?: typeof AUDIO_BITRATES[number]; headless?: boolean; range?: z.infer<typeof exportRangeInput>
}> = {
  id: 'slates_export_sound',
  billable: false,
  timelineOwnsProject: true,
  description:
    "Save only the finished sound of a timeline, for a podcast, a radio ad, a music mix or another editor: a WAV at full quality or a small MP3, by the ending of outputPath. It is the mix the video export plays, whole or in part (range). A Mac cannot write MP3; ask for a WAV there. A taken name gets a numbered copy; overwrite: true replaces it. It answers an exportId at once: ask slates_get_export_batch until it says completed. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe("The project's default timeline. This or timelineId."),
    timelineId: z.string().uuid().optional().describe('A named cut.'),
    outputPath: localFile('outputPath', ['wav', 'mp3']).describe('Absolute path ending in .wav or .mp3. slates_get_project_directory gives a sensible default folder.'),
    overwrite: z.boolean().optional(),
    audioBitrate: audioBitrateInput.optional().describe(`An MP3's kb/s (${AUDIO_BITRATES.join(', ')}); omit for the timeline's Sound bitrate. Not for a WAV.`),
    headless: z.boolean().optional().describe('true works out of sight: the window keeps what it shows.'),
    range: exportRangeInput,
  }).refine((d) => !!(d.projectId || d.timelineId), { message: 'Pass projectId or timelineId' })
    .refine((d) => d.audioBitrate === undefined || !/\.wav$/i.test(d.outputPath), { message: 'audioBitrate is for an MP3: a WAV is written whole' }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('export-sound', 'exporting only the sound')
    if (input.range) await desktop.requireCapability('export-range', EXPORT_RANGE)
    const { projectId: _projectId, timelineId: _timelineId, ...rest } = input
    const r = await desktop.post<VideoExportAnswer & Partial<ExportRun>>('/agent/timeline/export-sound', { ...await exportTimelineTarget(desktop, input), ...rest, background: true })
    if (!r.exportId) return exportedAnswer(desktop, input, r, input.outputPath, false)
    return ok(r, `The sound export has started, exportId ${r.exportId}. It writes ${r.outputPath ?? input.outputPath}: ask slates_get_export_batch with projectId ${r.projectId}, that exportId and waitSeconds 45 until it says completed or failed.`)
  },
}

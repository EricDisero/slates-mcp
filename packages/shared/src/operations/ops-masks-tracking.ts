import { resolveAssetRefs } from './asset-refs.js'
import { withoutWords } from './copy-schema.js'
import { ok, okWith, type Operation, type OperationContext } from './op-contract.js'
import { beatTargetBody, type BeatTargetInput, clipLookInput, MOTION_EFFECTS, newerBlend, PICTURE_EFFECTS, RETIMING_AND_HEADLESS } from './timeline-inputs.js'
import { z } from 'zod/v3'

// A video clip's subject masks (slate subject masks plan step 2): the desktop routes are GET /agent/timeline/masks
// (list, or one mask's report) and POST /agent/timeline/masks (make, refine, cancel, delete, pin), the same core as
// the Viewer's Mask tool (slate `src/main/subjectMask/service.ts`). Reading and changing are two ops because the
// approval hint is per tool. The asset or clip is named as for a beat grid.
const maskTarget = {
  assetId: z.string().min(1).optional().describe('A video asset: its code (VID-A2) or id. Or name clipId.'),
  clipId: z.string().uuid().optional().describe("A video clip on the timeline: its file's masks. With a clip, a prompt or stroke may name timelineFrame."),
}

type MaskTargetInput = { projectId: string; assetId?: string; clipId?: string }

const maskMoment = {
  frame: z.number().int().min(0).optional().describe("The file's own frame (0 is its first)."),
  sec: z.number().min(0).optional().describe("Or seconds into the file."),
  timelineFrame: z.number().min(0).optional().describe('Or, with clipId (required for it), a frame of the cut inside that clip.'),
}

const maskPoint = z.object({
  x: z.number().min(0).max(1).describe('Fraction of the picture width from the left.'),
  y: z.number().min(0).max(1).describe('Fraction of the picture height from the top.'),
  positive: z.boolean().optional().describe('true (default) keeps what is under it; false takes it out.'),
}).strict()

const maskPrompt = z.object({
  ...maskMoment,
  points: z.array(maskPoint).max(16).optional().describe('Clicks on the subject (and negative ones on what is not it).'),
  box: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().describe('[x, y, width, height] around the subject, fractions of the picture.'),
  name: z.string().min(1).max(80).optional().describe('What the subject is ("the dog", "red car"): the best match on that frame is used as its box.'),
}).strict()

const maskStroke = z.object({
  ...maskMoment,
  mode: z.enum(['add', 'remove']).describe('add paints the stroke into the mask; remove takes it out.'),
  radius: z.number().min(0.002).max(0.2).optional().describe('Brush radius, a fraction of the picture\'s long edge. Default 0.02.'),
  path: z.array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)])).min(1).max(2000).describe('[x, y] points of the stroke, fractions of the picture.'),
}).strict()

const maskParams = z.object({
  feather: z.number().min(0).max(0.05).optional().describe("Edge softness, a fraction of the long edge. Default 0.002."),
  grow: z.number().min(-0.05).max(0.05).optional().describe('Grow the edge out (positive) or shrink it in (negative), a fraction of the long edge. Default 0.'),
  smoothing: z.number().min(0).max(1).optional().describe('Smooth edge flicker over time, 0 none to 1 most. Default 0.3.'),
}).strict()

type MaskAnswer = {
  maskId: string
  label: string
  status: 'pending' | 'working' | 'ready' | 'failed'
  error?: string
  progress?: { stage: string; percent: number; downloadedMB?: number; totalMB?: number }
  frameCount: number
  fps: number
  meanConfidence: number | null
  lostSpans: Array<{ start: number; end: number; fromSec: number; toSec: number }>
  outOfFrameSpans?: Array<{ start: number; end: number; fromSec: number; toSec: number }>
  confidence: number[]
  contactSheet?: string
  contactSheetLost?: { shown: number; of: number }
  mattePath: string | null
  hint?: string
  firstRunDownloadMB?: number
}

function maskWords(m: MaskAnswer): string {
  if (m.status === 'failed') return `Mask ${m.maskId} failed: ${m.error ?? 'unknown error'}.`
  if (m.status !== 'ready') {
    const p = m.progress ? ` (${m.progress.stage} ${m.progress.percent}%${m.progress.totalMB ? `, ${m.progress.downloadedMB} of ${m.progress.totalMB} MB` : ''})` : ''
    return `Mask ${m.maskId} is still being made${p}. Read it with slates_get_subject_mask and waitSeconds.`
  }
  const spans = (list: MaskAnswer['lostSpans']): string => list.slice(0, 6).map((s) => `frames ${s.start}-${s.end} (${s.fromSec}-${s.toSec} s)`).join(', ')
  const lost = m.lostSpans.length
    ? ` ${m.lostSpans.length} lost span${m.lostSpans.length === 1 ? '' : 's'} (the subject hidden or the track unsure; look at the contact sheet before adding a point): ${spans(m.lostSpans)}.`
    : ' No lost spans.'
  const out = m.outOfFrameSpans?.length ? ` Out of frame (nothing to fix): ${spans(m.outOfFrameSpans)}.` : ''
  const sheet = m.contactSheet ? ` Contact sheet: ${m.contactSheet}${m.contactSheetLost ? ` (frames ${m.contactSheetLost.shown} of the ${m.contactSheetLost.of} lost spans, the longest)` : ''}` : ''
  return `Mask ${m.maskId} "${m.label}" is ready: ${m.frameCount} frames, mean confidence ${m.meanConfidence} over the frames the subject is in.${lost}${out}${sheet}`
}

async function maskTargetBody(ctx: OperationContext, input: MaskTargetInput & { maskId?: string }): Promise<{ projectId: string; assetId?: string; clipId?: string }> {
  if (input.clipId) return { projectId: input.projectId, clipId: input.clipId }
  // A mask id is unique: the desktop finds its file.
  if (!input.assetId && input.maskId) return { projectId: input.projectId }
  if (!input.assetId) throw new Error('Name assetId or clipId (or maskId, to read or change one mask).')
  return { projectId: input.projectId, assetId: (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId) }
}

export const getSubjectMask: Operation<MaskTargetInput & { maskId?: string; sheet?: boolean; boxes?: boolean; waitSeconds?: number }> = {
  id: 'slates_get_subject_mask',
  description:
    "Read a video file's subject masks (a mask is a matte that follows one subject, a person or a thing, through the whole file). Without maskId: every mask on the file with its status, mean confidence and lost spans. With maskId (alone, or with the file or clip): that mask in full: status (pending, working with progress, ready, failed), confidence for every file frame from 0 to 1, lostSpans (runs under 0.5 where the track is unsure: the subject hidden or the track gone, in frames and seconds; a Hide through this mask covers the whole picture there), outOfFrameSpans (the subject out of the picture: nothing to fix, and a Hide hides nothing there), meanConfidence over the frames the subject is in, the prompts and strokes it was made from, its hand controls and mattePath. sheet true saves a contact sheet PNG (frames across the file with the mask tinted over them, each labelled with its confidence, the middle of the four longest lost spans framed in red) and returns its path: look at it to judge the mask, and before adding a point in a lost span. boxes true adds the subject's box on every frame ([x, y, w, h], null where lost). waitSeconds (up to 50) waits for a mask still being made. Free; runs on this machine.",
  input: z
    .object({
      projectId: z.string().uuid(),
      ...maskTarget,
      maskId: z.string().min(1).max(80).optional().describe('One mask, from the list or from slates_mask_subject.'),
      sheet: z.boolean().optional().describe('Save a contact sheet PNG and return its path.'),
      boxes: z.boolean().optional().describe("Add the subject's box on every frame."),
      waitSeconds: z.number().min(0).max(50).optional().describe('Wait up to this long for a mask still being made.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('subject-mask', 'subject masks')
    const body = await maskTargetBody(ctx, input)
    if (!input.maskId) {
      const r = await ctx.desktop().get<{ masks: Array<{ maskId: string; label: string; status: string; meanConfidence: number | null; lostSpans: unknown[] }>; firstRunDownloadMB?: number }>('/agent/timeline/masks', body)
      const list = r.masks.map((m) => `${m.maskId} "${m.label}" ${m.status}${m.meanConfidence !== null ? `, confidence ${m.meanConfidence}` : ''}${m.lostSpans.length ? `, ${m.lostSpans.length} lost` : ''}`)
      return ok(r, r.masks.length ? `${r.masks.length} mask${r.masks.length === 1 ? '' : 's'}: ${list.join('; ')}.` : 'No subject masks on this file yet: slates_mask_subject makes one (free, on this machine).')
    }
    const r = await ctx.desktop().get<MaskAnswer>('/agent/timeline/masks', {
      ...body, maskId: input.maskId, ...(input.sheet ? { sheet: true } : {}), ...(input.boxes ? { boxes: true } : {}),
      ...(input.waitSeconds ? { waitSeconds: input.waitSeconds } : {}),
    })
    return okWith(r, `${maskWords(r)}`)
  },
}

type MaskSubjectInput = MaskTargetInput & {
  action: 'make' | 'refine' | 'cancel' | 'delete' | 'pin'
  maskId?: string; label?: string; prompts?: unknown[]; strokes?: unknown[]; addPrompts?: unknown[]; removePrompts?: number[]
  addStrokes?: unknown[]; clearStrokesOn?: number[]; params?: Record<string, number>; edges?: boolean; sheet?: boolean; boxes?: boolean; waitSeconds?: number
  hudClipId?: string; side?: 'right' | 'left' | 'above' | 'below'; gap?: number; offset?: { x?: number; y?: number }; hudSize?: [number, number]
}

export const maskSubject: Operation<MaskSubjectInput> = {
  id: 'slates_mask_subject',
  billable: false,
  description:
    "Make, fix or remove a subject mask on a video file, as the Viewer's Mask tool does: a matte that follows one subject through the whole file, which a clip's matte (slates_update_clip) and the subject transitions draw through. Free: it runs on this machine and spends nothing; the first mask downloads the subject mask model once (firstRunDownloadMB). action make: prompts on any frame (clicks, a box or a name; a box or a name is surest on a person) track forward and back through the file; it answers at once while it works, so pass waitSeconds (up to 50) or read slates_get_subject_mask with waitSeconds. action refine (maskId): addPrompts adds points on any frame and tracks again (the fix for a lost span, once the contact sheet shows the subject there: a positive point on it inside the span), removePrompts drops prompts by their place in the list, addStrokes paints into or out of one frame only, clearStrokesOn drops a frame's strokes, params sets feather, grow and smoothing (only those change: no tracking again); every prompt and stroke is kept through any recompute. action cancel stops a mask being made. action delete removes the mask and its files, answering madeFrom (its prompts, strokes and params) so it can be made again. action pin (clipId the subject's clip, hudClipId a title, picture or graphic clip over it on the same timeline): writes position keys so the HUD clip rides beside the subject (side right, left, above or below; gap and offset in fractions of the frame; hudSize [w, h] for a title), smoothed, each key editable; it replaces the HUD clip's position keys. Answers the mask as slates_get_subject_mask does.",
  input: z
    .object({
      projectId: z.string().uuid(),
      action: z.enum(['make', 'refine', 'cancel', 'delete', 'pin']),
      ...maskTarget,
      maskId: z.string().min(1).max(80).optional().describe('refine, cancel, delete: the mask. pin: the subject clip\'s mask (default: its matte\'s, else its newest).'),
      label: z.string().min(1).max(60).optional().describe('What the mask is called in the app.'),
      prompts: z.array(maskPrompt).max(64).optional().describe('make: the prompts. refine: replaces every prompt.'),
      strokes: z.array(maskStroke).max(256).optional().describe('make: strokes to paint. refine: replaces every stroke.'),
      addPrompts: z.array(withoutWords(maskPrompt)).max(64).optional().describe('refine: prompts added to the ones it has.'),
      removePrompts: z.array(z.number().int().min(0)).optional().describe('refine: places in the prompt list to drop (0 is the first).'),
      addStrokes: z.array(withoutWords(maskStroke)).max(256).optional().describe('refine: strokes added to the ones it has.'),
      clearStrokesOn: z.array(z.number().int().min(0)).optional().describe('refine: file frames whose strokes are dropped.'),
      params: maskParams.optional().describe('The hand controls.'),
      edges: z.boolean().optional().describe('Refine hair and soft edges (default false): for hair or fur against a plain background; it can pull in things passing in front, and takes longer.'),
      sheet: z.boolean().optional().describe('With waitSeconds: save a contact sheet PNG of the result.'),
      boxes: z.boolean().optional().describe("Add the subject's box on every frame to the answer."),
      waitSeconds: z.number().min(0).max(50).optional().describe('make, refine: wait up to this long for the mask.'),
      hudClipId: z.string().uuid().optional().describe('pin: the clip that rides beside the subject.'),
      side: z.enum(['right', 'left', 'above', 'below']).optional().describe('pin: which side of the subject. Default right.'),
      gap: z.number().min(0).max(0.5).optional().describe('pin: space between the subject and the HUD, a fraction of the frame height. Default 0.02.'),
      offset: z.object({ x: z.number().min(-2).max(2).optional(), y: z.number().min(-2).max(2).optional() }).strict().optional().describe('pin: moved further by this, fractions of the frame.'),
      hudSize: z.tuple([z.number().min(0).max(4), z.number().min(0).max(4)]).optional().describe("pin: the HUD's [width, height] in fractions of the frame, for a title whose size the cut does not know."),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('subject-mask', 'subject masks')
    if (input.action === 'pin') {
      if (!input.clipId || !input.hudClipId) throw new Error('pin needs clipId (the subject\'s clip) and hudClipId.')
      const { projectId, action, clipId, hudClipId, maskId, side, gap, offset, hudSize } = input
      const r = await ctx.desktop().post<{ hudClipId: string; maskId: string; side: string; keys: number; frames: number; held: Array<{ fromFrame: number; toFrame: number }> }>('/agent/timeline/masks', { projectId, action, clipId, hudClipId, maskId, side, gap, offset, hudSize })
      const held = r.held.length ? ` It holds still where the subject is lost: ${r.held.map((h) => `frames ${h.fromFrame}-${h.toFrame}`).join(', ')} of the HUD clip.` : ''
      return ok(r, `Pinned the HUD clip ${r.side} of the subject over ${r.frames} frames with ${r.keys} position keys.${held}`)
    }
    if (input.action !== 'make' && !input.maskId) throw new Error(`${input.action} needs maskId.`)
    const moments = [input.prompts, input.strokes, input.addPrompts, input.addStrokes].flatMap((l) => l ?? []) as Array<{ timelineFrame?: number }>
    if (!input.clipId && moments.some((m) => m.timelineFrame !== undefined)) throw new Error('timelineFrame is a frame of a clip on the cut: name clipId, or give frame or sec of the file.')
    const { assetId: _a, clipId: _c, projectId: _p, ...rest } = input
    const r = await ctx.desktop().post<MaskAnswer & { stopped?: boolean; deleted?: boolean }>('/agent/timeline/masks', { ...(await maskTargetBody(ctx, input)), ...rest })
    if (input.action === 'cancel') return ok(r, r.stopped ? 'Stopped. The mask keeps its last finished matte.' : 'Nothing was being made.')
    if (input.action === 'delete') return ok(r, r.deleted ? `Deleted. madeFrom holds what it was made from. ${JSON.stringify(r)}` : 'There was no such mask.')
    const first = r.firstRunDownloadMB ? ` The first mask downloads the ${r.firstRunDownloadMB} MB subject mask model once.` : ''
    return okWith(r, `${maskWords(r)}${first}`)
  },
}

// Whip pans in the user's own footage (slate subject masks plan step 5): the desktop routes are
// /agent/timeline/whip-pans (GET reads, POST finds), /agent/timeline/whip-pans/edit and
// /agent/timeline/join-on-whip, the same core as the clip's whip marks and its menu's Join on whip
// (slate `src/main/whips/service.ts`, `src/main/whips/join.ts`). The asset or clip is named as for a beat grid.
const whipTarget = {
  assetId: z.string().min(1).optional().describe('A video asset: its code (VID-A2) or id. Or name clipId.'),
  clipId: z.string().uuid().optional().describe("A clip on the timeline: its file's whips, plus where each lands on the cut (onTimeline, in frames)."),
}

type WhipAnswer = {
  assetId: string
  whips: Array<{ start: number; peak: number; end: number; direction: string; speed: number; confidence: number; sheet?: string }> | null
  hint?: string
  edits?: unknown[]
}

function whipWords(r: WhipAnswer): string {
  if (!r.whips) return r.hint ?? 'Not searched yet.'
  if (!r.whips.length) return 'No whip pans in this file.'
  const list = r.whips.map((w) => `${w.direction} at frame ${w.peak} (${w.start}-${w.end}, ${w.speed} widths/s, confidence ${w.confidence})${w.sheet ? `, sheet ${w.sheet}` : ''}`)
  return `${r.whips.length} whip pan${r.whips.length === 1 ? '' : 's'}: ${list.join('; ')}.`
}

export const getWhipPans: Operation<BeatTargetInput & { sheets?: boolean }> = {
  id: 'slates_get_whip_pans',
  description:
    "Read the whip pans found in a video file (fast camera swings an editor can hide a cut inside): each whip's start, peak and end in the file's own frames (the peak is the fastest, blurriest frame), direction (where the camera turned: right, up-right, up, up-left, left, down-left, down, down-right), speed in frame widths a second, confidence from 0 to 1 (hand-set ones read 1) and the hand edits kept on it. With a clipId it also gives onTimeline: where each lands on the cut, in frames. sheets true saves a contact sheet PNG per whip (five frames from start to end, the peak framed, an arrow for the direction) and returns each path: look at it to judge a whip. Never searches: whips null with a hint means not searched yet (slates_find_whip_pans, free). Correct one with slates_edit_whip_pans.",
  input: z
    .object({
      projectId: z.string().uuid(),
      ...whipTarget,
      sheets: z.boolean().optional().describe('Save a contact sheet per whip and return its path.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('whip-pans', 'whip pans')
    const body = await beatTargetBody(ctx, input)
    const r = await ctx.desktop().get<WhipAnswer>('/agent/timeline/whip-pans', { ...body, ...(input.sheets ? { sheets: true } : {}) })
    return okWith(r, `${whipWords(r)}`)
  },
}

export const findWhipPans: Operation<BeatTargetInput & { sheets?: boolean }> = {
  id: 'slates_find_whip_pans',
  billable: false,
  description:
    "Find the whip pans in a video file on the user's machine, as Find whip pans in the clip's menu does: fast camera swings that smear the whole picture in one direction, the moment an editor cuts inside to join two shots. Free: it spends no credits and nothing leaves the machine; a long file takes a while. Answers each whip's start, peak and end (frames of the file), direction, speed, confidence and a contact sheet PNG (sheets false skips them); look at a sheet before trusting a low-confidence whip. Slow pans, someone crossing the lens, walking and handheld shake are left alone, and a swing that rolls the camera is often missed: mark it with slates_edit_whip_pans. Hand edits already on the file are kept over the new find. Next: slates_join_on_whip.",
  input: z
    .object({
      projectId: z.string().uuid(),
      ...whipTarget,
      sheets: z.boolean().optional().describe('Contact sheets per whip; default true.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('whip-pans', 'finding whip pans')
    const r = await ctx.desktop().post<WhipAnswer>('/agent/timeline/whip-pans', { ...(await beatTargetBody(ctx, input)), ...(input.sheets === false ? { sheets: false } : {}) })
    return okWith(r, `${whipWords(r)}`)
  },
}

const whipDirection = z.enum(['right', 'up-right', 'up', 'up-left', 'left', 'down-left', 'down', 'down-right'])

const whipEditInput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('move'),
    at: z.number().int().min(0).describe('A frame inside the whip, or within 12 frames of it, naming which one.'),
    start: z.number().int().min(0).optional(),
    peak: z.number().int().min(0).optional(),
    end: z.number().int().min(0).optional(),
    direction: whipDirection.optional(),
  }).strict(),
  z.object({
    kind: z.literal('add'),
    start: z.number().int().min(0),
    peak: z.number().int().min(0),
    end: z.number().int().min(0),
    direction: whipDirection.describe('Where the camera turned.'),
  }).strict(),
  z.object({ kind: z.literal('delete'), at: z.number().int().min(0).describe('A frame inside the whip to delete.') }).strict(),
])

export const editWhipPans: Operation<BeatTargetInput & { edits?: Array<z.infer<typeof whipEditInput>>; undo?: boolean; clearEdits?: boolean }> = {
  id: 'slates_edit_whip_pans',
  billable: false,
  description:
    "Correct a video file's whip pans by hand, as dragging the whip marks on a clip does: move a whip's start, peak or end, or set its direction; add a whip the finder missed (start, peak, end, direction); delete a false one. Frames are the file's own, as slates_get_whip_pans gives them; a whip is named by a frame inside it (at). Edits apply in order and are kept: finding again never overwrites them. undo takes back the last edit; clearEdits drops them all. The marks on the clip follow at once. Free. Returns the whips as slates_get_whip_pans does.",
  input: z
    .object({
      projectId: z.string().uuid(),
      ...whipTarget,
      edits: z.array(whipEditInput).min(1).optional().describe('Edits to apply, in order.'),
      undo: z.boolean().optional().describe('Take back the last hand edit.'),
      clearEdits: z.boolean().optional().describe('Drop every hand edit and show what was found.'),
    })
    .strict(),
  async run(input, ctx) {
    if (!input.edits && !input.undo && !input.clearEdits) throw new Error('Send edits, undo: true or clearEdits: true.')
    await ctx.desktop().requireCapability('whip-pans', 'editing whip pans')
    const r = await ctx.desktop().post<WhipAnswer>('/agent/timeline/whip-pans/edit', {
      ...(await beatTargetBody(ctx, input)),
      ...(input.undo ? { undo: true } : input.clearEdits ? { clearEdits: true } : { edits: input.edits }),
    })
    return okWith(r, `Saved. ${whipWords(r)}`)
  },
}

export const joinOnWhip: Operation<{
  projectId: string; fromClipId: string; toClipId: string; fromPeak?: number; toPeak?: number
  blend?: 'dissolve' | 'whip' | 'none'; blendFrames?: number
}> = {
  id: 'slates_join_on_whip',
  billable: false,
  description:
    "First read slates_get_prompting_guide (topic: slates-whip-pans). Join two shots on their whip pans, as Join on whip in the clip's menu does: the outgoing clip is trimmed to end on its whip's peak and the incoming one to start on its own, so the frame at the cut shows both peaks, then a short blend is centred on the cut and the cut hides inside the blur. The two clips must meet on one picture track, and both files need whips (slates_find_whip_pans, or slates_edit_whip_pans to mark one). It uses the outgoing whip nearest the clip's out point and the incoming whip nearest its in point; fromPeak and toPeak (file frames) pick others. blend dissolve (default), whip (the whip-pan transition, turned to sweep the way the outgoing whip turns) or none; blendFrames 2 to 12, default 4. One edit; the trims ripple the track. Answers the clips written, cutFrame, aligned (both peaks land on the cut), shown (the file frames at the cut), directionMatch, speedRatio, brightnessGap and warnings: a mismatch is reported, never hidden, so tell the user. whoosh.atFrame is where a whoosh's loudest moment goes: a free stock whoosh comes first (slates_list_stock_sfx), its attack landed on that frame; making one with Sound Effects costs credits, so ask first.",
  input: z
    .object({
      projectId: z.string().uuid(),
      fromClipId: z.string().uuid().describe('The outgoing clip.'),
      toClipId: z.string().uuid().describe('The incoming clip; it starts where the outgoing one ends.'),
      fromPeak: z.number().int().min(0).optional().describe('The outgoing whip, by a frame of its file inside it.'),
      toPeak: z.number().int().min(0).optional().describe('The incoming whip, by a frame of its file inside it.'),
      blend: z.enum(['dissolve', 'whip', 'none']).optional().describe('The blend across the cut. Default dissolve.'),
      blendFrames: z.number().int().min(2).max(12).optional().describe('The blend in frames, centred on the cut. Default 4.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('whip-pans', 'joining on a whip')
    const r = await ctx.desktop().post<{ cutFrame: number; aligned: boolean; directionMatch: boolean; warnings: string[] }>('/agent/timeline/join-on-whip', input)
    const warn = r.warnings.length ? ` Tell the user: ${r.warnings.join(' ')}` : ''
    return ok(r, `Joined on the whip at frame ${r.cutFrame}${r.aligned ? ', both peaks on the cut' : ''}.${warn}`)
  },
}

export const extractVideoFrame: Operation<{ projectId: string; assetId: string; at?: 'first' | 'last' | number }> = {
  id: 'slates_extract_video_frame',
  description:
    "Save one frame of a clip as a new picture in Media, as the clip card's camera does: at 'first', 'last' (default 'first') or a second. Free. The usual continuity move: extract a clip's last frame and use it as the next clip's first frame. To only look at a clip, use slates_look_at_assets; this one adds a picture to the project, at the file's full size: look at it with fullRes to check a small plate.",
  input: z
    .object({
      projectId: z.string().uuid(),
      assetId: z.string().min(1).describe('The clip, UUID or badge code.'),
      at: z.union([z.enum(['first', 'last']), z.number().min(0)]).optional(),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('frame-extract', 'extracting a frame')
    const id = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId)
    return ok(await ctx.desktop().post('/agent/assets/extract-frame', { assetId: id, at: input.at ?? 'first' }))
  },
}

// ── Motion tracking (routes-motion-track.ts) ─

const MOTION_TRACKING = 'motion tracking'

const pictureFraction = z.number().min(0).max(1)

const sourceFrameInput = z.number().int().min(0)

const motionTimelineInput = {
  projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
  timelineId: z.string().min(1).optional().describe("Defaults to the clip's own timeline, or the project's default."),
}

export const trackMotion: Operation<{
  projectId?: string
  timelineId?: string
  clipId: string
  mode: 'point' | 'planar'
  name?: string
  referenceFrame?: number
  startFrame?: number
  endFrame?: number
  point?: { x: number; y: number }
  corners?: Array<[number, number]>
  roiSize?: number
  continues?: string
}> = {
  id: 'slates_track_motion',
  billable: false,
  description:
    "Track something through a video clip so another clip can be pinned to it (slates_pin_clip_to_track): a point (a thing's place, size and turn) or a plane (the four corners of a flat surface in perspective: a sign, a screen, a phone, a wall). Place it on referenceFrame, which must show it clear and sharp: look at that frame first (slates_extract_video_frame) and give the place exactly. Places are fractions of the source picture, 0,0 its top left and 1,1 its bottom right; frames are the source file's own (slates_get_timeline gives each clip's sourceInFrame and sourceFps). Returns the saved track: frames, meanConfidence (0 to 1) and occludedFrames, where something covered it and its place is carried across. notTracked and note say which stretches of the clip it never saw, between two parts too: there a pinned clip glides between tracked places and holds past the ends, and a Hide covers the whole picture. To fill one, call again with continues set to the track's id: what followed it stays on it, all in one step (checkpointId goes back, with slates_timeline_restore). The joined track has a new id in track.id and the old id is gone; notTracked then says what is still missing, so call again for that. A face that turns away or is covered is hidden better through a subject mask. Something with no detail, like a blank wall, is refused. Up to a few minutes for a long clip: if the call times out, slates_list_motion_tracks shows the track once it is saved. Free.",
  input: z.object({
    ...motionTimelineInput,
    clipId: z.string().min(1).describe('The video clip to track in.'),
    mode: z.enum(['point', 'planar']).describe('point: one thing. planar: a flat surface, for a clip laid on it in perspective.'),
    continues: z.string().min(1).optional().describe("A motion track to carry on through what it never saw, instead of making a new one. Needs referenceFrame and point or corners: a frame in or near the missing stretch that shows the thing well, which need not be the frame where it was lost. Leave out name, startFrame and endFrame. On failure nothing changes."),
    name: z.string().min(1).max(80).optional().describe('Default "Point 1", "Plane 1" and so on.'),
    referenceFrame: sourceFrameInput.optional().describe("Source frame the target is placed on. Default startFrame, or the clip's first frame."),
    startFrame: sourceFrameInput.optional().describe('First source frame to track. Default the first the clip plays.'),
    endFrame: sourceFrameInput.optional().describe('Last source frame to track. Default the last the clip plays.'),
    point: z.object({ x: pictureFraction, y: pictureFraction }).strict().optional().describe('point mode: where the thing is on referenceFrame. Default the middle.'),
    corners: z.array(z.tuple([pictureFraction, pictureFraction])).length(4).optional().describe('planar mode: the surface on referenceFrame as [x, y] four times: top left, top right, bottom right, bottom left. Default the middle 40%.'),
    roiSize: z.number().min(0.02).max(1).optional().describe("point mode: the square followed round the point, a share of the picture's shorter side. Make it just cover the thing."),
  }).strict(),
  async run(input, ctx) {
    if (input.mode === 'point' && input.corners) throw new Error('corners places a plane: use mode planar, or give point.')
    if (input.mode === 'planar' && (input.point || input.roiSize !== undefined)) throw new Error('point and roiSize place a point: use mode point, or give corners.')
    if (input.continues !== undefined) {
      const extra = (['name', 'startFrame', 'endFrame'] as const).filter((f) => input[f] !== undefined)
      if (extra.length) throw new Error(`continues keeps the track's name and follows it through what it has not seen: leave out ${extra.join(', ')}.`)
      if (input.referenceFrame === undefined || !(input.point ?? input.corners)) throw new Error(`continues needs referenceFrame, a source frame that shows it well, and ${input.mode === 'planar' ? 'corners' : 'point'}, where it is there.`)
    }
    await ctx.desktop().requireCapability('motion-tracking', MOTION_TRACKING)
    // An older app drops the field and makes a second track that nothing follows.
    if (input.continues !== undefined) await ctx.desktop().requireCapability('track-continues', 'carrying a motion track on')
    return ok(await ctx.desktop().post('/agent/timeline/motion-track', input))
  },
}

export const listMotionTracks: Operation<{ projectId?: string; timelineId?: string }> = {
  id: 'slates_list_motion_tracks',
  billable: false,
  description:
    "List a timeline's motion tracks: each one's mode, source clip, source frames, meanConfidence, occludedFrames, notTracked (every stretch its clip plays that it never saw; note says how to mend what follows it there), its first and last place, and the clips pinned to it. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('motion-tracking', MOTION_TRACKING)
    return ok(await ctx.desktop().get('/agent/timeline/motion-tracks', input))
  },
}

export const deleteMotionTrack: Operation<{ projectId?: string; timelineId?: string; trackId: string }> = {
  id: 'slates_delete_motion_track',
  billable: false,
  description:
    'Delete a motion track. Clips pinned to it stay, let go where their own position puts them (unpinnedClipIds names them). Tracking again is free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
    trackId: z.string().min(1).describe('From slates_list_motion_tracks.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('motion-tracking', MOTION_TRACKING)
    return ok(await ctx.desktop().post('/agent/timeline/delete-motion-track', input))
  },
}

export const pinClipToTrack: Operation<{
  projectId?: string
  timelineId?: string
  clipId: string
  trackId: string | null
  mode?: 'point' | 'planar'
  offsetX?: number
  offsetY?: number
  scale?: number
  rotation?: number
  applyScale?: boolean
  applyRotation?: boolean
  stands?: boolean
  behindSubject?: boolean
  maskId?: string
}> = {
  id: 'slates_pin_clip_to_track',
  billable: false,
  description:
    "Pin a clip (text, picture, video or a graphic, on a track above) to a motion track from slates_track_motion, change its pin, or let it go (trackId null). mode point keeps the clip where it sits beside the target and moves, sizes and turns it with the target; planar lays the clip over the tracked surface in perspective (a screen or sign replacement), ignoring its own position and size. With stands it stands up from that surface on its bottom edge instead, in its own shape (a sign on a road, a card on a table). behindSubject draws it behind the tracked clip's subject, so a person passes in front: that clip needs a subject mask (slates_mask_subject). On the track it is already pinned to, fields left out keep their values. Check a few frames with slates_render_timeline_frames. Free.",
  input: z.object({
    ...motionTimelineInput,
    clipId: z.string().min(1).describe('The clip to pin, not the clip the track was made on.'),
    trackId: z.string().min(1).nullable().describe('From slates_track_motion or slates_list_motion_tracks; null lets the clip go.'),
    mode: z.enum(['point', 'planar']).optional().describe("Default the track's own. planar needs a planar track."),
    offsetX: z.number().min(-1).max(1).optional().describe('Moves it right: a fraction of the frame (point) or the plane (planar). Default 0.'),
    offsetY: z.number().min(-1).max(1).optional().describe('Moves it down, in the same fractions. Default 0.'),
    scale: z.number().min(0.05).max(10).optional().describe('Its size on the track: 1 is its own size (point) or the whole plane (planar).'),
    rotation: z.number().min(-360).max(360).optional().describe('Degrees clockwise, on top of the track. Default 0.'),
    applyScale: z.boolean().optional().describe('point: false keeps its size as the target grows or shrinks. Default true.'),
    applyRotation: z.boolean().optional().describe('point: false keeps it upright as the target turns. Default true.'),
    stands: z.boolean().optional().describe('planar: true stands the clip upright on the surface, its foot moved by offsetX and offsetY; false lays it flat. Default false.'),
    behindSubject: z.boolean().optional().describe("true draws it behind the tracked clip's subject mask; false puts it in front again."),
    maskId: z.string().min(1).optional().describe('Which subject mask to go behind, when the tracked clip has several.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('motion-tracking', MOTION_TRACKING)
    // A desktop from before it would lay the clip flat and say nothing.
    if (input.stands) await ctx.desktop().requireCapability('pin-stands', 'standing a pinned clip upright')
    return ok(await ctx.desktop().post('/agent/timeline/pin-to-track', input))
  },
}

// ── Adjustment layers and compound clips (routes-compound.ts) ─

const ADJUSTMENT_COMPOUND = 'adjustment layers and compound clips'

export const addAdjustmentLayer: Operation<{
  projectId?: string
  timelineId?: string
  startFrame: number
  endFrame: number
  trackId?: string
  name?: string
  look?: z.infer<typeof clipLookInput>
  blur?: { amount: number }
  opacity?: number
}> = {
  id: 'slates_add_adjustment_layer',
  billable: false,
  description:
    'Make several clips warmer, cooler, darker, brighter or blurrier at once with an adjustment layer from startFrame to endFrame. One look or LUT over a scene or the whole cut, a blur behind a title. Without trackId it goes on the overlay track just above the video, made if there is none free, so titles above it stay as they are. opacity is how much of it shows. Returns the clip and its track; change it with slates_update_clip (look, blur, matte for a shape, fades), key it with slates_set_clip_keyframes, take it off with slates_remove_timeline_clips, and check a frame with slates_render_timeline_frames. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
    startFrame: z.number().int().min(0).describe('First timeline frame it changes.'),
    endFrame: z.number().int().min(1).describe('The timeline frame it stops before.'),
    trackId: z.string().min(1).optional().describe('A video or overlay track with room there; only tracks under it change.'),
    name: z.string().min(1).max(120).optional().describe('Its name on the timeline. Default "Adjustment layer".'),
    look: clipLookInput.optional().describe('The grade, as slates_update_clip takes it, laid over the picture as it already is.'),
    blur: z.object({ amount: z.number().min(0).max(1).describe('0 sharp to 1 very soft.') }).strict().optional().describe('A lens blur over everything under it.'),
    opacity: z.number().min(0).max(1).optional().describe('How much of it shows. Default 1, all of it.'),
  }).strict(),
  async run(input, ctx) {
    if (input.endFrame <= input.startFrame) throw new Error('endFrame must be after startFrame')
    await ctx.desktop().requireCapability('adjustment-and-compound', ADJUSTMENT_COMPOUND)
    if (newerBlend(input.look)) await ctx.desktop().requireCapability('picture-effects', PICTURE_EFFECTS)
    return ok(await ctx.desktop().post('/agent/timeline/add-adjustment-layer', input))
  },
}

export const createCompoundClip: Operation<{ projectId?: string; timelineId?: string; clipIds: string[]; name?: string; linked?: boolean }> = {
  id: 'slates_create_compound_clip',
  billable: false,
  description:
    'Group clips on any tracks into one compound clip in their place, to move, trim, grade, fade or mute whole. They move onto a timeline of their own (compoundTimelineId in the answer) under new IDs: pass that as timelineId to read or edit inside, and every compound clip playing it follows. Set the whole with slates_update_clip on the returned clip. Clips linked to the named ones come along. Compound clips can hold compound clips, four deep. slates_decompose_compound_clip takes one apart. Save slates_timeline_checkpoint first if it might be undone. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the clips' own timeline."),
    clipIds: z.array(z.string().min(1)).min(1).max(500).describe('The clips to group, all on one timeline.'),
    name: z.string().min(1).max(120).optional().describe('Default "Compound clip 1" and so on.'),
    linked: z.boolean().optional().describe('false leaves the clips linked to these where they are. Default true.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('adjustment-and-compound', ADJUSTMENT_COMPOUND)
    return ok(await ctx.desktop().post('/agent/timeline/create-compound-clip', input))
  },
}

export const decomposeCompoundClip: Operation<{ projectId?: string; timelineId?: string; clipId: string }> = {
  id: 'slates_decompose_compound_clip',
  billable: false,
  description:
    "Take a compound clip apart: its clips go back on the timeline where it played them, trimmed as it was, on free tracks or new ones that keep their stacking, under new IDs (clipIds in the answer). Its volume and mute carry over; its own look, transform, fades and keys go. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the clip's own timeline."),
    clipId: z.string().min(1).describe('The compound clip (kind "compound" in slates_get_timeline).'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('adjustment-and-compound', ADJUSTMENT_COMPOUND)
    return ok(await ctx.desktop().post('/agent/timeline/decompose-compound-clip', input))
  },
}

// ── Motion blur and camera shake (routes-motion-effects.ts) ─

export const setMotionBlur: Operation<{ projectId?: string; timelineId?: string; clipId: string; enabled: boolean; shutterAngle?: number; samples?: number }> = {
  id: 'slates_set_motion_blur',
  billable: false,
  description:
    "Turn a clip's motion blur on or off: a video, picture, title, graphic or compound clip streaks by how far its own keys, motion track pin and camera shake move it while the shutter is open. It blurs the clip's move, never what moves inside its footage, so key or shake it first. shutterAngle is the streak's length. Drawn alike in the monitor, slates_render_timeline_frames and the export. Returns the clip. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the clip's own timeline."),
    clipId: z.string().min(1).describe('A clip on a video or overlay track (slates_get_timeline).'),
    enabled: z.boolean(),
    shutterAngle: z.number().min(0).max(360).optional().describe("Degrees the shutter is open: 180 (default) is film's own, 360 the longest streak."),
    samples: z.number().int().min(5).max(17).refine((n) => n % 2 === 1, { message: 'samples must be odd' }).optional().describe('The fewest pictures blended, an odd number; default 9. A long streak blends more by itself.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('motion-effects', MOTION_EFFECTS)
    return ok(await ctx.desktop().post('/agent/timeline/set-motion-blur', input))
  },
}

const SHAKE_PRESET_IDS = ['handheld', 'punch-hit', 'bass-thump', 'earthquake', 'whip-jolt'] as const

const shakeHit = z.object({
  frame: z.number().min(0).describe('A timeline frame.'),
  strength: z.number().min(0).max(1).optional().describe('Default 1.'),
  decayFrames: z.number().min(1).max(600).optional().describe('Timeline frames it takes to die away.'),
}).strict()

export const setCameraShake: Operation<{
  projectId?: string
  timelineId?: string
  clipId: string
  preset: (typeof SHAKE_PRESET_IDS)[number] | null
  intensity?: number
  frequency?: number
  rotation?: number
  zoom?: number
  seed?: number
  edgeOverscan?: boolean
  hits?: Array<z.infer<typeof shakeHit>>
  syncTo?: 'beats' | 'transients'
  syncStrength?: number
  syncDecayFrames?: number
  syncMaxHits?: number
}> = {
  id: 'slates_set_camera_shake',
  billable: false,
  description:
    "Shake a clip like a camera, or stop (preset null). handheld sways and earthquake trembles all the time; punch-hit (a hard jolt and zoom), bass-thump (a soft push in) and whip-jolt (a sideways snap) jolt on hits. Put the hits where they belong: syncTo transients finds the drums, booms and slams heard while the clip plays, syncTo beats uses the music's beat grid (slates_find_beats first) and markers named Beat, or send hits yourself; with none they come at frequency a second from the clip's start. Fields left out keep what the clip has. A clip that fills the frame is scaled up just enough that no edge shows (edgeOverscan false stops that). On an adjustment layer it shakes everything under it. Ride it with shakeIntensity keys in slates_set_clip_keyframes, and add slates_set_motion_blur so the jolts streak. Returns the clip and hitCount. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the clip's own timeline."),
    clipId: z.string().min(1).describe('A clip on a video or overlay track (slates_get_timeline).'),
    preset: z.enum(SHAKE_PRESET_IDS).nullable().describe('null takes the shake off.'),
    intensity: z.number().min(0).max(1).optional().describe('How hard. Default 0.5.'),
    frequency: z.number().min(0.5).max(30).optional().describe('Hz. handheld and earthquake: how fast it moves. The others: hits a second, when they have no hits.'),
    rotation: z.number().min(0).max(1).optional().describe("How much it turns. Default the preset's."),
    zoom: z.number().min(0).max(1).optional().describe("How much it zooms. Default the preset's."),
    seed: z.number().int().optional().describe('Another whole number shakes another way; the same one always shakes the same.'),
    edgeOverscan: z.boolean().optional().describe('Default true: no edge ever shows.'),
    hits: z.array(shakeHit).max(500).optional().describe('punch-hit, bass-thump and whip-jolt only. They move with the clip; [] clears them.'),
    syncTo: z.enum(['beats', 'transients']).optional().describe('Finds the hits for you, in place of hits.'),
    syncStrength: z.number().min(0).max(1).optional().describe("The strongest found hit's strength. Default 1."),
    syncDecayFrames: z.number().min(1).max(600).optional().describe('How long each found hit takes to die away.'),
    syncMaxHits: z.number().int().min(1).max(250).optional().describe('Keeps only the strongest. Default 60 for transients, every beat for beats.'),
  }).strict(),
  async run(input, ctx) {
    if (input.syncTo && input.hits) throw new Error('Send hits or syncTo, not both')
    await ctx.desktop().requireCapability('motion-effects', MOTION_EFFECTS)
    return ok(await ctx.desktop().post('/agent/timeline/set-camera-shake', input))
  },
}

// ── Smooth slow motion (routes-retiming.ts) ─

export const setOpticalFlow: Operation<{
  projectId?: string; timelineId?: string; clipId: string; mode: 'nearest' | 'optical-flow'; engine?: 'auto' | 'neural' | 'flow'
}> = {
  id: 'slates_set_optical_flow',
  billable: false,
  description:
    "Make a slowed clip's slow motion smooth instead of choppy (Smooth slow-mo on screen): new in-between frames follow how the picture moves. Slow the clip first (slates_update_clip speed below 0.75, or a speedRamp that slows anywhere below 1); a clip its file already has enough frames for is refused. It runs on this machine, from a few seconds to a few minutes for a long or large clip, and the original file is untouched; the preview, stills and the export then play the new frames, and the sound stays the clip's own. Asking again for the same clip runs nothing, so call again if a long one timed out. Call again after slowing it further or trimming it longer (needsAnotherRun; in slates_get_timeline, a retiming whose playing is false). Fast or crossing motion can bend between frames: look at one with slates_render_timeline_frames. mode 'nearest' goes back to held frames. Returns the clip, slowestSpeed, engineUsed, frameRate, cachePath and needsAnotherRun. Undo restores it. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the clip's own timeline."),
    clipId: z.string().min(1).describe('A slowed video clip (slates_get_timeline).'),
    mode: z.enum(['nearest', 'optical-flow']).describe('optical-flow makes the frames between; nearest holds each frame.'),
    engine: z.enum(['auto', 'neural', 'flow']).optional().describe('auto (default) takes the best that runs well on this machine. neural is the best, downloading a small model once; flow needs no download.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('retiming-and-headless', RETIMING_AND_HEADLESS)
    return ok(await ctx.desktop().post('/agent/timeline/set-optical-flow', input))
  },
}

// ── Dropped-frame repair (routes-frame-repair.ts) ─

const frameRepairAssetInput = {
  projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
  assetId: z.string().min(1).describe('A video asset code (VID-V3) or ID.'),
}

export const scanDroppedFrames: Operation<{ projectId?: string; assetId: string; force?: boolean }> = {
  id: 'slates_scan_dropped_frames',
  billable: false,
  description: 'Scan a video for dropped or frozen frames and save the scan on the asset. Returns gaps, times, and a motion trace, or the reason the video format is unsupported. Free and local. Requires frame-repair.',
  input: z.object({
    ...frameRepairAssetInput,
    force: z.boolean().optional().describe('Scan again instead of reusing the stored result.'),
  }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('frame-repair', 'dropped-frame repair')
    const assetId = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId)
    const scan = await desktop.post<{ unsupportedReason?: string }>('/agent/assets/scan-dropped-frames', { ...input, assetId })
    return ok(scan, scan.unsupportedReason)
  },
}

export const repairDroppedFrames: Operation<{ projectId?: string; assetId: string; timelineId?: string; clipId?: string }> = {
  id: 'slates_repair_dropped_frames',
  billable: false,
  description: 'Fill dropped or frozen frames and save a repaired video in Media. The original stays intact. With clipId, replace that clip’s source with the repaired copy and check timeline.replaced in the result. Free and local. Requires frame-repair.',
  input: z.object({
    ...frameRepairAssetInput,
    timelineId: z.string().min(1).optional().describe('With clipId, defaults to the clip’s own timeline.'),
    clipId: z.string().min(1).optional().describe('An unlocked timeline clip using this video.'),
  }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('frame-repair', 'dropped-frame repair')
    const assetId = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId)
    return ok(await desktop.post('/agent/assets/repair-dropped-frames', { ...input, assetId }))
  },
}

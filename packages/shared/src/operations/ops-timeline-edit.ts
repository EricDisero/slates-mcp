import { DesktopTimeoutError, SlatesDesktopClient } from '../clients/desktop.js'
import { NB3_LAYER_DEFAULT, NB3_LAYER_MAX, NB3_LAYER_MIN, NB3_PERCEPTION_TASKS, NB3_RESOLUTIONS, NB3_SEGMENT_MAX, NB3_SEGMENT_MIN, NB3_SEGMENT_PLACEMENTS, NB3_STUDIO_ASPECT_RATIOS, NB3_UPSAMPLE_RESOLUTIONS, type Nb3UpsampleResolution, nb3LayersCostKey, nb3PerceptionCostKey, nb3SegmentCostKey, nb3SvgCostKey, nb3UpsampleCostKey } from '../prompts/model-capabilities.js'
import { type Clearable, clearable, refuseLosing } from './clip-merge.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { outlined, withoutWords } from './copy-schema.js'
import { FRAME_RATE_NAMES, frameRateInput, requireFrameRates } from './frame-rates.js'
import { JOINS_SENT_ALONG, joinPictures } from './join-pictures.js'
import { priceOf } from './price.js'
import { CUT_AIR_SEC, describeSpeech, speechAround, speechOf } from './speech-cuts.js'
import { refuseHeardSpeed, refuseHeardStretch, refusePastedSpeed, refuseWakingLane } from './voice-speed.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v3'
import { AUDIO_BITRATES, AUDIO_BITRATE_DEFAULT, AUDIO_TONE, AssetRefs, type AttackAlign, type BeatTargetInput, CHARACTER_VOICES, COLOUR_GRADE, CONFIRM_GATE_SENTENCE, CONFIRM_PARAM, type CutOptions, type LoudnessAsk, type Operation, type OperationContext, type OperationResult, PAID_BEFORE, PRO_AUDIO, SOUND_CROSSFADE_MS, SOUND_CURVES, SOUND_SIDES, SUBTITLE_FILES, type SoundEdges, type TracksWithClips, absolutePath, approvedCreditsField, approvedSpend, asksFirst, asksSoundEdges, attackAlignInput, attackAlignOf, audioBitrateInput, audioEffectList, beatTargetBody, captionFileInput, clipGradeInput, creditsFromDollars, cutOptionsInput, deliveryAspectInput, describeResolvedRefs, exportEncodingInput, exportEncodingShape, exportTimelineTarget, fmtCredits, folderBody, folderIdField, heldBody, imageReferenceCap, keyframeKeys, landed, localFile, loudnessTargetInput, maskShapeInput, ok, okWith, orderPlaced, paidUnits, referenceCapRefusal, requestIdField, requestUuid, requireActionFields, requireDeliveryEncoding, requireGuideRead, requireLoudnessTarget, requireNamedCut, requireSoundPrecision, resolveAssetRefs, soundEdgesInput, stillArriving, taxonomyInput, timelineFrames, toolPriceChanged, withoutNulls, zEnum } from './ops-core.js'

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
    "Read a video file's subject masks (a mask is a matte that follows one subject, a person or a thing, through the whole file). Without maskId: every mask on the file with its status, mean confidence and lost spans. With maskId (alone, or with the file or clip): that mask in full: status (pending, working with progress, ready, failed), confidence for every file frame from 0 to 1, lostSpans (runs under 0.5 where the track is unsure: the subject hidden or the track gone, in frames and seconds; a Hide through this mask covers the whole picture there), outOfFrameSpans (the subject out of the picture: nothing to fix, and a Hide hides nothing there), meanConfidence over the frames the subject is in, the prompts and strokes it was made from, its hand controls and mattePath. sheet true saves a contact sheet PNG (frames across the file with the mask tinted over them, each labelled with its confidence, the middle of the four longest lost spans framed in red) and returns its path: look at it to judge the mask, and before adding a point in a lost span. boxes true adds the subject's box on every frame ([x, y, w, h], null where lost). waitSeconds (up to 50) waits for a mask still being made. Free; runs on this machine. Requires subject-mask; update Slates on capability refusal.",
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
    "Make, fix or remove a subject mask on a video file, as the Viewer's Mask tool does: a matte that follows one subject through the whole file, which a clip's matte (slates_update_clip) and the subject transitions draw through. Free: it runs on this machine and spends nothing; the first mask downloads the subject mask model once (firstRunDownloadMB). action make: prompts on any frame (clicks, a box or a name; a box or a name is surest on a person) track forward and back through the file; it answers at once while it works, so pass waitSeconds (up to 50) or read slates_get_subject_mask with waitSeconds. action refine (maskId): addPrompts adds points on any frame and tracks again (the fix for a lost span, once the contact sheet shows the subject there: a positive point on it inside the span), removePrompts drops prompts by their place in the list, addStrokes paints into or out of one frame only, clearStrokesOn drops a frame's strokes, params sets feather, grow and smoothing (only those change: no tracking again); every prompt and stroke is kept through any recompute. action cancel stops a mask being made. action delete removes the mask and its files, answering madeFrom (its prompts, strokes and params) so it can be made again. action pin (clipId the subject's clip, hudClipId a title, picture or graphic clip over it on the same timeline): writes position keys so the HUD clip rides beside the subject (side right, left, above or below; gap and offset in fractions of the frame; hudSize [w, h] for a title), smoothed, each key editable; it replaces the HUD clip's position keys. Answers the mask as slates_get_subject_mask does. Requires subject-mask; update Slates on capability refusal.",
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
    "Read the whip pans found in a video file (fast camera swings an editor can hide a cut inside): each whip's start, peak and end in the file's own frames (the peak is the fastest, blurriest frame), direction (where the camera turned: right, up-right, up, up-left, left, down-left, down, down-right), speed in frame widths a second, confidence from 0 to 1 (hand-set ones read 1) and the hand edits kept on it. With a clipId it also gives onTimeline: where each lands on the cut, in frames. sheets true saves a contact sheet PNG per whip (five frames from start to end, the peak framed, an arrow for the direction) and returns each path: look at it to judge a whip. Never searches: whips null with a hint means not searched yet (slates_find_whip_pans, free). Correct one with slates_edit_whip_pans. Requires whip-pans; update Slates on capability refusal.",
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
    "Find the whip pans in a video file on the user's machine, as Find whip pans in the clip's menu does: fast camera swings that smear the whole picture in one direction, the moment an editor cuts inside to join two shots. Free: it spends no credits and nothing leaves the machine; a long file takes a while. Answers each whip's start, peak and end (frames of the file), direction, speed, confidence and a contact sheet PNG (sheets false skips them); look at a sheet before trusting a low-confidence whip. Slow pans, someone crossing the lens, walking and handheld shake are left alone, and a swing that rolls the camera is often missed: mark it with slates_edit_whip_pans. Hand edits already on the file are kept over the new find. Next: slates_join_on_whip. Requires whip-pans; update Slates on capability refusal.",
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
    "Correct a video file's whip pans by hand, as dragging the whip marks on a clip does: move a whip's start, peak or end, or set its direction; add a whip the finder missed (start, peak, end, direction); delete a false one. Frames are the file's own, as slates_get_whip_pans gives them; a whip is named by a frame inside it (at). Edits apply in order and are kept: finding again never overwrites them. undo takes back the last edit; clearEdits drops them all. The marks on the clip follow at once. Free. Returns the whips as slates_get_whip_pans does. Requires whip-pans; update Slates on capability refusal.",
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
    "First read slates_get_prompting_guide (topic: slates-whip-pans). Join two shots on their whip pans, as Join on whip in the clip's menu does: the outgoing clip is trimmed to end on its whip's peak and the incoming one to start on its own, so the frame at the cut shows both peaks, then a short blend is centred on the cut and the cut hides inside the blur. The two clips must meet on one picture track, and both files need whips (slates_find_whip_pans, or slates_edit_whip_pans to mark one). It uses the outgoing whip nearest the clip's out point and the incoming whip nearest its in point; fromPeak and toPeak (file frames) pick others. blend dissolve (default), whip (the whip-pan transition, turned to sweep the way the outgoing whip turns) or none; blendFrames 2 to 12, default 4. One edit; the trims ripple the track. Answers the clips written, cutFrame, aligned (both peaks land on the cut), shown (the file frames at the cut), directionMatch, speedRatio, brightnessGap and warnings: a mismatch is reported, never hidden, so tell the user. whoosh.atFrame is where a whoosh's loudest moment goes: a free stock whoosh comes first (slates_list_stock_sfx), its attack landed on that frame; making one with Sound Effects costs credits, so ask first. Requires whip-pans; update Slates on capability refusal.",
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
  id: 'slates_export_cuts', description: 'Start or retry a background export of existing named cuts to local files without generating media or spending credits. Version 2 selects cuts × delivery aspects from slates_get_variant_grid and returns batchId, manifestPath and frozen named outputs immediately; poll slates_get_export_batch. Version 2 with variants (a pick read through slates_get_variants grid) and items [] exports every variant of a cut\'s slots in every picked format in one request, adding the rows a combination lacks: one body and ten hooks in four formats is forty named files. Each variant\'s picture is joined from parts rendered once per format and kept, so a shared body renders once and an unchanged export again renders nothing; an output cut at a seam carries segments (parts, reused), and one that rendered whole says why. Variants requires variant-grid. Repeating the same batchId and selection reattaches or retries unfinished outputs; completed files are checked and never overwritten. Naming, delivery and provenance are frozen by the desktop. CSV contains completed MP4s only and is unverified against a live Meta import. Missing takes are reported per cut, never filled. Version 2 requires ad-variant-export; update Slates on capability refusal. Legacy directory/manifestId/items/action requests remain supported. For one cut, slates_export_video is enough.',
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
  id: 'slates_get_export_batch', description: 'How an export stands. Needs projectId, with exportId or batchId. exportId (from slates_export_video or slates_export_sound) with waitSeconds 45: waiting, running with its percent, completed with the file, its size and checks (checksLeft: true: ask once more for those), or failed with the reason. batchId (from slates_export_cuts): an ad variant batch, its receipts and per-output states, after a desktop restart too; neither id lists the saved batches in the project. Never starts or retries a render and never spends credits. Requires export-background or ad-variant-export; update Slates on capability refusal.',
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
  id: 'slates_cancel_export_batch', description: 'Stop an export. exportId (from slates_export_video) stops that one video at once, waiting or drawing, and answers how it ended: cancelled with no file written, or completed when the file was already in place. batchId (from slates_export_cuts) stops an ad variant batch: mode now stops the output being made, after-current finishes it first; finished files and frozen names stay for a retry with slates_export_cuts. Never generates media or spends credits. Requires export-stop or ad-variant-export; update Slates on capability refusal.',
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
  id: 'slates_get_variant_grid', description: 'Read the variant grid of existing named cuts, recorded slot choices, missing takes and delivery format ids with actual dimensions. Shows absent combinations without creating them; missing-take prices are local quotes, never generation requests. Of the missing takes in a row, missingTakesMaking are being made and already paid for, and missingTakesHere are made and only need placing; missingTakeCredits prices the rest, null only when one of those has no price. Select existing timelineIds and returned aspects for slates_export_cuts. For a cut\'s slots (hooks, body, end card) crossed with formats, read slates_get_variants with grid. Requires ad-variant-export; update Slates on capability refusal.',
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
  description: "Read a cut's ad variants: hooks, a shared body and an end card as slots laid end to end, each slot's alternatives (each a timeline: sequenceId, its length), and the variant rows, one alternative per slot, each built into an ordinary timeline (cutId) with its seams (J-cut, L-cut, crossfade or cut, who picked it and why, and what the media held back) and its state: current, edited by hand and left alone, or unbuilt, with behind once its sources changed since its timeline was built. The cut's own tracks are the bed under every variant. Any timeline of the family answers: the cut, a slot's sequence or a variant's timeline. With grid, it adds the grid for a pick of alternatives per slot and of delivery formats: each combination (name, variantId and cutId, null when no row has it yet), files (combinations × formats), the formats offered with their sizes, and missingTakes (shotIds of intended takes the picked alternatives lack; credits, what making them bills in all, the figure to quote; costs, dollars per take request; both null when unpriceable; making: Shots being made now, already paid for; here: Shots whose take is made and only needs placing; the grid never generates). Export that pick with slates_export_cuts variants. Reading writes nothing: a behind variant catches up when its timeline is opened (slates_get_timeline) or exported, after any slates_edit_variant_slots or slates_edit_variants call, and on rebuild, which also drops hand edits. Requires ad-variants; update Slates on capability refusal.",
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
  description: "Add, rename, move or remove a cut's ad-variant slots (hook, body, end card: names, never types) and their alternatives, as the Ad variants view in the Inspector does. add-alternative with clipIds collapses those clips off the cut into a new nested sequence, so the body exists once and a fix to it shows in every variant; the first slot made from clips, or one named Body, anchors the bed where its clips sat. Without clipIds or sequenceId it makes an empty sequence to fill with slates_add_clip_to_timeline (its sequenceId is the timelineId). Removing an alternative also removes the variant rows that pick it (removedVariantIds), each with its timeline unless edited by hand; removing a slot drops each row's pick for it. A removed slot's or alternative's own sequence stays, as an ordinary cut. Every unedited variant rebuilds after. Returns the whole set as slates_get_variants does, with the new slotId or alternativeId. Requires ad-variants; update Slates on capability refusal.",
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
  description: "Add, change, rebuild or remove ad variant rows on a cut's slots, as the Ad variants view does. Each row picks one alternative per slot and is built into an ordinary timeline (cutId), named for ad export, ready for slates_export_cuts. Seams: the picture always cuts where slots meet; the sound is picked from the transcripts (L-cut when the outgoing line runs past its picture, J-cut when the next slot opens on speech, a short crossfade when both sides have sound on audio tracks, else a cut, a picture cut over the bed with no dialogue), or set by hand per seam; either way held to the media past the cut, with the reason in the result. A row's timeline catches up with its sources when opened, exported or after any slot or row action, unless edited by hand; rebuild takes the sources and drops the hand edits. remove deletes the row and its timeline unless edited by hand. Returns the whole set and the new variantIds. Requires ad-variants; update Slates on capability refusal.",
  billable: false,
  input: variantsInput,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('ad-variants', 'ad variants on one shared body')
    return ok(await ctx.desktop().post('/agent/timeline/variants', input))
  },
}


export const getRecipe: Operation<{ recipe: string; projectId?: string }> = {
  id: 'slates_get_recipe', description: 'Find what made an exported ad from its recipe ID, its full ad name or its file name (anything holding __r-<id>). Returns every export that carried the recipe (batch, export time, ad name, files per format, the timeline id and name, its taxonomy); then each clip with its timing and asset and, when generated, the model, prompt, references and key settings frozen at export, and the Shot and board it came from (Shot, board and asset names and labels are read as they are now, not frozen); then any timeline that still renders the recipe. Searches every project unless projectId is given. When nothing matches, notFound says why: exported before ad names carried a recipe ID, or the timeline changed and its export folder is unreachable. Read-only; never generates or spends. Requires recipe-lookup; update Slates on capability refusal.',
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
  id: 'slates_get_reframe_report', description: 'Inspect effective delivery framing, computed dimensions, kept frame percentage, upscale and stale-take or missing-media warnings for a cut or one clip. Read before reframing; warnings never trigger generation or disable export. Requires ad-variant-export; update Slates on capability refusal.',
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
  id: 'slates_reframe_clip', description: 'For a vertical cut that follows a face, first read slates_get_prompting_guide (topic: slates-cuts, query: "A vertical cut that follows the face"). Set or reset a clip framing override for one delivery aspect and return the desktop computed framing report. Changes focus, fill/fit and zoom without duplicating the timeline or generating media. follow: "face" makes a vertical cut follow a talking head, or { maskId } a subject mask (framing, when sent too, lands first) and answers follow: the clip keyframes, samples, found, still and the lost spans in seconds. Requires ad-variant-export, and reframe-follow for follow; update Slates on capability refusal.',
  billable: false,
  input: reframeClipInput,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('ad-variant-export', 'clip delivery reframing')
    if (input.follow) await ctx.desktop().requireCapability('reframe-follow', 'following a face')
    if (typeof input.follow === 'object') await ctx.desktop().requireCapability('subject-follow', 'following a subject mask')
    return ok(await ctx.desktop().post('/agent/timeline/reframe', input))
  },
}


// ── The Cut's finishing tools and Review mode (slate roadmap Waves 1 to 3) ─────────────
// Desktop routes in slate `src/main/agent/routes-finishing.ts`; each calls the core the window's own control
// calls. A clip's grade, LUT, colour key, shape mask and reverse are fields on slates_update_clip.

const clipTargetInput = {
  projectId: z.string().uuid(),
  clipId: z.string().uuid().describe('The clip on the timeline (slates_get_timeline lists them).'),
}


export const freezeFrame: Operation<{ projectId: string; clipId: string; frame?: number; sec?: number; seconds?: number; linked?: boolean }> = {
  id: 'slates_freeze_frame',
  billable: false,
  description:
    "Hold one frame of a video clip as a still, as the Inspector's Freeze frame does: the frame at the timeline point named (frame, or sec) is saved as a new picture and placed on the clip's own track for seconds (default 2), the clip splitting around it and everything after moving later; linked: false leaves the clip's linked sound where it is. Returns the clips written, stillClipId and stillAssetId. Free, on this machine. Requires freeze-frame; update Slates on capability refusal.",
  input: z.object({
    ...clipTargetInput,
    frame: z.number().int().min(0).optional().describe('The timeline frame to hold. Or sec.'),
    sec: z.number().min(0).optional().describe('The timeline second to hold. Or frame.'),
    seconds: z.number().min(0.1).max(60).optional().describe('How long the still holds, 0.1 to 60 seconds. Default 2.'),
    linked: z.boolean().optional().describe("False: leave the linked sound in place. Default true."),
  }).strict(),
  async run(input, ctx) {
    if (input.frame === undefined && input.sec === undefined) throw new Error('Name the frame to hold: frame (timeline frames) or sec (timeline seconds).')
    await ctx.desktop().requireCapability('freeze-frame', 'freeze frame')
    return ok(await ctx.desktop().post('/agent/timeline/freeze-frame', input))
  },
}


export const stabilizeClip: Operation<{ projectId: string; clipId: string; strength: 'light' | 'standard' | 'strong' | null }> = {
  id: 'slates_stabilize_clip',
  billable: false,
  description:
    "Steady a shaky video clip, as the Inspector's Stabilize does: a steadied copy, made on this machine, plays in its place (the original file is untouched). It zooms in just enough that no edge shows: at most 105% on light, which keeps most of the move, 110% on standard, 116% on strong, the stillest; null turns it off. Masks, motion tracks, pins and Hide stay on what they were on. The whole source file is steadied, however short the clip: about 1 second per second of 1080p at 24 fps, 3 for 4K. A call that times out has not failed: it is done once slates_get_timeline shows the strength asked for. Free. Requires stabilize; update Slates on capability refusal.",
  input: z.object({
    ...clipTargetInput,
    strength: z.enum(['light', 'standard', 'strong']).nullable().describe('How steady; null turns stabilize off.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('stabilize', 'stabilize')
    try {
      return ok(await ctx.desktop().post('/agent/timeline/stabilize', input))
    } catch (error) {
      // A long file outlives the connection; the desktop goes on, and refuses a second call for the clip until it ends.
      if (error instanceof DesktopTimeoutError) error.message = `Slates is still steadying this clip, not stuck: it works through the whole source file. Do not call again. It is done once slates_get_timeline shows its stabilize as ${input.strength}, not the one it had.`
      throw error
    }
  },
}


export const slideClip: Operation<{ projectId: string; clipId: string; deltaFrames: number }> = {
  id: 'slates_slide_clip',
  billable: false,
  description:
    "Slide a picture between the two pictures touching it, keeping its content and length. The neighbours grow or shrink to fill the space, limited by their media. Newer apps move the three pictures' linked sound with them. Unrelated sound stops the slide where they touch, and linked sound on a locked track holds it still. Slates 1.6.27 and older move only the pictures. Returns the changed clips and slidFrames. Free. Update Slates on capability refusal.",
  input: z.object({
    ...clipTargetInput,
    deltaFrames: z.number().int().describe('Frames to move: positive later, negative earlier.'),
  }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('slide-edit', 'slide edit')
    return ok(await desktop.post('/agent/timeline/slide-clip', input))
  },
}


// ── Hand edits (slate's routes-timeline-hand.ts): the menus' Close gap, Repeat, stretch and Movement ─

/** Mirrors slate's `MOVEMENTS` (`src/shared/clipMovement.ts`, lockstep check 12). */
const MOVEMENT_NAMES = ['slide-in-left', 'slide-in-right', 'slide-in-top', 'slide-in-bottom', 'pop-in', 'fade-up', 'slide-out-left', 'slide-out-right', 'slide-out-top', 'slide-out-bottom',
  'push-in', 'pull-out', 'pan-left', 'pan-right', 'pan-up', 'pan-down', 'pulse', 'wobble'] as const

const handTarget = {
  projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
  timelineId: z.string().uuid().optional().describe("A named cut; omit for the project's timeline."),
}

const handLinked = z.boolean().optional().describe('false leaves linked clips (a picture and its sound) where they are. Default true.')


export const closeTimelineGaps: Operation<{ projectId?: string; timelineId?: string; trackId: string; frame?: number; sec?: number; linked?: boolean }> = {
  id: 'slates_close_timeline_gaps',
  billable: false,
  description:
    "Close one gap at frame or sec, or all gaps on the track including the first. Linked and attached clips follow. A collision names the clip and track and changes nothing. Returns changed clips, closedFrames (net empty frames removed) and heldGaps (ranges and clip IDs held by picture links). Close those on the picture track. Free. Requires close-gaps.",
  input: z.object({
    ...handTarget,
    trackId: z.string().min(1).describe('A track of that timeline (slates_get_timeline).'),
    frame: z.number().int().min(0).optional().describe('Only the gap at this timeline frame. Or sec.'),
    sec: z.number().min(0).optional().describe('Only the gap at this time, in seconds. Or frame.'),
    linked: handLinked,
  }).strict().refine((d) => d.frame === undefined || d.sec === undefined, { message: 'Pass frame or sec, not both' }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('close-gaps', 'closing gaps')
    return ok(await ctx.desktop().post('/agent/timeline/close-gaps', input))
  },
}


export const repeatTimelineClip: Operation<{ projectId?: string; timelineId?: string; clipId: string; times?: number; lengthFrames?: number; lengthSec?: number; backAndForth?: boolean; linked?: boolean }> = {
  id: 'slates_repeat_clip',
  billable: false,
  description:
    "Loop a clip: play it again right after itself, so a short background, texture or sound bed lasts as long as you need. Give times (plays in all) or a length to fill, where the last play is cut. backAndForth turns every second play backward, which hides the jump in a looping background. Its linked sound repeats too; captions do not, unless linked to it. Later clips move along when there is no room, so nothing is covered. Up to 200 plays. Returns the changed clips and clipIds, the new ones. Free. Requires repeat-clip; update Slates on capability refusal.",
  input: z.object({
    ...handTarget,
    clipId: z.string().uuid(),
    times: z.number().int().min(2).max(200).optional().describe('Plays in all, this one counted. Or a length.'),
    lengthFrames: z.number().int().min(1).optional().describe("From the clip's start, in timeline frames; longer than the clip."),
    lengthSec: z.number().positive().optional().describe("From the clip's start, in seconds; longer than the clip."),
    backAndForth: z.boolean().optional().describe('Every second play runs backward. Video and sound clips only.'),
    linked: handLinked,
  }).strict().refine((d) => [d.times, d.lengthFrames, d.lengthSec].filter((v) => v !== undefined).length === 1, { message: 'Pass exactly one of times, lengthFrames or lengthSec' }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('repeat-clip', 'repeating a clip')
    return ok(await ctx.desktop().post('/agent/timeline/repeat', input))
  },
}


export const stretchTimelineClip: Operation<{ projectId?: string; timelineId?: string; clipId: string; edge?: 'start' | 'end'; frame?: number; sec?: number; ripple?: boolean; linked?: boolean }> = {
  id: 'slates_stretch_clip',
  billable: false,
  description:
    "Fit a clip to a space by changing its speed: one edge moves to frame or sec and the same footage fills the new length, slower when longer, faster when shorter. For b-roll, music and effects; refused where somebody talks, because a voice keeps its own speed. The other edge stays and what it grows over is covered; ripple moves the later clips instead. To cut footage off, trim with slates_edit_timeline_clips. Returns the changed clips and the speed it got (null for a speed that changes over the clip). Free. Requires stretch-clip; update Slates on capability refusal.",
  input: z.object({
    ...handTarget,
    clipId: z.string().uuid().describe('A video or sound clip, not a still, words or a layer.'),
    edge: z.enum(['start', 'end']).optional().describe('Which edge moves. Default end.'),
    frame: z.number().int().min(0).optional().describe('Where the edge goes, as a timeline frame. Or sec.'),
    sec: z.number().min(0).optional().describe('Where the edge goes, in seconds. Or frame.'),
    ripple: z.boolean().optional().describe('true keeps the start and moves later clips by the change.'),
    linked: handLinked,
  }).strict().refine((d) => (d.frame === undefined) !== (d.sec === undefined), { message: 'Pass exactly one of frame or sec' }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('stretch-clip', 'stretching a clip to fit')
    await refuseHeardStretch(desktop, input)
    return ok(await desktop.post('/agent/timeline/stretch', input))
  },
}


export const addMovement: Operation<{ projectId?: string; timelineId?: string; clipId: string; preset: (typeof MOVEMENT_NAMES)[number]; amount?: number; lengthSec?: number }> = {
  id: 'slates_add_movement',
  billable: false,
  description:
    "Make a picture or video clip move with one ready-made movement: slide or pop in, fade up, slide out, a slow push in or pull out, a pan, a pulse (grows and shrinks, over and over) or a wobble (rocks from side to side). The app has no button for pulse or wobble: add one when the person asks. A still photo comes alive with push-in or a pan. One way in, one way out and one move over the clip can be on together, the move first: each replaces the keys it runs over, the person's own too. slates_set_clip_keyframes edits its keys and [] clears them. Not for text or sound. Returns what changed and the clip's keys. Free. Requires movement-presets; update Slates on capability refusal.",
  input: z.object({
    ...handTarget,
    clipId: z.string().uuid(),
    preset: z.enum(MOVEMENT_NAMES),
    amount: z.number().min(0).max(45).optional().describe('How strong. Slides: how far, in frames, 0.05 to 2 (default 1). pop-in: past its size, 0 to 0.5 (0.1). fade-up: how far below, 0 to 0.5 (0.08). push-in, pull-out: 0.02 to 1 (0.15). Pans: share of the frame, 0.02 to 0.5 (0.1). pulse: 0.01 to 0.5 (0.06). wobble: degrees, 0.5 to 45 (4).'),
    lengthSec: z.number().min(0.1).optional().describe('How long it takes. Default: 0.4 to 0.6 for a way in or out, the whole clip for a push, pull or pan, and one beat of a pulse (1) or wobble (0.8), which repeat to the end, 300 times at most.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('movement-presets', 'ready-made movements')
    return ok(await ctx.desktop().post('/agent/timeline/movement', input))
  },
}


export const punchIn: Operation<{
  projectId: string; clipId: string; amount?: number; style?: 'cut' | 'ease-in' | 'slow-push'; fromFrame?: number
  words?: number[]; holdSec?: number; off?: boolean; replaceKeys?: boolean
}> = {
  id: 'slates_punch_in',
  billable: false,
  description:
    "Punch in on a video clip or picture, as the Inspector's Punch in does: scale and position keys that push in about the subject (its framing focus). From a point: fromFrame (frames from the clip's start, default 0) to the clip's end. On emphasis words: words (indexes into slates_get_asset_transcript's words) each punch in on the word and back out holdSec after it (default about half a second). style: cut (a hard punch), ease-in, slow-push. amount is the scale, above 1 and at most 1.5 (default 1.15). off: true takes the punch away. A clip with hand-set scale or position keys is refused unless replaceKeys: true. Returns the clip's keyframes and the punch read back. Every key stays editable with slates_set_clip_keyframes. Free. Requires punch-in; update Slates on capability refusal.",
  input: z.object({
    ...clipTargetInput,
    amount: z.number().gt(1).max(1.5).optional().describe('The scale, above 1 and at most 1.5. Default 1.15.'),
    style: z.enum(['cut', 'ease-in', 'slow-push']).optional(),
    fromFrame: z.number().int().min(0).optional().describe("Where the punch starts, in frames from the clip's start."),
    words: z.array(z.number().int().min(0)).min(1).optional().describe("Punch on these words, by index in the clip's transcript words."),
    holdSec: z.number().min(0).max(5).optional().describe('With words: how long each punch holds past its word, 0 to 5 seconds.'),
    off: z.boolean().optional().describe('True removes the punch in.'),
    replaceKeys: z.boolean().optional().describe("True puts the punch in place of the clip's own scale and position keys."),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('punch-in', 'punch in')
    return ok(await ctx.desktop().post('/agent/timeline/punch-in', input))
  },
}


const dialogueCleanupOptions = z.object({
  fillers: z.boolean().optional().describe('Filler words (um, uh, like as a filler). Default on.'),
  pauses: z.boolean().optional().describe('Long pauses. Default on.'),
  repeats: z.boolean().optional().describe('A word or phrase said twice in a row: the first goes. Default on.'),
  minPauseSec: z.number().min(0).optional().describe('A pause counts from this long.'),
  keepAirSec: z.number().min(0.12).optional().describe('Air kept at each side of a cut pause, 0.12 or more: a quiet word ending is still speech. Default 0.15.'),
}).strict()

export const cleanUpDialogue: Operation<{
  projectId: string; clipId: string; action?: 'scan' | 'apply' | 'restore' | 'nudge'
  options?: z.infer<typeof dialogueCleanupOptions>; range?: { startSec: number; endSec: number }
  edge?: 'start' | 'end'; deltaFrames?: number; linked?: boolean
}> = {
  id: 'slates_clean_up_dialogue',
  billable: false,
  description:
    "First read slates_get_prompting_guide (topic: slates-cuts). Find or cut ums, repeated words and long pauses in a talking clip using its transcript. scan (default, writes nothing) lists the fillers, long pauses and repeated words found, with counts, the top fillers, what apply would cut and the joins an earlier clean-up left. apply cuts them all in one edit (ripple; the linked sound and captions follow unless linked: false) and lists each join. restore puts one join's cut back (range, as scan or apply listed it); nudge moves the clip edge at a join (edge start or end) by deltaFrames. options turns each kind on or off and sets the pause length and the air kept. The clip needs a transcript (slates_transcribe_asset, free). For words picked one by one, slates_cut_by_transcript. Free. Requires dialogue-cleanup; update Slates on capability refusal.",
  input: z.object({
    ...clipTargetInput,
    action: z.enum(['scan', 'apply', 'restore', 'nudge']).optional().describe('Default scan.'),
    options: dialogueCleanupOptions.optional(),
    range: z.object({ startSec: z.number().min(0), endSec: z.number().min(0) }).strict().optional().describe("restore: the join's range, in the file's own seconds."),
    edge: z.enum(['start', 'end']).optional().describe('nudge: start (where the cut begins) or end (where it stops).'),
    deltaFrames: z.number().int().optional().describe('nudge: frames to move the edge, positive later.'),
    linked: z.boolean().optional().describe("False: cut only the clip's track. Default true."),
  }).strict(),
  async run(input, ctx) {
    if (input.action === 'restore' && !input.range) throw new Error('restore needs range: a join as scan or apply listed it.')
    if (input.action === 'nudge' && (!input.edge || input.deltaFrames === undefined)) throw new Error('nudge needs edge and deltaFrames.')
    await ctx.desktop().requireCapability('dialogue-cleanup', 'dialogue clean-up')
    const scans = input.action === undefined || input.action === 'scan' || input.action === 'apply'
    return ok(await ctx.desktop().post('/agent/timeline/dialogue-cleanup', scans ? { ...input, options: { keepAirSec: CUT_AIR_SEC, ...input.options } } : input))
  },
}


/** Which moment of a clip or a cut a colour tool reads. */
const momentInput = {
  frame: z.number().int().min(0).optional().describe('The timeline frame to read.'),
  sec: z.number().min(0).optional().describe('The timeline second to read.'),
}

type Moment = { frame?: number; sec?: number }


export const autoColourClip: Operation<{ projectId: string; clipId: string; frame?: number; sec?: number }> = {
  id: 'slates_auto_colour_clip',
  billable: false,
  description:
    "Balance a clip that looks too dark, bright, warm or cold with a neutral grade from its own frame, as the Inspector's Auto colour does: the frame at frame or sec (default the clip's middle) is read, and exposure, contrast, temperature, tint, highlights and shadows are written to the clip's look as ordinary values (other look fields kept), each editable with slates_update_clip. Log or HDR footage with no camera set is converted first, from what its file says, and the answer then adds grade. Returns the values, the look and the frame read. Free, on this machine. Requires clip-grade; update Slates on capability refusal.",
  input: z.object({
    ...clipTargetInput,
    ...momentInput,
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('clip-grade', 'auto colour')
    return ok(await ctx.desktop().post('/agent/timeline/auto-colour', input))
  },
}

const COLOUR_LOOKS = 'saved looks, matching two shots and saving a look as a LUT'

const LUT_SIZES = [17, 33, 65] as const


export const readColour: Operation<{ projectId: string; clipId?: string; timelineId?: string } & Moment> = {
  id: 'slates_read_colour',
  billable: false,
  description:
    "Read a shot's colour as numbers: how bright or dark it is, whether highlights or shadows are lost, a colour cast, and how skin sits, the same picture the scopes draw. Use it before you grade and after, instead of judging a still by eye. With clipId, one clip before (source) and after (graded) its grade, an adjustment layer on the shot under it (on); without it, the finished cut at frame or sec. A reading has dark, middle and bright (the levels 1%, half and 99% of the picture sit under, each brightness, red, green and blue, 0 black to 100 white), crushed and clipped (percent stuck at the bottom or top), saturation (0 to 100), cast (toward and amount, or null) and skin (offLine above 0 leans yellow, below 0 red; null with no skin). A normal daylight shot sits near dark 3 to 8, middle 35 to 50, bright 85 to 98 with clipped under 1; skin reads right within about 8 degrees of 0. filmedIn means the file names a log or HDR curve the clip has not set: put that id in slates_update_clip's grade.input, or run slates_auto_colour_clip. Changes nothing. Free. Requires colour-grade; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid(),
    clipId: clipTargetInput.clipId.optional(),
    timelineId: z.string().uuid().optional().describe("Without clipId: the cut to read; absent: the project's default timeline."),
    ...momentInput,
  }).strict().refine((d) => d.clipId !== undefined || d.frame !== undefined || d.sec !== undefined, { message: 'Pass clipId (one clip), or frame or sec (that moment of the finished cut)' }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('colour-grade', COLOUR_GRADE)
    await requireNamedCut(desktop, input.timelineId)
    return ok(await desktop.get('/agent/timeline/colour', input))
  },
}


export const matchColour: Operation<{ projectId: string; clipId: string; to: ({ clipId: string } & Moment) | { assetId: string; sec?: number } } & Moment> = {
  id: 'slates_match_colour',
  billable: false,
  description:
    "Match one shot's colours to another shot's, or to a reference picture's, so two clips look like the same place and time. It writes ordinary colour wheels and a saturation the person can go on turning, as one undo step. It replaces the shot's own wheels, curves and hue curves, and their keys, and names what it took off in tookOff; its camera, exposure, white balance and parts stay. before and after are how far apart the two frames are, 0 the same; matched: false means nothing was written, because they were already alike or nothing brought them closer. Convert log footage on both shots first (grade.input on slates_update_clip). Match shots of the same place or people: a beach matched to a kitchen moves the wrong things. Free. Requires colour-looks; update Slates on capability refusal.",
  input: z.object({
    ...clipTargetInput,
    ...momentInput,
    to: z.union([
      z.object({ clipId: clipTargetInput.clipId, ...momentInput }).strict(),
      z.object({
        assetId: z.string().min(1).describe('A picture or video of the project, by id or badge code (IMG-A8).'),
        sec: z.number().min(0).optional().describe("A video's second to read."),
      }).strict(),
    ]).describe("What to match: another clip ({ clipId }) or a file in Media ({ assetId }). Each side's default moment is its middle."),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('colour-looks', COLOUR_LOOKS)
    const to = 'assetId' in input.to
      ? { ...input.to, assetId: (await resolveAssetRefs(ctx, input.projectId, [input.to.assetId])).id(input.to.assetId) }
      : input.to
    return ok(await ctx.desktop().post('/agent/timeline/match-colour', { ...input, to }))
  },
}


export const listLooks: Operation<Record<string, never>> = {
  id: 'slates_list_looks',
  billable: false,
  description:
    "List the colour looks the user can put on a clip: the ones they saved from their own shots, in every project, and eight starters that come with Slates (starter: true). Each has its id, name, look and grade, and lutName when it carries a LUT. Put one on with slates_manage_look (action apply). Free. Requires colour-looks; update Slates on capability refusal.",
  input: z.object({}).strict(),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('colour-looks', COLOUR_LOOKS)
    return ok(await ctx.desktop().get('/agent/looks'))
  },
}


export const manageLook: Operation<{
  action: 'save' | 'apply' | 'rename' | 'delete'; projectId?: string; clipId?: string; clipIds?: string[]; lookId?: string; name?: string
} & Moment> = {
  id: 'slates_manage_look',
  billable: false,
  description:
    "Save a clip's colour as a look and put it on many clips at once, or rename or delete a saved look. A look belongs to the person, not the project: it is there in every project and stays when the project it came from is deleted. It never holds the camera, so a look from a Sony shot is safe on a phone shot, and each clip keeps its own conversion. To give a scene one grade: grade one shot, save it, apply it to the rest (one undo step), then match the shots that still stand out (slates_match_colour). save: projectId, clipId, name, and frame or sec when the grade changes over the clip. apply: projectId, lookId (slates_list_looks), clipIds, all on one timeline. rename: lookId, name. delete: lookId; it cannot be undone, and clips that wear the look keep their colour. The starters cannot be renamed or deleted. Free. Requires colour-looks; update Slates on capability refusal.",
  input: z.object({
    action: z.enum(['save', 'apply', 'rename', 'delete']),
    projectId: z.string().uuid().optional().describe('save and apply.'),
    clipId: clipTargetInput.clipId.optional().describe('save: the clip whose colour to keep.'),
    clipIds: z.array(z.string().uuid()).min(1).optional().describe('apply: the clips to put it on.'),
    lookId: z.string().min(1).optional().describe('apply, rename and delete: the look (slates_list_looks).'),
    name: z.string().trim().min(1).max(60).optional().describe('save and rename.'),
    frame: momentInput.frame.describe("save, for a grade with keys: the timeline frame to keep. Default: the clip's middle."),
    sec: momentInput.sec.describe('The same in seconds.'),
  }).strict(),
  async run(input, ctx) {
    requireActionFields(input, { save: ['projectId', 'clipId', 'name'], apply: ['projectId', 'lookId', 'clipIds'], rename: ['lookId', 'name'], delete: ['lookId'] })
    await ctx.desktop().requireCapability('colour-looks', COLOUR_LOOKS)
    return ok(await ctx.desktop().post('/agent/looks', input))
  },
}


export const exportLook: Operation<{ projectId: string; clipId: string; outputPath: string; size?: (typeof LUT_SIZES)[number]; overwrite?: boolean } & Moment> = {
  id: 'slates_export_look',
  billable: false,
  description:
    "Save a clip's colour as a LUT, a .cube file that DaVinci Resolve, Premiere, a camera monitor or another editor can load. leftOut names what a LUT cannot hold: grain, a change to one area or subject, a LUT file that is gone. Tell the person when it is there. To keep the colour for other clips in Slates, use slates_manage_look; a whole timeline's LUTs come with slates_export_timeline_xml. Free. Requires colour-looks; update Slates on capability refusal.",
  input: z.object({
    ...clipTargetInput,
    outputPath: localFile('outputPath', ['cube']).describe('Absolute path ending in .cube.'),
    size: z.union([z.literal(LUT_SIZES[0]), z.literal(LUT_SIZES[1]), z.literal(LUT_SIZES[2])]).optional().describe('Points per side. Default 33; 17 for a camera monitor that takes no more, 65 for the finest.'),
    overwrite: z.boolean().optional().describe('Replace a file already there; without it that is refused.'),
    frame: momentInput.frame.describe("For a grade with keys: the timeline frame to save. Default: the clip's middle."),
    sec: momentInput.sec.describe('The same in seconds.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('colour-looks', COLOUR_LOOKS)
    return ok(await ctx.desktop().post('/agent/timeline/export-look', input))
  },
}


// Mirror of slate's src/shared/clipCopy.ts (lockstep check 12).
const CLIP_SETTING_PARTS = ['framing', 'colour', 'sound', 'speed', 'picture', 'text'] as const

const CLIP_COPY = "copying clips and pasting one clip's settings on others"


export const copyClips: Operation<{ projectId?: string; clipIds: string[]; atFrame?: number; atSec?: number; timelineId?: string; linked?: boolean }> = {
  id: 'slates_copy_clips',
  billable: false,
  description:
    'Copy timeline clips with everything on them (keyframes, colour, masks, effects, fades, speed, the transitions between them) and paste them at another moment of the same timeline, or on another timeline of the project. They land on tracks of the same number, spaced as they were, over what is there. Refused whole when a track it needs is locked. Returns the new clipIds, and notes saying what a copy had to let go of: pass those on. One undo step. Free. Requires clip-copy; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Default: the open project.'),
    clipIds: z.array(z.string().uuid()).min(1).describe('All on one timeline (slates_get_timeline lists them).'),
    atFrame: z.number().int().min(0).optional().describe('Where the earliest one lands, as a timeline frame. Or atSec.'),
    atSec: z.number().min(0).optional().describe('Where the earliest one lands, in seconds. Or atFrame.'),
    timelineId: z.string().uuid().optional().describe('Another timeline of the same project. Default: their own.'),
    linked: z.boolean().optional().describe('False leaves their linked sound behind. Default true.'),
  }).strict().refine((d) => (d.atFrame === undefined) !== (d.atSec === undefined), { message: 'Pass exactly one of atFrame or atSec' }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('clip-copy', CLIP_COPY)
    return ok(await ctx.desktop().post('/agent/timeline/copy-clips', input))
  },
}


export const pasteClipSettings: Operation<{ projectId?: string; fromClipId: string; toClipIds: string[]; parts: Array<(typeof CLIP_SETTING_PARTS)[number]> }> = {
  id: 'slates_paste_clip_settings',
  billable: false,
  description:
    "Give many clips one clip's settings: the same colour on every shot, the same caption style on every caption, the same level on every voice clip. Their media, words and timing stay, except with speed, which moves later clips over and is refused on a voice. A part a clip cannot take is in skipped with why, and the rest lands: a clip from another file keeps its own camera, and voice isolation, stabilise and cut-out subjects do not cross files. One undo step. For a colour to use again in other projects, save it with slates_manage_look. Free. Requires clip-copy; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Default: the open project.'),
    fromClipId: z.string().uuid().describe('The clip whose settings to copy.'),
    toClipIds: z.array(z.string().uuid()).min(1).describe('The clips that get them, all on one timeline.'),
    parts: z.array(z.enum(CLIP_SETTING_PARTS)).min(1).describe('Which settings. picture is blur, panel, shake, motion blur, stabilise and slow motion.'),
  }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('clip-copy', CLIP_COPY)
    if (input.parts.includes('speed') || input.parts.includes('sound')) await refusePastedSpeed(desktop, input)
    return ok(await desktop.post('/agent/timeline/paste-settings', input))
  },
}


export const matchLoudness: Operation<{ projectId: string; timelineId?: string; trackId?: string } & LoudnessAsk> = {
  id: 'slates_match_loudness',
  billable: false,
  description:
    "Bring a mix or one track to the loudness its platform plays at (social, YouTube, a podcast, TV), as the Output level popover's Match does: the sound is measured as the export writes it, then one gain is set on the master (or on the track, with trackId) to land on the target without its true peak passing the most allowed. It only turns the level up or down, so a mix with tall peaks stops short, and match.limit and match.note say so: put a limiter on the master, then match again. Redone on each call. Returns the target, what was measured, the gain set and the effects. Measure without changing anything with slates_get_timeline_loudness. Free. Requires audio-suite; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid(),
    timelineId: z.string().uuid().optional().describe("The cut; absent: the project's default timeline."),
    trackId: z.string().min(1).optional().describe('Match this track alone; absent: the whole mix, on the master.'),
    ...loudnessTargetInput,
  }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('audio-suite', 'loudness match')
    await requireLoudnessTarget(desktop, input)
    await requireNamedCut(desktop, input.timelineId)
    return ok(await desktop.post('/agent/timeline/match-loudness', input))
  },
}


interface UpscaleQuote {
  assetId: string; code: string | null; factor: number; width: number; height: number; outWidth: number; outHeight: number
  credits: number | null; refused?: string
}


/** The image model Studio runs; its capability row caps the SVG's reference images. */
const NB3_STUDIO_MODEL = 'nano-banana-3'


const studioImageInput = z.object({
  projectId: z.string().uuid(),
  action: z.enum(['decompose_layers', 'segment_cutouts', 'svg_layering', 'dense_perception']),
  sourceAssetId: z.string().min(1).optional(),
  referenceAssetIds: z.array(z.string().min(1)).min(1).max(imageReferenceCap(NB3_STUDIO_MODEL)).optional().describe(`svg_layering only: project images that guide the SVG, UUIDs or badge codes ("IMG-A8"), resolved at call time. With sourceAssetId, at most ${imageReferenceCap(NB3_STUDIO_MODEL)} images in all; over that is refused, never trimmed. Label each reference's role in the prompt.`),
  prompt: z.string().min(1).max(50_000).optional(),
  resolution: z.enum(NB3_RESOLUTIONS).optional(),
  numLayers: z.number().int().min(NB3_LAYER_MIN).max(NB3_LAYER_MAX).optional(),
  layers: z.array(z.string().trim().min(1)).min(NB3_LAYER_MIN).max(NB3_LAYER_MAX).optional(),
  objects: z.array(z.string().trim().min(1)).min(NB3_SEGMENT_MIN).max(NB3_SEGMENT_MAX).optional(),
  placement: z.enum(NB3_SEGMENT_PLACEMENTS).optional(),
  markedImageAssetId: z.string().min(1).optional(),
  task: z.enum(NB3_PERCEPTION_TASKS).optional(),
  target: z.string().max(5000).optional(),
  aspectRatio: zEnum(NB3_STUDIO_ASPECT_RATIOS).optional(),
  folderId: folderIdField,
  requestId: requestIdField.optional().describe('Optional; reuse on retry so one run never pays twice.'),
  approvedCredits: approvedCreditsField,
  confirm: z.boolean().optional().describe(CONFIRM_PARAM),
}).strict()


export const imageStudio: Operation<z.infer<typeof studioImageInput>> = {
  id: 'slates_image_studio',
  description: 'Nano Banana 3 Studio decomposes an image into layers, cuts out named objects, makes a layered SVG, or builds an instance, depth or normals map. Pass a source image for every action except SVG, which requires a prompt and takes optional referenceAssetIds. Segment requires objects and perception requires task. Reuse requestId on retry so one run never pays twice. ' + CONFIRM_GATE_SENTENCE,
  billable: true,
  input: studioImageInput,
  async run(input, ctx) {
    const { action, sourceAssetId, markedImageAssetId, referenceAssetIds, layers, numLayers, objects, placement, task, target } = input
    if (action !== 'svg_layering' && !sourceAssetId) throw new Error(`${action} requires sourceAssetId.`)
    if (action !== 'svg_layering' && referenceAssetIds !== undefined) throw new Error('referenceAssetIds requires svg_layering.')
    if (action !== 'decompose_layers' && (layers !== undefined || numLayers !== undefined)) throw new Error('Layer inputs require decompose_layers.')
    if (action !== 'segment_cutouts' && (objects !== undefined || placement !== undefined || markedImageAssetId !== undefined)) throw new Error('Cutout inputs require segment_cutouts.')
    if (action !== 'dense_perception' && (task !== undefined || target !== undefined)) throw new Error('Perception inputs require dense_perception.')
    if (layers && numLayers !== undefined && layers.length !== numLayers) throw new Error('numLayers must match the number of layer names.')

    const resolution = input.resolution ?? (action === 'svg_layering' ? '1k' : '2k')
    let costKey: string
    switch (action) {
      case 'decompose_layers':
        costKey = nb3LayersCostKey(resolution, layers?.length ?? numLayers ?? NB3_LAYER_DEFAULT)
        break
      case 'segment_cutouts':
        if (!objects?.length) throw new Error('Segment requires objects.')
        costKey = nb3SegmentCostKey(resolution, objects.length)
        break
      case 'svg_layering':
        if (!input.prompt?.trim()) throw new Error('SVG layering requires a prompt.')
        costKey = nb3SvgCostKey(resolution)
        break
      case 'dense_perception':
        if (!task) throw new Error('Dense perception requires task.')
        costKey = nb3PerceptionCostKey(resolution)
        break
    }
    const desktop = ctx.desktop()
    await desktop.requireCapability('nb3-studio-v1', 'Nano Banana 3 Studio')
    if (input.folderId !== undefined) await desktop.requireCapability('media-folder', 'choosing the folder a result lands in')
    requireGuideRead(ctx, NB3_STUDIO_MODEL)
    const refInputs = [
      ...(sourceAssetId ? [{ ref: sourceAssetId, role: 'source image' }] : []),
      ...(markedImageAssetId ? [{ ref: markedImageAssetId, role: 'marked image' }] : []),
      ...(referenceAssetIds ?? []).map((ref, i) => ({ ref, role: `reference image ${i + 1}` })),
    ]
    const refs = await resolveAssetRefs(ctx, input.projectId, refInputs.map(({ ref }) => ref))
    // The SVG reads the source and its references as one list; past the cap the desktop refuses, so it is refused
    // here first, before any quote, never trimmed.
    const svgImages = new Set([sourceAssetId, ...(referenceAssetIds ?? [])].filter((ref): ref is string => !!ref).map((ref) => refs.id(ref)))
    const overCap = referenceCapRefusal(NB3_STUDIO_MODEL, svgImages.size, imageReferenceCap(NB3_STUDIO_MODEL), 'referenceAssetIds')
    if (overCap) return ok(overCap)
    const echo = describeResolvedRefs(refInputs, refs)
    const price = await priceOf(ctx, costKey, { inProject: true })
    const asked = input.requestId && requestUuid('studio', input.projectId, input.requestId)
    const requestId = asked || randomUUID()
    const placed = await orderPlaced(desktop, 'studio', asked)
    if (!placed && asksFirst(ctx, input, price.credits > CONFIRM_CREDITS)) {
      return ok({
        requires_confirm: true, variant: costKey, estimated_credits: price.credits, approvedCredits: price.list, requestId,
        message: `Cost: ${fmtCredits(price.credits)}. ${echo ? echo + ' ' : ''}After approval, re-call with confirm=true, approvedCredits=${price.list} and requestId=${requestId}. Reuse this ID on retry.`,
      })
    }
    const approved = approvedSpend(ctx, input)
    if (!placed && approved.approvedCredits != null && price.list > approved.approvedCredits) {
      return toolPriceChanged('Nano Banana 3 Studio', approved.approvedCredits, { credits: price.list, costKey }, requestId)
    }
    const result = await desktop.post<Record<string, unknown>>('/agent/generation/image-studio', {
      projectId: input.projectId, prompt: input.prompt, aspectRatio: input.aspectRatio, ...folderBody(input.folderId),
      action, resolution, numLayers, layers, objects, placement, task, target, generationId: requestId,
      ...(sourceAssetId ? { sourceAssetId: refs.id(sourceAssetId) } : {}),
      ...(markedImageAssetId ? { markedImageAssetId: refs.id(markedImageAssetId) } : {}),
      ...(referenceAssetIds ? { referenceAssetIds: referenceAssetIds.map((ref) => refs.id(ref)) } : {}),
      ...heldBody(approved.approvedCredits ?? price.list, approved.quoteFingerprint),
    }).catch((error: unknown) => {
      throw new Error(`${error instanceof Error ? error.message : String(error)} Retry with requestId=${requestId}.`, { cause: error })
    })
    const late = stillArriving('Image Studio', result, placed ? 0 : price.credits)
    if (late) return late
    const data = { ...landed(result), ...(placed || result.replayed ? PAID_BEFORE : {}), requestId }
    return ok(data, [JSON.stringify(data), echo].filter(Boolean).join('\n'))
  },
}


export const upscaleImage: Operation<{
  projectId: string; assetId: string; factor?: 2 | 4; engine?: 'topaz' | 'nano-banana-3';
  resolution?: Nb3UpsampleResolution; confirm?: boolean; requestId?: string; approvedCredits?: number
}> = {
  id: 'slates_upscale_image',
  billable: true,
  description:
    "Save a sharper copy. Topaz (default) takes a 2x or 4x factor, up to 144 megapixels. Nano Banana 3 takes a target resolution. " +
    CONFIRM_GATE_SENTENCE +
    ' Supply a new requestId once per intended upscale and reuse it for a retry: the same id never pays twice (a retry waits for the same run, or returns its picture). Returns the new picture (id, code, file, size) and cost_credits spent. Requires image-upscale; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid(),
    assetId: z.string().min(1).describe('The picture: its code (IMG-A4) or id.'),
    factor: z.union([z.literal(2), z.literal(4)]).optional(),
    engine: z.enum(['topaz', 'nano-banana-3']).optional(),
    resolution: z.enum(NB3_UPSAMPLE_RESOLUTIONS).optional(),
    approvedCredits: approvedCreditsField,
    confirm: z.boolean().optional().describe(CONFIRM_PARAM),
    requestId: requestIdField.optional().describe('A new one per intended upscale; the same one on a retry. Absent: one is made for this call.'),
  }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    if (input.engine === 'nano-banana-3') {
      await desktop.requireCapability('nb3-studio-v1', 'Nano Banana 3 upsample')
      requireGuideRead(ctx, 'nano-banana-3')
      if (input.factor !== undefined) throw new Error('Use resolution for Nano Banana 3 upsample.')
    } else {
      if (!input.factor) throw new Error('Topaz upscaling requires factor (2 or 4).')
      if (input.resolution !== undefined) throw new Error('Use factor for Topaz upscaling.')
      await desktop.requireCapability('image-upscale', 'picture upscale')
    }
    const ref = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).row(input.assetId)
    const { projectId } = input
    const resolution = input.resolution ?? '2k'
    const costKey = input.engine === 'nano-banana-3' ? nb3UpsampleCostKey(resolution) : undefined
    const quote = costKey ? null : await desktop.get<UpscaleQuote>('/agent/generation/upscale-quote', { projectId, assetId: ref.id, factor: String(input.factor) })
    const price = costKey ? await priceOf(ctx, costKey, { inProject: true }) : null
    const credits = price?.credits ?? quote?.credits
    if (credits == null) throw new Error(quote?.refused ?? 'This picture cannot be upscaled at that size.')
    const list = price?.list ?? credits
    const name = quote?.code ?? ref.code ?? ref.id
    const size = quote ? `${quote.factor}x (${quote.width}x${quote.height} to ${quote.outWidth}x${quote.outHeight})` : resolution.toUpperCase()
    // Minted here, before the confirm gate, and handed back with the quote: the
    // confirmed call and any retry of it then carry one id, so a retry after a
    // dropped connection waits on the same run instead of paying again.
    const asked = input.requestId && requestUuid('upscale', projectId, input.requestId)
    const requestId = asked || randomUUID()
    const placed = await orderPlaced(desktop, 'upscale', asked)
    if (!placed && asksFirst(ctx, input, credits > CONFIRM_CREDITS)) {
      return ok({
        requires_confirm: true, estimated_credits: credits, estimated_cents: credits, approvedCredits: list, requestId,
        ...(quote ? { factor: quote.factor, width: quote.width, height: quote.height, outWidth: quote.outWidth, outHeight: quote.outHeight } : { resolution, variant: costKey }),
        message: `Cost: ${fmtCredits(credits)} to upscale ${name} ${size}. Re-call with confirm=true, approvedCredits=${list} and requestId=${requestId} after the user explicitly OKs the spend, and keep that requestId on any retry.`,
      })
    }
    const approved = approvedSpend(ctx, input)
    if (!placed && approved.approvedCredits != null && list > approved.approvedCredits) {
      return toolPriceChanged(price ? 'Nano Banana 3 upsample' : 'upscale', approved.approvedCredits, { credits: list, costKey }, requestId)
    }
    const r = await desktop.post<{ status?: string; generationId?: string; asset?: { id: string; code: string | null; filePath: string; width: number; height: number }; credits?: number; cost_credits?: number; replayed?: boolean }>(
      '/agent/generation/upscale-image', {
        projectId, assetId: ref.id, requestId,
        ...(price
          ? { engine: 'nano-banana-3', resolution, ...heldBody(approved.approvedCredits ?? price.list, approved.quoteFingerprint) }
          : { factor: input.factor, expectedCredits: credits }),
      },
    ).catch((error: unknown) => {
      // The request may have reached the desktop before the connection failed: the retry reuses this id.
      const said = error instanceof Error ? error.message : String(error)
      throw new Error(`${said.replace(/[.\s]+$/, '')}. The upscale may still be running. Retry with requestId=${requestId}: the same id never pays twice.`, { cause: error })
    })
    if (!r.asset) return ok({ ...r, requestId, ...paidUnits(0, 1), cost_credits: placed ? 0 : credits }, `The upscale of ${name} under this requestId is still running; check slates_get_generation_status with ${r.generationId ?? requestId}. Do not start it again with a new requestId.`)
    const spent = r.cost_credits ?? r.credits ?? credits
    const into = `Upscaled ${name} ${size} into ${r.asset.code ?? r.asset.id}`
    // A retry's answer names a picture already paid for: this call spent nothing.
    if (placed || r.replayed) return ok({ ...r, ...PAID_BEFORE, requestId }, `${into} earlier, under this requestId. Nothing more was charged.`)
    return ok({ ...r, ...paidUnits(1), cost_credits: spent, requestId }, `${into} for ${fmtCredits(spent)}.`)
  },
}


export const getReviewPacket: Operation<{ projectId: string; packetId?: string; include?: 'sent' | 'open' | 'all'; claim?: boolean }> = {
  id: 'slates_get_review_packet',
  description:
    "Read the notes the person sent from Review mode (the Viewer's Review button): each note with its number, its words or a wordless mark (mark: true, no words: 'this is off'), what it points at (a picture region, a clip span, a transition, a transcript join) with a still, its thread, and the ratings changed since (stars, favourite, rejected, redo, more like this). By default the oldest packet the person sent and nobody has read; include: open reads notes and ratings not yet sent; include: all reads every note and rating in the project, with the packets they were sent in, and claims nothing. Reading a sent packet claims it, so the person sees it was picked up (claim: false only peeks). Answer each note with slates_resolve_review_note. null with a reason when nothing waits. Free. Requires review-mode; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid(),
    packetId: z.string().min(1).optional().describe('One packet by id; absent: the oldest unread.'),
    include: z.enum(['sent', 'open', 'all']).optional().describe('sent (default): a packet the person sent. open: unsent notes and ratings. all: every note and rating, with its packets; never claims.'),
    claim: z.boolean().optional().describe('False reads without claiming. Default true for a sent packet.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('review-mode', 'Review mode')
    return ok(await ctx.desktop().get('/agent/review/packet', {
      projectId: input.projectId,
      ...(input.packetId ? { packetId: input.packetId } : {}),
      ...(input.include ? { include: input.include } : {}),
      ...(input.claim !== undefined ? { claim: String(input.claim) } : {}),
    }))
  },
}


export const resolveReviewNote: Operation<{
  projectId: string; replies: Array<{ noteId: string; kind: 'fixed' | 'question' | 'why_not' | 'alternates' | 'note'; text?: string; assetIds?: string[] }>
}> = {
  id: 'slates_resolve_review_note',
  description:
    "Answer the person's review notes, on the note where it was pinned, as the Notes view shows it. One reply per note: fixed (done; text optional), question (ask what they meant), why_not (why it stays as is), alternates (two or three takes to choose from, assetIds), note (anything else). A wordless mark (mark: true with no words) is answered with alternates, two or three versions, never one guess, unless the person has since written in its thread. Only a sent note can be answered (not one still being written, nor one already answered or done); alternates are two or three different pictures or clips; every take is in this project. Returns each note's new state and how many in its packet still wait. Free. Requires review-mode; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid(),
    replies: z.array(z.object({
      noteId: z.string().min(1),
      kind: z.enum(['fixed', 'question', 'why_not', 'alternates', 'note']),
      text: z.string().max(4000).optional().describe('The answer. Needed for question, why_not and note.'),
      assetIds: z.array(z.string().min(1)).max(3).optional().describe('alternates: two or three takes, codes or ids. fixed: the take that fixes it.'),
    }).strict()).min(1),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('review-mode', 'Review mode')
    const refs = [...new Set(input.replies.flatMap((r) => r.assetIds ?? []))]
    const resolved = refs.length ? await resolveAssetRefs(ctx, input.projectId, refs) : new AssetRefs()
    const replies = input.replies.map((r) => (r.assetIds ? { ...r, assetIds: r.assetIds.map((a) => resolved.id(a)) } : r))
    return ok(await ctx.desktop().post('/agent/review/resolve', { projectId: input.projectId, replies }))
  },
}


// ── Transitions on cuts (timeline engine plan E2) ──────────────
// A cut is two clips that meet on one track. The kinds are the desktop's (GET /agent/timeline returns
// them as transitionKinds), so none is typed here; an unknown kind is refused with the list.

const transitionShape = {
  kind: z.string().optional().describe("A kind from transitionKinds (slates_get_timeline with lists: true) for this track: picture kinds on video and overlay tracks, sound kinds on audio tracks. Default: a dissolve, or a crossfade on sound."),
  durationFrames: z.number().int().positive().optional().describe('How long it lasts, in timeline frames. Default the length transitionKinds gives its kind (defaultSeconds, else 0.5 s), shortened to what the clips allow; a length you name that is too long is refused with the longest that fits.'),
  durationSec: z.number().positive().optional().describe('The same, in seconds.'),
  alignment: z.enum(['center', 'start', 'end']).optional().describe('center (default) straddles the cut; start begins at the cut; end finishes at it.'),
  params: z.record(z.string(), z.unknown()).optional().describe("The kind's settings, listed with defaults and ranges as its params in transitionKinds (slates_get_timeline with lists: true): wipe, push and slide take direction (left, right, up, down), zoom strength, whip-pan whipAngle (the way the camera turns, degrees counter-clockwise: 0 right, 90 up, 180 left, 270 down; a found whip's angle); luma-fade and color-range key on the picture; track-matte reveals through a matte (matte linear at angle, radial from centerX/centerY, subject: a clip's subject mask by maskClip and maskId, clip: matteClipId's brightness); object-wipe follows a subject crossing the frame and names its mask (maskId, maskClip; slates_get_timeline objectWipes finds them). A matte that is missing draws a dissolve. freeze: true holds the edge frame where the media runs short. On a picture transition, audio: false stops the clips' sound crossfading with it."),
  durationMs: z.number().min(SOUND_CROSSFADE_MS.min).max(SOUND_CROSSFADE_MS.max).optional().describe(`Audio track: the crossfade's length in milliseconds (${SOUND_CROSSFADE_MS.min} to ${SOUND_CROSSFADE_MS.max}), placed to the sample, so it may be shorter than a frame. Instead of durationFrames or durationSec.`),
  curve: z.enum(SOUND_CURVES).optional().describe("Audio track: 'equal-power' (default) for two different sounds, 'linear' (straight lines, a triangular crossfade) for a join inside one piece of music."),
}

type TransitionSound = { durationMs?: number; curve?: typeof SOUND_CURVES[number] }


export const addTransition: Operation<{
  projectId: string
  fromClipId?: string; toClipId?: string; clipId?: string; side?: 'start' | 'end'
  kind?: string; durationFrames?: number; durationSec?: number; alignment?: 'center' | 'start' | 'end'; params?: Record<string, unknown>
} & TransitionSound> = {
  id: 'slates_add_transition',
  description:
    "Unless they named the transition, first read slates_get_prompting_guide (topic: slates-transitions). Put a transition (dissolve, wipe, crossfade and the other kinds) on a cut between two clips that meet on one track, as the timeline's clip menu does. Name the cut by fromClipId and toClipId, or by one clipId and side ('end' runs this clip into the next, 'start' the last clip into this one). A cut holds one transition, so adding where one exists changes it. It never refuses short media: the result's shortHandles says how many frames are missing and offers the fixes (slates_update_transition fix: freeze or shorten). On an audio track, durationMs sets a crossfade to the millisecond and curve how the sounds cross: a 10 ms linear crossfade with alignment 'end' joins two cuts of one song as a triangular crossfade does. For a fade to or from black, set the clip's fades with slates_update_clip instead. The open timeline shows the change.",
  input: z.object({
    projectId: z.string().uuid(),
    fromClipId: z.string().uuid().optional().describe('The clip before the cut.'),
    toClipId: z.string().uuid().optional().describe('The clip after the cut.'),
    clipId: z.string().uuid().optional().describe('One clip of the cut, with side.'),
    side: z.enum(['start', 'end']).optional().describe("With clipId: 'end' (default) or 'start'."),
    ...transitionShape,
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-transitions', 'transitions')
    if (!input.fromClipId && !input.toClipId && !input.clipId) throw new Error('Name the cut: fromClipId and toClipId, or clipId with side.')
    if (input.durationMs !== undefined || input.curve !== undefined) await requireSoundPrecision(desktop)
    return ok(await desktop.post('/agent/timeline/add-transition', input))
  },
}


export const updateTransition: Operation<{
  projectId: string; transitionId: string; fix?: 'freeze' | 'shorten'
  kind?: string; durationFrames?: number; durationSec?: number; alignment?: 'center' | 'start' | 'end'; params?: Record<string, unknown>
} & TransitionSound> = {
  id: 'slates_update_transition',
  description:
    "Change a transition's kind, length, alignment or settings by its id (slates_get_timeline lists them under transitions), or apply one of the two fixes for short media: fix 'freeze' holds the edge frame for the missing frames, fix 'shorten' cuts it to the longest the media covers. Only the fields you name change; on an audio track durationMs and curve set a crossfade to the millisecond, and a length in frames or seconds replaces one in milliseconds. Returns the transition with its span (durationSec, curve) and any frames still missing.",
  input: z.object({
    projectId: z.string().uuid(),
    transitionId: z.string().uuid(),
    fix: z.enum(['freeze', 'shorten']).optional().describe('Instead of other fields: the short-media fix.'),
    ...transitionShape,
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-transitions', 'transitions')
    if (input.durationMs !== undefined || input.curve !== undefined) await requireSoundPrecision(desktop)
    return ok(await desktop.post('/agent/timeline/update-transition', input))
  },
}


export const removeTransition: Operation<{ projectId: string; transitionId: string }> = {
  id: 'slates_remove_transition',
  description:
    'Take a transition off its cut, leaving a plain cut; the clips are untouched. The id is in slates_get_timeline under transitions.',
  input: z.object({ projectId: z.string().uuid(), transitionId: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-transitions', 'transitions')
    return ok(await desktop.post('/agent/timeline/remove-transition', input))
  },
}


// ── Editing clips on the timeline (timeline engine plan E3) ────
// One tool for the edits that move clip edges and positions; slates_update_clip holds a clip's own
// settings. Both run through the same core as the Cut's own tools.

export const editTimelineClips: Operation<{
  projectId: string
  action: 'trim' | 'slip' | 'move' | 'split' | 'layout'
  clipId?: string; clipIds?: string[]
  layout?: 'grid' | 'one-plus-three' | 'one-plus-four' | 'side-by-side'; gap?: number; margin?: number; seconds?: number; staggerSeconds?: number
  edge?: 'start' | 'end'; frame?: number; sec?: number; deltaFrames?: number; deltaSourceFrames?: number
  startFrame?: number; trackId?: string; timelineId?: string
  mode?: 'overwrite' | 'ripple' | 'roll' | 'insert'
  align?: AttackAlign; targetSec?: number
}> = {
  id: 'slates_edit_timeline_clips',
  description:
    "Shorten, trim, split, move, roll, ripple or slip clips on the timeline, or lay them out as split screen (Panel layout); the source files are untouched (to cut a new file, use slates_trim_video). trim moves one edge (edge, then frame or deltaFrames): mode overwrite (default) covers a neighbour it grows into, ripple moves the track's later clips by the change, roll moves the cut shared with the clip that meets this edge. A trim cuts media and never changes speed. slip changes which part of the media a clip shows without moving it (deltaFrames in timeline frames, or deltaSourceFrames in the file's). move takes clipId or clipIds, keeps their spacing, to startFrame or by deltaFrames, optionally onto trackId (a track of the same type); mode overwrite cuts what they land on, insert pushes the track's later clips right (a landing inside a clip moves to its nearer edge); one sound clip with align (attack, start or peak) and targetSec moves so that moment lands on targetSec, answering timelineStartSec, alignedTargetSec and attackSec. split cuts at frame (or sec) every clip under it on the timeline, or only clipIds. layout makes compartments from picture clips on different tracks: clipIds in panel order, the leading clip (the speaker) first, and layout grid (four equal), one-plus-three (one large, three small), one-plus-four (one large, four small, a bento) or side-by-side (two); from frame (default the latest start among them) the leading clip shrinks from where it is into the first panel and the others rise into theirs one after another, with rounded corners and a soft shadow, inside the frame's safe area on 16:9 and 9:16. It writes ordinary keys (position, scale, crop, opacity, radius, shadow), so slates_set_clip_keyframes can retime them, and answers each clip's panel and the frames it arrives over. Returns the clips it wrote as they now stand, the ids it deleted, the cut's durationFrames and any staleTransitions (whose clips no longer meet); a refused edit says why.",
  input: z.object({
    projectId: z.string().uuid(),
    action: z.enum(['trim', 'slip', 'move', 'split', 'layout']),
    clipId: z.string().uuid().optional(),
    clipIds: z.array(z.string().uuid()).min(1).optional().describe('move or split: several clips of one timeline. layout: the clips in panel order, the leading one first.'),
    edge: z.enum(['start', 'end']).optional().describe('trim: which edge.'),
    frame: z.number().int().min(0).optional().describe('trim: where the edge goes. split: where to cut. layout: where the move starts. Timeline frames.'),
    sec: z.number().min(0).optional().describe('split: where to cut, in seconds.'),
    deltaFrames: z.number().int().optional().describe('trim, slip or move: how far, in timeline frames; negative is left (slip: earlier media).'),
    deltaSourceFrames: z.number().int().optional().describe("slip: how far, in the file's own frames."),
    startFrame: z.number().int().min(0).optional().describe('move: where the first clip lands.'),
    trackId: z.string().uuid().optional().describe('move: another track of the same type.'),
    timelineId: z.string().uuid().optional().describe("split without clipIds: a named cut; omit for the project's timeline."),
    mode: z.enum(['overwrite', 'ripple', 'roll', 'insert']).optional().describe('trim: overwrite, ripple or roll. move: overwrite or insert.'),
    layout: z.enum(['grid', 'one-plus-three', 'one-plus-four', 'side-by-side']).optional().describe('layout: the arrangement; a tall frame stacks it.'),
    gap: z.number().min(0).max(0.2).optional().describe("layout: space between panels, in fractions of the frame's shorter side. Default 0.02."),
    margin: z.number().min(0).max(0.3).optional().describe("layout: space round the edge, past the safe area, in fractions of the frame's shorter side. Default 0.04."),
    seconds: z.number().min(0).max(10).optional().describe('layout: how long each panel takes to arrive. Default 0.6.'),
    staggerSeconds: z.number().min(0).max(5).optional().describe('layout: how far apart the panels arrive. Default 0.12.'),
    ...attackAlignInput,
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-editing', 'editing clips on the timeline')
    const { action, align: _align, targetSec: _targetSec, ...rest } = input
    if (action !== 'move' && (input.align !== undefined || input.targetSec !== undefined)) throw new Error('align and targetSec go with action move.')
    const aligned = action === 'move' ? await attackAlignOf(desktop, input) : null
    if (aligned && (input.startFrame !== undefined || input.deltaFrames !== undefined)) throw new Error('With align, send targetSec, not startFrame or deltaFrames.')
    const body = { ...rest, ...aligned }
    if ((action === 'trim' || action === 'slip') && !input.clipId) throw new Error(`${action} needs a clipId.`)
    if (action === 'trim' && !input.edge) throw new Error("trim needs an edge: 'start' or 'end'.")
    if (action === 'move' && !input.clipId && !input.clipIds) throw new Error('move needs clipId or clipIds.')
    if (action === 'split' && input.frame === undefined && input.sec === undefined) throw new Error('split needs a frame or sec.')
    if (action === 'layout') {
      if (!input.clipIds || !input.layout) throw new Error('layout needs clipIds (the leading clip first) and a layout.')
      await desktop.requireCapability('clip-panels', 'laying clips out as panels')
      return ok(await desktop.post('/agent/timeline/layout', body))
    }
    type Edited = { clips?: Array<{ id?: string }> }
    const done = action === 'trim' ? await desktop.post<Edited>('/agent/timeline/trim-clip', body)
      : action === 'slip' ? await desktop.post<Edited>('/agent/timeline/slip-clip', body)
      : action === 'move' ? await desktop.post<Edited>('/agent/timeline/move-clip', body)
      : await desktop.post<Edited>('/agent/timeline/split-clip', body)
    // Said while the cut is being made, about the clips it touched: a word cut in half is cheap to fix now.
    const touched = [input.clipId, ...(input.clipIds ?? []), ...(done.clips ?? []).map((c) => c.id)].filter((id): id is string => !!id)
    const speech = describeSpeech(await speechAround(desktop, input.projectId, touched))
    return speech ? okWith(done, `${speech}\n\n`) : ok(done)
  },
}

const keyframeList = keyframeKeys.max(500)


/** Any key off a whole frame, in any of these key lists or effect lists' keys. */
function keysBetweenFrames(...lists: Array<ReadonlyArray<{ frame: number }> | ReadonlyArray<{ keyframes?: Record<string, ReadonlyArray<{ frame: number }>> }> | null | undefined>): boolean {
  return lists.some((list) => (list ?? []).some((item) =>
    'frame' in item ? !Number.isInteger(item.frame) : Object.values(item.keyframes ?? {}).some((keys) => keys.some((k) => !Number.isInteger(k.frame)))))
}

/** An older desktop refuses a key that is not a whole frame; ask first, so the refusal names the update. */
async function requireKeysBetweenFrames(desktop: ReturnType<OperationContext['desktop']>, ...lists: Parameters<typeof keysBetweenFrames>): Promise<void> {
  if (keysBetweenFrames(...lists)) await desktop.requireCapability('keys-between-frames', 'keys between frames (a frame such as 110.4)')
}

/** What makes an EQ's band move with the sound (slate's `EQ_MOVE_PARAMS`, lockstep check 12). */
const EQ_MOVE_PARAMS = ['range', 'threshold', 'attack', 'release'] as const


/** True when an effect list holds a voice cleaner (denoise, voice_enhance), which an older desktop refuses. */
const usesVoiceCleaners = (effects: z.infer<typeof audioEffectList> | null | undefined): boolean =>
  (effects ?? []).some((e) => e.type === 'denoise' || e.type === 'voice_enhance')


/** True when an effect list holds the dynamics or the pan, which an older desktop refuses. */
const usesProAudio = (effects: z.infer<typeof audioEffectList> | null | undefined): boolean =>
  (effects ?? []).some((e) => e.type === 'compressor' || e.type === 'limiter' || e.type === 'de_esser' || e.type === 'pan')


/** True when an effect list uses an EQ's bands: a band list, or a parameter an older desktop does not know. */
function usesEqBands(effects: z.infer<typeof audioEffectList> | null | undefined): boolean {
  const legacy = new Set(['lowpass.frequency', 'lowpass.q'])
  return (effects ?? []).some((e) => e.type === 'eq' && (e.bands !== undefined
    || [...Object.keys(e.params ?? {}), ...Object.keys(e.keyframes ?? {})].some((name) => !legacy.has(name))))
}

/** True when an EQ is edited band by band, or holds what an EQ of ten fixed slots cannot: a band's own id, one that moves, or an eleventh. */
const usesEqList = (effects: z.infer<typeof audioEffectList> | null | undefined): boolean =>
  (effects ?? []).some((e) => e.changeBands || e.removeBands || (e.bands ?? []).length > 10
    || (e.bands ?? []).some((b) => b.id || EQ_MOVE_PARAMS.some((name) => b[name] !== undefined || b.keyframes?.[name])))

/** An older desktop refuses the effects and the eq bands it does not know; ask first, so the refusal names the update. */
async function requireEffects(desktop: ReturnType<OperationContext['desktop']>, effects: z.infer<typeof audioEffectList> | null | undefined): Promise<void> {
  if (usesEqBands(effects)) await desktop.requireCapability('eq-bands', "an EQ's bands")
  if (usesEqList(effects)) await desktop.requireCapability('eq-list', 'an EQ with any number of bands')
  if (usesVoiceCleaners(effects)) await desktop.requireCapability('audio-suite', 'denoise and Voice tone')
  if (usesProAudio(effects)) await desktop.requireCapability('pro-audio', PRO_AUDIO)
  if ((effects ?? []).some((e) => e.type === 'reverb' || e.type === 'delay')) await desktop.requireCapability('audio-space', 'reverb and delay')
  if ((effects ?? []).some((e) => e.type === 'gate' || e.type === 'saturation' || e.type === 'dehum')) await desktop.requireCapability('audio-tone', AUDIO_TONE)
  if ((effects ?? []).some((e) => e.type === 'multiband')) await desktop.requireCapability('audio-bands', 'the multiband compressor')
  if ((effects ?? []).some((e) => e.type === 'pitch')) await desktop.requireCapability('audio-pitch', 'changing the pitch of a sound')
  if ((effects ?? []).some((e) => e.type === 'voice_change')) await desktop.requireCapability('audio-voices', CHARACTER_VOICES)
  if ((effects ?? []).some((e) => e.type === 'channels')) await desktop.requireCapability('audio-channels', SOUND_SIDES)
}


/** A clip's look (slate's `src/shared/clipLook.ts`): blend, grain, colour, exposure, the grade and a LUT. */
const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'soft-light', 'add', 'darken', 'lighten', 'difference', 'hard-light', 'color-dodge', 'color-burn', 'luminosity', 'color'] as const

/** The blends every desktop with a clip's look has; the rest came with the picture effects. */
const FIRST_BLENDS: readonly string[] = BLEND_MODES.slice(0, 5)

const newerBlend = (look: { blend?: string | null } | null | undefined): boolean => !!look?.blend && !FIRST_BLENDS.includes(look.blend)

const GRADE_DESCRIBE = '-1 to 1; 0 is as shot.'

const clipLookInput = z.object({
  blend: z.enum(BLEND_MODES).optional().describe('How it mixes with what is under it. add and screen lay light, fire or smoke on black over a picture.'),
  grain: z.number().min(0).max(1).optional(),
  saturation: z.number().min(0).max(2).optional(),
  exposure: z.number().min(-4).max(4).optional().describe('Stops of light: 1 is twice as bright, -1 half.'),
  contrast: z.number().min(-1).max(1).optional().describe(`Flat (-1) to punchy (1). ${GRADE_DESCRIBE}`),
  temperature: z.number().min(-1).max(1).optional().describe(`Cool blue (-1) to warm amber (1). ${GRADE_DESCRIBE} It is gentle even at 1: for a stronger change use grade.wheels.gain, red up to warm, blue up to cool.`),
  tint: z.number().min(-1).max(1).optional().describe(`Green (-1) to magenta (1). ${GRADE_DESCRIBE}`),
  highlights: z.number().min(-1).max(1).optional().describe(`Pulls the bright parts down (-1) or lifts them (1). ${GRADE_DESCRIBE}`),
  shadows: z.number().min(-1).max(1).optional().describe(`Crushes the dark parts (-1) or opens them (1). ${GRADE_DESCRIBE}`),
  lutPath: localFile('lutPath', ['cube']).optional().describe('A 3D LUT (.cube) laid on after the grade, by its absolute path; the app copies it into the project.'),
  lutIntensity: z.number().min(0).max(1).optional().describe('How much of the LUT shows, 0 to 1 (default 1).'),
}).strict()

const GRADE_FIELDS = ['contrast', 'temperature', 'tint', 'highlights', 'shadows', 'lutPath', 'lutIntensity'] as const

/** A clip's matte (slate's `src/shared/clipMatte.ts`): a subject mask, a shape, or a colour key. One kind at a time. */
const subjectMatteInput = z.object({
  maskId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).describe("One of the clip's own media's subject masks."),
  mode: z.enum(['subject', 'background']).optional().describe('subject (default) draws only the subject; background everything but it.'),
  feather: z.number().min(0).max(1).optional().describe('How soft the edge is: 0 as made, 1 softened over about 3% of the picture height. Default 0.'),
}).strict()

const shapeMatteInput = z.object({
  shape: maskShapeInput.extend({
    trackId: z.string().min(1).max(200).optional().describe("A motion track of the clip (slates_track_motion) the shape moves, grows and turns with. x and y then say how far its middle sits from the target: 0.5 and 0.5 is right on it."),
  }).strict(),
}).strict()

const hideCoverInput = z.union([subjectMatteInput, z.object({
  shape: shapeMatteInput.shape.shape.extend({
    pictureKey: z.string().optional().describe('Keep when editing a box. Omit for a new one.'),
  }),
}).strict()])

const clipMatteInput = z.union([
  subjectMatteInput,
  shapeMatteInput,
  z.object({
    chroma: z.object({
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).describe("The screen's colour, #rrggbb (#00ff00 green, #0000ff blue)."),
      tolerance: z.number().min(0).max(1).describe('How far from the colour still keys out; 0.35 is a good start.'),
      softness: z.number().min(0).max(1).describe('Width of the soft edge; 0.2 is a good start.'),
      spill: z.number().min(0).max(1).optional().describe("How much of the screen's colour is pulled off the subject."),
    }).strict(),
  }).strict(),
])


const HEX = z.string().regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/).optional()

/** A clip's panel (slate's `src/shared/clipPanel.ts`): lengths in fractions of the frame's height. */
const clipPanel = z.object({
  radius: z.number().min(0).max(0.5).optional().describe('Corner radius.'),
  shadow: z.object({
    x: z.number().min(-0.5).max(0.5).optional().describe('Offset right; default 0.'),
    y: z.number().min(-0.5).max(0.5).optional().describe('Offset down; default 0.02.'),
    blur: z.number().min(0).max(0.25).optional().describe('Softness; default 0.04.'),
    opacity: z.number().min(0).max(1).optional().describe('Default 0.5.'),
    color: HEX.describe('#rrggbb; default black.'),
    shape: z.union([z.boolean(), z.literal('auto')]).optional().describe("What casts it. auto, the default for a new shadow: the picture's own shape where some of it is cut out or see-through, else its rectangle; null goes back to it. true: always its shape. false: always the rectangle."),
  }).strict().optional().describe('Present is on: {} is the default shadow.'),
  border: z.object({
    width: z.number().min(0).max(0.05).optional().describe('Drawn inside the edge; default 0.002.'),
    opacity: z.number().min(0).max(1).optional().describe('Default 0.35.'),
    color: HEX.describe('#rrggbb; default white.'),
  }).strict().optional().describe('Present is on: {} is the default border.'),
  outline: z.object({
    width: z.number().min(0).max(0.05).optional().describe('Default 0.004.'),
    opacity: z.number().min(0).max(1).optional().describe('Default 1.'),
    color: HEX.describe('#rrggbb; default white.'),
  }).strict().optional().describe("A line round the picture's own shape: a cut-out person, a logo, a title. Present is on."),
  glow: z.object({
    size: z.number().min(0).max(0.25).optional().describe('How far it reaches; default 0.04.'),
    opacity: z.number().min(0).max(1).optional().describe('Default 0.8.'),
    color: HEX.describe('#rrggbb; default white.'),
    inside: z.boolean().optional().describe('true: shines in from the edge, over the picture.'),
  }).strict().optional().describe("Light round the edge of a cut-out, a logo or a title. On a picture that fills the frame it shows nothing without inside. Present is on."),
  hide: z.object({
    pixelate: z.number().min(0).max(1).optional().describe("Use this one, at 0.5: at 0.25 eyes and mouth still show. Block size; 1 is 15% of the frame's height."),
    cover: hideCoverInput.optional().describe('Only this part; absent, the whole picture. A face: { maskId } of a slates_mask_subject mask made from a box on the face alone, brow to chin. A plate, a screen, a name: { shape } a little larger than it, with the trackId that follows it. Sent alone it keeps the amount. For a second thing leave this and send also: another thing here is refused, as the first would show.'),
    also: outlined(z.array(hideCoverInput).max(7)).optional().describe('Send the full list of extra areas, each like cover. Keys move only cover, so keep a keyed box first and add new boxes here.'),
    blur: z.number().min(0).max(1).optional().describe('Soft instead of blocks: a face still reads as the person.'),
  }).strict().optional().describe("Hides a face, a plate or the whole picture: pixelate 0.5 with cover, and also for more; 0 or absent hides nothing. Where its track or mask has lost the thing, the whole picture is hidden: slates_get_timeline says when (hideLost) and how to mend it."),
  sharpen: z.number().min(0).max(1).optional().describe('Crisper edges, for soft footage; 0 is off. The app has no button to add it: put it on when the person asks.'),
  split: z.object({
    amount: z.number().min(0).max(0.05).optional(),
    angle: z.number().min(-180).max(180).optional().describe('The way red goes, degrees clockwise from left; default 0.'),
  }).strict().optional().describe('Red and blue pulled apart. Held: 0.005. One hit: 0.02, gone in seven frames. Held at 0.02 every face doubles. Only when the person asks.'),
}).strict()

/** The panel's picture effects, which a desktop before them refuses. */
const PICTURE_EFFECT_FIELDS = ['outline', 'glow', 'hide', 'sharpen', 'split'] as const

const PICTURE_EFFECTS = 'outline, glow, hiding a face, sharpen, colour split, masks that move and the newer blends'



const clipSpaceInput = z.object({
  pitch: z.number().min(-85).max(85).optional().describe('Degrees; positive leans the top away.'),
  yaw: z.number().min(-85).max(85).optional().describe('Degrees; positive turns the right edge away.'),
  perspective: z.number().min(0).max(1).optional().describe('0 flat, 0.5 a normal lens (default), 1 very wide.'),
}).strict()

const clipBlurInput = z.object({
  amount: z.number().min(0).max(1).describe('0 sharp to 1 very soft: a point spreads over 5% of the frame height.'),
  maskId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).optional().describe('A subject mask of the clip: only what is around the subject blurs.'),
}).strict()


export const updateClip: Operation<{
  projectId: string; clipId: string
  speed?: number | null; volume?: number | null; audioOffsetFrames?: number | null
  fadeInFrames?: number | null; fadeOutFrames?: number | null; audioFadeInFrames?: number | null; audioFadeOutFrames?: number | null
  look?: Clearable<z.infer<typeof clipLookInput>> | null
  grade?: Clearable<z.infer<typeof clipGradeInput>> | null
  matte?: z.infer<typeof clipMatteInput> | null
  reversed?: boolean | null
  space?: Clearable<z.infer<typeof clipSpaceInput>> | null
  panel?: Clearable<z.infer<typeof clipPanel>> | null
  blur?: Clearable<z.infer<typeof clipBlurInput>> | null
  effects?: z.infer<typeof audioEffectList> | null
  speedRamp?: z.infer<typeof keyframeKeys> | null
  speedSound?: 'tape' | 'keep-pitch' | null
  ripple?: boolean
} & SoundEdges> = {
  id: 'slates_update_clip',
  description:
    "Speed up or slow down a timeline clip, play it backwards, make it warmer or brighter, turn it down, fade it or change its green screen. Each field explains its range. Send only the fields to change. null resets a field. speed keeps the start and media in and out, and changes length. Use ripple to move later clips. Without it a longer clip covers what follows. speedRamp keys speed and changes the length and sound together. Use speedSound 'tape' for pitch to follow constant speed. audioOffsetFrames makes a J-cut below zero or an L-cut above zero. Use fadeInFrames/fadeOutFrames for the picture and audioFadeInFrames/audioFadeOutFrames for sound. volume is linear gain (1 is unchanged). In look (blend, colour, exposure, grain and LUT), grade (wheels, curves and targeted changes), space (3D tilt), panel and blur, a field left out keeps its value and null clears it. A list, matte and effects are sent whole. Read removed and kept in the answer: what went and what stayed. Use slates_get_subject_mask to find a subject mask. Stack a matted copy over a title to show the title behind a person, or use blur.maskId to keep a subject sharp. This tool takes an ordered sound effects list, including EQ, reverb and delay, with fixed or keyed values. To animate the picture use slates_set_clip_keyframes. On an audio track, startSec, sourceInSec and sourceOutSec (or sourceInSample and sourceOutSample) place sound between frames. Set those separately from speed.",
  input: z.object({
    projectId: z.string().uuid(),
    clipId: z.string().uuid(),
    speed: z.number().positive().nullable().optional().describe('1 is normal speed; null is too, at the natural length of the clip. Silent pictures, music and effects only: refused on a voice, and on a video where somebody talks unless its sound is off.'),
    volume: z.number().min(0).nullable().optional().describe('Linear gain under the track fader; 1 is unchanged.'),
    audioOffsetFrames: z.number().int().nullable().optional().describe('Video clips: the split edit, in timeline frames.'),
    fadeInFrames: z.number().int().min(0).nullable().optional(),
    fadeOutFrames: z.number().int().min(0).nullable().optional(),
    audioFadeInFrames: z.number().int().min(0).nullable().optional(),
    audioFadeOutFrames: z.number().int().min(0).nullable().optional(),
    look: clearable(clipLookInput).nullable().optional().describe('At least one field. A field left out keeps its value; null clears it, or the whole look.'),
    grade: outlined(clearable(clipGradeInput)).nullable().optional().describe("The Colour room's grade. Before you write one, read slates_get_timeline with lists: ['grade']: each control, its range and what it does. A field left out keeps its value; null clears it, or the whole grade. Each curve and the list of parts is sent whole. Set input first on log or HDR footage: a grey, flat picture is unconverted, and no wheel fixes that (slates_read_colour names the camera). Then exposure and white balance in look, then wheels, then curves, and read the numbers again. Requires colour-grade."),
    matte: clipMatteInput.nullable().optional().describe('A subject mask ({ maskId }), a shape ({ shape }) or a colour key ({ chroma }); null draws the whole picture.'),
    reversed: z.boolean().nullable().optional().describe("true plays the clip's media backward (its linked sound too); false or null forward."),
    space: clearable(clipSpaceInput).nullable().optional().describe('The clip turned in 3D about its centre. A field left out keeps its value; null lays it flat.'),
    panel: clearable(clipPanel).nullable().optional().describe('Rounded corners, shadow, border, outline, glow, a hidden face or plate, sharpen and colour split. A field left out keeps its value; null clears it. hide: null, or panel: null, shows what was hidden and clears its keys.'),
    blur: clearable(clipBlurInput).nullable().optional().describe('A lens blur with bright soft highlights. A field left out keeps its value; null takes it off.'),
    effects: outlined(audioEffectList).nullable().optional().describe("A clip with sound: its effect list, sent whole; null clears it. A split picture's go to its sound clip. Before you write one, read slates_get_timeline with lists: ['effects']: each type, its parameters and ranges, and which suits what you hear."),
    speedRamp: keyframeKeys.max(4000).nullable().optional().describe("Speeds (0.1 to 16) keyed in frames from the clip's start; null goes back to one speed. Its linked sound follows. Refused where somebody talks, as speed is."),
    speedSound: z.enum(['tape', 'keep-pitch']).nullable().optional().describe("How a constant speed's sound plays: tape moves pitch with speed; keep-pitch (or null) holds it. A ramp's is always tape."),
    ripple: z.boolean().optional().describe("With speed, speedRamp or a sound clip's new media out: move the track's later clips instead of covering them."),
    ...soundEdgesInput,
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-editing', "a clip's speed, volume, split edit and fades")
    if (input.speed !== undefined && input.speedRamp !== undefined) throw new Error('Send speed (one speed) or speedRamp (keyed), not both.')
    if (input.effects !== undefined || input.speedRamp !== undefined || input.speedSound !== undefined) {
      await desktop.requireCapability('audio-effects', 'audio effects and speed ramps')
      await requireEffects(desktop, input.effects)
      await requireKeysBetweenFrames(desktop, input.speedRamp, input.effects)
    }
    // An empty look would clear the clip's look without saying so; null is how to ask for that.
    if (input.look && Object.keys(input.look).length === 0) throw new Error('look needs at least one field (blend, grain, saturation, exposure, a grade value or a LUT); send look: null to clear it')
    const matteKind = input.matte && ('shape' in input.matte || 'chroma' in input.matte)
    if (GRADE_FIELDS.some((f) => input.look?.[f] !== undefined) || matteKind || input.reversed !== undefined) {
      await desktop.requireCapability('clip-grade', 'the grade, LUTs, colour keys, shape masks and reverse')
    }
    if (input.grade !== undefined) await desktop.requireCapability('colour-grade', COLOUR_GRADE)
    if (input.look !== undefined) await desktop.requireCapability('clip-look', "a clip's blend, grain and colour")
    if (input.look?.exposure !== undefined || input.matte !== undefined || input.space !== undefined || input.panel !== undefined || input.blur !== undefined) {
      await desktop.requireCapability('clip-panels', 'subject mask layers, 3D panels and lens blur')
    }
    if (newerBlend(input.look) || PICTURE_EFFECT_FIELDS.some((f) => input.panel?.[f] !== undefined) || input.panel?.shadow?.shape !== undefined
      || (input.matte && 'shape' in input.matte && input.matte.shape.trackId !== undefined)) {
      await desktop.requireCapability('picture-effects', PICTURE_EFFECTS)
    }
    if (asksSoundEdges(input)) {
      if (input.speed !== undefined || input.speedRamp !== undefined) throw new Error("Set a clip's speed and its edges in seconds or samples in two calls.")
      await requireSoundPrecision(desktop)
    }
    await refuseLosing(desktop, input)
    await refuseHeardSpeed(desktop, { projectId: input.projectId, clipIds: [input.clipId], change: { speed: input.speed, speedRamp: input.speedRamp, volume: input.volume, audioOffsetFrames: input.audioOffsetFrames } })
    return ok(await desktop.post('/agent/timeline/update-clip', input))
  },
}


export const manageTimelineMarker: Operation<{
  action: 'create' | 'update' | 'delete'
  projectId: string
  timelineId?: string
  markerId?: string
  frame?: number
  name?: string
  color?: string
}> = {
  id: 'slates_manage_timeline_marker',
  description:
    "Add, change or delete a marker on the timeline, as the timeline's ruler and marker menus do (slates_get_timeline lists them under timeline.markers). create: frame, optional name and color; the same frame, name and color again answers the marker already there. update: markerId plus any of frame, name, color. delete: markerId. The color is one of the app's marker colours by name (e.g. Red); any other is refused with the list. The open timeline shows the change.",
  input: z.object({
    action: z.enum(['create', 'update', 'delete']),
    projectId: z.string().uuid(),
    timelineId: z.string().uuid().optional().describe("A named cut; omit for the project's timeline."),
    markerId: z.string().uuid().optional(),
    frame: z.number().int().min(0).optional().describe('Where the marker sits, in timeline frames.'),
    name: z.string().max(120).optional(),
    color: z.string().optional(),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-markers', 'timeline markers')
    if (input.action === 'create' && input.frame === undefined) throw new Error('create needs a frame.')
    if (input.action !== 'create' && !input.markerId) throw new Error(`${input.action} needs a markerId (slates_get_timeline lists them).`)
    return ok(await desktop.post('/agent/timeline/markers', input))
  },
}


export const addTimelineTrack: Operation<{
  projectId: string; timelineId?: string
  type?: 'video' | 'audio' | 'overlay'
  name?: string
  above?: string; below?: string
}> = {
  id: 'slates_add_timeline_track',
  description:
    "Add a track to the project's timeline (default: an audio track, for layering voiceover + music + AI audio). A video or audio track is appended below the existing tracks; an overlay track, for text and image overlays, goes on top so it draws over every other track. above or below (a track id) puts it just there instead: picture tracks draw in their order, the top one in front, so an overlay track between two video tracks draws behind the upper one. Returns the new track and the full timeline.",
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    type: z.enum(['video', 'audio', 'overlay']).optional().describe('Default: audio. overlay needs a desktop with text and image overlays.'),
    name: z.string().optional().describe("Default: 'Audio N', 'Video N' or 'Overlay N'."),
    above: z.string().uuid().optional().describe('A track of the timeline: the new one goes just above it.'),
    below: z.string().uuid().optional().describe('A track of the timeline: the new one goes just below it.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-tracks', 'timeline tracks + audio mixing')
    if (input.type === 'overlay') await desktop.requireCapability('timeline-overlays', 'text and image overlays')
    if (input.above !== undefined && input.below !== undefined) throw new Error('Send above or below, not both.')
    if (input.above !== undefined || input.below !== undefined) await desktop.requireCapability('clip-panels', 'placing a track among the others')
    await requireNamedCut(desktop, input.timelineId)
    return ok(await desktop.post('/agent/timeline/add-track', input))
  },
}


// Text and image overlays (slate's finished-ads plan, L1). The look's lists, limits, ranges and defaults
// mirror slate's `src/shared/textStyles.ts`, `src/shared/overlays.ts` and `src/main/editor/overlays.ts`,
// and the batch cap slate's `src/main/agent/routes-editor.ts`, which this package cannot import;
// lockstep check 12 fails when they differ. The 0..1 position and
// opacity are fractions by definition, not a desktop choice.
// A desktop before the caption presets refuses one of the last six by name, so they need no gate.
const TEXT_STYLE_IDS = ['word-pop', 'keyword', 'subtitle', 'headline', 'clean', 'plain',
  'active-pill', 'reel-bold', 'impact-hook', 'lower-third', 'minimal-caption', 'kinetic-pop'] as const

// A text clip set exactly (slate 1.6.x, capability text-fonts): the fonts Slates carries, the exact size,
// the picture before the words and a line of clips, mirrored from slate's `src/shared/textStyles.ts` and
// `src/shared/overlays.ts` like the rest (lockstep check 12).
const TEXT_FONT_IDS = ['bebas-neue', 'montserrat-medium', 'montserrat-bold', 'montserrat-extrabold', 'montserrat-black',
  'geist-regular', 'geist-medium', 'geist-semibold', 'geist-bold'] as const

const TEXT_FONT_SIZE_RANGE = { min: 0.005, max: 0.5 } as const

const TEXT_PICTURE_HEIGHT_RANGE = { min: 0.1, max: 5 } as const

const TEXT_PICTURE_GAP_RANGE = { min: 0, max: 2 } as const

const TEXT_LINE_GAP_RANGE = { min: 0, max: 4 } as const

const TEXT_LINE_NAME_MAX = 40

const TEXT_LINE_PLACE_MAX = 99

const TEXT_STYLE_DEFAULT = 'subtitle'

const OVERLAY_TEXT_MAX = 2000

const OVERLAY_WORDS_MAX = 2000

const OVERLAY_WORD_TEXT_MAX = 200

const OVERLAY_SIZE_RANGE = { min: 0.25, max: 4 } as const

const OVERLAY_WIDTH_RANGE = { min: 0.01, max: 2 } as const

const OVERLAY_DEFAULT_SECONDS = 3

const OVERLAY_BATCH_MAX = 500


/** Text the desktop accepts: not blank (it trims before checking), at most `max` characters. A pattern, not a refine, so the JSON schema a host checks says it too. */
const overlayText = (max: number) => z.string().max(max).regex(/\S/, 'must not be blank')


const overlayPlacementInput = {
  startSec: z.number().min(0).optional().describe('Where the clip starts, in timeline seconds. startSec or startFrame is required, not both.'),
  startFrame: z.number().int().min(0).optional().describe('Where the clip starts, in timeline frames.'),
  durationSec: z.number().positive().optional().describe(`How long it shows, in seconds. Default: ${OVERLAY_DEFAULT_SECONDS}.`),
  endFrame: z.number().int().min(1).optional().describe('The frame it ends before, instead of durationSec.'),
  trackId: z.string().uuid().optional().describe('An overlay track (slates_add_timeline_track, type overlay). Default: the topmost unlocked, shown overlay track with room, or a new one on top.'),
}

const overlayPositionInput = {
  x: z.number().min(0).max(1).optional().describe("The centre's distance from the left edge, as a fraction of the frame's width."),
  y: z.number().min(0).max(1).optional().describe("The centre's distance from the top edge, as a fraction of the frame's height."),
}

const textSizeInput = z
  .number().min(OVERLAY_SIZE_RANGE.min).max(OVERLAY_SIZE_RANGE.max)
  .describe(`A multiple of the style's text size, ${OVERLAY_SIZE_RANGE.min} to ${OVERLAY_SIZE_RANGE.max}; 1 is the style's own.`)

const imageWidthInput = z
  .number().min(OVERLAY_WIDTH_RANGE.min).max(OVERLAY_WIDTH_RANGE.max)
  .describe(`Its width as a fraction of the frame's width, ${OVERLAY_WIDTH_RANGE.min} to ${OVERLAY_WIDTH_RANGE.max}; above 1 it runs past the frame's edges. The height follows the picture.`)

const textLookInput = {
  style: z.enum(TEXT_STYLE_IDS).optional().describe(`Default: ${TEXT_STYLE_DEFAULT}. word-pop lights up the spoken word when the clip has words.`),
  ...overlayPositionInput,
  size: textSizeInput.optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('The text colour as #rrggbb. Default: the style\'s.'),
}

/** The fields of a text clip set exactly; each is checked by the desktop again. */
const textSetInput = {
  font: z.enum(TEXT_FONT_IDS).describe("A font Slates carries, drawn the same in preview and export on any machine. Default: the style's font."),
  fontSize: z.number().min(TEXT_FONT_SIZE_RANGE.min).max(TEXT_FONT_SIZE_RANGE.max)
    .describe("The exact size as a fraction of the frame's height (72 px on a 1920-high frame is 0.0375); replaces size."),
  pictureAssetId: z.string().min(1).describe('An image asset in the project (code IMG-A12 or id) drawn before the words, centred on them.'),
  pictureHeight: z.number().min(TEXT_PICTURE_HEIGHT_RANGE.min).max(TEXT_PICTURE_HEIGHT_RANGE.max)
    .describe("The picture's height as a multiple of the font size. Default: the capitals' height."),
  pictureGap: z.number().min(TEXT_PICTURE_GAP_RANGE.min).max(TEXT_PICTURE_GAP_RANGE.max)
    .describe('The space after the picture, a multiple of the font size. Default: 0.25.'),
  line: z
    .object({
      name: z.string().max(TEXT_LINE_NAME_MAX).regex(/\S/, 'must not be blank'),
      place: z.number().int().min(0).max(TEXT_LINE_PLACE_MAX).optional().describe('Left to right, lowest first. Default: 0; a tie keeps the lower track first.'),
    })
    .strict()
    .describe("Text clips on screen together with one line name are set side by side, centred as one on the first clip's x and y."),
  gap: z.number().min(TEXT_LINE_GAP_RANGE.min).max(TEXT_LINE_GAP_RANGE.max)
    .describe('In a line: the space before this clip, a multiple of its font size. Default: 0.25.'),
}

type TextSet = {
  font?: (typeof TEXT_FONT_IDS)[number]; fontSize?: number; pictureAssetId?: string; pictureHeight?: number; pictureGap?: number
  line?: { name: string; place?: number }; gap?: number
}

type TextSetPatch = { [K in keyof TextSet]?: TextSet[K] | null }

const TEXT_SET_FIELDS = Object.keys(textSetInput) as (keyof TextSet)[]


/** The plain style came with text-fonts (slate 22f76ea), so a desktop without the token lacks it. */
const TEXT_FONTS_STYLE = 'plain'


/**
 * Items setting a text clip exactly, or in the plain style, need a desktop that takes them (an older one
 * would drop the fields and draw in the style's font, or not know the style), and their pictures named by
 * code become asset ids.
 */
async function textSetItems<T extends { pictureAssetId?: string | null; style?: string | null }>(
  ctx: OperationContext, desktop: ReturnType<OperationContext['desktop']>, projectId: string, items: T[]
): Promise<T[]> {
  const needsFonts = (item: T): boolean => item.style === TEXT_FONTS_STYLE
    || TEXT_SET_FIELDS.some((field) => (item as Record<string, unknown>)[field] !== undefined)
  if (!items.some(needsFonts)) return items
  await desktop.requireCapability('text-fonts', 'bundled fonts, exact sizes, pictures and lines on text clips')
  const named = items.flatMap((item) => (typeof item.pictureAssetId === 'string' ? [item.pictureAssetId] : []))
  if (named.length === 0) return items
  const refs = await resolveAssetRefs(ctx, projectId, named)
  return items.map((item, i) => {
    if (typeof item.pictureAssetId !== 'string') return item
    const asset = refs.get(item.pictureAssetId)
    if (!asset) throw new Error(`items[${i}].pictureAssetId "${item.pictureAssetId}" is not an asset in this project (slates_list_assets).`)
    return { ...item, pictureAssetId: asset.id }
  })
}


const overlayWordsInput = z
  .array(
    z
      .object({ text: overlayText(OVERLAY_WORD_TEXT_MAX), start: z.number().min(0), end: z.number().min(0) })
      .strict()
      .refine((w) => w.end > w.start, { message: 'end must be after start' })
  )
  .max(OVERLAY_WORDS_MAX)
  .describe("Word timings in timeline seconds, for captions that follow the voice; each word's end comes after its start.")


/** An item must start once: startSec or startFrame, and end at most once: durationSec or endFrame. Refused here, naming it. */
function requireOverlayStart(items: { startSec?: number; startFrame?: number; durationSec?: number; endFrame?: number }[]): void {
  items.forEach((item, i) => {
    if (item.startSec === undefined && item.startFrame === undefined) throw new Error(`items[${i}] needs startSec or startFrame.`)
    if (item.startSec !== undefined && item.startFrame !== undefined) throw new Error(`items[${i}]: give startSec or startFrame, not both.`)
    if (item.durationSec !== undefined && item.endFrame !== undefined) throw new Error(`items[${i}]: give durationSec or endFrame, not both.`)
  })
}


/** The clips an overlay write made and how long the timeline is now: the whole timeline came back with them, 13,000 characters after eight titles. */
function overlaysAdded(r: { clips?: unknown[]; timeline?: { id?: string; frameRate?: number; tracks?: TracksWithClips } | null }, what: string, note = ''): OperationResult {
  const { id: timelineId, frameRate, tracks } = r.timeline ?? {}
  const durationFrames = tracks && timelineFrames(tracks)
  const clips = r.clips ?? []
  return okWith(withoutNulls({ clips, timelineId, durationFrames, frameRate }), `Added ${clips.length} ${what}${clips.length === 1 ? '' : 's'}.${note}`)
}


export const addTextClip: Operation<{
  projectId: string; timelineId?: string
  items: ({ text: string; words?: z.infer<typeof overlayWordsInput>; style?: (typeof TEXT_STYLE_IDS)[number]; x?: number; y?: number; size?: number; color?: string; startSec?: number; startFrame?: number; durationSec?: number; endFrame?: number; trackId?: string } & TextSet)[]
}> = {
  id: 'slates_add_text_clip',
  description:
    "Put text on the timeline: captions, a headline, a keyword, a call to action, a title-card label, a logo with words. Each item is one text clip on an overlay track, drawn over the video in preview and export; a batch lands in one transaction, all or none. Captions that follow the voice: one clip per line, with each word's timing in words. Set a label exactly with font (a font Slates carries) and fontSize (a fraction of the frame's height); it then centres the middle of its capitals on x, y. pictureAssetId draws an image before the words; clips sharing a line name are set side by side and centred as one, so a logo strip such as 'Blender + slates' is three items in one line (needs text-fonts; update Slates on refusal). Read slates_get_timeline first for the frame rate and where clips sit (with lists: true for textFonts). Returns the clips and the timeline's length. Change one later with slates_update_overlay_clip, remove it with slates_remove_timeline_clips.",
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    items: z
      .array(
        z
          .object({
            text: overlayText(OVERLAY_TEXT_MAX).describe('What it says.'),
            words: overlayWordsInput.optional(),
            ...textLookInput,
            font: textSetInput.font.optional(),
            fontSize: textSetInput.fontSize.optional(),
            pictureAssetId: textSetInput.pictureAssetId.optional(),
            pictureHeight: textSetInput.pictureHeight.optional(),
            pictureGap: textSetInput.pictureGap.optional(),
            line: textSetInput.line.optional(),
            gap: textSetInput.gap.optional(),
            ...overlayPlacementInput,
          })
          .strict()
      )
      .min(1)
      .max(OVERLAY_BATCH_MAX),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-overlays', 'text and image overlays')
    await requireNamedCut(desktop, input.timelineId)
    requireOverlayStart(input.items)
    const items = await textSetItems(ctx, desktop, input.projectId, input.items)
    return overlaysAdded(await desktop.post('/agent/timeline/add-text', { ...input, items }), 'text clip')
  },
}


export const addImageOverlay: Operation<{
  projectId: string; timelineId?: string
  items: ({ assetId: string; x?: number; y?: number; width?: number; fill?: boolean; opacity?: number; startSec?: number; startFrame?: number; durationSec?: number; endFrame?: number; trackId?: string })[]
}> = {
  id: 'slates_add_image_overlay',
  description:
    "Put a picture over the video on the timeline: a logo, a product shot, an end card, a badge. Each item is one image clip on an overlay track, drawn in preview and export; a batch lands in one transaction, all or none. The picture is an image asset already in the project. Returns the clips and the timeline's length. For photos one after another as the video itself, use slates_add_clip_to_timeline. Change one later with slates_update_overlay_clip, remove it with slates_remove_timeline_clips.",
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    items: z
      .array(
        z
          .object({
            assetId: z.string().min(1).describe('An image asset in the project: its code (IMG-A12) or id.'),
            ...overlayPositionInput,
            width: imageWidthInput.optional().describe(`${imageWidthInput.description} Default: half.`),
            fill: z.boolean().optional().describe('true covers the whole frame (x and y choose which part shows). Left out: a photo with no video under it fills, one over a video is half the width.'),
            opacity: z.number().min(0).max(1).optional().describe('Default: 1, fully opaque.'),
            ...overlayPlacementInput,
          })
          .strict()
      )
      .min(1)
      .max(OVERLAY_BATCH_MAX),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-overlays', 'text and image overlays')
    await requireNamedCut(desktop, input.timelineId)
    requireOverlayStart(input.items)
    const refs = await resolveAssetRefs(ctx, input.projectId, input.items.map((item) => item.assetId))
    const items = input.items.map((item, i) => {
      const asset = refs.get(item.assetId)
      if (!asset) throw new Error(`items[${i}].assetId "${item.assetId}" is not an asset in this project (slates_list_assets).`)
      return { ...item, assetId: asset.id }
    })
    const r = await desktop.post<{ clips?: Array<{ clip?: { overlay?: { fill?: boolean } | null } }> }>('/agent/timeline/add-image-overlay', { ...input, items })
    // A desktop from before fill drops it without a word and lays the photo at half the width.
    const small = items.some((item, i) => item.fill && r.clips?.[i]?.clip?.overlay?.fill !== true)
    return overlaysAdded(r, 'image overlay', small ? ' This Slates cannot fill the frame with a photo yet, so it is not full size: update Slates, or set its width to 1.' : '')
  },
}


export const updateOverlayClip: Operation<{
  projectId: string
  items: ({ clipId: string; text?: string; words?: z.infer<typeof overlayWordsInput>; style?: (typeof TEXT_STYLE_IDS)[number] | null; x?: number | null; y?: number | null; size?: number | null; color?: string | null; width?: number | null; fill?: boolean | null; opacity?: number | null } & TextSetPatch)[]
}> = {
  id: 'slates_update_overlay_clip',
  description:
    "Change a text clip's words or look, or an image overlay's place, size and opacity. Only the fields you name change; null puts one back to the style's or the default. A text clip also takes font, fontSize, pictureAssetId (null takes the picture away), pictureHeight, pictureGap, line and gap, as slates_add_text_clip describes (needs text-fonts); in a line, x and y are read from its first clip. words replaces a text clip's timings, and [] drops them; new text keeps the old timings, so send words with it. To move it or change how long it shows, use slates_edit_timeline_clips (move, trim). A batch lands in one transaction, all or none. Returns the changed clips.",
  input: z.object({
    projectId: z.string().uuid(),
    items: z
      .array(
        z
          .object({
            clipId: z.string().uuid().describe('A text or image clip (slates_get_timeline).'),
            text: overlayText(OVERLAY_TEXT_MAX).optional().describe('Text clips: what it says.'),
            words: overlayWordsInput.optional(),
            style: z.enum(TEXT_STYLE_IDS).nullable().optional().describe(`Text clips. null: ${TEXT_STYLE_DEFAULT}.`),
            x: z.number().min(0).max(1).nullable().optional().describe("The centre's distance from the left edge, as a fraction of the frame's width."),
            y: z.number().min(0).max(1).nullable().optional().describe("The centre's distance from the top edge, as a fraction of the frame's height."),
            size: textSizeInput.nullable().optional().describe(`Text clips: ${textSizeInput.description}`),
            color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional().describe('Text clips: #rrggbb.'),
            width: imageWidthInput.nullable().optional().describe(`Image clips: ${imageWidthInput.description}`),
            fill: z.boolean().nullable().optional().describe('Image clips: true covers the whole frame (x and y choose which part shows); false goes back to its width.'),
            opacity: z.number().min(0).max(1).nullable().optional().describe('Image clips.'),
            font: textSetInput.font.nullable().optional(),
            fontSize: textSetInput.fontSize.nullable().optional(),
            pictureAssetId: textSetInput.pictureAssetId.nullable().optional().describe(`${textSetInput.pictureAssetId.description} null: none.`),
            pictureHeight: textSetInput.pictureHeight.nullable().optional(),
            pictureGap: textSetInput.pictureGap.nullable().optional(),
            line: textSetInput.line.nullable().optional().describe(`${textSetInput.line.description} null: out of the line.`),
            gap: textSetInput.gap.nullable().optional(),
          })
          .strict()
          .refine((item) => Object.keys(item).some((k) => k !== 'clipId'), { message: 'name at least one field to change besides clipId' })
      )
      .min(1)
      .max(OVERLAY_BATCH_MAX),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-overlays', 'text and image overlays')
    const items = await textSetItems(ctx, desktop, input.projectId, input.items)
    return ok(await desktop.post('/agent/timeline/update-overlay', { ...input, items }))
  },
}


const MOTION_EFFECTS = 'motion blur and camera shake'

const RETIMING_AND_HEADLESS = 'smooth slow motion and background export'


const KEYFRAME_PROPERTY_IDS = ['positionX', 'positionY', 'scale', 'rotation', 'opacity', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom', 'frameLeft', 'frameTop', 'frameRight', 'frameBottom', 'focusX', 'focusY', 'zoom',
  'saturation', 'grain', 'exposure', 'contrast', 'temperature', 'tint', 'highlights', 'shadows',
  'lutIntensity', 'matteFeather', 'chromaTolerance', 'chromaSoftness', 'chromaSpill',
  'pitch', 'yaw', 'perspective', 'radius', 'shadowX', 'shadowY', 'shadowBlur', 'shadowOpacity', 'borderWidth', 'borderOpacity',
  'shadowRed', 'shadowGreen', 'shadowBlue', 'borderRed', 'borderGreen', 'borderBlue',
  'outlineWidth', 'outlineOpacity', 'outlineRed', 'outlineGreen', 'outlineBlue', 'glowSize', 'glowOpacity', 'glowRed', 'glowGreen', 'glowBlue', 'blur', 'shakeIntensity',
  'sharpen', 'splitAmount', 'splitAngle',
  'hideBlur', 'pixelate', 'coverX', 'coverY', 'coverWidth', 'coverHeight', 'coverRotation', 'coverFeather',
  'matteX', 'matteY', 'matteWidth', 'matteHeight', 'matteRotation',
  'liftRed', 'liftGreen', 'liftBlue', 'gammaRed', 'gammaGreen', 'gammaBlue', 'gainRed', 'gainGreen', 'gainBlue', 'offsetRed', 'offsetGreen', 'offsetBlue',
  'logShadowRed', 'logShadowGreen', 'logShadowBlue', 'logMidtoneRed', 'logMidtoneGreen', 'logMidtoneBlue', 'logHighlightRed', 'logHighlightGreen', 'logHighlightBlue',
  'gradeStrength'] as const

/** The keys a desktop before layers and panels refuses. */
const PANEL_KEY_IDS = new Set<string>(KEYFRAME_PROPERTY_IDS.slice(KEYFRAME_PROPERTY_IDS.indexOf('saturation')))

/** A panel colour's channels, which a desktop before panel colour keys refuses. */
const PANEL_COLOUR_KEY_IDS = new Set<string>(['shadowRed', 'shadowGreen', 'shadowBlue', 'borderRed', 'borderGreen', 'borderBlue'])

/** The colour wheels' channels and the grade's strength, which a desktop before the Colour room refuses. */
const COLOUR_WHEEL_KEY_IDS = new Set<string>(KEYFRAME_PROPERTY_IDS.slice(KEYFRAME_PROPERTY_IDS.indexOf('liftRed')))

/** Mirrors the grade, LUT and mask ranges in slate's KEYFRAME_PROPERTIES (lockstep check 12). */
const GRADE_MASK_KEY_RANGES = {
  contrast: { min: -1, max: 1 },
  temperature: { min: -1, max: 1 },
  tint: { min: -1, max: 1 },
  highlights: { min: -1, max: 1 },
  shadows: { min: -1, max: 1 },
  lutIntensity: { min: 0, max: 1 },
  matteFeather: { min: 0, max: 1 },
  chromaTolerance: { min: 0, max: 1 },
  chromaSoftness: { min: 0, max: 1 },
  chromaSpill: { min: 0, max: 1 },
  liftRed: { min: -1, max: 1 },
  liftGreen: { min: -1, max: 1 },
  liftBlue: { min: -1, max: 1 },
  gammaRed: { min: 0.1, max: 10 },
  gammaGreen: { min: 0.1, max: 10 },
  gammaBlue: { min: 0.1, max: 10 },
  gainRed: { min: 0, max: 4 },
  gainGreen: { min: 0, max: 4 },
  gainBlue: { min: 0, max: 4 },
  offsetRed: { min: -1, max: 1 },
  offsetGreen: { min: -1, max: 1 },
  offsetBlue: { min: -1, max: 1 },
  logShadowRed: { min: -0.3, max: 0.3 },
  logShadowGreen: { min: -0.3, max: 0.3 },
  logShadowBlue: { min: -0.3, max: 0.3 },
  logMidtoneRed: { min: -0.3, max: 0.3 },
  logMidtoneGreen: { min: -0.3, max: 0.3 },
  logMidtoneBlue: { min: -0.3, max: 0.3 },
  logHighlightRed: { min: -0.3, max: 0.3 },
  logHighlightGreen: { min: -0.3, max: 0.3 },
  logHighlightBlue: { min: -0.3, max: 0.3 },
  gradeStrength: { min: 0, max: 1 },
} satisfies Partial<Record<(typeof KEYFRAME_PROPERTY_IDS)[number], { min: number; max: number }>>

/** The picture effects' and moving masks' ranges, mirrored the same way; a desktop before them refuses these keys. */
const PICTURE_EFFECT_KEY_RANGES = {
  outlineWidth: { min: 0, max: 0.05 },
  outlineOpacity: { min: 0, max: 1 },
  outlineRed: { min: 0, max: 1 },
  outlineGreen: { min: 0, max: 1 },
  outlineBlue: { min: 0, max: 1 },
  glowSize: { min: 0, max: 0.25 },
  glowOpacity: { min: 0, max: 1 },
  glowRed: { min: 0, max: 1 },
  glowGreen: { min: 0, max: 1 },
  glowBlue: { min: 0, max: 1 },
  sharpen: { min: 0, max: 1 },
  splitAmount: { min: 0, max: 0.05 },
  splitAngle: { min: -180, max: 180 },
  hideBlur: { min: 0, max: 1 },
  pixelate: { min: 0, max: 1 },
  coverX: { min: 0, max: 1 },
  coverY: { min: 0, max: 1 },
  coverWidth: { min: 0.01, max: 2 },
  coverHeight: { min: 0.01, max: 2 },
  coverRotation: { min: -180, max: 180 },
  coverFeather: { min: 0, max: 1 },
  matteX: { min: 0, max: 1 },
  matteY: { min: 0, max: 1 },
  matteWidth: { min: 0.01, max: 2 },
  matteHeight: { min: 0.01, max: 2 },
  matteRotation: { min: -180, max: 180 },
} satisfies Partial<Record<(typeof KEYFRAME_PROPERTY_IDS)[number], { min: number; max: number }>>

const PICTURE_EFFECT_KEY_IDS = new Set(Object.keys(PICTURE_EFFECT_KEY_RANGES))

/** Each range once, with every key that has it; a colour's three keys as one name with a *. */
function keyLimits(ranges: Record<string, { min: number; max: number }>): string {
  const names = new Map<string, Set<string>>()
  for (const [id, { min, max }] of Object.entries(ranges)) {
    const range = `${min}..${max}`
    names.set(range, (names.get(range) ?? new Set()).add(id.replace(/(Red|Green|Blue)$/, '*')))
  }
  return [...names].map(([range, ids]) => `${[...ids].join(', ')} ${range}`).join('; ')
}

const PICTURE_EFFECT_KEY_LIMITS = keyLimits(PICTURE_EFFECT_KEY_RANGES)

const GRADE_MASK_KEY_IDS = new Set(Object.keys(GRADE_MASK_KEY_RANGES))

const GRADE_MASK_KEY_LIMITS = keyLimits(GRADE_MASK_KEY_RANGES)


export const setClipKeyframes: Operation<{
  projectId: string; timelineId: string; clipId: string
  properties: Partial<Record<(typeof KEYFRAME_PROPERTY_IDS)[number], z.infer<typeof keyframeList>>>
}> = {
  id: 'slates_set_clip_keyframes',
  description:
    "Animate or set a timeline clip's transform with keyframes: a punch-in, a slow push, a Ken Burns move, a slide, a spin, a fade, a crop, or an exact output-space frame box (pane). Each property you name gets exactly the keys you send ([] clears it back to its static value); properties you leave out keep theirs, and all of them land in one transaction. One key holds a value for the whole clip. Frames count from the clip's start and may fall between frames (110.4), read at that exact time. The clip's reframe, look (saturation, grain, exposure), 3D turn, rounded corners, shadow, border, blur, camera shake, colour wheels, grade, LUT, masks and picture effects key too, each key replacing the clip's own value: properties gives every one's unit and range. Drawn by the timeline's monitor and its export alike, both the timeline engine. Returns the clip's keys; slates_get_timeline lists every clip's keys in timeline.keyframes. Requires timeline-keyframes; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid(),
    timelineId: z.string().uuid(),
    clipId: z.string().uuid().describe('A clip on that timeline (slates_get_timeline).'),
    properties: z
      // A record, not an object of every id: the object repeated the key list's schema once per property.
      .record(z.enum(KEYFRAME_PROPERTY_IDS), keyframeList)
      .refine((p) => Object.keys(p).length > 0, { message: 'name at least one property' })
      .describe(`Each property to set, with its keys. Frame: positionX and positionY move the picture's centre in frame widths and heights (0.1 is a tenth right or down, -4..4); scale about the frame's centre (1 as framed, 0.01..20); rotation, degrees clockwise; opacity 0..1; cropLeft/Top/Right/Bottom take that share of the source off its side (0..0.99); frameLeft/Top/Right/Bottom 0..1 clip the drawn picture in screen fractions, for split-screen panes; focusX, focusY 0..1 and zoom 1..20 move the reframe for the aspect being exported. Look: saturation 0..2 (1 as shot), grain 0..1, exposure -4..4 stops. A name ending in * is three, Red, Green and Blue (liftRed), keyed on the same frames. Panel: pitch and yaw -85..85 degrees, perspective 0..1; in frame heights, radius 0..0.5, shadowX and shadowY -0.5..0.5, shadowBlur 0..0.25, borderWidth 0..0.05; shadowOpacity, borderOpacity, shadow*, border* 0..1 (opacity above 0 draws a shadow or border the clip has none of); blur 0..1; shakeIntensity 0..1 (how hard slates_set_camera_shake shakes it). Grade, LUT and mask: ${GRADE_MASK_KEY_LIMITS}; lift, offset and the log wheels rest at 0, gamma and gain at 1; gradeStrength fades the wheels, curves and parts; LUT, matte and chroma keys work only while the clip has that LUT, mask or colour key. Picture effects: ${PICTURE_EFFECT_KEY_LIMITS}; cover is panel.hide.cover, never what is in also; matte the clip's shape mask. A hidden face stays covered only where its keys cover it. Example punch-in over one second at 24 fps: {"scale":[{"frame":0,"value":1,"easing":"ease-in-out"},{"frame":24,"value":1.25}]}.`),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-keyframes', 'clip keyframes')
    if (Object.keys(input.properties).some((id) => PANEL_KEY_IDS.has(id))) await desktop.requireCapability('clip-panels', "keys on a clip's look, 3D, panel and blur")
    if (Object.keys(input.properties).some((id) => PANEL_COLOUR_KEY_IDS.has(id))) await desktop.requireCapability('panel-colour-keys', "keys on a panel's shadow and border colours")
    if (input.properties.shakeIntensity) await desktop.requireCapability('motion-effects', MOTION_EFFECTS)
    if (Object.keys(input.properties).some((id) => GRADE_MASK_KEY_IDS.has(id))) await desktop.requireCapability('grade-mask-keys', 'keys on grade, LUT strength and mask amounts')
    if (Object.keys(input.properties).some((id) => PICTURE_EFFECT_KEY_IDS.has(id))) await desktop.requireCapability('picture-effects', PICTURE_EFFECTS)
    if (Object.keys(input.properties).some((id) => COLOUR_WHEEL_KEY_IDS.has(id))) await desktop.requireCapability('colour-grade', COLOUR_GRADE)
    await requireKeysBetweenFrames(desktop, ...Object.values(input.properties))
    return ok(await desktop.post('/agent/timeline/keyframes', input))
  },
}


const SPOKEN_SEARCH = 'finding footage by what is said in it'

/** Mirrors MAX_SPOKEN_HITS in slate's src/shared/spokenSearch.ts: the most one search returns and one call places. */
const SPOKEN_MOMENTS_MAX = 500


export const searchSpoken: Operation<{ projectId: string; query: string; unit?: 'word' | 'sentence' }> = {
  id: 'slates_search_spoken',
  billable: false,
  description:
    "Find every second somebody says these words, in every video and sound of the project that has a transcript. Whole words, in order; capitals, accents and punctuation do not matter. Pass each hit's assetId, startSec and endSec to slates_place_moments to build a supercut, or to slates_add_clip_to_timeline for one. `unheard` lists files it could not search: when the answer matters, say how many and offer to run slates_transcribe_asset on them, which is free and runs on the user's computer.",
  input: z
    .object({
      projectId: z.string().uuid(),
      query: z
        .string()
        .refine((q) => (q.match(/[\p{L}\p{N}]/gu) ?? []).length >= 2, { message: 'query needs at least 2 letters or digits' })
        .describe('The words to find.'),
      unit: z.enum(['word', 'sentence']).optional().describe('What each moment plays: only the words (word, the default) or the sentence they sit in (at most 15 s).'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('spoken-search', SPOKEN_SEARCH)
    const r = await ctx.desktop().post<{ files: unknown[]; total: number; moments: number; heard: number; unheard: string[] }>('/agent/assets/search-spoken', input)
    const more = r.moments > SPOKEN_MOMENTS_MAX ? ` The first ${SPOKEN_MOMENTS_MAX} moments of ${r.moments} are here.` : ''
    const unheard = r.unheard.length ? ` Not searched, because nobody has transcribed them: ${r.unheard.length}.` : ''
    return okWith(r, `Matches: ${r.total}, in ${r.files.length} of ${r.heard} transcribed files.${more}${unheard}`)
  },
}


export const placeMoments: Operation<{
  projectId: string; timelineId: string; moments: Array<{ assetId: string; startSec: number; endSec: number }>; startFrame?: number
}> = {
  id: 'slates_place_moments',
  billable: false,
  description:
    "Lay stretches of files end to end on a timeline, in the order you give them, as one undo step for the user. Videos go on a video track with their own sound and sounds on an audio track, on one clock. The files are never cut: each clip's edges can be pulled out again, and a muted or locked track is never used. A moment past the end of its file is left out and counted in pastEnd; anything else wrong and nothing lands.",
  input: z
    .object({
      projectId: z.string().uuid(),
      timelineId: z.string().uuid().describe('The cut (slates_get_timeline or slates_list_timelines).'),
      moments: z
        .array(
          z
            .object({
              assetId: z.string().min(1).describe('A video or a sound of this project: its code (VID-V3) or id.'),
              startSec: z.number().min(0),
              endSec: z.number().positive(),
            })
            .strict()
            .refine((m) => m.endSec > m.startSec, { message: 'endSec must be after startSec' })
        )
        .min(1)
        .max(SPOKEN_MOMENTS_MAX)
        .describe("Each stretch in the file's own seconds, as slates_search_spoken returns them."),
      startFrame: z.number().int().min(0).optional().describe('Where the first one starts. Default: after everything on the timeline.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('spoken-search', SPOKEN_SEARCH)
    const refs = await resolveAssetRefs(ctx, input.projectId, input.moments.map((m) => m.assetId))
    const r = await ctx.desktop().post<{ clipIds: string[]; startFrame: number; endFrame: number; pastEnd?: number }>('/agent/timeline/place-moments', {
      ...input,
      moments: input.moments.map((m) => ({ ...m, assetId: refs.id(m.assetId) })),
    })
    return okWith(r, `Placed ${r.clipIds.length} clip${r.clipIds.length === 1 ? '' : 's'}, frames ${r.startFrame} to ${r.endFrame}.${r.pastEnd ? ` Left out, past the end of their file: ${r.pastEnd}.` : ''}`)
  },
}


// Captions (slate's finished-ads plan L2) and HTML layers (the engine plan's E4). The caption default,
// the emphasis tiers and the registry's item types mirror slate's `src/main/transcription/captions.ts`,
// `src/shared/captionBuild.ts` and `src/main/layers/registry.ts`; lockstep check 12 fails when they differ.
const CAPTION_STYLE_DEFAULT = 'word-pop'

const CAPTION_TIERS = ['regular', 'italic', 'emphasis', 'slam'] as const

const MOTION_REGISTRY_TYPES = ['block', 'component', 'example'] as const

/** Mirrors slate's src/main/layers/captionComponents.ts: the caption-* components checked to draw fed words. */
const CAPTION_COMPONENTS = [
  'caption-highlight', 'caption-pill-karaoke', 'caption-weight-shift', 'caption-glitch-rgb', 'caption-neon-glow',
  'caption-gradient-fill', 'caption-kinetic-slam', 'caption-clip-wipe', 'caption-matrix-decode', 'caption-particle-burst',
  'caption-neon-accent', 'caption-editorial-emphasis',
] as const


const htmlCompositionInput = z.string().min(1).describe('A composition: a whole HTML document whose GSAP timeline is registered on window.__timelines. Slates seeks that timeline to every frame with its callbacks off, so onUpdate, onComplete and the other callbacks never run; drive a number or text that changes with a tween on a function property, which is called with the new value on every frame drawn.')

const htmlVariablesInput = z.record(z.union([z.string(), z.number(), z.boolean()])).describe("Values for the composition's or block's declared variables, by name: text, numbers or true/false. A picture (declared type image) takes an image asset id (UUID) of this project, or \"\" for the layer's own picture, and reads back as its path in the project folder (images/logo.png); a web address or another project's picture is refused.")


type CaptionsResult = {
  trackId: string; createdTrack: boolean; clipIds: string[]; words: number; phrases: number; timing: string[]
  mismatches: Array<{ clipId: string; heard: string; written: string; start: number }>
  skipped: Array<{ clipId: string; reason: string }>
  transcribed: string[]
  findings?: CompositionFindings
}


export const addCaptions: Operation<{
  projectId: string; timelineId: string; clipIds?: string[]
  source?: 'transcript' | 'script' | 'words'
  words?: z.infer<typeof overlayWordsInput>
  style?: (typeof TEXT_STYLE_IDS)[number]
  phrases?: Array<[number, number]>
  tiers?: Record<string, (typeof CAPTION_TIERS)[number]>
  trackId?: string
  component?: (typeof CAPTION_COMPONENTS)[number]
  html?: string; variables?: Record<string, string | number | boolean>
}> = {
  id: 'slates_add_captions',
  billable: false,
  description:
    "Caption the speech in a cut: one text clip per phrase on an overlay track, each carrying its words so the spoken word lights up on the frame it is said. Free; any transcription it needs runs on the user's machine. source transcript (the default) uses the words heard in each clip, aligned to within a frame, transcribing first when needed; script spreads the clip's Shot line over the speech, with estimated timing; words takes your own timed words in timeline seconds. By default every clip with sound is captioned on a new Captions track on top. Phrases follow the caption rules unless you pass your own; tiers mark emphasis per word. The result lists mismatches, where what was heard differs from the Shot's written line (the caption shows what was said: fix the line or the captions), and skipped clips with the reason. Craft: slates_get_prompting_guide (topic: slates-captions). Change a text caption later with slates_update_overlay_clip, and a component or html caption layer with slates_update_html_clip.",
  input: z
    .object({
      projectId: z.string().uuid(),
      timelineId: z.string().uuid().describe('The cut (slates_get_timeline or slates_list_timelines).'),
      clipIds: z.array(z.string().uuid()).min(1).optional().describe('Video or audio clips whose speech to caption. Default with transcript: every clip with sound.'),
      source: z.enum(['transcript', 'script', 'words']).optional().describe('Default: words when you pass words, else transcript.'),
      words: overlayWordsInput.min(1).optional().describe('With source words: the words and their times in timeline seconds.'),
      style: z.enum(TEXT_STYLE_IDS).optional().describe(`Default: ${CAPTION_STYLE_DEFAULT}, which lights up the spoken word.`),
      phrases: z
        .array(z.tuple([z.number().int().min(0), z.number().int().min(1)]))
        .min(1)
        .optional()
        .describe("Your own phrases as [from, to) word index ranges, in order and not overlapping: from is the phrase's first word, to is one past its last. Words count across the whole call in timeline order, and only those inside each clip's in and out points: a trimmed clip's earlier words are not counted (see slates-captions)."),
      tiers: z
        .record(z.string().regex(/^\d+$/, 'a word index'), z.enum(CAPTION_TIERS))
        .optional()
        .describe('Emphasis by word index (the same count as phrases). Unnamed words are regular. Drawn by components and by your own html layer, never by the text styles, which show regular. An html layer gets the emphasis and slam words as KEYWORDS; caption-editorial-emphasis sets italic and emphasis (slam draws as emphasis); kinetic-slam, clip-wipe, particle-burst, neon-glow and neon-accent colour emphasis and slam words as keywords.'),
      trackId: z.string().uuid().optional().describe('An overlay track to use. Default: a new Captions track on top.'),
      component: z.enum(CAPTION_COMPONENTS).optional().describe("A caption component instead of text clips: one HTML clip animating every word in that component's look (style does not apply). Preview them with slates_list_motion_blocks (query: caption, type: component)."),
      html: htmlCompositionInput.optional().describe("Your own caption layer instead of a component or text clips: a composition that reads var WORDS = [{ text, start, end }], RAW_GROUPS (phrases as [first, last] word indexes), KEYWORDS (a Set of emphasis word indexes) and DURATION, which Slates fills from the words, phrases and tiers. The slates-layer-brand-captions guide is one ready to use and adapt. Its declared values become the clip's Inspector controls. Not with component or style."),
      variables: htmlVariablesInput.optional().describe(`${htmlVariablesInput.description} With html.`),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('captions', 'captions')
    if (input.component) await ctx.desktop().requireCapability('caption-components', 'caption components')
    if (input.html !== undefined) await ctx.desktop().requireCapability('caption-html', 'caption layers of your own')
    if (input.style === TEXT_FONTS_STYLE) await ctx.desktop().requireCapability('text-fonts', 'the plain text style')
    if (input.html !== undefined && input.component) throw new Error('html is your own caption layer and component a ready one. Pass one or the other.')
    if (input.html !== undefined && input.style) throw new Error('style is for text-clip captions; your html brings its own look. Pass one or the other.')
    if (input.variables && input.html === undefined) throw new Error('variables go with html, the composition that declares them.')
    if (input.component && input.style) throw new Error('style is for text-clip captions; a component brings its own look. Pass one or the other.')
    if (input.words && input.source && input.source !== 'words') throw new Error(`words go with source words; source ${input.source} finds its own.`)
    if (input.source === 'words' && !input.words) throw new Error('source words needs words: [{ text, start, end }] in timeline seconds.')
    const r = await ctx.desktop().post<CaptionsResult>('/agent/timeline/add-captions', input).catch((error: unknown) => {
      // The desktop lays them once it has heard every clip, so a second call would put a second set on the cut.
      if (error instanceof DesktopTimeoutError) {
        const heard = (input.source ?? (input.words ? 'words' : 'transcript')) === 'transcript'
        error.message = 'Slates is still working on these captions and puts them on by itself when it is done. Do not call this again yet. ' +
          (heard
            // Each of these ends: it joins the run in flight, or answers no speech or why the file cannot be read.
            ? 'To know when it is done, call slates_transcribe_asset (free) on the file behind each clip: it joins what is running and ends with the words, no speech, or an error (out of time: call it again, it still joins). When every one has ended, wait a minute and read slates_get_timeline. The captions are there, or no clip had words and there is nothing to caption. Call this again only if a clip had words and there are none.'
            : 'Read slates_get_timeline in 10 minutes. If the captions are not there then, tell the person and ask before you call this again.')
      }
      throw error
    })
    const lines = [
      input.component || input.html !== undefined
        ? `Added one ${input.component ?? 'caption layer'} clip over ${r.words} words (timing ${r.timing.join(', ')}) on ${r.createdTrack ? 'a new' : 'the'} track ${r.trackId}. ${describeFindings(r.findings)}`
        : `Added ${r.phrases} caption clip${r.phrases === 1 ? '' : 's'} (${r.words} words, timing ${r.timing.join(', ')}) on ${r.createdTrack ? 'a new' : 'the'} track ${r.trackId}.`,
      r.mismatches.length ? `Heard ≠ written in ${r.mismatches.length} place${r.mismatches.length === 1 ? '' : 's'}: ${r.mismatches.map((m) => `"${m.heard}" for "${m.written}" at ${m.start}s`).join('; ')}.` : '',
      r.skipped.length ? `Skipped: ${r.skipped.map((s) => `${s.clipId} (${s.reason})`).join('; ')}.` : '',
    ].filter(Boolean)
    return okWith(r, `${lines.join(' ')}`)
  },
}


export const importSubtitles: Operation<{
  projectId?: string; timelineId: string; path?: string; text?: string; style?: (typeof TEXT_STYLE_IDS)[number]; offsetSec?: number; name?: string
}> = {
  id: 'slates_import_subtitles',
  billable: false,
  description:
    "Put a subtitle file on a new track as text clips the user can edit and restyle, at the file's own times. Use it for a translated subtitle file or captions made elsewhere; for captions from speech use slates_add_captions. Tell the user what was left out when `skipped` is not empty.",
  input: z
    .object({
      projectId: z.string().uuid().optional().describe("Refused when the timeline is another project's."),
      timelineId: z.string().uuid().describe('The cut (slates_get_timeline or slates_list_timelines).'),
      path: localFile('path', ['srt', 'vtt']).optional().describe('A .srt or .vtt on this computer. path or text, not both.'),
      text: z.string().min(1).optional().describe("The file's contents, times included."),
      style: z.enum(TEXT_STYLE_IDS).optional().describe('A text style, as in slates_add_captions. Default: subtitle.'),
      offsetSec: z.number().finite().optional().describe('Seconds added to every time (negative: earlier). Without it, a file that counts from an hour is moved to the start.'),
      name: z.string().min(1).optional().describe("The new track's name. Default: Subtitles."),
    })
    .strict()
    .refine((d) => (d.path === undefined) !== (d.text === undefined), { message: 'Pass exactly one of path or text' }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('subtitle-files', SUBTITLE_FILES)
    const r = await ctx.desktop().post<{ trackId: string; subtitles: number; skipped: Array<{ line: number; reason: string }> }>('/agent/timeline/import-subtitles', input)
    const left = r.skipped.length ? ` Left out: ${r.skipped.map((s) => `line ${s.line} (${s.reason})`).join('; ')}.` : ''
    return okWith(r, `Added ${r.subtitles} subtitle${r.subtitles === 1 ? '' : 's'} on a new track ${r.trackId}.${left}`)
  },
}


export const exportCaptions: Operation<{ timelineId: string; outputPath: string; overwrite?: boolean }> = {
  id: 'slates_export_captions',
  billable: false,
  description:
    "Save a timeline's captions alone as a .srt or .vtt, for YouTube, Meta or a web page. Titles are left out when the timeline has captions. Fails if the file exists unless overwrite is true. For a caption file beside an exported video, pass captionFile to slates_export_video.",
  input: z
    .object({
      timelineId: z.string().uuid().describe('The cut (slates_get_timeline or slates_list_timelines).'),
      outputPath: localFile('outputPath', ['srt', 'vtt']).describe('Absolute path ending in .srt or .vtt.'),
      overwrite: z.boolean().optional(),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('subtitle-files', SUBTITLE_FILES)
    const r = await ctx.desktop().post<{ outputPath: string; cues: number; from: 'captions' | 'text' }>('/agent/timeline/export-captions', input)
    return ok(r, `Saved ${r.cues} caption${r.cues === 1 ? '' : 's'} to ${r.outputPath}${r.from === 'text' ? ' from the text clips: the timeline has no captions' : ''}.`)
  },
}


/** What HyperFrames' check found in a composition, returned by the check and on every add and update. */
type CompositionFinding = { code: string; message: string; selector?: string; fixHint?: string }

type CompositionFindings = { ok: boolean; errors: CompositionFinding[]; warnings: CompositionFinding[] }


/** Says what the check came to. The findings are in the answer's data, and are not said twice. */
const describeFindings = (f: CompositionFindings | undefined): string => {
  if (!f) return ''
  const count = (items: CompositionFinding[], word: string) => `${items.length} ${word}${items.length === 1 ? '' : 's'}`
  const warnings = f.warnings.length ? count(f.warnings, 'warning') : ''
  if (f.errors.length) return `Check found ${count(f.errors, 'error')}${warnings && ` and ${warnings}`}, listed in the data: fix the error${f.errors.length === 1 ? '' : 's'} before moving on.`
  return warnings ? `Check passed with ${warnings}, listed in the data.` : 'Check passed.'
}



export const addHtmlClip: Operation<{
  projectId: string; timelineId: string; trackId?: string
  startFrame: number; endFrame?: number; durationSec?: number
  html?: string; block?: string; variables?: Record<string, string | number | boolean>
}> = {
  id: 'slates_add_html_clip',
  description:
    "Put an HTML motion layer on the timeline: an animated caption, lower third, end card, title, logo sting or background plate, drawn on an overlay track in preview and export. An HTML clip is a composition, an HTML document with a GSAP timeline registered on window.__timelines. Pass your own html, or block with the name of a registry block (slates_list_motion_blocks) and its variables; html with block replaces the block's document and keeps its files. It loads the project's own pictures, SVGs, fonts, stylesheets and scripts by their path in the project's folder (images/logo.svg, fonts/Brand.woff2, css/brand.css, js/library.js; slates_get_project_directory gives the folder) and no other file; an export fails, naming the font, when a declared font does not load. Write data-motion-blur='on' on the root (Slates adds it when missing; 'off' opts out): HTML elements and SVG parts moved with x, y, scale or rotation blur by their real speed; 3D turns and canvas do not. Slates' composition check runs before the clip lands, then Slates draws the layer and checks how it moves; both sets of findings come back here: fix every error with slates_update_html_clip, look at the frames each motion_ warning names with slates_render_timeline_frames, and fix what you see there or say why it stays; the same warning after two fixes calls for a different design. Keep a transparent foreground and a background plate on separate tracks. Free. Read slates_get_timeline first for the frame rate and where clips sit. Craft: slates_get_prompting_guide (topic: slates-motion).",
  input: z
    .object({
      projectId: z.string().uuid(),
      timelineId: z.string().uuid().describe('The cut (slates_get_timeline or slates_list_timelines).'),
      trackId: z.string().uuid().optional().describe('An overlay track (slates_add_timeline_track, type overlay). Without it the desktop picks or makes one; createdTrack says which.'),
      startFrame: z.number().int().min(0).describe('Where the clip starts, in timeline frames.'),
      endFrame: z.number().int().min(1).optional().describe('The frame it ends before. Give endFrame or durationSec, not both; without either, the duration the composition or block declares.'),
      durationSec: z.number().positive().optional().describe('How long it shows, in seconds.'),
      html: htmlCompositionInput.optional().describe(`${htmlCompositionInput.description} html, block or both.`),
      block: z.string().min(1).optional().describe('A registry block name from slates_list_motion_blocks.'),
      variables: htmlVariablesInput.optional(),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('html-clips', 'HTML layers')
    if (input.html === undefined && input.block === undefined) throw new Error('Give html (a composition document) or block (a registry block name).')
    if (input.endFrame !== undefined && input.durationSec !== undefined) throw new Error('Give endFrame or durationSec, not both.')
    const r = await ctx.desktop().post<{ clipId: string; trackId: string; createdTrack: boolean; findings?: CompositionFindings }>('/agent/timeline/add-html-clip', input)
    return okWith(r, `Added HTML clip ${r.clipId} on ${r.createdTrack ? 'a new' : 'the'} track ${r.trackId}. ${describeFindings(r.findings)}`)
  },
}


export const updateHtmlClip: Operation<{ projectId: string; clipId: string; html?: string; variables?: Record<string, string | number | boolean> | null }> = {
  id: 'slates_update_html_clip',
  description:
    "Change an HTML clip's composition or its variables. Like slates_add_html_clip, the composition loads the project's own pictures, SVGs, fonts, stylesheets and scripts by their path in the project's folder. Slates' composition check and motion check run again and their findings come back here: fix every error, and look at the frames each motion_ warning names before moving on. Only what you pass changes. To move it or change how long it shows, use slates_edit_timeline_clips (move, trim).",
  input: z
    .object({
      projectId: z.string().uuid(),
      clipId: z.string().uuid().describe('An HTML clip (slates_get_timeline).'),
      html: htmlCompositionInput.optional().describe(`${htmlCompositionInput.description} Replaces the whole document.`),
      variables: htmlVariablesInput.nullable().optional().describe(`${htmlVariablesInput.description} Replaces them all; null clears them.`),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('html-clips', 'HTML layers')
    if (input.html === undefined && input.variables === undefined) throw new Error('Pass html or variables to change.')
    const r = await ctx.desktop().post<{ clipId: string; findings?: CompositionFindings }>('/agent/timeline/update-html-clip', input)
    return okWith(r, `Updated HTML clip ${r.clipId}. ${describeFindings(r.findings)}`)
  },
}


const LAYER_PARTS = "changing a layer's words, colours, fonts and timing in place"


export const getHtmlClipParts: Operation<{ projectId?: string; clipId: string }> = {
  id: 'slates_get_html_clip_parts',
  billable: false,
  description:
    "Read what can be changed inside a graphic, title or motion block already on the timeline: each piece of text, colour, font and animation timing in its HTML, with an id, a label and its value now. Read this, then change only those with slates_patch_html_clip, instead of rewriting the document with slates_update_html_clip. Values a composition declares itself are not here: set those as `variables`. Returns `base`, which the patch needs. Writes nothing. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    clipId: z.string().uuid().describe('An HTML clip (slates_get_timeline).'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layer-parts', LAYER_PARTS)
    return ok(await ctx.desktop().post('/agent/timeline/inspect-html-clip', input))
  },
}


export const patchHtmlClip: Operation<{
  projectId?: string
  clipId: string
  base: string
  edits: Array<{ id: string; value: string | { start?: number; duration?: number; ease?: string } } | { find: string; replace: string }>
}> = {
  id: 'slates_patch_html_clip',
  billable: false,
  description:
    "Change words, colours, fonts or animation timing inside a graphic on the timeline and leave every other character of it alone. Read it with slates_get_html_clip_parts first and pass its `base`. Each edit is `{ id, value }` for a part (text; a colour as #rrggbb; a font name; or `{ start, duration, ease }` in seconds for timing), or `{ find, replace }` for exact text that appears once in the HTML. All the edits are made or none is. Refused if the layer changed since you read it: read it again. Returns the new `base`, so you can patch again, and the composition check's findings: fix every error. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    clipId: z.string().uuid().describe('An HTML clip (slates_get_timeline).'),
    base: z.string().min(1).describe('From slates_get_html_clip_parts, or the last patch.'),
    edits: z.array(z.union([
      z.object({
        id: z.string().min(1).describe('A part from slates_get_html_clip_parts.'),
        value: z.union([z.string(), z.object({ start: z.number().min(0).optional(), duration: z.number().min(0).optional(), ease: z.string().min(1).optional() }).strict()]),
      }).strict(),
      z.object({ find: z.string().min(1).describe('Exact text that is in the HTML once.'), replace: z.string() }).strict(),
    ])).min(1).max(200),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layer-parts', LAYER_PARTS)
    const r = await ctx.desktop().post<{ clipId: string; base: string; findings?: CompositionFindings }>('/agent/timeline/patch-html-clip', input)
    return okWith(r, `Changed HTML clip ${r.clipId}. ${describeFindings(r.findings)}`)
  },
}


export const checkComposition: Operation<{ html: string; projectId?: string }> = {
  id: 'slates_check_composition',
  description:
    "Check a composition before it lands, with Slates' composition check: its errors and warnings, each with a code, a message and, where it has one, the selector it found. Writes nothing. A file the composition names by its path in the project's folder (a picture, SVG, font, stylesheet or script) is served to it, so name one there instead of a remote address the check flags. Pass `projectId` to have the check read the script and style files it names there too. slates_add_html_clip and slates_update_html_clip run the same check, and also draw the layer to check how it moves, so use this one while drafting.",
  input: z.object({
    html: htmlCompositionInput,
    projectId: z.string().uuid().optional().describe('The project whose files the HTML names by path.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('html-clips', 'HTML layers')
    const r = await ctx.desktop().post<CompositionFindings>('/agent/compositions/check', input)
    return okWith(r, `${describeFindings(r)}`)
  },
}


type MotionRegistryListing = { items: Array<{ name: string; type: (typeof MOTION_REGISTRY_TYPES)[number]; title?: string; description?: string; tags?: string[] }>; total: number; source: string; fetchedAt: string; offline?: boolean }


export const listMotionBlocks: Operation<{ query?: string; type?: (typeof MOTION_REGISTRY_TYPES)[number] }> = {
  id: 'slates_list_motion_blocks',
  description:
    "Search the motion block library for ready-made motion layers, such as captions, lower thirds and end cards: each item's name, type, title, description and tags. The list is the library at the version this Slates build runs, so every item in it draws here. Put a block on the timeline with slates_add_html_clip (block: its name).",
  input: z
    .object({
      query: z.string().min(1).max(200).optional().describe('Words to match, such as "lower third" or "kinetic caption".'),
      type: z.enum(MOTION_REGISTRY_TYPES).optional().describe('Default: block, the items slates_add_html_clip takes.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('html-clips', 'HTML layers')
    const r = await ctx.desktop().get<MotionRegistryListing>('/agent/compositions/registry', { query: input.query, type: input.type })
    const rows = r.items.map((i) => `- ${i.name} (${i.type})${i.title ? `: ${i.title}` : ''}${i.description ? ` — ${i.description}` : ''}${i.tags?.length ? ` [${i.tags.join(', ')}]` : ''}`)
    const shown = r.total > r.items.length ? `${r.items.length} of ${r.total} registry items (search to narrow it)` : `${r.items.length} registry item${r.items.length === 1 ? '' : 's'}`
    const from = r.offline ? `the list saved ${r.fetchedAt} (the registry could not be reached)` : `${r.source}, fetched ${r.fetchedAt}`
    return ok(r, `${shown} from ${from}.\n${rows.join('\n')}`)
  },
}


// One reverb or delay many tracks play into (slate's src/shared/sends.ts; the most a timeline holds, lockstep check 12).
const SHARED_EFFECTS = 'shared effects'

const SHARED_EFFECTS_MAX = 8

const sharedEffectsInput = z.array(z.object({
  id: z.string().max(64).optional().describe('Send it back to change one; a new one gets its own.'),
  name: z.string().max(60).optional(),
  volume: z.number().min(0).max(4).optional().describe('Its level into the mix, linear gain. Default 1.'),
  muted: z.boolean().optional(),
  effects: outlined(audioEffectList).nullable().optional().describe('The same list as effects above.'),
}).strict()).max(SHARED_EFFECTS_MAX)


export const updateTimelineTrack: Operation<{
  projectId: string
  trackId: string
  name?: string
  muted?: boolean
  locked?: boolean
  volume?: number
  effects?: z.infer<typeof audioEffectList> | null
  sends?: Record<string, number> | null
  above?: string; below?: string
}> = {
  id: 'slates_update_timeline_track',
  description:
    'Change a timeline track: volume, mute, lock, name, its sound effects (EQ, compressor, reverb, pan), or its order above or below another track. The volume fader is linear gain, -∞ to +12 dB. Track volume applies to both preview and MP4 export — audio-track clips are mixed at this gain; a muted video track still shows video but its embedded audio is silenced. effects puts an effect list on a sound track, heard after its clips\' own (the same shape as slates_update_clip, keys in frames from the timeline start). sends plays the track into the timeline\'s shared effects (returns on slates_update_timeline_settings), so separate clips sound like they are in one room: 0.15 to 0.3 on each voice track, a little more on one meant to sound further away; its own sound stays at its level. above or below (another track\'s id) moves the track just there: picture tracks draw in their order, the top one in front, video and overlay tracks alike.',
  input: z.object({
    projectId: z.string().uuid(),
    trackId: z.string().uuid(),
    name: z.string().optional(),
    muted: z.boolean().optional(),
    locked: z.boolean().optional(),
    volume: z.number().min(0).max(4).optional().describe('Track fader as LINEAR gain: 0 = -∞ (silent), 1 = 0 dB (unity), ~3.98 = +12 dB (max boost).'),
    effects: outlined(audioEffectList).nullable().optional().describe("A video or audio track: its effect list, sent whole; null clears it. Before you write one, read slates_get_timeline with lists: ['effects']."),
    sends: z.record(z.number().min(0).max(4)).nullable().optional().describe("A track with sound: how much of it goes to each shared effect, linear gain by the shared effect's id, the whole set; null for none. Requires shared-effects."),
    above: z.string().uuid().optional().describe('Another track of the timeline: this one moves just above it.'),
    below: z.string().uuid().optional().describe('Another track of the timeline: this one moves just below it.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-tracks', 'timeline tracks + audio mixing')
    if (input.effects !== undefined) await desktop.requireCapability('audio-effects', 'audio effects on a track')
    await requireEffects(desktop, input.effects)
    await requireKeysBetweenFrames(desktop, input.effects)
    if (input.sends !== undefined) await desktop.requireCapability('shared-effects', SHARED_EFFECTS)
    if (input.above !== undefined && input.below !== undefined) throw new Error('Send above or below, not both.')
    if (input.above !== undefined || input.below !== undefined) await desktop.requireCapability('clip-panels', 'placing a track among the others')
    if (input.muted === false || input.volume) await refuseWakingLane(desktop, { projectId: input.projectId, trackId: input.trackId })
    return ok(await desktop.post('/agent/timeline/update-track', input))
  },
}


export const removeTimelineTrack: Operation<{ projectId: string; trackId: string }> = {
  id: 'slates_remove_timeline_track',
  description:
    'Remove an EMPTY timeline track (fails if it still has clips, or if it is the last track of its type).',
  input: z.object({
    projectId: z.string().uuid(),
    trackId: z.string().uuid(),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-tracks', 'timeline tracks + audio mixing')
    return ok(await desktop.post('/agent/timeline/remove-track', input))
  },
}


export const updateTimelineSettings: Operation<{
  projectId: string; timelineId?: string
  width?: number
  height?: number
  frameRate?: number
  masterVolume?: number
  effects?: z.infer<typeof audioEffectList> | null
  returns?: z.infer<typeof sharedEffectsInput> | null
  audioBitrate?: typeof AUDIO_BITRATES[number] | null
} & CutOptions> = {
  id: 'slates_update_timeline_settings',
  description:
    "Update a timeline's output settings: resolution, frame rate (all clips are conformed to it on export), masterVolume, or delivery formats, naming taxonomy and explicit variant grid bindings. New fields require ad-variant-export; null clears them. Read aspects and dimensions from slates_get_variant_grid. Delivery-only updates on an explicit timeline return the computed formats. masterVolume is the output fader (linear gain: 0 is silent, 1 is unity, 4 is the maximum boost) applied to the preview and the final mix; use it to prevent clipping when stacking loud tracks. These are normally auto-managed: the first video clip sets fps and resolution, higher-res clips raise the canvas, and delivery preserves the master aspect. A width or height set here (or in the app's settings button) stays: from then on clips never resize the timeline. A frameRate set here stays too; without one the first clip sets it. Changing frameRate keeps clip positions, lengths and markers in seconds, rounded to the nearest new frame. effects puts an effect list on the master, after the output fader (the same shape as slates_update_clip, keys in frames from the timeline start). returns are shared effects, one reverb or delay that many tracks play into: use one when separate clips should sound like they are in one room, one reverb with mix 1 here, then sends on each voice track (slates_update_timeline_track); prefer it to a reverb on every track, and for one word or clip put the effect on that clip. audioBitrate is the exported MP4's sound in kb/s, the Sound bitrate the settings button shows.",
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    width: z.number().int().min(16).optional(),
    height: z.number().int().min(16).optional(),
    frameRate: frameRateInput.optional().describe(`${FRAME_RATE_NAMES}. The fraction a read gives for a TV rate is taken too.`),
    masterVolume: z.number().min(0).max(4).optional().describe('Output fader as LINEAR gain: 0 = -∞ (silent), 1 = 0 dB (unity), ~3.98 = +12 dB (max boost).'),
    effects: outlined(audioEffectList).nullable().optional().describe("The master's effect list, sent whole; null clears it. Before you write one, read slates_get_timeline with lists: ['effects']."),
    returns: sharedEffectsInput.nullable().optional().describe('The shared effects, the whole list; null or an empty list takes them all away. Requires shared-effects.'),
    audioBitrate: audioBitrateInput.nullable().optional().describe(`The export's AAC sound in kb/s: ${AUDIO_BITRATES.join(', ')}; null goes back to the default ${AUDIO_BITRATE_DEFAULT}.`),
    ...cutOptionsInput,
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-tracks', 'timeline tracks + audio mixing')
    if (input.effects !== undefined) await desktop.requireCapability('audio-effects', 'audio effects on the master')
    await requireEffects(desktop, input.effects)
    await requireKeysBetweenFrames(desktop, input.effects)
    if (input.returns !== undefined) await desktop.requireCapability('shared-effects', SHARED_EFFECTS)
    for (const shared of input.returns ?? []) {
      await requireEffects(desktop, shared.effects)
      await requireKeysBetweenFrames(desktop, shared.effects)
    }
    if (input.audioBitrate !== undefined) await requireSoundPrecision(desktop)
    await requireFrameRates(desktop, input.frameRate)
    await requireNamedCut(desktop, input.timelineId)
    if (input.delivery !== undefined || input.taxonomy !== undefined || input.gridBinding !== undefined) {
      await desktop.requireCapability('ad-variant-export', 'cut delivery, naming and grid bindings')
    }
    await requireDeliveryEncoding(desktop, input.delivery)
    if (input.timelineId && input.delivery !== undefined && Object.keys(input).every(key => ['projectId', 'timelineId', 'delivery'].includes(key))) {
      return ok(await desktop.post('/agent/timeline/delivery', input))
    }
    return ok(await desktop.post('/agent/timeline/update-settings', input))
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
    "Save only the finished sound of a timeline, for a podcast, a radio ad, a music mix or another editor: a WAV at full quality or a small MP3, by the ending of outputPath. It is the mix the video export plays, whole or in part (range). A Mac cannot write MP3; ask for a WAV there. A taken name gets a numbered copy; overwrite: true replaces it. It answers an exportId at once: ask slates_get_export_batch until it says completed. Free. Requires export-sound; update Slates on capability refusal.",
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
    "Track something through a video clip so another clip can be pinned to it (slates_pin_clip_to_track): a point (a thing's place, size and turn) or a plane (the four corners of a flat surface in perspective: a sign, a screen, a phone, a wall). Place it on referenceFrame, which must show it clear and sharp: look at that frame first (slates_extract_video_frame) and give the place exactly. Places are fractions of the source picture, 0,0 its top left and 1,1 its bottom right; frames are the source file's own (slates_get_timeline gives each clip's sourceInFrame and sourceFps). Returns the saved track: frames, meanConfidence (0 to 1) and occludedFrames, where something covered it and its place is carried across. notTracked and note say which stretches of the clip it never saw, between two parts too: there a pinned clip glides between tracked places and holds past the ends, and a Hide covers the whole picture. To fill one, call again with continues set to the track's id: what followed it stays on it, all in one step (checkpointId goes back, with slates_timeline_restore). The joined track has a new id in track.id and the old id is gone; notTracked then says what is still missing, so call again for that. A face that turns away or is covered is hidden better through a subject mask. Something with no detail, like a blank wall, is refused. Up to a few minutes for a long clip: if the call times out, slates_list_motion_tracks shows the track once it is saved. Free. Requires motion-tracking; update Slates on capability refusal.",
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
    "List a timeline's motion tracks: each one's mode, source clip, source frames, meanConfidence, occludedFrames, notTracked (every stretch its clip plays that it never saw; note says how to mend what follows it there), its first and last place, and the clips pinned to it. Free. Requires motion-tracking; update Slates on capability refusal.",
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
    'Delete a motion track. Clips pinned to it stay, let go where their own position puts them (unpinnedClipIds names them). Tracking again is free. Requires motion-tracking; update Slates on capability refusal.',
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
    "Pin a clip (text, picture, video or a graphic, on a track above) to a motion track from slates_track_motion, change its pin, or let it go (trackId null). mode point keeps the clip where it sits beside the target and moves, sizes and turns it with the target; planar lays the clip over the tracked surface in perspective (a screen or sign replacement), ignoring its own position and size. With stands it stands up from that surface on its bottom edge instead, in its own shape (a sign on a road, a card on a table). behindSubject draws it behind the tracked clip's subject, so a person passes in front: that clip needs a subject mask (slates_mask_subject). On the track it is already pinned to, fields left out keep their values. Check a few frames with slates_render_timeline_frames. Free. Requires motion-tracking; update Slates on capability refusal.",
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
    'Make several clips warmer, cooler, darker, brighter or blurrier at once with an adjustment layer from startFrame to endFrame. One look or LUT over a scene or the whole cut, a blur behind a title. Without trackId it goes on the overlay track just above the video, made if there is none free, so titles above it stay as they are. opacity is how much of it shows. Returns the clip and its track; change it with slates_update_clip (look, blur, matte for a shape, fades), key it with slates_set_clip_keyframes, take it off with slates_remove_timeline_clips, and check a frame with slates_render_timeline_frames. Free. Requires adjustment-and-compound; update Slates on capability refusal.',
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
    'Group clips on any tracks into one compound clip in their place, to move, trim, grade, fade or mute whole. They move onto a timeline of their own (compoundTimelineId in the answer) under new IDs: pass that as timelineId to read or edit inside, and every compound clip playing it follows. Set the whole with slates_update_clip on the returned clip. Clips linked to the named ones come along. Compound clips can hold compound clips, four deep. slates_decompose_compound_clip takes one apart. Save slates_timeline_checkpoint first if it might be undone. Free. Requires adjustment-and-compound; update Slates on capability refusal.',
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
    "Take a compound clip apart: its clips go back on the timeline where it played them, trimmed as it was, on free tracks or new ones that keep their stacking, under new IDs (clipIds in the answer). Its volume and mute carry over; its own look, transform, fades and keys go. Free. Requires adjustment-and-compound; update Slates on capability refusal.",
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
    "Turn a clip's motion blur on or off: a video, picture, title, graphic or compound clip streaks by how far its own keys, motion track pin and camera shake move it while the shutter is open. It blurs the clip's move, never what moves inside its footage, so key or shake it first. shutterAngle is the streak's length. Drawn alike in the monitor, slates_render_timeline_frames and the export. Returns the clip. Free. Requires motion-effects; update Slates on capability refusal.",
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
    "Shake a clip like a camera, or stop (preset null). handheld sways and earthquake trembles all the time; punch-hit (a hard jolt and zoom), bass-thump (a soft push in) and whip-jolt (a sideways snap) jolt on hits. Put the hits where they belong: syncTo transients finds the drums, booms and slams heard while the clip plays, syncTo beats uses the music's beat grid (slates_find_beats first) and markers named Beat, or send hits yourself; with none they come at frequency a second from the clip's start. Fields left out keep what the clip has. A clip that fills the frame is scaled up just enough that no edge shows (edgeOverscan false stops that). On an adjustment layer it shakes everything under it. Ride it with shakeIntensity keys in slates_set_clip_keyframes, and add slates_set_motion_blur so the jolts streak. Returns the clip and hitCount. Free. Requires motion-effects; update Slates on capability refusal.",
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
    "Make a slowed clip's slow motion smooth instead of choppy (Smooth slow-mo on screen): new in-between frames follow how the picture moves. Slow the clip first (slates_update_clip speed below 0.75, or a speedRamp that slows anywhere below 1); a clip its file already has enough frames for is refused. It runs on this machine, from a few seconds to a few minutes for a long or large clip, and the original file is untouched; the preview, stills and the export then play the new frames, and the sound stays the clip's own. Asking again for the same clip runs nothing, so call again if a long one timed out. Call again after slowing it further or trimming it longer (needsAnotherRun; in slates_get_timeline, a retiming whose playing is false). Fast or crossing motion can bend between frames: look at one with slates_render_timeline_frames. mode 'nearest' goes back to held frames. Returns the clip, slowestSpeed, engineUsed, frameRate, cachePath and needsAnotherRun. Undo restores it. Free. Requires retiming-and-headless; update Slates on capability refusal.",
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

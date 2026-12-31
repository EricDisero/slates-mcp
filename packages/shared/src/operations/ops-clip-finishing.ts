import { DesktopTimeoutError } from '../clients/desktop.js'
import { NB3_LAYER_DEFAULT, NB3_LAYER_MAX, NB3_LAYER_MIN, NB3_PERCEPTION_TASKS, NB3_RESOLUTIONS, NB3_SEGMENT_MAX, NB3_SEGMENT_MIN, NB3_SEGMENT_PLACEMENTS, NB3_STUDIO_ASPECT_RATIOS, NB3_UPSAMPLE_RESOLUTIONS, nb3LayersCostKey, nb3PerceptionCostKey, nb3SegmentCostKey, nb3SvgCostKey, nb3UpsampleCostKey, type Nb3UpsampleResolution } from '../prompts/model-capabilities.js'
import { AssetRefs, describeResolvedRefs, resolveAssetRefs } from './asset-refs.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { imageReferenceCap, referenceCapRefusal } from './image-keys.js'
import { approvedCreditsField, approvedSpend, asksFirst, CONFIRM_GATE_SENTENCE, CONFIRM_PARAM, fmtCredits, folderBody, folderIdField, heldBody, landed, localFile, ok, type Operation, orderPlaced, PAID_BEFORE, paidUnits, requestIdField, requestUuid, requireActionFields, requireGuideRead, stillArriving, toolPriceChanged, zEnum } from './op-contract.js'
import { priceOf } from './price.js'
import { CUT_AIR_SEC } from './speech-cuts.js'
import { COLOUR_GRADE, type LoudnessAsk, loudnessTargetInput, requireLoudnessTarget, requireNamedCut } from './timeline-inputs.js'
import { refuseHeardStretch, refusePastedSpeed } from './voice-speed.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v3'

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
    "Hold one frame of a video clip as a still, as the Inspector's Freeze frame does: the frame at the timeline point named (frame, or sec) is saved as a new picture and placed on the clip's own track for seconds (default 2), the clip splitting around it and everything after moving later; linked: false leaves the clip's linked sound where it is. Returns the clips written, stillClipId and stillAssetId. Free, on this machine.",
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
    "Steady a shaky video clip, as the Inspector's Stabilize does: a steadied copy, made on this machine, plays in its place (the original file is untouched). It zooms in just enough that no edge shows: at most 105% on light, which keeps most of the move, 110% on standard, 116% on strong, the stillest; null turns it off. Masks, motion tracks, pins and Hide stay on what they were on. The whole source file is steadied, however short the clip: about 1 second per second of 1080p at 24 fps, 3 for 4K. A call that times out has not failed: it is done once slates_get_timeline shows the strength asked for. Free.",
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
    "Loop a clip: play it again right after itself, so a short background, texture or sound bed lasts as long as you need. Give times (plays in all) or a length to fill, where the last play is cut. backAndForth turns every second play backward, which hides the jump in a looping background. Its linked sound repeats too; captions do not, unless linked to it. Later clips move along when there is no room, so nothing is covered. Up to 200 plays. Returns the changed clips and clipIds, the new ones. Free.",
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
    "Fit a clip to a space by changing its speed: one edge moves to frame or sec and the same footage fills the new length, slower when longer, faster when shorter. For b-roll, music and effects; refused where somebody talks, because a voice keeps its own speed. The other edge stays and what it grows over is covered; ripple moves the later clips instead. To cut footage off, trim with slates_edit_timeline_clips. Returns the changed clips and the speed it got (null for a speed that changes over the clip). Free.",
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
    "Make a picture or video clip move with one ready-made movement: slide or pop in, fade up, slide out, a slow push in or pull out, a pan, a pulse (grows and shrinks, over and over) or a wobble (rocks from side to side). The app has no button for pulse or wobble: add one when the person asks. A still photo comes alive with push-in or a pan. One way in, one way out and one move over the clip can be on together, the move first: each replaces the keys it runs over, the person's own too. slates_set_clip_keyframes edits its keys and [] clears them. Not for text or sound. Returns what changed and the clip's keys. Free.",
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
    "Punch in on a video clip or picture, as the Inspector's Punch in does: scale and position keys that push in about the subject (its framing focus). From a point: fromFrame (frames from the clip's start, default 0) to the clip's end. On emphasis words: words (indexes into slates_get_asset_transcript's words) each punch in on the word and back out holdSec after it (default about half a second). style: cut (a hard punch), ease-in, slow-push. amount is the scale, above 1 and at most 1.5 (default 1.15). off: true takes the punch away. A clip with hand-set scale or position keys is refused unless replaceKeys: true. Returns the clip's keyframes and the punch read back. Every key stays editable with slates_set_clip_keyframes. Free.",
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
    "First read slates_get_prompting_guide (topic: slates-cuts). Find or cut ums, repeated words and long pauses in a talking clip using its transcript. scan (default, writes nothing) lists the fillers, long pauses and repeated words found, with counts, the top fillers, what apply would cut and the joins an earlier clean-up left. apply cuts them all in one edit (ripple; the linked sound and captions follow unless linked: false) and lists each join. restore puts one join's cut back (range, as scan or apply listed it); nudge moves the clip edge at a join (edge start or end) by deltaFrames. options turns each kind on or off and sets the pause length and the air kept. The clip needs a transcript (slates_transcribe_asset, free). For words picked one by one, slates_cut_by_transcript. Free.",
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
    "Balance a clip that looks too dark, bright, warm or cold with a neutral grade from its own frame, as the Inspector's Auto colour does: the frame at frame or sec (default the clip's middle) is read, and exposure, contrast, temperature, tint, highlights and shadows are written to the clip's look as ordinary values (other look fields kept), each editable with slates_update_clip. Log or HDR footage with no camera set is converted first, from what its file says, and the answer then adds grade. Returns the values, the look and the frame read. Free, on this machine.",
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
    "Read a shot's colour as numbers: how bright or dark it is, whether highlights or shadows are lost, a colour cast, and how skin sits, the same picture the scopes draw. Use it before you grade and after, instead of judging a still by eye. With clipId, one clip before (source) and after (graded) its grade, an adjustment layer on the shot under it (on); without it, the finished cut at frame or sec. A reading has dark, middle and bright (the levels 1%, half and 99% of the picture sit under, each brightness, red, green and blue, 0 black to 100 white), crushed and clipped (percent stuck at the bottom or top), saturation (0 to 100), cast (toward and amount, or null) and skin (offLine above 0 leans yellow, below 0 red; null with no skin). A normal daylight shot sits near dark 3 to 8, middle 35 to 50, bright 85 to 98 with clipped under 1; skin reads right within about 8 degrees of 0. filmedIn means the file names a log or HDR curve the clip has not set: put that id in slates_update_clip's grade.input, or run slates_auto_colour_clip. Changes nothing. Free.",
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
    "Match one shot's colours to another shot's, or to a reference picture's, so two clips look like the same place and time. It writes ordinary colour wheels and a saturation the person can go on turning, as one undo step. It replaces the shot's own wheels, curves and hue curves, and their keys, and names what it took off in tookOff; its camera, exposure, white balance and parts stay. before and after are how far apart the two frames are, 0 the same; matched: false means nothing was written, because they were already alike or nothing brought them closer. Convert log footage on both shots first (grade.input on slates_update_clip). Match shots of the same place or people: a beach matched to a kitchen moves the wrong things. Free.",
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
    "List the colour looks the user can put on a clip: the ones they saved from their own shots, in every project, and eight starters that come with Slates (starter: true). Each has its id, name, look and grade, and lutName when it carries a LUT. Put one on with slates_manage_look (action apply). Free.",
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
    "Save a clip's colour as a look and put it on many clips at once, or rename or delete a saved look. A look belongs to the person, not the project: it is there in every project and stays when the project it came from is deleted. It never holds the camera, so a look from a Sony shot is safe on a phone shot, and each clip keeps its own conversion. To give a scene one grade: grade one shot, save it, apply it to the rest (one undo step), then match the shots that still stand out (slates_match_colour). save: projectId, clipId, name, and frame or sec when the grade changes over the clip. apply: projectId, lookId (slates_list_looks), clipIds, all on one timeline. rename: lookId, name. delete: lookId; it cannot be undone, and clips that wear the look keep their colour. The starters cannot be renamed or deleted. Free.",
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
    "Save a clip's colour as a LUT, a .cube file that DaVinci Resolve, Premiere, a camera monitor or another editor can load. leftOut names what a LUT cannot hold: grain, a change to one area or subject, a LUT file that is gone. Tell the person when it is there. To keep the colour for other clips in Slates, use slates_manage_look; a whole timeline's LUTs come with slates_export_timeline_xml. Free.",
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
    'Copy timeline clips with everything on them (keyframes, colour, masks, effects, fades, speed, the transitions between them) and paste them at another moment of the same timeline, or on another timeline of the project. They land on tracks of the same number, spaced as they were, over what is there. Refused whole when a track it needs is locked. Returns the new clipIds, and notes saying what a copy had to let go of: pass those on. One undo step. Free.',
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
    "Give many clips one clip's settings: the same colour on every shot, the same caption style on every caption, the same level on every voice clip. Their media, words and timing stay, except with speed, which moves later clips over and is refused on a voice. A part a clip cannot take is in skipped with why, and the rest lands: a clip from another file keeps its own camera, and voice isolation, stabilise and cut-out subjects do not cross files. One undo step. For a colour to use again in other projects, save it with slates_manage_look. Free.",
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
    "Bring a mix or one track to the loudness its platform plays at (social, YouTube, a podcast, TV), as the Output level popover's Match does: the sound is measured as the export writes it, then one gain is set on the master (or on the track, with trackId) to land on the target without its true peak passing the most allowed. It only turns the level up or down, so a mix with tall peaks stops short, and match.limit and match.note say so: put a limiter on the master, then match again. Redone on each call. Returns the target, what was measured, the gain set and the effects. Measure without changing anything with slates_get_timeline_loudness. Free.",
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
    ' Supply a new requestId once per intended upscale and reuse it for a retry: the same id never pays twice (a retry waits for the same run, or returns its picture). Returns the new picture (id, code, file, size) and cost_credits spent.',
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
    "Read the notes the person sent from Review mode (the Viewer's Review button): each note with its number, its words or a wordless mark (mark: true, no words: 'this is off'), what it points at (a picture region, a clip span, a transition, a transcript join) with a still, its thread, and the ratings changed since (stars, favourite, rejected, redo, more like this). By default the oldest packet the person sent and nobody has read; include: open reads notes and ratings not yet sent; include: all reads every note and rating in the project, with the packets they were sent in, and claims nothing. Reading a sent packet claims it, so the person sees it was picked up (claim: false only peeks). Answer each note with slates_resolve_review_note. null with a reason when nothing waits. Free.",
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
    "Answer the person's review notes, on the note where it was pinned, as the Notes view shows it. One reply per note: fixed (done; text optional), question (ask what they meant), why_not (why it stays as is), alternates (two or three takes to choose from, assetIds), note (anything else). A wordless mark (mark: true with no words) is answered with alternates, two or three versions, never one guess, unless the person has since written in its thread. Only a sent note can be answered (not one still being written, nor one already answered or done); alternates are two or three different pictures or clips; every take is in this project. Returns each note's new state and how many in its packet still wait. Free.",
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

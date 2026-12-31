import { clearable, type Clearable, refuseLosing } from './clip-merge.js'
import { outlined } from './copy-schema.js'
import { FRAME_RATE_NAMES, frameRateInput, requireFrameRates } from './frame-rates.js'
import { ok, okWith, type Operation, type OperationContext } from './op-contract.js'
import { describeSpeech, speechAround } from './speech-cuts.js'
import { asksSoundEdges, type AttackAlign, attackAlignInput, attackAlignOf, AUDIO_BITRATE_DEFAULT, AUDIO_BITRATES, AUDIO_TONE, audioBitrateInput, audioEffectList, CHARACTER_VOICES, clipGradeInput, clipLookInput, clipMatteInput, clipPanel, COLOUR_GRADE, type CutOptions, cutOptionsInput, keyframeKeys, MOTION_EFFECTS, newerBlend, PICTURE_EFFECTS, PRO_AUDIO, requireDeliveryEncoding, requireNamedCut, requireSoundPrecision, SHARED_EFFECTS, sharedEffectsInput, SOUND_CROSSFADE_MS, SOUND_CURVES, SOUND_SIDES, type SoundEdges, soundEdgesInput } from './timeline-inputs.js'
import { refuseHeardSpeed, refuseWakingLane } from './voice-speed.js'
import { z } from 'zod/v3'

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

const GRADE_FIELDS = ['contrast', 'temperature', 'tint', 'highlights', 'shadows', 'lutPath', 'lutIntensity'] as const

/** The panel's picture effects, which a desktop before them refuses. */
const PICTURE_EFFECT_FIELDS = ['outline', 'glow', 'hide', 'sharpen', 'split'] as const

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
    panel: outlined(clearable(clipPanel)).nullable().optional().describe("Rounded corners, shadow, border, outline, glow, a hidden face or plate, sharpen and colour split. Before writing one, read slates_get_timeline with lists: ['panel']. A field left out keeps its value; null clears it. hide: null, or panel: null, shows what was hidden and clears its keys."),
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
    "Animate or set a timeline clip's transform with keyframes: a punch-in, a slow push, a Ken Burns move, a slide, a spin, a fade, a crop, or an exact output-space frame box (pane). Each property you name gets exactly the keys you send ([] clears it back to its static value); properties you leave out keep theirs, and all of them land in one transaction. One key holds a value for the whole clip. Frames count from the clip's start and may fall between frames (110.4), read at that exact time. The clip's reframe, look (saturation, grain, exposure), 3D turn, rounded corners, shadow, border, blur, camera shake, colour wheels, grade, LUT, masks and picture effects key too, each key replacing the clip's own value: properties gives every one's unit and range. Drawn by the timeline's monitor and its export alike, both the timeline engine. Returns the clip's keys; slates_get_timeline lists every clip's keys in timeline.keyframes.",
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
    returns: outlined(sharedEffectsInput).nullable().optional().describe("The shared effects, the whole list; null or an empty list takes them all away. Before writing one, read slates_get_timeline with lists: ['returns']. Requires shared-effects."),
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

import { SlatesDesktopClient } from '../clients/desktop.js'
import { resolveAssetRefs } from './asset-refs.js'
import { outlined, withoutWords } from './copy-schema.js'
import { FRAME_RATE_NAMES, frameRateInput, requireFrameRates } from './frame-rates.js'
import { localFile, type OperationContext } from './op-contract.js'
import { z } from 'zod/v3'

/** Where the user is on the open timeline, as `GET /agent/selection` resolves it (slate's `timelinePosition`). */
export interface TimelinePlace {
  timelineId: string
  projectId: string
  name: string
  playhead: { frame: number; timecode: string; seconds: number }
  selectedClips: { id: string; code: string | null; label: string | null; trackType: string; start: { frame: number; timecode: string } }[]
  underPlayhead: { code: string | null; label: string | null; words: string | null }[]
}

// Delivery ids and dimensions come from the desktop catalog, not model capabilities.
export const deliveryAspectInput = z.string().min(1).describe('Delivery format id from slates_get_variant_grid.formats; the desktop validates it and supplies dimensions.')

// A file's encoding. Mirrors slate's `@shared/deliveryFormats` (PLATFORM_PRESET_IDS, EXPORT_VIDEO_CODECS,
// VIDEO_BITRATE_RANGE); the desktop validates every value again.
const PLATFORM_PRESET_IDS = ['tiktok', 'reels', 'meta-feed', 'stories', 'shorts', 'youtube'] as const

export const exportEncodingShape = {
  presetId: z.enum(PLATFORM_PRESET_IDS).optional().describe("A platform's targets: its frame size, H.264 bitrate, frame-rate ceiling and sound."),
  codec: z.enum(['h264', 'h265', 'prores']).optional().describe('h264 (default) and h265 write an .mp4; prores writes a .mov with PCM sound for editing elsewhere.'),
  videoBitrateMbps: z.number().min(2).max(120).nullable().optional().describe("The picture's Mb/s; null is Auto (the preset's, else the engine's own). Ignored by prores."),
  fps: frameRateInput.nullable().optional().describe(`The file's frame rate: ${FRAME_RATE_NAMES}. null is the timeline's.`),
}

export const exportEncodingInput = z.object(exportEncodingShape).strict()

export const captionFileInput = z.enum(['srt', 'vtt']).nullable().optional()

export const deliveryInput = z.object({
  formats: z.array(deliveryAspectInput).min(1),
  shortSide: z.number().int().positive().optional().describe('Optional short side supported by the desktop delivery settings.'),
  mode: z.enum(['fill', 'fit']).optional().describe('Fill crops around focus; fit pads the frame.'),
  presetId: z.enum(PLATFORM_PRESET_IDS).nullable().optional().describe('The platform the cut is made for: its encoding targets and its safe-area guide.'),
  encoding: exportEncodingInput.nullable().optional().describe("The cut's own encoding over the preset's; every export of it uses it."),
  captionFile: captionFileInput.describe('A subtitle file written beside every video this cut exports, slates_export_cuts included; null for none.'),
}).strict()

export const SUBTITLE_FILES = 'subtitle files'

/** A delivery naming a preset, an encoding or a caption file: an older desktop drops them without a word. */
export async function requireDeliveryEncoding(desktop: ReturnType<OperationContext['desktop']>, delivery: z.infer<typeof deliveryInput> | null | undefined): Promise<void> {
  if (delivery && (delivery.presetId != null || delivery.encoding != null)) await desktop.requireCapability('export-encoding', 'platform presets and export encoding')
  await requireFrameRates(desktop, delivery?.encoding?.fps)
  if (delivery?.captionFile != null) await desktop.requireCapability('subtitle-files', SUBTITLE_FILES)
}

export const taxonomyInput = z.object({
  concept: z.string().min(1),
  variant: z.string().regex(/^[a-z]$/i, 'One letter, A to Z').describe('One letter, A to Z: which version of the ad this is. Its opening words go in hook.'),
  hook: z.string().optional(), body: z.string().optional(), cast: z.string().optional(),
  vf: z.string().optional(), icp: z.string().optional(), lp: z.string().optional(),
}).strict().describe('Naming fields. Prefill recorded variation choices by position, never infer them from labels. The desktop owns filename formatting and collision resolution.')

const slotBindingInput = z.object({
  key: z.string(), label: z.string().optional(), choicePosition: z.number().int().nonnegative().optional(),
  sectionId: z.string().optional(), alternativeId: z.string().optional(), shotIds: z.array(z.string().uuid()).optional().describe('Shot ids (UUIDs only, from slates_list_shots).'),
}).strict()

export const gridBindingInput = z.object({
  familyId: z.string(), variationId: z.string().nullable().optional(),
  slots: z.object({ hook: slotBindingInput.optional(), body: slotBindingInput.optional(), endCard: slotBindingInput.optional() }).strict().optional(),
  intendedShotIds: z.array(z.string().uuid()).optional().describe('Shot ids (UUIDs only, from slates_list_shots).'),
}).strict().describe('Explicit existing-cut slot bindings; creates no combinations or nested sequences.')

export const cutOptionsInput = {
  delivery: outlined(deliveryInput).nullable().optional().describe("Delivery formats and framing defaults; null restores legacy Master export. Before writing one, read slates_get_timeline with lists: ['delivery']."),
  taxonomy: taxonomyInput.nullable().optional(),
  gridBinding: outlined(gridBindingInput).nullable().optional().describe("Explicit existing-cut slot bindings; creates no combinations or nested sequences. Before writing one, read slates_get_timeline with lists: ['gridBinding']."),
}

export type CutOptions = { delivery?: z.infer<typeof deliveryInput> | null; taxonomy?: z.infer<typeof taxonomyInput> | null; gridBinding?: z.infer<typeof gridBindingInput> | null }

export type BeatTargetInput = { projectId: string; assetId?: string; clipId?: string }

export async function beatTargetBody(ctx: OperationContext, input: BeatTargetInput): Promise<{ projectId: string; assetId?: string; clipId?: string }> {
  if (input.clipId) return { projectId: input.projectId, clipId: input.clipId }
  if (!input.assetId) throw new Error('Name assetId or clipId.')
  return { projectId: input.projectId, assetId: (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId) }
}

// ── Timeline ────────────────────────────────────────────────────

// Loose view over the timeline payload — enough to write the one-line
// summaries without over-coupling to the desktop's exact shape.
export interface TimelineView {
  timeline?: {
    id?: string
    frameRate?: number
    width?: number
    height?: number
    durationSec?: number
    tracks?: Array<{ id?: string; clips?: unknown[] }>
  }
  clipIndex?: Array<{
    clipId?: string
    trackId?: string
    assetId?: string
    code?: string | null
    label?: string | null
  }>
  durationSec?: number
}

/** What each refusal calls the grade and the looks, on every op that needs them. */
export const COLOUR_GRADE = "colour wheels, curves, camera conversions and reading a shot's colour"

// Mirrors of slate's src/shared/grade: the cameras and tones a grade takes, and a .cube's sizes (lockstep check 12).
const CAMERA_INPUT_IDS = ['slog3', 'slog3-sgamut3', 'clog3', 'clog2', 'vlog', 'logc3', 'logc4', 'apple-log', 'dlog', 'dlog2', 'hlg', 'pq'] as const

const GRADE_TONES = ['soft', 'punchy', 'exact'] as const

// Mirror of slate's src/shared/loudness.ts (lockstep check 12): what each place plays at, LUFS and the most true peak in dBTP.
const LOUDNESS_TARGETS = {
  social: [-14, -1],
  youtube: [-14, -1],
  podcast: [-16, -1],
  'tv-europe': [-23, -1],
  'tv-us': [-24, -2],
} as const

type LoudnessTargetId = keyof typeof LOUDNESS_TARGETS

export const loudnessTargetInput = {
  target: z.enum(Object.keys(LOUDNESS_TARGETS) as [LoudnessTargetId, ...LoudnessTargetId[]]).optional()
    .describe(`Where the video is going: ${Object.entries(LOUDNESS_TARGETS).map(([id, [lufs, peak]]) => `${id} (${lufs} LUFS, ${peak} dBTP)`).join(', ')}. Defaults to the target picked under Made for, Social until one is picked. Slates 1.6.27 and older default to Social.`),
  integratedLufs: z.number().min(-40).max(-5).optional().describe("A loudness of your own instead of the target's, in LUFS."),
  truePeakDbtp: z.number().min(-20).max(0).optional().describe("A highest true peak of your own instead of the target's, in dBTP."),
}

export type LoudnessAsk = { target?: LoudnessTargetId; integratedLufs?: number; truePeakDbtp?: number }

/** An older desktop ignores the fields and holds the mix to Social. */
export async function requireLoudnessTarget(desktop: ReturnType<OperationContext['desktop']>, input: LoudnessAsk): Promise<void> {
  if ((Object.keys(loudnessTargetInput) as (keyof LoudnessAsk)[]).some((field) => input[field] !== undefined)) await desktop.requireCapability('audio-mix', 'loudness targets')
}

export const WINNING_ADS = 'winning ads'

export type TracksWithClips = { clips: { endFrame?: number }[] }[]

/** Where the last clip ends. The desktop sends a timeline's clips, never its length. */
export const timelineFrames = (tracks: TracksWithClips): number =>
  Math.max(0, ...tracks.flatMap((track) => track.clips.map((clip) => clip.endFrame ?? 0)))

/**
 * A `timelineId` names a cut only on a desktop with named cuts. Its read, clip,
 * track and settings routes predate them and ignore the field, so a 1.5.8
 * desktop would act on the default timeline instead of the one named. The
 * exports resolved a timeline id before named cuts and need no gate.
 */
export async function requireNamedCut(desktop: SlatesDesktopClient, timelineId: string | undefined): Promise<void> {
  if (timelineId) await desktop.requireCapability('named-cuts', 'named cuts')
}

// ── Sound to the sample (music edits between frames) ───────────
// Mirrors of slate's limits, held equal by lockstep check 12: the rate a sound clip set to the sample counts
// its file in (`AUDIO_SOURCE_FPS`, src/shared/clipTiming.ts), the crossfade's millisecond range and curves
// (src/shared/transitions.ts) and the export's sound bitrates (src/shared/audioBitrate.ts).
const SOUND_SAMPLE_RATE = 48000

export const SOUND_CROSSFADE_MS = { min: 1, max: 10000 }

export const SOUND_CURVES = ['equal-power', 'linear'] as const

export const AUDIO_BITRATES = [128, 192, 256, 320] as const

export const AUDIO_BITRATE_DEFAULT = 320

export const audioBitrateInput = z.union(AUDIO_BITRATES.map((kbps) => z.literal(kbps)) as [z.ZodLiteral<128>, z.ZodLiteral<192>, z.ZodLiteral<256>, z.ZodLiteral<320>])

export type SoundEdges = { startSec?: number; sourceInSec?: number; sourceOutSec?: number; sourceInSample?: number; sourceOutSample?: number }

export const soundEdgesInput = {
  startSec: z.number().min(0).optional().describe('Audio track: where its sound starts on the timeline, in seconds to the sample; it may fall between frames.'),
  sourceInSec: z.number().min(0).optional().describe('Audio track: where in its file the sound starts, in seconds, to the sample.'),
  sourceOutSec: z.number().positive().optional().describe('Audio track: where in its file the sound ends, in seconds, to the sample.'),
  sourceInSample: z.number().int().min(0).optional().describe(`The media in as a sample count at ${SOUND_SAMPLE_RATE} Hz, instead of sourceInSec.`),
  sourceOutSample: z.number().int().positive().optional().describe(`The media out as a sample count at ${SOUND_SAMPLE_RATE} Hz, instead of sourceOutSec.`),
}

export const SOUND_EDGE_FIELDS = Object.keys(soundEdgesInput) as (keyof SoundEdges)[]

export const asksSoundEdges = (input: SoundEdges): boolean => SOUND_EDGE_FIELDS.some((field) => input[field] !== undefined)

/** An older desktop drops the fields and keeps the clip on its frames; this one refuses instead. */
export async function requireSoundPrecision(desktop: ReturnType<OperationContext['desktop']>): Promise<void> {
  await desktop.requireCapability('sound-precision', 'sound edges to the sample, millisecond crossfades and the sound bitrate')
}

// Attack alignment (SFX starter pack plan): a sound lands by its attack (steepest rise into its hit), its start or
// its peak; the desktop measures it. Shared by add-clip, move and the Stock SFX ops below.
export type AttackAlign = 'attack' | 'start' | 'peak'

export const ATTACK_ALIGN_MODES = ['attack', 'start', 'peak'] as const

export const attackAlignInput = {
  align: z.enum(ATTACK_ALIGN_MODES).optional().describe("A sound: which moment lands on targetSec. attack (its hit: use for impacts, whooshes, suckbacks), start (the file's first sample) or peak (its loudest). Default start."),
  targetSec: z.number().min(0).optional().describe('A sound: the timeline second its align moment lands on (a cut, beat or landing).'),
}

/** `align` and `targetSec` as the desktop reads them, after its capability check; targetSec alone aligns by start. */
export async function attackAlignOf(
  desktop: ReturnType<OperationContext['desktop']>,
  input: { align?: AttackAlign; targetSec?: number },
): Promise<{ align: AttackAlign; targetSec: number } | null> {
  if (input.align === undefined && input.targetSec === undefined) return null
  if (input.targetSec === undefined) throw new Error('align needs targetSec: the timeline second the sound lands on.')
  await desktop.requireCapability('stock-sfx', 'placing a sound by its attack')
  return { align: input.align ?? 'start', targetSec: input.targetSec }
}

export const keyframeEasing = z.union([
  z.enum(['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'hold']),
  z.object({ cubicBezier: z.tuple([z.number().min(0).max(1), z.number(), z.number().min(0).max(1), z.number()]) }).strict(),
])

export const keyframeKeys = z.array(
  z
    .object({
      frame: z.number().finite().min(0).describe("Timeline frames from the clip's start; may fall between frames (110.4)."),
      value: z.number().finite(),
      easing: keyframeEasing.optional().describe('The curve to the next key. Default linear; hold jumps.'),
    })
    .strict()
)

/** The most bands an EQ holds (slate's `EQ_MAX_BANDS`, lockstep check 12). */
const EQ_MAX_BANDS = 24

/** What a band can be (slate's `EQ_TYPES`, lockstep check 12). */
const EQ_TYPES = ['bell', 'lowshelf', 'highshelf', 'notch', 'bandpass', 'highpass', 'lowpass'] as const

/** One band of an eq, in the whole list (`bands`) or an edit to it (`changeBands`); the desktop checks ranges and which type takes what. */
const eqBandFields = {
  id: z.string().min(1).max(64).optional().describe('The band, as slates_get_timeline lists it. Left out: a new band.'),
  band: z.string().min(1).max(64).optional().describe("An older Slates' name for id: send it back as read."),
  type: z.enum(EQ_TYPES).optional()
    .describe('A new band needs it. highpass and lowpass cut below or above frequency; bell boosts or cuts around it; a shelf lifts or lowers everything below or above it; notch takes out a narrow band; bandpass keeps only the sound around it.'),
  on: z.boolean().optional().describe('false keeps the band and mutes it.'),
  frequency: z.number().optional().describe('Hz, 20 to 20000.'),
  gain: z.number().optional().describe('dB, -24 to 24: a bell or a shelf.'),
  q: z.number().optional().describe("Width, 0.1 to 30, higher is narrower (bell, notch, bandpass); a cut's resonance, up to 10, 0.707 flat."),
  slope: z.number().optional().describe("A cut's dB per octave: 6, 12 (default), 24, 36 or 48."),
  range: z.number().optional().describe('dB, -24 to 24, a bell or a shelf: how far its gain moves while its own part of the sound is over threshold. 0 (default) keeps it still.'),
  threshold: z.number().optional().describe('With range: dB, -60 to 0. Default -30.'),
  attack: z.number().optional().describe('With range: seconds, 0.001 to 0.25.'),
  release: z.number().optional().describe('With range: seconds, 0.02 to 1.'),
  keyframes: z.record(keyframeKeys.max(4000)).optional().describe('Keys by frequency, gain, q, range, threshold, attack or release.'),
}

const eqBand = z.object(eqBandFields).strict()
  .refine((b) => b.type || b.id || b.band, { message: 'a new band needs its type', path: ['type'] })

/** The same band without its descriptions, which `bands` beside it gives: they are long, and these three tools carry them for every effect list. */
const eqBandEdit = withoutWords(eqBand)

/** A reverb's spaces, by the number the desktop stores (slate's `REVERB_SPACES`, lockstep check 12). */
const REVERB_SPACES = ['room', 'chamber', 'hall', 'plate', 'cavern'] as const

/** How a saturation bends the sound, by the number the desktop stores (slate's `SATURATION_CHARACTERS`, lockstep check 12). */
const SATURATION_CHARACTERS = ['tape', 'tube', 'clip'] as const

/** What both sides of a sound play, and what a voice change makes of a voice: names the desktop reads (slate's `CHANNEL_USES` and `VOICE_STYLES`, lockstep check 12). */
const CHANNEL_USES = ['left', 'right', 'mono', 'swap'] as const

const VOICE_STYLES = ['robot', 'whisper'] as const

/** An effect list as the desktop stores it (`slate/src/shared/audioEffects.ts`); agents read how to write one from slates_get_timeline's lists: ['effects'], its one home. */
export const audioEffectList = z
  .array(
    z
      .object({
        id: z.string().max(64).optional().describe('Kept when sent back; a new effect gets one.'),
        type: z.enum(['volume', 'eq', 'denoise', 'voice_enhance', 'compressor', 'limiter', 'de_esser', 'pan', 'reverb', 'delay', 'gate', 'saturation', 'dehum', 'multiband', 'pitch', 'voice_change', 'channels']).describe("volume: gainDb -60 (silent) to 12. eq: bands, one for each fault you hear, up to 24; read it first, then changeBands and removeBands. A bell or shelf with a range moves only while its own part of the sound is over threshold, for a boom or a harsh note that comes and goes: start near range -6, threshold -32. denoise: pushes the noise between words down (amount 0 to 1, floorDb -48 to -12); noise under the words is slates_isolate_voice. voice_enhance (Voice tone): EQ and levelling for a voice (amount 0 to 1). compressor: turns loud parts down (threshold -60 to 0 dB, ratio 1 to 20, attack and release in seconds, knee 0 to 40 dB, makeupDb 0 to 24). limiter: no peak passes ceilingDb (-12 to 0); driveDb -18 to 24, over 0 makes it louder, under 0 turns a hot mix down; release in seconds. de_esser: softens a harsh s (frequency 3000 to 11000 Hz, amount 0 to 1, threshold -45 to 0 dB). pan: pan -1 left to 1 right. reverb: puts the sound in a space (space room, chamber, hall, plate or cavern, decay 0.2 to 10 s, preDelay 0 to 0.25 s, tone 1000 to 20000 Hz, lowCut 20 to 1000 Hz, width 0 to 1, mix 0 to 1; keys on preDelay, lowCut and mix only): room at mix 0.1 to 0.15 seats a dry AI voice in its scene, hall at 0.25 suits music. delay: repeats it (time 0.001 to 2 s, feedback 0 to 0.95, tone 500 to 20000 Hz, lowCut 20 to 1000 Hz, spread 0 to 1 bounces left and right, mix 0 to 1): a slap is time 0.09 with feedback 0.05, and 60 / BPM repeats on each beat. Both ring on past the clip; mix 1 is the echo alone. gate: rarely right, and never for noise in a voice, which is slates_isolate_voice; a new one says why in gateFor. It shuts on what is under threshold (-80 to 0 dB; range 0 to 80 dB down, 12 to 20 on a voice; attack 0.0005 to 0.1 s, hold 0.01 to 1 s, release 0.01 to 2 s). saturation: warmth and grit (drive 0 to 30 dB, character tape, tube or clip, tone 1000 to 20000 Hz, mix 0 to 1): tube at drive 6 to 10 fills out a thin voice. dehum: takes out mains buzz (mains 50 or 60 Hz, strength 0 to 1, harmonics 1 to 10); slates_auto_calibrate_effect sets it. multiband: compresses 3 or 4 parts of the sound apart (bands 3 or 4; crossover1 to crossover3, 40 to 16000 Hz; for band1, the lowest, to band4: '<band>.threshold' -60 to 0 dB, '<band>.ratio' 1 to 20, '<band>.attack' 0.001 to 0.25 s, '<band>.release' 0.02 to 1 s, '<band>.gain' -24 to 12 dB): ratios 1.5 to 3 for a finished mix or an uneven voice. pitch: higher or lower at the same speed (semitones -24 to 24, cents -100 to 100, natural 1 for one voice, 0 for music, formant -12 to 12, lower for a bigger person). voice_change, for a character only (slates_apply_audio_preset has them ready-made): style robot or whisper, note 50 to 400 Hz for the robot, mix 0 to 1. channels: what both sides play (use left, right, mono or swap); slates_fix_sound_sides finds a sound in one ear. Order: dehum, denoise, gate, then the rest, saturation after any compressor. character, mains, harmonics and bands take no keys. pitch, voice_change and channels go on only when the person asks: the app has no button to add them, only to change or remove them."),
        bypass: z.boolean().optional(),
        params: z.record(z.union([z.number(), z.enum([...REVERB_SPACES, ...SATURATION_CHARACTERS, ...CHANNEL_USES, ...VOICE_STYLES])])).optional().describe("Fixed values by parameter name ('gainDb'), not for an eq. Numbers, but a reverb's space, a saturation's character, a channels' use and a voice_change's style, which are names."),
        keyframes: z.record(keyframeKeys.max(4000)).optional().describe('Keys by parameter name; a keyed parameter reads its keys instead of its fixed value.'),
        bands: z.array(eqBand).max(EQ_MAX_BANDS).optional().describe("The whole eq: a band left out is removed, [] empties it. slates_get_timeline with lists: ['eq'] has presets as band lists, including Less s, always and Voice EQ in newer Slates."),
        changeBands: z.array(eqBandEdit).min(1).max(EQ_MAX_BANDS).optional().describe("Edits to a saved eq, with the effect's id: a band's id changes only the fields named; no id adds a band. Fields as in bands. The rest stay as they are."),
        removeBands: z.array(z.string().min(1).max(64)).min(1).max(EQ_MAX_BANDS).optional().describe("Band ids to take out of a saved eq, with the effect's id."),
        duck: z.record(z.unknown()).optional().describe('Kept by Slates: send it back as read.'),
        leveler: z.record(z.unknown()).optional().describe('Kept by Slates: send it back as read.'),
        gateFor: z.enum(['mic_bleed', 'hits', 'asked']).optional().describe("A new gate only, and not saved. mic_bleed: two people on two mics, each heard faintly in the other's. hits: drums, claps or sound effects that ring or hiss between hits. asked: the person asked for a gate by name."),
      })
      .strict()
      .refine((e) => e.type === 'eq' || !(e.bands || e.changeBands || e.removeBands), { message: 'only an eq takes bands, changeBands or removeBands' })
      .refine((e) => !(e.changeBands || e.removeBands) || (e.id && !e.bands), { message: "changeBands and removeBands need the eq's own id, and no bands beside them" })
      // Eric, 2026-12-24: a gate is never how a voice is isolated, so an agent names one of its few right uses.
      .refine((e) => e.type !== 'gate' || e.id || e.gateFor, { message: 'a gate does not clean a voice: for noise behind or between words use slates_isolate_voice. If a gate is right, say why in gateFor: mic_bleed, hits or asked', path: ['gateFor'] })
      .transform(({ gateFor: _why, ...effect }) => effect)
  )
  .max(16)

export const CHARACTER_VOICES = 'robot, whisper and the other character voices'

export const SOUND_SIDES = 'putting a one-sided sound on both sides'

export const AUDIO_TONE = 'the gate, saturation and the hum remover'

export const maskShapeInput = z.object({
  kind: z.enum(['rect', 'ellipse']),
  x: z.number().min(0).max(1).describe('Centre, 0 left to 1 right.'),
  y: z.number().min(0).max(1).describe('Centre, 0 top to 1 bottom.'),
  w: z.number().min(0.01).max(2).describe("Width as a fraction of the picture's."),
  h: z.number().min(0.01).max(2).describe("Height as a fraction of the picture's."),
  rotation: z.number().min(-180).max(180).optional().describe('Degrees clockwise.'),
  feather: z.number().min(0).max(1).optional().describe('0 crisp to 1 soft.'),
  invert: z.boolean().optional().describe('Draw what is outside the shape instead.'),
}).strict()

/** A clip's grade (slate's `src/shared/grade/clipGrade.ts`): the camera, the wheels, the curves and changes to one part. */
const rgbInput = (min: number, max: number) => z.tuple([z.number().min(min).max(max), z.number().min(min).max(max), z.number().min(min).max(max)]).optional()

const curveInput = (least: number, yMin: number) => z.array(z.tuple([z.number().min(0).max(1), z.number().min(yMin).max(1)])).min(least).max(16).optional()

const keyRangeInput = z.object({ low: z.number().min(0).max(1), high: z.number().min(0).max(1), soft: z.number().min(0).max(1).optional() }).strict().optional()

export const clipGradeInput = z.object({
  input: z.enum([...CAMERA_INPUT_IDS, 'lut']).optional().describe("What the camera wrote the file in. lut converts it with the camera maker's own file, inputLutPath, for a curve not listed (DJI D-Log M among them)."),
  inputLutPath: localFile('inputLutPath', ['cube']).optional().describe('With input lut: the .cube, by its absolute path.'),
  tone: z.enum(GRADE_TONES).optional().describe('How the light is brought to a normal screen, with an input that is not lut. Default soft.'),
  off: z.boolean().optional().describe('True shows the clip with only its camera conversion; the grade is kept.'),
  strength: z.number().min(0).max(1).optional().describe('Fades the wheels, curves and parts together. Default 1.'),
  wheels: z.object({ lift: rgbInput(-1, 1), gamma: rgbInput(0.1, 10), gain: rgbInput(0, 4), offset: rgbInput(-1, 1) }).strict().optional()
    .describe('Each [red, green, blue]. lift (the darks) and offset (everything) are neutral at 0, gamma (the middle) and gain (the brights) at 1. Keep them small: 0.02 on one channel is seen, 0.1 is a strong look.'),
  logWheels: z.object({
    shadow: rgbInput(-0.3, 0.3), midtone: rgbInput(-0.3, 0.3), highlight: rgbInput(-0.3, 0.3),
    low: z.number().min(0).max(1).optional(), high: z.number().min(0).max(1).optional(),
  }).strict().optional().describe('Each wheel [red, green, blue], neutral 0, on its own part of the brightness only: shadows end at low (0.33), highlights begin at high (0.66).'),
  curves: z.object({ master: curveInput(2, 0), red: curveInput(2, 0), green: curveInput(2, 0), blue: curveInput(2, 0) }).strict().optional()
    .describe('Points [x, y] from 0 to 1, no two closer than 1/256 in x.'),
  hueCurves: z.object({ hue: curveInput(1, -1), saturation: curveInput(1, -1), luma: curveInput(1, -1), lumaSaturation: curveInput(1, -1) }).strict().optional()
    .describe('What each colour turns into, how strong and how bright it is: points [x, y], x the hue (0 red, 0.333 green, 0.667 blue; the brightness for lumaSaturation), y -1 to 1, 0 no change.'),
  parts: z.array(z.object({
    name: z.string().max(60).optional(),
    off: z.boolean().optional(),
    key: z.object({ hue: keyRangeInput, saturation: keyRangeInput, luma: keyRangeInput }).strict().optional().describe('The colours it changes, each range 0 to 1. A hue range may wrap: low 0.9, high 0.1 is the reds.'),
    shape: maskShapeInput.optional(),
    maskId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).optional().describe("One of the clip's own media's subject masks."),
    invert: z.boolean().optional().describe('Change everything but the part.'),
    exposure: z.number().min(-4).max(4).optional(),
    contrast: z.number().min(-1).max(1).optional(),
    temperature: z.number().min(-1).max(1).optional(),
    tint: z.number().min(-1).max(1).optional(),
    saturation: z.number().min(0).max(2).optional(),
    hue: z.number().min(-1).max(1).optional().describe('Turns the colours, up to 60 degrees either way.'),
  }).strict().refine((part) => part.key || part.shape || part.maskId, { message: 'A part needs a key, a shape or a maskId: which part of the picture it changes' }))
    .max(3).optional().describe('Up to 3 changes to one colour, one area or one person only, each found by key, shape or maskId; several at once meet where all of them do.'),
}).strict()

export const PRO_AUDIO = 'voice isolation, the compressor, limiter, de-esser and stereo pan'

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

export const clipMatteInput = z.union([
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

const PANEL_HEX = z.string().regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/).optional()

/** A clip's panel (slate's `src/shared/clipPanel.ts`): lengths in fractions of the frame's height. */
export const clipPanel = z.object({
  radius: z.number().min(0).max(0.5).optional().describe('Corner radius.'),
  shadow: z.object({
    x: z.number().min(-0.5).max(0.5).optional().describe('Offset right; default 0.'),
    y: z.number().min(-0.5).max(0.5).optional().describe('Offset down; default 0.02.'),
    blur: z.number().min(0).max(0.25).optional().describe('Softness; default 0.04.'),
    opacity: z.number().min(0).max(1).optional().describe('Default 0.5.'),
    color: PANEL_HEX.describe('#rrggbb; default black.'),
    shape: z.union([z.boolean(), z.literal('auto')]).optional().describe("What casts it. auto, the default for a new shadow: the picture's own shape where some of it is cut out or see-through, else its rectangle; null goes back to it. true: always its shape. false: always the rectangle."),
  }).strict().optional().describe('Present is on: {} is the default shadow.'),
  border: z.object({
    width: z.number().min(0).max(0.05).optional().describe('Drawn inside the edge; default 0.002.'),
    opacity: z.number().min(0).max(1).optional().describe('Default 0.35.'),
    color: PANEL_HEX.describe('#rrggbb; default white.'),
  }).strict().optional().describe('Present is on: {} is the default border.'),
  outline: z.object({
    width: z.number().min(0).max(0.05).optional().describe('Default 0.004.'),
    opacity: z.number().min(0).max(1).optional().describe('Default 1.'),
    color: PANEL_HEX.describe('#rrggbb; default white.'),
  }).strict().optional().describe("A line round the picture's own shape: a cut-out person, a logo, a title. Present is on."),
  glow: z.object({
    size: z.number().min(0).max(0.25).optional().describe('How far it reaches; default 0.04.'),
    opacity: z.number().min(0).max(1).optional().describe('Default 0.8.'),
    color: PANEL_HEX.describe('#rrggbb; default white.'),
    inside: z.boolean().optional().describe('true: shines in from the edge, over the picture.'),
  }).strict().optional().describe("Light round the edge of a cut-out, a logo or a title. On a picture that fills the frame it shows nothing without inside. Present is on."),
  hide: z.object({
    pixelate: z.number().min(0).max(1).optional().describe("Use this one, at 0.5: at 0.25 eyes and mouth still show. Block size; 1 is 15% of the frame's height."),
    cover: hideCoverInput.optional().describe('Only this part; absent, the whole picture. A face: { maskId } of a slates_mask_subject mask made from a box on the face alone, brow to chin. A plate, a screen, a name: { shape } a little larger than it, with the trackId that follows it. Sent alone it keeps the amount. For a second thing leave this and send also: another thing here is refused, as the first would show.'),
    also: z.array(hideCoverInput).max(7).optional().describe('Send the full list of extra areas, each like cover. Keys move only cover, so keep a keyed box first and add new boxes here.'),
    blur: z.number().min(0).max(1).optional().describe('Soft instead of blocks: a face still reads as the person.'),
  }).strict().optional().describe("Hides a face, a plate or the whole picture: pixelate 0.5 with cover, and also for more; 0 or absent hides nothing. Where its track or mask has lost the thing, the whole picture is hidden: slates_get_timeline says when (hideLost) and how to mend it."),
  sharpen: z.number().min(0).max(1).optional().describe('Crisper edges, for soft footage; 0 is off. The app has no button to add it: put it on when the person asks.'),
  split: z.object({
    amount: z.number().min(0).max(0.05).optional(),
    angle: z.number().min(-180).max(180).optional().describe('The way red goes, degrees clockwise from left; default 0.'),
  }).strict().optional().describe('Red and blue pulled apart. Held: 0.005. One hit: 0.02, gone in seven frames. Held at 0.02 every face doubles. Only when the person asks.'),
}).strict()

// One reverb or delay many tracks play into (slate's src/shared/sends.ts; the most a timeline holds, lockstep check 12).
export const SHARED_EFFECTS = 'shared effects'

export const SHARED_EFFECTS_MAX = 8

export const sharedEffectsInput = z.array(z.object({
  id: z.string().max(64).optional().describe('Send it back to change one; a new one gets its own.'),
  name: z.string().max(60).optional(),
  volume: z.number().min(0).max(4).optional().describe('Its level into the mix, linear gain. Default 1.'),
  muted: z.boolean().optional(),
  effects: outlined(audioEffectList).nullable().optional().describe('The same list as effects above.'),
}).strict()).max(SHARED_EFFECTS_MAX)

// ── Export ──────────────────────────────────────────────────────

export async function exportTimelineTarget(
  desktop: SlatesDesktopClient, { projectId, timelineId }: { projectId?: string; timelineId?: string },
): Promise<{ projectId: string } | { timelineId: string }> {
  if (projectId && timelineId) {
    const { timeline } = await desktop.get<{ timeline?: { id: string } }>('/agent/timeline', { projectId, timelineId })
    if (timeline?.id !== timelineId) throw new Error('That timeline does not belong to the project you named.')
  }
  if (timelineId) return { timelineId }
  if (projectId) return { projectId }
  throw new Error('Pass projectId or timelineId.')
}

/** A clip's look (slate's `src/shared/clipLook.ts`): blend, grain, colour, exposure, the grade and a LUT. */
const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'soft-light', 'add', 'darken', 'lighten', 'difference', 'hard-light', 'color-dodge', 'color-burn', 'luminosity', 'color'] as const

/** The blends every desktop with a clip's look has; the rest came with the picture effects. */
const FIRST_BLENDS: readonly string[] = BLEND_MODES.slice(0, 5)

export const newerBlend = (look: { blend?: string | null } | null | undefined): boolean => !!look?.blend && !FIRST_BLENDS.includes(look.blend)

const GRADE_DESCRIBE = '-1 to 1; 0 is as shot.'

export const clipLookInput = z.object({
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

export const PICTURE_EFFECTS = 'outline, glow, hiding a face, sharpen, colour split, masks that move and the newer blends'

export const MOTION_EFFECTS = 'motion blur and camera shake'

export const RETIMING_AND_HEADLESS = 'smooth slow motion and background export'

import { getModelCapability } from '../prompts/model-capabilities.js'
import { type Clarification, type ParamUse, refuseDropped } from './image-keys.js'

// Declared HERE, above every op, because `slates_estimate_generation_cost`
// renders them into its `duration` description at MODULE LOAD — a const
// declared below the first schema that reads it is a temporal-dead-zone
// crash, not a lint nit (the same rule the VIDEO_MODELS block states).
/**
 * Per-surface bounds and defaults.
 *
 * 🚨 THESE FOUR NUMBERS PER SURFACE LIVE IN THREE REPOS. A change is a
 * three-site edit, every time:
 *   1. HERE (`audioCostKey`, the agent's pre-flight quote)
 *   2. `slate/src/shared/pricing.ts` → MODEL_REGISTRY `audio.durationSeconds`
 *      (min/max/default), read by `clampAudioDuration` + `audioCreditKey`
 *   3. `slates-api/src/lib/audio-keys.ts` → the server's fail-closed bounds
 * `slates-api/scripts/pricing-consistency-check.mjs` §4 asserts 1 and 2 agree
 * at EVERY value including out-of-range ones; the gate check covers 3.
 *
 * The MINs used to be missing here, and the clamp floor was a hardcoded 1. That
 * made `slates_estimate_generation_cost({model:'seed-audio', duration:2})`
 * quote a real `seed-audio-2s` price for a generation the desktop would bill as
 * 3s and the proxy would REJECT outright. Same for an omitted duration, which
 * quoted `seed-audio-1s` against the desktop's `seed-audio-15s`.
 */
export const SEED_AUDIO_MIN_SECONDS = 3

export const SEED_AUDIO_MAX_SECONDS = 120

export const SEED_AUDIO_DEFAULT_SECONDS = 15

export const ELEVEN_SFX_MIN_SECONDS = 1

export const ELEVEN_SFX_MAX_SECONDS = 22

export const ELEVEN_SFX_DEFAULT_SECONDS = 4

// ── The TTS character bucket ────────────────────────────────────────────────
//
// TTS is the ONE audio surface that does not bill per second: speech length
// falls out of the text, so there is no duration to charge for. It bills on a
// bucket of CHARACTERS instead, and the bucket exists because of the minimum
// billable floor rather than for tidiness.
//
// At $25/M characters (Inworld On-Demand, read 2026-09-28) and a 1.5× markup,
// a 200-character line is $0.0075 of basis — under `MIN_AUDIO_BILLABLE_DOLLARS`
// ($0.01), so it bills the floor. The floor stops biting at 267 characters, so
// the 250 bucket is floor-bound. A narrower bucket would put several buckets on
// the one floor price, and the displayed rate would stop tracking cost; a much
// WIDER one over-bills the short lines this feature is mostly for. 250 splits
// that difference and divides 2,000 exactly, giving eight buckets and no ragged
// last one.
//
// 🚨 THE CAP IS READ FROM THE CAPABILITY SSOT, NEVER TYPED. 2,000 is the
// vendor's MEASURED limit (the API rejects 2,001 by name), and this module
// already imports MODEL_CAPABILITIES — so typing the number here would be a
// second copy of a fact one file away, which is exactly what that SSOT exists
// to delete. `getModelCapability` throws nothing on a miss, so the `??` would
// hide a renamed model: assert instead, at module load, where it fails the
// build rather than shipping a bucket ceiling of `undefined`.
export const TTS_MODEL = 'seed-tts-3' as const

export const TTS_MODELS = ['seed-tts-3', 'inworld-tts-2'] as const

export type TtsModel = (typeof TTS_MODELS)[number]

export function isTtsModel(model: string): model is TtsModel {
  return (TTS_MODELS as readonly string[]).includes(model)
}

export const TTS_BUCKET_CHARS = 250

export function ttsMaxCharactersFor(model: TtsModel = TTS_MODEL): number {
  const max = getModelCapability(model)?.maxCharacters
  if (!max) throw new Error(`MODEL_CAPABILITIES['${model}'] must declare maxCharacters`)
  return max
}

export const TTS_MAX_CHARACTERS = ttsMaxCharactersFor(TTS_MODEL)

export const TTS_BUCKET_COUNT = TTS_MAX_CHARACTERS / TTS_BUCKET_CHARS

 // 40 (seed-tts-3)
/** The default TTS seat's cloning spec — reference-clip bounds and rate — read from the SSOT. */
export const TTS_VOICE_CLONE = (() => {
  const spec = getModelCapability(TTS_MODEL)?.voiceClone
  if (!spec) throw new Error(`MODEL_CAPABILITIES['${TTS_MODEL}'] must declare voiceClone`)
  return spec
})()

export const INWORLD_VOICE_CLONE = (() => {
  const spec = getModelCapability('inworld-tts-2')?.voiceClone
  if (!spec || !spec.designPromptChars) throw new Error("MODEL_CAPABILITIES['inworld-tts-2'] must declare voiceClone with designPromptChars")
  return spec
})()

/** The audio options only some models read, as the desktop's `buildAudioRequest` sends them. `scripts/shot-voice-check.mjs` proves every row refuses. */
export function droppedAudioParams(
  model: AudioModel,
  input: {
    voiceId?: string; voiceReferenceAssetId?: string; voiceDescription?: string; voiceInstruction?: string
    speed?: number; volume?: number; pitch?: number; loop?: boolean; promptInfluence?: number
    audioReferenceAssetIds?: string[]; imageReferenceAssetId?: string
  }
): Clarification | null {
  const row = (param: string, set: boolean, models: readonly string[], instead = ''): ParamUse => ({
    param, set, consumed: models.includes(model),
    why: `${model} does not read it; ${models.join(' and ')} ${models.length === 1 ? 'does' : 'do'}.${instead && ` ${instead}`}`,
  })
  const describeVoice = 'Describe the voice in the prompt instead, or pick a voice model.'
  return refuseDropped([
    row('voiceId', !!input.voiceId, TTS_MODELS, describeVoice),
    row('voiceReferenceAssetId', !!input.voiceReferenceAssetId, TTS_MODELS, describeVoice),
    row('voiceDescription', !!input.voiceDescription, TTS_MODELS, describeVoice),
    row('voiceInstruction', !!input.voiceInstruction?.trim(), ['seed-tts-3'], isTtsModel(model) ? 'Pick a voice that already sounds that way, or use seed-tts-3.' : 'Say it in the prompt instead.'),
    row('speed', input.speed !== undefined && input.speed !== 1, ['seed-audio-1.5']),
    row('volume', input.volume !== undefined && input.volume !== 1, ['seed-audio-1.5', 'seed-tts-3'], "Set the clip's level on the timeline instead."),
    row('pitch', input.pitch !== undefined && input.pitch !== 0, ['seed-audio-1.5', 'seed-tts-3']),
    row('loop', input.loop === true, ['eleven-sfx']),
    row('promptInfluence', input.promptInfluence !== undefined, ['eleven-sfx']),
    row('audioReferenceAssetIds', (input.audioReferenceAssetIds?.length ?? 0) > 0, ['seed-audio-1.5']),
    row('imageReferenceAssetId', !!input.imageReferenceAssetId, ['seed-audio-1.5']),
  ])
}

// ── Audio ───────────────────────────────────────────────────────

// Exported: the exact `model` ids slates_generate_audio accepts — consumed
// by the desktop Studio Agent system prompt (SSOT; never restate these ids
// in prose that can drift). Mirrors VIDEO_MODELS for the third media type.
export const AUDIO_MODELS = ['seed-audio-1.5', 'eleven-sfx', 'seed-tts-3', 'inworld-tts-2'] as const

export type AudioModel = (typeof AUDIO_MODELS)[number]

/**
 * Byte-for-byte the desktop's `clampAudioDuration` in slate/src/shared/pricing.ts,
 * INCLUDING the non-finite arm — that one matters: `Math.max(min, NaN)` is NaN,
 * so without it a NaN duration produces the key `seed-audio-NaNs` here while the
 * desktop quotes the default. Divergence at a value neither side can bill is
 * still divergence; the checker sweeps for it.
 */
export function clampAudioSeconds(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.ceil(value)))
}

// Exported for scripts/pricing-consistency-check.mjs (slates-api repo), which
// asserts this builder byte-matches the desktop's audioCreditKey().
//
// Seed Audio has NO duration parameter — length is driven by the prompt text.
// We bill the REQUESTED duration (shape B, locked 2026-07-31): the desktop
// injects "... N seconds" into the prompt and bills seed-audio-{N}s, so
// display == billing with no amendment to the pricing law. The server probes
// the returned audio.duration afterwards and logs SEED AUDIO BILLING DRIFT.
/**
 * Characters → the billed bucket, byte-identical to the desktop's
 * `clampTtsCharacters`. Rounds UP to the next 250 and clamps to [250, 2000].
 *
 * The non-finite arm matters for the same reason it does on the duration side:
 * `Math.ceil(NaN)` is NaN, which would build the key `inworld-tts-2-NaNc` here
 * while the desktop quotes the first bucket. Divergence at a value neither side
 * can bill is still divergence.
 */
function clampTtsCharacters(value: number | undefined, model: TtsModel = TTS_MODEL): number {
  if (value == null || !Number.isFinite(value)) return TTS_BUCKET_CHARS
  const maxBuckets = ttsMaxCharactersFor(model) / TTS_BUCKET_CHARS
  const buckets = Math.ceil(value / TTS_BUCKET_CHARS)
  return Math.min(maxBuckets, Math.max(1, buckets)) * TTS_BUCKET_CHARS
}

export function audioCostKey(input: {
  model: AudioModel
  /** seed-audio-1.5 + eleven-sfx: the REQUESTED duration in seconds (ceiled). */
  durationSeconds?: number
  /** seed-tts-3 + inworld-tts-2 ONLY: the character count of the text being spoken. */
  characters?: number
  /** seed-tts-3 ONLY: cloned voice take ('activate' = first synthesis + one-time slot fee, 'reuse' = repeat take). */
  cloneMode?: 'activate' | 'reuse'
}): string {
  if (input.model === 'seed-audio-1.5') {
    // `?? default` before the clamp, not `?? 0` — the desktop resolves a missing
    // duration to the registry DEFAULT, and a quote that doesn't match what the
    // desktop would bill is the whole bug class this mirrors away.
    const secs = clampAudioSeconds(
      input.durationSeconds ?? SEED_AUDIO_DEFAULT_SECONDS,
      SEED_AUDIO_MIN_SECONDS,
      SEED_AUDIO_MAX_SECONDS,
      SEED_AUDIO_DEFAULT_SECONDS
    )
    return `seed-audio-1.5-${secs}s`
  }
  if (input.model === 'eleven-sfx') {
    const secs = clampAudioSeconds(
      input.durationSeconds ?? ELEVEN_SFX_DEFAULT_SECONDS,
      ELEVEN_SFX_MIN_SECONDS,
      ELEVEN_SFX_MAX_SECONDS,
      ELEVEN_SFX_DEFAULT_SECONDS
    )
    return `eleven-sfx-${secs}s`
  }
  if (input.model === 'seed-tts-3') {
    const chars = clampTtsCharacters(input.characters, 'seed-tts-3')
    if (input.cloneMode === 'activate') return `seed-tts-3-clone-activate-${chars}c`
    if (input.cloneMode === 'reuse') return `seed-tts-3-clone-${chars}c`
    return `seed-tts-3-${chars}c`
  }
  if (input.model === 'inworld-tts-2') {
    // `c` for characters, so the key can never be mistaken for a seconds key by
    // the `-\d+s$` tests the proxy and the desktop both run.
    return `inworld-tts-2-${clampTtsCharacters(input.characters, 'inworld-tts-2')}c`
  }
  throw new Error(`Unknown audio model: ${input.model}`)
}

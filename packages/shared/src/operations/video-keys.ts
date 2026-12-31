import { AGENT_ROUTE_PROVIDER, aspectRatioUnion, checkReferenceSeconds, checkVideoParams, checkVideoResolution, defaultVideoResolutionFor, describeDurations, durationBounds, getModelCapability, happyWanCostKey, MINIMAX_MAX_REFERENCE, minimaxMaxReferenceTokens, MODEL_CAPABILITIES, seedanceBilledInputSeconds, supportsFinishableDraft, type VideoResolution, videoResolutionUnion } from '../prompts/model-capabilities.js'
import { defaultModelFor } from '../prompts/model-facts.js'
import { type Clarification, refuseDropped } from './image-keys.js'

// ── Video model vocabulary ──────────────────────────────────────
//
// Declared HERE, above every op, because both `slates_estimate_generation_cost`
// and `slates_generate_video` build their Zod schemas from it at module load —
// and a schema is evaluated in source order, so a list declared below the first
// op that reads it is a temporal-dead-zone crash, not a lint nit.

// Exported: the exact `model` ids slates_generate_video accepts — consumed
// by the desktop Studio Agent system prompt (SSOT; never restate these ids
// in prose that can drift).
export const VIDEO_MODELS = [
  'seedance-2',
  // Seedance 2.5 (the default until HappyWan, 2026-12-28): 30s takes, 30
  // image references, audio-only references, up to 1080p (2026-08-24). 2.0 stays
  // beside it as the 4K seat, cheaper at every shared tier. 2.5's EDIT row is
  // not here; edit models live on slates_edit_video, same as the Omni Flash ones.
  'seedance-2.5',
  'seedance-2.6',
  'seedance-2.6-flash',
  // Kling 4.5 Preview (2026-12-21, replaces Kling 3.0 & 4.0): 3-45s takes at
  // 480p Draft Mode (convertible to 1080p within its live expiry window) or
  // 1080p direct, sound always on, start/end/both boundary frames OR up to 9
  // reference images (2026-12-25), which do not move the price.
  'kling-v4.5',
  // Gemini Omni Flash 1.2 (2026-11-10), fal's `google/gemini-omni-flash/v1.2/*`.
  // It replaced 1.1 (`omni-flash`, in RETIRED_MODELS) seat for seat; a desktop
  // without `video-models-v2` gets the 1.1 seat (`desktopModelId`).
  'omni-flash-1-2',
  // HappyWan (Alibaba, replaced Wan 3.0 on 2026-12-07): 2-45s at 480p-4K,
  // sound on or off, first/last frame OR references (50 images, 10 videos, 10
  // audio clips). Reference video seconds bill on top of output seconds (`-vref-`).
  'happywan',
  // Muse Video 2 (added 2026-12-17): one seat that routes t2v / i2v / r2v / v2v
  // by its inputs, sound always on, references cited as @Image1 / @Video1 /
  // @Audio1. Reference video seconds bill on top of output seconds (`-v2v-`).
  'muse-video-2',
  // MAGI-2 (added 2026-11-26): 4-30s at 1080p only, sound on or off, start and
  // end frames OR references (10 images, 5 videos, 5 audio clips). One price per
  // output second: references and sound do not move it.
  'magi-2',
  // MiniMax H3, three seats in one family. Base H3 (2026-08-27) is the
  // AUTHORED-AUDIO seat — three directable sound layers in one pass, declared
  // reference relationships, 480p to 4K. H3 Max (2026-08-27) is fal's
  // self-hosted post-train: faster, 480p to a 1080p refinement, the same
  // omni-reference set, and dearer than base H3 at the tier they share. H3 Max
  // Turbo (2026-09-29) is a second fal post-train at half Max's rate, with NO
  // reference endpoint.
  //
  // NEVER PREFIX-MATCH: 'minimax-h3-max-turbo' starts with 'minimax-h3-max',
  // which starts with 'minimax-h3'. Every branch keyed on these ids matches
  // EXACTLY; a prefix test bills one row at another's rates and offers it a
  // ladder it cannot render.
  'minimax-h3',
  'minimax-h3-max',
  'minimax-h3-max-turbo',
] as const

export type VideoModel = (typeof VIDEO_MODELS)[number]

/** The default video seat, READ from `tier`: where the previs advisories send a clip. */
export const DEFAULT_VIDEO_MODEL = defaultModelFor('video') as VideoModel

// ── Capability-derived param vocabulary + guard ─────────────────
//
// 🚨 EVERYTHING BELOW IS GENERATED FROM `MODEL_CAPABILITIES`. Not one aspect
// ratio, resolution or duration is typed into this file any more, and none may
// be again. The enums are the UNION of what the video models accept (so the
// JSON schema still advertises the legal universe to the LLM) and
// `assertVideoCapabilities` does the PER-MODEL narrowing.

/** Union of the ratios every video model accepts on the agent's route. */
export const VIDEO_ASPECT_RATIOS = aspectRatioUnion(VIDEO_MODELS, AGENT_ROUTE_PROVIDER)

/** Union of the resolutions every video model renders at. */
export const VIDEO_RESOLUTIONS = videoResolutionUnion(VIDEO_MODELS)

/** Widest legal duration window across every video model. */
export const VIDEO_DURATION_BOUNDS = durationBounds(VIDEO_MODELS)

/** Omni Flash's combined reference-image cap, read from the SSOT (6 on 1.2). */
export const omniFlashRefCap = getModelCapability('omni-flash-1-2')?.maxIngredientImages ?? 0

/** Omni Flash's per-clip reference-video ceiling in seconds, read from the SSOT. */
export const omniFlashRefClipMax = getModelCapability('omni-flash-1-2')?.referenceVideoDuration?.max ?? 0

/** Every resolution token any video model speaks, for the forgiving cost-key
 *  parser. Derived, so 768p and 2k arrived with the models rather than with a
 *  later bug report. */
const VIDEO_RESOLUTION_VOCAB = VIDEO_RESOLUTIONS

// ── MiniMax H3: the reference-image surcharge, as a KEY DIMENSION ────────────
//
// fal charges $0.080 per reference image PAST THE FIRST FIVE on
// `minimax/h3/reference-to-video`, and nowhere else — not on image-to-video
// start/end frames (those are FL2VA inputs, not Ref2VA references), and not on
// image-to-video start/end frames on either row. The two rows charge DIFFERENT
// amounts per image — base $0.08 past five, Max $0.02 past four. Left unmodelled it inverts
// the margin: a 10s 768p clip earns $0.30 and four extra images cost $0.32.
//
// `/proxy/generate` resolves ONE key to ONE integer, so a surcharge has to live
// IN the key — exactly the shape Kling's `-audio` suffix uses. The bare key
// stays identical to every other model's; the suffix appears only when the
// option costs money.
//
// The rounding is EXACT and worth knowing before anyone changes the rate:
// $0.080 x 1.5 x 100 = 12 cents, and 12 is divisible by CENTS_PER_CREDIT (3),
// so every extra image is 4 credits at every resolution and every duration with
// zero drift. A rate that is not a multiple of 2 cents breaks that property.
export const MINIMAX_MODELS = new Set<string>(['minimax-h3', 'minimax-h3-max', 'minimax-h3-max-turbo'])

/** Reference images fal does not charge for. */
export const MINIMAX_FREE_REF_IMAGES = 5

/** Per-row free allowance. The Max row's is FOUR — fal prices its references by
 *  token (4,096 free) against the base row's per-image five, so this is a
 *  different unit, not a different number. Exact-id, never a prefix. */
export const MINIMAX_FREE_REF_IMAGES_BY_MODEL: Record<string, number> = {
  'minimax-h3': 5,
  'minimax-h3-max': 4,
}

/** K for the `-ref{K}` suffix: images past the free five, capped by the model's
 *  own declared ceiling. 0 for h3-max (no reference transport) and for anything
 *  that is not a MiniMax row. Mirrors refImageSurchargeCount() in
 *  slate/src/shared/pricing.ts. */
/** Reference IMAGES a generate_video call carries — the four free-reference
 *  arrays, combined, exactly as the desktop composer counts them. */
export function minimaxRefImageCount(input: {
  ingredientAssetIds?: string[]
  characterAssetIds?: string[]
  environmentAssetIds?: string[]
  styleAssetIds?: string[]
}): number {
  return (
    (input.ingredientAssetIds?.length ?? 0) +
    (input.characterAssetIds?.length ?? 0) +
    (input.environmentAssetIds?.length ?? 0) +
    (input.styleAssetIds?.length ?? 0)
  )
}

function minimaxRefSurchargeCount(model: string, referenceImages?: number): number {
  if (!MINIMAX_MODELS.has(model)) return 0
  const cap = getModelCapability(model)?.maxIngredientImages ?? 0
  const n = Math.floor(referenceImages ?? 0)
  if (!Number.isFinite(n) || n <= 0) return 0
  const free = MINIMAX_FREE_REF_IMAGES_BY_MODEL[model] ?? MINIMAX_FREE_REF_IMAGES
  return Math.max(0, Math.min(n, cap) - free)
}

/** The exact `model` ids `slates_edit_video` accepts. Edit rows are deliberately
 *  NOT in VIDEO_MODELS — they take a source clip, not frames. */
export const EDIT_VIDEO_MODELS = [
  'omni-flash-1-2-edit',
  'seedance-2.5-edit',
  // Muse Video 2 Edit and Continue: the output length is chosen (`sourceClip`),
  // and both bill input seconds plus output seconds.
  'muse-video-2-edit',
  'muse-video-2-continue',
] as const

export type EditVideoModel = (typeof EDIT_VIDEO_MODELS)[number]

// The op's default, matching MODEL_FACTS' edit tier default and slate routes.ts (/agent/generation/edit-video).
export const EDIT_VIDEO_DEFAULT: EditVideoModel = 'seedance-2.5-edit'

/** The edit engines that take character and style references (elements); the run refuses them on the rest. */
export const EDIT_VIDEO_ELEMENT_MODELS: readonly EditVideoModel[] = EDIT_VIDEO_MODELS.filter((m) => (getModelCapability(m)?.maxIngredientImages ?? 0) > 0)

export const EDIT_VIDEO_ELEMENT_CAP = Math.max(...EDIT_VIDEO_ELEMENT_MODELS.map((m) => getModelCapability(m)?.maxIngredientImages ?? 0))

export const EDIT_VIDEO_ELEMENTS_ONLY = `Only ${EDIT_VIDEO_ELEMENT_MODELS.join(', ')} take them; the other engines refuse them.`

/** Edit engines whose output length is chosen (`sourceClip`), and those that take reference audio. */
export const EDIT_VIDEO_CHOSEN_LENGTH: readonly EditVideoModel[] = EDIT_VIDEO_MODELS.filter((m) => getModelCapability(m)?.sourceClip)

export const EDIT_VIDEO_AUDIO_MODELS: readonly EditVideoModel[] = EDIT_VIDEO_MODELS.filter((m) => (getModelCapability(m)?.maxReferenceAudio ?? 0) > 0)

/** Source-clip windows, generated: the output follows the source on most engines, and is chosen on the `sourceClip` ones. */
export const EDIT_VIDEO_SOURCE_WINDOWS =
  `${describeDurations(EDIT_VIDEO_MODELS.filter((m) => !EDIT_VIDEO_CHOSEN_LENGTH.includes(m)))}; ` +
  EDIT_VIDEO_CHOSEN_LENGTH.map((m) => {
    const clip = getModelCapability(m)!.sourceClip!
    return `${m}: ${clip.max != null ? `${clip.min}-${clip.max}s` : `${clip.min}s or longer${clip.tailSeconds ? `, its last ${clip.tailSeconds}s sent and billed` : ''}`}`
  }).join('; ')

/**
 * Source-clip length an edit engine accepts, read from the SSOT.
 *
 * On an edit row the output length FOLLOWS the source clip, so the model's
 * declared duration window is exactly the legal clip window — Kling 3-15s,
 * Omni Flash 1.2 3-15s, Seedance 2.5 4-30s. These three pairs used to be typed
 * inline as `isSeedanceEdit ? 4 : 3` / `isSeedanceEdit ? 30 : isOmniFlashEdit ?
 * 10 : 15`, i.e. a fourth copy of registry data keyed on model-id comparisons.
 */
export function editClipBounds(model: string): { min: number; max: number } {
  const d = getModelCapability(model)?.duration
  if (!d) throw new Error(`editClipBounds: no duration capability for "${model}"`)
  return { min: d.min, max: d.max }
}

export const BATCH_DESCRIBE = 'magi-2 only: costs less, can take up to 24 hours, no start or end frame.'

/** Resolutions any edit engine exposes as a PARAM. Seedance's and Omni Flash's
 *  edit prices move with resolution; the Kling rows follow the source. */
export const EDIT_VIDEO_RESOLUTIONS = videoResolutionUnion(['seedance-2.5-edit', 'omni-flash-1-2-edit'])

// ── Assets ──────────────────────────────────────────────────────

export function extractDraftExpiresAt(asset: unknown): string | undefined {
  const row = asset as { settings?: { draftReceipt?: { expiresAt?: unknown } } } | null | undefined
  const expiresAt = row?.settings?.draftReceipt?.expiresAt
  return typeof expiresAt === 'string' && expiresAt.length > 0 && Number.isFinite(Date.parse(expiresAt))
    ? expiresAt
    : undefined
}

export const silentVideoModels = (): string => VIDEO_MODELS.filter((m) => getModelCapability(m)?.soundCanBeDisabled).join(' or ')

/** The video options only some models read, on generate, edit and a saved Shot. `scripts/video-op-guards-check.mjs` proves every row refuses. */
export function droppedVideoParams(
  model: string,
  input: { sound?: boolean; seedanceFace?: boolean; seedanceRealFace?: boolean }
): Clarification | null {
  const seedance = model.startsWith('seedance')
  const noFaceTier = `${model} has no Face setting: only the Seedance models do. Leave it out, or pick a Seedance model.`
  return refuseDropped([
    {
      param: 'sound',
      set: input.sound === false,
      consumed: getModelCapability(model)?.soundCanBeDisabled === true,
      why: `${model} always makes its own sound, so the clip would not come back silent. Leave sound out and mute the clip on the timeline, or pick ${silentVideoModels()}.`,
    },
    { param: 'seedanceFace', set: input.seedanceFace === true, consumed: seedance, why: noFaceTier },
    { param: 'seedanceRealFace', set: input.seedanceRealFace === true, consumed: seedance, why: noFaceTier },
  ])
}

// ── Generate video ──────────────────────────────────────────────
//
// VIDEO_MODELS and the capability-derived param vocabulary are declared near the
// top of this file: `slates_estimate_generation_cost`'s schema is evaluated at
// module load and reads them, so they have to initialise before it.


/**
 * Reject an illegal aspectRatio / videoResolution / duration BEFORE submit,
 * naming the legal set. Returns a `requires_clarification` payload or null.
 *
 * ⚠️ WHY THIS IS A RUN()-TIME GUARD AND NOT A SCHEMA `superRefine`. The op
 * accepts registry COST-KEY spellings as `model` ("seedance-2-1080p-8s") and
 * `resolveVideoModel()` unpacks them into base id + duration + resolution at
 * the top of `run()`. A schema-level refinement runs BEFORE that, so it would
 * see an unnormalised model id and a `duration` that is still undefined — it
 * would reject legal calls and wave illegal ones through. The check has to sit
 * after normalisation, which is here. It also lets the failure arrive as the
 * same teaching `requires_clarification` shape as every other gate in this op,
 * rather than a raw Zod error the agent has to guess its way out of.
 *
 * `promptMode` matters for any row that declares `duration.modeOverrides.ingredients`
 * (for an endpoint whose reference-to-video mode takes fewer durations than its
 * frame modes; no row sets one today). Free reference images
 * with no first/last frame IS ingredients mode.
 */
export function assertVideoCapabilities(input: {
  model: string
  aspectRatio?: string
  videoResolution?: string
  duration?: number
  firstFrameAssetId?: string
  lastFrameAssetId?: string
  ingredientAssetIds?: string[]
  characterAssetIds?: string[]
  environmentAssetIds?: string[]
  styleAssetIds?: string[]
  seedanceFace?: boolean
  seedanceRealFace?: boolean
}): { requires_clarification: true; missing: string[]; message: string } | null {
  // `checkVideoParams` is the verdict the desktop's composition check reads too
  // (the prompt bar, the agent route and the handlers), so the op and the app
  // refuse the same ratio, resolution, references-at-resolution and length.
  const refusal = checkVideoParams(input.model, {
    aspectRatio: input.aspectRatio,
    videoResolution: input.videoResolution,
    duration: input.duration,
    provider: AGENT_ROUTE_PROVIDER,
    firstFrame: !!input.firstFrameAssetId,
    lastFrame: !!input.lastFrameAssetId,
    referenceImages:
      (input.ingredientAssetIds?.length ?? 0) +
      (input.characterAssetIds?.length ?? 0) +
      (input.environmentAssetIds?.length ?? 0) +
      (input.styleAssetIds?.length ?? 0),
    face: seedanceFaceRoute(input),
  })
  return refusal
    ? { requires_clarification: true, missing: [refusal.field === 'references' ? 'videoResolution' : refusal.field], message: refusal.message }
    : null
}

/** Each reference video's length, from whichever shape the caller used: the
 *  per-clip list, plus the deprecated single value as one more clip. */
export function referenceVideoClips(input: { videoReferenceSecondsEach?: readonly number[]; videoReferenceSeconds?: number; videoRefSeconds?: number }): number[] {
  const single = input.videoReferenceSeconds ?? input.videoRefSeconds
  return [...(input.videoReferenceSecondsEach ?? []), ...(single ? [single] : [])]
}

/** The face route a request takes, as the shared checks read it. */
export function seedanceFaceRoute(input: { seedanceFace?: boolean; seedanceRealFace?: boolean }): boolean | 'real' {
  return input.seedanceRealFace ? 'real' : !!input.seedanceFace
}

/** The reference-seconds gate, on every model: `checkReferenceSeconds` is the
 *  verdict the desktop, its handlers and the server's key derivation reach for
 *  the same clips, so a set quoted here is never refused after confirm. */
export function referenceSecondsRefusal(model: string, clips: readonly number[], face: boolean | 'real'): { requires_clarification: true; missing: string[]; message: string } | null {
  const error = checkReferenceSeconds(model, 'video', clips, { face }).error
  return error
    ? { requires_clarification: true, missing: [], message: error.replace(/Trim (it|a clip) first\./, 'Trim $1 first with slates_trim_video.') }
    : null
}

// Exported for scripts/pricing-consistency-check.mjs (slates-api repo), which
// asserts this builder byte-matches the desktop's video credit key builders.
export function videoCostKey(input: {
  model: VideoModel
  duration: number
  /** Widened to the full union because the Zod enum is GENERATED from
   *  MODEL_CAPABILITIES; the runtime schema is the narrowing authority. */
  videoResolution?: VideoResolution
  sound?: boolean
  seedanceFace?: boolean
  seedanceRealFace?: boolean
  /** Each reference video's measured length. Seedance and Wan 3.0 bill the vref
   *  key on `billed` (each clip rounded up) plus the output; H3 Max prices
   *  `actual` seconds as tokens. The server re-derives both by probing. */
  videoReferenceSecondsEach?: readonly number[]
  /** DEPRECATED: one reference video's length, read as a single clip. */
  videoRefSeconds?: number
  /** MiniMax H3 base only: how many reference IMAGES the request carries. Past
   *  the fifth, fal charges per image, so it is a KEY DIMENSION — omit it on a
   *  reference-heavy call and the quote under-reports what the proxy bills
   *  (which it re-derives from the request itself). */
  referenceImages?: number
  audioRefSeconds?: number
  batch?: boolean
}): string {
  const refVideo = checkReferenceSeconds(input.model, 'video', referenceVideoClips(input))
  // EXACT-ID MAP, NEVER A PREFIX: 'minimax-h3-max' starts with 'minimax-h3'.
  // Mirrors minimaxCreditKey() in slate/src/shared/pricing.ts.
  if (MINIMAX_MODELS.has(input.model)) {
    const res = input.videoResolution ?? defaultVideoResolutionFor(input.model)
    if (input.model === 'minimax-h3-max') {
      const tokens = minimaxMaxReferenceTokens({ imagePixels: (input.referenceImages ?? 0) * MINIMAX_MAX_REFERENCE.normalizedImageEdge ** 2,
        videoSeconds: refVideo.actual, audioSeconds: input.audioRefSeconds ?? 0, resolution: res ?? '' })
      return `${input.model}-${res}-${input.duration}s${tokens ? `-rt${tokens}` : ''}`
    }
    const k = minimaxRefSurchargeCount(input.model, input.referenceImages)
    return `${input.model}-${res}-${input.duration}s${k > 0 ? `-ref${k}` : ''}`
  }
  if (input.model.startsWith('seedance')) {
    // Mirrors seedanceCreditKey() in slate/src/shared/pricing.ts (version × face
    // × vref × res × duration). AI-face route bills the `-face-` key (~45% over
    // faceless); consented real-person route bills the premium `-realface-` key
    // (fal partner endpoint). A reference video flips to `-vref-{res}-{T}s`,
    // T = in + out, or max(in, out) + out on the AI-face route.
    //
    // ⚠️ EVERY BOUND HERE IS VERSION-SCOPED. 2.5 runs through native 4K,
    // reaches 30s, and takes references to 30s combined — so its vref total
    // reaches 60, DOUBLE 2.0's ceiling of 30. Clamping a 2.5 quote at 30 would
    // quote a real key at a fraction of the real bill. The ladder itself lives in
    // MODEL_CAPABILITIES; only the per-version DEFAULT is stated below.
    const res = input.videoResolution ?? defaultVideoResolutionFor(input.model) ?? '720p'
    const unmade = checkVideoResolution(input.model, res, input.model, seedanceFaceRoute(input))
    if (unmade) throw new Error(unmade)
    const face = input.seedanceRealFace ? '-realface' : input.seedanceFace ? '-face' : ''
    if (refVideo.billed > 0) {
      // Each rail bills a short reference its own way: seedanceBilledInputSeconds.
      // Never clamped: a total past the last priced key is no price at all, and
      // `referenceSecondsRefusal` has already refused a set outside the row's bounds.
      const billedIn = seedanceBilledInputSeconds(input.model, seedanceFaceRoute(input), refVideo.billed, input.duration)
      return `${input.model}${face}-vref-${res}-${billedIn + input.duration}s`
    }
    return `${input.model}${face}-${res}-${input.duration}s`
  }
  if (input.model === 'kling-v4.5') {
    // Mirrors kling45CreditKey() in slate/src/shared/pricing.ts. Output seconds
    // at 480p (Draft Mode) or 1080p (Direct or Draft-to-Video Finish); sound is
    // always included.
    const res = input.videoResolution ?? defaultVideoResolutionFor(input.model)
    return `kling-v4.5-${res}-${input.duration}s`
  }
  if (input.model === 'omni-flash-1-2') {
    // Mirrors omniFlashCreditKey() in slate/src/shared/pricing.ts. Omni Flash
    // prices each output second by resolution, so the key carries it. Audio is
    // native and included, and references do not move fal's 1.2 listed price.
    // 1.1's `omni-flash-{res}-{N}s` and 1.0's `omni-flash-{N}s` keys stay
    // billable for the desktops released before each swap.
    const res = input.videoResolution ?? defaultVideoResolutionFor(input.model)
    return `omni-flash-1-2-${res}-${input.duration}s`
  }
  if (input.model === 'happywan') {
    // Mirrors wanCreditKey() in slate/src/shared/pricing.ts. Output seconds at
    // the chosen resolution. A reference video adds its own seconds ("billed in
    // addition to output duration", fal) and flips to `-vref-{res}-{T}s`,
    // T = in + out. Sound on or off, reference images and reference audio do
    // not move the price.
    const res = input.videoResolution ?? defaultVideoResolutionFor(input.model) ?? '720p'
    return happyWanCostKey(res, input.duration, refVideo.billed)
  }
  if (input.model === 'muse-video-2') {
    // Mirrors the desktop's Muse Video 2 credit key. One rate per second at its
    // one resolution: output seconds, or with reference video the measured input
    // total rounded once plus the output (`-v2v-`, fal: "per second of input
    // video processed (summed across inputs)"). Never clamped.
    return refVideo.billed > 0
      ? museVideo2CostKey('v2v', refVideo.billed + input.duration)
      : museVideo2CostKey('output', input.duration)
  }
  if (input.model === 'magi-2') {
    // Mirrors magiCreditKey() in slate/src/shared/pricing.ts. One resolution
    // and one rate per output second on every endpoint: references, sound and
    // frames do not move the price, so the key is the length, and Batch or not.
    return `magi-2-${input.batch ? 'batch-' : ''}1080p-${input.duration}s`
  }
  throw new Error(`Unknown video model: ${input.model}`)
}

// Omni Flash video-edit cost key — mirrors omniFlashCreditKey() in
// slate/src/shared/pricing.ts (must byte-match; checked by the slates-api
// pricing-consistency script). Duration is the CEILED source-clip length. The
// resolution is the output's, because Omni Flash prices edit seconds by it.
export function omniFlashEditCostKey(duration: number, videoResolution?: VideoResolution): string {
  const res = videoResolution ?? defaultVideoResolutionFor('omni-flash-1-2-edit')
  return `omni-flash-1-2-edit-${res}-${duration}s`
}

/**
 * Muse Video 2's three key families, one per fal billing shape (billing family
 * `muse-video-2`): `muse-video-2-{N}s` output seconds (t2v, i2v, r2v),
 * `muse-video-2-v2v-{N}s` input plus output seconds (a reference video, and the
 * edit seat), `muse-video-2-continue-{N}s` the sent tail of the source plus
 * output seconds. The regexes are disjoint: `\d+` never matches `v2v`.
 */
export type MuseVideo2KeyFamily = 'output' | 'v2v' | 'continue'

const MUSE_VIDEO_2_KEY_RE: Record<MuseVideo2KeyFamily, RegExp> = {
  output: /^muse-video-2-(\d+)s$/,
  v2v: /^muse-video-2-v2v-(\d+)s$/,
  continue: /^muse-video-2-continue-(\d+)s$/,
}

export function museVideo2CostKey(family: MuseVideo2KeyFamily, seconds: number): string {
  return family === 'output' ? `muse-video-2-${seconds}s` : `muse-video-2-${family}-${seconds}s`
}

/** The family and billed seconds a Muse Video 2 key names, or null for any
 *  other key or a length outside the family's window (output 4-30, input plus
 *  output 8-60, read from the rows). */
export function parseMuseVideo2CostKey(key: string): { family: MuseVideo2KeyFamily; seconds: number } | null {
  const out = MODEL_CAPABILITIES['muse-video-2'].duration!
  for (const family of Object.keys(MUSE_VIDEO_2_KEY_RE) as MuseVideo2KeyFamily[]) {
    const m = MUSE_VIDEO_2_KEY_RE[family].exec(key.trim().toLowerCase())
    if (!m) continue
    const seconds = Number(m[1])
    const tail = MODEL_CAPABILITIES['muse-video-2-continue'].sourceClip!
    const input = family === 'output' ? { min: 0, max: 0 }
      : family === 'continue' ? { min: tail.min, max: tail.tailSeconds! }
      : { min: MODEL_CAPABILITIES['muse-video-2'].referenceVideoDuration!.min, max: MODEL_CAPABILITIES['muse-video-2'].maxReferenceVideoSeconds! }
    return seconds >= out.min + input.min && seconds <= out.max + input.max ? { family, seconds } : null
  }
  return null
}

// Seedance 2.5 video-edit cost key — mirrors seedanceCreditKey() in
// slate/src/shared/pricing.ts for the edit row (must byte-match; checked by the
// slates-api pricing-consistency script). Unlike the Kling and Omni Flash edit
// keys this one carries a RESOLUTION and a FACE ROUTE, because Seedance's edit
// price moves with both. Duration is the CEILED source-clip length: the edit
// task type forces `duration: -1` on the wire, so the source clip is the only
// honest quote.
export function seedanceEditCostKey(input: {
  duration: number
  /** Widened to the full union because the Zod enum is GENERATED from
   *  MODEL_CAPABILITIES; the runtime schema is the narrowing authority. */
  videoResolution?: VideoResolution
  seedanceFace?: boolean
  seedanceRealFace?: boolean
}): string {
  const res = input.videoResolution ?? '720p'
  const face = input.seedanceRealFace ? '-realface' : input.seedanceFace ? '-face' : ''
  return `seedance-2.5-edit${face}-${res}-${input.duration}s`
}

/**
 * Forgiving model-id resolver. Agents routinely paste registry COST keys
 * ("kling-v3-standard-8s", "seedance-2-1080p-8s") into the `model` param —
 * an observed 15-turn error-retry spiral in a live session. Instead of
 * rejecting, extract the intent: base model + any duration / resolution /
 * audio the key encodes. Returns null only when nothing matches.
 */
export function resolveVideoModel(raw: string): {
  model: VideoModel
  duration?: number
  billedSeconds?: number
  videoResolution?: VideoResolution
  sound?: boolean
  seedanceFace?: boolean
  seedanceRealFace?: boolean
  referenceImages?: number
  batch?: boolean
} | null {
  let s = raw.trim().toLowerCase()
  const prime = /^happywan-vref-4k-(\d+)s-in(\d+)s$/.exec(s)
  // Its output and input seconds bill at two rates, so the key names both. The total marks it a reference key.
  if (prime) return { model: 'happywan', videoResolution: '4k', duration: Number(prime[1]), billedSeconds: Number(prime[1]) + Number(prime[2]) }
  const vref = /^happywan-vref-(\d+p)-(\d+)s$/.exec(s)
  if (vref && MODEL_CAPABILITIES.happywan.videoResolution?.options.includes(vref[1] as VideoResolution)) {
    return { model: 'happywan', videoResolution: vref[1] as VideoResolution, billedSeconds: Number(vref[2]) }
  }
  const muse = parseMuseVideo2CostKey(s)
  if (muse?.family === 'v2v') return { model: 'muse-video-2', billedSeconds: muse.seconds }
  const out: ReturnType<typeof resolveVideoModel> = { model: 'seedance-2.5' }
  const dur = /-(\d+)s\b/.exec(s)
  if (dur) {
    out!.duration = parseInt(dur[1], 10)
    s = s.replace(/-(\d+)s\b/, '')
  }
  // MiniMax H3's paid-reference suffix, stripped like every other key dimension
  // so a pasted `minimax-h3-768p-10s-ref2` resolves instead of erroring. The
  // number it carries is K (images PAST the free five), so it is converted back
  // to a TOTAL before anything can re-surcharge it.
  // The free allowance differs per row (H3 five, H3 Max four), so the total is
  // computed once the model is known, in `withRefTotal`; reading `out.model`
  // here read the placeholder and gave every row five.
  const ref = /-ref(\d+)\b/.exec(s)
  const paidRefs = ref ? parseInt(ref[1], 10) : null
  if (ref) s = s.replace(/-ref(\d+)\b/, '')
  const withRefTotal = (resolved: NonNullable<typeof out>): typeof out => {
    if (paidRefs !== null) {
      resolved.referenceImages = (MINIMAX_FREE_REF_IMAGES_BY_MODEL[resolved.model] ?? MINIMAX_FREE_REF_IMAGES) + paidRefs
    }
    return resolved
  }
  // The RESOLUTION vocabulary is GENERATED from MODEL_CAPABILITIES — the
  // hand-typed list that stood here went stale the day 768p and 2k shipped.
  const resRe = new RegExp(`-(${VIDEO_RESOLUTION_VOCAB.join('|')})\\b`)
  const res = resRe.exec(s)
  if (res) {
    out!.videoResolution = res[1] as VideoResolution
    s = s.replace(resRe, '')
  }
  if (/-audio\b/.test(s)) {
    out!.sound = true
    s = s.replace(/-audio\b/, '')
  }
  // Two routes, two keys: `-realface` is the real-person route (still refused
  // without realFaceConsent), `-face` the AI-face one.
  const face = /-(realface|face)\b/.exec(s)
  if (face) {
    if (face[1] === 'realface') out!.seedanceRealFace = true
    else out!.seedanceFace = true
    s = s.replace(face[0], '')
  }
  if (/-batch\b/.test(s)) {
    out!.batch = true
    s = s.replace(/-batch\b/, '')
  }
  const direct = (VIDEO_MODELS as readonly string[]).find((m) => m === s)
  if (direct) {
    out!.model = direct as VideoModel
    return withRefTotal(out!)
  }
  const aliases: Record<string, VideoModel> = {
    'seedance-2.0': 'seedance-2',
    'seedance-2-0': 'seedance-2',
    // ⚠️ The 2.5 spellings must resolve to 2.5, and the BARE `seedance` keeps
    // resolving to 2.0: every published CLI and MCP build that sends it expects
    // the 4K seat. An agent names 2.5 as `seedance-2.5`.
    'seedance-2.5': 'seedance-2.5',
    'seedance-25': 'seedance-2.5',
    'seedance-2-5': 'seedance-2.5',
    'seedance2.5': 'seedance-2.5',
    'seedance-26': 'seedance-2.6',
    'seedance-2-6': 'seedance-2.6',
    'seedance2.6': 'seedance-2.6',
    'seedance-26-flash': 'seedance-2.6-flash',
    'seedance-2-6-flash': 'seedance-2.6-flash',
    'seedance2.6-flash': 'seedance-2.6-flash',
    seedance: 'seedance-2',
    // Every Omni Flash spelling lands on 1.2, the retired 1.1 id and its cost
    // keys (`omni-flash-720p-8s`) included: RETIRED_MODELS moves 1.1 to 1.2.
    'omni-flash': 'omni-flash-1-2',
    'gemini-omni-flash': 'omni-flash-1-2',
    'gemini-omni-flash-preview': 'omni-flash-1-2',
    'omni-flash-preview': 'omni-flash-1-2',
    'gemini-omni-1.1-flash': 'omni-flash-1-2',
    'gemini-omni-flash-1.1': 'omni-flash-1-2',
    'omni-flash-1.1': 'omni-flash-1-2',
    'gemini-omni-1.2-flash': 'omni-flash-1-2',
    'gemini-omni-flash-1.2': 'omni-flash-1-2',
    'omni-flash-1.2': 'omni-flash-1-2',
    'omni-flash-12': 'omni-flash-1-2',
    'happy-wan': 'happywan',
    'happywan-1.0': 'happywan',
    'happy-wan-1.0': 'happywan',
    'alibaba-happy-wan': 'happywan',
    'alibaba-happywan': 'happywan',
    'black-falcon': 'happywan',
    'wan-4': 'happywan',
    'wan-4.0': 'happywan',
    wan: 'happywan',
    muse: 'muse-video-2',
    'muse-2': 'muse-video-2',
    'muse-video': 'muse-video-2',
    'muse-video-2.0': 'muse-video-2',
    musevideo2: 'muse-video-2',
    'meta-muse': 'muse-video-2',
    'meta-muse-video': 'muse-video-2',
    'meta-muse-video-2': 'muse-video-2',
    // Kling 4.5 Preview spellings (replaces retired Kling 3.0 & 4.0).
    kling: 'kling-v4.5',
    'kling-4.5': 'kling-v4.5',
    'kling-v4-5': 'kling-v4.5',
    'kling-4-5': 'kling-v4.5',
    kling45: 'kling-v4.5',
    'kling4.5': 'kling-v4.5',
    'kling-v4.5-preview': 'kling-v4.5',
    'kling-4.5-preview': 'kling-v4.5',
    // The MAX and TURBO spellings must come out as themselves. Bare `minimax`,
    // `h3` and `hailuo-3` all mean the BASE row — it holds the full ladder and
    // the references, and it is cheaper than Max at the tier they share.
    'minimax-h3-max-turbo': 'minimax-h3-max-turbo',
    'minimax-h3-turbo': 'minimax-h3-max-turbo',
    'h3-max-turbo': 'minimax-h3-max-turbo',
    'h3-turbo': 'minimax-h3-max-turbo',
    'hailuo-3-max-turbo': 'minimax-h3-max-turbo',
    'minimax-h3-max': 'minimax-h3-max',
    'minimax-h3max': 'minimax-h3-max',
    'h3-max': 'minimax-h3-max',
    'hailuo-3-max': 'minimax-h3-max',
    minimax: 'minimax-h3',
    'minimax-h3': 'minimax-h3',
    h3: 'minimax-h3',
    'hailuo-3': 'minimax-h3',
    'hailuo-3.0': 'minimax-h3',
    hailuo: 'minimax-h3',
    magi: 'magi-2',
    magi2: 'magi-2',
    'magi-2.0': 'magi-2',
  }
  if (aliases[s]) {
    out!.model = aliases[s]
    return withRefTotal(out!)
  }
  return null
}

type SpokenTextFields = { spoken: string; clips: string }

export const GENERATE_VIDEO_SPOKEN_FIELDS: SpokenTextFields = { spoken: 'audioReferenceSpokenText', clips: 'audioReferenceAssetIds' }

export const SHOT_SPOKEN_FIELDS: SpokenTextFields = { spoken: 'audioRefSpokenText', clips: 'refs["audio-reference"]' }

/** The pairing rule for a positional spoken-text array: present only beside its
 *  clips, at the same length. Returns the refusal, or null when it pairs. */
export function spokenTextMisalignment(
  assetIds: readonly string[] | undefined,
  spoken: readonly string[] | undefined,
  fields: SpokenTextFields
): string | null {
  if (spoken === undefined || spoken.length === (assetIds?.length ?? 0)) return null
  return (
    `${fields.spoken} pairs by position with ${fields.clips}, so send both together and at the same length ` +
    `(${spoken.length} line(s) vs ${assetIds?.length ?? 0} clip(s)). Use "" for a clip with no speech.`
  )
}

/**
 * Pair each reference-audio asset id with the words spoken in it.
 *
 * 🚨 THE MODEL RE-TRANSCRIBES A SUPPLIED TAKE. Seedance does not consume
 * reference audio verbatim — it re-synthesises something close to it, and a
 * 2026-08-28 field test heard "an app called Slates" come back as "a map called
 * Slates". The clip carries the voice, the accent and the timing; only text
 * carries the words. This is the text, and without it every generation with a
 * voice take has its line guessed.
 *
 * Positional in, KEYED out: the desktop route merges its deprecated singular
 * `audioReferenceAssetId` onto the END of the plural list, so an index would
 * address different clips depending on which shape the caller used. Blank
 * entries are dropped rather than sent as empty strings — a clip with no
 * speech has no line, which is not the same as a line that is empty.
 *
 * A misaligned array would attach one clip's line to another and send the
 * model the wrong words with nothing on screen to say so, so it is refused
 * here, for every model and every caller, rather than truncated.
 */
export function spokenTextByAssetId(
  assetIds: string[] | undefined,
  spoken: string[] | undefined,
  fields: SpokenTextFields = GENERATE_VIDEO_SPOKEN_FIELDS
): Record<string, string> | undefined {
  const misaligned = spokenTextMisalignment(assetIds, spoken, fields)
  if (misaligned) throw new Error(misaligned)
  if (!assetIds?.length || !spoken?.length) return undefined
  const out: Record<string, string> = {}
  assetIds.forEach((id, i) => {
    const text = spoken[i]?.trim()
    if (id && text) out[id] = text
  })
  return Object.keys(out).length > 0 ? out : undefined
}

export function draftResolution(model: string | undefined, resolution?: string): '480p' {
  if (!model || !supportsFinishableDraft(model) || (resolution != null && resolution !== '480p')) {
    const seats = VIDEO_MODELS.filter(supportsFinishableDraft).join(' or ')
    throw new Error(`Draft previews require ${seats} at 480p.`)
  }
  return '480p'
}

/** Batch is magi-2's alone and takes no frames. The desktop's `batchRefusal` is the same rule. */
export function assertBatch(model: string | undefined, hasFrame = false): void {
  if (model !== 'magi-2') throw new Error('Batch works on magi-2 only. Pass model magi-2, or leave batch out.')
  if (hasFrame) throw new Error('Batch cannot use a start or end frame. Remove the frame, or leave batch out.')
  if (MODEL_CAPABILITIES[model].batchPaused) throw new Error('Batch is temporarily paused. Generate with Batch off.')
}

/** The key a Muse Video 2 edit or continue bills: the source's billed input
 *  seconds (`editSourceBilledSeconds`) plus the output seconds. */
export function museVideo2EditCostKey(model: 'muse-video-2-edit' | 'muse-video-2-continue', inputSeconds: number, outputSeconds: number): string {
  return museVideo2CostKey(model === 'muse-video-2-continue' ? 'continue' : 'v2v', inputSeconds + outputSeconds)
}

/** Seedance 2.5 source-clip bounds for the edit task type — READ from the
 *  capability SSOT, not typed. Kept as named exports because published builds
 *  import them. */
export const SEEDANCE_25_EDIT_MAX_SECONDS = editClipBounds('seedance-2.5-edit').max

export function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.ceil(value)))
}

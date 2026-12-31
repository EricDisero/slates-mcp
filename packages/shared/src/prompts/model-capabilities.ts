// ─────────────────────────────────────────────────────────────────────────────
// MODEL_CAPABILITIES — the SSOT for what a model will ACCEPT.
//
// Aspect ratios (including per-provider overrides), video resolutions, duration
// ranges and reference caps. One definition, imported by everything: the
// desktop's `MODEL_REGISTRY` (slate/src/shared/pricing.ts) spreads these fields
// into every entry, `MODEL_FACTS` derives its reference caps from them, and the
// MCP/CLI op surface both VALIDATES against them and GENERATES its `.describe()`
// prose from them.
//
// 🚨 WHY THIS FILE EXISTS. Until 2026-08-16 the op surface in
// `operations/index.ts` re-stated all of these constraints by hand, as flat Zod
// enums plus English prose, with no link of any kind back to the registry. It
// had drifted on every axis: an aspect-ratio enum offering `9:21` (a value that
// exists in NO model, invented here), "Kling/Seedance support all" when Seedance
// takes 6 of 11 and Kling-on-fal takes 3, "locks to 16:9" for a model that took
// two on fal, "Kling: 5-15" against a registry minimum of 3, and a
// `videoResolution` description that never mentioned Kling at all. A customer
// burned a round trip on 2026-08-16 passing `4:5` to Seedance: the op accepted
// it, the job queued, credits reserved, and the provider rejected it
// ASYNCHRONOUSLY. Client-side accept of a server-side reject is the worst shape
// a constraint bug can take.
//
// The fix is NOT a fourth mirror plus a fifth lockstep checker — a checker only
// proves two hand-written copies agree, it does not remove the second copy, and
// the second copy is the defect. So the values live HERE, once, and everything
// downstream imports them.
//
// 🚨 NEVER HAND-TYPE A CAPABILITY FACT AN LLM WILL READ. Op descriptions,
// clarification messages and skill prose all derive from the `describe*`
// helpers below. If you find yourself typing "4-15s" or "16:9/9:16" into a
// string, you are re-creating the bug this file deleted.
//
// Direction of dependency matches the settled precedent for MODEL_FACTS: this
// package owns the doctrine, slate DERIVES from the published package at
// runtime (`slate/src/main/studio-agent/context.ts` already imports
// `@slatesvideo/shared`). Rates, credit costs and cost-key builders deliberately
// did NOT move — billing stays in slate with its existing checkers.
//
// ⚠️ LEAF MODULE — no imports but its sibling leaf `retired-models.ts`, no Node built-ins. The desktop RENDERER reaches
// this through `@slatesvideo/shared/prompts`, so anything pulled in here has to
// bundle for the browser.
//
// Verification that a change here is a pure relocation: the slates-api checkers
// read `MODEL_REGISTRY` and assert it against `CREDIT_COSTS` —
// `composition-matrix-check.mjs` (12,608 combinations),
// `reference-caps-lockstep-check.mjs`, `pricing-consistency-check.mjs`. If a
// value moved, they go red.
// ─────────────────────────────────────────────────────────────────────────────

import { RETIRED_MODELS, RETIRED_SEATS } from './retired-models.js'

/** Every aspect ratio any Slates model accepts. There is no `9:21`. */
export type AspectRatio =
  | '1:1' | '2:3' | '3:2' | '3:4' | '4:3' | '4:5' | '5:4' | '9:16' | '16:9' | '21:9'

/**
 * 🚨 `768p` and `2k` entered this vocabulary with MiniMax H3 (2026-08-27) and
 * are NOT aliases of anything already here. 768p is H3's native generation tier
 * and prices between 480p and 2K ($0.060/s vs 720p Seedance's $0.15/s — a
 * different tier of a different model, not a rename); 2K is H3's upscaled tier.
 * Aliasing either onto 720p/1080p would build a cost key that does not exist.
 */
export type VideoResolution = '480p' | '720p' | '768p' | '1080p' | '2k' | '4k'

/**
 * The full ten, in display order. `9:21` was in the MCP op's enum and in NO
 * model — it was invented downstream. Do not add a ratio here that no model
 * declares; the op's enum is generated from the union of what models accept, so
 * a phantom entry here becomes a phantom entry an agent can pass.
 */
export const ALL_ASPECT_RATIOS: AspectRatio[] = [
  '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '5:4', '4:5', '21:9',
]

// ── Shared ratio sets ────────────────────────────────────────────────────────
// Named rather than inlined because several models share a set and a set is the
// thing that changes (a provider adds a ratio, every model on it gains it).

/** Google / non-restricted models: all ten. */
const FULL_ASPECT_RATIOS: AspectRatio[] = ALL_ASPECT_RATIOS

/**
 * Kling 4.5 Preview (fal `kling/v4.5-preview/{text,reference}-to-video`, OpenAPI
 * 2026-12-25): six explicit ratios (`auto` omitted from the picker vocabulary).
 * Image-to-video has no aspect field: "The output aspect ratio follows the
 * start image, else the end image."
 */
const KLING_V4_5_ASPECT_RATIOS: AspectRatio[] = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']

/** fal `kling/v4.5-preview/text-to-video` weighted prompt ceiling:
 *  "English characters / 52000 + other characters / 22000 must not exceed 1." */
export const KLING_V4_5_PROMPT_LIMITS = { ascii: 52000, other: 22000 } as const

/** Fractional weight of a Kling 4.5 prompt against fal's weighted ceiling (> 1 overflows). */
export function kling45PromptWeight(prompt: string): number {
  let ascii = 0
  let other = 0
  for (const ch of prompt) {
    if ((ch.codePointAt(0) ?? 0) <= 0x7f) ascii += 1
    else other += 1
  }
  return ascii / KLING_V4_5_PROMPT_LIMITS.ascii + other / KLING_V4_5_PROMPT_LIMITS.other
}


/** Gemini Omni Flash 1.2: two, 16:9 default (fal's v1.2 schemas, all four endpoints, read 2026-11-10). */
const OMNI_FLASH_ASPECT_RATIOS: AspectRatio[] = ['16:9', '9:16']

/**
 * HappyWan: six explicit ratios (fal OpenAPI 2026-12-07 for alibaba/happy-wan/*:
 * `adaptive`, `21:9`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16`). Kept as its own
 * constant rather than sharing Seedance or MAGI-2. `adaptive` is omitted from
 * the picker vocabulary and applied by omitting `aspect_ratio` on i2v.
 */
const HAPPYWAN_ASPECT_RATIOS: AspectRatio[] = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']

/**
 * MAGI-2: six, on the text-to-video and reference-to-video requests (Kie's
 * `magi-2/*` schemas, ripped 2026-11-25 to second-brain
 * business/projects/slates/provider-docs/kie-magi-2-docs.md). Image-to-video
 * has no ratio field: the start frame decides the shape.
 */
const MAGI_2_ASPECT_RATIOS: AspectRatio[] = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']

/**
 * Muse Video 2 (Meta): six, every endpoint (fal `meta/muse-video-2/*` OpenAPI,
 * `aspect_ratio` enum; Meta API page: "`16:9` (the default), `9:16`, `4:3`,
 * `3:4`, `1:1` or `21:9`"). Image-, video-to-video and continue accept null
 * ("the supported ratio closest to the input").
 */
const MUSE_VIDEO_2_ASPECT_RATIOS: AspectRatio[] = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']

/** Seedance (both seats, and the edit row): six — notably NO `4:5`. */
const SEEDANCE_ASPECT_RATIOS: AspectRatio[] = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']

/**
 * MiniMax H3, all three seats: six. Read off fal's live OpenAPI 2026-08-27 for
 * `minimax/h3/text-to-video` and `minimax/h3-max/text-to-video`, and 2026-09-29
 * for `minimax/h3-max-turbo/text-to-video` — identical enums. It happens to be the same six Seedance takes; kept as its OWN constant
 * because a provider that adds a ratio adds it to ITS family, and sharing the
 * Seedance constant would silently move H3 the next time ByteDance moves.
 *
 * Two endpoint quirks the registry deliberately does not model:
 *   · `image-to-video` has NO `aspect_ratio` param at all — the output follows
 *     the start frame. The handler simply omits it there.
 *   · `reference-to-video` adds an `adaptive` value on top of these six. We
 *     never send it: the composer always has an explicit ratio, and `adaptive`
 *     is not an AspectRatio in this vocabulary.
 */
const MINIMAX_H3_ASPECT_RATIOS: AspectRatio[] = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']

// ── Shapes ───────────────────────────────────────────────────────────────────

/** Duration constraints for a video model. */
export interface DurationCapability {
  min: number
  max: number
  /** 'continuous' = every whole second from min to max; 'discrete' = `values` only. */
  mode: 'continuous' | 'discrete'
  /** For discrete mode: the exact allowed durations. */
  values?: number[]
  /** Resolution-dependent narrowing: a resolution that allows fewer durations. No row sets one today. */
  resolutionOverrides?: Record<string, Pick<DurationCapability, 'min' | 'max' | 'mode' | 'values'>>
  /** Prompt-mode narrowing: a mode, such as reference-to-video, that allows fewer durations. No row sets one today. */
  modeOverrides?: Record<string, Pick<DurationCapability, 'min' | 'max' | 'mode' | 'values'>>
  /** The provider's default length, when it documents one. Absent = the caller picks. */
  default?: number
}

/** Video resolution constraints. */
export interface VideoResolutionCapability {
  options: VideoResolution[]
  /** Set when the resolution is not selectable at all (Omni Flash is 720p, full stop). */
  fixed?: VideoResolution
  /** Default when this model is chosen (falls back to `options[0]`). */
  default?: VideoResolution
  /**
   * Tiers the provider makes by UPSCALING a smaller native render, keyed to that
   * render. They stay selectable; every surface that offers one says so and says
   * we do not recommend it (Eric, 2026-09-30: "more expensive and they actually
   * look worse"). A refinement pass the provider documents as its own stage, such
   * as H3 Max's 1080p, is not an upscale and is not listed.
   */
  upscaledFrom?: Partial<Record<VideoResolution, VideoResolution>>
}

/** Everything a model will ACCEPT. Capability only — never a price. */
/**
 * What a TEXT-TO-SPEECH surface accepts. Every number here was MEASURED against
 * the live API on 2026-09-05, not read from documentation — the vendor's docs
 * omit the rate limit entirely and its API accepts an unknown `audioEncoding`
 * with a 200 rather than a 400, so anything taken on trust here is a guess that
 * bills.
 *
 * 🚨 `clonesPerMinute` IS A PRODUCT CONSTRAINT, NOT A TUNING KNOB. The vendor
 * rate-limits voice cloning WORKSPACE-WIDE (every Slates user shares our one
 * key), so it caps how many people can mint a voice in the same minute across
 * the whole product. It is surfaced here so the seat can say so in words rather
 * than failing opaquely.
 */
export interface VoiceCloneCapability {
  /** Reference-audio duration the clone endpoint accepts, in seconds. */
  minSeconds: number
  maxSeconds: number
  /** Ceiling on ONE reference sample, in bytes. */
  maxBytes: number
  /** Container formats the clone endpoint decodes. */
  formats: readonly string[]
  /** Clone requests per minute, WORKSPACE-WIDE (measured: a 429 names the limit). */
  clonesPerMinute: number
  /**
   * Stored custom voices the plan allows. The seat holds the steady-state count
   * near ZERO by deleting each voice after it renders (mint → synthesize →
   * delete), so this is the wall that argument exists to never reach.
   */
  maxStoredVoices: number
  /** Bounds on the voice-DESIGN prompt, the path that needs no reference audio. Absent when the provider has no voice-design API. */
  designPromptChars?: { min: number; max: number }
}

export const GPT_QUALITY_TIERS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type GptQuality = (typeof GPT_QUALITY_TIERS)[number]
export const DEFAULT_GPT_QUALITY: GptQuality = 'high'
export const GPT_BACKGROUNDS = ['auto', 'transparent', 'opaque'] as const
export type GptBackground = (typeof GPT_BACKGROUNDS)[number]
export const IMAGE_RESOLUTIONS = ['1k', '2k', '3k', '4k', '8k'] as const
export type ImageResolution = (typeof IMAGE_RESOLUTIONS)[number]

// fal Nano Banana 3 OpenAPI and token pricing, 2026-12-08.
export const NB3_RESOLUTIONS = ['1k', '2k', '4k', '8k'] as const
export const NB3_UPSAMPLE_RESOLUTIONS = ['2k', '4k', '8k'] as const
export const NB3_STUDIO_ASPECT_RATIOS = [...ALL_ASPECT_RATIOS, '4:1', '1:4', '8:1', '1:8', 'auto'] as const
export type Nb3Resolution = (typeof NB3_RESOLUTIONS)[number]
export type Nb3UpsampleResolution = (typeof NB3_UPSAMPLE_RESOLUTIONS)[number]
export const NB3_IMAGE_TOKENS = { '1k': 1120, '2k': 1680, '4k': 3780, '8k': 11340 } as const
export const NB3_OUTPUT_TOKEN_USD_PER_M = 35.294
export const NB3_MEDIUM_ALLOWANCE_USD = 0.022056
export const NB3_HIGH_ALLOWANCE_USD = 0.039702
export const NB3_SVG_ALLOWANCE_USD = 0.09264
export const NB3_V2I_ALLOWANCE_USD = 0.0301
export const NB3_LAYER_MIN = 3
export const NB3_LAYER_MAX = 6
export const NB3_LAYER_DEFAULT = 4
export const NB3_SEGMENT_MIN = 1
export const NB3_SEGMENT_MAX = 10
export const NB3_PERCEPTION_TASKS = ['instance_segmentation', 'metric_depth', 'surface_normals'] as const
export const NB3_SEGMENT_PLACEMENTS = ['original', 'centered'] as const
export const ANTIGRAVITY_IMAGE_ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9'] as const

export const nb3UpsampleCostKey = (res: Nb3UpsampleResolution) => `nano-banana-3-upsample-${res}` as const
export const nb3LayersCostKey = (res: Nb3Resolution, count: number) => `nano-banana-3-layers-${res}-${count}l` as const
export const nb3SegmentCostKey = (res: Nb3Resolution, count: number) => `nano-banana-3-segment-${res}-${count}o` as const
export const nb3SvgCostKey = (res: Nb3Resolution) => `nano-banana-3-svg-${res}` as const
export const nb3VideoToImageCostKey = (res: Nb3Resolution) => `nano-banana-3-v2i-${res}` as const
export const nb3PerceptionCostKey = (res: Nb3Resolution) => `nano-banana-3-perception-${res}` as const

const nb3OutputCogs = (res: Nb3Resolution) => NB3_IMAGE_TOKENS[res] * NB3_OUTPUT_TOKEN_USD_PER_M / 1_000_000
export const nb3ImageCogs = (res: Nb3Resolution) => Number((nb3OutputCogs(res) + NB3_MEDIUM_ALLOWANCE_USD).toFixed(8))
export const nb3UpsampleCogs = (res: Nb3UpsampleResolution) => nb3ImageCogs(res)
export const nb3LayersCogs = (res: Nb3Resolution, count: number) => nb3OutputCogs(res) * count + NB3_HIGH_ALLOWANCE_USD
export const nb3SegmentCogs = (res: Nb3Resolution, count: number) => nb3OutputCogs(res) * count + NB3_MEDIUM_ALLOWANCE_USD
export const nb3SvgCogs = (res: Nb3Resolution) => nb3OutputCogs(res) + NB3_SVG_ALLOWANCE_USD
export const nb3VideoToImageCogs = (res: Nb3Resolution) => nb3OutputCogs(res) + NB3_V2I_ALLOWANCE_USD
export const nb3PerceptionCogs = (res: Nb3Resolution) => nb3OutputCogs(res) + NB3_HIGH_ALLOWANCE_USD

// Product output sizes; schema bounds and metering receipt live in the GPT harvest.
// GPT Image 2.6 keeps 2.5's size bounds (fal schema, 2026-11-10), so the table
// and its exported name carry over: slate and slates-api import it by that name.
export const GPT_IMAGE_25_SIZES: Record<string, Record<string, { width: number; height: number }>> = {
  '1k': {
    '1:1': { width: 1024, height: 1024 },
    '16:9': { width: 1360, height: 768 },
    '9:16': { width: 768, height: 1360 },
    '4:3': { width: 1168, height: 880 },
    '3:4': { width: 880, height: 1168 },
  },
  '2k': {
    '1:1': { width: 1440, height: 1440 },
    '16:9': { width: 1920, height: 1080 },
    '9:16': { width: 1080, height: 1920 },
    '4:3': { width: 1664, height: 1248 },
    '3:4': { width: 1248, height: 1664 },
  },
  '3k': {
    '1:1': { width: 1920, height: 1920 },
    '16:9': { width: 2560, height: 1440 },
    '9:16': { width: 1440, height: 2560 },
    '4:3': { width: 2224, height: 1664 },
    '3:4': { width: 1664, height: 2224 },
  },
  '4k': {
    // 1:1 and 16:9 sit EXACTLY on the 8,294,400 ceiling — 3840×2160 is one of
    // fal's own priced sizes, so the bound is inclusive. 4:3 / 3:4 are the two
    // that had to move; see the constraint note above.
    '1:1': { width: 2880, height: 2880 },
    '16:9': { width: 3840, height: 2160 },
    '9:16': { width: 2160, height: 3840 },
    '4:3': { width: 3264, height: 2448 },
    '3:4': { width: 2448, height: 3264 },
  },
}

/**
 * Seedream 5.5's output `size` (`WxH`) per Slates rung and aspect ratio, sent to
 * BytePlus ModelArk direct (`dola-seedream-5-5-261028`).
 *
 * 🚨 A BILLING INPUT. BytePlus bills an output by its total pixels P: $0.020 when
 * P ≤ 1536² × 1.05² (2,601,123.84), $0.035 up to 2048² × 1.05² (4,624,220.16)
 * (pricing page, ripped 2026-11-16 to second-brain/business/projects/slates/
 * provider-docs/byteplus-seedream-5-5-docs.md). The proxy derives the cost key's
 * rung from the body's `size` by that same line (`seedream55RungOfSize`), so every
 * size here must sit inside its rung's band.
 *
 * Rungs are named by pixel width, as GPT Image's are (`2k` ≈ 2048 px wide, `3k`
 * ≈ 2816): `2k` is BytePlus's "1.5K" preset class, `3k` its "2K" class. The 1K
 * preset is not offered: it bills the same $0.020 as 1.5K for a smaller picture.
 * Eight aspects are BytePlus's own preset dimensions (API reference, `size`,
 * "Seedream 5.5 (image generation)"); `4:5` and `5:4`, which it does not list,
 * hold the 1:1 preset's pixel count in multiples of 8. Exact `WxH` is sent rather
 * than a bare preset because a preset lets the prompt choose the aspect.
 * BytePlus's band: total pixels [921,600, 4,624,220], aspect [1/16, 16].
 */
export const SEEDREAM_5_5_SIZES: Record<'2k' | '3k', Record<AspectRatio, { width: number; height: number }>> = {
  '2k': {
    '1:1': { width: 1536, height: 1536 },
    '16:9': { width: 2048, height: 1152 },
    '9:16': { width: 1152, height: 2048 },
    '4:3': { width: 1792, height: 1344 },
    '3:4': { width: 1344, height: 1792 },
    '3:2': { width: 1872, height: 1248 },
    '2:3': { width: 1248, height: 1872 },
    '5:4': { width: 1720, height: 1376 },
    '4:5': { width: 1376, height: 1720 },
    '21:9': { width: 2352, height: 1008 },
  },
  '3k': {
    '1:1': { width: 2048, height: 2048 },
    '16:9': { width: 2816, height: 1584 },
    '9:16': { width: 1584, height: 2816 },
    '4:3': { width: 2368, height: 1776 },
    '3:4': { width: 1776, height: 2368 },
    '3:2': { width: 2496, height: 1664 },
    '2:3': { width: 1664, height: 2496 },
    '5:4': { width: 2288, height: 1832 },
    '4:5': { width: 1832, height: 2288 },
    '21:9': { width: 3136, height: 1344 },
  },
}

/** BytePlus's pixel line between Seedream 5.5's two price tiers, and its band. */
export const SEEDREAM_5_5_PIXEL_BOUNDS = { min: 921_600, tierLine: 2_601_123, max: 4_624_220 } as const

/**
 * The rung a Seedream 5.5 `WxH` bills at, by BytePlus's pixel line, or null when
 * the size is outside the band or malformed. The proxy's one reading of a 5.5
 * request's price tier; the desktop's sizes come from `SEEDREAM_5_5_SIZES`.
 */
export function seedream55RungOfSize(size: unknown): '2k' | '3k' | null {
  if (typeof size !== 'string') return null
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(size)
  if (!m) return null
  const w = Number(m[1])
  const h = Number(m[2])
  const pixels = w * h
  if (w / h < 1 / 16 || w / h > 16) return null
  if (pixels < SEEDREAM_5_5_PIXEL_BOUNDS.min || pixels > SEEDREAM_5_5_PIXEL_BOUNDS.max) return null
  return pixels <= SEEDREAM_5_5_PIXEL_BOUNDS.tierLine ? '2k' : '3k'
}

/**
 * Seedream 5.5's billing key: its price rung, then the input-image count when
 * there is one (`seedream-5-5-3k`, `seedream-5-5-3k-ref2`). BytePlus bills each
 * input image ($0.008) on top of the output, so the count is part of the price.
 * THE ONE HOME of the key's shape: the op quote, the desktop's `imageCreditKey`
 * and the proxy's key derivation all call this. Counts clamp to the model's cap,
 * which the proxy refuses past.
 */
/** A requested rung, or the model's default when none (or an unknown one) is named. */
function seedream55Rung(resolution: string | undefined): '2k' | '3k' {
  if (resolution === '2k' || resolution === '3k') return resolution
  return MODEL_CAPABILITIES['seedream-5-5']?.defaultImageResolution === '3k' ? '3k' : '2k'
}

export function seedream55CostKey(resolution: string | undefined, referenceCount: number): string {
  const rung = seedream55Rung(resolution)
  const cap = MODEL_CAPABILITIES['seedream-5-5']?.maxRefImages ?? 0
  const refs = Math.max(0, Math.min(cap, Number.isFinite(referenceCount) ? Math.floor(referenceCount) : 0))
  return `seedream-5-5-${rung}${refs > 0 ? `-ref${refs}` : ''}`
}

/** Seedream 5.5's `size` string for a rung and aspect ratio. */
export function seedream55Size(aspectRatio: string | undefined, resolution: string | undefined): string {
  const rung = seedream55Rung(resolution)
  const dims = SEEDREAM_5_5_SIZES[rung][(aspectRatio ?? '16:9') as AspectRatio] ?? SEEDREAM_5_5_SIZES[rung]['16:9']
  return `${dims.width}x${dims.height}`
}

/**
 * fal's named ~1MP presets per aspect ratio, with custom dims where fal has no
 * preset. The `1k` rung of every non-GPT image model resolves through this.
 */
export const FAL_1MP_SIZES: Record<string, string | { width: number; height: number }> = {
  '1:1': 'square_hd',
  '4:3': 'landscape_4_3',
  '3:4': 'portrait_4_3',
  '16:9': 'landscape_16_9',
  '9:16': 'portrait_16_9',
  '2:3': { width: 832, height: 1248 },
  '3:2': { width: 1248, height: 832 },
  '4:5': { width: 896, height: 1120 },
  '5:4': { width: 1120, height: 896 },
  '21:9': { width: 1344, height: 576 },
}

/** Pixel dims for a megapixel target at an aspect ratio, rounded to multiples of 8. */
export function computeFalDimensions(aspectRatio: string, targetMP: number): { width: number; height: number } {
  const parts = aspectRatio.split(':').map(Number)
  const w = parts[0] || 16
  const h = parts[1] || 9
  const ratio = w / h
  const targetPixels = targetMP * 1_000_000
  return {
    width: Math.round(Math.sqrt(targetPixels * ratio) / 8) * 8,
    height: Math.round(Math.sqrt(targetPixels / ratio) / 8) * 8,
  }
}

/**
 * The `image_size` a non-GPT fal image request carries, for one model × aspect ×
 * resolution rung.
 *
 * 🚨 THIS IS A BILLING INPUT, WHICH IS WHY IT LIVES HERE (moved out of
 * slate/src/main/api/fal.ts, 2026-09-10). The resolution rung is a segment of
 * every image cost key, and nothing in the REQUEST names it — fal is told pixel
 * dimensions, not "2k". The proxy therefore recovers the rung by running this
 * function over the model's declared `imageResolutions` × `aspectRatios` and
 * matching the body's `image_size`, exactly as it recovers a GPT Image rung from
 * `GPT_IMAGE_25_SIZES`. A second copy of this arithmetic would mean the desktop
 * and the server could disagree about what a request is worth, silently.
 *
 * GPT Image does NOT come through here — that family carries explicit pixel
 * classes in `GPT_IMAGE_25_SIZES` and an explicit `quality` rung.
 */
export function falImageSize(
  model: string,
  aspectRatio?: string,
  resolution?: string
): string | { width: number; height: number } {
  const ar = aspectRatio || '16:9'
  const isSeedream5 = model === 'seedream-5-lite'
  const res = resolution || (isSeedream5 ? '2k' : '1k')

  // 1K (~1MP): fal's named presets, or small custom dims where there is none.
  if (res === '1k') {
    return FAL_1MP_SIZES[ar] || 'landscape_16_9'
  }
  // Seedream 5 Lite, retired 2026-11-16 for Seedream 5.5 (which never comes
  // here: it runs on BytePlus with `seedream55Size`). Kept because slates-api
  // still validates and bills 5 Lite requests from desktops 1.6.9 and older.
  // Custom dims must be ≥3.69MP (2560×1440) and ≤9.44MP (3072×3072), so its
  // three rungs target 4 / 7 / 9 MP, all inside that band.
  if (isSeedream5) {
    if (res === '4k') return computeFalDimensions(ar, 9)
    return res === '3k' ? computeFalDimensions(ar, 7) : computeFalDimensions(ar, 4)
  }
  if (res === '2k') return computeFalDimensions(ar, 2)
  return computeFalDimensions(ar, 4)
}

/**
 * FLUX 3 Image's `resolution` tier for each Slates rung. FLUX 3 does NOT take
 * `image_size`: its schema carries an `aspect_ratio` enum and a `resolution`
 * enum `768sq | 1k | 1.5k | 2k | 4k` (fal OpenAPI, read 2026-10-23, ripped to
 * second-brain/business/projects/slates/provider-docs/fal-flux-3-image-openapi-schemas.md).
 *
 * 🚨 A BILLING INPUT, like `falImageSize` above: the proxy recovers the rung of
 * a FLUX 3 cost key by inverting this table over the body's `resolution`, so
 * the desktop and the server read the same map. `768sq` (square only) and `4k`
 * ("can take several minutes") are not offered (Eric, 2026-10-23).
 */
export const FLUX_3_RESOLUTIONS: Record<'1k' | '2k' | '4k', '1k' | '1.5k' | '2k'> = {
  '1k': '1k',
  '2k': '1.5k',
  '4k': '2k',
}

/** Largest conditioned video the direct reference upload must carry. */
export const VIDEO_REFERENCE_UPLOAD_BYTES = 200 * 1024 * 1024

export interface ModelCapability {
  soundCanBeDisabled?: boolean
  /** True when the model accepts an end frame alone (without a start frame) on image-to-video. */
  standaloneLastFrame?: boolean
  maxPromptLength?: number
  promptOptionalWithFirstFrame?: boolean
  imageResolutions?: ImageResolution[]
  /** Accepts a background mode that can produce a PNG with alpha. */
  transparentBackground?: boolean
  /** Product default shared by estimates and generation. */
  defaultImageResolution?: ImageResolution
  /**
   * Images ONE request may ask the provider for in a single batch.
   *
   * 🚨 ABSENT MEANS ONE, AND THAT IS A BILLING BOUND, NOT A HINT. A cost key
   * prices a single image, so a request that returns N images has to be charged
   * N times — the proxy multiplies the debit by the batch size and refuses a
   * batch larger than this (`slates-api/src/lib/fal-image-keys.ts`). Only a model
   * with a READ provider ceiling gets a number here; everything else fans out as
   * separate generations, which is what the desktop does for every model.
   */
  maxBatchImages?: number
  /** Per-file reference-audio bounds, independently of the combined cap. */
  referenceSecondsTolerance?: number
  referenceVideoDuration?: { min: number; max: number }
  /** Mean frame rates the provider takes on a reference video; the desktop re-encodes a clip outside them. */
  referenceVideoFps?: { min: number; max: number }
  referenceAudioDuration?: { min: number; max: number }
  aspectRatios: AspectRatio[]
  /** Provider-keyed overrides. `fal` is the one that matters — see AGENT_ROUTE_PROVIDER. */
  providerAspectRatios?: Record<string, AspectRatio[]>
  /** Whether a model accepts an empty prompt when a start frame is present, EXCEPT when a last frame is also set (Kling 4.5 Preview fal OpenAPI 2026-12-21: "Required when end_image_url is set, otherwise optional"). */
  promptRequiredWithLastFrame?: boolean
  /** Resolutions a completed 480p draft on this seat can finish to. Present ⟺ the seat has Draft Mode → Finish. */
  draftFinishResolutions?: readonly ('1080p' | '4k')[]
  videoResolution?: VideoResolutionCapability
  duration?: DurationCapability
  /** Mirrors the desktop pricing row while its batch lane is unavailable. */
  batchPaused?: boolean

  // ── Reference caps ──
  /** Max reference images in create-image mode (image models). */
  maxRefImages?: number
  /** Max ingredient / free reference images (video models). */
  maxIngredientImages?: number
  /** Reference VIDEOS accepted. Absent/0 = none. */
  maxReferenceVideos?: number
  /** Reference AUDIO clips accepted. Absent/0 = none. */
  maxReferenceAudio?: number
  /** Ceiling on TOTAL reference files across ALL modalities. */
  maxReferenceFilesTotal?: number
  /** Bytes per uploaded video (reference or edit source) where the provider caps it below
   *  VIDEO_REFERENCE_UPLOAD_BYTES; the desktop re-encodes to fit and the server refuses above it. */
  maxReferenceVideoBytes?: number
  /** Combined seconds across every reference video. */
  maxReferenceVideoSeconds?: number
  /** Combined seconds across every reference audio clip. */
  maxReferenceAudioSeconds?: number
  /** Previs / Blender grey-box blocking fidelity. 'poor' = known to ignore or drift from blocking clips; route previs to the default video model. */
  previsSupport?: 'supported' | 'poor'
  previsUnsupportedReason?: string
  /** Fewer reference videos on a longer output: above `aboveSeconds` of output,
   *  at most `max` (`maxReferenceVideosFor`). Absent = `maxReferenceVideos` at every length. */
  longOutputReferenceVideos?: { aboveSeconds: number; max: number }
  /** The longest output with a last frame, when shorter than `duration.max`
   *  (`lastFrameMaxSecondsFor`). Absent = the model's whole window. */
  lastFrameMaxSeconds?: number
  /** How the combined reference-VIDEO cap is counted (`checkReferenceSeconds`).
   *  'billed' sums each clip rounded up to a whole second, because the row's
   *  video-reference key adds exactly that sum to the output and its key ladder
   *  ends at the cap. Absent = 'actual', the measured seconds, which is what the
   *  provider's own limit counts. Reference audio is always 'actual'. */
  referenceVideoSecondsBasis?: 'actual' | 'billed'
  /** Least combined reference-video seconds, when the row states one that is
   *  not a per-clip floor. Absent = `referenceVideoDuration.min`, else none. */
  minReferenceVideoSeconds?: number
  /** Resolutions whose endpoint has no reference-image slot (`checkVideoParams`,
   *  `maxIngredientImagesFor`). Absent = references at every resolution. */
  noReferenceImagesAt?: VideoResolution[]
  /** Whether a request with a start frame still carries the aspect ratio
   *  (`aspectRatioApplies`). Absent = the frame decides the shape: the row's
   *  image-to-video request has no ratio parameter. 'with-references' = only
   *  when reference images ride with the frame. */
  aspectRatioWithFirstFrame?: 'always' | 'with-references'
  /** With references, a start frame is sent as reference image 1 and uses one
   *  image slot. Absent = frames and reference media never travel together. */
  firstFrameRidesAsReference?: boolean
  /** A last frame is always sent as a reference image (after the first frame
   *  when that rides too) and uses one slot; it has no frame field. With it, a
   *  first frame rides as well (`frameReferenceSlots`). */
  lastFrameRidesAsReference?: boolean
  /** The sentence naming each frame that rides as a reference image, `{image}`
   *  standing for its citation. Composed as `ComposeOptions.leadImageLines`. */
  frameReferenceLines?: { first: string; last: string }
  /** How the composer cites references: 'words' ("image 1", the default) or
   *  'tags' (`@Image1`, `@Video1`, `@Audio1`). */
  citationNotation?: 'words' | 'tags'
  /** How a reference-video key bills the clips' seconds: 'per-clip' (default,
   *  `billedReferenceSeconds`) or 'total', the measured sum rounded up once. */
  referenceVideoRounding?: 'per-clip' | 'total'
  /** Edit and continue rows whose output length is CHOSEN inside `duration`:
   *  the source clip's window (`max` absent = any length) and `tailSeconds`,
   *  the most of its end that is sent and billed. `outputDefaultsToSource`
   *  defaults the output to the source length; else `duration.default`.
   *  Absent = the output follows the source and `duration` is the source window. */
  sourceClip?: { min: number; max?: number; tailSeconds?: number; outputDefaultsToSource?: boolean }
  /** The provider fails a request whose prompt copies a soundtrack exactly
   *  (`audioCopyLineError`). */
  refusesAudioCopyLine?: boolean

  // ── Text-to-speech ──
  /**
   * Max characters in ONE synthesis request. Present ⟺ the surface is TTS.
   * This is the number the character BILLING BUCKET is sized against, so it
   * must never be hand-typed downstream — `slate`'s registry spreads it in.
   */
  maxCharacters?: number
  /** Reference-audio and voice-design spec. Present ⟺ the surface can clone. */
  voiceClone?: VoiceCloneCapability
}

/**
 * The provider every AGENT generation actually lands on for Kling.
 *
 * 🚨 THIS IS WHY `providerAspectRatios` MATTERS TO THE OP. MCP/CLI/Studio-Agent
 * generations are credits-only (BYOK is retired on the agent surface), and the
 * credits route carries Kling on fal: `slate/src/main/agent/routes.ts`
 * never sends `klingProvider`, so `handlers/video.ts` defaults it to `'fal'`.
 * So an agent gets Kling's THREE fal ratios, not the eight it takes on its
 * direct API. Validating
 * against the direct sets would accept a ratio fal rejects, which is the exact
 * failure this module exists to delete.
 */
export const AGENT_ROUTE_PROVIDER = 'fal'

// ── The data ─────────────────────────────────────────────────────────────────
//
// Moved VERBATIM from `MODEL_REGISTRY` in slate/src/shared/pricing.ts on
// 2026-08-16. A relocation, not a re-derivation — the three slates-api checkers
// prove it (see the header).

// Provider list rates per billed second at 16:9. See slates-api/PRICING.md.
export const SEEDANCE_26: Readonly<Record<string, {
  byteplusId: string
  falRoot: string
  byteplus: { base: Record<string, number>; vref: Record<string, number> }
  evolink: { base: Record<string, number>; vref: Record<string, number> }
  fal: { base: Record<string, number>; vref: Record<string, number> }
} | undefined>> = {
  'seedance-2.6': {
    byteplusId: 'dreamina-seedance-2-6-261215',
    falRoot: 'bytedance/seedance-2.6',
    byteplus: { base: { '720p': 0.253, '1080p': 0.622, '4k': 1.011 }, vref: { '720p': 0.1512, '1080p': 0.37422, '4k': 0.62208 } },
    evolink: { base: { '720p': 0.293 * 1.1, '1080p': 0.721 * 1.1, '4k': 1.164 * 1.1 }, vref: { '720p': 0.176 * 1.1, '1080p': 0.434 * 1.1, '4k': 0.716 * 1.1 } },
    fal: { base: { '720p': 0.50544, '1080p': 1.24416, '4k': 2.02176 }, vref: { '720p': 0.3024, '1080p': 0.74844, '4k': 1.24416 } },
  },
  'seedance-2.6-flash': {
    byteplusId: 'dreamina-seedance-2-6-flash-261215',
    falRoot: 'bytedance/seedance-2.6/flash',
    byteplus: { base: { '480p': 0.050, '720p': 0.102, '1080p': 0.204 }, vref: { '480p': 0.030744, '720p': 0.06048, '1080p': 0.1215 } },
    evolink: {
      base: { '480p': 0.059 / 0.8 * 1.1, '720p': 0.115 / 0.8 * 1.1, '1080p': 0.232 / 0.8 * 1.1 },
      vref: { '480p': 0.037 / 0.8 * 1.1, '720p': 0.069 / 0.8 * 1.1, '1080p': 0.138 / 0.8 * 1.1 },
    },
    fal: { base: { '720p': 0.20304, '1080p': 0.40824 }, vref: { '720p': 0.12096, '1080p': 0.243 } },
  },
}

/**
 * The reference-video seconds a Seedance take bills on top of its output, from
 * the ceiled combined reference seconds. The one home of the rule: the server,
 * the desktop quote and the agent quote all call it.
 *   - EvoLink (`face` true) bills the longer of input and output.
 *   - BytePlus (`face` false) bills at least two thirds of the output, rounded
 *     up, on 2.5 and 2.6. Its calculator's rows: slates-api docs/seedance-2-6-and-happywan-4k.md.
 *   - fal (`face` 'real') bills the input as given.
 */
export function seedanceBilledInputSeconds(model: string, face: boolean | 'real' | undefined, input: number, output: number): number {
  if (input <= 0) return 0
  if (face === true && model !== 'seedance-2.5-edit') return Math.max(input, output)
  if ((SEEDANCE_26[model] || model === 'seedance-2.5') && !face) return Math.max(input, Math.ceil((output * 2) / 3))
  return input
}

/**
 * Whether the prompt's words can turn a take with references into an edit, or
 * fail it. Every route of Seedance 2.5, 2.6 and Flash: a request that names its
 * task (`omni_reference_task_type`) is still checked against the words, so
 * "remove the tripod" in a new take disagrees with the task and is refused.
 * `_face` no longer changes the answer; the released app still passes it.
 */
export function seedanceReadsTaskFromPrompt(model: string, _face?: boolean | 'real'): boolean {
  return model === 'seedance-2.5' || !!SEEDANCE_26[model]
}

export const HAPPYWAN_4K_OUTPUT_RATE = 0.51
export const HAPPYWAN_4K_INPUT_RATE = 0.31

export function happyWanCostKey(resolution: string, output: number, input = 0): string {
  if (input <= 0) return `happywan-${resolution}-${output}s`
  if (resolution === '4k') return `happywan-vref-4k-${output}s-in${input}s`
  return `happywan-vref-${resolution}-${input + output}s`
}

const SEEDANCE_26_COMMON: ModelCapability = {
  maxPromptLength: 4000,
  aspectRatios: SEEDANCE_ASPECT_RATIOS,
  duration: { min: 4, max: 30, mode: 'continuous' },
  maxReferenceVideoSeconds: 30,
  maxReferenceAudioSeconds: 30,
  referenceVideoFps: { min: 24, max: 60 },
  referenceVideoSecondsBasis: 'billed',
  minReferenceVideoSeconds: 2,
}

export const MODEL_CAPABILITIES: Record<string, ModelCapability> = {
  // ── Image models ───────────────────────────────────────────────────────────

  // fal Nano Banana 3 generate/edit OpenAPI, 2026-12-08. Slates defaults to
  // 2K and caps edit references at 14 (fal declares no array maximum).
  'nano-banana-3': {
    defaultImageResolution: '2k',
    imageResolutions: [...NB3_RESOLUTIONS],
    aspectRatios: FULL_ASPECT_RATIOS,
    maxRefImages: 14,
    maxBatchImages: 4,
    transparentBackground: true,
  },

  // `gpt-image-2` WAS HERE AND IS DELIBERATELY GONE (retired 2026-09-09).
  //
  // An earlier pass kept the row so that a Shot saved before the swap could
  // still resolve its caps by stored id. That was the wrong fix and the
  // desktop refuses it: `pricing.ts` throws at MODULE LOAD for any capability
  // row with no MODEL_REGISTRY entry, because an orphan row makes THIS op
  // advertise, validate and quote a model the desktop can no longer render —
  // the agent passes every gate and then hits 'Unsupported model' at the
  // handler.
  //
  // Old Shots are handled where they are READ instead: `migrateGptImageModel`
  // in slate/src/shared/pricing.ts rewrites the stored id to Flare inside
  // `transform` (slate/src/main/storage/shots.ts), the one place a DB row
  // becomes a Shot. That is strictly better than keeping the row — the Shot
  // comes back FIREABLE on a live model, rather than merely openable on a dead
  // one. Do not re-add this row to make a stale id resolve; migrate it.

  // GPT Image 2.6 (fal `openai/gpt-image-2.6/{flare|sunburst}/{text-to-image|edit}`),
  // replacing 2.5 on 2026-11-10 (Eric). Every field Slates sends has the same
  // type, bounds and default as on 2.5 (fal OpenAPI, ripped verbatim to
  // second-brain/business/projects/slates/provider-docs/fal-gpt-image-2-6-openapi-schemas.md;
  // the diff is in second-brain plans/2026-11-10-slates-gpt-image-2-6-swap.md).
  // The 2.5 ids are in RETIRED_MODELS below.
  //
  // 16 references IS fal's documented ceiling rather than a number of ours:
  // `image_urls` carries `maxItems: 16` on both edit endpoints.
  //
  // 🚨 IT WAS 10 UNTIL 2026-09-09, AND 10 WAS NEVER ANYBODY'S LIMIT. The
  // comment here used to call it "the 10-reference ceiling ... unchanged by the
  // version bump", which reads as a verified fal constraint and was not one —
  // nobody had checked. Six reference slots were being given away, worst on
  // Sunburst, whose entire reason for shipping is multi-reference edit work.
  // Raised by Eric 2026-09-09 ("did we go completely full-on with all of the
  // options on fal?").
  //
  // The five aspect ratios ARE a product choice; fal takes any custom size
  // inside its own bounds (see GPT_IMAGE_25_SIZES in slate/src/shared/
  // pricing.ts). Two SLATES caps sit outside this file and are not model
  // limits either: the MCP's 4,000-character prompt against fal's 32,000, and
  // image quantity, which is a fan-out and has no provider ceiling at all.
  'gpt-image-2-6-flare': {
    defaultImageResolution: '2k',
    imageResolutions: ['2k', '3k', '4k'],
    aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
    maxRefImages: 16,
  },

  'gpt-image-2-6-sunburst': {
    defaultImageResolution: '3k',
    imageResolutions: ['2k', '3k', '4k'],
    aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
    maxRefImages: 16,
  },

  // FLUX 3 Image (fal `blackforestlabs/flux-3/text-to-image` and `/edit-image`),
  // replacing FLUX.2 Max 2026-10-23 (Eric). Read off fal's OpenAPI rip
  // 2026-10-23 (provider-docs/fal-flux-3-image-openapi-schemas.md): an
  // `aspect_ratio` enum holding all ten of ours, a `resolution` tier
  // (`FLUX_3_RESOLUTIONS` above maps our rungs onto it) and edit `image_urls`
  // `maxItems: 10`. Default 1k, as FLUX.2 Max defaulted (a product choice).
  // `flux-2-max` left this table the same day; its stored ids migrate here.
  'flux-3': {
    defaultImageResolution: '1k',
    imageResolutions: ['1k', '2k', '4k'],
    aspectRatios: FULL_ASPECT_RATIOS,
    maxRefImages: 10,
  },

  // Seedream 5.5 on BytePlus ModelArk direct (`dola-seedream-5-5-261028`),
  // replacing Seedream 5 Lite 2026-11-16 (Eric) and THE DEFAULT IMAGE SEAT
  // (MODEL_FACTS tier). Read off the ModelArk API reference, ripped 2026-11-16
  // (provider-docs/byteplus-seedream-5-5-docs.md): "Seedream 5.5 ... support up
  // to 10 reference images"; aspect ratio [1/16, 16] covers all ten of ours.
  // Rungs and sizes: SEEDREAM_5_5_SIZES above. Default 3k (2816 px wide at
  // 16:9; Eric, 2026-11-16: "Why wouldn't we make the default 3K? It's cheap
  // enough"); 2k is the cheaper option. 5 Lite is in RETIRED_MODELS below.
  'seedream-5-5': {
    defaultImageResolution: '3k',
    imageResolutions: ['2k', '3k'],
    aspectRatios: FULL_ASPECT_RATIOS,
    maxRefImages: 10,
  },

  // ── Kling 4.5 Preview (fal `kling/v4.5-preview/{text,image,reference,draft}-to-video`) ──
  //
  // Replaces Kling 3.0 (all 4 generate seats + both O3 Edit seats) and Kling 4.0
  // on 2026-12-21 (Eric). Every value read off fal's live OpenAPI (re-fetched
  // 2026-12-21): 3–45s whole seconds (schema default 10; Slates default 5),
  // 480p Draft Mode (converts to 1080p via draft-to-video before draft_expires_at,
  // ~1 hour in live responses) or 1080p direct, sound always on, start frame /
  // end frame / both (`@image_1` / `@image_2`; prompt required whenever end frame
  // is set, optional with start frame alone), weighted 52k/22k prompt limit, no
  // reference video/audio or edit endpoints in preview.
  // reference-to-video (OpenAPI 2026-12-25): `image_urls` 1 to 9, cited `@Image1`,
  // a required prompt, its own aspect_ratio and no frame field, so frames and
  // reference images never travel together.
  'kling-v4.5': {
    maxPromptLength: 52000,
    maxIngredientImages: 9,
    maxReferenceFilesTotal: 9,
    citationNotation: 'tags',
    standaloneLastFrame: true,
    promptOptionalWithFirstFrame: true,
    promptRequiredWithLastFrame: true,
    aspectRatios: KLING_V4_5_ASPECT_RATIOS,
    videoResolution: { options: ['480p', '1080p'], default: '1080p' },
    draftFinishResolutions: ['1080p'],
    duration: { min: 3, max: 45, mode: 'continuous', default: 5 },
  },

  // ── Gemini Omni Flash 1.2 ──────────────────────────────────────────────────
  //
  // fal `google/gemini-omni-flash/v1.2/{text-to-video,image-to-video,
  // reference-to-video,edit}`, replacing 1.1 on 2026-11-10 (Eric: "Yes, same
  // release"). The 1.1 ids `omni-flash` / `omni-flash-edit` are in
  // RETIRED_MODELS below. Rips, read 2026-11-10: second-brain/business/projects/
  // slates/provider-docs/fal-gemini-omni-flash-1-2-openapi-schemas.md (fal) and
  // google-gemini-omni-1-2-flash-docs.md (Google, the higher rung: where the two
  // differ, Google's narrower limit is the one sold). `v1.2/extend` and
  // `v1.2/upscale` are not sold.
  //
  // Resolution: fal's enum is 360p / 720p / 1080p / 4k, default 720p, on all
  // four endpoints. Google: "1080p output (upscaled)", "4K output (upscaled)".
  // 360p is NOT offered: it sits below every other row's floor and would need
  // a new resolution token in every exhaustive map.

  'omni-flash-1-2': {
    maxPromptLength: 5000,
    aspectRatios: OMNI_FLASH_ASPECT_RATIOS,
    videoResolution: { options: ['720p', '1080p', '4k'], default: '720p' },
    // fal: `duration` integer, minimum 3, maximum 15. Google: "any whole second
    // from 3 to 15 seconds".
    duration: { min: 3, max: 15, mode: 'continuous' },
    // Google: "First and last frame interpolation supports video durations from
    // 3 to 10 seconds" (fal's `end_image_url`: "the duration is capped at 10
    // seconds").
    lastFrameMaxSeconds: 10,
    // Google: "up to 6 reference images per request (up to 3 images per
    // character for up to 2 characters)". fal's `image_urls` says 10; Google's
    // six is sold. The per-character split cannot be checked (nothing says which
    // character an image shows), so the guide carries it as craft.
    maxIngredientImages: 6,
    // Google: "Videos from 11 to 15 seconds support 1 reference video (up to 3
    // seconds long), while videos from 3 to 10 seconds support up to 3 reference
    // videos (up to 3 seconds each)". fal's `reference_video_urls` says three of
    // up to 15 seconds; Google's bounds are sold. The 1-second floor is ours.
    maxReferenceVideos: 3,
    longOutputReferenceVideos: { aboveSeconds: 10, max: 1 },
    referenceVideoDuration: { min: 1, max: 3 },
    maxReferenceVideoSeconds: 9,
    // No combined ceiling is published, so the total is the two arms summed.
    // Google: "Uploading audio inputs or audio references is unsupported".
    maxReferenceFilesTotal: 9,
    // fal's v1.2 image-to-video takes `aspect_ratio` (16:9 / 9:16, default
    // 16:9), so the ratio is a real parameter beside a start frame.
    aspectRatioWithFirstFrame: 'always',
    // fal's v1.2 reference-to-video takes `image_urls` and `reference_video_urls`
    // together and has no frame slot: a start frame is sent as reference image 1
    // beside reference images or reference videos, and a last frame is refused.
    firstFrameRidesAsReference: true,
  },

  'omni-flash-1-2-edit': {
    maxPromptLength: 5000,
    aspectRatios: OMNI_FLASH_ASPECT_RATIOS,
    // fal's v1.2 edit takes `resolution`, same enum and default; no duration
    // parameter, so the output follows the source clip.
    videoResolution: { options: ['720p', '1080p', '4k'], default: '720p' },
    // Source clip: fal, "Must be at most 15 seconds long"; Google, "input videos
    // for editing must be 15 seconds or less". The 3-second floor is Google's
    // output minimum ("Output video 3s-15s").
    duration: { min: 3, max: 15, mode: 'continuous' },
    // fal's v1.2 edit has no reference field. Google: reference videos "are only
    // supported when generating a new video, not when editing".
    maxIngredientImages: 0,
  },

  // ── HappyWan (Alibaba, on fal — replaced Wan 3.0 on 2026-12-07) ──────────
  //
  // Every value READ OFF fal's live OpenAPI and Alibaba Cloud Model Studio docs,
  // ripped 2026-12-07 (second-brain business/projects/slates/provider-docs/
  // fal-happywan-openapi-schemas.md and alibaba-happywan-docs.md):
  //   alibaba/happy-wan/{text-to-video,image-to-video,reference-to-video}
  // HappyWan Prime (`alibaba/happy-wan/prime/*`, faster at +40%) and edit/extend
  // endpoints are excluded at the allowlist. `wan-3.0` is in RETIRED_SEATS;
  // slates-api keeps its keys billable for older desktops. Frames and references
  // never mix.

  'happywan': {
    soundCanBeDisabled: true,
    standaloneLastFrame: true,
    maxPromptLength: 20000,
    aspectRatios: HAPPYWAN_ASPECT_RATIOS,
    // 4K uses HappyWan Prime. All lower resolutions use HappyWan Standard.
    videoResolution: { options: ['480p', '720p', '1080p', '4k'], default: '720p' },
    // integer 2-45, or null ("smart duration", refused server-side).
    duration: { min: 2, max: 45, mode: 'continuous' },
    // fal reference-to-video OpenAPI: maxItems 50 images, 10 videos (2-45s each,
    // 24-60 fps, <=100 MB, 45s total), 10 audio (2-45s each, <=15 MB, 45s total);
    // Alibaba API ref: up to 70 reference inputs combined. Exact 45s cap (no 0.05s slack).
    maxIngredientImages: 50,
    maxReferenceVideos: 10,
    maxReferenceAudio: 10,
    maxReferenceFilesTotal: 70,
    referenceVideoDuration: { min: 2, max: 45 },
    referenceAudioDuration: { min: 2, max: 45 },
    maxReferenceVideoSeconds: 45,
    maxReferenceAudioSeconds: 45,
    referenceSecondsTolerance: 0,
    maxReferenceVideoBytes: 100_000_000,
    referenceVideoFps: { min: 24, max: 60 },
    // The One run film (2026-12-27): a 20s take followed its grey 3D plan throughout.
    previsSupport: 'supported',
  },

  // ── Muse Video 2 (Meta, on fal — added 2026-12-17) ────────────────────────
  //
  // Every value READ OFF fal's OpenAPI for meta/muse-video-2/{text-to-video,
  // image-to-video,reference-to-video,video-to-video,continue-video} and Meta's
  // API page and guide, ripped 2026-12-17 (agent-scratch
  // 2026-12-17-muse-video-2/rips: openapi-*.json, meta-muse-video.md,
  // meta-skills-muse-video-2-guide.md). One generate seat routes by inputs:
  // nothing → t2v, a first frame alone → i2v, reference images or audio or a
  // last frame → r2v, a reference video → v2v. Resolution is `const: 720p` on
  // all five; sound is always generated (no toggle); no seed, no negative prompt.

  'muse-video-2': {
    // image-to-video `prompt.maxLength` 9964 (the other four take 10000).
    maxPromptLength: 9964,
    aspectRatios: MUSE_VIDEO_2_ASPECT_RATIOS,
    videoResolution: { options: ['720p'], fixed: '720p' },
    // `duration` integer 4-30 on all five. Meta: "Default 10", "About 10
    // seconds is the sweet spot" (fal's schema default is 5).
    duration: { min: 4, max: 30, mode: 'continuous', default: 10 },
    // reference_image_urls maxItems 20, reference_audio_urls maxItems 5 (r2v,
    // v2v); video_urls maxItems 5, "Each must be at least 4 seconds and all
    // together at most 30 seconds" (v2v). Audio: "only the first 30 seconds of
    // each are used", refused past 30s rather than truncated; no floor is
    // published, so 1s. No combined file cap is published.
    maxIngredientImages: 20,
    maxReferenceVideos: 5,
    maxReferenceAudio: 5,
    referenceVideoDuration: { min: 4, max: 30 },
    referenceAudioDuration: { min: 1, max: 30 },
    // Meta: videos "up to 192 MiB" each; fal publishes no byte limit of its own.
    maxReferenceVideoBytes: 192 * 1024 * 1024,
    maxReferenceVideoSeconds: 30,
    // No published totals: derived as count x per-clip max (5 x 30s audio) and
    // the sum of the per-modality caps (20 + 5 + 5).
    maxReferenceAudioSeconds: 150,
    maxReferenceFilesTotal: 30,
    referenceSecondsTolerance: 0,
    // fal v2v: "$0.08 per second of input video processed (summed across inputs)".
    referenceVideoRounding: 'total',
    // image-to-video `aspect_ratio` is optional ("closest to the input image");
    // reference-to-video takes it with a default of 16:9.
    aspectRatioWithFirstFrame: 'with-references',
    // reference-to-video has no frame fields; reference_image_urls carries
    // "characters, products, places, first frames". Meta guide § 3 Keyframes:
    // "Say that the clip opens directly on it", "identify the last frame".
    standaloneLastFrame: true,
    firstFrameRidesAsReference: true,
    lastFrameRidesAsReference: true,
    frameReferenceLines: { first: 'The clip opens directly on {image}.', last: 'The clip ends on {image}.' },
    // prompt: "Refer to inputs as @Image1, @Image2, ... @Video1, ... @Audio1".
    citationNotation: 'tags',
    previsSupport: 'poor',
    // Meta's guide § 7 documents 3D previs to video; Slates has not tested it.
    previsUnsupportedReason: 'Muse Video 2 is documented for previs-to-video, but Slates has not verified it; route previs clips to happywan.',
  },

  // video-to-video with the source as `@Video1`.
  'muse-video-2-edit': {
    maxPromptLength: 10000,
    aspectRatios: MUSE_VIDEO_2_ASPECT_RATIOS,
    videoResolution: { options: ['720p'], fixed: '720p' },
    // Output `duration` 4-30. Meta: "For a same-length edit, set them to match the clip".
    duration: { min: 4, max: 30, mode: 'continuous', default: 10 },
    // video_urls: "Each must be at least 4 seconds and all together at most 30 seconds".
    sourceClip: { min: 4, max: 30, outputDefaultsToSource: true },
    referenceSecondsTolerance: 0,
    maxIngredientImages: 20,
    maxReferenceAudio: 5,
    referenceAudioDuration: { min: 1, max: 30 },
    // Meta: videos "up to 192 MiB" each; fal publishes no byte limit of its own.
    maxReferenceVideoBytes: 192 * 1024 * 1024,
    // 20 images + 5 audio + the source clip, which composition counts as a reference video; 5 x 30s of audio.
    maxReferenceAudioSeconds: 150,
    maxReferenceFilesTotal: 26,
    citationNotation: 'tags',
  },

  // continue-video: `video_url` "at least 4 seconds long. Only its last 30
  // seconds are sent. The output contains only the new clip."
  'muse-video-2-continue': {
    maxPromptLength: 10000,
    aspectRatios: MUSE_VIDEO_2_ASPECT_RATIOS,
    videoResolution: { options: ['720p'], fixed: '720p' },
    duration: { min: 4, max: 30, mode: 'continuous', default: 10 },
    sourceClip: { min: 4, tailSeconds: 30 },
    referenceSecondsTolerance: 0,
    maxIngredientImages: 20,
    maxReferenceAudio: 5,
    referenceAudioDuration: { min: 1, max: 30 },
    // Meta: videos "up to 192 MiB" each; fal publishes no byte limit of its own.
    maxReferenceVideoBytes: 192 * 1024 * 1024,
    // 20 images + 5 audio + the source clip, which composition counts as a reference video; 5 x 30s of audio.
    maxReferenceAudioSeconds: 150,
    maxReferenceFilesTotal: 26,
    citationNotation: 'tags',
    // Meta API page: "naming a soundtrack to copy in a request with
    // `previous_video` fails the job with `invalid_request`".
    refusesAudioCopyLine: true,
  },

  // ── MAGI-2 (added 2026-11-26) ─────────────────────────────────────────────
  //
  // Every value READ OFF Kie's schemas for magi-2/{text,image,reference}-to-video,
  // ripped 2026-11-25 (second-brain business/projects/slates/provider-docs/
  // kie-magi-2-docs.md). Frames ride image-to-video and references ride
  // reference-to-video; the two never travel together. No aspectRatioWithFirstFrame:
  // the image-to-video request has no ratio field.

  'magi-2': {
    batchPaused: true,
    soundCanBeDisabled: true,
    promptOptionalWithFirstFrame: true,
    referenceSecondsTolerance: 0,
    previsSupport: 'poor',
    previsUnsupportedReason: 'MAGI-2 ignored grey-box Blender blocking camera and subject paths in testing; route previs clips to happywan.',
    maxPromptLength: 15000,
    aspectRatios: MAGI_2_ASPECT_RATIOS,
    // resolution enum is `1080p` alone on all three endpoints.
    videoResolution: { options: ['1080p'], fixed: '1080p' },
    // duration: integer 4-30 on all three endpoints.
    duration: { min: 4, max: 30, mode: 'continuous' },
    // reference_image_urls maxItems 10, reference_video_urls maxItems 5 and
    // reference_audio_urls maxItems 5; each clip 2-30 s and 30 s per type.
    // References are not billed, so the combined seconds count 'actual'.
    maxIngredientImages: 10,
    maxReferenceVideos: 5,
    maxReferenceAudio: 5,
    maxReferenceFilesTotal: 20,
    referenceVideoDuration: { min: 2, max: 30 },
    referenceAudioDuration: { min: 2, max: 30 },
    maxReferenceVideoSeconds: 30,
    maxReferenceAudioSeconds: 30,
  },

  // ── Seedance ───────────────────────────────────────────────────────────────

  'seedance-2': {
    maxPromptLength: 4000,
    aspectRatios: SEEDANCE_ASPECT_RATIOS,
    videoResolution: { options: ['480p', '720p', '1080p', '4k'], default: '1080p' },
    duration: { min: 4, max: 15, mode: 'continuous' },
    referenceVideoFps: { min: 24, max: 60 },
    maxIngredientImages: 9,
    maxReferenceVideos: 3,
    maxReferenceAudio: 3,
    // 12, and it is the FAL ceiling — not a BytePlus one. SETTLED 2026-08-10
    // against both providers' primary sources; do not "correct" it to 15.
    //
    //   BytePlus ModelArk (first party, docs → Multimodal reference):
    //     "You can combine the following modal content as needed…
    //      Images: 0–9 images · Videos: 0–3 videos · Audio: 0–3 audios"
    //     Per-arm ranges, combined AS NEEDED. No total is stated anywhere, so
    //     on BytePlus the effective maximum really is 9+3+3 = 15.
    //   fal live OpenAPI (bytedance/seedance-2.0/reference-to-video):
    //     same per-arm maxItems 9/3/3, PLUS an explicit
    //     "Total files across all modalities must not exceed 12."
    //   EvoLink (the third route): publishes NO numeric reference limits at
    //     all — checked 2026-08-10. Genuinely unknown, not assumed to be 15.
    //
    // So the providers that DO state a total disagree, and 12 binds because
    // **a single generation can change providers after the user has approved
    // it**: the real-face consent cascade resubmits an EvoLink rejection to fal
    // mid-flight. A 15-file composition would be quoted, accepted, rejected by
    // ByteDance's real-person classifier, re-quoted through the consent
    // interstitial, and only THEN refused by fal for a reason the user was
    // never shown. 12 is the minimum of the two documented ceilings, with the
    // third unknown — so it is a floor on what is safe, not a proven optimum.
    //
    // The older "the modalities trade against each other" reading was a guess
    // at why fal states 12; it is not what BytePlus documents. The "15" in the
    // 2.5 plan's capability table was a SUM, not a figure anyone read.
    // (2.5 is unaffected: fal states 50 and 30+10+10 = 50, so both agree.)
    maxReferenceFilesTotal: 12,
    maxReferenceVideoSeconds: 15,
    maxReferenceAudioSeconds: 15,
    // The vref key bills each clip rounded up, and its ladder ends at the cap
    // plus the longest output. Providers state "video refs combined 2-15s".
    referenceVideoSecondsBasis: 'billed',
    minReferenceVideoSeconds: 2,
    // The frames task sends the chosen ratio (2.5 sends `adaptive` instead).
    aspectRatioWithFirstFrame: 'always',
  },

  'seedance-2.5': {
    maxPromptLength: 4000,
    aspectRatios: SEEDANCE_ASPECT_RATIOS,
    // Keep 720p as the default: a 30s take at 1080p is ~853 credits.
    videoResolution: { options: ['480p', '720p', '1080p', '4k'], default: '720p' },
    draftFinishResolutions: ['1080p', '4k'],
    duration: { min: 4, max: 30, mode: 'continuous' },
    referenceVideoFps: { min: 24, max: 60 },
    maxIngredientImages: 30,
    maxReferenceVideos: 10,
    maxReferenceAudio: 10,
    // fal states 50 and 30+10+10 = 50, so both documented ceilings agree here.
    maxReferenceFilesTotal: 50,
    maxReferenceVideoSeconds: 30,
    maxReferenceAudioSeconds: 30,
    referenceVideoSecondsBasis: 'billed',
    minReferenceVideoSeconds: 2,
    previsSupport: 'supported',
  },

  'seedance-2.6': {
    ...SEEDANCE_26_COMMON,
    videoResolution: { options: ['720p', '1080p', '4k'], default: '720p' },
    maxIngredientImages: 30,
    maxReferenceVideos: 10,
    maxReferenceAudio: 10,
    maxReferenceFilesTotal: 50,
  },
  'seedance-2.6-flash': {
    ...SEEDANCE_26_COMMON,
    videoResolution: { options: ['480p', '720p', '1080p'], default: '720p' },
    maxIngredientImages: 10,
    maxReferenceVideos: 5,
    maxReferenceAudio: 5,
    maxReferenceFilesTotal: 20,
  },
  'seedance-2.5-edit': {
    maxPromptLength: 4000,
    aspectRatios: SEEDANCE_ASPECT_RATIOS,
    videoResolution: { options: ['480p', '720p', '1080p', '4k'], default: '720p' },
    duration: { min: 4, max: 30, mode: 'continuous' },
    // ByteDance recommends 1–5 reference images on video edits ("replace the man
    // in dark clothing in @Video 1 with @Image 2"). Wired in slate's
    // `generation/handlers/edit-video.ts` (BytePlus `role: 'reference_image'`
    // items + EvoLink `image_urls`) and V2V Video Brush / Swap Person / Location.
    referenceVideoFps: { min: 24, max: 60 },
    maxIngredientImages: 5,
    // NO multimodal reference caps, deliberately: on an edit row the clip IS the
    // canvas and arrives through `sourceVideo`, not as a reference.
  },

  // ── MiniMax H3 (three seats on fal — base and Max added 2026-08-27, Max
  //    Turbo 2026-09-29) ─────────────────────────────────────────────────────
  //
  // Every value below is READ OFF fal's live OpenAPI, fetched 2026-08-27, and
  // re-read 2026-09-29 for the Max 1080p tier and the Turbo row:
  //   minimax/h3/{text-to-video,image-to-video,reference-to-video}
  //   minimax/h3-max/{text-to-video,image-to-video,reference-to-video}
  //   minimax/h3-max-turbo/{text-to-video,image-to-video} (reference-to-video 404s)
  // 🚨 CORRECTED 2026-09-09: `minimax/h3-max/reference-to-video` DOES exist —
  // 9 images, 3 videos, 3 audio. The earlier note here said it 404s; the schema
  // had never been read. Both rows now declare the full omni-reference set, and
  // every cap on the Max row was re-read on the Max endpoint rather than copied
  // down from the base row.
  //
  // 🚨 NEVER PREFIX-MATCH THESE THREE IDS. `minimax-h3-max-turbo` starts with
  // `minimax-h3-max`, which starts with `minimax-h3`, so any `startsWith`
  // swallows a row into its neighbour's branch — a different ladder AND a
  // different price at the tiers they share. Every lookup downstream is an
  // exact-id map, not a prefix.

  'minimax-h3': {
    maxPromptLength: 7000,
    // fal reference-to-video schema, 2026-09-09: each audio clip is 2-15s.
    referenceAudioDuration: { min: 2, max: 15 },
    referenceVideoDuration: { min: 2, max: 15 },
    aspectRatios: MINIMAX_H3_ASPECT_RATIOS,
    // The full ladder. 480p/768p are NATIVE generation modes; 2K and 4K upscale
    // a 768p base result through H3-Regenerate-2K, which is API-only and not in
    // the open weights — that is why fal can undercut list at the bottom two
    // tiers and matches it exactly at the top two.
    //
    // DEFAULT 768p, NOT fal's own default of 2K. 768p is the tier the model was
    // trained to output and the one every benchmark quotes; 2K is a 2.2x price
    // step and 4K a 2.7x step, and reaching a tier is a different decision from
    // defaulting to it (same reasoning that keeps Seedance 2.5 on 720p).
    videoResolution: { options: ['480p', '768p', '2k', '4k'], default: '768p', upscaledFrom: { '2k': '768p', '4k': '768p' } },
    // 5, not 4. MiniMax's own model card says 4-15s; fal's schema — which is
    // what our request actually hits — says `minimum: 5`. The endpoint wins.
    duration: { min: 5, max: 15, mode: 'continuous' },
    // Ref2VA omni-reference caps, verbatim from the reference-to-video schema:
    // reference_image_urls maxItems 9, reference_video_urls maxItems 3,
    // reference_audio_urls maxItems 3, and in every one of the three
    // descriptions: "Reference images, videos, and audio clips must add up to
    // at most 12 files."
    maxIngredientImages: 9,
    maxReferenceVideos: 3,
    maxReferenceAudio: 3,
    maxReferenceFilesTotal: 12,
    // COMBINED, not per clip. fal states "2-15 seconds each, combined duration
    // at most 15 seconds" for both media arms — so the per-clip floor of 2s is
    // the shared reference-video minimum already enforced by the composer, and
    // 15 is the sum these fields have always meant.
    maxReferenceVideoSeconds: 15,
    maxReferenceAudioSeconds: 15,
  },

  'minimax-h3-max': {
    maxPromptLength: 7000,
    // fal reference-to-video schema, 2026-09-09: each audio clip is 2-15s.
    referenceAudioDuration: { min: 2, max: 15 },
    referenceVideoDuration: { min: 2, max: 15 },
    aspectRatios: MINIMAX_H3_ASPECT_RATIOS,
    // 🚨 REFERENCES LANDED 2026-09-09, AFTER A FALSE CLAIM WAS RETIRED. This row
    // shipped from v1.5.5 declaring zero reference capacity because a comment
    // asserted `minimax/h3-max/reference-to-video` "returns 404". It does not.
    // Nobody had read the schema. The rip is at
    // second-brain/business/projects/slates/provider-docs/fal-minimax-h3-openapi-schemas.md
    //
    // Caps verbatim from that endpoint's schema: reference_image_urls maxItems
    // 9, reference_video_urls maxItems 3, reference_audio_urls maxItems 3, and
    // in all three descriptions: "Reference images, videos, and audio clips
    // must add up to at most 12 files."
    //
    // These MATCH the base row exactly — and they were re-read on this endpoint
    // rather than copied across, because "same as the row above" is the tell
    // this whole file exists to delete.
    maxIngredientImages: 9,
    maxReferenceVideos: 3,
    maxReferenceAudio: 3,
    maxReferenceFilesTotal: 12,
    // "2-15 seconds each, combined duration at most 15 seconds" on BOTH media
    // arms — quoted off this endpoint, not inherited.
    maxReferenceVideoSeconds: 15,
    maxReferenceAudioSeconds: 15,
    // 1080P is on all three h3-max endpoints' enum (fal schema, 2026-09-09 and
    // 2026-09-29), described as "1080P latent refinement from a native 768P
    // source": a refinement, not a native generation and not base H3's
    // 2K/4K upscaler. It was keyed 2026-09-09 and pulled 2026-09-10 because the
    // 1080p video-reference token rate was unpublished; fal now states it
    // (see MINIMAX_MAX_REFERENCE). Default stays 768p, the native tier.
    videoResolution: { options: ['480p', '768p', '1080p'], default: '768p' },
    duration: { min: 5, max: 15, mode: 'continuous' },
  },

  'minimax-h3-max-turbo': {
    maxPromptLength: 7000,
    aspectRatios: MINIMAX_H3_ASPECT_RATIOS,
    // fal schema for both Turbo endpoints, 2026-09-29: enum
    // ["480P","768P","1080P"], default "768P", the same 1080P "latent
    // refinement from a native 768P source" as the Max row.
    videoResolution: { options: ['480p', '768p', '1080p'], default: '768p' },
    // duration: integer, minimum 5, maximum 15, default 5 (both endpoints).
    duration: { min: 5, max: 15, mode: 'continuous' },
    // NO reference capacity: `minimax/h3-max-turbo/reference-to-video` returns
    // 404 from fal's OpenAPI endpoint (2026-09-29), and neither published
    // endpoint carries a reference array. Start and end frames ride
    // image-to-video and live in MODEL_REGISTRY.features.lastFrame.
    maxIngredientImages: 0,
  },

  // ── Audio ──────────────────────────────────────────────────────────────────
  //
  // `aspectRatios: []` is deliberate, not an oversight: audio has no frame, and
  // an empty list is what makes the desktop composer HIDE the ratio control
  // instead of offering a meaningless one. Duration for these two lives in
  // `MODEL_REGISTRY.audio.durationSeconds` alongside the billing bounds, which
  // are mirrored in three repos and locked by `pricing-consistency-check.mjs` §4
  // — moving them here would split one clamp across two files.

  // Seed Audio 1.5 (fal `bytedance/seed-audio-1.5/text-to-audio`), replacing
  // Seed Audio 1.0 on 2026-12-08 (Eric). Read off fal's OpenAPI rip 2026-12-08
  // (second-brain/business/projects/slates/provider-docs/fal-seed-audio-1-5-and-seed-tts-3-openapi-schemas.md):
  // prompt max 10,000, up to 6 reference audio clips (2-30s each, <=180s combined)
  // XOR 1 reference image, 44.1 kHz default, `voice` and `multilingual` removed.
  // `seed-audio` is in RETIRED_SEATS; slates-api keeps its keys billable for older desktops.
  'seed-audio-1.5': {
    maxPromptLength: 10000,
    aspectRatios: [],
    // ONE image XOR up to 6 audio clips; the XOR and 6-clip cap are enforced by
    // `validateComposition` and `slates_generate_audio`.
    maxRefImages: 1,
  },

  'eleven-sfx': {
    maxPromptLength: 450,
    aspectRatios: [],
  },

  // ── Text-to-speech ─────────────────────────────────────────────────────────
  //
  // ⚠️ NO `durationSeconds` HERE, and that is the shape of the surface rather
  // than an omission: speech length falls out of the text, so TTS rows bill on
  // characters and have no duration dimension at all. Every derivation that
  // switches on an audio surface must read the BILLING UNIT, never assume one.

  // Seed TTS 3.0 on BytePlus direct (`dola-seed-tts-3.0`, added 2026-12-08 as
  // the default voice seat beside Inworld TTS-2). Read off BytePlus Seed Speech
  // docs, ripped 2026-12-08 (provider-docs/byteplus-seed-tts-3-0-docs.md):
  // text max 10,000 chars (Han/Chinese characters count as 2 billable chars in
  // `promptLengthFor`), 82 Audio Tags over HTTP streaming, persistent Voice
  // Replication 2.0 cloning (10-60s clean audio, <=10 MB, no voice-design API).
  'seed-tts-3': {
    aspectRatios: [],
    maxCharacters: 10000,
    voiceClone: {
      minSeconds: 10,
      maxSeconds: 60,
      maxBytes: 10 * 1024 * 1024,
      formats: ['wav', 'mp3', 'ogg', 'm4a', 'aac'],
      clonesPerMinute: 10,
      maxStoredVoices: 0,
    },
  },

  // Inworld Realtime TTS-2: stays live alongside Seed TTS 3.0 and owns voice
  // design from a description (`designPromptChars`). `maxCharacters` (2,000) is
  // MEASURED against the live API.
  'inworld-tts-2': {
    aspectRatios: [],
    maxCharacters: 2000,
    voiceClone: {
      // 5-15s of reference audio, ≤4 MB per sample — the vendor's documented
      // spec, and a 12.6s / 555 KB sample cloned successfully against it.
      minSeconds: 5,
      maxSeconds: 15,
      maxBytes: 4 * 1024 * 1024,
      formats: ['wav', 'mp3', 'webm'],
      // 🚨 MEASURED, and it appears in no documentation: the third clone inside
      // one minute returned 429 "limit: 2, time window: m". This is workspace-
      // wide, so it is shared across every Slates user.
      clonesPerMinute: 2,
      maxStoredVoices: 100,
      // Measured: the design endpoint rejects a prompt outside these bounds by
      // name ("design_prompt (Voice Description) must be between 7 and 1000").
      designPromptChars: { min: 7, max: 1000 },
    },
  },
}

// ── Retired seats ────────────────────────────────────────────────────────────

// The one list of retired seats lives in its own leaf, re-exported here so
// `@slatesvideo/shared/model-capabilities` importers read it where they always did.
export { RETIRED_MODELS, RETIRED_SEATS, HISTORY_MODEL_LABELS, type RetiredSeat } from './retired-models.js'

/**
 * The retired seat a cost key bills, or null when the key belongs to a current
 * row or to no row. A key is its row's id, alone or followed by `-` and its
 * dimensions, and the longest such id wins: `nano-banana-2-1-1k` is Nano Banana
 * 2.1 at 1K, and `nano-banana-2-1k` is the retired Nano Banana 2 at 1K.
 */
export function retiredModelOfKey(key: string): string | null {
  let bestLen = 0
  let bestRetired: string | null = null
  for (const id of Object.keys(MODEL_CAPABILITIES)) {
    if ((key === id || key.startsWith(`${id}-`)) && id.length > bestLen) {
      bestLen = id.length
      bestRetired = null
    }
  }
  for (const [id, seat] of Object.entries(RETIRED_SEATS)) {
    for (const prefix of [id, ...(seat.keyPrefixes ?? [])]) {
      if ((key === prefix || key.startsWith(`${prefix}-`)) && prefix.length > bestLen) {
        bestLen = prefix.length
        bestRetired = id
      }
    }
  }
  return bestRetired
}

// ── Queries ──────────────────────────────────────────────────────────────────

export function getModelCapability(model: string): ModelCapability | undefined {
  return MODEL_CAPABILITIES[model]
}

/**
 * The voice-cloning spec for a TTS surface, or undefined for anything else.
 *
 * Exists so the desktop reads the reference-audio bounds, the design-prompt
 * bounds and the clone rate limit from HERE rather than retyping them into a
 * form control. A control whose limit disagrees with the vendor's is a limit
 * the user first meets AFTER pressing the button.
 */
export function voiceCloneFor(model: string): VoiceCloneCapability | undefined {
  return MODEL_CAPABILITIES[model]?.voiceClone
}

/** Aspect ratios a model accepts, honouring the provider override. */
export function aspectRatiosFor(model: string, provider?: string): AspectRatio[] {
  const cap = MODEL_CAPABILITIES[model]
  if (!cap) return ALL_ASPECT_RATIOS
  if (provider && cap.providerAspectRatios?.[provider]) return cap.providerAspectRatios[provider]
  return cap.aspectRatios
}

/** Video resolutions a model accepts. A FIXED model reports exactly its one value. */
/** The native render an upscaled tier is made from, or undefined for a native tier. */
export function upscaledFrom(model: string, resolution: string | undefined): VideoResolution | undefined {
  if (!resolution) return undefined
  return MODEL_CAPABILITIES[model]?.videoResolution?.upscaledFrom?.[resolution as VideoResolution]
}

/** `face` 'real': the real-person route, which makes fewer sizes on some rows. */
export function videoResolutionsFor(model: string, face?: boolean | 'real'): VideoResolution[] {
  const vr = MODEL_CAPABILITIES[model]?.videoResolution
  if (!vr) return []
  const all = vr.fixed ? [vr.fixed] : vr.options
  const real = face === 'real' ? SEEDANCE_26[model]?.fal.base : undefined
  return real ? all.filter((r) => Object.hasOwn(real, r)) : all
}

/** The resolution a model would actually run at. Fixed wins; else keep a legal
 *  current value; else the model's own default. Mirrors `clampVideoResolution`. */
export function defaultVideoResolutionFor(model: string): VideoResolution | undefined {
  const vr = MODEL_CAPABILITIES[model]?.videoResolution
  if (!vr) return undefined
  return vr.fixed ?? vr.default ?? vr.options[0]
}

/**
 * Duration constraints after applying overrides.
 *
 * ⚠️ ORDER IS LOAD-BEARING and mirrors `getAvailableDurations` in
 * slate/src/shared/pricing.ts EXACTLY: mode override first (more specific),
 * resolution override only if no mode override applied. Reversing them would
 * make the desktop and the agent disagree about the same generation.
 */
export function durationsFor(
  model: string,
  opts: { videoResolution?: string; promptMode?: string } = {}
): DurationCapability | undefined {
  const base = MODEL_CAPABILITIES[model]?.duration
  if (!base) return undefined
  if (opts.promptMode && base.modeOverrides?.[opts.promptMode]) {
    return { ...base, ...base.modeOverrides[opts.promptMode] }
  }
  if (opts.videoResolution && base.resolutionOverrides?.[opts.videoResolution]) {
    return { ...base, ...base.resolutionOverrides[opts.videoResolution] }
  }
  return base
}

/**
 * Reference videos a request may carry at `duration` seconds of output: fewer
 * above the row's `longOutputReferenceVideos` threshold, else `maxReferenceVideos`.
 * Without a duration the threshold cannot apply, so the row's full cap is returned.
 */
export function maxReferenceVideosFor(model: string, duration?: number): number {
  const cap = MODEL_CAPABILITIES[model]
  const max = cap?.maxReferenceVideos ?? 0
  const long = cap?.longOutputReferenceVideos
  return long && duration != null && duration > long.aboveSeconds ? Math.min(max, long.max) : max
}

/** The longest output a request with a last frame may ask for: the row's
 *  `lastFrameMaxSeconds`, else its duration maximum. */
export function lastFrameMaxSecondsFor(model: string): number | undefined {
  const cap = MODEL_CAPABILITIES[model]
  return cap?.lastFrameMaxSeconds ?? cap?.duration?.max
}

/**
 * The limits that move with the request rather than with the model alone: the
 * output length a last frame allows, how many reference videos that length
 * allows, and each reference video's length. `referenceVideoCount` defaults to
 * the number of lengths given. A plain message naming `label`, or null. One
 * function for the desktop's composer and the agent ops, so both refuse the same
 * request before anything uploads or bills.
 */
export function checkReferenceShape(
  model: string,
  opts: {
    duration?: number
    lastFrame?: boolean
    referenceVideoCount?: number
    referenceVideoSeconds?: readonly number[]
    label?: string
  }
): string | null {
  const cap = MODEL_CAPABILITIES[model]
  if (!cap) return null
  const name = opts.label ?? model
  const lastMax = cap.lastFrameMaxSeconds
  if (opts.lastFrame && lastMax != null && opts.duration != null && opts.duration > lastMax) {
    return `${name} takes ${cap.duration?.min ?? 3}-${lastMax}s with a last frame, and ${opts.duration}s is longer. Set ${lastMax}s or less, or drop the last frame.`
  }
  const clips = opts.referenceVideoSeconds ?? []
  const count = opts.referenceVideoCount ?? clips.length
  const maxClips = maxReferenceVideosFor(model, opts.duration)
  if (count > maxClips) {
    const long = cap.longOutputReferenceVideos
    const s = (n: number) => `${n} reference video${n === 1 ? '' : 's'}`
    return long && opts.duration != null && opts.duration > long.aboveSeconds && count <= (cap.maxReferenceVideos ?? 0)
      ? `${name} takes ${s(long.max)} on a clip over ${long.aboveSeconds}s (up to ${cap.maxReferenceVideos} at ${long.aboveSeconds}s or less), and this has ${count}. Set ${long.aboveSeconds}s or less, or remove ${count - maxClips}.`
      : `${name} takes at most ${s(maxClips)}, and this has ${count}.`
  }
  return checkReferenceSeconds(model, 'video', clips, { label: name }).error
}

/**
 * Frames beside reference video or audio. A reference endpoint has no frame
 * parameters, so the pair is refused, never sent with one side dropped. A row
 * that sends a first frame as reference image 1 (`firstFrameRidesAsReference`)
 * carries it there, and only its last frame has no slot. A plain message naming
 * `label`, or null. One function for the agent op, the desktop's composer and
 * the handlers.
 */
export function checkFramesWithReferenceMedia(
  model: string,
  opts: { firstFrame?: boolean; lastFrame?: boolean; referenceVideos?: number; referenceAudio?: number; label?: string }
): string | null {
  const cap = MODEL_CAPABILITIES[model]
  if (!cap || (opts.referenceVideos ?? 0) + (opts.referenceAudio ?? 0) === 0) return null
  const name = opts.label ?? model
  if (cap.firstFrameRidesAsReference) {
    return opts.lastFrame && !cap.lastFrameRidesAsReference ? `${name} takes a last frame only without references. Remove the last frame or the references.` : null
  }
  return opts.firstFrame || opts.lastFrame
    ? `${name} takes first and last frames or reference video and audio, not both: its reference endpoint has no frame slots. Remove one side.`
    : null
}

// ── Reference seconds: one rounding, one tolerance, one verdict ──────────────
//
// The agent op, the desktop's composition check, the generation handlers and
// the server's key derivations all call the functions below, so a clip set one
// layer accepts is never refused by the next.

/** A probe reads a clip a few hundredths long (an "8 second" file measures
 *  8.02), so that much over a whole second or over a ceiling is not counted. */
export const REFERENCE_SECONDS_TOLERANCE = 0.05

/** An edit's source clip is probed the same way, so it takes the same slack. */
export const EDIT_SECONDS_TOLERANCE = REFERENCE_SECONDS_TOLERANCE

/** The whole seconds a probed length counts as: up past the probe slack, so
 *  4.3s is 5 and 8.02s is 8. The one rounding every billed clip length takes;
 *  slates-api's `check:all` fails on a copy of it anywhere else. */
export function probedWholeSeconds(seconds: number): number {
  return Math.ceil(seconds - REFERENCE_SECONDS_TOLERANCE)
}

/** The whole seconds a reference-video key bills for these clips: each measured
 *  clip rounds up on its own (4.3s bills 5, 8.02s bills 8), never the sum. A
 *  length of zero or less is an unmeasured clip and adds nothing. */
export function billedReferenceSeconds(clips: readonly number[]): number {
  let total = 0
  for (const sec of clips) {
    if (Number.isFinite(sec) && sec > 0) total += Math.max(1, probedWholeSeconds(sec))
  }
  return total
}

/** The whole seconds a video edit bills for a measured source clip. An edit's
 *  output follows its source, so the row's duration window is the clip window
 *  and the probed length is held inside it. A row with no window throws: an
 *  edit priced on a guessed window bills the wrong key. */
export function billedEditSeconds(model: string, seconds: number): number {
  const window = MODEL_CAPABILITIES[model]?.duration
  if (!window) throw new Error(`billedEditSeconds: no duration capability for "${model}"`)
  return Math.min(window.max, Math.max(window.min, probedWholeSeconds(seconds)))
}

/** The source-clip window an edit row accepts: `sourceClip`, else `duration`
 *  (the output follows the source). `max` undefined = any length. */
export function editSourceBounds(model: string): { min: number; max?: number } {
  const cap = MODEL_CAPABILITIES[model]
  const window = cap?.sourceClip ?? cap?.duration
  if (!window) throw new Error(`editSourceBounds: no source window for "${model}"`)
  return { min: window.min, max: window.max }
}

/** The whole input seconds a `sourceClip` row bills for a measured source: its
 *  last `tailSeconds` at most, rounded once (`probedWholeSeconds`). */
export function editSourceBilledSeconds(model: string, seconds: number): number {
  const tail = MODEL_CAPABILITIES[model]?.sourceClip?.tailSeconds
  return probedWholeSeconds(tail != null ? Math.min(seconds, tail) : seconds)
}

/** The output seconds an edit runs: the chosen length on a `sourceClip` row
 *  (else the source length or `duration.default`), and `billedEditSeconds`
 *  wherever the output follows the source. */
export function editOutputSeconds(model: string, sourceSeconds: number, chosen?: number): number {
  const cap = MODEL_CAPABILITIES[model]
  if (!cap?.sourceClip) return billedEditSeconds(model, sourceSeconds)
  if (chosen != null) return chosen
  const fallback = cap.duration?.default
  if (cap.sourceClip.outputDefaultsToSource || fallback == null) return billedEditSeconds(model, sourceSeconds)
  return fallback
}

/** Frames a request sends as reference images, in send order: a last frame on a
 *  `lastFrameRidesAsReference` row, and a first frame on a
 *  `firstFrameRidesAsReference` row when any reference or a riding last frame
 *  travels with it. Each uses one image slot, numbered ahead of the references. */
export function frameReferenceSlots(
  model: string,
  opts: { firstFrame?: boolean; lastFrame?: boolean; referenceImages?: number; referenceVideos?: number; referenceAudio?: number }
): Array<'first' | 'last'> {
  const cap = MODEL_CAPABILITIES[model]
  const last = !!opts.lastFrame && !!cap?.lastFrameRidesAsReference
  const media = (opts.referenceImages ?? 0) + (opts.referenceVideos ?? 0) + (opts.referenceAudio ?? 0)
  const first = !!opts.firstFrame && !!cap?.firstFrameRidesAsReference && (media > 0 || last)
  return [...(first ? ['first' as const] : []), ...(last ? ['last' as const] : [])]
}

/** The composed line for each riding frame (`frameReferenceLines`), `{image}`
 *  left for the composer. Empty on a row that names no lines. */
export function frameReferenceLinesFor(model: string, slots: ReadonlyArray<'first' | 'last'>): string[] {
  const lines = MODEL_CAPABILITIES[model]?.frameReferenceLines
  return lines ? slots.map((s) => lines[s]) : []
}

/** Meta's audio-copy templates (Muse Video 2 guide § 4), with an `@AudioN` or `@VideoN` source, or
 *  "the previous video", which is how a continue prompt names its source clip. */
const COPY_SOURCE = String.raw`(?:@(?:Audio|Video)\d+\b|the previous video)`
const AUDIO_COPY_LINE = new RegExp(
  String.raw`(?:(?:copy|keep|preserve) the audio (?:from|of) ${COPY_SOURCE}|(?:keep|preserve) ${COPY_SOURCE}['’]s original audio\b|use ${COPY_SOURCE} as the (?:unaltered|unchanged) soundtrack\b)`,
  'i',
)

/** The refusal for a soundtrack-copy line on a `refusesAudioCopyLine` row, or null. */
export function audioCopyLineError(model: string, prompt: string | undefined, label: string = model): string | null {
  if (!MODEL_CAPABILITIES[model]?.refusesAudioCopyLine || !prompt || !AUDIO_COPY_LINE.test(prompt)) return null
  return `${label} cannot copy a soundtrack exactly: the request fails with that line. Remove it, or copy the audio on a new clip or an edit instead.`
}

/** Media sent under each tag family, counted the way the provider numbers them. */
export interface TaggedMediaCounts { image: number; video: number; audio: number }

/**
 * The refusal for a prompt tag (`@Image3`) naming media the request does not send, on a row whose
 * `citationNotation` is 'tags', or null. Meta: "A tag for media the request doesn't include, such as
 * `@Image3` with two images, returns `400`". A first frame sent as `image_url` is not a tagged image,
 * and a continued clip is "the previous video", never a `@Video` tag.
 */
export function mediaTagError(model: string, prompt: string | undefined, counts: TaggedMediaCounts, label: string = model): string | null {
  if (MODEL_CAPABILITIES[model]?.citationNotation !== 'tags' || !prompt) return null
  for (const [tag, kind, n] of prompt.matchAll(/(?<![A-Za-z0-9_])@(Image|Video|Audio)_?(\d+)\b/gi)) {
    const sent = counts[kind.toLowerCase() as keyof TaggedMediaCounts]
    if (Number(n) < 1 || Number(n) > sent) {
      return `${label}: the prompt cites ${tag}, but the request sends ${sent} tagged ${kind.toLowerCase()} file${sent === 1 ? '' : 's'}. Attach it or remove the tag.`
    }
  }
  return null
}

/**
 * Coherence of the fields that only mean something together. Run at load over
 * MODEL_CAPABILITIES; exported so the video-op guards check can feed it broken
 * rows as a self-test.
 */
export function capabilityRowErrors(rows: Record<string, ModelCapability>): string[] {
  const errors: string[] = []
  for (const [id, cap] of Object.entries(rows)) {
    if (cap.lastFrameRidesAsReference && !cap.firstFrameRidesAsReference) errors.push(`${id}: lastFrameRidesAsReference needs firstFrameRidesAsReference`)
    if (cap.frameReferenceLines && !cap.firstFrameRidesAsReference) errors.push(`${id}: frameReferenceLines with no frame riding as a reference`)
    for (const line of Object.values(cap.frameReferenceLines ?? {})) {
      if (!line.includes('{image}')) errors.push(`${id}: frame line "${line}" has no {image}`)
    }
    if (cap.sourceClip && !cap.duration) errors.push(`${id}: sourceClip needs a duration window for the output`)
    if (cap.sourceClip && !cap.sourceClip.outputDefaultsToSource && cap.duration?.default == null) errors.push(`${id}: sourceClip output needs duration.default or outputDefaultsToSource`)
    if (cap.refusesAudioCopyLine && !cap.sourceClip) errors.push(`${id}: refusesAudioCopyLine is only enforced on an edit row`)
    if (cap.duration?.default != null && (cap.duration.default < cap.duration.min || cap.duration.default > cap.duration.max)) errors.push(`${id}: duration.default outside its window`)
  }
  return errors
}
{
  const errors = capabilityRowErrors(MODEL_CAPABILITIES)
  if (errors.length) throw new Error(`MODEL_CAPABILITIES: ${errors.join('; ')}`)
}

/** Lip-sync and motion transfer bill in whole blocks of this many seconds. */
export const TOOL_BLOCK_SECONDS = 5

/** The whole tool blocks a length bills: rounded up with no probe slack, since a
 *  block already absorbs it (a 5.02s clip and a 5.0s clip are both one block).
 *  Zero for no length; each caller sets its own floor. */
export function toolBlocks(seconds: number): number {
  return Math.ceil(seconds / TOOL_BLOCK_SECONDS)
}

/** A tool's credit key for `blocks` whole blocks: `${stem}-${blocks × 5}s`, as the
 *  server's price list names them. */
export function toolBlockKey(stem: string, blocks: number): string {
  return `${stem}-${blocks * TOOL_BLOCK_SECONDS}s`
}

/** The per-clip window, the least and most combined seconds a row takes for one
 *  kind of reference, and how its combined cap is counted. `max` 0 = no cap. */
export function referenceSecondsBounds(model: string, kind: 'video' | 'audio'): {
  clip?: { min: number; max: number }
  min: number
  max: number
  basis: 'actual' | 'billed'
} {
  const cap = MODEL_CAPABILITIES[model]
  const clip = kind === 'video' ? cap?.referenceVideoDuration : cap?.referenceAudioDuration
  return {
    clip,
    min: (kind === 'video' ? cap?.minReferenceVideoSeconds : undefined) ?? clip?.min ?? 0,
    max: (kind === 'video' ? cap?.maxReferenceVideoSeconds : cap?.maxReferenceAudioSeconds) ?? 0,
    basis: kind === 'video' ? (cap?.referenceVideoSecondsBasis ?? 'actual') : 'actual',
  }
}

/** Whether one measured clip fits the row's per-clip window. The ceiling takes
 *  the probe tolerance; the floor does not (a probe never reads short). A row
 *  with no per-clip window takes any measured length. */
export function referenceClipInBounds(model: string, kind: 'video' | 'audio', seconds: number): boolean {
  if (!Number.isFinite(seconds) || seconds <= 0) return false
  const { clip } = referenceSecondsBounds(model, kind)
  const tolerance = MODEL_CAPABILITIES[model]?.referenceSecondsTolerance ?? REFERENCE_SECONDS_TOLERANCE
  return !clip || (seconds >= clip.min && seconds <= clip.max + tolerance)
}

export interface ReferenceSecondsLimits { minSeconds?: number; minTotalSeconds?: number; maxTotalSeconds?: number }

/**
 * The measured seconds each Seedance provider takes, per clip and in total, with no rounding: 1.96s is under 2s and
 * 30.04s is over 30s. The app refuses on them before anything uploads, and the server again on what arrived.
 * Pages: slates-api src/lib/seedance-reference-limits.ts, which holds each provider's other limits.
 */
export const SEEDANCE_REFERENCE_SECONDS: Readonly<Record<'byteplus' | 'evolink' | 'fal',
  Readonly<Record<'2.0' | '2.5', Readonly<Record<'video' | 'audio', ReferenceSecondsLimits>>>>>> = {
  byteplus: {
    '2.0': { video: { minSeconds: 2, maxTotalSeconds: 15 }, audio: { minSeconds: 2, maxTotalSeconds: 15 } },
    '2.5': { video: { minSeconds: 2, maxTotalSeconds: 30 }, audio: { minSeconds: 2, maxTotalSeconds: 30 } },
  },
  evolink: {
    '2.0': { video: { minSeconds: 2, maxTotalSeconds: 15 }, audio: { minSeconds: 2, maxTotalSeconds: 15 } },
    '2.5': { video: { minSeconds: 2, maxTotalSeconds: 30 }, audio: { minSeconds: 2, maxTotalSeconds: 30 } },
  },
  fal: {
    '2.0': { video: { minTotalSeconds: 2, maxTotalSeconds: 15 }, audio: { maxTotalSeconds: 15 } },
    '2.5': { video: { minSeconds: 1.8, maxTotalSeconds: 30.2 }, audio: { minSeconds: 1.8, maxTotalSeconds: 30.2 } },
  },
}

/** The first of those limits a set of measured clips breaks, in plain words, or null. */
export function referenceDurationProblem(
  kind: 'video' | 'audio', clips: readonly number[], limits: ReferenceSecondsLimits, label: string
): { error: string; code: 'CLIP_TOO_SHORT' | 'CLIP_TOO_LONG' } | null {
  if (!clips.length) return null
  const { minSeconds, minTotalSeconds, maxTotalSeconds } = limits
  const measured = (seconds: number): string => `${Math.round(seconds * 100) / 100}s`
  const what = kind === 'audio' ? 'audio clip' : 'video'
  const short = minSeconds === undefined ? undefined : clips.find((seconds) => seconds < minSeconds)
  if (short !== undefined) {
    return { error: `Each ${label} reference ${what} must be at least ${minSeconds}s long, and one is ${measured(short)}. Use a longer clip.`, code: 'CLIP_TOO_SHORT' }
  }
  const total = clips.reduce((sum, seconds) => sum + seconds, 0)
  if (maxTotalSeconds !== undefined && total > maxTotalSeconds) {
    return { error: `${label} takes at most ${maxTotalSeconds}s of reference ${kind} in total, and this has ${measured(total)}. Trim a clip first.`, code: 'CLIP_TOO_LONG' }
  }
  if (minTotalSeconds !== undefined && total < minTotalSeconds) {
    return { error: `${label} needs at least ${minTotalSeconds}s of reference ${kind} in total, and this has ${measured(total)}. Use a longer clip.`, code: 'CLIP_TOO_SHORT' }
  }
  return null
}

export interface ReferenceSecondsVerdict {
  /** Measured seconds, summed. */
  actual: number
  /** The whole seconds the row's reference-video key bills (`referenceVideoRounding`). */
  billed: number
  /** A plain message naming the limit, or null when the clips fit. */
  error: string | null
}

/**
 * THE verdict on a request's reference clips of one kind, from each clip's
 * length in seconds: every clip inside the row's per-clip window, and the
 * combined length inside the row's bounds, counted on the row's own basis
 * (`referenceVideoSecondsBasis`). A length of zero or less is a clip nobody has
 * measured yet: it is skipped, unless `measured` says every clip was probed, in
 * which case it is refused. A row with no bounds for the kind accepts. With
 * `face` the route is known, so a Seedance row is held to its provider's own
 * measured seconds first (`SEEDANCE_REFERENCE_SECONDS`).
 */
export function checkReferenceSeconds(
  model: string,
  kind: 'video' | 'audio',
  clips: readonly number[],
  opts: { label?: string; measured?: boolean; face?: boolean | 'real' } = {}
): ReferenceSecondsVerdict {
  const name = opts.label ?? model
  const known = clips.filter((sec) => Number.isFinite(sec) && sec > 0)
  const actual = known.reduce((n, sec) => n + sec, 0)
  const billed = kind === 'video' && MODEL_CAPABILITIES[model]?.referenceVideoRounding === 'total'
    ? (known.length ? Math.max(1, probedWholeSeconds(actual)) : 0)
    : billedReferenceSeconds(known)
  const verdict = (error: string | null): ReferenceSecondsVerdict => ({ actual, billed, error })
  if (opts.measured && known.length < clips.length) {
    return verdict(`A reference ${kind} clip could not be measured. Attach it again.`)
  }
  if (opts.face !== undefined && /^seedance-/.test(model) && !model.endsWith('-edit')) {
    const { fal, evolink, byteplus } = SEEDANCE_REFERENCE_SECONDS
    const limits = opts.face === 'real' ? fal : opts.face ? evolink : byteplus
    const problem = referenceDurationProblem(kind, known, limits[model === 'seedance-2' ? '2.0' : '2.5'][kind], name)
    // Audio has no other window: the row's own maximum below is for a route nobody has named yet.
    if (problem || kind === 'audio') return verdict(problem?.error ?? null)
  }
  const { clip, min, max, basis } = referenceSecondsBounds(model, kind)
  if (clip && known.some((sec) => !referenceClipInBounds(model, kind, sec))) {
    return verdict(`Each ${name} reference ${kind === 'audio' ? 'audio clip' : kind} must be ${clip.min}-${clip.max}s long. Trim it first.`)
  }
  if (known.length === 0) return verdict(null)
  const total = basis === 'billed' ? billed : actual
  const shown = basis === 'billed' ? `${billed}s, each clip rounded up to a whole second` : `${actual.toFixed(1)}s`
  const tolerance = MODEL_CAPABILITIES[model]?.referenceSecondsTolerance ?? REFERENCE_SECONDS_TOLERANCE
  if (max > 0 && total > max + (basis === 'billed' ? 0 : tolerance)) {
    return verdict(`${name} takes at most ${max}s of reference ${kind} in total, and this has ${shown}. Trim a clip first.`)
  }
  if (total < min) {
    return verdict(`${name} needs at least ${min}s of reference ${kind} in total, and this has ${shown}.`)
  }
  return verdict(null)
}

/** Reference images a request may carry at this resolution: none where the
 *  row's endpoint for that resolution has no reference slot
 *  (`noReferenceImagesAt`), else the row's `maxIngredientImages`. */
export function maxIngredientImagesFor(model: string, videoResolution?: string): number {
  const cap = MODEL_CAPABILITIES[model]
  if (videoResolution && cap?.noReferenceImagesAt?.includes(videoResolution as VideoResolution)) return 0
  return cap?.maxIngredientImages ?? 0
}

export function requestSoundFor(model: string, requested: boolean | undefined): boolean {
  return !MODEL_CAPABILITIES[model]?.soundCanBeDisabled || requested !== false
}

export function promptLengthFor(model: string, prompt: string): number {
  if (model === 'seed-tts-3') {
    // BytePlus Seed TTS 3.0 billing: Han/Chinese characters count as 2 billable
    // characters; every other Unicode code point counts as 1.
    let count = 0
    for (const ch of prompt) {
      count += /\p{Script=Han}/u.test(ch) ? 2 : 1
    }
    return count
  }
  return Array.from(prompt).length
}

const maxLivePromptLength = Math.max(...Object.values(MODEL_CAPABILITIES).map(cap => cap.maxPromptLength ?? cap.maxCharacters ?? 0))

export function promptLengthError(model: string | null | undefined, prompt: string | undefined): string | undefined {
  if (model === 'kling-v4.5' && prompt && (promptLengthFor(model, prompt) > KLING_V4_5_PROMPT_LIMITS.ascii || kling45PromptWeight(prompt) > 1)) {
    return `kling-v4.5 exceeds the weighted prompt limit (English characters / ${KLING_V4_5_PROMPT_LIMITS.ascii} + other characters / ${KLING_V4_5_PROMPT_LIMITS.other} must not exceed 1).`
  }
  const cap = model ? MODEL_CAPABILITIES[model] : undefined
  const limit = cap?.maxPromptLength ?? cap?.maxCharacters ?? (cap?.imageResolutions ? 4000 : maxLivePromptLength)
  if (prompt && promptLengthFor(model ?? '', prompt) > limit) {
    return `${model || 'A Shot'} takes at most ${limit} prompt characters.`
  }
}

export function videoPromptError(model: string, prompt: unknown, firstFrame: boolean, hasCuts = false, lastFrame = false): string | undefined {
  const cap = MODEL_CAPABILITIES[model]
  if (prompt != null && typeof prompt !== 'string') return 'The prompt must be text.'
  const empty = !prompt?.trim()
  if (empty && lastFrame && cap?.promptRequiredWithLastFrame) {
    return `${model} requires a prompt when a last frame is attached.`
  }
  if (empty && !hasCuts && !(firstFrame && cap?.promptOptionalWithFirstFrame)) return 'A prompt is required.'
  return promptLengthError(model, prompt ?? undefined)
}

/** Whether the aspect ratio shapes this request. With a start frame the frame
 *  decides, unless the row's frame request carries a ratio
 *  (`aspectRatioWithFirstFrame`), or a frame rides as a reference
 *  (`frameReferenceSlots`) on a 'with-references' row. */
export function aspectRatioApplies(
  model: string,
  opts: { firstFrame?: boolean; lastFrame?: boolean; referenceImages?: number; referenceVideos?: number; referenceAudio?: number } = {}
): boolean {
  const cap = MODEL_CAPABILITIES[model]
  const hasFrame = !!opts.firstFrame || (!!opts.lastFrame && !!cap?.standaloneLastFrame)
  if (!hasFrame) return true
  const rule = cap?.aspectRatioWithFirstFrame
  return rule === 'always' || (rule === 'with-references' && ((opts.referenceImages ?? 0) > 0 || frameReferenceSlots(model, opts).length > 0))
}

/** Every legal whole-second duration. Mirrors `getAvailableDurations`. */
export function durationValuesFor(
  model: string,
  opts: { videoResolution?: string; promptMode?: string } = {}
): number[] {
  const d = durationsFor(model, opts)
  if (!d) return []
  if (d.mode === 'discrete' && d.values) return d.values
  const out: number[] = []
  for (let i = d.min; i <= d.max; i++) out.push(i)
  return out
}

/** Union of every ratio the given models accept — the legal universe for an enum. */
export function aspectRatioUnion(models: readonly string[], provider?: string): AspectRatio[] {
  const seen = new Set<AspectRatio>()
  for (const m of models) for (const r of aspectRatiosFor(m, provider)) seen.add(r)
  // Emit in ALL_ASPECT_RATIOS order so the enum is stable regardless of input order.
  return ALL_ASPECT_RATIOS.filter((r) => seen.has(r))
}

/** Union of every resolution the given models accept. */
export function videoResolutionUnion(models: readonly string[]): VideoResolution[] {
  // Ascending by output height, so an enum reads as a ladder. 768p sits between
  // 720p and 1080p.
  const order: VideoResolution[] = ['480p', '720p', '768p', '1080p', '2k', '4k']
  const seen = new Set<VideoResolution>()
  for (const m of models) for (const r of videoResolutionsFor(m)) seen.add(r)
  return order.filter((r) => seen.has(r))
}

/** Widest legal duration window across the given models, overrides included. */
export function durationBounds(models: readonly string[]): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (const m of models) {
    for (const v of durationValuesFor(m)) {
      if (v < min) min = v
      if (v > max) max = v
    }
    // Overrides can only narrow, never widen — but read them anyway so a future
    // widening override cannot silently fall outside the enum's bounds.
    const base = MODEL_CAPABILITIES[m]?.duration
    for (const o of [
      ...Object.values(base?.resolutionOverrides ?? {}),
      ...Object.values(base?.modeOverrides ?? {}),
    ]) {
      if (o.min < min) min = o.min
      if (o.max > max) max = o.max
    }
  }
  return Number.isFinite(min) ? { min, max } : { min: 0, max: 0 }
}

// ── Validation ───────────────────────────────────────────────────────────────
//
// Each returns an ACTIONABLE message naming the legal set, or null when the
// value is fine. The message is generated, so it can never name a set the data
// does not contain.

export function checkAspectRatio(
  model: string,
  aspectRatio: string | undefined,
  provider?: string,
  label: string = model
): string | null {
  if (!aspectRatio) return null
  const legal = aspectRatiosFor(model, provider)
  if (legal.length === 0 || legal.includes(aspectRatio as AspectRatio)) return null
  return `${label} does not accept aspectRatio "${aspectRatio}". It accepts ${legal.join(', ')}. Pick one of those, or switch to a model that takes the shape you want.`
}

export function checkVideoResolution(model: string, videoResolution: string | undefined, label: string = model, face?: boolean | 'real'): string | null {
  if (!videoResolution) return null
  const legal = videoResolutionsFor(model, face)
  if (legal.length === 0) return null
  if (legal.includes(videoResolution as VideoResolution)) return null
  if (videoResolutionsFor(model).includes(videoResolution as VideoResolution)) {
    return `${label} with a real person needs ${legal.join(' or ')}, not ${videoResolution}.`
  }
  const vr = MODEL_CAPABILITIES[model]?.videoResolution
  if (vr?.fixed) {
    return `${label} renders at ${vr.fixed} only: it has no resolution parameter, so videoResolution "${videoResolution}" cannot apply. Drop the param.`
  }
  return `${label} does not render at ${videoResolution}. It offers ${legal.join(', ')}. Pick one of those, or switch models.`
}

/**
 * THE verdict on a video request's shape parameters, in the order a caller can
 * fix them: aspect ratio (only where it shapes the request, `aspectRatioApplies`),
 * resolution, reference images at that resolution, then duration, whose window
 * depends on the resolution. The agent op and the desktop's composition check
 * (which the prompt bar, the agent route and the handlers run) both call this,
 * so a ratio, resolution or length one refuses is refused by all. `field` names
 * the parameter to change.
 */
export function checkVideoParams(
  model: string,
  req: {
    aspectRatio?: string
    videoResolution?: string
    duration?: number
    provider?: string
    firstFrame?: boolean
    lastFrame?: boolean
    /** Free reference images (ingredients, characters, environments, styles). */
    referenceImages?: number
    /** The face route the request takes: AI face `true`, a consented real person 'real'. */
    face?: boolean | 'real'
    label?: string
  }
): { field: 'aspectRatio' | 'videoResolution' | 'references' | 'duration'; message: string } | null {
  const name = req.label ?? model
  const refs = req.referenceImages ?? 0
  const ratio = aspectRatioApplies(model, { firstFrame: req.firstFrame, lastFrame: req.lastFrame, referenceImages: refs })
    ? checkAspectRatio(model, req.aspectRatio, req.provider, name)
    : null
  if (ratio) return { field: 'aspectRatio', message: ratio }
  const resolution = checkVideoResolution(model, req.videoResolution, name, req.face)
  if (resolution) return { field: 'videoResolution', message: resolution }
  if (refs > 0 && maxIngredientImagesFor(model) > 0 && maxIngredientImagesFor(model, req.videoResolution) === 0) {
    return { field: 'references', message: `${name} takes no reference images at ${req.videoResolution}. Pick a lower resolution, or remove the references.` }
  }
  const duration = checkDuration(model, req.duration, {
    videoResolution: req.videoResolution,
    promptMode: refs > 0 && !req.firstFrame && !req.lastFrame ? 'ingredients' : undefined,
    label: name,
  })
  return duration ? { field: 'duration', message: duration } : null
}

export function checkDuration(
  model: string,
  duration: number | undefined,
  opts: { videoResolution?: string; promptMode?: string; label?: string } = {}
): string | null {
  if (duration == null) return null
  const d = durationsFor(model, opts)
  if (!d) return null
  const legal = durationValuesFor(model, opts)
  if (legal.includes(duration)) return null
  // Name WHY the window narrowed, and how to widen it again — otherwise the
  // message reads as a contradiction of the model's own advertised range.
  const base = MODEL_CAPABILITIES[model]?.duration
  let why = ''
  let escape = ''
  if (opts.promptMode && base?.modeOverrides?.[opts.promptMode]) {
    why = ' with reference images attached'
    escape = `, or drop the reference images to get back to ${fmtWindow(base)}`
  } else if (opts.videoResolution && base?.resolutionOverrides?.[opts.videoResolution]) {
    why = ` at ${opts.videoResolution}`
    escape = `, or pick a resolution without that restriction (${fmtWindow(base)} at the unrestricted ones)`
  }
  const allowed = legal.length === 1 ? `${legal[0]} seconds only` : d.mode === 'discrete' ? `${legal.join(', ')} seconds` : `${d.min} to ${d.max} seconds`
  return `${opts.label ?? model}${why} makes clips of ${allowed}, and ${duration}s was asked. Pick a length in that range${escape}.`
}

// ── Generated prose ──────────────────────────────────────────────────────────
//
// Every `.describe()` string the LLM reads about these three params is built
// here, so prose CANNOT contradict the data. Grouping models that share a value
// keeps the desktop's cached token prefix small.

function groupBy(models: readonly string[], fn: (m: string) => string): string {
  const groups: Array<{ value: string; models: string[] }> = []
  for (const m of models) {
    const value = fn(m)
    if (!value) continue
    const existing = groups.find((g) => g.value === value)
    if (existing) existing.models.push(m)
    else groups.push({ value, models: [m] })
  }
  return groups.map((g) => `${g.models.join('/')}: ${g.value}`).join(' · ')
}

/** e.g. "kling-v3.0-std/kling-v3.0-pro: 16:9, 9:16, 1:1 · seedance-2: 21:9, …" */
export function describeAspectRatios(models: readonly string[], provider?: string): string {
  return groupBy(models, (m) => aspectRatiosFor(m, provider).join(', '))
}

/** e.g. "seedance-2: 480p, 720p, 1080p, 4k (default 1080p) · wan-3.0: 480p, 720p, 1080p (default 720p)" */
export function describeVideoResolutions(models: readonly string[]): string {
  return groupBy(models, (m) => {
    const vr = MODEL_CAPABILITIES[m]?.videoResolution
    if (!vr) return ''
    if (vr.fixed) return `${vr.fixed} only (fixed — do not pass videoResolution)`
    const def = vr.default ?? vr.options[0]
    return `${vr.options.join(', ')} (default ${def})`
  })
}

function fmtWindow(d: Pick<DurationCapability, 'min' | 'max' | 'mode' | 'values'>): string {
  return d.mode === 'discrete' && d.values ? `${d.values.join('s/')}s` : `${d.min}-${d.max}s`
}

/** e.g. "kling-v3.0-std: 3-15s · seedance-2.5: 4-30s" */
export function describeDurations(models: readonly string[]): string {
  return groupBy(models, (m) => {
    const d = MODEL_CAPABILITIES[m]?.duration
    if (!d) return ''
    const clauses: string[] = []
    const resGroups: Array<{ value: string; keys: string[] }> = []
    for (const [res, o] of Object.entries(d.resolutionOverrides ?? {})) {
      const value = fmtWindow(o)
      const hit = resGroups.find((g) => g.value === value)
      if (hit) hit.keys.push(res)
      else resGroups.push({ value, keys: [res] })
    }
    for (const g of resGroups) clauses.push(`${g.keys.join('/')}: ${g.value} only`)
    if (d.modeOverrides?.ingredients) {
      clauses.push(`with reference images: ${fmtWindow(d.modeOverrides.ingredients)} only`)
    }
    return `${fmtWindow(d)}${clauses.length ? ` (${clauses.join('; ')})` : ''}`
  })
}

/** e.g. "seedance-2: 9 · seedance-2.5: 30 · omni-flash: 10 · seedance-2.5-edit: 0 (prompt + source clip only)" */
export function describeReferenceImageCaps(models: readonly string[]): string {
  return groupBy(models, (m) => {
    const cap = MODEL_CAPABILITIES[m]
    if (!cap) return ''
    // A generate row with no reference cap takes none: say so rather than
    // dropping the row, which read as "no limit stated".
    const n = cap.maxIngredientImages ?? cap.maxRefImages ?? 0
    return n === 0 ? '0 (prompt and frames only)' : String(n)
  })
}

/** H3 Max reference accounting, fal's worked tables read 2026-09-09.
 * https://fal.ai/models/minimax/h3-max/reference-to-video
 * 1080p: fal's page, read 2026-09-29: "768p and 1080p output use the same
 * reference-video token counts." So 1080p takes the 768p figure; it was absent
 * until fal published that sentence, and must never be inferred from output rates.
 */
export const MINIMAX_MAX_REFERENCE = {
  freeTokens: 4096,
  imagePixelsPerToken: 1024,
  normalizedImageEdge: 1024,
  audioTokensPerSecond: 80,
  videoTokensPerSecond: { '480p': 2886, '768p': 7459.2, '1080p': 7459.2 } as Partial<Record<VideoResolution, number>>,
} as const

export function minimaxMaxReferenceTokens(input: {
  imagePixels: number; videoSeconds: number; audioSeconds: number; resolution: string
}): number {
  const rate = MINIMAX_MAX_REFERENCE.videoTokensPerSecond[input.resolution as VideoResolution]
  if (input.videoSeconds > 0 && rate === undefined) {
    throw new Error(`H3 Max video-reference pricing is unavailable at ${input.resolution}; choose a priced resolution.`)
  }
  for (const n of [input.imagePixels, input.videoSeconds, input.audioSeconds]) {
    if (!Number.isFinite(n) || n < 0) throw new Error('Reference metadata must be finite and nonnegative')
  }
  return Math.max(0, Math.ceil(input.imagePixels / MINIMAX_MAX_REFERENCE.imagePixelsPerToken +
    input.videoSeconds * (rate ?? 0) + input.audioSeconds * MINIMAX_MAX_REFERENCE.audioTokensPerSecond -
    MINIMAX_MAX_REFERENCE.freeTokens))
}

/** Quotes and generation use the same model default. */
export function defaultImageResolutionFor(model: string): ImageResolution {
  const c = MODEL_CAPABILITIES[model]
  if (!c?.defaultImageResolution || !c.imageResolutions?.includes(c.defaultImageResolution)) {
    throw new Error(`Missing or invalid image default for ${model}`)
  }
  return c.defaultImageResolution
}

/** Non-null when this video model is marked poor/unsupported for Blender previs/blocking clips. */
export function previsModelIssue(model: string): string | null {
  const cap = getModelCapability(model)
  if (cap?.previsSupport !== 'poor') return null
  return cap.previsUnsupportedReason ?? `${model} does not reliably follow Blender previs/blocking clips; route previs clips to happywan.`
}

/** Resolutions a completed 480p draft on this model can finish into. */
export function draftFinishResolutionsFor(model: string): readonly ('1080p' | '4k')[] {
  return getModelCapability(model)?.draftFinishResolutions ?? []
}

/** Whether a video model supports finishable 480p Draft Mode (draft → final). */
export function supportsFinishableDraft(model: string): boolean {
  return draftFinishResolutionsFor(model).length > 0
}


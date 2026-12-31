import { SlatesDesktopClient } from '../clients/desktop.js'
import { AGENT_ROUTE_PROVIDER, aspectRatioUnion, checkAspectRatio, DEFAULT_GPT_QUALITY, defaultImageResolutionFor, type GptBackground, type GptQuality, type ImageResolution, MODEL_CAPABILITIES, RETIRED_MODELS, SEEDANCE_26, seedream55CostKey } from '../prompts/model-capabilities.js'
import { defaultModelFor } from '../prompts/model-facts.js'
import { GenerationFailedError, OperationCancelledError } from './op-contract.js'

// ── Generation (cloud-routed, credits-default) ──────────────────

// Nano Banana 2, NB2 Lite, Nano Banana Pro and FLUX.2 Max retired 2026-10-23
// (Eric): Nano Banana 2.1 and FLUX 3 Image replace them. An older CLI that still
// sends a retired id lands on the replacement: the desktop's agent routes run it
// through slate `migrateRetiredModel` before anything reads it.
export type ImageModelId =
  | 'nano-banana-3'
  | 'gpt-image-2-6-flare'
  | 'gpt-image-2-6-sunburst'
  | 'flux-3'
  | 'seedream-5-5'

export const IMAGE_MODELS = [
  'nano-banana-3',
  'gpt-image-2-6-flare',
  'gpt-image-2-6-sunburst',
  'flux-3',
  'seedream-5-5',
] as const satisfies readonly ImageModelId[]

/** True for either GPT Image seat. Flare and Sunburst differ in latency
 *  and routing advice, never in pricing shape or param surface. */
export function isGptImageModel(model: string | undefined): boolean {
  return model === 'gpt-image-2-6-flare' || model === 'gpt-image-2-6-sunburst'
}

/**
 * The GPT Image id to send this desktop for a 2.6 seat: the seat itself on a
 * desktop advertising `image-models-v5`, else the 2.5 seat it replaced.
 *
 * Why not refuse, as v3 and v4 do: 2.6 Sunburst is the default image seat, so a
 * refusal would stop every plain image call and edit on an installed desktop
 * (1.6.8 and older know only the 2.5 ids). 2.6 takes 2.5's fields, sizes and
 * tiers at the same price per cell (metered 2026-11-10, second-brain
 * plans/2026-11-10-slates-gpt-image-2-6-swap.md), and slates-api keeps 2.5
 * billable for those desktops, so the 2.5 seat renders what was quoted. The
 * result names the substitution. A desktop without v3 knows no GPT Image seat
 * and would render its Nano Banana path at a GPT price, so it still refuses.
 */
async function gptImageSeatFor(
  desktop: Pick<SlatesDesktopClient, 'requireCapability'>,
  model: string,
  feature: string
): Promise<string> {
  try {
    await desktop.requireCapability('image-models-v5', feature)
    return model
  } catch {
    // A real failure (desktop not running) throws again here.
    await desktop.requireCapability('image-models-v3', feature)
    return Object.keys(RETIRED_MODELS).find((id) => id.startsWith('gpt-image-2-5-') && RETIRED_MODELS[id] === model) ?? model
  }
}

/** The line a result carries when `gptImageSeatFor` sent the 2.5 seat. */
function gptImageSubstitution(asked: string, sent: string): string {
  return sent === asked ? '' : `${sent} ran in place of ${asked}, at the same price: this Slates desktop predates GPT Image 2.6. Update Slates to run 2.6.`
}

/**
 * The desktop's Background control uses its `transparentBackground` feature.
 * All seats send it as `gptBackground` to the desktop.
 */
export function takesBackgroundMode(model: string | undefined): boolean {
  return isGptImageModel(model) || model === 'seedream-5-5' || !!(model && MODEL_CAPABILITIES[model]?.transparentBackground)
}

type NanoBananaOptions = { resolution?: string; backgroundMode?: string }

/** Nano Banana 2.1 has the same prices through 4K. New controls require v7. */
async function nanoBananaSeatFor(
  desktop: Pick<SlatesDesktopClient, 'requireCapability'>,
  feature: string,
  { resolution, backgroundMode }: NanoBananaOptions = {}
): Promise<{ model: string; note: string }> {
  try {
    await desktop.requireCapability('image-models-v7', feature)
  } catch (error) {
    if (resolution === '8k' || (backgroundMode && backgroundMode !== 'auto')) throw error
    await desktop.requireCapability('image-models-v4', feature)
    return {
      model: 'nano-banana-2-1',
      note: 'Nano Banana 2.1 ran at the same price. Update Slates to run Nano Banana 3.',
    }
  }
  return { model: 'nano-banana-3', note: '' }
}

/** True for either Gemini Omni Flash 1.2 seat, generation or edit. */
export function isOmniFlash12Model(model: string | null | undefined): boolean {
  return model === 'omni-flash-1-2' || model === 'omni-flash-1-2-edit'
}

/**
 * Omni Flash 1.1's longest clip, output or edit source. Frozen here because the
 * capability table no longer carries 1.1: fal's 1.1 `duration` stopped at 10, and
 * Google's 1.1 doc read "Input videos for editing and extension must be 10
 * seconds or less".
 */
const OMNI_FLASH_11_MAX_SECONDS = 10

/**
 * The Omni Flash id to send this desktop for a 1.2 seat: the seat itself on a
 * desktop advertising `video-models-v2`, else the 1.1 seat it replaced, when the
 * request fits 1.1 (`seconds` is the output length, or an edit's source length).
 *
 * Why not refuse: 1.6.8 and older know only the 1.1 ids. 1.2 bills the same
 * credits per second as 1.1 at every resolution Slates sells, slates-api keeps
 * 1.1 billable for those desktops, and every 1.2 reference limit sits inside
 * 1.1's, so up to 10s the 1.1 seat renders what was quoted. A longer clip has
 * no 1.1 seat and refuses with "update Slates". A desktop without
 * `image-models-v4` predates 1.1 (both arrived in 1.6.3) and would bill 1.0's
 * keys, so it refuses too.
 */
async function omniFlashSeatFor(
  desktop: Pick<SlatesDesktopClient, 'requireCapability'>,
  model: string,
  feature: string,
  seconds?: number
): Promise<string> {
  try {
    await desktop.requireCapability('video-models-v2', feature)
    return model
  } catch {
    // A real failure (desktop not running), or a desktop before 1.1, throws again here.
    await desktop.requireCapability('image-models-v4', feature)
    if (seconds != null && seconds > OMNI_FLASH_11_MAX_SECONDS + 0.05) {
      throw new Error(
        `This Slates desktop runs Gemini Omni Flash 1.1, which stops at ${OMNI_FLASH_11_MAX_SECONDS}s, so ${feature} at ${seconds}s needs 1.2. ` +
          `Update Slates (Settings → About → Check for updates) and retry, or keep it to ${OMNI_FLASH_11_MAX_SECONDS}s or less.`
      )
    }
    return Object.keys(RETIRED_MODELS).find((id) => id.startsWith('omni-flash') && RETIRED_MODELS[id] === model) ?? model
  }
}

/** The line a result carries when `omniFlashSeatFor` sent the 1.1 seat. */
function omniFlashSubstitution(asked: string, sent: string): string {
  return sent === asked ? '' : `${sent} ran in place of ${asked}, at the same price: this Slates desktop predates Gemini Omni Flash 1.2. Update Slates to run 1.2.`
}

/** The Muse Video 2 seats, all gated on the one desktop token `muse-video-2`. */
const MUSE_VIDEO_2_SEATS = new Set<string>(['muse-video-2', 'muse-video-2-edit', 'muse-video-2-continue'])

/** Seedance 2.6, 2.6 Flash and HappyWan at 4K arrived in one desktop release, on the one token `seedance-2-6`. */
export function needsSeedance26Desktop(model: string | null | undefined, resolution?: unknown): boolean {
  return !!model && (!!SEEDANCE_26[model] || (model === 'happywan' && resolution === '4k'))
}

/**
 * A model id an op hands the desktop by name (a generation's, a Shot's or a draft's model), as this desktop knows
 * it: a GPT Image 2.6 seat goes through `gptImageSeatFor`, an Omni Flash 1.2 seat through `omniFlashSeatFor`
 * (`seconds` as it takes them), every other id passes untouched. A 1.6.8 desktop's `draftShot` throws on an id it
 * lacks, so every such hand-off comes through here, with the line its result says.
 */
export async function desktopModelId<M extends string | null | undefined>(
  desktop: Pick<SlatesDesktopClient, 'requireCapability'>,
  model: M,
  feature: string,
  seconds?: number,
  imageOptions?: NanoBananaOptions
): Promise<{ model: M; note: string }> {
  if (needsSeedance26Desktop(model)) await desktop.requireCapability('seedance-2-6', feature)
  if (model === 'happywan') {
    await desktop.requireCapability('happywan', feature)
    return { model, note: '' }
  }
  if (model === 'kling-v4.5') {
    await desktop.requireCapability('kling-4-5', feature)
    return { model, note: '' }
  }
  if (model && MUSE_VIDEO_2_SEATS.has(model)) {
    await desktop.requireCapability('muse-video-2', feature)
    return { model, note: '' }
  }
  if (model && isOmniFlash12Model(model)) {
    const sent = (await omniFlashSeatFor(desktop, model, feature, seconds)) as M & string
    return { model: sent, note: omniFlashSubstitution(model, sent) }
  }
  if (model === 'nano-banana-3') {
    const seat = await nanoBananaSeatFor(desktop, feature, imageOptions)
    return { model: seat.model as M, note: seat.note }
  }
  if (!model || !isGptImageModel(model)) return { model, note: '' }
  const sent = (await gptImageSeatFor(desktop, model, feature)) as M & string
  return { model: sent, note: gptImageSubstitution(model, sent) }
}

/** `draft` with its model as this desktop knows it (`desktopModelId`). */
export async function desktopDraft(
  desktop: Pick<SlatesDesktopClient, 'requireCapability'>,
  draft: { model?: ImageModelId } | undefined
): Promise<{ draft: { model?: string } | undefined; note: string }> {
  if (!draft?.model) return { draft, note: '' }
  const { model, note } = await desktopModelId(desktop, draft.model, `previews on ${draft.model}`)
  return { draft: { ...draft, model }, note }
}

/**
 * GPT Image's quality ladder (2.5, and 2.6 unchanged) — the full enum fal
 * accepts, all five rungs exposed (Eric, 2026-09-09).
 *
 * 🚨 THE NAMES MOVED BETWEEN VERSIONS AND THE STRINGS DID NOT. GPT Image 2's
 * `medium` is this model's `high`, and its `high` is this model's `max` — same
 * money, one rung of renaming. An untranslated value still validates and still
 * bills correctly for what it names; it just names a materially cheaper tier.
 * That is why the op DEFAULTS to `high` rather than `medium`: `high` is the
 * picture the old default bought.
 */
export type GptQualityId = GptQuality

/**
 * The aspect ratios an image generation can carry — the UNION over what these
 * models declare in `MODEL_CAPABILITIES`, generated so the enum cannot hold a
 * value no model accepts. It used to be a hand-typed eleven-value list whose
 * `9:21` exists in ZERO models; that phantom is gone by construction.
 *
 * It is the union, so the per-model narrowing is `assertImageCapabilities`
 * below, which every image entry point runs.
 */
export const IMAGE_ASPECT_RATIOS = aspectRatioUnion(IMAGE_MODELS)

export type Clarification = { requires_clarification: true; missing: string[]; message: string }

/**
 * The per-model image gate: the aspect ratio and the resolution rung the seat
 * declares in `MODEL_CAPABILITIES`. Generate, edit, the estimate and a saved
 * image Shot all run this one function, so a quote, a recipe and a generation
 * cannot disagree about what a seat takes.
 *
 * Why: GPT Image takes five of the union's ratios. A 4:5 or 21:9 ask passed,
 * was quoted at the 16:9 key, and the desktop's size table rendered a 16:9
 * frame for it and billed it (2026-11-24). An off-ladder rung built a cost key
 * the registry lacks and failed as "Unknown model", or, on Seedream, quoted the
 * default rung's price for a rung generation then refused.
 */
export function assertImageCapabilities(
  input: { model: string; aspectRatio?: string; resolution?: string },
  field: { resolution: string } = { resolution: 'resolution' }
): Clarification | null {
  const ratioErr = checkAspectRatio(input.model, input.aspectRatio, AGENT_ROUTE_PROVIDER)
  if (ratioErr) return { requires_clarification: true, missing: ['aspectRatio'], message: ratioErr }
  const rungs: readonly string[] = MODEL_CAPABILITIES[input.model]?.imageResolutions ?? []
  if (input.resolution && rungs.length > 0 && !rungs.includes(input.resolution)) {
    return {
      requires_clarification: true,
      missing: [field.resolution],
      message: `${input.model} accepts ${rungs.join(', ')}, not ${input.resolution}. Pick one of those, or switch to a model that renders ${input.resolution}.`,
    }
  }
  return null
}

/** Reference images an image model reads in one request, from its capability row. */
export const imageReferenceCap = (model: string): number => MODEL_CAPABILITIES[model]?.maxRefImages ?? 0

/**
 * The refusal for more references than the model reads. The desktop sends the
 * first `cap` and leaves the rest out, so a call over the cap would run, and
 * bill, without references the caller named. `cap` comes from the capability
 * row, never a typed number.
 */
export function referenceCapRefusal(model: string, count: number, cap: number, param: string, what = 'reference images'): Clarification | null {
  if (count <= cap) return null
  return {
    requires_clarification: true,
    missing: [param],
    message: cap > 0
      ? `Nothing ran. ${model} reads at most ${cap} ${what} and this call names ${count}. Remove ${count - cap}, or pick a model that reads more.`
      : `Nothing ran. ${model} reads no ${what}. Remove them, or pick a model that reads them.`,
  }
}

/** An option only some calls read: whether this call asked for it, whether this call reads it, and what to do instead. */
export interface ParamUse { param: string; set: boolean; consumed: boolean; why: string }

/**
 * An option set where nothing reads it is refused before anything runs. Dropped, the generation runs and
 * bills without it. Each kind of generation lists its own options below, one row each, and a value that
 * asks for what happens anyway (`loop: false`) is not `set`.
 */
export function refuseDropped(rows: ParamUse[]): Clarification | null {
  const dropped = rows.filter((r) => r.set && !r.consumed)
  if (dropped.length === 0) return null
  return {
    requires_clarification: true,
    missing: dropped.map((r) => r.param),
    message: `Nothing ran. ${dropped.map((r) => `${r.param}: ${r.why}`).join(' ')}`,
  }
}

export const gptQualityWhy = (model: string): string =>
  `${model} has no quality setting; its resolution is the only choice. Models that take one: ${IMAGE_MODELS.filter(isGptImageModel).join(', ')}.`

export const imageBackgroundWhy = (model: string): string =>
  `${model} has no background control, so the picture would come back opaque. Seats that take it: ${IMAGE_MODELS.filter(takesBackgroundMode).join(', ')}.`

// Registry cost-key for an image model+resolution. Mirrors imageCreditKey()
// in slate/src/shared/pricing.ts — MUST byte-match it (the same hard rule as
// videoCostKey): Nano Banana 3 and FLUX 3 price per resolution, Seedream is
// flat, GPT Image is quality × resolution-class over ALL FIVE exposed tiers.
//
// 🚨 THE KEY SUFFIX IS `med` WHILE THE WIRE VALUE IS `medium` — the one
// tier name that differs between fal's enum and our cost keys, inherited from
// GPT Image 2 (`gpt-image-2-med-4k`). `gptKeyTier` is that whole translation,
// and it must stay byte-identical to `gptKeyTier` in
// slate/src/shared/pricing.ts — pricing-consistency-check.mjs enforces it.
export function gptKeyTier(quality: GptQualityId): string {
  return quality === 'medium' ? 'med' : quality
}

// 🚨 THE ASPECT RATIO IS PART OF THE PRICE ON GPT IMAGE. fal bills image
// OUTPUT TOKENS and the count tracks the frame's SHAPE — metered 2026-09-09,
// 4:3/3:4 cost ~4/3 of the class rate and 1:1 ~16/9 of it. Quoting one price
// for every aspect sold 1:1 below cost at `high` and above. Byte-identical to
// `gptKeyAspect` in slate/src/shared/pricing.ts; pricing-consistency-check
// proves it key by key. 16:9 and 9:16 keep the bare key they always had.
function gptKeyAspect(aspectRatio?: string): string {
  if (aspectRatio === '1:1') return '-sq'
  if (aspectRatio === '4:3' || aspectRatio === '3:4') return '-43'
  return ''
}

// EXPORTED for the same reason `videoCostKey` is: `pricing-consistency-check.mjs`
// imports it and asserts, key by key, that it equals the desktop's
// `imageCreditKey`. Before that check existed the byte-match was a comment and
// a hope — the two are in different repos and nothing compared them.
/**
 * BytePlus bills every input image of a Seedream 5.5 call, so its key names the
 * reference count (`seedream55CostKey`, model-capabilities.ts), and a quote made
 * before the desktop composes @mention pictures can be short of the bill.
 */
export function billsEachInputImage(model: string): boolean {
  return model === 'seedream-5-5'
}

export function imageCostKey(
  model: ImageModelId,
  resolution: ImageResolution,
  quality: GptQualityId = DEFAULT_GPT_QUALITY,
  aspectRatio?: string,
  referenceCount = 0
): string {
  if (model === 'flux-3') return `flux-3-${resolution}`
  if (billsEachInputImage(model)) return seedream55CostKey(resolution, referenceCount)
  if (isGptImageModel(model)) return `${model}-${gptKeyTier(quality)}-${resolution}${gptKeyAspect(aspectRatio)}`
  const valid = MODEL_CAPABILITIES[model]?.imageResolutions
  return `nano-banana-3-${valid?.includes(resolution) ? resolution : defaultImageResolutionFor(model)}`
}

/** The exact `model` ids `slates_generate_image` accepts. */
/** Derived compatibility export for callers enumerating the 3k ladder. */
export const THREE_K_IMAGE_MODELS = Object.keys(MODEL_CAPABILITIES).filter(
  (id) => MODEL_CAPABILITIES[id].imageResolutions?.includes('3k')
)

/** The default image seat before Seedream 5.5 took it, which an older desktop still renders. */
const PREVIOUS_DEFAULT_IMAGE_MODEL = 'gpt-image-2-6-sunburst' satisfies ImageModelId

/**
 * The seat to run when the caller left `model` out, on this desktop. Seedream
 * 5.5 is the default, and only a desktop advertising `image-models-v6` (1.6.10
 * and newer) knows it: an older one would render its Nano Banana fallback at a
 * Seedream quote. So an unnamed call on such a desktop runs the previous
 * default, which it knows, and the result says so; a call that NAMES Seedream
 * 5.5 is refused with the update message instead, since the caller asked for it.
 */
export async function defaultImageSeatFor(
  desktop: () => Pick<SlatesDesktopClient, 'requireCapability'>,
  named: ImageModelId | undefined,
  feature: string
): Promise<{ model: ImageModelId; note: string }> {
  const model = named ?? DEFAULT_IMAGE_MODEL
  if (model !== 'seedream-5-5') return { model, note: '' }
  if (named) {
    await desktop().requireCapability('image-models-v6', feature)
    return { model, note: '' }
  }
  try {
    await desktop().requireCapability('image-models-v6', feature)
    return { model, note: '' }
  } catch {
    return {
      model: PREVIOUS_DEFAULT_IMAGE_MODEL,
      note: `${PREVIOUS_DEFAULT_IMAGE_MODEL} ran as the default image model: this Slates desktop predates Seedream 5.5, the default now. Update Slates to run it.`,
    }
  }
}

/**
 * The seats that arrived 2026-10-23, which only a desktop advertising
 * `image-models-v4` knows. 🚨 A NEW TOKEN, as v3 was for GPT Image 2.5: an older
 * desktop has neither id in its registry and would fall back to its Nano Banana
 * path while this op quotes the new seat's price.
 */
export function isImageModelV4(model: string | undefined): boolean {
  return model === 'nano-banana-2-1' || model === 'flux-3'
}

/** The one image seat with a headless path (no projectId): the MCP asks the proxy for it directly. */
export const HEADLESS_IMAGE_MODEL = 'nano-banana-3' satisfies ImageModelId

/**
 * GPT Image's alpha switch — fal's `background` field.
 *
 * 🚨 EXPOSED AS `backgroundMode`, NOT `background`, ON EVERY OP. These ops
 * already carry a `background: boolean` meaning "run asynchronously and poll",
 * and that boolean got here first. One word, two unrelated meanings, is how an
 * agent ends up asking for a transparent PNG and getting a job id.
 *
 * Costs nothing: fal prices GPT Image on size × quality alone, so this is not
 * part of any cost key. `auto` is fal's default and ours.
 */
export type GptBackgroundId = GptBackground

/** The image options only some calls read. Generate and edit both run this; `scripts/image-op-guards-check.mjs` proves every row refuses. */
export function droppedImageParams(
  model: string,
  input: { projectId?: string; referenceImageUrls?: string[]; backgroundMode?: GptBackgroundId; quality?: GptQualityId; folderId?: string | null; requestId?: string }
): Clarification | null {
  return refuseDropped([
    {
      param: 'referenceImageUrls',
      set: (input.referenceImageUrls?.length ?? 0) > 0,
      consumed: !input.projectId,
      why: 'URLs reach the headless path only. With a projectId, upload each picture with slates_upload_reference_image and pass referenceAssetIds, or drop projectId for a headless run.',
    },
    {
      param: 'backgroundMode',
      set: input.backgroundMode !== undefined && input.backgroundMode !== 'auto',
      consumed: takesBackgroundMode(model),
      why: imageBackgroundWhy(model),
    },
    { param: 'quality', set: input.quality !== undefined, consumed: isGptImageModel(model), why: gptQualityWhy(model) },
    {
      param: 'folderId',
      set: input.folderId !== undefined && input.folderId !== null,
      consumed: !!input.projectId,
      why: 'A folder belongs to a project. Pass the projectId it lives in, or drop folderId.',
    },
    {
      param: 'requestId',
      set: input.requestId !== undefined,
      consumed: !input.projectId,
      why: 'A requestId resumes a headless image only. In a project, look at slates_list_generations first: the desktop keeps every picture it started. Only if this one is not there, call again without requestId.',
    },
  ])
}

// The default image seat with a project to route through, READ from MODEL_FACTS
// `tier`. Asserted at load so a default moved to a seat this op cannot send
// fails the build instead of every omitted-model call.
export const DEFAULT_IMAGE_MODEL = defaultModelFor('image') as ImageModelId

if (!(IMAGE_MODELS as readonly string[]).includes(DEFAULT_IMAGE_MODEL)) {
  throw new Error(`slates_generate_image: default image seat ${DEFAULT_IMAGE_MODEL} is not in IMAGE_MODELS`)
}

interface ProxyJobStatus {
  status: 'pending' | 'processing' | 'completed' | 'failed'
  /** The server holds the job until its model has room: how many go before it. */
  waiting?: { ahead: number }
  data?: { images?: Array<{ url?: string }> }
  error?: string
}

/** Poll statuses that cannot change by asking again: a lost login, no credits, no access, no such job. */
const PROXY_POLL_FINAL_STATUSES = new Set([401, 402, 403, 404])

/** Poll failures in a row (network or 5xx) before the poller stops and says so. */
const PROXY_POLL_MAX_FAILURES = 10

/**
 * Wait for a headless proxy job. The job is submitted and its credits held
 * before this runs, so every way out but `completed` and `failed` names the
 * `requestId` it was bought under: the same call with it returns this job's
 * picture, and a call without it is a second paid job.
 * It used to swallow every poll error for five minutes and then throw a bare
 * timeout with no job id (2026-11-24).
 */
export async function pollProxyJob(
  cloud: { get<T>(path: string): Promise<T> },
  jobId: string,
  requestId: string,
  options: { intervalMs?: number; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ images?: Array<{ url?: string }> }> {
  const intervalMs = options.intervalMs ?? 3000
  const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000
  const held = (why: string) =>
    `${why} This picture is bought and may still be on its way. To get it, call slates_generate_image again with the same arguments and requestId=${requestId}: ` +
    'that never pays for it twice. A call without that requestId buys another picture.'
  const start = Date.now()
  let failures = 0
  let ahead: number | undefined
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, intervalMs))
    if (options.signal?.aborted) throw new OperationCancelledError(held('Stopped waiting.'))
    let status: ProxyJobStatus
    try {
      status = await cloud.get<ProxyJobStatus>(`/proxy/jobs/${jobId}`)
      failures = 0
      ahead = status.waiting?.ahead
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = (err as { status?: unknown }).status
      if (typeof code === 'number' && PROXY_POLL_FINAL_STATUSES.has(code)) throw new GenerationFailedError(held(`Polling stopped: ${message}.`))
      if (++failures >= PROXY_POLL_MAX_FAILURES) throw new GenerationFailedError(held(`Polling failed ${failures} times in a row: ${message}.`))
      continue
    }
    if (status.status === 'completed') return status.data ?? {}
    if (status.status === 'failed') {
      throw new GenerationFailedError(status.error ?? 'Generation failed')
    }
  }
  const seconds = Math.round(timeoutMs / 1000)
  throw new GenerationFailedError(held(ahead === undefined ? `Still running after ${seconds}s.` : `Still waiting in line after ${seconds}s, ${ahead} ahead: it has not started yet.`))
}

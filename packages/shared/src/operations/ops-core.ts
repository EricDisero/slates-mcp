import { DesktopUnreachableError } from '../auth.js'
import { SlatesAccount } from '../clients/account.js'
import { type ModelRegistryResponse, SlatesCloudClient, type SlatesUserInfo } from '../clients/cloud.js'
import { DesktopTimeoutError, SlatesDesktopClient } from '../clients/desktop.js'
import { assetCaption } from '../prompts/asset-label.js'
import { BRAIN_ROUTER, ROUTER_ALIASES } from '../prompts/brain.js'
import { describeCraftCard } from '../prompts/craft-cards.js'
import { SHEET_TOOL_ASPECT_RATIO, SHEET_TOOL_GPT_QUALITY } from '../prompts/generation-policy.js'
import { AGENT_ROUTE_PROVIDER, DEFAULT_GPT_QUALITY, type GptQuality, type ImageResolution, MINIMAX_MAX_REFERENCE, MODEL_CAPABILITIES, RETIRED_MODELS, SEEDANCE_26, type VideoResolution, aspectRatioUnion, checkAspectRatio, checkReferenceSeconds, checkVideoParams, checkVideoResolution, defaultImageResolutionFor, defaultVideoResolutionFor, describeDurations, durationBounds, getModelCapability, happyWanCostKey, minimaxMaxReferenceTokens, seedanceBilledInputSeconds, seedream55CostKey, supportsFinishableDraft, videoResolutionUnion } from '../prompts/model-capabilities.js'
import { defaultModelFor, toolModelFor } from '../prompts/model-facts.js'
import { SPEECH_RATE } from '../prompts/shot-grammar.js'
import { DEFAULT_STYLE_ID, STYLE_LIBRARY } from '../prompts/style-library.js'
import { SKILLS } from '../skills/content.js'
import { brainSkills } from '../skills/my-brain.js'
import { refreshServedBrain, servedBrain } from '../skills/served.js'
import { truncateText } from '../truncate-text.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { withoutWords } from './copy-schema.js'
import { uncountedShots } from './film-craft.js'
import { FRAME_RATE_NAMES, frameRateInput, requireFrameRates } from './frame-rates.js'
import { creditCost, listCredits, priceOf } from './price.js'
import { createHash } from 'node:crypto'
import { z } from 'zod/v3'

export interface OperationContext {
  cloud: () => SlatesCloudClient
  desktop: () => SlatesDesktopClient
  /** Hosts that support catalog-only group lookups supply their named selection. */
  loadedToolNames?: Set<string>
  /** The Studio Agent attributes the final charge before it runs another paid operation. */
  waitForCutFinish?: boolean
  /**
   * Cancellation, propagated from the caller.
   *
   * 🚨 THIS IS WHAT MAKES "STOP" MEAN STOP. Escape in the desktop Studio Agent
   * aborted the brain stream and marked the *remaining* tool calls cancelled,
   * but the op already running got no signal at all — so a sequential batch
   * (`slates_generate_from_shots`, the largest spender on the surface) kept
   * firing generations after the user had cancelled. Ops that loop over items,
   * or block on a long provider call, check it; everything else may ignore it.
   *
   * Optional so an older caller that does not pass one still type-checks.
   */
  signal?: AbortSignal
  /**
   * Guides or cards opened by name. MCP keeps them per connection and the desktop
   * per chat. Hosts also supply guide evidence for the estimate and full-guide paths.
   * CLI calls carry no session ledger.
   */
  guidesRead?: Set<string>
  /** Guide evidence from tool results that reached this session. A rejection requires the full guide. */
  guideEvidence?: { cards: Set<string>; full: Set<string>; rejected: Set<string> }
  // The transport records the actual guide when a recipe or default supplies the model.
  onGenerationGuide?: (topic: string) => void
  onGenerationRejected?: () => void
  /**
   * The host's own spending decision for this one call, where the host has one (the desktop Studio Agent's loop):
   * the credits the user approved beyond the call's own quote, the quote they approved (its `fingerprint`), and
   * whether that approval still stands. Present, a paid op takes its ceiling from here and never from
   * `approvedCredits` in its input, and sends nothing once `approved()` is false (`approvedSpend`). Absent (MCP,
   * the CLI), the input's `approvedCredits` stands: on MCP the confirm gate sets it to the figure the user approved
   * (the reply's own `approvedCredits`), else the host client's per-call approval is the consent.
   */
  spend?: { approvedCredits?: number; quoteFingerprint?: string; approved: () => boolean }
}


/** Thrown to an outside agent's call made from inside Slates Director, whose own tools show the user the plan card. */
export class InsideDirectorError extends Error {
  code = 'INSIDE_DIRECTOR'
  constructor() {
    super('You are inside Slates: use the tool of the same name on the "slates" server in this chat, which shows the user the plan card. Nothing ran.')
  }
}


// One factory for every default context, so per-connection caches can key on it.
const defaultCloud = (): SlatesCloudClient => new SlatesCloudClient()


/** The context of an agent outside Slates (the MCP server, the CLI). Slates sets `SLATES_DIRECTOR` on the user's own
 *  Claude Code when it runs the Director, and everything that session starts inherits it. */
export function defaultContext(): OperationContext {
  if (process.env.SLATES_DIRECTOR === '1') throw new InsideDirectorError()
  return {
    cloud: defaultCloud,
    desktop: () => new SlatesDesktopClient(),
    loadedToolNames: new Set(),
  }
}


/** Thrown by an op that noticed `ctx.signal` had aborted mid-work. */
export class OperationCancelledError extends Error {
  code = 'OPERATION_CANCELLED'
  constructor(detail?: string) {
    super(`Cancelled by the user${detail ? ` — ${detail}` : ''}.`)
  }
}


/** A job that was sent and came back without its result. A plain Error is a refusal, the call's to fix, and the desktop's failure report tells them apart by this type (slate `toolFailure`). */
export class GenerationFailedError extends Error {
  override name = 'GenerationFailedError'
}


/**
 * A generation refused because this session has not read its model's guide.
 * Eric, 2026-10-23, after a Seedance test was prompted before its guide was
 * read: *"That needs to be a hard blocker."* Nothing was generated or charged.
 */
/** How a machine with no brain gets one: the desktop app signed in here writes it, or a CLI login fetches it. */
export const CONNECT_FOR_BRAIN = 'Have the user open the Slates app signed in on this machine (it brings the brain here), or run `slates login`'


export class GuideNotReadError extends Error {
  code = 'GUIDE_NOT_READ'
  constructor(readonly model: string, readonly guide: string, readonly full = false) {
    const request = `topic "${guide}"${full ? ' and depth "full"' : ''}`
    const head = `Refused: this session has not read ${guide}, the guide for ${model}. Nothing was generated or charged. `
    const body = brainSkills().skills[guide]
    const served = servedBrain()
    const locked = body === undefined ? served.locked.find(entry => entry.name === guide) : undefined
    super(
      body !== undefined
        ? head +
            `Call slates_get_prompting_guide with ${request}, rewrite the prompt against it, then call this again. Its card:\n\n` +
            // The card this user's brain serves, so a model guide from their My brain is the one in the refusal.
            describeCraftCard(guide, body)
        : locked
        ? // Past this account's tier: no body here, so the server's notice (its card included) is what it reads.
          head +
            `Call slates_get_prompting_guide with ${request}, rewrite the prompt against what it says, then call this again. What it says:\n\n` +
            (locked.notice ?? `${guide} is not open to this account. Run the job on the general rules.`)
        : // No copy here and none locked: the brain never arrived, so asking for the guide again cannot help.
          head +
            `The guide comes from the connected Slates account and is not on this machine (${served.problem ?? 'no brain received yet'}). ` +
            `${CONNECT_FOR_BRAIN}; then call slates_get_prompting_guide with ${request} and call this again.`
    )
  }
}


/**
 * Routine calls can use a delivered estimate card. Other calls and retries need the full guide.
 * A locked guide's returned notice counts as the most this account can read.
 */
export function recordGenerationRejection(
  ctx: Pick<OperationContext, 'guideEvidence'>,
  fallbackOp: string,
  model: unknown,
  topics: ReadonlySet<string> = new Set(),
): void {
  const rejected = ctx.guideEvidence?.rejected
  if (!rejected) return
  if (topics.size) {
    for (const topic of topics) rejected.add(topic)
  } else {
    rejected.add((typeof model === 'string' && resolveGuideTopic(model)) || fallbackOp)
  }
}


export function requireGuideRead(
  ctx: OperationContext,
  model: string | null | undefined,
  guide = model ? resolveGuideTopic(model) : null,
  routineOp?: string,
): void {
  if (!ctx || !model || !guide) return
  ctx.onGenerationGuide?.(guide)
  if (!ctx.guidesRead) return
  const evidence = ctx.guideEvidence
  if (!evidence) {
    if (!ctx.guidesRead.has(guide)) throw new GuideNotReadError(model, guide)
    return
  }
  const full = !routineOp || evidence.rejected.has(guide) || evidence.rejected.has(routineOp)
  if (evidence.full.has(guide) || (!full && (evidence.cards.has(guide) || ctx.guidesRead.has(guide)))) return
  throw new GuideNotReadError(model, guide, full)
}

/** True once this session has the model's guide or its card. The CLI keeps no session, so it never does. */
export const hasGuide = (ctx: OperationContext, guide: string): boolean =>
  !!ctx.guidesRead?.has(guide) || !!ctx.guideEvidence?.cards.has(guide) || !!ctx.guideEvidence?.full.has(guide)


/** Throw if the caller has cancelled. Call between billable items, never inside one. */
export function throwIfCancelled(ctx: OperationContext, detail?: string): void {
  if (ctx.signal?.aborted) throw new OperationCancelledError(detail)
}


export interface OperationResult {
  // Structured payload — for the CLI we JSON.stringify, for the MCP we
  // serialize as text content. Optional `images` list lets ops attach
  // inline base64 images so the calling LLM can see what was generated
  // (e.g., generate_image, get_asset_image).
  text: string
  images?: Array<{ data: string; mimeType: string }>
  data?: unknown
}


export interface Operation<I> {
  id: string
  description: string
  input: z.ZodType<I>
  run: (input: I, ctx: OperationContext) => Promise<OperationResult>
  /**
   * This op causes a provider call the user pays for.
   *
   * 🚨 IT IS THE DESKTOP'S CONSENT GATE, DECLARED WHERE THE OP IS WRITTEN.
   * `slate/src/main/studio-agent/loop.ts` refuses a billable name until
   * `present_plan` has been approved, and refreshes the balance-derived spend
   * after each one so the deviation pause can fire. That list used to live only
   * in the desktop, one repo away from the op it gated — and both
   * `slates_generate_audio` and `slates_generate_from_shots` shipped without an
   * entry, so the in-app agent could spend on either with no approved plan and
   * no ledger entry. Set it HERE, beside the description, and the desktop takes
   * the union of this and its own list (union, so an older published package can
   * only ever gate MORE, never less).
   *
   * Set it on anything that spends INDIRECTLY too —
   * `slates_generate_from_shots` fires N generations of its own.
   *
   * NOT part of the tool schema: it never reaches the model, so it costs no
   * prefix bytes.
   */
  billable?: boolean
  /** `projectId` is the project the caller expects the window to show, and another one open refuses the call: a host fills
   *  no default into it. Not part of the tool schema. */
  expectsOpenProject?: boolean
  /** An explicit timeline identifies the project, so the CLI should not guess a project. */
  timelineOwnsProject?: boolean
  /**
   * MCP tool annotations (spec 2025-06-18), emitted in ListTools.
   *
   * 🚨 THIS IS WHAT LETS A HOST TELL A READ FROM A DELETE. Without them a
   * Claude Desktop or Cursor user is prompted for `slates_list_assets` exactly
   * the way they are prompted for `slates_delete_project`, and the destructive
   * ops get no extra warning — so every prompt looks the same and the user
   * learns to click through all of them.
   *
   * Never hand-set: `annotate()` derives all four from the op id below, and
   * `scripts/agent-surface-lockstep-check.mjs` re-derives them INDEPENDENTLY
   * from the op's own transport verbs. A `readOnlyHint` on an op whose `run`
   * body posts is a lie that lets a host auto-approve a mutation, so the check
   * has to be able to catch it.
   */
  annotations?: OperationAnnotations
  /**
   * Which tier of the desktop tool surface this op belongs to.
   *
   * `core` is sent on every Studio Agent turn; `extended` is deferred behind
   * `slates_load_tools` and selected until the next named/group load
   * on either surface. MCP keeps unlisted operations callable for older clients.
   *
   * Defaults to `core` when absent, so a new op is visible until someone
   * deliberately defers it.
   */
  tier?: OperationTier
  /** The `slates_load_tools` group this op arrives in. Required on `extended`. */
  group?: OperationGroup
}


/** MCP tool annotations. All four are declared on every op — a missing hint is
 *  indistinguishable from `false` to a host, which is the wrong default for
 *  `destructiveHint`. */
export interface OperationAnnotations {
  readOnlyHint: boolean
  destructiveHint: boolean
  idempotentHint: boolean
  openWorldHint: boolean
}


export type OperationTier = 'core' | 'extended'

export type OperationGroup = 'script' | 'library' | 'timeline' | 'admin' | 'previs' | 'blender' | 'ads'


// ── Helpers ─────────────────────────────────────────────────────

/**
 * `z.enum` over a GENERATED list. Zod's signature wants a non-empty tuple
 * literal, which is exactly what you can't write when the values come from the
 * capability SSOT — and writing them out is how the enums drifted in the first
 * place. Callers must pass a non-empty array; every call site derives from
 * `MODEL_CAPABILITIES`, which never yields an empty union for a real model set.
 */
export function zEnum<T extends string>(values: readonly T[]): z.ZodEnum<[T, ...T[]]> {
  if (values.length === 0) throw new Error('zEnum: empty value list')
  return z.enum(values as unknown as [T, ...T[]])
}


/**
 * What a paid call is held to as it is sent: the credits approved for it, in the desktop's unit (list credits), and
 * the quote they were approved for. From the host's decision (`ctx.spend`) where it has one, refused there once that
 * approval was withdrawn; else from the input. Every billable op calls it immediately before its paid send, after
 * its last await (`quote-ops-check.mjs` § 0), so a plan withdrawn while the op was pricing sends nothing.
 */
export function approvedSpend(ctx: OperationContext, input: { approvedCredits?: number } = {}): { approvedCredits?: number; quoteFingerprint?: string } {
  if (!ctx.spend) return { approvedCredits: input.approvedCredits }
  if (!ctx.spend.approved()) throw new Error('Nothing was sent: the approval for this call was withdrawn while it was being priced.')
  return { approvedCredits: ctx.spend.approvedCredits, quoteFingerprint: ctx.spend.quoteFingerprint }
}


/**
 * True when a call is answered with its quote instead of being run. A model's `confirm` relays an OK of a price, so it
 * runs only with that price beside it (`approvedCredits`, which every quote names), whatever the price: alone it is a
 * yes to nobody knows what. A call with no `confirm` is asked about when `gate` says so (over CONFIRM_CREDITS, or
 * references to look at). A host that decides for the user (`ctx.spend`) has its own ceiling.
 */
export function asksFirst(ctx: OperationContext, input: { confirm?: boolean; approvedCredits?: number }, gate: boolean): boolean {
  if (input.confirm) return !ctx.spend && input.approvedCredits == null
  return gate
}


/** A requestId as agents write one: a UUID, or a label of their own ("fox-take-2"). */
export const requestIdField = z.string().trim().min(1).max(200)


/** A requestId that only a reply hands out. An agent that makes one up is told to leave it out, in place of "Invalid uuid", which it answered by making up another. */
export const replyIdField = z.string().uuid('Leave requestId out. It only asks again for a picture whose reply gave you a requestId, and nothing was made or charged by this call.')


/** The id the desktop keeps for it. A label always becomes the same UUID for the same tool and project, so a repeat still finds its first run. */
export function requestUuid(tool: string, projectId: string, requestId: string): string {
  if (UUID_RE.test(requestId)) return requestId
  const hex = createHash('sha256').update(`${tool}\n${projectId}\n${requestId}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}


/** Said when a connected account's answer never came. A failed try keeps its id, so asking under it can only report that failure. */
export const askAgain = (requestId: string) => (error: unknown): never => {
  if (error instanceof Error && (error instanceof DesktopTimeoutError || (error instanceof DesktopUnreachableError && error.cutOff))) {
    error.message += ` The image may still have been made: ask again with the same arguments and requestId=${requestId} to see it. For a new try, leave requestId out.`
  }
  throw error
}


/**
 * Whether asking under this requestId only fetches what it already ordered, so nobody is asked to approve that price
 * again. The desktop answers no whenever asking could send anything new. An older desktop cannot say, and asks as before.
 */
export async function orderPlaced(desktop: SlatesDesktopClient, tool: 'shots' | 'upscale' | 'studio', requestId: string | undefined): Promise<boolean> {
  if (!requestId || !(await desktop.hasCapability('order-lookup'))) return false
  return (await desktop.get<{ ordered: boolean }>('/agent/orders/:requestId', { for: tool }, { requestId })).ordered
}


/** The fields a held send carries: the ceiling, and the quote it was approved for when there is one. */
export const heldBody = (maxCredits: number, quoteFingerprint: string | undefined) => ({ maxCredits, ...(quoteFingerprint ? { quoteFingerprint } : {}) })


export function ok(data: unknown, text?: string): OperationResult {
  return {
    // Compact JSON — pretty-printing (indent 2) cost ~10-15% extra tokens
    // on every tool result the calling LLM reads.
    text: text ?? JSON.stringify(data),
    data,
  }
}


/** A line that sums an answer up, with the answer after it, for a client that shows only the text. */
export const okWith = (data: unknown, lead: string): OperationResult => ok(data, `${lead} ${JSON.stringify(data)}`)


/** An answer without its nulls, each of which says a field is at its default. A null in an array stays, so places keep. */
export const withoutNulls = <T>(value: T): T => JSON.parse(JSON.stringify(value, (_key, v: unknown) => (v === null ? undefined : v))) as T


/** A tool with actions: names the fields the chosen one lacks. */
export function requireActionFields<A extends string>(input: { action: A }, needs: Readonly<Record<A, readonly string[]>>): void {
  const missing = needs[input.action].filter((field) => (input as Record<string, unknown>)[field] === undefined)
  if (missing.length) throw new Error(`${input.action} needs ${missing.join(' and ')}.`)
}

export const CENTS_PER_CREDIT = 3
 // peg: 1 credit = 3¢ billed = 2¢ COGS (mirror of slates-api)

/**
 * The desktop deviation guard's ceiling multiplier: the Studio Agent pauses and
 * re-asks when projected generation spend exceeds the approved ledger by more
 * than this factor.
 *
 * 🚨 EXPORTED BECAUSE THE NUMBER IS QUOTED DOWNSTREAM. `slates-cost-discipline`
 * told the agent the threshold was 25% while `loop.ts` paused at 20% — a skill
 * contradicting the code on the one number that decides whether a run stops.
 * The skill now renders it from here through `_partials/thresholds.md`; the
 * desktop loop imports it instead of declaring its own.
 */
export const DEVIATION_FACTOR = 1.2


/** For an asset param that takes a UUID only (no resolveAssetRefs in its run). */
export const ASSET_UUID_ONLY = 'Asset UUID, not a badge code: pass the code to slates_list_assets as search to resolve it.'


/**
 * The confirm-gate sentence, rendered ONCE from CONFIRM_CREDITS.
 *
 * It was hand-typed three different ways for the same constant — "$0.50" on the
 * image and video ops, "17 credits" on audio — so a rate change would have had
 * to find three wordings. Byte-stable (a template over a literal), so the
 * desktop's prompt-cached prefix is unaffected.
 */
// The consent half rides every generation tool because a host may drop the
// server instructions: Codex CLI 0.159.1 passed none to the model (probes
// 2026-09-30 and 2026-10-02), so a small spend had no approval rule in view.
//
// `alsoWhen` names a second trigger, only on an op whose run gates on it.
export const confirmGateSentence = (alsoWhen?: string) =>
  `Show the user the estimate and wait for their OK before any generation, however small. Cost above ${CONFIRM_CREDITS} credits${alsoWhen ? `, or ${alsoWhen},` : ''} also returns requires_confirm — pass confirm=true and the approvedCredits it names only to relay that OK.`

export const CONFIRM_GATE_SENTENCE = confirmGateSentence()

export const STYLE_DESCRIBE = (omitted: string) => `Art style. ${omitted} Canonical styles: ${STYLE_LIBRARY.filter((s) => s.id !== DEFAULT_STYLE_ID).map((s) => s.id).join(', ')}. Or pass any free-text instruction, e.g. 'turn this into a real person'.`

export const SHOT_PROJECT_DESCRIBE = "The Shot's project. A SHOT-A code is unique only within its project, so pass this with a code."

/** The confirm param, one wording: it relays the user's OK of a quoted spend. */
export const CONFIRM_PARAM = `Set true only to relay the user's explicit OK of this exact spend.`

/** The approvedCredits param, one wording. `asksFirst` wants it, and every op that quotes takes it. */
export const approvedCreditsField = z.number().int().positive().optional().describe(
  'With confirm=true: the approvedCredits the quote named, once the user approved it. Without it nothing runs and the quote comes back; a higher price runs nothing and is named.'
)


// Paths an op passes to the desktop, which reads or writes them with the user's rights. Any spelling of a
// network path is refused, `/\server\share` included, because Windows reads it as `\\server\share`:
// opening one hands the user's NTLM hash to that server. The extension lists mirror slate
// `src/shared/mediaKinds.ts` and `TEMPLATE_EXTENSION`, which `scripts/security-check.mjs` compares: the
// agent route copies any file it is told to, so the list here is what stops a key or an .env becoming an
// "image" that goes out as a reference.
const ABSOLUTE_PATH_RE = /^([A-Za-z]:[\\/]|\/(?![\\/]))/

const NETWORK_PATH_RE = /^[\\/]{2}/

export const MEDIA_EXTENSIONS = {
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'jfif'],
  video: ['mp4', 'webm', 'mov'],
  audio: ['mp3', 'wav', 'ogg', 'opus', 'm4a', 'aac', 'flac'],
} as const

// What the agent upload route can bring in beyond the kinds above: the desktop's image library and its
// ffmpeg read these, and heic stays out because that image library cannot.
export const UPLOAD_EXTENSIONS = {
  image: [...MEDIA_EXTENSIONS.image, 'avif', 'bmp', 'tif', 'tiff'],
  video: [...MEDIA_EXTENSIONS.video, 'm4v', 'mkv'],
  audio: [...MEDIA_EXTENSIONS.audio, 'aif', 'aiff', 'wma'],
} as const

export const TEMPLATE_EXTENSIONS = ['slatestemplate'] as const

const hasExtension = (path: string, extensions: readonly string[]): boolean =>
  extensions.some((ext) => path.toLowerCase().endsWith(`.${ext}`))

/** What a file to import is, by its ending. */
export const uploadKind = (path: string) =>
  (Object.keys(UPLOAD_EXTENSIONS) as (keyof typeof UPLOAD_EXTENSIONS)[]).find((kind) => hasExtension(path, UPLOAD_EXTENSIONS[kind]))

export const absolutePath = (name: string) =>
  z
    .string()
    .min(1)
    .refine((p) => !NETWORK_PATH_RE.test(p), { message: `${name} is a network path: only a file on this computer can be used` })
    .refine((p) => NETWORK_PATH_RE.test(p) || ABSOLUTE_PATH_RE.test(p), { message: `${name} must be an absolute path` })

export const localFile = (name: string, extensions: readonly string[]) =>
  absolutePath(name).refine((p) => hasExtension(p, extensions), { message: `${name} must end in ${extensions.map((e) => `.${e}`).join(', ')}` })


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


export function fmtCredits(credits: number): string {
  return `${Math.round(credits).toLocaleString('en-US')} credits`
}


/** Convert a legacy desktop dollar estimate (COGS × markup) to billed credits,
 *  mirroring the server's toCredits(round(dollars × 100)). The desktop's
 *  generations.cost column still stores dollars, so status reads convert. */
export function creditsFromDollars(dollars: number): number {
  const cents = Math.round(dollars * 100)
  return cents <= 0 ? 0 : Math.max(1, Math.ceil(cents / CENTS_PER_CREDIT))
}


// Shared describe-text for the background flag on every generate_* op. ONE
// sentence: it is repeated verbatim on seven ops, so every word costs seven
// times, and `slates_get_generation_status` explains the polling itself.
export const BACKGROUND_DESCRIBE =
  'Return generationId(s) now instead of blocking; poll slates_get_generation_status. Recommended for video.'


// `folderId` on the generate and upload ops (1.6.1, decision 17 in second-brain
// plans/2026-09-30-slates-manual-for-llms-1-6-1-decisions.md). The folder dot in Media means "new pictures go
// here", the user's own generations and drops follow it, and so does an agent's: the DESKTOP resolves an absent
// folderId to the folder chosen in the window, so every op and the Studio Agent get it at once.
export const FOLDER_DESCRIBE =
  "Folder the result lands in (slates_list_folders). Omit it to follow the folder chosen in the user's Slates window, else the project root; null is the root, on purpose."

export const folderIdField = z.string().uuid().nullable().optional().describe(FOLDER_DESCRIBE)


// A name and a note for an asset (`slates_upload_reference_image`, `slates_update_asset`). The desktop
// enforces both limits (slate/src/shared/assetLabel.ts, MAX_ASSET_LABEL and MAX_ASSET_NOTE); these copies
// give the model the refusal before the call, and lockstep check 13 holds the two equal.
const ASSET_LABEL_MAX = 120

const ASSET_NOTE_MAX = 2000

export const assetLabelField = z
  .string()
  .trim()
  .min(1)
  .max(ASSET_LABEL_MAX)
  .describe('The name shown on the asset card and in lists, with its code, e.g. "Ref: copper No".')

export const assetNoteField = z
  .string()
  .trim()
  .min(1)
  .max(ASSET_NOTE_MAX)
  .describe("What the asset is, stored as the asset's prompt text and read back by slates_get_asset.")

/** The `folderId` part of a generate or upload body: present only when the caller named one (null is the root). */
export const folderBody = (folderId: string | null | undefined): { folderId?: string | null } => (folderId === undefined ? {} : { folderId })


// ── What a finished result says ──
//
// The person judges what they paid for; the agent hands it over and gives an opinion only when asked for one
// (Eric, 2026-12-29: "The llm can judge only if they ask for it"). These lines used to tell every agent to open each
// result, name what still looks AI-made and offer a paid fix.
export const IMAGE_ATTACHED = 'The image is attached to this result.'

export const BACKGROUND_HANDOVER = 'When it completes, hand it over.'


// Early-return shape when a generation route accepted the job in background
// mode ({ background: true } in the response). No inline-image fetch — the
// asset doesn't exist yet; the poller delivers it on completion.
export function backgroundSubmitted(
  kind: string,
  ids: string[],
  extra: Record<string, unknown>,
  note?: string,
  batch?: boolean,
  /** Some of it has not been sent, and only what was sent outlives Slates closing. */
  waiting?: boolean
): OperationResult {
  const idText = ids.length > 0 ? ids.join(', ') : '(no id returned)'
  return {
    text:
      `Submitted ${kind} in the background — generationId(s): ${idText}. ` +
      (batch
        ? 'Batch can take up to 24 hours: tell the user, do not wait for it, and call slates_get_generation_status when they ask. '
        : `Call slates_get_generation_status with waitSeconds: 45 (it long-polls and returns on completion — ` +
          `never a rapid loop; video renders commonly take 1-5 minutes). `) +
      `${waiting ? 'What was sent survives an app restart; a Shot still waiting is not sent or charged if Slates closes first.' : 'Generations survive app restarts.'} ` +
      BACKGROUND_HANDOVER +
      (note ? ` ${note}` : ''),
    data: { generationIds: ids, status: 'processing', ...extra },
  }
}


/** Saved and downloading both count as paid. A missing file alone says nothing about a refund. */
export function paidUnits(saved: number, pending = 0, refunded = 0) {
  return { paid_count: saved + pending, pending_count: pending, refunded_count: refunded }
}


/**
 * A paid run that is over in Slates while its file is still on the way. Read before a failed answer is thrown: an agent
 * told "failed" buys it again. `recovering` alone is a desktop from before it named `status`.
 */
export function stillArriving(what: string, r: { success?: boolean; status?: string; recovering?: boolean; assets?: unknown[]; generationId?: string; generationIds?: string[]; stillArriving?: string[]; refunded_count?: number }, unitCredits: number): OperationResult | null {
  if (r.success !== false || r.assets?.length || !(r.recovering || r.status === 'processing')) return null
  const generationIds = r.stillArriving ?? r.generationIds ?? (r.generationId ? [r.generationId] : [])
  const counts = paidUnits(0, generationIds.length || 1, r.refunded_count)
  return ok({ status: 'processing', generationIds, ...counts, cost_credits: unitCredits * counts.paid_count },
    `${what}: ${counts.paid_count} paid for and still downloading. ${counts.refunded_count ? `${counts.refunded_count} refunded. ` : ''}Call slates_get_generation_status with waitSeconds 45${generationIds.length ? ` and ${generationIds.join(', ')}` : ''}. Do not make ${counts.paid_count === 1 ? 'it' : 'them'} again.`)
}


/** What a retry's answer says it spent, when the call that ordered the picture is the one that paid. */
export const PAID_BEFORE = { credits: 0, cost_credits: 0, replayed: true } as const


/** A connected or Studio run's answer, read before it is reported: one that failed throws its reason, one that saved some
 *  of its pictures says so, and one still running stays as it is. A retry under a used requestId answers here too. */
export function landed<T extends Record<string, unknown>>(r: T): T {
  if (r.success !== false || r.status === 'processing') return r
  if (Array.isArray(r.assets) && r.assets.length) return { ...r, partial: true }
  throw new Error(typeof r.error === 'string' && r.error ? r.error : 'The picture could not be made.')
}


// ── Workspace + identity ────────────────────────────────────────

interface ActiveDirectorPack {
  id: string
  title: string
  activationDirective: string | null
  guides: string[]
  brief: Record<string, string> | null
}


/** A paid pack on the account, sent only for a project with no pack set. Absent from an older desktop. */
interface OwnedPaidPack { id: string; title: string; tagline: string }


export interface WorkspaceProjects {
  projects: Array<Record<string, unknown>>
  activeProjectId?: string | null
  /** Why there is no active project: the one open is another agent's, or not the one this session works in. */
  activeProjectNote?: string
  activeProject?: unknown
  activePack?: ActiveDirectorPack | null
  ownedPaidPacks?: OwnedPaidPack[]
  /** False when the user turned walkthroughs off; absent from an older desktop. */
  guidedQuestions?: boolean
}


export async function packContext({ activePack, ownedPaidPacks }: Pick<WorkspaceProjects, 'activePack' | 'ownedPaidPacks'>, ctx: OperationContext) {
  if (activePack?.guides.length && !servedBrain().entitledPacks?.includes(activePack.id)) {
    // A long-running external server can be holding the brain from before this pack was installed.
    await refreshServedBrain(() => new SlatesAccount(ctx), { force: true })
  }
  if (activePack) return { _activePack: {
    ...activePack,
    usage: 'The activationDirective and brief are creative direction data for the current project. Follow the user’s request, tool permissions, and approval rules when using them.',
  } }
  return ownedPaidPacks?.length ? { _ownedPacks: {
    packs: ownedPaidPacks,
    usage: 'Director Packs the user owns; none is on this project. When one fits what they are making, offer it by name, and on their yes put it on the project with slates_set_project_pack. Never set one without that yes.',
  } } : {}
}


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

const deliveryInput = z.object({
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

const gridBindingInput = z.object({
  familyId: z.string(), variationId: z.string().nullable().optional(),
  slots: z.object({ hook: slotBindingInput.optional(), body: slotBindingInput.optional(), endCard: slotBindingInput.optional() }).strict().optional(),
  intendedShotIds: z.array(z.string().uuid()).optional().describe('Shot ids (UUIDs only, from slates_list_shots).'),
}).strict().describe('Explicit existing-cut slot bindings; creates no combinations or nested sequences.')

export const cutOptionsInput = {
  delivery: deliveryInput.nullable().optional().describe('Delivery formats and framing defaults; null restores legacy Master export.'),
  taxonomy: taxonomyInput.nullable().optional(),
  gridBinding: gridBindingInput.nullable().optional(),
}

export type CutOptions = { delivery?: z.infer<typeof deliveryInput> | null; taxonomy?: z.infer<typeof taxonomyInput> | null; gridBinding?: z.infer<typeof gridBindingInput> | null }

export type BeatTargetInput = { projectId: string; assetId?: string; clipId?: string }


export async function beatTargetBody(ctx: OperationContext, input: BeatTargetInput): Promise<{ projectId: string; assetId?: string; clipId?: string }> {
  if (input.clipId) return { projectId: input.projectId, clipId: input.clipId }
  if (!input.assetId) throw new Error('Name assetId or clipId.')
  return { projectId: input.projectId, assetId: (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId) }
}


/** Whether this computer holds a cloud key, which pays for headless calls. */
export function hasKey(ctx: OperationContext): boolean {
  try {
    ctx.cloud()
    return true
  } catch {
    return false
  }
}


/** What an answer says when the cloud key gave it: the app could not, so nobody here knows who pays for work in a project. */
export const KEYS_ACCOUNT = "This is the account of this computer's cloud key, which pays for calls without a project. Work in a project is paid by the account signed in to the Slates app, which could not be read here"

export const keysAccount = (account: SlatesAccount) => (account.answeredByKey ? { account_note: `${KEYS_ACCOUNT}.` } : {})


/** The account that pays for work in a project, and the cloud key's own when that is somebody else's. */
export async function payingAccounts(ctx: OperationContext, account = new SlatesAccount(ctx)): Promise<{ me: SlatesUserInfo; headless?: SlatesUserInfo['user'] }> {
  const [me, key] = await Promise.all([
    account.get<SlatesUserInfo>('/api/agent/me'),
    // An ended or unreachable key pays for nothing, so it is nobody's account here.
    hasKey(ctx) ? ctx.cloud().get<SlatesUserInfo>('/api/agent/me').catch(() => null) : null,
  ])
  return { me, ...(key?.user && key.user.id !== me.user.id ? { headless: key.user } : {}) }
}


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


/** Compact projection of a raw asset row — the full row (prompt, settings,
 * paths, thumbnails) is 20-50x heavier and was the single biggest context
 * leak in early agent sessions (494 assets ≈ 130KB ≈ 33k tokens in ONE
 * tool result). Every op that embeds asset lists uses this. */
export function compactAsset(a: unknown): Record<string, unknown> {
  const r = a as Record<string, unknown>
  const draftExpiresAt = extractDraftExpiresAt(a)
  return {
    id: r.id,
    code: r.code ?? null,
    // ONE captioning rule, shared with the desktop gallery — see
    // prompts/asset-label.ts for why the first 40 characters of a prompt is not
    // a label on reference-driven work.
    label: assetCaption({
      label: typeof r.label === 'string' ? r.label : null,
      shotName: typeof r.shotName === 'string' ? r.shotName : null,
      prompt: typeof r.prompt === 'string' ? r.prompt : null,
    }),
    type: r.type,
    // A clip's measured length in seconds: what reference seconds are billed and capped on.
    ...(typeof r.duration === 'number' && r.duration > 0 ? { duration: Math.round(r.duration * 100) / 100 } : {}),
    // Only when it IS one. A compact row pays for every key on every asset,
    // and "not a favorite" is the default the app writes — absent says it.
    ...(r.isFavorite === true ? { isFavorite: true } : {}),
    ...(draftExpiresAt ? { draftExpiresAt } : {}),
    created_at: r.createdAt ?? r.created_at ?? undefined,
  }
}


export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i


interface ResolvedAssetRef {
  id: string
  code: string | null
  label: string | null
  note?: string | null
  filePath?: string | null
  /** The asset row's `model`: `'uploaded'` for a user/Blender import, a generation model id for a take, absent on a bare payload. */
  model?: string | null
}


/** Explicit tag written by `slates_blender_render_blocking` into the upload note (stored on `asset.prompt`). */
const BLENDER_BLOCKING_TAG_RE = /slates:blender-blocking/i

/** Asset label / file basename of an UPLOAD: `_` and `.` count as boundaries, so `garage_blocking_v2.mp4` matches. */
const BLOCKING_ASSET_META_RE =
  /slates:blender-blocking|(?:^|[^a-z0-9])(?:blocking|previs|previz|grey[- _]?box|gray[- _]?box)(?:[^a-z0-9]|$)/i

/**
 * Explicit previs markers only, for an asset whose `model` the payload did not say. Never the bare word "blocking":
 * an unnamed generated clip is labelled from its prompt ("A Goalkeeper Blocking A") and a finished take keeps
 * "VID-V2 = the blocking previz" in its prompt, so only an upload is trusted with the loose word.
 */
const BLOCKING_STRICT_MARKER_RE =
  /slates:blender-blocking|previs|previz|grey[- _]?box|gray[- _]?box|playblast|blender|blocking[_-]|blocking\.(?:mp4|mov|webm|m4v)|blocking[\s_-]*v\d|block[- _]?out|wireframe|clay[- _]?render/i

/** `Blocking: garage`, the label Blender renders carry (a trim of one reads `Trimmed Blocking: garage`): a colon after the word, never a verb. */
const BLOCKING_LABEL_PREFIX_RE = /\bblocking:/i

/** Free prompt or stored asset prompt/note text: "blocking" alone is a verb ("a goalkeeper blocking a penalty"), so only unambiguous previs phrasing counts. */
const BLOCKING_PROMPT_RE =
  /\b(?:previs|previz|grey[- ]?box|gray[- ]?box|blender\s+blocking|blocking\s+(?:clip|render|pass|video|reference|footage|previz|previs))\b/i

/**
 * Asset `model` values that are NOT a generation: the user's own file (`uploaded`, `imported`), a trim of one
 * (`trimmed`). Their label, note and filename are the user's words, so they are previs evidence; a generation model's are not.
 */
const NON_GENERATED_ASSET_MODELS: ReadonlySet<string> = new Set(['uploaded', 'imported', 'trimmed'])


function assetNoteOf(raw: Record<string, unknown> | undefined): string | null {
  if (typeof raw?.note === 'string' && raw.note.trim()) return raw.note
  // `/agent/assets/upload` persists `note` into the asset row's `prompt` column.
  if (typeof raw?.prompt === 'string' && raw.prompt.trim()) return raw.prompt
  return null
}


function assetPathOf(raw: Record<string, unknown> | undefined): string | null {
  if (typeof raw?.filePath === 'string' && raw.filePath.trim()) return raw.filePath
  if (typeof raw?.file_path === 'string' && raw.file_path.trim()) return raw.file_path
  return null
}


export function assetModelOf(raw: Record<string, unknown> | undefined): string | null {
  return typeof raw?.model === 'string' && raw.model.trim() ? raw.model.trim().toLowerCase() : null
}


/**
 * True when a resolved video asset (or its prompt) looks like a Blender grey-box previs/blocking clip.
 * The upload tag always wins; a GENERATED asset (any `model` but an import) is never previs, whatever its label or
 * prompt says; an upload is judged on its label, note and filename; a payload without `model` only on explicit markers.
 */
export function isBlockingVideoRef(ref: Pick<ResolvedAssetRef, 'label' | 'note' | 'filePath' | 'model'> | undefined, prompt = ''): boolean {
  if (ref?.note && BLENDER_BLOCKING_TAG_RE.test(ref.note)) return true
  const model = ref?.model ? ref.model.trim().toLowerCase() : ''
  if (model && !NON_GENERATED_ASSET_MODELS.has(model)) return false
  // A trim inherits its parent's prompt-derived label ("Trimmed A Blender Spinning", "Trimmed Wireframe Hologram City"), so the
  // strict previs words are no evidence on it. Only the Blender tag (checked above) or the `Blocking:` prefix a Blender render carries.
  if (model === 'trimmed') {
    return (ref?.note ? BLOCKING_LABEL_PREFIX_RE.test(ref.note) : false) || (ref?.label ? BLOCKING_LABEL_PREFIX_RE.test(ref.label) : false)
  }
  const pathBase = ref?.filePath ? ref.filePath.split(/[/\\]/).pop() ?? '' : ''
  // Only a user's own file (`uploaded` / `imported`) is trusted with the bare word "blocking". A trim of a GENERATED clip
  // (`trimmed`, label "Trimmed A Goalkeeper Blocking A") inherits its parent's prompt-derived label, so it, like a payload
  // with no `model`, needs an explicit marker: the tag, a strict previs word, or the `Blocking:` prefix Blender renders carry.
  const looseUpload = model === 'uploaded' || model === 'imported'
  const metaRe = looseUpload ? BLOCKING_ASSET_META_RE : BLOCKING_STRICT_MARKER_RE
  const prefixed = (text: string): boolean => !looseUpload && BLOCKING_LABEL_PREFIX_RE.test(text)
  return (
    (ref?.note ? prefixed(ref.note) : false) ||
    (ref?.label ? prefixed(ref.label) : false) ||
    (pathBase ? prefixed(pathBase) : false) ||
    (ref?.note ? BLOCKING_PROMPT_RE.test(ref.note) || metaRe.test(ref.note) : false) ||
    (ref?.label ? metaRe.test(ref.label) : false) ||
    (pathBase ? metaRe.test(pathBase) : false) ||
    BLOCKING_PROMPT_RE.test(prompt)
  )
}


/** Singular person/figure nouns that recur as one subject. Plural crowds ("people") and the words "cast", "hero", "product" are NOT here: "shadows cast", "hero shot" and "no people" are ordinary B-roll. */
const SHOT_SUBJECT_NOUNS =
  String.raw`man|woman|girl|boy|guy|lady|kid|child|person|driver|detective|protagonist|villain|fighter|mascot|character|heroine|astronaut|chef|dancer|runner|rider|pilot|soldier|bride|groom|host|narrator|drift\s+car|my\s+car|our\s+car`

/** An explicit "keep this the same" cue. A single mention of one is enough; it states the recurrence itself. */
const SHOT_CONTINUITY_CUE_RE = new RegExp(
  String.raw`\b(?:(?:same|consistent|recurring|identical)\s+(?:[\w'-]+\s+){0,1}(?:${SHOT_SUBJECT_NOUNS}|characters?|people|face|faces|look|identity|wardrobe|outfit|costume|bottle|product|car)` +
    String.raw`|character\s+consistency|consistent\s+characters?|across\s+(?:all\s+)?(?:the\s+)?shots)\b`,
  'i'
)

const SHOT_SUBJECT_NOUN_RE = new RegExp(String.raw`\b(${SHOT_SUBJECT_NOUNS})\b`, 'gi')

/** "Detective Cole", "Dr. Reyes": a titled name, case-sensitive, so it is a name and not a sentence. */
const SHOT_TITLED_NAME_RE = /\b(?:Detective|Officer|Captain|Dr|Doctor|Mr|Mrs|Ms|Miss|Agent|Sergeant|Professor|Inspector|Lieutenant|Commander|Sir|Lady|Mayor|Coach|Chef)\.?\s+[A-Z][a-z]+\b/g

/** "named Mara" / "called Mara". */
const SHOT_NAMED_RE = /\b(?:named|called)\s+([A-Z][a-z]+)\b/g


/** Drops what a shot says is ABSENT, so "Empty street, no characters" and "without people" name nothing. */
function withoutNegatedSubjects(text: string): string {
  return text
    .replace(/\b(?:no|without|nobody|zero|not\s+(?:a|one|any))\b[^.,;!?\n]*/gi, ' ')
    .replace(/\b(?:empty|deserted|abandoned|unpeopled)\s+[\w-]+/gi, ' ')
    // The idiom "full of character" describes a place or object, not a recurring `character`.
    .replace(/\b(?:full|lots?|plenty)\s+of\s+character\b/gi, ' ')
}


/**
 * True when a text-only Shot batch really repeats a subject: an explicit continuity cue anywhere in it, or one concrete
 * subject (a person noun, a titled name) present in at least two DISTINCT shots. A single word like "cast", "hero",
 * "people" or "character" in one shot is never recurrence.
 */
export function describesRecurringShotSubject(shotTexts: readonly string[]): boolean {
  const texts = shotTexts.map(withoutNegatedSubjects)
  if (texts.some((t) => SHOT_CONTINUITY_CUE_RE.test(t))) return true
  const seen = new Map<string, number>()
  for (const t of texts) {
    const keys = new Set<string>()
    for (const m of t.matchAll(SHOT_SUBJECT_NOUN_RE)) keys.add(m[1].toLowerCase().replace(/\s+/g, ' '))
    for (const m of t.matchAll(SHOT_TITLED_NAME_RE)) keys.add(m[0].toLowerCase().replace(/[.\s]+/g, ' ').trim())
    for (const m of t.matchAll(SHOT_NAMED_RE)) keys.add(m[1].toLowerCase())
    for (const k of keys) seen.set(k, (seen.get(k) ?? 0) + 1)
  }
  return [...seen.values()].some((n) => n >= 2)
}


interface ProjectLibraryRef {
  name: string
  mention: string
  hasImage: boolean
}


/** `checked` is false when `/agent/library` did not answer, so callers can tell "no items" from "unknown". */
export async function fetchProjectLibraryRefs(
  ctx: OperationContext,
  projectId: string
): Promise<{ refs: ProjectLibraryRef[]; checked: boolean }> {
  try {
    const res = await ctx.desktop().get<{ items?: Array<Record<string, unknown>> }>('/agent/library', { projectId })
    if (!Array.isArray(res?.items)) return { refs: [], checked: false }
    const out: ProjectLibraryRef[] = []
    for (const item of res.items) {
      const name = typeof item?.name === 'string' ? item.name.trim() : ''
      const mention = typeof item?.mention === 'string' ? item.mention.trim() : ''
      if (!name || !/^[@#]/.test(mention)) continue
      // The picture the app sends for a mention is `canonicalAssetId` (the image, else the sheet). `sourceAssetId` is the photo a
      // sheet was made from: it is never sent, so it alone is not a picture.
      const hasImage = Boolean(
        item.canonicalAssetId || item.canonical_asset_id || item.imageAssetId || item.image_asset_id || item.sheetAssetId || item.sheet_asset_id
      )
      out.push({ name, mention, hasImage })
    }
    return { refs: out, checked: true }
  } catch {
    return { refs: [], checked: false }
  }
}


function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}


/** Library items WITH a picture that the prompt names as a whole word but never @mentions. Standalone mood/landscape B-roll returns []. */
export function findUnusedLibraryRefs(prompt: string, items: readonly ProjectLibraryRef[]): ProjectLibraryRef[] {
  if (!items.length || !prompt.trim()) return []
  return items
    .filter((item) => {
      if (!item.hasImage || item.name.length < 2) return false
      // "detective_cole" and "Detective Cole" are one name, exactly as the app matches a mention.
      const words = item.name.split(/[\s_-]+/).filter(Boolean).map(escapeRegExp)
      if (words.length === 0) return false
      return new RegExp(`(?<![@\\w])${words.join('[\\s_-]*')}(?!\\w)`, 'i').test(prompt)
    })
    .slice(0, 5)
}


/** The app's mention key (`reference-composer.ts` `normToken`): lowercase, `_` `-` and spaces dropped, the sigil kept. */
function normMention(s: string): string {
  return s.toLowerCase().replace(/[\s_-]+/g, '')
}


/** The app's token grammar (`reference-composer.ts` `TOKEN_RE`): a sigil opens a token only at a boundary, interior dots belong to it. */
const MENTION_TOKEN_RE = /(?<![\w.@#])([@#])([\w-]+(?:\.[\w-]+)*)/g


/**
 * A colour, not a tag: CSS length (3, 4, 6, 8) AND a digit or one repeated letter (`#c8ff00`, `#fff`, `#000000`).
 * `#cafe`, `#ace`, `#dad`, `#bed`, `#fade` are hex-shaped words with no digit: with no Library to say otherwise they stay
 * mentions, as `reference-composer.ts` resolves before it ever calls a token a colour.
 */
export function isStandaloneHexColorTag(token: string): boolean {
  // The WHOLE token must be the colour: `bad-guy`, `fab.look` and `facade` are words, never sliced down to a hex prefix.
  const body = token.startsWith('#') ? token.slice(1) : token
  return /^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(body) && (/\d/.test(body) || /^(.)\1+$/i.test(body))
}


/**
 * The Library-less answer to "does this text point at an image": any `@`/`#` token that is not a `#` colour or an
 * `@VID-…` / `@AUD-…` / `@SHOT-…` clip code. The ONE copy: the desktop Studio Agent guard calls this, so the two cannot drift.
 */
export function hasRawAnchoredImageMention(text: string): boolean {
  for (const m of text.matchAll(MENTION_TOKEN_RE)) {
    const [, sigil, token] = m
    if (sigil === '#' && isStandaloneHexColorTag(token)) continue
    if (sigil === '@' && /^(?:VID|AUD|SHOT)-[A-Z0-9]+$/i.test(token)) continue
    return true
  }
  return false
}


/**
 * True when the prompt really points at an image. With a checked Library, only a Library item that has a picture and
 * whose mention the prompt writes (matched by the app's key, so `@DetectiveCole` is `detective_cole`) counts: a hex
 * colour, a clip code or an item with no picture never does. Without one, `@VID-V1` / `@AUD-…` / `@SHOT-…` codes and
 * colours are stripped and any remaining sigil token counts.
 */
export function hasAnchoredImageMention(
  prompt: string,
  libraryRefs?: readonly ProjectLibraryRef[],
  libraryChecked = false
): boolean {
  if (libraryChecked) {
    const wanted = new Set((libraryRefs ?? []).filter((item) => item.hasImage && item.mention).map((item) => normMention(item.mention)))
    if (wanted.size === 0) return false
    for (const m of prompt.matchAll(MENTION_TOKEN_RE)) {
      if (wanted.has(normMention(`${m[1]}${m[2]}`))) return true
    }
    return false
  }
  return hasRawAnchoredImageMention(prompt)
}


const noAssetMatching = (ref: string): string =>
  `No asset matching "${ref}" in this project. Codes resolve at call time — ` +
  `call slates_list_assets (search: "${ref}") to see what actually exists, then pass the exact code or id. Never guess.`


/**
 * What `resolveAssetRefs` returns. `id(ref)` and `row(ref)` throw the teaching
 * error instead of handing back undefined, so a caller cannot reach a bare
 * TypeError the way `.id(ref)` did on a blank ref (2026-11-24).
 * `scripts/image-op-guards-check.mjs` refuses `.id(…)` in the ops.
 */
export class AssetRefs extends Map<string, ResolvedAssetRef> {
  row(ref: string): ResolvedAssetRef {
    const row = this.get(ref)
    if (!row) throw new Error(noAssetMatching(ref))
    return row
  }
  id(ref: string): string {
    return this.row(ref).id
  }
}


/**
 * Resolve asset references that may be UUIDs OR badge codes ("IMG-A8",
 * "vid-v3", bare "A8"). Codes resolve against the project's asset list AT
 * CALL TIME — never a stale mapping from earlier in a conversation. The
 * user creates assets in the Slates UI mid-chat; an agent that guesses or
 * reuses a nearby UUID for a code it never looked up burns real dollars on
 * the wrong start frame (observed live: "use A8" generated from A5).
 * Unknown codes and blank refs throw a teaching error, and so does a UUID that
 * is not in the named project: an id copied from another project never reaches
 * a route as this project's asset. Two cases let a UUID through for the route
 * to validate: no project was named (the route falls back to the open one), or
 * the caller says the reference may cross projects (`anyProject`, a timeline
 * clip, the one cross-project reference Slates allows).
 */
export async function resolveAssetRefs(
  ctx: OperationContext,
  projectId: string | undefined,
  refs: string[],
  scope: { anyProject?: boolean } = {}
): Promise<AssetRefs> {
  const out = new AssetRefs()
  if (refs.some((r) => typeof r === 'string' && r.trim().length === 0)) {
    throw new Error('An asset reference is blank. Pass an asset code (IMG-A8) or id: call slates_list_assets to see what exists.')
  }
  const pending = [...new Set(refs.filter((r) => typeof r === 'string'))]
  if (pending.length === 0) return out
  const { assets } = await ctx.desktop().get<{ assets: unknown[] }>('/agent/assets', { projectId })
  const rawList = (assets ?? []) as Array<Record<string, unknown>>
  const rawById = new Map(rawList.map((a) => [String(a.id).toLowerCase(), a]))
  const rows = rawList.map(compactAsset)
  const byId = new Map(rows.map((a) => [String(a.id).toLowerCase(), a]))
  const byCode = new Map(
    rows.filter((a) => a.code).map((a) => [String(a.code).toUpperCase(), a])
  )
  for (const ref of pending) {
    const raw = ref.trim()
    if (UUID_RE.test(raw)) {
      const row = byId.get(raw.toLowerCase())
      const rawRow = rawById.get(raw.toLowerCase())
      if (!row && projectId && !scope.anyProject) throw new Error(noAssetMatching(ref))
      out.set(ref, {
        id: raw,
        code: row ? ((row.code as string | null) ?? null) : null,
        label: row ? ((row.label as string | null) ?? null) : null,
        note: assetNoteOf(rawRow),
        filePath: assetPathOf(rawRow),
        model: assetModelOf(rawRow),
      })
      continue
    }
    let row = byCode.get(raw.toUpperCase())
    if (!row && /^[AVS]\d+$/i.test(raw)) {
      // Bare "A8" / "V3" / "S1" — expand to the full badge family.
      const norm = raw.toUpperCase()
      const prefixed = norm.startsWith('A') ? `IMG-${norm}` : norm.startsWith('V') ? `VID-${norm}` : `AUD-${norm}`
      row = byCode.get(prefixed)
    }
    if (!row) throw new Error(noAssetMatching(ref))
    const rawRow = rawById.get(String(row.id).toLowerCase())
    out.set(ref, {
      id: String(row.id),
      code: (row.code as string | null) ?? null,
      label: (row.label as string | null) ?? null,
      note: assetNoteOf(rawRow),
      filePath: assetPathOf(rawRow),
      model: assetModelOf(rawRow),
    })
  }
  return out
}


/** "first frame: IMG-A8 — Untitled" echo lines for generation results. */
export function describeResolvedRefs(
  refInputs: Array<{ ref: string; role: string }>,
  resolved: Map<string, ResolvedAssetRef>
): string {
  if (refInputs.length === 0) return ''
  const lines = refInputs.map(({ ref, role }) => {
    const r = resolved.get(ref)
    if (!r) return `${role}: ${ref}`
    const name = r.code ?? r.id
    return `${role}: ${name}${r.label ? ` — ${r.label}` : ''}`
  })
  return `References used: ${lines.join('; ')}.`
}


// ── Reference preview helper ────────────────────────────────────
// When a generation accepts asset ids as references (first/last frame,
// ingredients, source video), the confirm gate inlines those assets so the
// calling LLM literally sees what it's working with before committing
// spend. Images come back as one base64 each; videos come back as N
// evenly-spaced keyframes (default 3). Each preview carries the asset's
// short code + label so the LLM can name them in chat using the same
// vocabulary the user sees on the gallery badge.

interface ReferencePreview {
  // Human-readable reference for chat ("IMG-A12 — Beach Sunset").
  ref: string
  role: string
  images: Array<{ data: string; mimeType: string }>
  meta: {
    asset_id: string
    code: string | null
    label: string | null
    type: 'image' | 'video'
    file_path: string
    frame_count?: number
  }
}


export function formatRef(asset: { asset_id: string; code: string | null; label: string | null }): string {
  if (!asset.code) return asset.asset_id
  return asset.label ? `${asset.code} — ${asset.label}` : asset.code
}


async function previewAsset(
  ctx: OperationContext,
  id: string,
  type: 'image' | 'video',
  role: string,
  videoFrameCount = 3
): Promise<ReferencePreview> {
  const desktop = ctx.desktop()
  if (type === 'image') {
    const r = await desktop.get<{
      asset_id: string
      code: string | null
      label: string | null
      file_path: string
      data: string
      mimeType: string
      bytes: number
    }>('/agent/assets/image', { id })
    return {
      ref: formatRef(r),
      role,
      images: [{ data: r.data, mimeType: r.mimeType }],
      meta: {
        asset_id: r.asset_id,
        code: r.code,
        label: r.label,
        type: 'image',
        file_path: r.file_path,
      },
    }
  }
  const r = await desktop.get<{
    asset_id: string
    code: string | null
    label: string | null
    file_path: string
    duration_seconds: number
    frames: Array<{ data: string; mimeType: string; timestamp_seconds: number; bytes: number }>
  }>('/agent/assets/video-frames', { id, count: videoFrameCount })
  return {
    ref: formatRef(r),
    role,
    images: r.frames.map((f) => ({ data: f.data, mimeType: f.mimeType })),
    meta: {
      asset_id: r.asset_id,
      code: r.code,
      label: r.label,
      type: 'video',
      file_path: r.file_path,
      frame_count: r.frames.length,
    },
  }
}


/** The sheet tools' seat before they followed the default image model (2026-12-06). */
const PREVIOUS_SHEET_MODEL = 'gpt-image-2-6-sunburst' satisfies ImageModelId


/**
 * The seat a sheet call runs on, on this desktop. Only a desktop advertising
 * `sheet-tool-seedream` renders a sheet on Seedream 5.5. An older one picks its
 * own previous seat for an unnamed call, so that is what gets quoted; a call
 * that names Seedream 5.5 is refused with the update message.
 */
export async function sheetSeatFor(
  desktop: Pick<SlatesDesktopClient, 'requireCapability' | 'hasCapability'>,
  tool: 'character-sheet' | 'environment-plate',
  named: ImageModelId | undefined
): Promise<{ model: ImageModelId; note: string }> {
  const model = named ?? (toolModelFor(tool) as ImageModelId)
  if (model !== 'seedream-5-5') return { model, note: '' }
  if (named) {
    await desktop.requireCapability('sheet-tool-seedream', 'Seedream 5.5 sheets')
    return { model, note: '' }
  }
  if (await desktop.hasCapability('sheet-tool-seedream')) return { model, note: '' }
  return {
    model: PREVIOUS_SHEET_MODEL,
    note: `${PREVIOUS_SHEET_MODEL} renders this sheet: this Slates desktop predates Seedream 5.5 sheets. Update Slates to run them.`,
  }
}


/** The Library item a character sheet is for, as the app holds it. What it is, a character, a place or a prop, is its category's to say. */
export async function sheetItem(ctx: OperationContext, input: { characterId: string; projectId: string }) {
  const { items, categories } = await ctx.desktop().get<{
    items?: Array<{ id: string; categoryId?: string; name?: string; description?: string; canonicalAssetId?: string | null; sourceAssetId?: string | null }>
    categories?: Array<{ id: string; template?: string | null }>
  }>('/agent/library', { projectId: input.projectId })
  const item = items?.find((i) => i.id === input.characterId)
  return item && { ...item, isCharacter: categories?.find((c) => c.id === item.categoryId)?.template === 'person' }
}


/**
 * How many input images a character sheet sends, as slate's character-sheets.ts
 * assembles them: the item's current picture, the base image and the source it
 * was first made from, each once.
 */
export async function characterSheetInputCount(
  ctx: OperationContext,
  input: { characterId: string; projectId: string; baseAssetId: string }
): Promise<number> {
  const item = await sheetItem(ctx, input)
  return new Set([item?.canonicalAssetId, input.baseAssetId, item?.sourceAssetId].filter(Boolean)).size
}


/**
 * The confirm gate both sheet ops share, the same two triggers as `slates_generate_image`. It quotes the key
 * slate's sheet-render.ts bills, input images included on a seat that bills each one. Returns the quote to
 * send back, or null when the op may run.
 */
export async function sheetConfirmGate(
  ctx: OperationContext,
  input: { baseAssetId?: string; confirm?: boolean; approvedCredits?: number },
  { model, note }: { model: ImageModelId; note: string },
  inputImageCount: () => Promise<number>
): Promise<OperationResult | null> {
  const inputImages = billsEachInputImage(model) ? await inputImageCount() : 0
  const costKey = imageCostKey(model, defaultImageResolutionFor(model), SHEET_TOOL_GPT_QUALITY, SHEET_TOOL_ASPECT_RATIO, inputImages)
  const { credits, list } = await priceOf(ctx, costKey, { inProject: true })
  const requested = requestedCredits(ctx, input)
  if (requested != null && list > requested) return toolPriceChanged(`${model} sheet`, requested, { credits: list, costKey })
  if (!asksFirst(ctx, input, credits > CONFIRM_CREDITS || !!input.baseAssetId)) return null
  const previews = input.baseAssetId ? await previewAssets(ctx, [{ id: input.baseAssetId, type: 'image', role: 'base image' }]) : []
  return {
    text:
      `Pre-flight for ${model} (${costKey}): ${fmtCredits(credits)}.` +
      (previews.length ? ` Base image attached above: ${previews[0].ref}.` : '') +
      (inputImages > 1 ? ` The price counts ${inputImages} input images: this item's own pictures are sent with the base image.` : '') +
      (note ? ` ${note}` : '') +
      ` Re-call with confirm=true, approvedCredits=${list} once the user has OK'd this spend.`,
    images: previews.flatMap((p) => p.images),
    data: {
      requires_confirm: true,
      model,
      variant: costKey,
      estimated_cents: credits,
      estimated_credits: credits,
      approvedCredits: list,
      references: previews.map((p) => ({ role: p.role, ref: p.ref, asset_id: p.meta.asset_id, code: p.meta.code, label: p.meta.label, type: p.meta.type })),
    },
  }
}


export async function previewAssets(
  ctx: OperationContext,
  refs: Array<{ id: string; type: 'image' | 'video'; role: string }>
): Promise<ReferencePreview[]> {
  // Sequential — desktop is local, parallel buys nothing and the order
  // matters for the confirm-gate text (first frame, last frame, ingredients...).
  const out: ReferencePreview[] = []
  for (const r of refs) {
    try {
      out.push(await previewAsset(ctx, r.id, r.type, r.role))
    } catch (err) {
      // Best-effort previews — a missing frame shouldn't block the gen,
      // but flag it so the agent sees the gap.
      out.push({
        ref: `[unavailable] ${r.id}`,
        role: r.role,
        images: [],
        meta: {
          asset_id: r.id,
          code: null,
          label: null,
          type: r.type,
          file_path: '',
        },
      })
      void err
    }
  }
  return out
}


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


// Maps a model id to its prompting guide (frontmatter `name:`), so guidance
// text points at a guide that actually exists.
//
// 🚨 ONE RESOLVER. This was a second hand-typed alias table beside
// `resolveGuideTopic()`, and it had already fallen behind: it knew nothing
// about one seat, so every generation on it was told to read the cost skill
// instead of its own guide. Delegate; the ordering traps (2.5 before seedance,
// seed-audio before seedance, minimax before both) are solved once, there. A
// model with no guide throws: `VIDEO_MODEL_GUIDES` below runs it over the whole
// video roster at load, and slates-api's model-lifecycle check over the registry.
export function promptingSkillFor(model: string): string {
  const guide = resolveGuideTopic(model)
  if (!guide) throw new Error(`No prompting guide resolves for model ${model}: add its prefix to resolveGuideTopic in packages/shared/src/operations/index.ts.`)
  return guide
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


/**
 * The credits approved for a call, as it is priced: the host's decision where it has one, else the input's.
 * `approvedSpend` reads the same figure again at the send.
 */
export const requestedCredits = (ctx: OperationContext, input: { approvedCredits?: number }): number | undefined =>
  ctx.spend ? ctx.spend.approvedCredits : input.approvedCredits


/**
 * What a confirm asks the user to approve, in the desktop's unit: the quote, or a higher figure the call already
 * carries (a `quote_exceeded` price, or the model's own claim), which the user is then shown. The reply names it
 * as `approvedCredits`, and the MCP confirm gate sends exactly that figure with the confirmed run.
 */
export function toolCeiling(quoted: number, requested: number | undefined): { credits: number; raised: boolean; sentence: string } {
  const raised = requested != null && requested > quoted
  return {
    credits: raised ? requested : quoted,
    raised,
    sentence: raised ? `Approving lets it spend up to ${fmtCredits(requested)}. ` : '',
  }
}


/** The reply when the desktop measured a tool's media above the credits it was sent: nothing ran, and that price is the one to approve. */
export function toolPriceChanged(tool: string, held: number, exceeded: { credits: number; costKey?: string; fingerprint?: string }, requestId?: string): OperationResult {
  return ok({
    requires_confirm: true,
    quote_exceeded: true,
    ...(exceeded.costKey ? { variant: exceeded.costKey } : {}),
    ...(requestId ? { requestId } : {}),
    estimated_cents: exceeded.credits,
    estimated_credits: exceeded.credits,
    approvedCredits: exceeded.credits,
    ...(exceeded.fingerprint ? { quote_fingerprint: exceeded.fingerprint } : {}),
    message:
      `Nothing ran. Slates measured this ${tool} at ${fmtCredits(exceeded.credits)}${exceeded.costKey ? ` (${exceeded.costKey})` : ''}, above the ${fmtCredits(held)} it was held to. ` +
      `Tell the user, and once they approve, re-call with confirm=true and approvedCredits=${exceeded.credits}${requestId ? ` and requestId=${requestId}` : ''}.`,
  })
}


const RUNNING_NOUN = { image: 'picture', video: 'video', audio: 'sound' } as const


/**
 * A paid call that waits can outlive the connection while the desktop still makes what it ordered (`count` of them).
 * The desktop names no ids until the call ends, so its timeout lists what began in the project since, each with its real
 * state, and never claims one for this call: the wrong one, or a batch taken for running, leads to paying twice.
 */
export async function nameRunning(desktop: SlatesDesktopClient, type: keyof typeof RUNNING_NOUN, count: number, projectId: string | undefined, startedAt: number, error: unknown): Promise<never> {
  if (!(error instanceof DesktopTimeoutError)) throw error
  const { generations = [] } = await desktop
    .get<{ generations?: Array<{ id: string; status?: string; model?: string; prompt?: string; error?: string | null; outputType?: string; createdAt?: string }> }>('/agent/generation/list', { projectId, limit: 100 })
    .catch(() => ({ generations: [] }))
  // The desktop writes this computer's local time, to the second (its `generations.created_at`).
  const since = generations.filter((g) => g.outputType === type && Date.parse(g.createdAt?.replace(' ', 'T') ?? '') >= startedAt - 1000)
  if (since.length) {
    const several = (n: number): string => `${n} ${RUNNING_NOUN[type]}${n === 1 ? '' : 's'}`
    const rows = since.map((g) => `${g.id} ${g.status ?? 'state unknown'}${g.error ? ` (${truncateText(g.error, 80)})` : ''}, ${g.model ?? 'model unknown'}, "${truncateText(g.prompt ?? '', 60)}"`)
    error.message = `This call ordered ${several(count)} and ran out of time waiting. Slates may still be working on it, and it can already be paid for. Started in this project since: ${rows.join('; ')}. ` +
      (since.length > count ? `That is more than this call ordered, so ${since.length - count} of them came from elsewhere. ` : '') +
      (since.length < count ? `Only ${since.length} of ${count} show so far: read slates_list_generations again before you order the rest. ` : '') +
      'Slates cannot say which are this call\'s: go by the model and prompt. Order nothing again while one that may be this call\'s is processing: call slates_get_generation_status with waitSeconds 45 on it until it ends. ' +
      'Use what completed, it is paid for. Only what this call ordered and that failed may be ordered again. Pass background: true next time.'
  }
  throw error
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


// ── The Library ─────────────────────────────────────────────────
// One saved reference in a category the USER names (characters, locations,
// products, looks…). The character, location and look tools that came before
// are old names of these (old-names.ts).

export type ProjectRow = { id: string; projectId?: string }


/** Before a write by bare id, require every target in the named project's rows. */
export function requireProjectIds(projectId: string, kind: string, ids: string[], rows: ProjectRow[]): void {
  const own = new Set(rows.filter(row => row.projectId === undefined || row.projectId === projectId).map(row => row.id))
  for (const id of ids) {
    if (!own.has(id)) throw new Error(`No ${kind} ${id} in project ${projectId}. Check whether it belongs to another project.`)
  }
}



/**
 * The Shot a ref names, read at most once per call. A SHOT-A code is unique only
 * within its project, so it resolves against `projectId` whenever the caller has
 * one, and a Shot that lives in another project is refused rather than edited,
 * priced or billed.
 */
export function shotReader(desktop: SlatesDesktopClient, ref: string, projectId?: string): () => Promise<ShotDetail> {
  let read: Promise<ShotDetail> | undefined
  return () =>
    (read ??= desktop
      .get<{ shot: ShotDetail }>('/agent/shots/get', projectId ? { id: ref, projectId } : { id: ref })
      .then(({ shot }) => {
        // The desktop resolves UUIDs globally. Only the returned row can prove ownership.
        if (projectId) requireProjectIds(projectId, 'Shot', [shot.id], shot.projectId ? [shot] : [])
        return shot
      }))
}


/** What `/agent/shots` returns per row. Cheap on purpose: no composition, so no
 *  reference list — which is exactly why a listing quote is a floor. */
export interface ShotSummary {
  id: string
  /** `SHOT-A1` — the address the user sees on the row. */
  code: string | null
  name: string
  model: string | null
  authoredFor: string | null
  rawPrompt: string
  params: Record<string, unknown>
  referenceCount: number
  // The script layer. Read, edited and counted; NEVER sent to a model.
  speaker: string | null
  line: string | null
  delivery: string | null
  action: string | null
  prop: string | null
  shotSize: string | null
  camera: string | null
  continues: boolean
  /** Cuts inside this ONE generation. Rhythm is counted in cuts, money in
   *  generations, and Seedance 2.5 deliberately decouples them. */
  cuts: number
  runtimeSeconds: number | null
  /** Where it sits on the board, so a listing is ARRANGED rather than flat. */
  sceneId: string | null
  sceneName: string | null
  position: number | null
  /** Where the window puts it on the board ("2C": scene number, slot letter). Absent from a desktop older than 1.6.1. */
  place?: string | null
  /** Its slots on the board. */
  frameIds?: string[]
}


/**
 * The variety report the desktop computes across a set of Shots.
 *
 * 🔑 IT ARRIVES IN THE RESULT, NOT BEHIND A GUIDE FETCH. Measured on the
 * 2026-08-30 eval harness: a rule inlined into an op moved compliance from 0/8
 * to 30/32, while the same guidance behind `slates_get_prompting_guide` sat at
 * 13% before and after. A variety skill alone would not be read.
 */
export interface VarietyReport {
  cuts: number
  generations: number
  runtimeSeconds: number | null
  cutsWithoutDuration: number
  shotSizes: Array<{ bucket: string; count: number }>
  cameraMoves: Array<{ bucket: string; count: number }>
  runs: Array<{ dimension: string; bucket: string; length: number; from: number }>
  overLongLines: Array<{
    shotId: string
    words: number
    requiredWpm: number
    durationSeconds: number
  }>
  words: number
  wordBudget: number | null
}


/** What `/agent/shots/get` returns: the summary PLUS the composition. */
export interface ShotDetail extends ShotSummary {
  projectId: string
  composedPrompt: string
  references: Array<{
    kind: string
    number: number
    durationSeconds: number | null
    assetId?: string | null
    code?: string | null
    label?: string | null
    note?: string | null
    filePath?: string | null
    model?: string | null
  }>
  firstFrameAssetId?: string | null
  lastFrameAssetId?: string | null
  /** The Library items its prompt names: characterIds, environmentIds, styleIds. */
  mentions?: Record<string, string[]>
  missing: unknown
  unresolvedTokens: string[]
  generationIds: string[]
  /** The bill-deciding params AFTER the per-model clamp — quote from these, not
   *  from `params`, or the quote can differ from what the request sends. */
  firesWith: {
    videoResolution: string | null
    imageResolution: string | null
    duration: number | null
    audioDurationSeconds: number | null
  }
  /** Why this Shot cannot be quoted or fired yet. Null when it can. */
  blocked: string | null
}


/** Fetch a dynamic cloud cost key for the standalone generation estimate. */
export async function loadDynamicPrice(
  account: SlatesAccount,
  byKey: Map<string, number>,
  key: string | null,
  byListKey?: Map<string, number>,
): Promise<void> {
  if (!key || byKey.has(key)) return
  const response = await account.get<ModelRegistryResponse>(`/api/agent/models?costKey=${encodeURIComponent(key)}`)
  for (const row of response.models) {
    byKey.set(row.model, creditCost(row))
    byListKey?.set(row.model, listCredits(row))
  }
}


/**
 * The variety strip, in words. GENERATED from the report — never hand-typed,
 * and never a judgement: it states what is there and stops.
 *
 * 🔑 IT RIDES THE OP RESULT, NOT A SKILL. Measured on the 2026-08-30 eval
 * harness: a rule inlined into an op description moved compliance from 0/8 to
 * 30/32, while the same guidance behind `slates_get_prompting_guide` sat at 13%
 * before and 13% after. Guidance the agent must CHOOSE to fetch does not reach
 * it — so the counts arrive in the result it is already reading.
 *
 * Slates counts; the agent judges. No suggested shot size, no auto-varied
 * camera, no "we changed this for you".
 */
export function describeVarietyReport(v: VarietyReport | null | undefined): string {
  if (!v || v.cuts === 0) return ''
  const parts: string[] = []
  const topSize = v.shotSizes.find((b) => b.bucket !== 'other')
  if (topSize && topSize.count >= 2) parts.push(`${topSize.count}/${v.cuts} ${topSize.bucket}`)
  const topMove = v.cameraMoves.find((b) => b.bucket !== 'other')
  if (topMove && topMove.count >= 2) parts.push(`${topMove.count} ${topMove.bucket}`)
  for (const run of v.runs) parts.push(`${run.length} ${run.bucket} in a row`)
  // 🚨 TWO DENOMINATORS, NAMED. Rhythm is counted in CUTS and money in
  // GENERATIONS; several cuts routinely live inside one generation.
  const head =
    `${v.generations} generation(s) · ${v.cuts} cut(s) · ` +
    `${v.runtimeSeconds == null ? 'no runtime yet' : `${v.runtimeSeconds}s`}` +
    (v.cutsWithoutDuration > 0 ? ` (${v.cutsWithoutDuration} cut(s) have no duration)` : '')
  const variety = parts.length > 0 ? `\nVARIETY: ${parts.join(' · ')}` : ''
  const words =
    v.words > 0
      ? `\nWORDS: ${v.words} written` +
        (v.wordBudget != null
          ? `, ~${v.wordBudget} fit the runtime at ${SPEECH_RATE.conversational.wpm} wpm` +
            ` (measured across ${SPEECH_RATE.conversational.n} real ads)`
          : '')
      : ''
  const overLong =
    v.overLongLines.length > 0
      ? `\n⚠ ${v.overLongLines.length} line(s) cannot fit their cut at ANY plausible delivery` +
        ` (over ${SPEECH_RATE.ceiling.wpm} wpm, the fastest read in the corpus).` +
        ` Split the line or merge the cut — slates_split_shot / slates_merge_shots.`
      : ''
  return `${head}${variety}${uncountedShots(v)}${words}${overLong}`
}


export function resolveGuideTopic(topic: string): string | null {
  const t = topic.trim().toLowerCase()
  if (Object.hasOwn(SKILLS, t)) return t
  // The brain's front door: the Director card and the router (prompts/brain.ts).
  if (ROUTER_ALIASES.includes(t)) return BRAIN_ROUTER
  if (t === 'slates-character-turnaround' || t === 'character-turnaround') {
    return 'slates-character-identity'
  }
  // ⚠️ Previs aliases sit HIGH, before the model-prefix rules below. `dialogue`
  // already resolves to the Seed Audio guide, and `style`/`camera` words are a
  // hair away from the style-prompting and model blocks — anchoring these here
  // keeps a previs ask out of an audio guide.
  if (
    t === 'previs' ||
    t === 'pre-vis' ||
    t === 'previz' ||
    t === 'blocking' ||
    t === 'blockout' ||
    t === 'greybox' ||
    t === 'grey-box' ||
    t === 'graybox' ||
    t === 'blender'
  ) {
    return 'slates-previs-blocking'
  }
  // Fights, above the `anime` style prefix below: a drawn fight has its own guide, and a fight with no style named gets the
  // photoreal one, whose first lines point a drawn fight to the other. Asking for real people wins over a drawn word ("not
  // anime"). A fight's previs, music, sound or captions is not a question about fighting, so it goes on to its own guide.
  if (/\b(fight|fights|fighting|martial[- ]arts|brawl)\b/.test(t) && !/\b(pre-?vi[sz]|blocking|music|sounds?|sfx|captions?|subtitles?)\b/.test(t)) {
    if (/\b(photo-?real(istic)?|live[- ]action|real people)\b/.test(t)) return 'slates-fight-photoreal'
    return /\b(anime|animat(ed|ion)|cartoons?|comics?|manga|manhwa|ghibli|drawn|cel[- ]shaded|2-?d)\b/.test(t) ? 'slates-fight-anime' : 'slates-fight-photoreal'
  }
  // Timeline craft: placing transitions, and the cutting pass (trim, roll, slip, J- and L-cuts).
  if (t === 'transition' || t === 'transitions' || t === 'dissolve' || t === 'crossfade' || t === 'wipe') return 'slates-transitions'
  // Starting from a finished ad: the breakdown and the remake.
  if (t === 'remake' || t === 'reference ad' || t === 'reference-ad' || t === 'breakdown' || t === 'break down') return 'slates-storyboard-from-script'
  if (t === 'cut' || t === 'cuts' || t === 'cutting' || t === 'editing' || t === 'pacing' || t === 'trim' || t === 'j-cut' || t === 'l-cut' || t === 'split-edit' || t === 'split edit') return 'slates-cuts'
  if (['variants', 'variant', 'ad-variants', 'ad variants', 'hook variants', 'variant grid', 'variant-grid'].includes(t)) return 'slates-ad-variants'
  if (['captions', 'caption', 'subtitles', 'subtitle', 'transcribe', 'transcript', 'transcription'].includes(t)) return 'slates-captions'
  // `motion-graphics` is HyperFrames' own guide, matched by name before these aliases.
  if (['motion', 'motion-layers', 'motion layers', 'layers', 'html-clip', 'html clip', 'lower-third', 'lower third', 'end-card', 'end card'].includes(t)) return 'slates-motion'
  if (t === 'camera' || t === 'camera-moves' || t === 'camera moves' || t === 'shot-list' || t === 'shot list') {
    return 'slates-camera-language'
  }
  // The cinematic-look catalogue: light, exposure, grade, what a lens does to the
  // picture, imperfection. Above the model prefixes like the blocks before it;
  // `camera` stays with camera-language, `lens` and `lighting` are look words.
  if (
    t === 'cinematic' ||
    t === 'cinematic-look' ||
    t === 'cinematic look' ||
    t === 'film-look' ||
    t === 'film look' ||
    t === 'look' ||
    t === 'lighting' ||
    t === 'light' ||
    t === 'exposure' ||
    t === 'grade' ||
    t === 'grading' ||
    t === 'color-grade' ||
    t === 'colour-grade' ||
    t === 'silhouette' ||
    t === 'lens' ||
    t === 'lenses' ||
    t === 'realism' ||
    t === 'natural-light' ||
    t === 'natural light' ||
    t === 'too-perfect' ||
    t === 'imperfection'
  ) {
    return 'slates-cinematic-look'
  }
  if (t === 'blocking-to-prompt' || t === 'previs-prompt' || t === 'reference-video' || t === 'video-to-video' || t === 'v2v') {
    return 'slates-blocking-to-prompt'
  }
  if (t === 'dialogue-blocking' || t === 'dialogue blocking' || t === '180-rule' || t === 'eyelines' || t === 'seating') {
    return 'slates-dialogue-blocking'
  }
  if (t === 'restyle' || t === 're-style' || t === 'style-swap' || t === 'style swap' || t === 'style-variants') {
    return 'slates-restyle-from-blocking'
  }
  if (
    t === 'model-selection' ||
    t === 'model selection' ||
    t === 'which-model' ||
    t === 'which model' ||
    t === 'routing' ||
    t === 'model-routing'
  ) {
    return 'slates-model-selection'
  }
  if (t.startsWith('nano-banana')) return 'slates-prompting-nano-banana-3'
  if (t === 'sunburst' || t === 'flare' || t.startsWith('gpt-image') || t.startsWith('gpt image')) return 'slates-prompting-gpt-image-2-6'
  if (t.startsWith('flux')) return 'slates-prompting-flux-3'
  if (t.startsWith('seedream')) return 'slates-prompting-seedream-5-5'
  if (t.startsWith('omni-flash') || t.startsWith('gemini-omni') || t === 'omni flash') return 'slates-prompting-omni-flash'
  if (t.startsWith('happywan') || t.startsWith('happy-wan') || t === 'alibaba-happy-wan' || t === 'black-falcon' || t.startsWith('wan') || t === 'alibaba-wan-3.0') return 'slates-prompting-happywan'
  if (t.startsWith('magi')) return 'slates-prompting-magi-2'
  // Every Muse Video 2 seat and cost key (`muse-video-2-edit`, `muse-video-2-v2v-20s`); not `museum`.
  if (t === 'muse' || t.startsWith('muse-') || t.startsWith('muse video') || t.startsWith('meta-muse') || t === 'meta muse') return 'slates-prompting-muse-video-2'
  // MiniMax H3 — both seats share one skill. Placed BEFORE the seed/seedance
  // block for the same reason seed-audio is: no prefix collision exists today,
  // but a `minimax-*` id must never fall through to a Seedance guide.
  if (
    t.startsWith('minimax') ||
    t.startsWith('hailuo') ||
    t === 'h3' ||
    t.startsWith('h3-')
  ) {
    return 'slates-prompting-minimax-h3'
  }
  if (t === 'edit-video' || t === 'video-edit' || t === 'edit video' || t === 'video edit') return resolveGuideTopic(defaultModelFor('video', 'edit'))
  if (
    t === 'kling' ||
    t.startsWith('kling-v4.5') ||
    t.startsWith('kling-4.5') ||
    t.startsWith('kling-v4-5') ||
    t.startsWith('kling-4-5') ||
    t === 'kling 4.5' ||
    t === 'kling 4.5 preview'
  ) {
    return 'slates-prompting-kling-v4-5'
  }
  // Audio — TTS seats FIRST (seed-tts-3 BEFORE seedance because it starts with "seed"),
  // then seed-audio, then eleven-sfx.
  if (
    t.startsWith('seed-tts') ||
    t === 'seed tts' ||
    t === 'tts' ||
    t === 'text-to-speech' ||
    t === 'text to speech' ||
    t === 'voiceover' ||
    t === 'voice'
  ) {
    return 'slates-prompting-seed-tts-3'
  }
  if (t.startsWith('inworld')) {
    return 'slates-prompting-inworld-tts'
  }
  // seed-audio BEFORE the seedance check: "seed-audio" also starts with "seed",
  // and falling through would hand the video guide to the audio model (the
  // exact class of aliasing bug this comment block warns about). `dialogue`
  // stays here: dialogue inside a SCENE is what seed-audio is for, while a
  // single voice saying a single line is the TTS seat above.
  if (
    t.startsWith('seed-audio') ||
    t === 'seed audio' ||
    t === 'audio' ||
    t === 'dialogue'
  ) {
    return 'slates-prompting-seed-audio'
  }
  if (t.startsWith('eleven') || t.startsWith('elevenlabs') || t === 'sfx' || t === 'sound-effects' || t === 'sound effects') {
    return 'slates-prompting-elevenlabs'
  }
  // ⚠️ 2.5 BEFORE the generic `seedance` prefix — the same ordering trap as
  // seed-audio-before-seedance above. 2.0 is matched by its number, and a bare
  // `seedance` opens the 2.5 guide.
  if (
    t.startsWith('seedance-2.5') ||
    t.startsWith('seedance-25') ||
    t.startsWith('seedance-2-5') ||
    t.startsWith('seedance2.5') ||
    t === 'seedance 2.5'
  ) {
    return 'slates-prompting-seedance-2-5'
  }
  if (/^seedance[- ]?2[.\-]?6(?:\b|$)/.test(t)) return 'slates-prompting-seedance-2-6'
  if (/^seedance[- ]?2(?:[.\-]0)?(?:-|$)/.test(t)) return 'slates-prompting-seedance'
  if (t.startsWith('seedance')) return 'slates-prompting-seedance-2-5'
  // Style names → the per-style prompting guide (photoreal/anime/painterly/
  // 3d-render across Seedance/Kling/Nano Banana). Matches the style-library ids plus
  // the obvious spellings users type.
  if (
    t === 'style' ||
    t === 'styles' ||
    t.startsWith('photoreal') ||
    t.startsWith('anime') ||
    t.startsWith('painterly') ||
    t === '3d-render' ||
    t === '3d render' ||
    t === 'comic'
  ) {
    return 'slates-style-prompting'
  }
  return null
}

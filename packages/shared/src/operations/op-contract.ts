import { DesktopUnreachableError } from '../auth.js'
import { SlatesAccount } from '../clients/account.js'
import { type ModelRegistryResponse, SlatesCloudClient, type SlatesUserInfo } from '../clients/cloud.js'
import { DesktopTimeoutError, SlatesDesktopClient } from '../clients/desktop.js'
import { describeCraftCard } from '../prompts/craft-cards.js'
import { DEFAULT_STYLE_ID, STYLE_LIBRARY } from '../prompts/style-library.js'
import { brainSkills } from '../skills/my-brain.js'
import { refreshServedBrain, servedBrain } from '../skills/served.js'
import { truncateText } from '../truncate-text.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { resolveGuideTopic } from './guide-topics.js'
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
  /** True once the full remaining guide catalog has been sent on this connection (repeat queries get a 1-line pointer). */
  catalogDelivered?: boolean
  /** Callback so hosts that pass a fresh context per tool call (MCP server) persist catalogDelivered across calls. */
  onCatalogDelivered?: () => void
  /** `@inject:<name>` partials already delivered in this connection/session, collapsed on repeat reads. */
  partialsDelivered?: Set<string>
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

export type OperationGroup =
  | 'generate'
  | 'board'
  | 'workspace'
  | 'library'
  | 'script'
  | 'timeline'
  | 'audio'
  | 'effects'
  | 'qa'
  | 'admin'
  | 'ads'
  | 'previs'
  | 'blender'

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

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

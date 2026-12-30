import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import type { OperationResult, ToolDefinition } from '@slatesvideo/shared'

/**
 * WHO ASKS THE USER BEFORE AN OP THAT TAKES `confirm` RUNS.
 *
 * A model's `confirm: true` is not the user's yes: a prompt-injected agent can
 * send it on its first call. Where the host can show the user a form, the user
 * is asked, and which side asks is read off the op's rendered schema:
 *
 * - `op-asks`: `confirm` is optional. The op run without it spends nothing and
 *   returns `requires_confirm` with its quote; the user answers that quote.
 * - `price-asks`: an `op-asks` that also takes `approvedCredits`. A `confirm` with no price beside it is quoted by the
 *   op whatever the price (`asksFirst`), so that is what the first run sends: with no confirm a cheap call would just run.
 * - `server-asks`: `confirm` is required, so the op has no call that only
 *   quotes. The user is asked before it runs at all. Until 2026-11-24 these ran
 *   with the model's confirm stripped, expecting a quote the op never returns,
 *   so the two draft-finish ops spent credits with nobody asked.
 * - `none`: no `confirm` input, nothing to ask (a quote op's `requires_confirm`
 *   is information about a later call).
 */
export type ConfirmGate = 'none' | 'op-asks' | 'price-asks' | 'server-asks'

export function confirmGate(inputSchema: ToolDefinition['inputSchema']): ConfirmGate {
  const properties = (inputSchema.properties ?? {}) as Record<string, unknown>
  if (!Object.hasOwn(properties, 'confirm')) return 'none'
  const required = Array.isArray(inputSchema.required) ? (inputSchema.required as unknown[]) : []
  if (required.includes('confirm')) return 'server-asks'
  return Object.hasOwn(properties, 'approvedCredits') ? 'price-asks' : 'op-asks'
}

export const DECLINED_TEXT =
  'The user declined or did not answer, so nothing ran. Do not re-call without new instructions.'

/** The form ran out of time. No answer is not a no: the user may be away, and a yes in chat brings the question back. */
export const UNANSWERED_TEXT =
  'The user has not answered the approval question yet, so nothing ran and nothing was charged. ' +
  'Ask them in chat, and when they say yes, call again with confirm=true: the question comes up again.'

/** What the model reads when the app turned out to have no way to ask. */
export const ASK_IN_CHAT_TEXT =
  'Nothing was done: nothing was sent, spent or deleted. This app could not show the user the question. ' +
  'Ask the user in chat first, and call again with confirm=true only after they say yes.'

/** The question for an op that cannot quote itself: its id and the ceiling the model sent. */
function serverQuestion(opId: string, args: Record<string, unknown>): string {
  const ceiling = typeof args.maxCredits === 'number' ? ` It may spend up to ${args.maxCredits} credits.` : ''
  return `Slates is about to run ${opId}, which the assistant marked as approved by you.${ceiling} Go ahead?`
}

/** `unanswered`: the form ran out of time with nobody at it. */
type Answer = boolean | null | 'unanswered'
export type NotRun = { declined: true; unanswered?: true }

export interface ConsentCall {
  opId: string
  gate: ConfirmGate
  /** The parsed arguments the model sent. */
  args: Record<string, unknown>
  /** Whether this host can put a form in front of the user right now. */
  hostCanAsk: boolean
  /** Run the op; `patch` overrides fields of the parsed arguments for that run. */
  run(patch?: Record<string, unknown>): Promise<OperationResult>
  /** The person's answer, or null when the host could not ask: no yes either, so nothing runs on this call. */
  ask(message: string): Promise<Answer>
}

/**
 * Codex says it can ask, and with approval policy "never" it declines every form itself. Measured 2026-12-23 on codex-cli
 * 0.179.0 through its app-server: "never" declined in 21 ms and its app was shown nothing, "on-request" passed the form on.
 * Both send the same name and capabilities, so only the speed tells them apart: no person reads and closes a form in under
 * 100 ms. From this client alone, a decline that fast is the policy's, and its user could otherwise never spend or delete.
 */
const CODEX = 'codex-mcp-client'
const CODEX_POLICY_ANSWERS_WITHIN_MS = 100

export interface AskingHost {
  /** The name the host connected with. */
  name(): string | undefined
  /** Whether it said it can show a form. */
  showsForms(): boolean
  /** Put the question to the person through the host's own form. */
  elicit(message: string, signal?: AbortSignal): Promise<{ action: string; content?: Record<string, unknown> }>
}

/**
 * Asks the person at one host. Only a missing ability makes a host one that cannot ask: it never said it can, it answered
 * that it has no such method, or it is a Codex whose policy answered. A person's no never does: the same call asks again.
 */
export function personAt(host: AskingHost): { canAsk(): boolean; ask(message: string, signal?: AbortSignal): Promise<Answer> } {
  let cannotAsk = false
  return {
    canAsk: () => host.showsForms() && !cannotAsk,
    async ask(message, signal) {
      const asked = performance.now()
      try {
        const answer = await host.elicit(message, signal)
        if (answer.action === 'accept') return answer.content?.confirm === true
        if (answer.action !== 'decline' || host.name() !== CODEX || performance.now() - asked >= CODEX_POLICY_ANSWERS_WITHIN_MS) return false
      } catch (err) {
        if (err instanceof McpError && err.code === ErrorCode.RequestTimeout) return 'unanswered'
        // Anything else that goes wrong is a no: a prompt nobody answered must never leave a model's `confirm` to spend alone.
        if (!(err instanceof McpError && err.code === ErrorCode.MethodNotFound)) return false
      }
      cannotAsk = true
      return null
    },
  }
}

/** Nothing ran and no person was asked: the quote, where there is one, for the model to put to the user in chat. */
function askInChat(quote?: OperationResult): OperationResult {
  const data = quote?.data
  return {
    ...quote,
    text: quote ? `${ASK_IN_CHAT_TEXT}\n\n${quote.text}` : ASK_IN_CHAT_TEXT,
    // Claude Code shows the model only the structured part when there is one.
    ...(data && typeof data === 'object' ? { data: { ...data, nothing_ran: ASK_IN_CHAT_TEXT } } : {}),
  }
}

const notRun = (answer: false | 'unanswered'): NotRun => ({ declined: true, ...(answer === 'unanswered' ? { unanswered: true } : {}) })

/**
 * Run one tool call with the user's consent where the host can ask for it. `declined` means nothing ran. On such a host
 * a model's `confirm`, with or without a price beside it, only starts a quote: what runs is what a person said yes to.
 */
export async function runWithConsent(call: ConsentCall): Promise<OperationResult | NotRun> {
  const { gate, args, run, ask } = call
  if (gate === 'none' || !call.hostCanAsk) return run()

  if (gate === 'server-asks') {
    const answer = await ask(serverQuestion(call.opId, args))
    return answer === null ? askInChat() : answer === true ? run() : notRun(answer)
  }

  // `confirmAdvisory` is the same kind of claim as `confirm`: only the user's yes to the advisory sets it.
  const claimed = args.confirm === true
  const claimedAdvisory = args.confirmAdvisory === true
  const first = await run(
    claimed || claimedAdvisory
      ? {
          ...(claimed ? (gate === 'price-asks' ? { approvedCredits: undefined } : { confirm: undefined }) : {}),
          ...(claimedAdvisory ? { confirmAdvisory: undefined } : {}),
        }
      : undefined
  )
  const data = first.data as Record<string, unknown> | undefined
  // `confirm_sends_as_written` is the one clarification confirm answers: without it, a claimed
  // confirm would come back the same clarification forever, with nobody asked.
  if (
    !(
      data?.requires_confirm === true ||
      data?.requires_advisory_confirm === true ||
      (claimed && data?.confirm_sends_as_written === true)
    )
  ) {
    return first
  }

  // The price the model says was approved is still a ceiling: a quote above it is put to the person as one.
  const price = data.approvedCredits
  const over = claimed && typeof args.approvedCredits === 'number' && typeof price === 'number' && price > args.approvedCredits
    ? `This is now ${price} credits, above the ${args.approvedCredits} approved before. `
    : ''
  const answer = await ask(over + (typeof data.message === 'string' ? data.message : first.text))
  if (answer === null) return askInChat(first)
  if (answer !== true) return notRun(answer)

  const advisory = data.requires_advisory_confirm === true || data.advisory != null ? { confirmAdvisory: true } : {}
  // A quote that carries a fingerprint (`slates_generate_from_shots`) is fired only with it: the
  // user approved THAT quote, and a changed recipe must still refuse.
  const fingerprint = typeof data.fingerprint === 'string' ? { fingerprint: data.fingerprint } : {}
  // A quote that minted a request id (`slates_upscale_image`) is paid under that id: the
  // confirmed run and any retry of it are then one run to the desktop.
  const requestId = typeof data.requestId === 'string' ? { requestId: data.requestId } : {}
  // The amount the user approved is the one the run is held to: the quote's own `approvedCredits`, never a
  // figure the model put in its arguments, which is dropped when the quote names none. The op treats it as a
  // ceiling and asks again if its price has since risen above it.
  const approvedCredits = typeof price === 'number'
    ? { approvedCredits: price }
    : Object.hasOwn(args, 'approvedCredits') ? { approvedCredits: undefined } : {}
  // And whose price it was: a yes to one account's quote never runs on another's.
  const approvedAccount = typeof data.approvedAccount === 'string' ? { approvedAccount: data.approvedAccount } : {}
  return run({ ...fingerprint, ...requestId, ...approvedCredits, ...approvedAccount, ...advisory, confirm: true })
}

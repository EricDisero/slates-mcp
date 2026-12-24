import { createHash } from 'node:crypto'
import { z } from 'zod/v3'
import { SlatesAccount } from '../clients/account.js'
import type { SlatesUserInfo } from '../clients/cloud.js'
import type { Operation, OperationContext, OperationResult } from './index.js'

/**
 * WHOSE PRICE THE YES WAS FOR. A yes carries credits, and two accounts can pay different credits for the same call (the
 * Slates team pays less), or belong to two people. So every quote names its account (`approvedAccount`, a mark that says
 * nothing else), and a yes given under another is answered with a new quote before anything is sent. The paid call itself
 * names the account to the app (`X-Slates-Approved-Account`), which refuses it when another one has signed in since. A
 * yes that names no account goes by its connection, as long as every quote there was for one account. Once there was a
 * second, or a yes nobody can place, others like it can still be waiting: from then on only a yes that names its account
 * is sent, and any other is asked for again.
 *
 * The one check, for every op: `prepareOperation` runs each call through `onItsAccount`. An app before 'approved-account'
 * cannot be asked, so there nothing is named and nothing is checked; one that can, and could not find out, is sent no yes
 * that was given to a price. A host with its own spending decision
 * (`ctx.spend`, Slates Director) is held to its account by Slates.
 */

/** The ops that price a later paid call and spend nothing themselves. */
const QUOTE_OPS = new Set([
  'slates_estimate_generation_cost', 'slates_get_board_quote', 'slates_quote_draft_finish', 'slates_quote_cut_drafts', 'slates_quote_v2v_passes',
])
/** The paid ops that cannot quote themselves, and the op that quotes each. */
const QUOTED_BY: Record<string, string> = {
  slates_finish_draft: 'slates_quote_draft_finish',
  slates_finish_cut_drafts: 'slates_quote_cut_drafts',
  slates_run_v2v_passes: 'slates_quote_v2v_passes',
}
const UNSAID = 'Slates could not check which account pays for this, so it may not be the one this price was approved on. Nothing was sent or charged. Try again in a moment.'
const CHANGED = 'The Slates account that pays is not the one this price was approved on, so nothing was sent or charged.'
const UNTIED = 'Slates cannot tell that this price was approved on the account that pays, so nothing was sent or charged. If the price the user said yes to came with an approvedAccount, send that yes again with it; the user need not be asked again.'

const approvedAccountField = z.string().max(64).optional().describe('With confirm=true: the approvedAccount the quote named.')

/** An op's schema with `approvedAccount` in it, under any refinement. */
export function withApprovedAccount(schema: z.ZodTypeAny): z.ZodTypeAny {
  if (schema instanceof z.ZodEffects) return new z.ZodEffects({ ...schema._def, schema: withApprovedAccount(schema.innerType()) })
  if (!(schema instanceof z.ZodObject)) throw new Error('A paid op takes an object, so that its yes can name an account.')
  return schema.extend({ approvedAccount: approvedAccountField })
}

/** The one account each connection was quoted on, for a yes that names none; null for good once that is no longer one
 *  account for certain. A connection is its `guidesRead`; the CLI has none. */
const quotedOn = new WeakMap<object, string | null>()

type Input = { approvedAccount?: string; projectId?: string; confirm?: boolean; approvedCredits?: number; fingerprint?: string }

/** The mark of each cloud key's account: a key is one account's for good, so the server is asked once. */
const keysMark = new Map<string, string>()

/** One account has one mark whichever of the app and the key names it, made as slate's `agent/approvedAccount.ts` makes it. */
async function keysAccount(ctx: OperationContext): Promise<string | null> {
  const cloud = ctx.cloud()
  const known = cloud.credentialKey && keysMark.get(cloud.credentialKey)
  if (known) return known
  const { user } = await cloud.get<SlatesUserInfo>('/api/agent/me')
  if (!user?.id) return null
  const mark = createHash('sha256').update(`approved-account:${user.id}`).digest('hex').slice(0, 12)
  if (cloud.credentialKey) keysMark.set(cloud.credentialKey, mark)
  return mark
}

/** The mark of the account whose price a call goes by: the app's for work in a project, the cloud key's for a picture
 *  without one. An estimate that names no project is the app's, and the key's where the app cannot be asked. */
async function paidBy(ctx: OperationContext, op: string, inProject: boolean): Promise<string | null | undefined> {
  if (op === 'slates_generate_image' && !inProject) return keysAccount(ctx)
  const app = new SlatesAccount(ctx).signedIn()
  if (op !== 'slates_estimate_generation_cost' || inProject) return app
  const named = await app.catch(() => undefined)
  return named === undefined ? keysAccount(ctx) : named
}

/** The input that makes an op answer with its price and send nothing: a confirm with no price (`asksFirst`), or no confirm. */
const asAQuestion = (schema: z.ZodTypeAny, input: Input): Input =>
  takes(schema, 'approvedCredits') ? { ...input, confirm: true, approvedCredits: undefined } : { ...input, confirm: undefined }

function takes(schema: z.ZodTypeAny, field: string): boolean {
  if (schema instanceof z.ZodEffects) return takes(schema.innerType(), field)
  return schema instanceof z.ZodObject && field in schema.shape
}

/** Whether a call spends on a yes. A confirm without the price (or, for Shots, the quote) it is a yes to is only a question. */
function isYes(op: { id: string; input: z.ZodTypeAny }, input: Input): boolean {
  if (QUOTED_BY[op.id]) return true
  const names = (['approvedCredits', 'fingerprint'] as const).find((field) => takes(op.input, field))
  return !!input.confirm && (!names || input[names] != null)
}

/** The quote with its account in its data, and in its words: a client may show only one of the two. */
function saying(result: OperationResult, account: string, lead: string, changed: boolean): OperationResult {
  const before = result.data as Record<string, unknown>
  const data = {
    ...before,
    ...(lead && typeof before.message === 'string' ? { message: `${lead} ${before.message}` } : {}),
    ...(changed ? { account_changed: true } : {}),
    approvedAccount: account,
  }
  const text = result.text === JSON.stringify(before) ? JSON.stringify(data)
    : `${lead ? `${lead}\n` : ''}${result.text}\nPass approvedAccount=${account} with the yes to this price.`
  return { ...result, data, text }
}

export async function onItsAccount<I>(
  op: Operation<I>, input: I, ctx: OperationContext, run: (input: I, ctx: OperationContext) => Promise<OperationResult>
): Promise<OperationResult> {
  if (!op.billable && !QUOTE_OPS.has(op.id)) return run(input, ctx)
  const { approvedAccount, ...rest } = input as Input
  if (ctx.spend) return run(rest as I, ctx)
  const headless = op.id === 'slates_generate_image' && !rest.projectId
  const remembered = (ctx.guidesRead && quotedOn.get(ctx.guidesRead)) ?? undefined
  const quoted = approvedAccount ?? remembered
  if (ctx.guidesRead && remembered !== undefined && quoted !== remembered) quotedOn.set(ctx.guidesRead, null)
  const yes = !!op.billable && isYes(op, rest)
  let account: string | null | undefined, why: unknown
  try { account = await paidBy(ctx, op.id, !!rest.projectId) } catch (error) { account = null; why = error }
  if (!account) {
    if (account === undefined || !op.billable) return run(rest as I, ctx)
    if (yes) throw why ?? new Error(UNSAID)
    return run((quoted === undefined ? rest : asAQuestion(op.input, rest)) as I, ctx)
  }

  const changed = !!op.billable && quoted !== undefined && quoted !== account
  // A yes that names no account, where the connection cannot say which: a restarted agent's, the CLI's, or after a second account.
  const untied = yes && quoted === undefined
  if ((changed || untied) && ctx.guidesRead) quotedOn.set(ctx.guidesRead, null)
  if ((changed || untied) && QUOTED_BY[op.id]) {
    throw new Error(`${changed ? CHANGED : `${UNTIED} If not:`} Get the price on the account signed in now with ${QUOTED_BY[op.id]}, show it to the user and ask again.`)
  }
  // An order belongs to the account that placed it, so another account's price comes with a new requestId.
  const asked = changed ? { ...asAQuestion(op.input, rest), requestId: undefined } : untied ? asAQuestion(op.input, rest) : rest
  const result = await run(asked as I, headless ? ctx : { ...ctx, desktop: () => ctx.desktop().payingAs(account) })
  const data = result.data as Record<string, unknown> | undefined
  const isQuote = !!data && typeof data === 'object' && !Array.isArray(data) &&
    (QUOTE_OPS.has(op.id) || data.requires_confirm === true || data.requires_advisory_confirm === true || data.confirm_sends_as_written === true)
  if (!isQuote) return result
  if (ctx.guidesRead) {
    const before = quotedOn.get(ctx.guidesRead)
    quotedOn.set(ctx.guidesRead, before === undefined || before === account ? account : null)
  }
  const lead = changed ? `${CHANGED} This is the price on the account signed in now: show it to the user and ask again.`
    : untied ? `${UNTIED} If not, this is the price on the account that pays: show it to the user and ask again.` : ''
  return saying(result, account, lead, changed)
}

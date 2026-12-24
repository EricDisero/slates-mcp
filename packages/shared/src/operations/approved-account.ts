import { createHash } from 'node:crypto'
import { z } from 'zod/v3'
import { SlatesAccount } from '../clients/account.js'
import type { SlatesUserInfo } from '../clients/cloud.js'
import type { Operation, OperationContext, OperationResult } from './index.js'

/**
 * WHOSE PRICE THE YES WAS FOR. A yes carries credits, and two accounts can pay different credits for the same call (the
 * Slates team pays less), or belong to two people. So every quote names its account (`approvedAccount`, a mark that says
 * nothing else), and a yes given under another is answered with a new quote before anything is sent. The paid call itself
 * names the account to the app (`X-Slates-Approved-Account`), which refuses it when another one has signed in since.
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

const approvedAccountField = z.string().max(64).optional().describe('With confirm=true: the approvedAccount the quote named.')

/** An op's schema with `approvedAccount` in it, under any refinement. */
export function withApprovedAccount(schema: z.ZodTypeAny): z.ZodTypeAny {
  if (schema instanceof z.ZodEffects) return new z.ZodEffects({ ...schema._def, schema: withApprovedAccount(schema.innerType()) })
  if (!(schema instanceof z.ZodObject)) throw new Error('A paid op takes an object, so that its yes can name an account.')
  return schema.extend({ approvedAccount: approvedAccountField })
}

/** The account each connection was last quoted on, for a yes that names none. A connection is its `guidesRead`; the CLI has none. */
const quotedOn = new WeakMap<object, Map<string, string>>()

type Input = { approvedAccount?: string; projectId?: string; confirm?: boolean; approvedCredits?: number }

/** The mark of each cloud key's account: a key is one account's for good, so the server is asked once. */
const keysMark = new Map<string, string>()

/**
 * The mark of the account a call is paid by: the app's for work in a project, the cloud key's for a picture without one.
 * One account has one mark whichever of the two names it, made as slate's `agent/approvedAccount.ts` makes it.
 */
async function paidBy(ctx: OperationContext, headless: boolean): Promise<string | null | undefined> {
  if (!headless) return new SlatesAccount(ctx).signedIn()
  const cloud = ctx.cloud()
  const known = cloud.credentialKey && keysMark.get(cloud.credentialKey)
  if (known) return known
  const { user } = await cloud.get<SlatesUserInfo>('/api/agent/me')
  if (!user?.id) return null
  const mark = createHash('sha256').update(`approved-account:${user.id}`).digest('hex').slice(0, 12)
  if (cloud.credentialKey) keysMark.set(cloud.credentialKey, mark)
  return mark
}

/** The input that makes an op answer with its price and send nothing: a confirm with no price (`asksFirst`), or no confirm. */
const asAQuestion = (schema: z.ZodTypeAny, input: Input): Input =>
  takes(schema, 'approvedCredits') ? { ...input, confirm: true, approvedCredits: undefined } : { ...input, confirm: undefined }

function takes(schema: z.ZodTypeAny, field: string): boolean {
  if (schema instanceof z.ZodEffects) return takes(schema.innerType(), field)
  return schema instanceof z.ZodObject && field in schema.shape
}

/** The quote with its account in its data, and in its words: a client may show only one of the two. */
function saying(result: OperationResult, account: string, changed: boolean): OperationResult {
  const before = result.data as Record<string, unknown>
  const lead = changed ? `${CHANGED} This is the price on the account signed in now: show it to the user and ask again.` : ''
  const data = {
    ...before,
    ...(changed && typeof before.message === 'string' ? { message: `${lead} ${before.message}` } : {}),
    ...(changed ? { account_changed: true } : {}),
    approvedAccount: account,
  }
  const text = result.text === JSON.stringify(before) ? JSON.stringify(data)
    : `${lead ? `${lead}\n` : ''}${result.text}\nPass approvedAccount=${account} with the yes.`
  return { ...result, data, text }
}

export async function onItsAccount<I>(
  op: Operation<I>, input: I, ctx: OperationContext, run: (input: I, ctx: OperationContext) => Promise<OperationResult>
): Promise<OperationResult> {
  if (!op.billable && !QUOTE_OPS.has(op.id)) return run(input, ctx)
  const { approvedAccount, ...rest } = input as Input
  if (ctx.spend) return run(rest as I, ctx)
  const headless = op.id === 'slates_generate_image' && !rest.projectId
  const payer = headless ? 'key' : 'app'
  const quoted = approvedAccount ?? (ctx.guidesRead && quotedOn.get(ctx.guidesRead)?.get(payer))
  let account: string | null | undefined, why: unknown
  try { account = await paidBy(ctx, headless) } catch (error) { account = null; why = error }
  if (!account) {
    if (account === undefined || quoted === undefined || !op.billable) return run(rest as I, ctx)
    if (rest.confirm || QUOTED_BY[op.id]) throw why ?? new Error(UNSAID)
    return run(asAQuestion(op.input, rest) as I, ctx)
  }

  // An order belongs to the account that placed it, so a new one gets a new requestId.
  const changed = !!op.billable && quoted !== undefined && quoted !== account
  if (changed && QUOTED_BY[op.id]) {
    throw new Error(`${CHANGED} Get the price on the account signed in now with ${QUOTED_BY[op.id]}, show it to the user and ask again.`)
  }
  const result = await run((changed ? { ...asAQuestion(op.input, rest), requestId: undefined } : rest) as I, headless ? ctx : { ...ctx, desktop: () => ctx.desktop().payingAs(account) })
  const data = result.data as Record<string, unknown> | undefined
  const isQuote = !!data && typeof data === 'object' && !Array.isArray(data) &&
    (QUOTE_OPS.has(op.id) || data.requires_confirm === true || data.requires_advisory_confirm === true || data.confirm_sends_as_written === true)
  if (!isQuote) return result
  if (ctx.guidesRead) quotedOn.set(ctx.guidesRead, new Map(quotedOn.get(ctx.guidesRead)).set(payer, account))
  return saying(result, account, changed)
}

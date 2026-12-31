import { SlatesAccount } from '../clients/account.js'
import type { ModelRegistryResponse } from '../clients/cloud.js'
import type { OperationContext } from './op-contract.js'

// The one answer to "what does this cost", for every op that names a price.

type Row = { cost_credits?: number; cost_cents?: number; list_credits?: number }

export function creditCost(m: Row | undefined): number {
  if (!m) return 0
  return m.cost_credits ?? m.cost_cents ?? 0
}

/**
 * A key's list price: what the desktop quotes, so the unit a desktop ceiling
 * (`maxCredits`) is held in. `creditCost` is what the account is debited; the
 * registry sends `list_credits` only where its tier pays something else.
 */
export function listCredits(m: Row | undefined): number {
  return m?.list_credits ?? creditCost(m)
}

export interface Price {
  /** What the account that pays is debited. */
  credits: number
  /** The list price, the unit of `approvedCredits` and `maxCredits`. */
  list: number
}

/**
 * What a cost key costs the account that pays for it: the app's when the call is made in a project, the cloud key's
 * when it runs headless. `quoted` is the desktop's own quote for this very call; an app too old to be asked for its
 * account's prices (1.6.26) stands on it, at list price, which is every account's price but the Slates team's.
 */
export async function priceOf(ctx: OperationContext, costKey: string, { inProject, quoted }: { inProject: boolean; quoted?: number }): Promise<Price> {
  const path = `/api/agent/models?costKey=${encodeURIComponent(costKey)}`
  const app = inProject ? new SlatesAccount(ctx, true) : null
  if (app && quoted !== undefined && (await app.appIsTooOld())) return { credits: quoted, list: quoted }
  const registry = await (app ?? ctx.cloud()).get<ModelRegistryResponse>(path)
  const row = registry.models.find((m) => m.model === costKey)
  if (!row || creditCost(row) <= 0) throw Object.assign(new Error(`Model not in registry: ${costKey}`), { reason: 'internal' }) // our price list lacks a key we built
  return { credits: creditCost(row), list: listCredits(row) }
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

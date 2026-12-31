import { requireCloudToken, tokenHash } from '../auth.js'

import { SLATES_API_URL } from '../api-url.js'
import type { LockedGuide } from '../skills/served.js'
const FALLBACK_CLOUD_BASE_URL = SLATES_API_URL

export interface BrainIndexResponse {
  version: string
  tiers: string[]
  account?: string | null
  entitledPacks?: string[]
}

export interface BrainBundleResponse extends BrainIndexResponse {
  files: Record<string, string>
  locked?: LockedGuide[]
}

// The slates_sk_ bearer is attached to every cloud request, and an env block in a
// plugin or project config can reach this process. So SLATES_CLOUD_BASE_URL may
// point only at this machine (a local slates-api) or the production host; any
// other host, https or not, is ignored in favour of production. It is not a way
// to reach a staging host: add one here by name if one ever exists.
export function resolveCloudBaseUrl(override = process.env.SLATES_CLOUD_BASE_URL): string {
  if (!override) return FALLBACK_CLOUD_BASE_URL
  try {
    const u = new URL(override)
    const isLoopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
    const isProduction = u.protocol === 'https:' && u.hostname === new URL(FALLBACK_CLOUD_BASE_URL).hostname
    if (isProduction || (isLoopback && (u.protocol === 'http:' || u.protocol === 'https:'))) {
      return override.replace(/\/+$/, '')
    }
    console.error(
      `[slates] Ignoring SLATES_CLOUD_BASE_URL="${override}": it must be this machine or ${FALLBACK_CLOUD_BASE_URL}. ` +
        `Falling back to ${FALLBACK_CLOUD_BASE_URL} so the auth token is not exposed.`
    )
  } catch {
    console.error(`[slates] Ignoring invalid SLATES_CLOUD_BASE_URL="${override}". Falling back to ${FALLBACK_CLOUD_BASE_URL}.`)
  }
  return FALLBACK_CLOUD_BASE_URL
}

export const DEFAULT_CLOUD_BASE_URL = resolveCloudBaseUrl()

// Thin client for slates-api. Used for credit-aware ops that route through
// the user's account (generation proxy, credits balance, model registry,
// license checks). The desktop client below is the local equivalent.

/**
 * 🚨 CLOUD REQUESTS HAD NO TIMEOUT AT ALL. A hung read hung the CLI forever and
 * hung a Studio Agent tool call with it — no error, no retry, no way for the
 * loop to notice. `fetch` has no default deadline; the desktop client at least
 * inherited undici's 300s headers timeout.
 *
 * Two values, because two different things are being waited for: a registry or
 * balance read that takes 30s is broken, while a generation SUBMIT legitimately
 * waits on a provider queue.
 */
const CLOUD_READ_TIMEOUT_MS = 30_000
const CLOUD_SUBMIT_TIMEOUT_MS = 120_000

export class SlatesCloudHttpError extends Error {
  /** `byGateway`: not the server's own answer, but one from what stands in front of it while it is away. */
  constructor(message: string, readonly status: number, readonly byGateway = false) { super(message); this.name = 'SlatesCloudHttpError' }
}

import { agentHeaders } from './client-family.js'

export class SlatesCloudClient {
  constructor(
    private readonly token: string = requireCloudToken(),
    private readonly baseUrl: string = DEFAULT_CLOUD_BASE_URL
  ) {}

  /** A hash of the token this client sends: the served brain's cache names the login it fetched with by it. */
  get credentialKey(): string | null {
    return tokenHash(this.token)
  }

  async get<T>(path: string): Promise<T> {
    const res = await this.fetchOrFriendly(path, `${this.baseUrl}${path}`, {
      headers: { ...agentHeaders(), Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(CLOUD_READ_TIMEOUT_MS),
    })
    return this.handle<T>(path, res)
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    const res = await this.fetchOrFriendly(path, `${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        ...agentHeaders(),
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CLOUD_SUBMIT_TIMEOUT_MS),
    })
    return this.handle<T>(path, res)
  }

  /** Name the op's own path in the failure — "fetch failed" tells nobody which
   *  call died, and a timeout must not read as a network outage. */
  private async fetchOrFriendly(path: string, url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, init)
    } catch (err) {
      const name = (err as { name?: unknown })?.name
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new Error(
          `slates-api ${path} timed out. The request may still have been received — ` +
            `check before retrying anything that spends credits.`
        )
      }
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(`slates-api ${path} could not be reached: ${message}`, { cause: err })
    }
  }

  private async handle<T>(path: string, res: Response): Promise<T> {
    const text = await res.text()
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      // A success whose body cannot be read is not an answer: a paid submit treats it as lost and asks for its
      // job by id, where a `null` result would read as nothing and skip that.
      if (res.ok) throw new Error(`slates-api ${path} answered ${res.status} with a body that is not JSON, so its result is unknown.`)
    }
    if (!res.ok) {
      // 401 = the slates_sk_ token is missing, expired, or was revoked
      // (Disconnect in Slates Settings kills it server-side). Point at the
      // two recovery paths instead of echoing an opaque auth error.
      if (res.status === 401) {
        throw new SlatesCloudHttpError(
          `slates-api ${path} rejected the auth token (401) — it's expired or was revoked. ` +
            'To reconnect, run `slates login` (CLI) or reconnect in Slates → Settings → AI tools',
          res.status
        )
      }
      const detail =
        parsed && typeof parsed === 'object' && 'error' in parsed
          ? (parsed as { error: string }).error
          : text || res.statusText
      throw new SlatesCloudHttpError(`slates-api ${path} failed (${res.status}): ${detail}`, res.status, parsed === null && res.status >= 502 && res.status <= 504)
    }
    return parsed as T
  }
}

// UNITS (2026-07-07 re-denomination): every credit_balance* / cost_* field is
// CREDITS now. The `_cents` field names are legacy aliases the API keeps for
// wire compatibility with shipped clients — they carry the same credit value,
// NOT cents. `_dollars` / `credit_markup` were dropped from the API response;
// kept optional here only so an old deployment still type-checks.
export interface SlatesUserInfo {
  success: boolean
  user: {
    id: string
    email: string
    name: string
    license_status: string
    tier: string
    credit_balance?: number       // CREDITS
    credit_balance_cents?: number // legacy alias = CREDITS
  }
  scopes: string[]
}

export interface CreditsBalance {
  success: boolean
  credit_balance?: number         // CREDITS
  credit_balance_cents?: number   // legacy alias = CREDITS
}

export interface ModelRegistryResponse {
  success: boolean
  credit_markup?: number          // dropped post-cutover (optional for back-compat)
  models: Array<{
    model: string
    cost_credits?: number         // CREDITS
    cost_cents?: number           // legacy alias = CREDITS
    list_credits?: number         // the list price, sent only where the account's tier is debited something else
  }>
}

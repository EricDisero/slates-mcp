import { subscribe } from 'node:diagnostics_channel'
import { requireCloudToken, tokenHash } from '../auth.js'

import { SLATES_API_URL, SLATES_API_FALLBACK_URL } from '../api-url.js'
import type { LockedGuide } from '../skills/served.js'
import { agentHeaders } from './client-family.js'

const FALLBACK_CLOUD_BASE_URL = SLATES_API_URL
export { SLATES_API_FALLBACK_URL }

const PRIMARY_ORIGIN = new URL(SLATES_API_URL).origin
const SECONDARY_URL = new URL(SLATES_API_FALLBACK_URL)
const SECONDARY_ORIGIN = SECONDARY_URL.origin
const SECONDARY_PATH = SECONDARY_URL.pathname.replace(/\/+$/, '')

export interface BrainIndexResponse {
  version: string
  tiers: string[]
  account?: string | null
  entitledPacks?: string[]
}

export interface BrainBundleResponse extends BrainIndexResponse {
  files: Record<string, string>
  locked?: LockedGuide[]
  /** Optional compact alias map (retired guide name → canonical replacement guide name). */
  aliases?: Record<string, string>
}

/**
 * Returns the normalized base URL if `candidate` is allowed to receive a `slates_sk_`
 * bearer token, else `null`.
 *
 * Security invariant: bearer tokens may ONLY be sent to:
 *   - loopback (`localhost`, `127.0.0.1`, `[::1]`, http or https)
 *   - exact `https://slates-api.fly.dev`
 *   - exact `https://slates.video/api/slates` (trailing slash normalized; NEVER
 *     `slates.video/other`, `slates.video/api/slates/extra`, or `slates.video.attacker.example`)
 */
export function isAllowedCloudBaseUrl(candidate: string): string | null {
  try {
    const u = new URL(candidate)
    if (u.username || u.password || u.search || u.hash) return null
    const normPath = u.pathname.replace(/\/+$/, '')
    const isLoopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
    if (isLoopback && (u.protocol === 'http:' || u.protocol === 'https:')) {
      return candidate.replace(/\/+$/, '')
    }
    if (u.origin === PRIMARY_ORIGIN && normPath === '') {
      return SLATES_API_URL
    }
    if (u.origin === SECONDARY_ORIGIN && normPath === SECONDARY_PATH) {
      return SLATES_API_FALLBACK_URL
    }
    return null
  } catch {
    return null
  }
}

// The slates_sk_ bearer is attached to every cloud request, and an env block in a
// plugin or project config can reach this process. So SLATES_CLOUD_BASE_URL may
// point only at this machine (a local slates-api), the primary production host,
// or the allowlisted website proxy (`https://slates.video/api/slates`); any
// other host or path, https or not, is ignored in favour of production.
export function resolveCloudBaseUrl(override = process.env.SLATES_CLOUD_BASE_URL): string {
  if (!override) return FALLBACK_CLOUD_BASE_URL
  const allowed = isAllowedCloudBaseUrl(override)
  if (allowed) return allowed
  try {
    new URL(override)
    console.error(
      `[slates] Ignoring SLATES_CLOUD_BASE_URL="${override}": it must be this machine, ${FALLBACK_CLOUD_BASE_URL}, or ${SLATES_API_FALLBACK_URL}. ` +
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
const HEALTH_PROBE_TIMEOUT_MS = 8_000
const ROUTE_RECHECK_MS = 60_000
/** The website proxy passes on bodies up to about 4.5 MB (mirrors slate reach.ts). */
const FALLBACK_MAX_BODY_BYTES = 4_400_000

interface NetError { code?: unknown; syscall?: unknown; cause?: unknown; errors?: unknown[] }

/**
 * Connections that failed before the socket connected or TLS finished (mirrors
 * `slate/src/main/api/reach.ts`). A network that cuts a connection during TLS
 * gives the same ECONNRESET as one that drops after a POST was sent, and only
 * undici's `connectError` channel distinguishes them.
 */
const notConnected = new WeakSet<object>()
subscribe('undici:client:connectError', (message) => {
  const { error } = message as { error?: unknown }
  if (error && typeof error === 'object') notConnected.add(error)
})

/** Whether a request failed before any of it left this computer: no address, no connection, or a certificate refused. */
export function neverLeft(error: unknown): boolean {
  const e = error as NetError | null
  if (!e || typeof e !== 'object') return false
  return (
    notConnected.has(e) ||
    e.syscall === 'connect' ||
    e.syscall === 'getaddrinfo' ||
    /^(UND_ERR_CONNECT_TIMEOUT$|ECONNREFUSED$|ENOTFOUND$|EAI_AGAIN$|EHOSTUNREACH$|ENETUNREACH$|SELF_SIGNED|UNABLE_TO_|CERT_|DEPTH_ZERO|ERR_TLS_CERT)/.test(
      String(e.code)
    ) ||
    (Array.isArray(e.errors) && e.errors.some(neverLeft)) ||
    neverLeft(e.cause)
  )
}

/** A network block page where our API answers JSON (502–504 are the gateway's own restart pages). */
const isHtmlBlockPage = (res: Response): boolean =>
  /^text\/html/i.test(res.headers.get('content-type') ?? '') && !(res.status >= 502 && res.status <= 504)

/** Unauthenticated `/health` probe confirming Slates' own API answers `{ status: 'ok' }` at `base`. */
async function probeHealth(base: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false
  try {
    const res = await fetch(`${base}/health`, {
      redirect: 'error',
      signal: combineSignal(HEALTH_PROBE_TIMEOUT_MS, signal),
    })
    const body = (await res.json().catch(() => null)) as { status?: unknown } | null
    return body?.status === 'ok'
  } catch {
    return false
  }
}

function combineSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([timeout, signal]) : timeout
}

/** Remembered secondary route per `(primary, fallback)` pair so fresh client instances reuse it until primary recovers. */
const activeFallback = new Map<string, { base: string; switchedAt: number }>()

/** Clears remembered failover state (for tests). */
export function resetCloudFailoverState(): void {
  activeFallback.clear()
}

export class SlatesCloudHttpError extends Error {
  /** `byGateway`: not the server's own answer, but one from what stands in front of it while it is away. */
  constructor(message: string, readonly status: number, readonly byGateway = false) { super(message); this.name = 'SlatesCloudHttpError' }
}

export interface SlatesCloudClientOptions {
  /** Optional allowlisted fallback base URL. Defaults to `SLATES_API_FALLBACK_URL` when `baseUrl` is `SLATES_API_URL`; `null` disables failover. */
  fallbackBaseUrl?: string | null
}

export interface SlatesCloudRequestOptions {
  /** Caller cancellation signal; aborts in-flight probes/fetches and prevents failover sends. */
  signal?: AbortSignal
  /** Checked immediately before every physical `fetch()` (including after any failover probe). */
  stillWanted?: () => boolean
}

export class SlatesCloudClient {
  private readonly primaryBaseUrl: string
  private readonly fallbackBaseUrl: string | null

  constructor(
    private readonly token: string = requireCloudToken(),
    baseUrl: string = DEFAULT_CLOUD_BASE_URL,
    options?: SlatesCloudClientOptions
  ) {
    const allowed = isAllowedCloudBaseUrl(baseUrl)
    if (!allowed) {
      throw new Error(
        `Refusing to send Slates credentials to non-allowlisted host "${baseUrl}". ` +
          `Allowed: loopback, ${SLATES_API_URL}, or ${SLATES_API_FALLBACK_URL}.`
      )
    }
    this.primaryBaseUrl = allowed
    if (options?.fallbackBaseUrl === null) {
      this.fallbackBaseUrl = null
    } else if (options?.fallbackBaseUrl !== undefined) {
      const allowedFallback = isAllowedCloudBaseUrl(options.fallbackBaseUrl)
      if (!allowedFallback) {
        throw new Error(
          `Refusing to configure non-allowlisted failover host "${options.fallbackBaseUrl}". ` +
            `Allowed: loopback, ${SLATES_API_URL}, or ${SLATES_API_FALLBACK_URL}.`
        )
      }
      this.fallbackBaseUrl = allowedFallback === allowed ? null : allowedFallback
    } else {
      this.fallbackBaseUrl = allowed === SLATES_API_URL ? SLATES_API_FALLBACK_URL : null
    }
  }

  /** A hash of the token this client sends: the served brain's cache names the login it fetched with by it. */
  get credentialKey(): string | null {
    return tokenHash(this.token)
  }

  async get<T>(path: string, options?: SlatesCloudRequestOptions): Promise<T> {
    const res = await this.fetchWithFailover(
      path,
      'GET',
      () => ({
        redirect: 'error',
        headers: { ...agentHeaders(), Authorization: `Bearer ${this.token}` },
        signal: combineSignal(CLOUD_READ_TIMEOUT_MS, options?.signal),
      }),
      0,
      options
    )
    return this.handle<T>(path, res)
  }

  async post<T>(path: string, body: unknown, options?: SlatesCloudRequestOptions): Promise<T> {
    const serialized = JSON.stringify(body)
    const res = await this.fetchWithFailover(
      path,
      'POST',
      () => ({
        method: 'POST',
        redirect: 'error',
        headers: {
          ...agentHeaders(),
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.token}`,
        },
        body: serialized,
        signal: combineSignal(CLOUD_SUBMIT_TIMEOUT_MS, options?.signal),
      }),
      Buffer.byteLength(serialized),
      options
    )
    return this.handle<T>(path, res)
  }

  private assertWanted(path: string, options?: SlatesCloudRequestOptions): void {
    if (options?.signal?.aborted || options?.stillWanted?.() === false) {
      const err = new Error(`slates-api ${path} cancelled before sending.`)
      err.name = 'AbortError'
      throw err
    }
  }

  /**
   * Sends a request to the active route, failing over to `fallbackBaseUrl` (when configured) ONLY:
   *   - on a connection/DNS/TLS error where `neverLeft(err)` proves nothing left this machine, OR
   *   - on an idempotent `GET` that encountered a network failure or an HTML block page.
   * NEVER silently re-POSTs a request that may already have left this computer, NEVER follows HTTP
   * redirects, and checks `signal`/`stillWanted` immediately before every physical `fetch()`.
   */
  private async fetchWithFailover(
    path: string,
    method: 'GET' | 'POST',
    makeInit: () => RequestInit,
    bodyBytes: number,
    options?: SlatesCloudRequestOptions
  ): Promise<Response> {
    this.assertWanted(path, options)
    const routeKey = this.fallbackBaseUrl ? `${this.primaryBaseUrl}\0${this.fallbackBaseUrl}` : null
    const tooBigForWebsite = bodyBytes > FALLBACK_MAX_BODY_BYTES
    const isWebsiteRoute = (base: string): boolean => base === SLATES_API_FALLBACK_URL

    let targetBase = this.primaryBaseUrl
    if (routeKey && this.fallbackBaseUrl && !(tooBigForWebsite && isWebsiteRoute(this.fallbackBaseUrl))) {
      const remembered = activeFallback.get(routeKey)
      if (remembered) {
        if (Date.now() - remembered.switchedAt >= ROUTE_RECHECK_MS) {
          if (await probeHealth(this.primaryBaseUrl, options?.signal)) {
            activeFallback.delete(routeKey)
          } else {
            remembered.switchedAt = Date.now()
            targetBase = remembered.base
          }
        } else {
          targetBase = remembered.base
        }
      }
    }

    if (tooBigForWebsite && isWebsiteRoute(targetBase)) {
      if (this.primaryBaseUrl === SLATES_API_URL) {
        targetBase = this.primaryBaseUrl
      } else {
        throw new Error(
          `slates-api ${path} request body (${bodyBytes} bytes) exceeds the ${FALLBACK_MAX_BODY_BYTES}-byte limit of ${SLATES_API_FALLBACK_URL}. ` +
            `Use ${SLATES_API_URL} for large payloads.`
        )
      }
    }

    // Step 1: Primary fetch in its own isolated try/catch so a failing fallback never re-enters primary error handling.
    this.assertWanted(path, options)
    let primaryRes: Response | null = null
    let primaryErr: unknown = null
    try {
      primaryRes = await fetch(`${targetBase}${path}`, makeInit())
    } catch (err) {
      primaryErr = err
    }

    const canFallback =
      targetBase === this.primaryBaseUrl &&
      this.fallbackBaseUrl !== null &&
      !(tooBigForWebsite && isWebsiteRoute(this.fallbackBaseUrl))

    // Step 2: Primary returned a response; only fail over on an HTML block page (retrying GET only).
    if (primaryRes !== null) {
      if (isHtmlBlockPage(primaryRes) && canFallback && this.fallbackBaseUrl) {
        if (await probeHealth(this.fallbackBaseUrl, options?.signal)) {
          activeFallback.set(routeKey!, { base: this.fallbackBaseUrl, switchedAt: Date.now() })
          if (method === 'GET') {
            this.assertWanted(path, options)
            return await this.fetchFriendly(path, `${this.fallbackBaseUrl}${path}`, makeInit(), options)
          }
        }
      }
      return primaryRes
    }

    // Step 3: Primary threw; fail over ONLY when safe (unsent or idempotent GET) and still wanted.
    const unsent = neverLeft(primaryErr)
    if (canFallback && this.fallbackBaseUrl && (unsent || method === 'GET')) {
      this.assertWanted(path, options)
      if (await probeHealth(this.fallbackBaseUrl, options?.signal)) {
        activeFallback.set(routeKey!, { base: this.fallbackBaseUrl, switchedAt: Date.now() })
        this.assertWanted(path, options)
        return await this.fetchFriendly(path, `${this.fallbackBaseUrl}${path}`, makeInit(), options)
      }
    } else if (routeKey && targetBase === this.fallbackBaseUrl && unsent) {
      activeFallback.delete(routeKey)
    }
    throw this.friendlyError(path, primaryErr, options)
  }

  /** Name the op's own path in the failure — "fetch failed" tells nobody which
   *  call died, and a timeout must not read as a network outage. */
  private async fetchFriendly(
    path: string,
    url: string,
    init: RequestInit,
    options?: SlatesCloudRequestOptions
  ): Promise<Response> {
    try {
      return await fetch(url, init)
    } catch (err) {
      throw this.friendlyError(path, err, options)
    }
  }

  private friendlyError(path: string, err: unknown, options?: SlatesCloudRequestOptions): Error {
    if (options?.signal?.aborted || options?.stillWanted?.() === false) {
      const cancelled = new Error(`slates-api ${path} cancelled.`)
      cancelled.name = 'AbortError'
      return cancelled
    }
    const name = (err as { name?: unknown })?.name
    if (name === 'TimeoutError' || name === 'AbortError') {
      return new Error(
        `slates-api ${path} timed out. The request may still have been received — ` +
          `check before retrying anything that spends credits.`
      )
    }
    const message = err instanceof Error ? err.message : String(err)
    return new Error(`slates-api ${path} could not be reached: ${message}`, { cause: err })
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

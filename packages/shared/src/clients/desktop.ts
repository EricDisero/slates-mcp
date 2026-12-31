import { agentHeaders } from './client-family.js'
import { randomUUID } from 'node:crypto'
import { DesktopUnreachableError, requireDesktop } from '../auth.js'
import { compareVersions } from '../update-check.js'

// One agent session per process (an MCP server's connection, or one CLI run): the desktop counts
// what it spends against the person's per-session spend limit (`slates_get_spend_limits`).
const AGENT_SESSION = randomUUID()

// Which program is calling, as `name/version` (`mcp-server/0.6.7`, `mcp-server/0.6.7 bundled`), sent as
// `X-Slates-Client` on every call so the desktop can tell a client running an older Slates server than
// its own and say so in Settings → AI tools. Set once at startup by the entry point; a caller that
// never sets it (the in-app Studio Agent) sends no header, and the desktop reads an outside call
// without one as a server from before 0.6.7.
let clientIdentity: string | null = null

export function setDesktopClientIdentity(identity: string): void {
  clientIdentity = identity
}

function sessionHeaders(): Record<string, string> {
  return clientIdentity
    ? { 'X-Slates-Session': AGENT_SESSION, 'X-Slates-Client': clientIdentity }
    : { 'X-Slates-Session': AGENT_SESSION }
}

// Thin client for the local Slates desktop HTTP server (127.0.0.1:PORT).
// All workflow/state ops (projects, characters, storyboards, frames,
// asset slot binding) go here. Generation routes through cloud, but the
// generated assets are saved into desktop projects via this client.

// Health payload from GET /agent/healthz. Older desktop builds return only
// { ok, service } — version / agentApiVersion / capabilities arrived with
// agent API v2, so every newer field is optional (supertype, non-breaking).
export interface DesktopHealth {
  ok: true
  service: string
  version?: string
  agentApiVersion?: number
  capabilities?: string[]
}

// Friendly message for the by-far-most-common failure: the desktop app
// isn't running (or the connection file holds a stale port). A raw
// "fetch failed" tells the agent nothing actionable.
const DESKTOP_UNREACHABLE_MESSAGE =
  'Slates desktop app is not reachable — open the Slates app and retry. ' +
  'Not installed? https://slates.video/download'

// The app took the call and went away before it answered: it was closed, or it crashed. A change that was asked for may
// be done or paid for, so this never says to send it again.
const DESKTOP_CUT_OFF_MESSAGE =
  'Slates closed before it answered, so what you asked for may have been done. ' +
  'Open the Slates app and look for it before you ask again: something it had already paid for is collected when it opens.'

/** The same, for a call that only reads. The tool it was part of may have asked for a change before it. */
const DESKTOP_CUT_OFF_READING_MESSAGE =
  'Slates closed while it was being read, and reading changes nothing. Open the Slates app and ask again. ' +
  'If a change was asked for just before, look whether it is there first.'

/** Routes that read, and POST because what they ask is long. */
const READS_BY_POST = /\/(?:(?:[a-z0-9-]+-)?quote|audio-analysis|probe|render-frames|inspect-html-clip|join-pictures|search-spoken|look-check|compositions\/check)$/

// Timeout-class failures are NOT "app not running": undici's default 300s
// headers timeout fires on long blocking calls (export_video encoding can
// exceed 5 min) while the desktop is still mid-work. Mislabeling that as
// unreachable invites a retry that double-spends.
const DESKTOP_TIMEOUT_MESSAGE =
  'The Slates desktop app did not respond in time but may still be working ' +
  '(long renders and generations can exceed the HTTP timeout). ' +
  'A picture, video or sound may already be paid for: look at slates_list_generations before you order it again, and pass background: true next time. ' +
  'For exports, look for the file where it was to be written, and do not export again while Slates is still working.'

/** The desktop took the request and has not answered yet: it may still be working. */
export class DesktopTimeoutError extends Error {}

const CONNECTION_ERROR_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH'])
const CUT_OFF_ERROR_CODES = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'])
const TIMEOUT_ERROR_CODES = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ETIMEDOUT'])

// fetch wraps the real failure in TypeError('fetch failed', { cause }).
// The cause carries the code — sometimes directly, sometimes (connect
// failures) as an AggregateError whose sub-errors carry it. Collect all.
function fetchErrorCodes(err: unknown): string[] {
  const codes: string[] = []
  const cause = (err as { cause?: unknown })?.cause
  const code = (cause as { code?: unknown })?.code
  if (typeof code === 'string') codes.push(code)
  const subErrors = (cause as { errors?: unknown })?.errors
  if (Array.isArray(subErrors)) {
    for (const sub of subErrors) {
      const c = (sub as { code?: unknown })?.code
      if (typeof c === 'string') codes.push(c)
    }
  }
  return codes
}

/** Whether this process has asked the app for anything since it last said it was leaving. */
let atWork = false

/**
 * This connection has closed. The app is told, so that the person's next chat is not told another agent is in their
 * project. Best effort and quick: an app that is closed, or older than this, has nothing to forget.
 */
export async function endDesktopSession(withinMs = 1_000): Promise<void> {
  if (!atWork) return
  try {
    const desktop = new SlatesDesktopClient()
    const told = desktop.post('/agent/session/end', {}, undefined, withinMs)
    atWork = false
    await told
  } catch {
    atWork = false
  }
}

// Module-level health cache so capability checks don't re-hit /agent/healthz
// on every op call. 60s TTL — long enough to amortize a multi-op workflow,
// short enough that an app update mid-session is picked up. Keyed by port
// (each desktop instance = one port).
const HEALTH_CACHE_TTL_MS = 60_000
/**
 * The longest URL `get` sends. Node's HTTP server refuses a request whose
 * headers pass 16,384 bytes (its default `--max-http-header-size`) with a bare
 * 431, and the request line counts toward that; this leaves room for the rest.
 */
export const MAX_GET_URL_LENGTH = 12_000

const healthCache = new Map<number, { health: DesktopHealth; fetchedAt: number }>()

/** For a question the app answers at once: how long to wait for it. Any other call may take minutes. */
const within = (ms: number | undefined): RequestInit => (ms === undefined ? {} : { signal: AbortSignal.timeout(ms) })

function routePath(path: string, params?: Record<string, string>): string {
  return path.replace(/\/:([a-zA-Z][\w]*)/g, (_part, name: string) => {
    const value = params?.[name]
    if (!value || value === '.' || value === '..') throw new Error(`Missing or invalid route parameter "${name}".`)
    return `/${encodeURIComponent(value)}`
  })
}

export class SlatesDesktopClient {
  private readonly token: string
  private readonly port: number
  /** The account whose price this call goes by, named to the app, which refuses it under another (operations/approved-account.ts). */
  private account: string | null = null

  constructor(opts?: { token?: string; port?: number }) {
    if (opts?.token && opts.port) {
      this.token = opts.token
      this.port = opts.port
    } else {
      const d = requireDesktop()
      this.token = d.token
      this.port = d.port
    }
  }

  private get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`
  }

  /** This client, for a call on a price quoted to `account`. */
  payingAs(account: string): SlatesDesktopClient {
    const client = new SlatesDesktopClient({ token: this.token, port: this.port })
    client.account = account
    return client
  }

  private get headers(): Record<string, string> {
    atWork = true
    return { Authorization: `Bearer ${this.token}`, ...sessionHeaders(), ...agentHeaders(), ...(this.account ? { 'X-Slates-Approved-Account': this.account } : {}) }
  }

  async healthz(withinMs?: number): Promise<DesktopHealth> {
    const res = await this.fetchOrFriendly(`${this.baseUrl}/agent/healthz`, { ...within(withinMs), headers: agentHeaders() })
    if (!res.ok) {
      throw new Error(`Desktop healthz failed (${res.status})`)
    }
    return res.json() as Promise<DesktopHealth>
  }

  // Version handshake. New ops (timeline, export, background generation,
  // edit-image, image references) exist only on agent API v2 desktops.
  // Calling a missing route on an old desktop would 404 with an opaque
  // error — this check turns that into an actionable "update Slates"
  // message BEFORE the op's first real request.
  async requireCapability(cap: string, friendlyFeature: string, minimumVersion?: string): Promise<void> {
    const health = await this.cachedHealth()
    if (health.agentApiVersion === undefined || !health.capabilities?.includes(cap)) {
      throw new Error(
        `Your Slates desktop app doesn't support ${friendlyFeature} yet ` +
          `(agent API v${health.agentApiVersion ?? 1}, need v2 with '${cap}'). ` +
          `Update Slates (Settings → About → Check for updates) and retry. If it finds no update, this comes with a later version.`
      )
    }
    if (minimumVersion && (!health.version || compareVersions(health.version, minimumVersion) < 0)) {
      throw new Error(
        `${friendlyFeature} requires Slates ${minimumVersion} or later. ` +
        `Update Slates (Settings → About → Check for updates) and retry.`
      )
    }
  }

  /** Whether this desktop advertises `cap`: for an op that has an older route to fall back to. With `withinMs` it is
   *  asked again, and must answer in that time: an open app that hangs is not there. */
  async hasCapability(cap: string, withinMs?: number): Promise<boolean> {
    const health = withinMs === undefined ? await this.cachedHealth() : await this.freshHealth(withinMs)
    return health.capabilities?.includes(cap) ?? false
  }

  private async cachedHealth(): Promise<DesktopHealth> {
    const cached = healthCache.get(this.port)
    if (cached && Date.now() - cached.fetchedAt < HEALTH_CACHE_TTL_MS) return cached.health
    return this.freshHealth()
  }

  private async freshHealth(withinMs?: number): Promise<DesktopHealth> {
    const health = await this.healthz(withinMs)
    healthCache.set(this.port, { health, fetchedAt: Date.now() })
    return health
  }

  /**
   * A quote route: the request rides the JSON body as `{ [field]: request }`
   * where the desktop advertises 'quote-post'. An older desktop reads it as a
   * JSON string in the query, which `get` holds to a safe length.
   */
  async quote<T>(path: string, field: string, request: unknown): Promise<T> {
    if (await this.hasCapability('quote-post')) return this.post<T>(path, { [field]: request })
    return this.get<T>(path, { [field]: JSON.stringify(request) })
  }

  async get<T>(path: string, params?: Record<string, string | number | boolean | null | undefined>, pathParams?: Record<string, string>, withinMs?: number): Promise<T> {
    const url = new URL(`${this.baseUrl}${routePath(path, pathParams)}`)
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v == null) continue
        url.searchParams.set(k, String(v))
      }
    }
    const href = url.toString()
    if (href.length > MAX_GET_URL_LENGTH) {
      throw new Error(
        `This request is too long to send to this version of Slates (${href.length} characters, limit ${MAX_GET_URL_LENGTH}). ` +
          'Update Slates (Settings → About → Check for updates), or send fewer items at once.'
      )
    }
    const res = await this.fetchOrFriendly(href, { headers: this.headers, ...within(withinMs) })
    return this.handle<T>(path, res)
  }

  async post<T>(path: string, body: unknown, pathParams?: Record<string, string>, withinMs?: number): Promise<T> {
    const res = await this.fetchOrFriendly(`${this.baseUrl}${routePath(path, pathParams)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.headers },
      body: JSON.stringify(body),
      ...within(withinMs),
    })
    return this.handle<T>(path, res)
  }

  // Network-level failures surface as a generic TypeError from fetch.
  // Classify by the underlying error code: connection-class (ECONNREFUSED
  // on a closed app, stale port after an app restart) → "open the app";
  // timeout-class (undici headers/body timeout on a long blocking render,
  // caller abort) → "may still be working — don't blind-retry"; anything
  // else → rethrow with context, NOT a misleading unreachable message.
  // HTTP-level errors still flow to handle().
  private async fetchOrFriendly(url: string, init?: RequestInit): Promise<Response> {
    try {
      return await fetch(url, init)
    } catch (err) {
      const codes = fetchErrorCodes(err)
      if (codes.some((c) => CONNECTION_ERROR_CODES.has(c))) {
        throw new DesktopUnreachableError(DESKTOP_UNREACHABLE_MESSAGE)
      }
      if (codes.some((c) => CUT_OFF_ERROR_CODES.has(c))) {
        const reads = init?.method !== 'POST' || READS_BY_POST.test(new URL(url).pathname)
        throw reads ? new DesktopUnreachableError(DESKTOP_CUT_OFF_READING_MESSAGE) : new DesktopUnreachableError(DESKTOP_CUT_OFF_MESSAGE, true)
      }
      const name = (err as { name?: unknown })?.name
      if (name === 'AbortError' || name === 'TimeoutError' || codes.some((c) => TIMEOUT_ERROR_CODES.has(c))) {
        throw new DesktopTimeoutError(DESKTOP_TIMEOUT_MESSAGE)
      }
      let path = url
      try {
        path = new URL(url).pathname
      } catch {
        // keep the full url
      }
      const message = err instanceof Error ? err.message : String(err)
      // The ROUTE is in the message. "slates-desktop request failed" told the
      // caller nothing about which of thirty-odd routes died, and a blocking
      // render and a project list fail very differently.
      throw new Error(`slates-desktop request to ${path} failed: ${message}`, { cause: err })
    }
  }

  private async handle<T>(path: string, res: Response): Promise<T> {
    const text = await res.text()
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      // fall through
    }
    if (!res.ok) {
      const detail =
        parsed && typeof parsed === 'object' && 'error' in parsed
          ? (parsed as { error: string }).error
          : text || res.statusText
      throw new Error(`slates-desktop ${path} failed (${res.status}): ${detail}`)
    }
    return parsed as T
  }
}

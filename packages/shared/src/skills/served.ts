// The Slates brain's deep layers, served by slates-api by the account's tier (second-brain
// plans/2026-10-25-slates-brain.md step 4). This public package carries only the Director card and the router
// (`slates-start-here`, SKILLS); every playbook, rule and model guide lives in the private slates-api `brain/` and
// reaches an agent from the account it is connected with (slates-api src/lib/brain.ts says who reads which).
//
// Where this process gets them:
//   SLATES_BRAIN_DIR  a folder of brain files with every tier open: builds, evals and checks. Read only with
//                     SLATES_DEV=1, so one line in an MCP config's env block cannot swap what an agent is told.
//                     When read it is the only source; nothing refreshes it.
//   BRAIN_CACHE       otherwise, the last bundle this machine received (by this login, or by the desktop app when
//                     there is no login here), read at load so a cold or offline start has the brain.
//   the server        GET /brain (version, tiers, account), then /brain/bundle when any changed, through the
//                     connected account; it replaces what the cache gave and is written back to BRAIN_CACHE.
//                     refreshServedBrain runs it at server start and before a guide answer, at most every
//                     REFRESH_EVERY_MS. A 401 or 403 drops what that credential was served, here and in the
//                     cache it wrote; a cache another login wrote stays (the desktop app's, which a
//                     desktop-connected server goes on serving). Signing out does the same (clearServedBrain).
// With none of them, only the card and the router are here, and the guide op says why.

import { moveOver, tempBeside } from '../shared-file.js'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_DIR, readConnection, tokenHash } from '../auth.js'
import type { BrainBundleResponse, BrainIndexResponse } from '../clients/cloud.js'
import { SKILLS } from './content.js'

export interface LockedGuide {
  name: string
  /** The tier that opens it: `license` or `bump`. */
  tier: string
  description: string
  /** What the agent tells the user about it, in the server's words (slates-api lib/brain.ts lockedNotice). */
  notice?: string
}

export interface ServedBrain {
  /** slates-api's approved version (`<commit>.<hash>`); null from a folder or with nothing. */
  version: string | null
  /** The tiers the account opens. */
  tiers: readonly string[]
  /** Name → markdown, every file the tiers open. */
  files: Readonly<Record<string, string>>
  /** Retired guide alias name → canonical replacement guide name, when provided by the server. */
  aliases?: Readonly<Record<string, string>>
  /** Files past the account's tiers, by name and description only. */
  locked: readonly LockedGuide[]
  source: 'dir' | 'server' | 'cache' | 'none'
  /** The account it was served to (slates-api user id); null from a folder or with nothing. */
  account?: string | null
  /** Director Pack ids included in this account's bundle. */
  entitledPacks?: readonly string[]
  /** Why the last refresh did not reach the server, for the guide op to say. */
  problem?: string
}

/** What BRAIN_CACHE holds: the brain, and which credential fetched it (tokenHash, never the token). */
interface CachedBrain extends ServedBrain {
  token?: string | null
  fetchedAt?: string
}

export const BRAIN_CACHE = join(AGENT_DIR, 'brain-cache.json')
const REFRESH_TIMEOUT_MS = 5_000
const REFRESH_EVERY_MS = 10 * 60_000
const EMPTY: ServedBrain = { version: null, tiers: [], files: {}, locked: [], source: 'none' }

function fromDir(dir: string): ServedBrain {
  const files: Record<string, string> = {}
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) files[f.slice(0, -3)] = readFileSync(join(dir, f), 'utf8')
  return { version: null, tiers: ['license', 'bump'], files, locked: [], source: 'dir' }
}

/** This machine's CLI login (`slates login`), as the hash a cache it received carries. */
function cliKey(): string | null {
  return tokenHash(readConnection().cloud.token)
}

/** The desktop app's local server is in the connection file, so the cache it writes is its signed-in account's. */
function desktopConnected(): boolean {
  const { desktop } = readConnection()
  return desktop.enabled && !!desktop.port && !!desktop.token
}

function expandAliases(
  files: Readonly<Record<string, string>>,
  aliases?: Readonly<Record<string, string>>,
): Record<string, string> {
  if (!aliases || Object.keys(aliases).length === 0) return { ...files }
  const out: Record<string, string> = { ...files }
  for (const [aliasName, targetName] of Object.entries(aliases)) {
    if (Object.hasOwn(out, aliasName)) continue
    const body = out[targetName]
    if (!body) continue
    const match = /^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n)/.exec(body)
    if (!match) continue
    const [, open, fm, close] = match
    const updatedFm = fm.replace(/^(name:\s*)(["']?)[^\r\n"']+(\2)$/m, `$1$2${aliasName}$3`)
    out[aliasName] = `${open}${updatedFm}${close}${body.slice(match[0].length)}`
  }
  return out
}

function fromCache(): CachedBrain | null {
  try {
    const c = JSON.parse(readFileSync(BRAIN_CACHE, 'utf8')) as Partial<CachedBrain>
    if (typeof c.version !== 'string' || !c.files || typeof c.files !== 'object') return null
    const aliases = c.aliases && typeof c.aliases === 'object' ? c.aliases : undefined
    return {
      version: c.version,
      tiers: c.tiers ?? [],
      files: expandAliases(c.files, aliases),
      ...(aliases ? { aliases } : {}),
      locked: c.locked ?? [],
      source: 'cache',
      account: c.account ?? null,
      entitledPacks: c.entitledPacks,
      token: c.token ?? null,
    }
  } catch {
    return null
  }
}

/**
 * The cache this process may serve before the server answers. With no cloud token here (an MCP server the desktop
 * connected, which has only the desktop's port and token), it is the brain the desktop app last received for its
 * signed-in account on this machine. With one, only a cache that login received: another login's waits, as `held`,
 * until the server names the same account. While the app is connected its account is the one agents here use, so any
 * save is served, whichever login fetched it, as after a refused key: a server that is down leaves no agent without guides.
 */
function startingCache(): { state: ServedBrain; held: CachedBrain | null } {
  const cached = fromCache()
  if (!cached) return { state: EMPTY, held: null }
  const key = cliKey()
  return !key || cached.token === key || desktopConnected() ? { state: cached, held: null } : { state: EMPTY, held: cached }
}

let state: ServedBrain = EMPTY
let held: CachedBrain | null = null
const brainFolder = process.env.SLATES_DEV === '1' ? process.env.SLATES_BRAIN_DIR : undefined
if (brainFolder) state = fromDir(brainFolder)
else ({ state, held } = startingCache())
let checkedAt = 0
let inflight: Promise<ServedBrain> | undefined
/** Bumped by a sign-out or a source change: a refresh started before it drops what it fetched. */
let generation = 0

/** The brain this process holds now. */
export function servedBrain(): ServedBrain {
  return state
}

let merged: { files: ServedBrain['files']; all: Readonly<Record<string, string>> } | null = null

/**
 * Every skill an agent can read here: the public card and router, then the served brain. One object per served
 * file set, so what is built from it once (My brain's duplicate index, brain-check.ts) is found again.
 */
export function brainFiles(): Readonly<Record<string, string>> {
  if (state.files === EMPTY.files) return SKILLS
  if (merged?.files !== state.files) merged = { files: state.files, all: { ...SKILLS, ...state.files } }
  return merged.all
}

interface CloudGet {
  get<T>(path: string): Promise<T>
  /** The hash of the credential it sends (SlatesCloudClient), null for the desktop app's own sign-in (SlatesAccount);
   *  without one, the CLI login's is assumed. Read after an answer: SlatesAccount learns who answers by asking. */
  readonly credentialKey?: string | null
}

/** Write what this process holds to BRAIN_CACHE, tagged with the credential that fetched it. */
function writeCache(key: string | null): void {
  const tmp = tempBeside(BRAIN_CACHE)
  try {
    mkdirSync(AGENT_DIR, { recursive: true })
    writeFileSync(tmp, JSON.stringify({ ...state, token: key, fetchedAt: new Date().toISOString() }), { mode: 0o600 })
    // Owner-only: the brain is the account's, not every user's on the machine. `mode` applies only when the file is
    // created (a .tmp a crash left keeps its old mode), so it is set on every write. Windows has no POSIX modes;
    // there the cache relies on the user-profile folder's ACL.
    if (process.platform !== 'win32') chmodSync(tmp, 0o600)
    moveOver(tmp, BRAIN_CACHE)
  } catch {
    // A cache that cannot be written leaves this process served; the next start fetches again.
  }
}

/**
 * Bring the brain up to the account's tiers and the approved version, one request in flight and at most every
 * REFRESH_EVERY_MS unless forced. A failure keeps what is held (the cache works offline) and records why; a folder
 * source never refreshes. A sign-out during it wins: the credential it started with still answers the server (a
 * sign-out deletes it locally only), so what it fetched is dropped, neither held nor written to the cache.
 */
export function refreshServedBrain(cloud: () => CloudGet, { force = false } = {}): Promise<ServedBrain> {
  if (state.source === 'dir') return Promise.resolve(state)
  if (!force && Date.now() - checkedAt < REFRESH_EVERY_MS) return Promise.resolve(state)
  if (inflight) {
    if (!force) return inflight
    const queuedAt = generation
    // An install or purchase can complete while an earlier request is reading the old bundle.
    return inflight.then(() => queuedAt === generation ? refreshServedBrain(cloud, { force }) : state)
  }
  const started = generation
  const stale = () => started !== generation
  const run: Promise<ServedBrain> = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = <T>(p: Promise<T>) =>
      Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('the brain check timed out')), REFRESH_TIMEOUT_MS) })])
        .finally(() => clearTimeout(timer))
    let key: string | null = null
    try {
      const client = cloud()
      const credential = () => client.credentialKey === undefined ? cliKey() : client.credentialKey
      key = credential()
      const index = await timeout(client.get<BrainIndexResponse>('/brain?summary=1'))
      if (stale()) return state
      key = credential()
      const same = (b: ServedBrain) => index.version === b.version && index.tiers.join() === b.tiers.join() &&
        (index.account ?? null) === (b.account ?? null) &&
        (index.entitledPacks === undefined || index.entitledPacks.join() === b.entitledPacks?.join())
      if (held && same(held)) state = { ...held, source: 'server' }
      held = null
      if (force || !same(state)) {
        const bundle = await timeout(client.get<BrainBundleResponse>('/brain/bundle?compact=1'))
        if (stale()) return state
        if (!bundle?.files || typeof bundle.files !== 'object') throw new Error('the brain bundle was malformed')
        const aliases = bundle.aliases && typeof bundle.aliases === 'object' ? bundle.aliases : undefined
        state = {
          version: bundle.version,
          tiers: bundle.tiers,
          files: expandAliases(bundle.files, aliases),
          ...(aliases ? { aliases } : {}),
          locked: bundle.locked ?? [],
          source: 'server',
          account: bundle.account ?? null,
          entitledPacks: bundle.entitledPacks,
        }
        writeCache(key)
      } else {
        state = { ...state, source: 'server', problem: undefined }
        // A cache another login's sign-out deleted under this process is written back, so a server the desktop
        // connected finds the brain again without waiting for the next version.
        if (!existsSync(BRAIN_CACHE)) writeCache(key)
      }
      checkedAt = Date.now()
    } catch (error) {
      // Signed out meanwhile: the sign-out already set what is held, the cache and the next check.
      if (stale()) return state
      // Offline or signed out: the held brain stands, and the next try waits a minute, not a full interval.
      checkedAt = Date.now() - REFRESH_EVERY_MS + 60_000
      const code = (error as { code?: string; status?: number })
      if (code.status === 401 || code.status === 403) {
        // This credential is refused: what it was served goes, here and in the cache if it wrote it, and the
        // minute's wait stands. A cache another login wrote stays on disk; when it is the desktop app's (not the CLI
        // login's, with the desktop connected) this process serves it, as it does with no login here, so a revoked
        // CLI key cannot take a signed-in desktop's brain from the agent.
        state = EMPTY
        held = null
        const cached = fromCache()
        if (cached && key && cached.token === key) rmSync(BRAIN_CACHE, { force: true })
        else if (cached && cached.token !== cliKey() && desktopConnected()) state = cached
      } else if (code.code === 'CLOUD_TOKEN_MISSING') {
        // No login here: the brain is the one the desktop app last received, which may be newer than this
        // process's, and none once that cache is gone (`slates logout`, a desktop sign-out).
        state = fromCache() ?? EMPTY
      }
      state = {
        ...state,
        problem: code.code === 'CLOUD_TOKEN_MISSING' ? 'not connected to a Slates account' : error instanceof Error ? error.message : String(error),
      }
    }
    return state
  })().finally(() => {
    // Cleared after the assignment: a refresh with nothing to await (no login, so `cloud()` throws at once) used to
    // clear it inside the body, before `??=` stored the settled promise, and every later call got that first answer.
    // Only its own: a sign-out let a newer refresh start, which this one must not orphan.
    if (inflight === run) inflight = undefined
  })
  inflight = run
  return run
}

/**
 * Signing out: drop the served brain in this process, and the cache when the login signing out received it. The
 * cache has two writers. `slates logout` passes 'cli', before its token goes, and deletes a cache that login
 * received. The desktop app (the default, which the published desktop already calls) deletes any cache the CLI
 * login did not receive: its own, and one written before 2026-10-25, tagged with the CLI token's hash or none.
 */
export function clearServedBrain(signingOut: 'cli' | 'desktop' = 'desktop'): void {
  if (state.source === 'dir') return
  state = EMPTY
  held = null
  checkedAt = 0
  // A refresh in flight belongs to the account signing out: it drops its answer, and the next one starts afresh.
  generation++
  inflight = undefined
  const cli = cliKey()
  const cliReceived = !!cli && fromCache()?.token === cli
  if (cliReceived === (signingOut === 'cli')) rmSync(BRAIN_CACHE, { force: true })
}

/** Point this process at a folder of brain files (or back to the cache) without a restart: tests and evals. */
export function useBrainSource(dir?: string): ServedBrain {
  if (dir) {
    state = fromDir(dir)
    held = null
  } else {
    ;({ state, held } = startingCache())
  }
  checkedAt = 0
  generation++
  inflight = undefined
  return state
}

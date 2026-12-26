import { moveOver, tempBeside } from './shared-file.js'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import {
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs'

// Reads/writes ~/.slates/agent-connection.json — the single file the
// Slates desktop app produces and the MCP/CLI consume.
//
// The desktop app owns the desktop side (port + token) of this file. The
// CLI owns the cloud side (slates_sk_ token). Both can be present, both
// can be missing. We never assume one implies the other; tools that
// require the desktop server fail-fast with a clear message when only
// the cloud token is present, and vice versa.

/** The person's own folder, whichever Slates is asked for: My brain, the Blender add-on's tokens, the update check. */
export const PERSON_DIR = join(homedir(), '.slates')

/**
 * The folder of the Slates this process talks to: its connection file, the CLI's default project, the launcher file and
 * the brain cache. `~/.slates`, or a second copy's own (`SLATES_AGENT_DIR`, second-brain tools/slates_copies.py).
 *
 * Read only with SLATES_DEV=1, as the brain folders are: one line in an MCP config's env block must not choose who an
 * agent listens to. Set without it, or not a full path, it stops here: going on would reach the installed app instead.
 */
function chosenAgentDir(): string {
  const named = process.env.SLATES_AGENT_DIR?.trim()
  if (!named) return PERSON_DIR
  if (process.env.SLATES_DEV !== '1') throw new Error('SLATES_AGENT_DIR is read only with SLATES_DEV=1')
  if (!isAbsolute(named)) throw new Error(`SLATES_AGENT_DIR must be a full path, got "${named}"`)
  return resolve(named)
}
export const AGENT_DIR = chosenAgentDir()
export const CONNECTION_FILE = join(AGENT_DIR, 'agent-connection.json')

export interface AgentConnectionFile {
  cloud: { token: string | null }
  desktop: {
    enabled: boolean
    port: number | null
    token: string | null
    /** The app closed it only because nobody is signed in: signing in opens it again. */
    signedOut?: boolean
  }
}

const EMPTY: AgentConnectionFile = {
  cloud: { token: null },
  desktop: { enabled: false, port: null, token: null },
}

/** A JSON object file as written, or {} when it is missing or unreadable. */
function readJsonObject(file: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function readConnection(): AgentConnectionFile {
  const parsed = readJsonObject(CONNECTION_FILE) as Partial<AgentConnectionFile>
  return {
    cloud: { token: parsed.cloud?.token ?? null },
    desktop: {
      enabled: !!parsed.desktop?.enabled,
      port: parsed.desktop?.port ?? null,
      token: parsed.desktop?.token ?? null,
      ...(parsed.desktop?.signedOut === true ? { signedOut: true } : {}),
    },
  }
}

// ~/.slates/cli.json — what the CLI alone remembers: the project `slates use` selected, filled
// into any op that takes `projectId` and was called without one. An explicit `--projectId` wins.
//
// Its own file because the desktop app rewrites the connection file whole on every start, sign-in
// and agent-server toggle, which erased the default each time (2026-11-24). One writer per file.
export const CLI_STATE_FILE = join(AGENT_DIR, 'cli.json')

export function setDefaultProjectId(projectId: string | null): void {
  mkdirSync(AGENT_DIR, { recursive: true, mode: 0o700 })
  writeFileSync(CLI_STATE_FILE, JSON.stringify({ ...readJsonObject(CLI_STATE_FILE), defaultProjectId: projectId }, null, 2))
}

export function readDefaultProjectId(): string | null {
  const state = readJsonObject(CLI_STATE_FILE)
  if ('defaultProjectId' in state) return typeof state.defaultProjectId === 'string' ? state.defaultProjectId : null
  // An earlier CLI kept it in the connection file. Carry a surviving one over once.
  const legacy = readJsonObject(CONNECTION_FILE).defaultProjectId
  if (typeof legacy !== 'string') return null
  try {
    setDefaultProjectId(legacy)
  } catch {
    // A read-only home still answers with the default it found.
  }
  return legacy
}

/**
 * Windows: leave the current user the only entry on `path`. `/reset` first, because `/inheritance:r`
 * keeps a file's own entries, and a file made in a folder that hands nothing down starts with explicit
 * SYSTEM and Administrators ones. The profile folder's ACL is no wall: Codex's sandbox group can read
 * it. Full paths, because Git for Windows puts its own `whoami` first on PATH. A failure warns and
 * carries on, so a locked-down machine can still sign in.
 */
function restrictToCurrentUser(path: string): void {
  const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  try {
    const whoami = execFileSync(join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })
    const sid = /"(S-1-[\d-]+)"/.exec(whoami)?.[1]
    if (!sid) throw new Error(`no SID in ${whoami}`)
    execFileSync(join(system32, 'icacls.exe'), [path, '/reset'], { stdio: 'ignore', windowsHide: true })
    execFileSync(join(system32, 'icacls.exe'), [path, '/inheritance:r', '/grant:r', `*${sid}:F`], { stdio: 'ignore', windowsHide: true })
  } catch (error) {
    console.error(`[slates] could not limit ${path} to this user: ${error instanceof Error ? error.message : error}`)
  }
}

/** Writes the sides given, and leaves the other as the desktop app or another sign-in last wrote it. */
export function writeConnection(data: Partial<AgentConnectionFile>): void {
  mkdirSync(AGENT_DIR, { recursive: true, mode: 0o700 })
  // Owner-only, because this file holds both tokens. `mode` applies only when a file or folder is
  // created, so the modes are set before the tokens land.
  const temp = tempBeside(CONNECTION_FILE)
  rmSync(temp, { force: true })
  writeFileSync(temp, '', { mode: 0o600 })
  if (process.platform === 'win32') restrictToCurrentUser(temp)
  else chmodSync(AGENT_DIR, 0o700)
  // Read after the step above, which starts three Windows programs: the app may have written its port meanwhile.
  // Laid over the file as it stands: a field another writer added (a newer app or CLI) survives.
  const { cloud, desktop } = { ...readConnection(), ...data }
  writeFileSync(temp, JSON.stringify({ ...readJsonObject(CONNECTION_FILE), cloud, desktop }, null, 2))
  moveOver(temp, CONNECTION_FILE)
}

export function setCloudToken(token: string | null): void {
  writeConnection({ cloud: { token } })
}

export function clearCloudToken(): void {
  setCloudToken(null)
}

export class MissingCloudTokenError extends Error {
  code = 'CLOUD_TOKEN_MISSING'
  constructor() {
    super(
      'No Slates account to use here. Open the Slates app and sign in: work in a project (projectId) needs no key. ' +
        'To work without the app, run `slates login` for a cloud key.'
    )
  }
}

export class MissingDesktopServerError extends Error {
  code = 'DESKTOP_SERVER_MISSING'
  constructor(signedOut = false) {
    super(signedOut
      ? 'Slates is signed out, so it closed to AI tools. Ask the person to open Slates and sign in: the tools come back by themselves. Nothing was sent or charged.'
      : 'Slates desktop is not running with its local server on. Open Slates → Settings → AI tools and connect (Email authorization link, or Enable local bridge).'
    )
  }
}

/** The desktop's local server was configured and did not answer: the app is closed, or its port moved. */
export class DesktopUnreachableError extends Error {
  code = 'DESKTOP_UNREACHABLE'
  /** It took the call and the line dropped before its answer, so what was asked may have been done. */
  readonly cutOff: boolean
  constructor(message: string, cutOff = false) {
    super(message)
    this.cutOff = cutOff
  }
}

/**
 * Whether a failure means "open the Slates app", by the error's code and never its wording: the
 * cloud's revoked-token message also names Settings → AI tools, and a host that matched on the
 * words sent a signed-out user to open an app that was already open (2026-11-24).
 */
export function isDesktopDown(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  return code === 'DESKTOP_SERVER_MISSING' || code === 'DESKTOP_UNREACHABLE'
}

/** A short hash of a bearer token, so a file can name which login wrote it without holding the token. */
export function tokenHash(token: string | null | undefined): string | null {
  return token ? createHash('sha256').update(token).digest('hex').slice(0, 16) : null
}

export function requireCloudToken(): string {
  const c = readConnection()
  if (!c.cloud.token) throw new MissingCloudTokenError()
  return c.cloud.token
}

export function requireDesktop(): { port: number; token: string } {
  const c = readConnection()
  if (!c.desktop.enabled || !c.desktop.port || !c.desktop.token) {
    throw new MissingDesktopServerError(c.desktop.signedOut)
  }
  return { port: c.desktop.port, token: c.desktop.token }
}

// ~/.slates/mcp-server.json — how to start the Slates server the desktop app carries inside itself
// (`slate/src/main/agent/mcpLauncher.ts` writes it on every start of a packaged app; nothing here
// writes it). Its own file, not a field of the connection file, because a CLI older than this one
// rewrites the connection file with only the fields it knows and would drop it.
//
// Why it exists (2026-10-31): a customer's Claude Code ran an old copy of this package that lacked
// the transition tools while his app had them. A server started from this file is the app's own
// copy, so it is always the version that matches the app, and updates when the app does.
export const MCP_LAUNCHER_FILE = join(AGENT_DIR, 'mcp-server.json')

export interface McpLauncher {
  /** The bundled server's package version. */
  version: string
  command: string
  args: string[]
  env: Record<string, string>
}

/** What `slate/src/main/agent/mcpLauncher.ts` `appMcpLaunch()` writes, and all it writes. */
const LAUNCHER_ENV = { ELECTRON_RUN_AS_NODE: '1', SLATES_MCP_BUNDLED: '1' }

/**
 * Where the app installs: `electron-builder.yml`'s one-click per-user NSIS, and a Mac app dragged to
 * either Applications folder. Slates ships no Linux build. An app run from anywhere else, or a
 * lookalike folder, reads as no launcher, and the copy that was started simply runs as itself.
 */
function appInstallRoots(): string[] {
  const home = homedir()
  return [
    join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Programs', 'slates'),
    resolve('/Applications/Slates.app'),
    join(home, 'Applications', 'Slates.app'),
  ]
}

function isInstalled(command: string): boolean {
  const fold = (path: string) => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path))
  return appInstallRoots().some((root) => fold(command).startsWith(fold(root) + sep))
}

/**
 * Whether a launch is the app's own binary starting the server packaged beside it. The file is
 * plain JSON a write tool could reach, and this process would run what it names at every start, so
 * `cmd.exe /c ...`, an env carrying NODE_OPTIONS or a copy planted elsewhere must read as no launcher
 * at all.
 */
function isAppLaunch(command: string, args: string[], env: Record<string, string>): boolean {
  if (!/^slates(\.exe)?$/i.test(basename(command)) || args.length !== 1 || !isInstalled(command)) return false
  const appDir = dirname(command)
  const serverPath = join('mcp-server', 'dist', 'server.mjs')
  const packaged = [join(appDir, 'resources', serverPath), join(dirname(appDir), 'Resources', serverPath)]
  const sameEnv = Object.keys(env).length === Object.keys(LAUNCHER_ENV).length &&
    Object.entries(LAUNCHER_ENV).every(([key, value]) => env[key] === value)
  return sameEnv && packaged.includes(resolve(args[0]))
}

/** The desktop's bundled server, or null when there is none on this computer (no app, an old app,
 *  an uninstalled one whose file was left behind, a file this version cannot read, or a launch that
 *  is not the app's). */
export function readMcpLauncher(file = MCP_LAUNCHER_FILE): McpLauncher | null {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Partial<McpLauncher>
    const env = raw.env ?? {}
    if (
      typeof raw.version !== 'string' ||
      typeof raw.command !== 'string' ||
      !Array.isArray(raw.args) ||
      !raw.args.every((a) => typeof a === 'string') ||
      typeof env !== 'object' ||
      !Object.values(env).every((v) => typeof v === 'string')
    ) return null
    // The app was moved or uninstalled since it wrote the file: nothing to start.
    if (!existsSync(raw.command) || (raw.args[0] && !existsSync(raw.args[0]))) return null
    if (!isAppLaunch(raw.command, raw.args, env)) return null
    return { version: raw.version, command: raw.command, args: raw.args, env }
  } catch {
    return null
  }
}

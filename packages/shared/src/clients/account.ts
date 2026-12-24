import { isDesktopDown } from '../auth.js'
import { SlatesCloudHttpError, type SlatesCloudClient } from './cloud.js'
import { DesktopTimeoutError, type SlatesDesktopClient } from './desktop.js'

// Which Slates account an agent on this computer asks, and pays with. Work in a project is made by the app and paid by
// the account signed in there, so its prices, balance and guides are read through the app (`GET /agent/account/read`,
// capability 'account-read'): every agent here shares that one sign-in, the session token stays in the app, and a
// missing or ended cloud key stops nothing. The key answers when the app cannot, and pays only for headless work.

type Clients = { desktop: () => SlatesDesktopClient; cloud: () => SlatesCloudClient }

/** No account to ask: signed out of the app and no key, or an app too old to be asked. `status` is 401 when a key was refused. */
export class NoSlatesAccountError extends Error {
  code = 'CLOUD_TOKEN_MISSING'
  constructor(message: string, readonly status?: number, readonly appTooOld = false) { super(message) }
}

const SIGN_IN = 'The Slates app is open but signed out. Sign in to the app, then try again. Nothing was sent or charged.'
const UPDATE =
  'This version of the Slates app cannot read an agent the prices and balance of the account signed in to it. Update Slates (Settings → About → Check for updates) and try again, ' +
  'or authorize this computer in Settings → AI tools with Email authorization link. Nothing was sent or charged.'

const NOT_ANSWERING = 'The Slates app is open but not answering. Nothing was sent or charged. Give it a moment, or close it and open it again, then try again.'
/** An app that is there says so at once. Work in a project has nobody else to ask, so a busy app is given longer there.
 *  The read itself is given longer than the app gives the server (25 s). */
const THERE_WITHIN_MS = 4_000
const BUSY_WITHIN_MS = 15_000
const READ_WITHIN_MS = 30_000

type AppAnswer<T> = { state: 'answered'; value: T } | { state: 'signed-out' | 'too-old' } | { state: 'closed'; error: unknown }

export class SlatesAccount {
  private from: 'app' | 'key' | null = null

  /** `inProject`: the call is made by the app, so only the app's account may price it and a key never stands in while it is signed out or closed. */
  constructor(private readonly clients: Clients, private readonly inProject = false) {}

  /** For the served brain's cache (skills/served.ts): the key that answered, null when the app did, undefined before any answer. */
  get credentialKey(): string | null | undefined {
    return this.from === 'app' ? null : this.from === 'key' ? this.clients.cloud().credentialKey : undefined
  }

  private get thereWithin(): number {
    return this.inProject ? BUSY_WITHIN_MS : THERE_WITHIN_MS
  }

  /** Whether the last answer was the cloud key's account, not the one signed in to the app. */
  get answeredByKey(): boolean {
    return this.from === 'key'
  }

  /** True when the app is too old to be asked, so a desktop quote is the best price there is. */
  async appIsTooOld(): Promise<boolean> {
    return !(await this.clients.desktop().hasCapability('account-read', this.thereWithin))
  }

  /** Which account is signed in to the app, as the mark a quote carries (operations/approved-account.ts). Undefined for an app
   *  too old to be asked, null when it could not find out. Throws when it is closed or signed out. */
  async signedIn(): Promise<string | null | undefined> {
    const desktop = this.clients.desktop()
    try {
      if (!(await desktop.hasCapability('approved-account', this.thereWithin))) return undefined
      const { signedIn, account } = await desktop.get<{ signedIn: boolean; account?: string | null }>('/agent/account/read', undefined, undefined, READ_WITHIN_MS)
      if (!signedIn) throw new NoSlatesAccountError(SIGN_IN)
      return account ?? null
    } catch (error) {
      throw error instanceof DesktopTimeoutError ? new DesktopTimeoutError(NOT_ANSWERING) : error
    }
  }

  /** GET one of the server's account reads, by its slates-api path. */
  async get<T>(path: string): Promise<T> {
    const app = await this.askApp<T>(path)
    if (app.state === 'answered') return app.value
    if (this.inProject && app.state === 'closed') throw app.error
    if (this.inProject && app.state === 'signed-out') throw new NoSlatesAccountError(SIGN_IN)
    try {
      const cloud = this.clients.cloud()
      this.from = 'key'
      return await cloud.get<T>(path)
    } catch (error) {
      const { code, status } = error as { code?: string; status?: number }
      if (app.state === 'closed' || (code !== 'CLOUD_TOKEN_MISSING' && status !== 401)) throw error
      throw new NoSlatesAccountError(app.state === 'signed-out' ? SIGN_IN : UPDATE, status, app.state === 'too-old')
    }
  }

  private async askApp<T>(path: string): Promise<AppAnswer<T>> {
    let desktop: SlatesDesktopClient
    try {
      desktop = this.clients.desktop()
      if (!(await desktop.hasCapability('account-read', this.thereWithin))) return { state: 'too-old' }
    } catch (error) {
      return { state: 'closed', error: error instanceof DesktopTimeoutError ? new DesktopTimeoutError(NOT_ANSWERING) : error }
    }
    try {
      const answer = await desktop.get<{ signedIn: boolean; status?: number; body?: unknown }>('/agent/account/read', { path }, undefined, READ_WITHIN_MS)
      if (!answer.signedIn) return { state: 'signed-out' }
      if (answer.status !== 200) {
        const said = (answer.body as { error?: unknown } | null)?.error
        throw new SlatesCloudHttpError(`slates-api ${path} failed (${answer.status})${typeof said === 'string' ? `: ${said}` : ''}`, answer.status ?? 0)
      }
      this.from = 'app'
      return { state: 'answered', value: answer.body as T }
    } catch (error) {
      if (isDesktopDown(error)) return { state: 'closed', error }
      if (error instanceof DesktopTimeoutError) return { state: 'closed', error: new DesktopTimeoutError(NOT_ANSWERING) }
      throw error
    }
  }
}

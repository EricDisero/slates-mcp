import { isDesktopDown } from '../auth.js'
import { SlatesCloudHttpError, type SlatesCloudClient } from './cloud.js'
import type { SlatesDesktopClient } from './desktop.js'

// Which Slates account an agent on this computer asks, and pays with. Work in a project is made by the app and paid by
// the account signed in there, so its prices, balance and guides are read through the app (`GET /agent/account/read`,
// capability 'account-read'): every agent here shares that one sign-in, the session token stays in the app, and a
// missing or ended cloud key stops nothing. The key answers when the app cannot, and pays only for headless work.

type Clients = { desktop: () => SlatesDesktopClient; cloud: () => SlatesCloudClient }

/** No account to ask: signed out of the app and no key, or an app too old to be asked. `status` is 401 when a key was refused. */
export class NoSlatesAccountError extends Error {
  code = 'CLOUD_TOKEN_MISSING'
  constructor(message: string, readonly status?: number) { super(message) }
}

const SIGN_IN = 'The Slates app is open but signed out. Sign in to the app, then try again. Nothing was sent or charged.'
const UPDATE =
  'This version of the Slates app cannot read an agent the prices and balance of the account signed in to it. Update Slates (Settings → About → Check for updates) and try again, ' +
  'or authorize this computer in Settings → AI tools with Email authorization link. Nothing was sent or charged.'

type AppAnswer<T> = { state: 'answered'; value: T } | { state: 'signed-out' | 'too-old' } | { state: 'closed'; error: unknown }

export class SlatesAccount {
  private from: 'app' | 'key' | null = null

  /** `inProject`: the call is made by the app, so only the app's account may price it and a key never stands in while it is signed out or closed. */
  constructor(private readonly clients: Clients, private readonly inProject = false) {}

  /** For the served brain's cache (skills/served.ts): the key that answered, null when the app did, undefined before any answer. */
  get credentialKey(): string | null | undefined {
    return this.from === 'app' ? null : this.from === 'key' ? this.clients.cloud().credentialKey : undefined
  }

  /** True when the app is too old to be asked, so a desktop quote is the best price there is. */
  async appIsTooOld(): Promise<boolean> {
    return !(await this.clients.desktop().hasCapability('account-read'))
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
      throw new NoSlatesAccountError(app.state === 'signed-out' ? SIGN_IN : UPDATE, status)
    }
  }

  private async askApp<T>(path: string): Promise<AppAnswer<T>> {
    let desktop: SlatesDesktopClient
    try {
      desktop = this.clients.desktop()
      if (!(await desktop.hasCapability('account-read'))) return { state: 'too-old' }
    } catch (error) {
      return { state: 'closed', error }
    }
    try {
      const answer = await desktop.get<{ signedIn: boolean; status?: number; body?: unknown }>('/agent/account/read', { path })
      if (!answer.signedIn) return { state: 'signed-out' }
      if (answer.status !== 200) {
        const said = (answer.body as { error?: unknown } | null)?.error
        throw new SlatesCloudHttpError(`slates-api ${path} failed (${answer.status})${typeof said === 'string' ? `: ${said}` : ''}`, answer.status ?? 0)
      }
      this.from = 'app'
      return { state: 'answered', value: answer.body as T }
    } catch (error) {
      if (isDesktopDown(error)) return { state: 'closed', error }
      throw error
    }
  }
}

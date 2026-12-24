import { readConnection, SlatesDesktopClient } from '@slatesvideo/shared'
import { readAccount } from './account.js'

export async function runStatus(): Promise<void> {
  const c = readConnection()
  console.log('=== Slates connection status ===')
  console.log(`Cloud key:         ${c.cloud.token ? 'present' : 'none (needed only to work without the app: `slates login`)'}`)
  console.log(
    `Desktop server:    ${
      c.desktop.enabled
        ? `enabled on 127.0.0.1:${c.desktop.port}`
        : c.desktop.signedOut ? 'closed because Slates is signed out: open Slates and sign in' : 'disabled — open Slates → Settings → AI tools'
    }`
  )

  if (c.cloud.token || c.desktop.enabled) {
    try {
      const { me, credits, via } = await readAccount()
      console.log(`\nAccount:           ${me.user.email} (${via})`)
      console.log(`License:           ${me.user.license_status}`)
      console.log(`Tier:              ${me.user.tier}`)
      console.log(`Credit balance:    ${credits.toLocaleString('en-US')} credits`)
      console.log(`Scopes:            ${me.scopes.join(', ')}`)
    } catch (err) {
      console.warn(`\nAccount check failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  if (c.desktop.enabled && c.desktop.port && c.desktop.token) {
    try {
      const desktop = new SlatesDesktopClient()
      const h = await desktop.healthz()
      console.log(`\nDesktop reachable: ${h.ok ? 'yes' : 'no'}`)
    } catch (err) {
      console.warn(`Desktop reachable: no (${err instanceof Error ? err.message : err})`)
    }
  }
}

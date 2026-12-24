import { readConnection } from '@slatesvideo/shared'
import { runMcp } from './mcp.js'
import { runInstallSkills, type SkillClient } from './install-skills.js'

interface SetupOptions {
  global?: boolean
  skipSkills?: boolean
  client?: SkillClient
}

// `slates setup` — the one-command onboarding. Does the three setup steps in
// order so a user (or an agent following a single instruction) can go from
// "nothing" to "connected":
//   1. Detect MCP clients, write Claude Desktop/Cursor configs, and print the
//      supported setup commands for Codex and Claude Code.
//   2. Install the same bundled skills for Claude Code and Codex.
//   3. Point at the account-connect step (magic link — interactive, so it
//      happens in the Slates desktop app or via `slates login`, not here).
//
// Config writes and skill installation run automatically; terminal setup and
// account sign-in remain visible instructions.
export function runSetup(opts: SetupOptions): void {
  console.log('Slates setup — getting you connected.')

  // 1. MCP client config — always write in the one-command flow (that's the point).
  console.log('\n① Configuring MCP clients')
  runMcp({ write: true })

  // 2. Agent skills.
  if (opts.skipSkills) {
    console.log('\n② Skills — skipped (--skip-skills). Run `slates install-skills` when ready.')
  } else {
    console.log('\n② Installing agent skills')
    runInstallSkills({ global: !!opts.global, client: opts.client })
  }

  // 3. Account connection — interactive (magic link), so guide rather than block.
  console.log('\n③ Connect your Slates account')
  const conn = readConnection()
  const hasCloud = !!conn.cloud?.token
  const hasDesktop = !!conn.desktop?.token
  if (hasDesktop) {
    console.log('  ✓ Connected to the Slates app. Stay signed in there and every agent on this computer works through it.')
  } else {
    if (hasCloud) console.log('  Only a cloud key is here, which works without the app. For work in your projects, connect the app:')
    console.log('  Open Slates desktop → Settings → AI tools → enter your email → Email authorization link,')
    console.log('  then click the link in your email. (To work without the app, run `slates login`.)')
    console.log('  That one step starts the local server the tools talk to. Work in your projects uses the account signed in to the app.')
  }

  console.log('\nDone. Restart your AI tool to load Slates, then verify with: slates status')
}

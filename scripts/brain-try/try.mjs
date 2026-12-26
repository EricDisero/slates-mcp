#!/usr/bin/env node
// One user's ask, answered once by Claude Sonnet with the working brain, against a stand-in app. It prints the guides the
// session opened, its calls and its reply, for the person who wrote the guide to read. It scores nothing and gates nothing.
//
//   npm run brain:try -- "Put word by word captions on my ad"
//
// For the change that reading the guide cannot settle. MAX_ASKS a brain is all there is, and there is no list to run: a
// batch once took a week of a plan's usage to say what one reading said (second-brain context/decisions-log.md).
//
// The session is `--restricted --tools ToolSearch` (no shell, file or web tools; no settings, hooks or CLAUDE.md) on the
// signed-in Claude plan, with this checkout's MCP server alone, a throwaway HOME and an empty folder. Reads are allowed,
// writes are refused, and every billable tool and the Blender bridge (it reaches a real Blender) are removed.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brainHash, unbuiltSkills } from '../brain-eval/brain-hash.mjs'
import { brainDir } from '../brain-source.mjs'
import { fetchPriceList, startFixture } from './fixture.mjs'
import { armHome, realCloudToken } from './home.mjs'
import { runClaude } from './lib.mjs'

const MAX_ASKS = 3
const TIMEOUT_MS = 10 * 60_000
const root = resolve(import.meta.dirname, '..', '..')
const stop = (why) => {
  console.error(`✗ brain:try: ${why}`)
  process.exit(1)
}

const asks = process.argv.slice(2)
const ask = asks[0]?.trim()
if (asks.length !== 1 || !ask || ask.startsWith('-')) stop('one ask in quotes: npm run brain:try -- "<what a user would type>"')
const serverPath = join(root, 'packages', 'mcp', 'dist', 'server.js')
if (!existsSync(serverPath)) stop('no build here; npm run build -w packages/shared && npm run build -w packages/mcp')
const brain = brainDir()
const stale = await unbuiltSkills(root, { brain })
if (stale.length) stop(`the build is older than ${stale.join(', ')}; npm run build -w packages/shared`)

// Counted per brain, in the git folder every worktree shares.
const hash = await brainHash(root, { brain })
const tally = resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim(), 'brain-try.json')
const used = existsSync(tally) ? JSON.parse(readFileSync(tally, 'utf8')) : {}
const before = used[hash] ?? 0
if (before >= MAX_ASKS) stop(`brain ${hash} has had its ${MAX_ASKS} asks. Read the guide, change it for a reason, or approve it.`)

const { toolDefinitions, ALL_OPERATIONS } = await import(pathToFileURL(join(root, 'packages', 'shared', 'dist', 'index.js')).href)
const tools = toolDefinitions(ALL_OPERATIONS, { surface: 'mcp' })
const blender = tools.map((t) => t.name).filter((name) => name.startsWith('slates_blender_'))
const removed = [...ALL_OPERATIONS.filter((op) => op.billable).map((op) => op.id), ...blender]
// slates_load_tools only searches the catalog; its hint is not read-only because it changes the desktop's loaded set.
const allowed = [...tools.filter((t) => t.annotations?.readOnlyHint && !blender.includes(t.name)).map((t) => t.name), 'slates_load_tools',
  // The fixture's own recorder answers these two: nothing is recorded.
  'slates_start_recording', 'slates_control_recording']
const named = (list) => list.map((name) => `mcp__slates__${name}`).join(',')

let ran
const fixture = await startFixture({ desktopDir: resolve(process.env.SLATES_DESKTOP_DIR ?? join(root, '..', 'slate')), priceList: await fetchPriceList(realCloudToken()), brain })
const base = mkdtempSync(join(tmpdir(), 'slates-brain-try-'))
try {
  const cwd = join(base, 'work')
  mkdirSync(cwd)
  const config = join(base, 'mcp.json')
  writeFileSync(config, JSON.stringify({ mcpServers: { slates: { command: process.execPath, args: [serverPath], env: armHome(join(base, 'home'), fixture.port) } } }))
  writeFileSync(tally, JSON.stringify({ ...used, [hash]: before + 1 }))
  console.log(`brain ${hash}, ask ${before + 1} of ${MAX_ASKS}: ${ask}\n`)
  ran = await runClaude([
    '-p', '--model', 'sonnet', '--restricted', '--tools', 'ToolSearch', '--strict-mcp-config', '--mcp-config', config,
    '--permission-mode', 'dontAsk', '--allowedTools', `ToolSearch,${named(allowed)}`, '--disallowedTools', named(removed),
    // The session quotes the private guides: no copy of it is kept.
    '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
  ], { prompt: ask, cwd, timeoutMs: TIMEOUT_MS })
} finally {
  await fixture.close()
  rmSync(base, { recursive: true, force: true, maxRetries: 3 })
}

const events = ran.stdout.split('\n').flatMap((line) => { try { return [JSON.parse(line)] } catch { return [] } })
const calls = events.filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? []).filter((block) => block.type === 'tool_use')
const guides = calls.filter((c) => c.name.endsWith('slates_get_prompting_guide')).map((c) => c.input?.topic ?? '?')
const result = events.findLast((e) => e.type === 'result')
console.log(`GUIDES  ${guides.join(', ') || 'none'}\nCALLS`)
for (const { name, input } of calls) console.log(`  ${name.replace('mcp__slates__', '')} ${JSON.stringify(input).slice(0, 200)}`)
console.log(`\nREPLY\n${result?.result ?? `none: ${ran.error ?? (ran.stderr.slice(-500) || `exit ${ran.code}`)}`}`)
const u = result?.usage ?? {}
const read = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
console.log(`\nTOKENS  ${(read + (u.output_tokens ?? 0)).toLocaleString('en-US')} new (${read.toLocaleString('en-US')} read, ${(u.output_tokens ?? 0).toLocaleString('en-US')} written), ${(u.cache_read_input_tokens ?? 0).toLocaleString('en-US')} reread from cache`)
if (!result || result.is_error) process.exitCode = 1

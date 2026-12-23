// The Antigravity runner of the behaviour A/B: one headless `agy -p` session on the signed-in Google plan, beside
// run.mjs's Claude Code one, giving the same trace. Customers run Slates on Gemini through Antigravity.
//
// HOME is the run's throwaway folder, so the user's own Antigravity settings, MCP list, skills and memory are neither
// read nor written; the sign-in comes from the system's credential store. A pre-tool hook (agy-gate.mjs) refuses every
// tool but the arm's read-only Slates ones; the settings refuse the same again, since Antigravity runs a tool whose
// hook breaks; a session where one ran anyway is thrown out (`leaked`). The brief is sent once the Slates tools are
// loaded: sent earlier, a session planned from web searches with no Slates tool in sight (2026-12-23). Billable tools and the Blender bridge are switched off in the MCP config.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decide } from './agy-gate.mjs'
import { runClaude, START_ENV } from './lib.mjs'

/** What Slates Director starts on for an Antigravity customer who never picked a model: `gemini-4-neon` at `high`, the
 *  current values of a fresh private session (slate src/main/studio-agent/hosts/antigravity.ts, read 2026-12-23). */
export const DIRECTOR_GEMINI = 'gemini-4-neon-high'
export const isGemini = (model) => model.startsWith('gemini-')

const KEEP = new Set(['PATH', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'USER', 'LOGNAME', 'USERNAME', 'LANG', 'LC_ALL', 'TERM', 'SHELL'])
const quoted = (path) => `"${path.replaceAll('\\', '/')}"`

export const AGY_BIN = process.env.AGY_BIN || 'agy'

/** The environment a session runs with: `home` for its own, and no key or setting of ours. */
function agyEnv(home) {
  const env = Object.fromEntries(Object.entries(START_ENV).filter(([k]) => KEEP.has(k.toUpperCase())))
  return { ...env, HOME: home, USERPROFILE: home, GEMINI_HOME: join(home, '.gemini'), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
}

/** Write the private profile under `home`; returns the environment the session runs with and its gate's rules. */
export function agyHome(home, name, server, tools) {
  const profile = join(home, '.gemini')
  const folder = join(profile, 'antigravity-cli')
  const write = (path, value) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, JSON.stringify(value, null, 2)); return path }
  const denied = tools.all.filter((t) => !tools.allowed.includes(t)).map((t) => `mcp(${name}/${t})`)
  write(join(folder, 'settings.json'), {
    toolPermission: 'proceed-in-sandbox',
    permissions: { allow: tools.allowed.map((t) => `mcp(${name}/${t})`), deny: ['write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', ...denied] },
  })
  write(join(profile, 'config', 'mcp_config.json'), { mcpServers: { [name]: { ...server, disabledTools: tools.removed } } })
  const gate = { server: name, allowed: tools.allowed, folder }
  const command = `${quoted(process.execPath)} ${quoted(join(import.meta.dirname, 'agy-gate.mjs'))} ${quoted(write(join(home, 'gate.json'), gate))}`
  write(join(profile, 'config', 'hooks.json'), { gate: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: 60 }] }] } })
  return { gate, env: agyEnv(home) }
}

/** One short Antigravity command in a throwaway home; its output, or null when it failed or took over a minute. */
async function agyOnce(args) {
  const home = mkdtempSync(join(tmpdir(), 'slates-agy-ask-'))
  try {
    const { code, stdout } = await runClaude(args, { prompt: '', cwd: home, timeoutMs: 60_000, bin: AGY_BIN, env: agyEnv(home) })
    return code === 0 ? stdout : null
  } finally {
    try { rmSync(home, { recursive: true, force: true, maxRetries: 3 }) } catch {}
  }
}

/** What `agy usage --json` says is left of the Google plan, 0 to 1 each, or null when it does not say. */
export function agyLeft(usageJson) {
  try {
    const buckets = JSON.parse(usageJson).command.data.groups.flatMap((g) => g.buckets)
    const left = (id) => buckets.find((b) => b.id === id)?.remaining_fraction
    const [week, fiveHour] = [left('gemini-weekly'), left('gemini-5h')]
    return Number.isFinite(week) && Number.isFinite(fiveHour) ? { week, fiveHour } : null
  } catch { return null }
}

/** Why a batch should not start another session, or null. An unreadable plan counts as a reason. */
export function agyPause(left, { weekFloor, fiveHourFloor }) {
  if (!left) return "the Google plan's usage could not be read"
  const low = [['week', left.week, weekFloor], ['five-hour limit', left.fiveHour, fiveHourFloor]].find(([, has, floor]) => has <= floor)
  return low ? `${(low[1] * 100).toFixed(1)}% of the Google ${low[0]} is left, and the batch stops at ${low[2] * 100}%` : null
}

/** agyPause on the plan as it stands now, asking twice before it gives up on an answer. */
export async function agyPlanPause(floors) {
  const read = async () => agyLeft(await agyOnce(['usage', '--json']))
  return agyPause((await read()) ?? (await read()), floors)
}

/** How many of `asks` one-word questions the model answers, four at a time. */
export async function agyHealth(model, asks) {
  let started = 0, answered = 0
  const worker = async () => {
    while (started++ < asks) if (/ready/i.test((await agyOnce(['--no-server', '--model', model, '-p', 'Reply with the word ready.'])) ?? '')) answered++
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  return answered
}

export const agyArgs = (model) => ['--no-server', '--disable-slash-commands', '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json', '-p', '']
export const agyPrompt = (prompt) => JSON.stringify({ event: 'user', message: { role: 'user', content: prompt } }) + '\n'

const jsonLines = (text) => text.split('\n').flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : [] } catch { return [] } })
const listedIn = (log) => jsonLines(existsSync(log) ? readFileSync(log, 'utf8') : '').findLast((x) => x.listed != null)?.listed ?? 0

/** Whether the server listed its tools and Antigravity wrote down every one the arm leaves on (it writes a file each). */
export function agyReady(home, name, log, tools) {
  const dir = join(home, '.gemini', 'antigravity-cli', 'mcp', name)
  if (!listedIn(log) || !existsSync(dir)) return false
  const files = new Set(readdirSync(dir))
  return tools.allowed.every((t) => files.has(`${t}.json`))
}

/** The MCP server entry: the arm's server behind the relay that logs each answer. */
export const relayed = (log, { command, args, env }) => ({ command, args: [join(import.meta.dirname, 'agy-relay.mjs'), log, ...args], env })

/** A call's arguments as Antigravity's stream prints them: it cuts a long string at 512 characters. */
const asStreamed = (args) => JSON.stringify(args, (_, v) => (typeof v === 'string' && v.length > 512 ? v.slice(0, 512) : v))

/** As Claude Code shows an answer to the model: the structured one when there is one, else its text. */
const answerText = (result) => (result?.structuredContent
  ? JSON.stringify(result.structuredContent)
  : (result?.content ?? []).map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n') || result?.message || '')

/**
 * Antigravity's stream-json and the relay's log to run.mjs's trace. `resultEvent(id, error, text)` is run.mjs's.
 * Slates calls and their answers are `events`; `ownCalls` lists what else it tried (its reads of its tool files and
 * long answers, and anything the gate refused).
 */
export function agyTrace(stdout, relayLog, { server, prefix, resultEvent, gate }) {
  const logged = jsonLines(relayLog)
  const answers = logged.filter((x) => x.name)
  const listed = logged.findLast((x) => x.listed != null)?.listed ?? 0
  const events = [], denials = [], ownCalls = [], leaked = []
  let init = null, result = null, turns = 0, said = ''
  for (const ev of jsonLines(stdout)) {
    if (ev.event === 'init') init = { model: ev.init.model, tools: ev.init.tools?.length ?? 0, mcp_servers: [{ name: server, status: listed ? 'connected' : 'failed' }] }
    if (ev.event === 'result') result = ev.result
    const step = ev.event === 'step_update' ? ev.step_update : null
    if (step?.step_type === 'agent_response') {
      said += step.text_delta ?? ''
      if (step.state === 'ACTIVE') continue
      turns++
      if (said.trim()) events.push({ kind: 'text', text: said })
      said = ''
    }
    if (!step?.tool_name || step.state === 'ACTIVE') continue
    const input = step.tool_info?.parameters ?? {}
    if (step.state === 'DONE' && decide({ name: step.tool_name, args: input }, gate).decision === 'deny') leaked.push(step.tool_name)
    const failure = step.state === 'DONE' ? null : step.tool_info?.error?.message ?? step.state
    if (step.tool_name !== 'call_mcp_tool' || input.ServerName !== server) {
      ownCalls.push({ name: step.tool_name, input, error: failure ?? undefined })
      continue
    }
    const name = prefix(input.ToolName), id = `step-${step.step_index}`
    const at = answers.findIndex((x) => x.name === input.ToolName && asStreamed(x.input) === asStreamed(input.Arguments ?? {}))
    const answer = at < 0 ? null : answers.splice(at, 1)[0]
    const args = answer?.input ?? input.Arguments ?? {}
    events.push({ kind: 'call', id, name, input: args })
    if (!answer && /denied/i.test(failure ?? '')) denials.push({ name, input: args })
    events.push(answer ? resultEvent(id, answer.error, answerText(answer.result)) : resultEvent(id, true, failure ?? 'no answer reached the relay'))
  }
  const last = events.findLast((e) => e.kind !== 'result')
  const reply = last?.kind === 'text' ? last.text : null
  const u = result?.usage
  return {
    init,
    events,
    ownCalls,
    leaked: leaked.length ? leaked : undefined,
    reply,
    usage: u ? { input_tokens: u.input_tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: u.cache_read_tokens, output_tokens: u.output_tokens } : null,
    turns: result ? turns : null,
    durationMs: result ? Math.round(result.duration_seconds * 1000) : null,
    denials,
    // A tool Antigravity had to ask the user about ends a headless session with no reply.
    isError: result?.status !== 'SUCCESS' || !reply || leaked.length > 0,
  }
}

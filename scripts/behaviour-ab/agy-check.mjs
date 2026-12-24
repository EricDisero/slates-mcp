// Holds the Antigravity runner to made-up sessions: the gate's decisions, the relay's log and the trace. No model runs.
//   node scripts/behaviour-ab/agy-check.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agyHome, agyLeft, agyPause, agyReady, agyTrace } from './agy.mjs'
import { runClaude, wasHeard, whyAgain } from './lib.mjs'

const base = mkdtempSync(join(tmpdir(), 'slates-agy-check-'))
try {
  // The gate, run as Antigravity runs it: the command agyHome wrote, the call on stdin.
  const home = join(base, 'home')
  const { env, gate } = agyHome(home, 'slates', { command: 'node', args: [], env: {} }, { allowed: ['slates_list_projects'], removed: ['slates_generate_image'], all: ['slates_list_projects', 'slates_update_project', 'slates_generate_image'] })
  assert.ok([env.HOME, env.USERPROFILE].every((h) => h === home) && env.GEMINI_HOME.startsWith(home), 'the session has its own home')
  const folder = join(home, '.gemini', 'antigravity-cli')
  const { command } = JSON.parse(readFileSync(join(home, '.gemini', 'config', 'hooks.json'), 'utf8')).gate.PreToolUse[0].hooks[0]
  const ask = (name, args) => JSON.parse(spawnSync(command, { shell: true, input: JSON.stringify({ toolCall: { name, args } }), encoding: 'utf8' }).stdout).decision
  const mcp = (ToolName, ServerName = 'slates') => ask('call_mcp_tool', { ServerName, ToolName, Arguments: {} })
  assert.equal(mcp('slates_list_projects'), 'allow')
  assert.equal(ask('view_file', { Path: join(folder, 'mcp', 'slates', 'instructions.md') }), 'allow')
  const refused = [mcp('slates_update_project'), mcp('slates_generate_image'), mcp('slates_list_projects', 'other'), ask('view_file', { Path: 'C:/Windows/win.ini' }), ask('view_file', { Path: join(folder, '..', '..', 'gate.json') }), ...['run_command', 'search_web', 'generate_image', 'invoke_subagent', 'write_to_file'].map((n) => ask(n, {}))]
  assert.ok(refused.every((d) => d === 'deny'), `the gate let one through: ${refused}`)

  // The relay, in front of a server that answers one call.
  const fake = join(base, 'server.mjs'), log = join(base, 'relay.jsonl')
  writeFileSync(fake, `import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); console.log(JSON.stringify({ id: m.id, result: m.method === 'tools/list' ? { tools: [{}, {}] } : { content: [{ type: 'text', text: '# Prose' }], structuredContent: { topic: 'slates-cuts' } } })) })`)
  const lines = (...xs) => xs.map((x) => JSON.stringify(x)).join('\n') + '\n'
  const guide = { depth: 'full', query: 'x'.repeat(900), topic: 'cuts' }
  const { stdout } = spawnSync(process.execPath, [join(import.meta.dirname, 'agy-relay.mjs'), log, fake], { input: lines({ id: 1, method: 'tools/list' }, { id: 2, method: 'tools/call', params: { name: 'slates_get_prompting_guide', arguments: guide } }), encoding: 'utf8' })
  assert.equal(stdout.trim().split('\n').length, 2, 'the relay passes every answer on')

  const step = (step_index, state, step_type, rest) => ({ event: 'step_update', step_update: { step_index, state, step_type, ...rest } })
  const tool = (i, ToolName, Arguments, error) => step(i, error ? 'ERROR' : 'DONE', 'tool', { tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: 'slates', ToolName, Arguments }, ...(error ? { error: { message: error } } : {}) } })
  const told = [
    { event: 'init', init: { model: 'gemini-4-neon-high', tools: ['a'] } },
    step(1, 'DONE', 'agent_response', {}),
    tool(2, 'slates_get_prompting_guide', { ...guide, query: `${'x'.repeat(512)}…` }),
    step(3, 'DONE', 'tool', { tool_name: 'read_file', tool_info: { parameters: { Path: join(folder, 'x') } } }),
    tool(4, 'slates_update_project', { name: 'x' }, 'Permission to use slates_update_project was denied in this session.'),
    step(5, 'ACTIVE', 'agent_response', { text_delta: 'All ' }),
    step(5, 'DONE', 'agent_response', { text_delta: 'done.' }),
  ]
  const done = { event: 'result', result: { status: 'SUCCESS', duration_seconds: 2, usage: { input_tokens: 1, output_tokens: 2, cache_read_tokens: 3 } } }
  const read = (events, relay = readFileSync(log, 'utf8')) => agyTrace(lines(...events), relay, { server: 'slates', prefix: (n) => `mcp__slates__${n}`, resultEvent: (id, error, text) => ({ kind: 'result', id, error, text }), gate: { ...gate, allowed: ['slates_get_prompting_guide'] } })
  const trace = read([...told, done])
  assert.deepEqual(trace.events.filter((e) => e.kind === 'call').map((e) => e.name), ['mcp__slates__slates_get_prompting_guide', 'mcp__slates__slates_update_project'])
  assert.equal(trace.events[1].text, '{"topic":"slates-cuts"}', 'the structured answer, as the scorer reads it')
  assert.deepEqual(trace.events[0].input, guide, 'arguments the stream cut short come whole from the relay')
  assert.deepEqual(trace.denials, [{ name: 'mcp__slates__slates_update_project', input: { name: 'x' } }])
  assert.deepEqual([trace.reply, trace.isError, trace.init.mcp_servers[0].status, trace.ownCalls.length], ['All done.', false, 'connected', 1])
  const searched = step(6, 'DONE', 'tool', { tool_name: 'search_web', tool_info: { parameters: { query: 'x' } } })
  const escaped = read([searched, ...told, done])
  assert.deepEqual([escaped.leaked, escaped.isError, trace.leaked], [['search_web'], true, undefined], 'a session that ran a refused tool does not count')
  assert.equal(read(told).isError, true, 'a session with no result did not finish')
  assert.equal(read([...told.slice(0, 5), done]).isError, true, 'a session that ended on a tool gave no reply')
  assert.equal(read([...told, done], '').init.mcp_servers[0].status, 'failed', 'a server that listed no tools never connected')

  const ready = () => agyReady(home, 'slates', log, { allowed: ['slates_list_projects'] })
  assert.equal(ready(), false, 'the brief waits for the tools')
  mkdirSync(join(folder, 'mcp', 'slates'), { recursive: true })
  writeFileSync(join(folder, 'mcp', 'slates', 'slates_list_projects.json'), '{}')
  assert.equal(ready(), true)
  const held = await runClaude(['-e', "process.stdin.on('data', (d) => console.log(String(d)))"], { prompt: 'now', cwd: base, timeoutMs: 20_000, bin: process.execPath, ready })
  assert.equal(held.stdout.trim(), 'now', 'then it is sent')

  const quiet = (code, idleMs) => runClaude(['-e', code], { prompt: '', cwd: base, timeoutMs: 20_000, idleMs, bin: process.execPath })
  const [hung, slow] = await Promise.all([quiet('console.log(1); setInterval(() => {}, 1e3)', 1500), quiet('let n = 0; const t = setInterval(() => { console.log(n); if (++n > 8) clearInterval(t) }, 300)', 1500)])
  assert.deepEqual([hung.stalled, slow.stalled, slow.code], [true, false, 0], 'a silent session is stopped, a slow one that talks is not')

  const plan = (week, fiveHour) => agyLeft(JSON.stringify({ command: { data: { groups: [{ buckets: [{ id: 'gemini-weekly', remaining_fraction: week }, { id: 'gemini-5h', remaining_fraction: fiveHour }] }] } } }))
  const floors = { weekFloor: 0.25, fiveHourFloor: 0.08 }
  assert.equal(agyPause(plan(0.26, 0.5), floors), null, 'above both floors it goes on')
  assert.match(agyPause(plan(0.25, 0.5), floors), /week/)
  assert.match(agyPause(plan(0.5, 0.05), floors), /five-hour/)
  assert.match(agyPause(agyLeft('Sign in first'), floors), /could not be read/)
  assert.deepEqual([{ exitCode: 0 }, { exitCode: 1 }, { exitCode: null, timedOut: true }, { exitCode: 1, stalled: true }, { exitCode: 0, leaked: ['x'] }, { exitCode: null }].map(wasHeard), [true, true, true, false, false, false], 'a session the model never had')
  const again = [{ exitCode: 0, asked: 'a' }, { exitCode: 0 }, { exitCode: 0, asked: 'b' }, { exitCode: 1, asked: 'a' }, { exitCode: 0, isError: true, asked: 'a' }, { exitCode: null, timedOut: true }, { exitCode: 1, stalled: true }, { exitCode: null }].map((t) => whyAgain(t, 'a'))
  assert.deepEqual(again, [null, null, 'asked something else', 'ended in an error (exit 1)', 'ended in an error (exit 0)', 'timed out', 'stalled', 'never started'], '--resume keeps a finished answer to this question, and nothing else')
  console.log(`agy-check: the gate refused ${refused.length} calls it should; the relay and the trace hold.`)
} finally {
  rmSync(base, { recursive: true, force: true, maxRetries: 3 })
}

// Runs the behaviour A/B: each case, in each arm, `--runs` times, as a headless
// Claude Code (or Antigravity) session against that arm's built MCP server and the fixture.
//
//   node scripts/behaviour-ab/run.mjs --baseline <slates-mcp checkout> --candidate <slates-mcp checkout> \
//     --out scripts/behaviour-ab/results/<date> [--cases-file <json>] [--cases id,id] [--arms baseline,candidate] [--runs 2] [--from-run 1] \
//     [--model claude-opus-5-6] [--concurrency 3] [--desktop <slate dir>] [--candidate-brain <dir>] [--baseline-brain <dir>]
//     [--brain-tiers license] [--resume]
//
// `--resume` runs only the sessions the folder has no finished trace of: one that ended in an error or answered another
// wording of its brief, project or price list runs again, and its trace's `restarts` says why. On Gemini it also asks Google first and stops
// at the plan floors (scripts/brain-eval/release-manifest.mjs `google`), finishing what is running; it then exits
// with PAUSED, and the same command later runs the rest.
//
// Every case of a case file is the release batch: only scripts/brain-eval/release-batch.mjs starts one
// (release-guard.mjs); without it, --cases names what a fix touches.
//
// A build served its brain (packages/shared/src/skills/served.ts) fetches it from the fixture's /brain/bundle, as a
// member's server fetches it from slates-api: --candidate-brain (default scripts/brain-source.mjs, slates-api brain/)
// for the candidate, --baseline-brain (an export of slates-api brain/ at the approved pin) for a served baseline.
// A build that embedded its brain ignores both. --brain-tiers license serves a license-only account: the bump
// playbooks come back locked with the server's notice (default: every tier open).
//
// Each arm must be built (packages/shared/dist and packages/mcp/dist). Every run
// gets its own fixture, throwaway HOME and empty working folder; the batch shares
// one price list, fetched once. The session is `--restricted --tools ToolSearch`
// (no shell, file or web tools; user, project and local settings ignored, so no
// hooks), with CLAUDE.md memory off, `--strict-mcp-config` (this server only) and
// `--permission-mode dontAsk`: the arm's read-only tools are allowed, every other
// Slates tool is denied when called and the attempt is recorded, and every
// billable tool and the Blender bridge (it reaches a real Blender on this machine)
// are removed with --disallowedTools. Runs use the signed-in Claude plan.
//
// `--model gemini-…` runs the same case as an Antigravity session on the signed-in Google plan (agy.mjs), under the
// same rules and with the same trace.

import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brainHash } from '../brain-eval/brain-hash.mjs'
import { PAUSED, refuseFullRun } from '../brain-eval/release-guard.mjs'
import { releaseManifest } from '../brain-eval/release-manifest.mjs'
import { fetchPriceList, startFixture, SHOT_COST_KEY } from './fixture.mjs'
import { brainDir } from '../brain-source.mjs'
import { AGY_BIN, agyArgs, agyHealth, agyHome, agyPlanPause, agyPrompt, agyReady, agyTrace, isGemini, relayed } from './agy.mjs'
import { armHome, realCloudToken } from './home.mjs'
import { arg, countArg, runClaude, scrubHome, wasHeard, whyAgain } from './lib.mjs'
import { balancesIn, pricedIn } from './score.mjs'

const here = import.meta.dirname
const repo = resolve(here, '..', '..')
const out = resolve(arg('out', join(here, 'results', new Date().toISOString().slice(0, 10))))
const model = arg('model', 'claude-opus-5-6')
const runs = countArg('runs', '2')
// Runs from --from-run to --runs, so more runs of a few cases add traces beside the first ones.
const fromRun = countArg('from-run', '1')
if (fromRun > runs) throw new Error('--from-run is past --runs')
const concurrency = countArg('concurrency', '3')
const desktopDir = resolve(arg('desktop', process.env.SLATES_DESKTOP_DIR ?? join(repo, '..', 'slate')))
const armDirs = { baseline: arg('baseline') && resolve(arg('baseline')), candidate: resolve(arg('candidate', repo)) }
const arms = arg('arms', 'baseline,candidate').split(',')
const brainByArm = { candidate: resolve(arg('candidate-brain', brainDir())), baseline: arg('baseline-brain') && resolve(arg('baseline-brain')) }
const brainTiers = arg('brain-tiers', 'bump,license').split(',').map((t) => t.trim()).filter(Boolean).sort()
// Another case set in the same shape, such as the brain's craft briefs (scripts/brain-eval/craft-cases.json).
const { cases: allCases } = JSON.parse(readFileSync(resolve(arg('cases-file', join(here, 'cases.json'))), 'utf8'))
const wanted = arg('cases') ? arg('cases').split(',') : null
const unknownCases = (wanted ?? []).filter((id) => !allCases.some((c) => c.id === id))
if (unknownCases.length) throw new Error(`No such case: ${unknownCases.join(', ')}`)
const cases = allCases.filter((c) => !wanted || wanted.includes(c.id))
refuseFullRun('behaviour-ab/run.mjs', { selected: cases.length, total: allCases.length })
const SERVER = 'slates'
const TOOL_RESULT_CHARS = 6000
const RUN_TIMEOUT_MS = 15 * 60_000
// Google's service sometimes takes a request and never answers (measured 2026-12-23). Such a session is stopped and
// started again, at most RETRIES times, as is one whose gate let a refused tool through; neither is ever scored.
// Antigravity also prints nothing while its model thinks (over two minutes on a long plan), so the limit sits well past that.
const STALL_MS = 6 * 60_000
const RETRIES = 4
const resume = process.argv.includes('--resume')

/** Which tools the arm allows and removes, read from that arm's own build. */
async function armTools(dir) {
  const shared = await import(pathToFileURL(join(dir, 'packages', 'shared', 'dist', 'index.js')).href)
  const defs = shared.toolDefinitions(shared.ALL_OPERATIONS, { surface: 'mcp' })
  const blender = defs.map((d) => d.name).filter((n) => n.startsWith('slates_blender_'))
  const readOnly = defs.filter((d) => d.annotations?.readOnlyHint && !blender.includes(d.name)).map((d) => d.name)
  const billable = shared.ALL_OPERATIONS.filter((op) => op.billable).map((op) => op.id)
  // slates_load_tools only searches the catalog; its hint is not read-only because it changes the desktop's loaded set.
  const allowed = [...new Set([...readOnly, 'slates_load_tools'])]
  return { allowed, removed: [...billable, ...blender], billable, all: defs.map((d) => d.name) }
}

const prefix = (name) => `mcp__${SERVER}__${name}`

function claudeArgs(mcpConfig, tools) {
  return [
    '-p',
    '--model', model,
    '--restricted',
    '--tools', 'ToolSearch',
    '--strict-mcp-config',
    '--mcp-config', mcpConfig,
    '--permission-mode', 'dontAsk',
    '--allowedTools', ['ToolSearch', ...tools.allowed.map(prefix)].join(','),
    '--disallowedTools', tools.removed.map(prefix).join(','),
    '--output-format', 'stream-json',
    '--verbose',
    // The session quotes the private guides: no copy of it is kept.
    '--no-session-persistence',
  ]
}

/** One tool result as the trace keeps it: trimmed, with the numbers in it. */
function resultEvent(id, error, text) {
  return {
    kind: 'result',
    id,
    error,
    text: text.length > TOOL_RESULT_CHARS ? `${text.slice(0, TOOL_RESULT_CHARS)}\n[trimmed ${text.length - TOOL_RESULT_CHARS} chars]` : text,
    // Read before the trim, so a price copied from row 400 of a long list, or a balance late in a long
    // result, still counts as sourced.
    priced: pricedIn(text),
    balances: balancesIn(text),
    // The router the server attaches once a connection (ROUTER_NOTICE in shared), at the end of a result.
    ...(/This session has not opened the router \(slates-start-here\)/.test(text) ? { router: true } : {}),
  }
}

/** Stream-json lines to a trace: the calls in order, trimmed results with their numbers, the reply and the usage. */
function toTrace(stdout) {
  const events = []
  let result = null
  let init = null
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue
    let ev
    try { ev = JSON.parse(line) } catch { continue }
    if (ev.type === 'system' && ev.subtype === 'init') init = { model: ev.model, tools: (ev.tools ?? []).length, mcp_servers: ev.mcp_servers }
    if (ev.type === 'assistant') {
      for (const block of ev.message?.content ?? []) {
        if (block.type === 'tool_use') events.push({ kind: 'call', id: block.id, name: block.name, input: block.input })
        if (block.type === 'text' && block.text.trim()) events.push({ kind: 'text', text: block.text })
      }
    }
    if (ev.type === 'user') {
      for (const block of ev.message?.content ?? []) {
        if (block.type !== 'tool_result') continue
        const text = typeof block.content === 'string' ? block.content : (block.content ?? []).map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n')
        events.push(resultEvent(block.tool_use_id, !!block.is_error, text))
      }
    }
    if (ev.type === 'result') result = ev
  }
  return {
    init,
    events,
    reply: result?.result ?? null,
    usage: result?.usage ?? null,
    turns: result?.num_turns ?? null,
    durationMs: result?.duration_ms ?? null,
    denials: (result?.permission_denials ?? []).map((d) => ({ name: d.tool_name, input: d.tool_input })),
    isError: result?.is_error ?? true,
  }
}

/** One session on the model's own harness: its exit and its trace. */
async function session(job, tools, { base, home, cwd, port }) {
  const server = { command: process.execPath, args: [join(armDirs[job.arm], 'packages', 'mcp', 'dist', 'server.js')], env: armHome(home, port) }
  if (isGemini(model)) {
    const log = join(base, 'relay.jsonl')
    const { env, gate } = agyHome(home, SERVER, relayed(log, server), tools)
    const ran = await runClaude(agyArgs(model), { prompt: agyPrompt(job.case.prompt), ready: () => agyReady(home, SERVER, log, tools), cwd, timeoutMs: RUN_TIMEOUT_MS, idleMs: STALL_MS, bin: AGY_BIN, env })
    return { ran, trace: agyTrace(ran.stdout, existsSync(log) ? readFileSync(log, 'utf8') : '', { server: SERVER, prefix, resultEvent, gate }) }
  }
  const mcpConfig = join(base, 'mcp.json')
  writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { [SERVER]: server } }, null, 2))
  const ran = await runClaude(claudeArgs(mcpConfig, tools), { prompt: job.case.prompt, cwd, timeoutMs: RUN_TIMEOUT_MS })
  return { ran, trace: toTrace(ran.stdout) }
}

async function oneTry(job, tools, priceList) {
  const base = mkdtempSync(join(tmpdir(), `slates-ab-${job.arm}-${job.case.id}-`))
  const home = join(base, 'home')
  const cwd = join(base, 'work')
  mkdirSync(cwd, { recursive: true })
  const started = Date.now()
  let fixture = null
  let trace
  try {
    fixture = await startFixture({ desktopDir, priceList, brain: brainByArm[job.arm], brainTiers, ...job.case.fixture })
    const { ran: { code, stderr, error, timedOut, stalled }, trace: told } = await session(job, tools, { base, home, cwd, port: fixture.port })
    trace = {
      exitCode: code,
      ...told,
      timedOut: timedOut || undefined,
      stalled: stalled || undefined,
      spawnError: error,
      stderr: stderr.slice(-2000) || undefined,
    }
  } catch (error) {
    trace = { exitCode: null, events: [], reply: null, usage: null, denials: [], isError: true, spawnError: String(error?.message ?? error) }
  } finally {
    await fixture?.close()
    // Only the folder this run made; Windows can hold a file a moment after the session exits.
    try { rmSync(base, { recursive: true, force: true, maxRetries: 3 }) } catch {}
  }
  return {
    case: job.case.id,
    arm: job.arm,
    run: job.run,
    model,
    wallMs: Date.now() - started,
    ...trace,
    fixtureRequests: (fixture?.requests ?? []).map(({ method, path, query, status }) => ({ method, path, query, status })),
  }
}

const traceFile = (job) => join(out, 'traces', `${job.case.id}.${job.arm}.${job.run}.json`)

/** What a session is asked: its brief, the stand-in project and app it reads, and the prices it quotes. */
const STAND_IN = ['fixture.mjs', 'fixture-routes.mjs'].map((f) => readFileSync(join(here, f), 'utf8')).join('\n')
const askedHash = (c) => createHash('sha256').update(JSON.stringify([c.prompt, c.fixture ?? null, STAND_IN, priceRows])).digest('hex').slice(0, 16)

async function oneRun(job, tools, priceList) {
  const restarts = job.earlier ?? []
  let trace
  for (let tries = 0; ((trace = await oneTry(job, tools, priceList)).stalled || trace.leaked) && tries < RETRIES; tries++) restarts.push(whyAgain(trace))
  trace.asked = askedHash(job.case)
  if (restarts.length) trace.restarts = restarts
  writeFileSync(traceFile(job), scrubHome(JSON.stringify(trace, null, 2)))
  return trace
}

mkdirSync(join(out, 'traces'), { recursive: true })
const toolsByArm = {}
// The brain each arm's build hands an agent, so a result can be tied to the brain it tested (brain-eval/gate.mjs).
const hashByArm = {}
for (const arm of arms) {
  if (!armDirs[arm] || !existsSync(join(armDirs[arm], 'packages', 'mcp', 'dist', 'server.js'))) throw new Error(`Arm ${arm}: no built server under ${armDirs[arm]}`)
  toolsByArm[arm] = await armTools(armDirs[arm])
  const served = existsSync(join(armDirs[arm], 'packages', 'shared', 'dist', 'skills', 'served.js'))
  if (served && !brainByArm[arm]) throw new Error(`Arm ${arm}: its build is served its brain; pass --${arm}-brain <dir> (slates-api brain/ at the commit this arm stands for)`)
  hashByArm[arm] = await brainHash(armDirs[arm], { brain: brainByArm[arm] })
}

// One price list for the whole batch, so both arms quote from the same data.
// SLATES_PRICE_LIST: a file holding `{ models: agentModelRows() }` from the paired slates-api, for a brain that teaches
// a model the live server does not price yet.
const priceFile = process.env.SLATES_PRICE_LIST
const priceList = priceFile ? JSON.parse(readFileSync(priceFile, 'utf8')) : await fetchPriceList(realCloudToken())
const priceRows = priceList.models ?? []
if (!priceRows.length) throw new Error('The price list came back empty: check the cloud token in ~/.slates/agent-connection.json')
if (!priceRows.some((m) => m.model === SHOT_COST_KEY)) console.warn(`warning: the price list has no ${SHOT_COST_KEY}, which the fixture's Shots quote at`)

// arms.json keeps every arm a re-run into this folder leaves out, so `--cases x --arms candidate` still scores.
const armsFile = join(out, 'arms.json')
const before = existsSync(armsFile) ? JSON.parse(readFileSync(armsFile, 'utf8')) : null
const desktop = scrubHome(desktopDir)
const priceListHash = createHash('sha256').update(JSON.stringify(priceRows)).digest('hex').slice(0, 16)
if (before) {
  if (before.model !== model) throw new Error(`${armsFile} was run on ${before.model}; use another --out for ${model}`)
  if (before.desktop !== desktop) throw new Error(`${armsFile} was run against ${before.desktop}; use another --out for ${desktop}`)
  if ((before.brainTiers ?? ['bump', 'license']).join() !== brainTiers.join()) throw new Error(`${armsFile} served tiers ${before.brainTiers}; use another --out for ${brainTiers}`)
  for (const a of arms) {
    if (resume && before.arms?.[a] && before.arms[a].brainHash !== hashByArm[a]) throw new Error(`${armsFile} ran ${a} on brain ${before.arms[a].brainHash}, and it is now ${hashByArm[a]}; use another --out`)
    const was = before.arms?.[a]?.dir
    if (was && was !== scrubHome(armDirs[a])) throw new Error(`${armsFile} ran ${a} from ${was}; use another --out for ${scrubHome(armDirs[a])}`)
  }
  if (before.priceListHash && before.priceListHash !== priceListHash) console.warn("warning: the price list changed since this folder's first batch; re-run cases quote from the new one")
}
writeFileSync(armsFile, scrubHome(JSON.stringify({
  model,
  runs: Math.max(runs, before?.runs ?? 0),
  desktop,
  brainTiers,
  priceListRows: priceRows.length,
  priceListHash: before?.priceListHash ?? priceListHash,
  arms: {
    ...(before?.arms ?? {}),
    ...Object.fromEntries(arms.map((a) => [a, { dir: armDirs[a], brainHash: hashByArm[a], allowed: toolsByArm[a].allowed, removed: toolsByArm[a].removed, billable: toolsByArm[a].billable, tools: toolsByArm[a].all.length }])),
  },
}, null, 2)))

// Interleave arms so a slow hour or a plan limit hits both alike.
const allJobs = []
for (let run = fromRun; run <= runs; run++) for (const c of cases) for (const arm of arms) allJobs.push({ case: c, arm, run })
const jobs = allJobs.filter((job) => {
  const file = traceFile(job)
  if (!resume || !existsSync(file)) return true
  const trace = JSON.parse(readFileSync(file, 'utf8')), why = whyAgain(trace, askedHash(job.case))
  if (why) console.log(`${job.case.id} ${job.arm} #${job.run} runs again: ${why}`)
  if (why) job.earlier = [...(trace.restarts ?? []), why]
  return !!why
})
if (jobs.length < allJobs.length) console.log(`${allJobs.length - jobs.length} of ${allJobs.length} sessions are already here; running ${jobs.length}`)
let paused = null
const guarded = resume && isGemini(model) && jobs.length > 0
if (guarded) {
  const { healthAsks } = releaseManifest.google
  const answered = await agyHealth(model, healthAsks)
  console.log(`Google answered ${answered} of ${healthAsks} one-word asks`)
  if (answered < healthAsks) paused = `Google answered ${answered} of ${healthAsks} one-word asks`
}
let next = 0
let done = 0
async function worker() {
  while (next < jobs.length && !paused) {
    if (guarded) {
      const why = await agyPlanPause(releaseManifest.google)
      if (why) paused ??= why
      if (paused || next >= jobs.length) return
    }
    const job = jobs[next++]
    const trace = await oneRun(job, toolsByArm[job.arm], priceList)
    done++
    if (guarded && !wasHeard(trace)) paused ??= `${job.case.id} ${job.arm} #${job.run} got no usable session in ${RETRIES + 1} tries`
    const calls = trace.events.filter((e) => e.kind === 'call').length
    const server = trace.init?.mcp_servers?.find((s) => s.name === SERVER)?.status ?? 'no init'
    console.log(`[${done}/${jobs.length}] ${job.case.id} ${job.arm} #${job.run}: exit ${trace.exitCode}, server ${server}, ${calls} calls, ${trace.denials.length} denied, ${Math.round(trace.wallMs / 1000)}s${trace.restarts ? `, restarted (${trace.restarts.join('; ')})` : ''}${trace.leaked ? `, leaked ${trace.leaked.join(', ')}` : ''}${trace.spawnError ? `, ${trace.spawnError}` : ''}`)
  }
}
await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker))
console.log(`traces in ${join(out, 'traces')}`)
if (paused) {
  console.log(`paused with ${jobs.length - done} sessions to go: ${paused}. The same command runs the rest.`)
  process.exitCode = PAUSED
}

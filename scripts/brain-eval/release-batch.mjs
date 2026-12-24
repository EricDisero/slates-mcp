#!/usr/bin/env node
// The release batch runs the routing and craft evals against the approved brain before --approve.
// The eval gate decides whether the brain ships (second-brain context/decisions-log.md,
// "2026-11-28: Slates brain changes ship on the eval gate, without Eric's sign-off").
//
//   node scripts/brain-eval/release-batch.mjs --root <build of the approved commit>
//     --baseline-brain <slates-api brain/ at the approved pin>
//     [--craft <craft.json from a batch on this brain hash>]   (repeat it to reuse both craft results)
//     [--gemini-only]   (only the Gemini sessions, no routing, sample, scores or judge)
//
// The Gemini sessions stop at the manifest's plan floors; the same command picks them up, on the same brain hash, and
// pays for nothing it already has: a routing result for the same asks and brains, a finished session, a judge's verdict.
//
// Both builds must be current and check:brain must pass at the API commit to pin.
// Craft runs twice: every brief on Gemini (the signed-in Google plan, through Antigravity) and the manifest's sample
// on Opus. --craft reuses a passing result of either for the same hashes.
// Routing, the sample and the judge run on the signed-in Claude plan. Writes results keyed by date and candidate hash, and prints --approve on a pass.
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { isGemini } from '../behaviour-ab/agy.mjs'
import { arg } from '../behaviour-ab/lib.mjs'
import { buildRefusals, checkCandidateApi, releaseBaselineHash } from '../brain-review.mjs'
import { readSkills } from '../brain-lint.mjs'
import { servedGuideProblems } from '../served-guide-lint.mjs'
import { compareRelease, readResults } from './gate.mjs'
import { PAUSED, RELEASE_BATCH_ENV } from './release-guard.mjs'
import { casesHash, craftKind, releaseManifest } from './release-manifest.mjs'

const here = import.meta.dirname
const repo = resolve(here, '..', '..')
const need = (name) => arg(name) ?? (() => { throw new Error(`--${name} is required (see the header)`) })()
const baseline = resolve(need('root'))
const baselineBrain = resolve(need('baseline-brain'))
const { routing: routingSpec } = releaseManifest
const CRAFT = ['craft', 'craftSample']
const geminiOnly = process.argv.includes('--gemini-only')
for (const [flag, required] of [['models', routingSpec.model], ['routing-runs', routingSpec.runs]]) {
  if (process.argv.includes(`--${flag}`) && arg(flag) !== String(required)) {
    throw new Error(`--${flag} must be ${required} for the release batch`)
  }
}
const reused = readResults({ craft: process.argv.flatMap((a, i) => (a === '--craft' ? [resolve(process.argv[i + 1] ?? '')] : [])) })

const preflight = await buildRefusals()
const { refuse, current, board } = preflight
function stop() {
  console.error(`✗ release batch: not started\n  ${refuse.join('\n  ')}`)
  process.exit(1)
}
if (refuse.length) stop()
refuse.push(...servedGuideProblems(readSkills()))
let baselineHash
try { baselineHash = await releaseBaselineHash(baseline, baselineBrain, board) }
catch (error) { refuse.push(error.message) }
const comparisonBoard = { ...board, approvedBrainHash: baselineHash }
const reusedFile = Object.fromEntries(reused.craft.map(({ file, data }) => [craftKind(data.summary?.model), file]))
if (reused.craft.length && !refuse.length) refuse.push(...compareRelease(comparisonBoard, reused, current, { kinds: CRAFT.filter((kind) => reusedFile[kind]) }).fail)
if (refuse.length) stop()
const { refusal: apiRefusal } = checkCandidateApi(preflight)
if (apiRefusal) {
  refuse.push(apiRefusal)
  stop()
}
// The stand-in app must answer every read either build makes, or a session meets an error no real app gives.
for (const [arm, root] of [['baseline', baseline], ['candidate', repo]]) {
  const { status, stdout } = spawnSync(process.execPath, [join(here, '..', 'behaviour-ab', 'fixture-check.mjs'), '--shared', join(root, 'packages', 'shared')], { cwd: repo, encoding: 'utf8' })
  if (status !== 0) refuse.push(`the stand-in app does not answer the ${arm} build (scripts/behaviour-ab/fixture-check.mjs): ${stdout?.split('\n').filter((line) => line.includes('!!')).join('; ')}`)
}
if (refuse.length) stop()
console.log(`release batch on brain ${current.brainHash}: routing on ${routingSpec.model} (${routingSpec.runs} runs), ${CRAFT.map((kind) => `${releaseManifest[kind].cases.length} craft briefs on ${releaseManifest[kind].model} (${releaseManifest[kind].runs} runs)`).join(', ')}`)

const date = new Date().toISOString().slice(0, 10)
const results = join(here, 'results')
const batch = `${date}-${current.brainHash}`
// A batch picked up on another day goes on in the folder it started in.
const folder = (kind) => join(results, readdirSync(results).findLast((name) => name.endsWith(`-${current.brainHash}-craft-${kind}`)) ?? `${batch}-craft-${kind}`)
const craftOut = { craft: folder('gemini'), craftSample: folder('opus') }
/** A whole routing result on these two brains and these asks, from this batch or an earlier part of it. */
const routed = readdirSync(results).filter((name) => name.endsWith(`-${current.brainHash}-routing-${routingSpec.model}.json`)).map((name) => join(results, name)).findLast((file) => {
  const r = JSON.parse(readFileSync(file, 'utf8')), arms = [r.arms?.baseline, r.arms?.candidate]
  return r.runs === routingSpec.runs && r.casesHash === casesHash(routingSpec.cases) && arms[0]?.brainHash === baselineHash && arms[1]?.brainHash === current.brainHash && arms.every((arm) => arm.noRouter || arm.errors === 0)
})
const routing = routed ?? join(results, `${batch}-routing-${routingSpec.model}.json`)
const env = { ...process.env, [RELEASE_BATCH_ENV]: '1' }
const failed = []
function step(label, script, args) {
  console.log(`\n→ ${label}`)
  const { status } = spawnSync(process.execPath, [join(here, script), ...args], { cwd: repo, env, stdio: 'inherit' })
  if (status !== 0) failed.push(status === PAUSED ? `${label} paused` : `${label} exited ${status}`)
  return status === 0
}

if (routed && !geminiOnly) console.log(`\n→ routing: reusing ${routed}`)
else if (!geminiOnly) step(`routing on ${routingSpec.model}`, 'routing.mjs', ['--root', baseline, '--baseline-brain', baselineBrain, '--model', routingSpec.model, '--runs', String(routingSpec.runs), '--out', routing])
for (const kind of geminiOnly ? ['craft'] : CRAFT) {
  const { model, runs, cases } = releaseManifest[kind]
  if (reusedFile[kind]) {
    console.log(`\n→ craft on ${model}: reusing ${reusedFile[kind]}`)
    continue
  }
  const ran = step(`craft briefs on ${model}, both arms`, join('..', 'behaviour-ab', 'run.mjs'), ['--cases-file', join(here, 'craft-cases.json'), '--cases', cases.map((c) => c.id).join(','), '--baseline', baseline, '--baseline-brain', baselineBrain, '--arms', 'baseline,candidate', '--out', craftOut[kind], '--runs', String(runs), '--model', model, '--resume', ...(isGemini(model) ? ['--concurrency', '4'] : [])])
  if (ran && !geminiOnly) step(`craft scoring and judge, ${model}`, 'craft.mjs', ['--out', craftOut[kind]])
}

if (failed.length) {
  console.error(`✗ release batch: ${failed.join('; ')}`)
  process.exit(1)
}
if (geminiOnly) {
  console.log('every Gemini session is in; the full batch scores them')
  process.exit(0)
}
const craft = CRAFT.map((kind) => reusedFile[kind] ?? join(craftOut[kind], 'craft.json'))
const gate = compareRelease(comparisonBoard, readResults({ routing: [routing], craft }), current)
console.log(gate.lines.join('\n'))
if (gate.fail.length) {
  console.error(`✗ release batch: ${gate.fail.join('\n  ')}`)
  process.exit(1)
}
const rel = (f) => relative(repo, f).split('\\').join('/')
const migration = board.approvedHashIncludesCatalog ? '' : ` --baseline "${baseline}" --baseline-brain "${baselineBrain}"`
console.log(`\nnode scripts/brain-review.mjs --approve ${craft.map((file) => `--craft "${rel(file)}"`).join(' ')} --routing "${rel(routing)}"${migration}`)

#!/usr/bin/env node
// The release batch runs the routing and craft evals against the approved brain before --approve.
// The eval gate decides whether the brain ships (second-brain context/decisions-log.md,
// "2026-11-28: Slates brain changes ship on the eval gate, without Eric's sign-off").
//
//   node scripts/brain-eval/release-batch.mjs --root <build of the approved commit>
//     --baseline-brain <slates-api brain/ at the approved pin> [--models sonnet]
//     [--routing-runs 2] [--craft-runs 2] [--craft <craft.json from a batch on this brain hash>]
//
// Both builds must be current and check:brain must pass at the API commit to pin.
// --craft reuses a passing craft result for the same hashes when only routing needs a rerun.
// Runs on the signed-in Claude plan, writes results keyed by date and candidate hash, and prints --approve on a pass.
import { spawnSync } from 'node:child_process'
import { join, relative, resolve } from 'node:path'
import { arg, countArg } from '../behaviour-ab/lib.mjs'
import { buildRefusals, checkCandidateApi } from '../brain-review.mjs'
import { readSkills } from '../brain-lint.mjs'
import { servedGuideProblems } from '../served-guide-lint.mjs'
import { compare, currentBrain, readResults } from './gate.mjs'
import { RELEASE_BATCH_ENV } from './release-guard.mjs'

const here = import.meta.dirname
const repo = resolve(here, '..', '..')
const need = (name) => arg(name) ?? (() => { throw new Error(`--${name} is required (see the header)`) })()
const baseline = resolve(need('root'))
const baselineBrain = resolve(need('baseline-brain'))
// Sonnet only by default: Haiku scored 79 and 81 of 102 on identical text (2026-11-26), so its arm adds noise and time, not signal.
const models = arg('models', 'sonnet').split(',').map((m) => m.trim()).filter(Boolean)
const routingRuns = countArg('routing-runs', '2')
// Two runs a brief, as every release batch before this script ran (results/2026-10-25-craft-*/arms.json): at one,
// a single judge swing on a case both arms read the same guides for decides its sign.
const craftRuns = countArg('craft-runs', '2')
const reuseCraft = arg('craft') ? resolve(arg('craft')) : null

const preflight = await buildRefusals()
const { refuse, current, board } = preflight
function stop() {
  console.error(`✗ release batch: not started\n  ${refuse.join('\n  ')}`)
  process.exit(1)
}
if (refuse.length) stop()
const base = await currentBrain(baseline, { brain: baselineBrain })
refuse.push(...servedGuideProblems(readSkills()))
if (base.unbuilt.length) refuse.push(`the baseline build is older than its skills (${base.unbuilt.join(', ')})`)
if (base.brainHash !== board.approvedBrainHash) refuse.push(`the baseline build is brain ${base.brainHash}, approval pins ${board.approvedBrainHash}`)
if (reuseCraft && !refuse.length) refuse.push(...compare(board, readResults({ craft: [reuseCraft] }), current).fail)
if (refuse.length) stop()
const { refusal: apiRefusal } = checkCandidateApi(preflight)
if (apiRefusal) {
  refuse.push(apiRefusal)
  stop()
}
console.log(`release batch on brain ${current.brainHash}: routing on ${models.join(', ')} (${routingRuns} runs), craft (${craftRuns} runs)`)

const date = new Date().toISOString().slice(0, 10)
const results = join(here, 'results')
const batch = `${date}-${current.brainHash}`
const craftOut = join(results, `${batch}-craft`)
const routing = models.map((model) => join(results, `${batch}-routing-${model}.json`))
const env = { ...process.env, [RELEASE_BATCH_ENV]: '1' }
const failed = []
function step(label, script, args) {
  console.log(`\n→ ${label}`)
  const { status } = spawnSync(process.execPath, [join(here, script), ...args], { cwd: repo, env, stdio: 'inherit' })
  if (status !== 0) failed.push(`${label} exited ${status}`)
}

for (const [i, model] of models.entries()) {
  step(`routing on ${model}`, 'routing.mjs', ['--root', baseline, '--baseline-brain', baselineBrain, '--model', model, '--runs', String(routingRuns), '--out', routing[i]])
}
if (reuseCraft) console.log(`
→ craft: reusing ${reuseCraft}`)
else {
  step('craft briefs, both arms', join('..', 'behaviour-ab', 'run.mjs'), ['--cases-file', join(here, 'craft-cases.json'), '--baseline', baseline, '--baseline-brain', baselineBrain, '--arms', 'baseline,candidate', '--out', craftOut, '--runs', String(craftRuns)])
  step('craft scoring and judge', 'craft.mjs', ['--out', craftOut])
}

if (failed.length) {
  console.error(`✗ release batch: ${failed.join('; ')}`)
  process.exit(1)
}
const craft = reuseCraft ?? join(craftOut, 'craft.json')
const gate = compare(board, readResults({ routing, craft: [craft] }), current)
console.log(gate.lines.join('\n'))
if (gate.fail.length) {
  console.error(`✗ release batch: ${gate.fail.join('\n  ')}`)
  process.exit(1)
}
const rel = (f) => relative(repo, f).split('\\').join('/')
const routingFiles = routing.map((file) => `--routing "${rel(file)}"`).join(' ')
console.log(`\nnode scripts/brain-review.mjs --approve --craft "${rel(craft)}" ${routingFiles}`)

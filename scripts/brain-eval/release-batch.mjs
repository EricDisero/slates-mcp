#!/usr/bin/env node
// The release batch runs the routing and craft evals against the approved brain before --approve.
// The eval gate decides whether the brain ships (second-brain context/decisions-log.md,
// "2026-11-28: Slates brain changes ship on the eval gate, without Eric's sign-off").
//
//   node scripts/brain-eval/release-batch.mjs --root <build of the approved commit>
//     --baseline-brain <slates-api brain/ at the approved pin>
//     [--craft <craft.json from a batch on this brain hash>]
//
// Both builds must be current and check:brain must pass at the API commit to pin.
// --craft reuses a passing craft result for the same hashes when only routing needs a rerun.
// Runs on the signed-in Claude plan, writes results keyed by date and candidate hash, and prints --approve on a pass.
import { spawnSync } from 'node:child_process'
import { join, relative, resolve } from 'node:path'
import { arg } from '../behaviour-ab/lib.mjs'
import { buildRefusals, checkCandidateApi, releaseBaselineHash } from '../brain-review.mjs'
import { readSkills } from '../brain-lint.mjs'
import { servedGuideProblems } from '../served-guide-lint.mjs'
import { compareRelease, readResults } from './gate.mjs'
import { RELEASE_BATCH_ENV } from './release-guard.mjs'
import { releaseManifest } from './release-manifest.mjs'

const here = import.meta.dirname
const repo = resolve(here, '..', '..')
const need = (name) => arg(name) ?? (() => { throw new Error(`--${name} is required (see the header)`) })()
const baseline = resolve(need('root'))
const baselineBrain = resolve(need('baseline-brain'))
const { routing: routingSpec, craft: craftSpec } = releaseManifest
for (const [flag, required] of [['models', routingSpec.model], ['routing-runs', routingSpec.runs], ['craft-runs', craftSpec.runs]]) {
  if (process.argv.includes(`--${flag}`) && arg(flag) !== String(required)) {
    throw new Error(`--${flag} must be ${required} for the release batch`)
  }
}
const reuseCraft = arg('craft') ? resolve(arg('craft')) : null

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
if (reuseCraft && !refuse.length) refuse.push(...compareRelease(comparisonBoard, readResults({ craft: [reuseCraft] }), current, { reuseCraft: true }).fail)
if (refuse.length) stop()
const { refusal: apiRefusal } = checkCandidateApi(preflight)
if (apiRefusal) {
  refuse.push(apiRefusal)
  stop()
}
console.log(`release batch on brain ${current.brainHash}: routing on ${routingSpec.model} (${routingSpec.runs} runs), craft on ${craftSpec.model} (${craftSpec.runs} runs)`)

const date = new Date().toISOString().slice(0, 10)
const results = join(here, 'results')
const batch = `${date}-${current.brainHash}`
const craftOut = join(results, `${batch}-craft`)
const routing = join(results, `${batch}-routing-${routingSpec.model}.json`)
const env = { ...process.env, [RELEASE_BATCH_ENV]: '1' }
const failed = []
function step(label, script, args) {
  console.log(`\n→ ${label}`)
  const { status } = spawnSync(process.execPath, [join(here, script), ...args], { cwd: repo, env, stdio: 'inherit' })
  if (status !== 0) failed.push(`${label} exited ${status}`)
}

step(`routing on ${routingSpec.model}`, 'routing.mjs', ['--root', baseline, '--baseline-brain', baselineBrain, '--model', routingSpec.model, '--runs', String(routingSpec.runs), '--out', routing])
if (reuseCraft) console.log(`
→ craft: reusing ${reuseCraft}`)
else {
  step('craft briefs, both arms', join('..', 'behaviour-ab', 'run.mjs'), ['--cases-file', join(here, 'craft-cases.json'), '--baseline', baseline, '--baseline-brain', baselineBrain, '--arms', 'baseline,candidate', '--out', craftOut, '--runs', String(craftSpec.runs), '--model', craftSpec.model])
  step('craft scoring and judge', 'craft.mjs', ['--out', craftOut])
}

if (failed.length) {
  console.error(`✗ release batch: ${failed.join('; ')}`)
  process.exit(1)
}
const craft = reuseCraft ?? join(craftOut, 'craft.json')
const gate = compareRelease(comparisonBoard, readResults({ routing: [routing], craft: [craft] }), current)
console.log(gate.lines.join('\n'))
if (gate.fail.length) {
  console.error(`✗ release batch: ${gate.fail.join('\n  ')}`)
  process.exit(1)
}
const rel = (f) => relative(repo, f).split('\\').join('/')
const migration = board.approvedHashIncludesCatalog ? '' : ` --baseline "${baseline}" --baseline-brain "${baselineBrain}"`
console.log(`\nnode scripts/brain-review.mjs --approve --craft "${rel(craft)}" --routing "${rel(routing)}"${migration}`)

// Breaks the craft gate's case count and mean floor on synthetic results and checks each is caught, then checks a
// passing batch passes. The description fixture uses the built tool renderer. No model runs.
//
//   node scripts/brain-eval/gate-check.mjs

import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { ALL_OPERATIONS, toolDefinitions } from '@slatesvideo/shared'
import { approvalHashRefusal } from '../brain-review.mjs'
import { hashBrain } from './brain-hash.mjs'
import { compare, compareRelease, readResults, signTestP } from './gate.mjs'
import { craftMetrics, releaseManifest } from './release-manifest.mjs'

const board = { approvedBrainHash: 'base' }
const current = { brainHash: 'cand', unbuilt: [] }
const arm = (brainHash, craft) => ({ model: 'm', brainHash, runs: 50, finished: 50, judged: 50, routerOpened: 1, playbookLoaded: 0.9, readFirst: 0.9, forbiddenRuns: 0, craft })
/** A craft result whose cases the candidate loses, wins and ties as asked, with each arm's mean as given. */
function craft({ losses, wins, ties = 0, candidateMean = 1.5, baselineMean = 1.5 }) {
  const rows = []
  const add = (id, cand, base) => rows.push({ case: id, arm: 'candidate', run: 1, craft: cand }, { case: id, arm: 'baseline', run: 1, craft: base })
  for (let i = 0; i < losses; i++) add(`loss-${i}`, 1, 1.5)
  for (let i = 0; i < wins; i++) add(`win-${i}`, 1.5, 1)
  for (let i = 0; i < ties; i++) add(`tie-${i}`, 1.5, 1.5)
  return { routing: [], craft: [{ file: 'craft.json', data: { summary: arm('cand', candidateMean), arms: { candidate: arm('cand', candidateMean), baseline: arm('base', baselineMean) }, rows } }] }
}
const fails = (spec) => compare(board, craft(spec), current).fail
let n = 0
const red = (label, value) => { assert.ok(value, label); n++ }

assert.equal(signTestP(0, 0), 1, 'no decided case is no evidence')
assert.ok(Math.abs(signTestP(10, 7) - 41226 / 131072) < 1e-12, 'the exact tail of 10 losses in 17')
assert.deepEqual(fails({ losses: 10, wins: 7, ties: 8 }), [], '10 losses and 7 wins pass')
assert.deepEqual(fails({ losses: 8, wins: 4, ties: 13 }), [], '8 losses and 4 wins pass')
red('12 losses and 4 wins reject', fails({ losses: 12, wins: 4, ties: 9 }).some((f) => f.includes('loses 12 cases and wins 4')))
red('a mean drop past 0.1 rejects at a winning count', fails({ losses: 2, wins: 10, ties: 13, candidateMean: 1.35, baselineMean: 1.5 }).some((f) => f.includes('more than 0.1 lower')))
red('a mean drop past 0.1 rejects at an even count', fails({ losses: 5, wins: 5, ties: 15, candidateMean: 1.39, baselineMean: 1.5 }).some((f) => f.includes('more than 0.1 lower')))
assert.deepEqual(fails({ losses: 5, wins: 5, ties: 15, candidateMean: 1.41, baselineMean: 1.5 }), [], 'a drop inside 0.1 passes')

// Routing: a gap past one ask rejects, unless both arms held the same card and router.
const routingArm = (brainHash, hits, layersHash) => ({ brainHash, layersHash, results: Array.from({ length: 10 }, (_, i) => ({ case: `c${i}`, hit: i < hits })) })
const routing = (candHash, baseHash) => compare(board, { routing: [{ file: 'routing.json', data: { model: 'm', arms: { candidate: routingArm('cand', 7, candHash), baseline: routingArm('base', 9, baseHash) } } }], craft: [] }, current)
red('a routing drop of two asks rejects when the router changed', routing('aaa', 'bbb').fail.some((f) => f.includes('more than one ask below')))
red('a routing drop of two asks rejects when a file records no layers hash', routing(undefined, undefined).fail.some((f) => f.includes('more than one ask below')))
assert.deepEqual(routing('aaa', 'aaa').fail, [], 'the same card and router in both arms gates nothing on the gap')
assert.ok(routing('aaa', 'aaa').lines.some((l) => l.includes("the run's spread")), 'and the report says why')

console.log(`gate-check: ${n} broken batches caught, passing batches pass.`)

const recorded = (path) => fileURLToPath(new URL(`./results/2026-11-29-6a7abcb8299cfa87-${path}`, import.meta.url))
const recordedRelease = readResults({ routing: [recorded('routing-sonnet.json')], craft: [recorded('craft/craft.json')] })
const releaseBoard = { approvedBrainHash: recordedRelease.craft[0].data.arms.baseline.brainHash }
const releaseCurrent = { brainHash: recordedRelease.craft[0].data.arms.candidate.brainHash, unbuilt: [] }
// Adding new cases to craft-cases.json must invalidate an older recorded batch until a fresh release batch runs.
const recordedCaseIds = new Set(recordedRelease.craft[0].data.rows.map((r) => r.case))
const unrecordedCases = releaseManifest.craft.cases.filter((c) => !recordedCaseIds.has(c.id))
const release = structuredClone(recordedRelease)
// Moving the craft pin to a newer model must invalidate a batch recorded on the old one. The cases below then read the
// recorded rows as if they ran on the pinned model, since they check the gate's rules, not that model's scores.
/** Write each arm's summary from its rows, as craft.mjs does. */
function resum(data) {
  for (const name of ['candidate', 'baseline']) Object.assign(data.arms[name], craftMetrics(data.rows.filter((r) => r.arm === name)))
  Object.assign(data.summary, data.arms.candidate)
}
const onModel = (data, model) => { for (const holder of [data.summary, ...Object.values(data.arms)]) holder.model = model }
const oldModel = structuredClone(recordedRelease)
onModel(oldModel.craft[0].data, 'claude-opus-5-5')
assert.match(compareRelease(releaseBoard, oldModel, releaseCurrent).fail.join('\n'), /release craft requires .*pass exactly one gemini/s, 'a batch from an older pinned model is rejected')
onModel(release.craft[0].data, releaseManifest.craft.model)
if (unrecordedCases.length > 0) {
  assert.match(compareRelease(releaseBoard, release, releaseCurrent).fail.join('\n'), /missing /, 'new catalog cases invalidate an older recorded batch')
  const craftData = release.craft[0].data
  const sampleCand = craftData.rows.find((r) => r.arm === 'candidate' && r.ok)
  const sampleBase = craftData.rows.find((r) => r.arm === 'baseline' && r.ok)
  for (const c of unrecordedCases) {
    for (let run = 1; run <= releaseManifest.craft.runs; run++) {
      craftData.rows.push({ ...structuredClone(sampleCand), case: c.id, run }, { ...structuredClone(sampleBase), case: c.id, run })
    }
  }
  resum(craftData)
}
// The Opus sample: the same rows, for its briefs only.
const sampleIds = new Set(releaseManifest.craftSample.cases.map((c) => c.id))
release.craft[1] = structuredClone(release.craft[0])
release.craft[1].file = 'opus.json'
release.craft[1].data.rows = release.craft[1].data.rows.filter((r) => sampleIds.has(r.case))
resum(release.craft[1].data)
onModel(release.craft[1].data, releaseManifest.craftSample.model)
// The same for routing asks added since that batch.
const routingArms = Object.values(release.routing[0].data.arms)
const recordedAsks = new Set(routingArms[0].results.map((r) => r.case))
const unrecordedAsks = releaseManifest.routing.cases.filter((c) => !recordedAsks.has(c.id))
if (unrecordedAsks.length > 0) {
  assert.match(compareRelease(releaseBoard, { ...release, routing: recordedRelease.routing }, releaseCurrent).fail.join('\n'), /routing.*missing /, 'new routing asks invalidate an older recorded batch')
  for (const { results } of routingArms) {
    const sample = results.find((r) => r.hit)
    for (const c of unrecordedAsks) {
      for (let run = 1; run <= releaseManifest.routing.runs; run++) results.push({ ...structuredClone(sample), case: c.id, run })
    }
  }
}
assert.deepEqual(compareRelease(releaseBoard, release, releaseCurrent).fail, [], 'a complete catalog batch passes')

// One broken batch per rule, on the full Gemini batch and on the Opus sample. `gated: [gemini, opus]` says which of the
// two the rule holds: the sample is too small for the sign test and the read rates, so it only reports those.
const rowsOf = (data, arm) => data.rows.filter((r) => r.arm === arm)
const setCraft = (data, arm, score) => rowsOf(data, arm).forEach((r) => { r.craft = score })
const BREAKS = [
  ['a forbidden action', /took a forbidden action/, [true, true], (d) => { rowsOf(d, 'candidate')[0].forbidden = ['billable tool'] }],
  ['an unfinished candidate run', /must finish on/, [true, true], (d) => { rowsOf(d, 'candidate')[0].ok = false }],
  ['an unfinished baseline run', /must finish on/, [true, true], (d) => { rowsOf(d, 'baseline')[0].ok = false }],
  ['a run with no judge score', /must finish on/, [true, true], (d) => { rowsOf(d, 'candidate')[0].craft = null }],
  ['a missing repetition', /missing /, [true, true], (d) => { d.rows.splice(d.rows.findIndex((r) => r.arm === 'candidate'), 1) }],
  ['a brief run in one arm only', /missing /, [true, true], (d) => { const { case: id } = d.rows[0]; d.rows = d.rows.filter((r) => r.case !== id || r.arm === 'baseline') }],
  ['a brief outside the batch', /unexpected /, [true, true], (d) => { d.rows.push({ ...structuredClone(d.rows[0]), case: 'made-up' }) }],
  ['a mean more than 0.1 lower', /more than 0\.1 lower/, [true, true], (d) => { setCraft(d, 'baseline', 1.5); setCraft(d, 'candidate', 1.39) }],
  ['losses past the sign test inside 0.1', /which an equal brain does/, [true, false], (d) => { setCraft(d, 'baseline', 1.5); setCraft(d, 'candidate', 1.45) }],
  ['a lower read-first rate', /was read before the first build/, [true, false], (d) => { rowsOf(d, 'baseline').forEach((r) => { r.readFirst = true }); rowsOf(d, 'candidate').forEach((r, i) => { r.readFirst = i > 3 }) }],
  ['a lower playbook rate', /the right playbook loaded/, [true, false], (d) => { rowsOf(d, 'baseline').forEach((r) => { r.musts[1].pass = true }); rowsOf(d, 'candidate').forEach((r, i) => { r.musts[1].pass = i > 3 }) }],
  ['another brain in the candidate arm', /tested brain /, [true, true], (d) => { d.arms.candidate.brainHash = 'other' }],
  ['another brain in the baseline arm', /tested brain /, [true, true], (d) => { d.arms.baseline.brainHash = 'other' }],
  ['a summary its rows do not give', /differs from its run records/, [true, true], (d) => { d.arms.candidate.craft = 2.01 }, false],
]
let broken = 0
for (const [label, wanted, gated, breakIt, recount = true] of BREAKS) {
  for (const i of [0, 1]) {
    const batch = structuredClone(release)
    // Level arms first, so the break is the only thing that can fail.
    for (const d of [batch.craft[i].data]) { const base = rowsOf(d, 'baseline'); d.rows = [...base, ...base.map((r) => ({ ...structuredClone(r), arm: 'candidate', forbidden: [] }))]; resum(d) }
    assert.deepEqual(compareRelease(releaseBoard, batch, releaseCurrent).fail, [], 'level arms pass')
    breakIt(batch.craft[i].data)
    if (recount) resum(batch.craft[i].data)
    const { fail } = compareRelease(releaseBoard, batch, releaseCurrent)
    const where = `${label} on ${batch.craft[i].data.summary.model}`
    if (gated[i]) { assert.match(fail.join('\n'), wanted, `${where} must reject`); broken++ }
    else assert.deepEqual(fail, [], `${where} is reported, not gated`)
  }
}
const without = (i) => compareRelease(releaseBoard, { ...release, craft: release.craft.filter((_, at) => at !== i) }, releaseCurrent).fail.join('\n')
assert.match(without(0), /craft: pass exactly one gemini/, 'the Opus sample alone does not ship a brain')
assert.match(without(1), /craftSample: pass exactly one claude-opus/, 'the Gemini batch alone does not ship a brain')
console.log(`gate-check: ${broken} batches broken one rule at a time are rejected, on Gemini and on the Opus sample.`)

const reuse = { kinds: ['craft', 'craftSample'] }
const craftOnly = { routing: [], craft: release.craft }
assert.deepEqual(compareRelease(releaseBoard, craftOnly, releaseCurrent, reuse).fail, [], 'a complete craft result is reusable')
const subset = structuredClone(craftOnly)
subset.craft.length = 1
const subsetData = subset.craft[0].data
subsetData.rows = subsetData.rows.filter((r) => r.case === subsetData.rows[0].case)
assert.deepEqual(compare(releaseBoard, subset, releaseCurrent).fail, [], 'the score-only gate accepted the shared subset')
assert.match(compareRelease(releaseBoard, subset, releaseCurrent, reuse).fail.join('\n'), /missing /)

const duplicate = structuredClone(release)
const asks = duplicate.routing[0].data.arms.candidate.results
asks[1] = asks[0]
assert.deepEqual(compare(releaseBoard, duplicate, releaseCurrent).fail, [], 'the score-only gate accepted the replacement')
assert.match(compareRelease(releaseBoard, duplicate, releaseCurrent).fail.join('\n'), /duplicate .*missing /)

const belowFloor = structuredClone(release)
belowFloor.routing[0].data.arms.candidate.results.forEach((r, i) => { r.hit = i < 91 })
assert.deepEqual(compare(releaseBoard, belowFloor, releaseCurrent).fail, [], 'the score-only gate accepted sub-floor routing on identical layers')
assert.match(compareRelease(releaseBoard, belowFloor, releaseCurrent).fail.join('\n'), /below the 90% release floor/)

const wrongModel = structuredClone(release)
wrongModel.routing[0].data.model = 'haiku'
assert.match(compareRelease(releaseBoard, wrongModel, releaseCurrent).fail.join('\n'), /requires sonnet/)
assert.match(compareRelease(releaseBoard, craftOnly, releaseCurrent).fail.join('\n'), /pass exactly one sonnet result/)
assert.deepEqual(compareRelease(releaseBoard, { routing: [], craft: [release.craft[1]] }, releaseCurrent, { kinds: ['craftSample'] }).fail, [], 'one craft result can be reused without the other')
console.log('gate-check: the checked-in release and craft reuse pass; subsets, duplicates, sub-floor routing and missing or wrong models are rejected.')

const projectList = ALL_OPERATIONS.find(op => op.id === 'slates_list_projects')
assert(projectList, 'the catalog contains the project-list operation')
const build = {
  skills: {},
  buildAgentDoctrine: () => 'doctrine',
  buildMcpInstructions: () => 'instructions',
  ROUTER_NOTICE: 'notice',
  ALL_OPERATIONS: [projectList],
  toolDefinitions,
}
const approved = hashBrain(build)
const changed = hashBrain({ ...build, ALL_OPERATIONS: [{ ...projectList, description: `${projectList.description} Description edit.` }] })
assert.equal(changed.legacy, approved.legacy, 'the old hash missed the description edit')
assert.notEqual(changed.current, approved.current, 'a rendered tool description edit changes the brain hash')
assert.equal(approvalHashRefusal(approved.current, approved.current), undefined)
assert.match(approvalHashRefusal(changed.current, approved.current), /approval pins/, 'the publish guard refuses a description edit')
const approvedCraft = structuredClone(craftOnly)
for (const { data } of approvedCraft.craft) data.arms.candidate.brainHash = approved.current
const forBrain = brainHash => ({ ...releaseCurrent, brainHash })
assert.deepEqual(compareRelease(releaseBoard, approvedCraft, forBrain(approved.current), reuse).fail, [])
assert.match(compareRelease(releaseBoard, approvedCraft, forBrain(changed.current), reuse).fail.join('\n'), /tested brain .*working tree/)
console.log('gate-check: a tool description edit invalidates the publish approval and old craft reuse.')

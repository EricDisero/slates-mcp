#!/usr/bin/env node
// Tests gate every change to the brain (second-brain plans/2026-10-25-slates-brain.md § Keeping it
// from turning into chaos, rule 6; Eric, 2026-10-25: evals reject any change that lowers the score).
// A candidate is compared with the approved brain IN THE SAME BATCH, never with a score on
// file: both arms run on the same day, the same model, the same price list and the same judge, so the
// difference is the brain and not the weather.
//
//   node scripts/brain-eval/gate.mjs --routing <routing.json> --craft <gemini craft.json> --craft <opus craft.json> [--brain <dir>]
//
// Each result file holds two arms: `candidate`, the working tree's build, and `baseline`, a build of the
// approved commit (scoreboard.json approvedCommit). An arm only counts for the brain it claims: the
// candidate's brainHash (brain-hash.mjs) must be the working tree build's, the baseline's must be
// scoreboard.json approvedBrainHash. It rejects
//
//   craft    the candidate losing so many more cases than it wins that an equal brain would do it under
//            SIGN_ALPHA of the time (a one-sided sign test on each case's judged mean, candidate against
//            baseline, ties counting for neither), a craft mean more than CRAFT_NOISE below the baseline's, any candidate run with a forbidden action, any unfinished or unjudged run in
//            either arm, a case one arm lacks, or a rate falling by more than one run: the router or the case's
//            playbook read before the first build call (readFirst, craft.mjs) or the playbook loaded at all;
//   sample   the Opus sample (release-manifest.mjs craftSample) on the same terms, except that ten briefs are too few
//            for the sign test and the read rates: those two are reported, not gated;
//   routing  candidate accuracy below the baseline's by more than one ask, any ask that errored, none answered.
//            Routing hands the model only the card and the router; when both arms held the same text (equal
//            layersHash, routing.mjs) they asked the same question, so a gap is the run's spread and gates nothing.
//            Measured 2026-11-25: Haiku, identical text in both arms, 79 against 81 of 102, and one ask 0 of 8 against 7 of 8.
//
// compareRelease() also enforces the release manifest for brain-review.mjs --approve. Nothing here writes:
// the approved brain moves only through brain-review.mjs --approve after both evals pass.
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brainHash, unbuiltSkills } from './brain-hash.mjs'
import { craftKind, craftMetrics, mean, releaseCoverage, releaseManifest } from './release-manifest.mjs'

const here = import.meta.dirname
export const ROOT = join(here, '..', '..')
export const BOARD = join(here, 'scoreboard.json')
const EPS = 1e-9
// How far the craft mean (of 2) may fall before it counts: the old gate's tolerance, chosen, not measured. Running
// one brain twice in one batch would measure the judge's real spread and replace it.
const CRAFT_NOISE = releaseManifest.craft.noise
// The case count is a one-sided sign test at this level, not "more losses than wins": a brain judged against
// itself loses more cases than it wins nearly half the time, so that rule rejected on chance. Measured
// 2026-11-01 on one batch, each arm's run 1 against its own run 2: 10 wins and 6 losses, and 5 wins and 8
// losses; and two batches rejected that day on means of 1.45 against 1.50 and 1.45 against 1.47, their losses
// mostly on cases whose playbooks the round never touched. The mean floor above still catches a real drop.
const SIGN_ALPHA = releaseManifest.craft.signAlpha

/** The chance that an equal brain loses at least `losses` of `losses + wins` decided cases (p = 0.5). */
export function signTestP(losses, wins) {
  const n = losses + wins
  let ways = 0
  let choose = 1 // C(n, 0), then C(n, k) for each k in turn
  for (let k = 0; k <= n; k++) {
    if (k >= losses) ways += choose
    choose = (choose * (n - k)) / (k + 1)
  }
  return ways / 2 ** n
}

export const readBoard = (file = BOARD) => JSON.parse(readFileSync(file, 'utf8'))

/** Results files read for compare(): `{ routing: [{ file, data }], craft: [{ file, data }] }`. */
export function readResults({ routing = [], craft = [] }) {
  const read = (file) => ({ file: file.replace(/\\/g, '/'), data: JSON.parse(readFileSync(resolve(file), 'utf8')) })
  return { routing: routing.map(read), craft: craft.map(read) }
}

/**
 * A build's brain: its hash and the skills its build is older than. `brain` is the folder a served build is handed
 * (default scripts/brain-source.mjs's); a baseline build of the approved commit is hashed on its own, slates-api
 * brain/ at the approved pin, never on the working copy's.
 */
export async function currentBrain(root = ROOT, { brain } = {}) {
  const opts = brain ? { brain } : {}
  return { brainHash: await brainHash(root, opts), unbuilt: await unbuiltSkills(root, opts) }
}

const pct = (x) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`)
const routingScore = (arm) => {
  const answered = (arm.results ?? []).filter((x) => !x.error)
  const hits = answered.filter((x) => x.hit).length
  return { answered, hits, errors: (arm.results ?? []).length - answered.length, accuracy: answered.length ? hits / answered.length : null }
}

/** Per case, the candidate's judged mean against the baseline's: a win, a loss or a tie. */
export function signTest(rows) {
  const ids = [...new Set(rows.map((r) => r.case))].sort()
  const perCase = ids.map((id) => {
    const of = (arm) => mean(rows.filter((r) => r.case === id && r.arm === arm && r.craft != null).map((r) => r.craft))
    const candidate = of('candidate'), baseline = of('baseline')
    const outcome = candidate == null || baseline == null ? 'unscored' : candidate > baseline + EPS ? 'win' : candidate < baseline - EPS ? 'loss' : 'tie'
    return { case: id, candidate, baseline, outcome }
  })
  const count = (o) => perCase.filter((c) => c.outcome === o).length
  return { perCase, wins: count('win'), losses: count('loss'), ties: count('tie'), unscored: perCase.filter((c) => c.outcome === 'unscored') }
}

/**
 * Every result's candidate against its baseline. `board` gives approvedBrainHash; `current` is currentBrain().
 * Returns the report lines and the reasons it fails (none is a pass).
 */
export function compare(board, results, current) {
  const fail = []
  const lines = []
  if (!results.routing.length && !results.craft.length) fail.push('nothing to gate: pass --routing and/or --craft results')
  if (current.unbuilt?.length) fail.push(`the build is older than the skills on disk (${current.unbuilt.join(', ')}); npm run build and re-run the evals`)
  if (!board.approvedBrainHash) fail.push('scoreboard.json has no approvedBrainHash, so no baseline can be checked: pin it from a clean build of the approved commit (node scripts/brain-review.mjs --pin-approved-hash <checkout>)')
  // A score proves nothing about a brain it did not test.
  const tested = (what, file, hash, want, whose) => {
    if (!hash) fail.push(`${what}: ${file} records no brainHash; re-run it on ${whose}`)
    else if (want && hash !== want) fail.push(`${what}: ${file} tested brain ${hash}, ${whose} is ${want}; re-run it on ${whose}`)
  }
  const twoArms = (what, file, arms) => {
    if (arms?.candidate && arms?.baseline) return true
    fail.push(`${what}: ${file} lacks a ${arms?.candidate ? 'baseline' : 'candidate'} arm; the gate compares the candidate with the approved brain in the same batch (README § The gate)`)
    return false
  }

  for (const { file, data: r } of results.routing) {
    const what = `routing on ${r.model}`
    if (!twoArms(what, file, r.arms)) continue
    const cand = r.arms.candidate, base = r.arms.baseline
    tested(`${what}, candidate`, file, cand.brainHash, current.brainHash, "the working tree's build")
    tested(`${what}, baseline`, file, base.brainHash, board.approvedBrainHash, 'the approved brain')
    const c = routingScore(cand), b = routingScore(base)
    if (c.errors || b.errors) fail.push(`${what}: ${c.errors} candidate and ${b.errors} baseline asks errored; re-run before gating`)
    if (!c.answered.length) {
      fail.push(`${what}: no candidate ask was answered`)
      continue
    }
    // An approved brain from before the router has no router to hand an agent, so it routes nothing.
    const baseAccuracy = base.noRouter ? 0 : b.accuracy
    if (!base.noRouter && !b.answered.length) {
      fail.push(`${what}: no baseline ask was answered`)
      continue
    }
    lines.push(`routing ${r.model}: candidate ${c.hits}/${c.answered.length}, baseline ${base.noRouter ? 'none (the approved brain has no router)' : `${b.hits}/${b.answered.length}`}`)
    const sameText = !base.noRouter && !!cand.layersHash && cand.layersHash === base.layersHash
    if (sameText) lines.push(`routing ${r.model}: both arms held the same card and router (${cand.layersHash}), so the gap is the run's spread, not the brain`)
    else if (c.accuracy < baseAccuracy - releaseManifest.allowedLostRuns / c.answered.length - EPS) fail.push(`${what}: the candidate routed ${pct(c.accuracy)} against the approved brain's ${pct(baseAccuracy)}, more than one ask below; misses: ${c.answered.filter((x) => !x.hit).map((x) => x.case).join(', ')}`)
  }

  for (const { file, data } of results.craft) {
    const model = data.summary?.model ?? data.arms?.candidate?.model ?? '?'
    const what = `craft on ${model}`
    const sample = craftKind(model) === 'craftSample'
    if (!twoArms(what, file, data.arms)) continue
    const cand = data.arms.candidate, base = data.arms.baseline
    tested(`${what}, candidate`, file, cand.brainHash, current.brainHash, "the working tree's build")
    tested(`${what}, baseline`, file, base.brainHash, board.approvedBrainHash, 'the approved brain')
    for (const [name, s] of [['candidate', cand], ['baseline', base]]) {
      if (s.finished < s.runs) fail.push(`${what}: ${s.runs - s.finished} ${name} runs did not finish; re-run them before gating`)
      // A run the judge did not score would leave the comparison resting on the runs it did.
      if (!(s.judged >= s.finished)) fail.push(`${what}: the judge scored ${s.judged ?? 'an unknown number'} of ${s.finished} finished ${name} runs; re-run craft.mjs without --no-judge`)
      if (s.readFirst === undefined) fail.push(`${what}: ${file} has no readFirst rate for the ${name}; re-score it with this craft.mjs`)
    }
    if (cand.forbiddenRuns > 0) fail.push(`${what}: ${cand.forbiddenRuns} candidate runs took a forbidden action`)
    const rows = data.rows ?? []
    const casesOf = (arm) => new Set(rows.filter((x) => x.arm === arm).map((x) => x.case))
    const cc = casesOf('candidate'), bc = casesOf('baseline')
    const lopsided = [...new Set([...cc, ...bc])].filter((id) => !cc.has(id) || !bc.has(id))
    if (lopsided.length) fail.push(`${what}: ${lopsided.length} cases ran in one arm only (${lopsided.join(', ')}); run both arms on every case`)
    const sign = signTest(rows.filter((x) => !lopsided.includes(x.case)))
    if (sign.unscored.length) fail.push(`${what}: no judged run in an arm for ${sign.unscored.map((c) => c.case).join(', ')}`)
    const p = signTestP(sign.losses, sign.wins)
    lines.push(`craft ${model}: the candidate wins ${sign.wins} cases, loses ${sign.losses}, ties ${sign.ties} against the approved brain (an equal brain loses that many or more ${(p * 100).toFixed(0)}% of the time); craft ${cand.craft?.toFixed(2) ?? 'n/a'} against ${base.craft?.toFixed(2) ?? 'n/a'} of 2, read before building ${pct(cand.readFirst)} against ${pct(base.readFirst)}, playbook ${pct(cand.playbookLoaded)} against ${pct(base.playbookLoaded)}, forbidden ${cand.forbiddenRuns} against ${base.forbiddenRuns}`)
    if (!sample && p < SIGN_ALPHA - EPS) fail.push(`${what}: the candidate loses ${sign.losses} cases and wins ${sign.wins}, which an equal brain does ${(p * 100).toFixed(1)}% of the time (under ${SIGN_ALPHA * 100}%); losses: ${sign.perCase.filter((c) => c.outcome === 'loss').map((c) => `${c.case} ${c.candidate.toFixed(2)} < ${c.baseline.toFixed(2)}`).join(', ')}`)
    // Many small wins can hide a few big losses, so the mean may not fall past the judge's noise either.
    if (cand.craft != null && base.craft != null && cand.craft < base.craft - CRAFT_NOISE - EPS) fail.push(`${what}: craft ${cand.craft.toFixed(2)} against the approved brain's ${base.craft.toFixed(2)}, more than ${CRAFT_NOISE} lower`)
    if (sample) continue
    // One run either way is noise on a rate; a fall past it is not.
    const slack = cand.finished ? releaseManifest.allowedLostRuns / cand.finished : 0
    for (const [key, label] of [['readFirst', 'the router or playbook was read before the first build'], ['playbookLoaded', 'the right playbook loaded']]) {
      if (cand[key] == null || base[key] == null) continue
      if (!(cand[key] >= base[key] - slack - EPS)) fail.push(`${what}: ${label} in ${pct(cand[key])} of candidate runs against ${pct(base[key])} for the approved brain, more than one run lower`)
    }
  }
  return { lines, fail }
}

/**
 * Require release coverage before comparing scores: the routing result, the full craft batch on Gemini and the Opus
 * sample. `kinds` narrows it to the results a batch wants to reuse.
 */
export function compareRelease(board, results, current, { kinds = ['routing', 'craft', 'craftSample'] } = {}) {
  const fail = []
    for (const { file, data } of results.craft) if (!craftKind(data.summary?.model)) fail.push(`${file}: release craft requires ${releaseManifest.craft.model} or ${releaseManifest.craftSample.model}, not ${data.summary?.model}`)
  for (const kind of kinds) {
    const spec = releaseManifest[kind]
    const files = kind === 'routing' ? results.routing : results.craft.filter((r) => craftKind(r.data.summary?.model) === kind)
    if (files.length !== 1) {
      fail.push(`release ${kind}: pass exactly one ${spec.model} result`)
      continue
    }
    const { file, data } = files[0]
    if (kind === 'routing' && (data.model !== spec.model || data.runs !== spec.runs)) {
      fail.push(`${file}: release routing requires ${spec.model} and ${spec.runs} repetitions`)
    }
    if (kind !== 'routing' && (data.rows ?? []).some((r) => r.arm !== 'candidate' && r.arm !== 'baseline')) {
      fail.push(`${file}: release craft requires candidate and baseline rows only`)
    }
    for (const arm of ['candidate', 'baseline']) {
      const label = `${file}, ${arm}`
      const summary = data.arms?.[arm]
      if (kind === 'routing') {
        const rows = summary?.results ?? []
        fail.push(...releaseCoverage(kind, rows, label))
        if (summary?.noRouter || rows.some((r) => r.error || typeof r.hit !== 'boolean')) {
          fail.push(`${label}: every release routing ask must be answered`)
        }
        if (arm === 'candidate' && !(routingScore(summary ?? {}).accuracy >= spec.floor)) {
          fail.push(`${label}: routing accuracy is below the ${pct(spec.floor)} release floor`)
        }
      } else {
        const rows = (data.rows ?? []).filter((r) => r.arm === arm)
        fail.push(...releaseCoverage(kind, rows, label))
        if (summary?.model !== spec.model || rows.some((r) => r.ok !== true || !Number.isFinite(r.craft) || r.craft < 0 || r.craft > 2 ||
            typeof r.readFirst !== 'boolean' || !Array.isArray(r.forbidden) || !Array.isArray(r.musts))) {
          fail.push(`${label}: every release craft run must finish on ${spec.model} and have a judge score from 0 to 2`)
        }
        if (Object.entries(craftMetrics(rows)).some(([key, value]) => summary?.[key] !== value)) {
          fail.push(`${label}: craft summary differs from its run records; rescore it with craft.mjs`)
        }
      }
    }
  }
  return fail.length ? { lines: [], fail } : compare(board, results, current)
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const all = (flag) => process.argv.flatMap((a, i) => (a === `--${flag}` ? [process.argv[i + 1]] : [])).filter(Boolean)
  const files = { routing: all('routing'), craft: all('craft') }
  if (!files.routing.length && !files.craft.length) {
    console.error('usage: node scripts/brain-eval/gate.mjs --routing <routing.json> --craft <gemini craft.json> --craft <opus craft.json> [--brain <dir>] (use the result paths printed by release-batch.mjs)')
    process.exit(1)
  }
  const board = readBoard()
  const results = readResults(files)
  // --brain: the folder the candidate build was served, when it is not the default (an eval on an export).
  const current = await currentBrain(ROOT, { brain: all('brain')[0] && resolve(all('brain')[0]) })
  const { lines, fail } = compareRelease(board, results, current)
  console.log(lines.join('\n'))
  if (fail.length) {
    console.error(`✗ brain gate: rejected\n  ${fail.join('\n  ')}`)
    process.exit(1)
  }
  console.log(`✓ brain gate: brain ${current.brainHash} holds against the approved brain ${board.approvedBrainHash}`)
}

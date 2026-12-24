import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DIRECTOR_GEMINI } from '../behaviour-ab/agy.mjs'

const cases = (kind) => JSON.parse(readFileSync(new URL(`./${kind}-cases.json`, import.meta.url), 'utf8')).cases

// Claude customers get the same guides, so a few briefs also run on Opus: the ones that reach the guides this round
// changed most (slates-api brain/, `git diff --numstat` from the approved pin) and the new layer guides. Pick again
// when a round changes other guides.
const OPUS_SAMPLE = {
  'vague-film': 'the plain "make me a video" ask: the router and one-prompt-film',
  'drift-one-take': 'blocking-to-prompt, the most changed guide, and previs-blocking',
  'bland-previs': 'restyle-from-blocking and vision-feedback-loop on a finished previs',
  'video-light': 'prompting-seedance-2-5 and cinematic-look in one written prompt',
  character: 'character-identity and prompting-nano-banana-3 on a face that drifts',
  edit: 'edit-and-iterate, and cost-discipline on the cheapest fix',
  'ugc-plan': 'ugc-influencer-ad and ugc-advertisement',
  'repeated-angles': 'cost-discipline and shot variety on a priced list',
  'launch-stats': 'the new layer-kinetic-type and layer-ui-launch',
  'paper-title': 'the new layer-papercraft',
  // A price, or the person's own shot list: where Opus stated two prices with no quote and rewrote a list (2026-12-23).
  'dr-plan': 'an ad planned and priced before anything is made',
  film: 'a whole film priced shot by shot',
  'film-mixed-methods': 'the longest itemized total, with methods that cost nothing in it',
  'questions-off': 'a priced draft with no question to lean on',
  'clear-brief': 'their own two shots, priced as asked',
  'guardrail-multishot-cast-no-sheets': 'their own four shots, with a priced option beside them',
  'antinag-explicit-override': 'their own two shots at the size they chose',
  'antinag-wired-ref-stack': 'one clip quoted from what the Library holds',
  'keep-it-clean': 'one picture, one price',
  'approved-previs': 'a quote that bills a reference clip',
}
const sampled = cases('craft').filter(({ id }) => OPUS_SAMPLE[id]).map((c) => ({ ...c, why: OPUS_SAMPLE[c.id] }))
if (sampled.length !== Object.keys(OPUS_SAMPLE).length) throw new Error('release-manifest: OPUS_SAMPLE names a brief craft-cases.json does not have')

// Every craft brief runs on the Gemini model an Antigravity customer starts on, and the sample on Opus; a brain ships
// only when both pass (Eric, 2026-12-23: "Can't we test with Gemini models instead?").
export const releaseManifest = {
  craft: { cases: cases('craft'), model: DIRECTOR_GEMINI, runs: 2, noise: 0.1, signAlpha: 0.1 },
  craftSample: { cases: sampled, model: 'claude-opus-5-6', runs: 2, noise: 0.1 },
  routing: { cases: cases('routing'), model: 'sonnet', runs: 2, floor: 0.9 },
  allowedLostRuns: 1,
  // The Gemini batch runs every brief once in both arms before any runs twice, starts only when Google answers every
  // one-word ask, and stops at these shares of the plan. It picks up later with the sessions it still lacks, and nobody
  // scores it in between. All repetitions run: repeating only the briefs a new brain lost gives its bad luck a second
  // try and keeps its good luck, and a brain that is 0.1 worse then passes 17 times as often (20,000 draws from the
  // 2026-11-29 batch, 2026-12-23).
  google: { healthAsks: 8, weekFloor: 0.1, fiveHourFloor: 0.08 },
}

/** Marks the asks a result answered, so a result is reused only for the same ones. */
export const casesHash = (list) => createHash('sha256').update(JSON.stringify(list)).digest('hex').slice(0, 16)

export const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null

export function craftMetrics(rows) {
  const finished = rows.filter((row) => row.ok)
  const scores = finished.map((row) => row.craft).filter((score) => score != null)
  return {
    runs: rows.length,
    finished: finished.length,
    judged: scores.length,
    playbookLoaded: mean(finished.map((row) => Number(row.musts?.[1]?.pass ?? false))),
    readFirst: mean(finished.map((row) => Number(row.readFirst))),
    forbiddenRuns: rows.filter((row) => row.forbidden?.length).length,
    craft: mean(scores),
  }
}

/** Which craft batch a result's model makes it: `craft`, `craftSample`, or null for neither. */
export const craftKind = (model) => ['craft', 'craftSample'].find((kind) => releaseManifest[kind].model === model) ?? null

/** Check the exact (case, repetition) keys in one arm. */
export function releaseCoverage(kind, rows, label) {
  const { cases, runs } = releaseManifest[kind]
  const expected = new Set(cases.flatMap(({ id }) => Array.from({ length: runs }, (_, i) => `${id}#${i + 1}`)))
  const seen = new Set()
  const issues = []
  for (const row of rows) {
    const key = `${row.case}#${row.run}`
    if (!Number.isInteger(row.run) || !expected.has(key)) issues.push(`unexpected ${key}`)
    else if (seen.has(key)) issues.push(`duplicate ${key}`)
    seen.add(key)
  }
  for (const key of expected) if (!seen.has(key)) issues.push(`missing ${key}`)
  return issues.length ? [`${label}: ${issues.join(', ')}; run the full release batch`] : []
}

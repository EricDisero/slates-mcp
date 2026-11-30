import { readFileSync } from 'node:fs'

const cases = (kind) => JSON.parse(readFileSync(new URL(`./${kind}-cases.json`, import.meta.url), 'utf8')).cases

export const releaseManifest = {
  craft: { cases: cases('craft'), model: 'claude-opus-5-5', runs: 2, noise: 0.1, signAlpha: 0.1 },
  routing: { cases: cases('routing'), model: 'sonnet', runs: 2, floor: 0.9 },
  allowedLostRuns: 1,
}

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

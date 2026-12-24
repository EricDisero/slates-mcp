#!/usr/bin/env node
// Every free check on the brain, side by side: no model, no network. `npm run check:brain`, and brain-review.mjs --approve.
import { execFile } from 'node:child_process'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const CHECKS = [
  ['packages/shared/scripts/sync-partials.mjs', '--check'],
  ['scripts/brain-lint.mjs', '--self-test'],
  ['scripts/brain-eval/tokens.mjs'],
  ['scripts/skill-copy-check.mjs'],
  ['scripts/retired-model-check.mjs'],
  ['scripts/guide-discovery-check.mjs'],
  ['scripts/guide-gate-check.mjs'],
  ['scripts/agent-surface-lockstep-check.mjs'],
  ['scripts/brain-review.mjs', '--self-test'],
]
const started = Date.now()
const results = await Promise.all(CHECKS.map((args) => new Promise((done) => {
  execFile(process.execPath, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => done({ args, error, said: (error ? stdout + stderr : stdout).trim() }))
})))
for (const { args, error, said } of results) console.log(error ? `✗ ${args.join(' ')}\n${said}` : said.split('\n').at(-1))
const failed = results.filter((r) => r.error).length
console.log(`${failed ? `✗ ${failed} of` : '✓'} ${results.length} free brain checks${failed ? ' failed' : ''}, ${Math.round((Date.now() - started) / 1000)} s`)
process.exit(failed ? 1 : 0)

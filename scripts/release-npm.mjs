#!/usr/bin/env node
// Starts the npm publish workflow (.github/workflows/publish.yml) on the commit checked out here and waits for its
// result. It publishes with GitHub's identity, so no npm token is involved; `npm run publish:all` is the path that
// uses the token in ~/.npmrc.
//
//   check   the whole run without publishing: the build, the release checks, and whether npm trusts the workflow
//   next    shared and mcp-server under the `next` tag, for a release whose server and app are not out yet
//   latest  every version the registry lacks, and `latest` moved to the versions `next` holds
//
// --self-test   two releases started at the same moment each follow, and only ever cancel, their own run
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const REPO = 'EricDisero/slates-mcp'
const WORKFLOW = 'publish.yml'
const root = join(import.meta.dirname, '..')
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' }).trim()
const stop = (why) => {
  console.error(`✗ release:npm: ${why}`)
  process.exit(1)
}

/** Starts one run and returns it. Its id is in the run's name, so another release started meanwhile is never taken for it. */
async function start({ gh, release, head, pause }) {
  const id = randomUUID()
  gh('workflow', 'run', WORKFLOW, '-R', REPO, '--ref', 'main', '-f', `release=${release}`, '-f', `id=${id}`)
  for (let i = 0; i < 30; i++) {
    await pause(2000)
    const runs = JSON.parse(gh('run', 'list', '-R', REPO, '-w', WORKFLOW, '-e', 'workflow_dispatch', '-L', '20', '--json', 'databaseId,displayTitle,headSha,url'))
    const mine = runs.find((r) => r.displayTitle.endsWith(id))
    if (!mine) continue
    if (mine.headSha === head) return mine
    gh('run', 'cancel', String(mine.databaseId), '-R', REPO)
    throw new Error(`main moved to ${mine.headSha.slice(0, 7)} while this started, so the run was cancelled; pull and start again`)
  }
  throw new Error(`GitHub took the request but shows no run yet: gh run list -R ${REPO} -w ${WORKFLOW}`)
}

if (process.argv[2] === '--self-test') {
  const runs = []
  const cancelled = []
  let main = 'aaaaaaa'
  const gh = (...args) => {
    if (args[0] === 'workflow') {
      const [release, id] = args.filter((a) => a.includes('=')).map((a) => a.split('=')[1])
      runs.unshift({ databaseId: runs.length + 1, displayTitle: `${release} ${id}`, headSha: main, url: release })
    } else if (args[1] === 'cancel') cancelled.push(args[2])
    return JSON.stringify(runs)
  }
  const pause = () => new Promise((resolve) => setImmediate(resolve))
  const go = (release, head) => start({ gh, release, head, pause })
  const both = await Promise.all([go('check', main), go('next', main)])
  assert.deepEqual(both.map((r) => r.url), ['check', 'next'], 'each follows its own run')
  const first = go('next', main)
  main = 'bbbbbbb'
  const late = go('check', 'aaaaaaa')
  assert.equal((await first).databaseId, 3)
  await assert.rejects(late, /main moved to bbbbbbb/)
  assert.deepEqual(cancelled, ['4'], 'a run on the wrong commit is cancelled, and only by the release that started it')
  console.log('✓ release:npm self-test')
  process.exit(0)
}

const release = process.argv[2]
if (process.argv.length !== 3 || !['check', 'next', 'latest'].includes(release)) stop('usage: npm run release:npm -- <check|next|latest>')

// The workflow builds what GitHub's main holds, so anything only on this machine would be left out.
const head = run('git', 'rev-parse', 'HEAD')
const main = run('git', 'ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0]
if (head !== main) stop(`this checkout is at ${head.slice(0, 7)} and GitHub's main is at ${main.slice(0, 7)}; publish from the commit main holds`)

const started = await start({
  gh: (...args) => run('gh', ...args),
  release,
  head,
  pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}).catch((e) => stop(e.message))
const id = String(started.databaseId)
console.log(`${release}: ${started.url}`)

try {
  execFileSync('gh', ['run', 'watch', id, '-R', REPO, '--exit-status', '--compact', '-i', '15'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
} catch {
  stop(`the run did not succeed, or could not be followed. Why: gh run view ${id} -R ${REPO} --log-failed`)
}
console.log(`✓ ${release} finished`)
// slate's release-shared.mjs compares the published files with this checkout's build byte for byte, and an incremental
// tsc orders some type unions differently from the workflow's fresh one.
if (release !== 'check') console.log('Before the desktop build: npm run clean && npm run build')

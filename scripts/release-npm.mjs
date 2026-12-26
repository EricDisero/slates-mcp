#!/usr/bin/env node
// Starts the npm publish workflow (.github/workflows/publish.yml) on the commit checked out here and waits for its
// result. It publishes with GitHub's identity, so no npm token is involved; `npm run publish:all` is the path that
// uses the token in ~/.npmrc.
//
//   check   the whole run without publishing: the build, the release checks, and whether npm trusts the workflow
//   next    shared and mcp-server under the `next` tag, for a release whose server and app are not out yet
//   latest  every version the registry lacks, and `latest` moved to the versions `next` holds
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const REPO = 'EricDisero/slates-mcp'
const WORKFLOW = 'publish.yml'
const root = join(import.meta.dirname, '..')
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' }).trim()
const stop = (why) => {
  console.error(`✗ release:npm: ${why}`)
  process.exit(1)
}

const release = process.argv[2]
if (process.argv.length !== 3 || !['check', 'next', 'latest'].includes(release)) stop('usage: npm run release:npm -- <check|next|latest>')

// The workflow builds what GitHub's main holds, so anything only on this machine would be left out.
const head = run('git', 'rev-parse', 'HEAD')
const main = run('git', 'ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0]
if (head !== main) stop(`this checkout is at ${head.slice(0, 7)} and GitHub's main is at ${main.slice(0, 7)}; publish from the commit main holds`)

const runs = () => JSON.parse(run('gh', 'run', 'list', '-R', REPO, '-w', WORKFLOW, '-e', 'workflow_dispatch', '-L', '20', '--json', 'databaseId,headSha,url'))
const before = new Set(runs().map((r) => r.databaseId))
run('gh', 'workflow', 'run', WORKFLOW, '-R', REPO, '--ref', 'main', '-f', `release=${release}`)

let started
for (let i = 0; i < 30 && !started; i++) {
  await new Promise((resolve) => setTimeout(resolve, 2000))
  started = runs().find((r) => !before.has(r.databaseId))
}
if (!started) stop(`GitHub took the request but shows no run yet: gh run list -R ${REPO} -w ${WORKFLOW}`)
const id = String(started.databaseId)
if (started.headSha !== head) {
  run('gh', 'run', 'cancel', id, '-R', REPO)
  stop(`main moved to ${started.headSha.slice(0, 7)} while this started, so the run was cancelled; pull and start again`)
}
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

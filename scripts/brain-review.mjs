#!/usr/bin/env node
// The routing and craft evals decide whether a brain ships (second-brain context/decisions-log.md,
// "2026-11-28: Slates brain changes ship on the eval gate, without Eric's sign-off").
// --approve requires both eval results for the exact brain and check:brain on the API commit before moving the pins.
// --check guards shared's prepublishOnly and refuses unapproved commits, dirty files, stale builds and pin drift.
// --pin-approved-hash <checkout> [--baseline-brain <dir>] bootstraps a missing baseline hash from its own build.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOARD, ROOT, compareRelease, currentBrain, readBoard, readResults } from './brain-eval/gate.mjs'
import { brainHashes, unbuiltSkills } from './brain-eval/brain-hash.mjs'
import { brainDir } from './brain-source.mjs'

const BOARD_PATH = 'scripts/brain-eval/scoreboard.json'
const API_PIN = 'brain-approved.json'
const MCP_WATCHED = [
  'packages/shared/skills', 'scripts/brain-shape.json', BOARD_PATH,
  'packages/shared/src/prompts/agent-doctrine.ts', 'packages/shared/src/prompts/brain.ts',
  'packages/shared/src/prompts/guide-discovery.ts',
]
const API_ACCESS = ['src/lib/brain.ts', 'src/lib/brain-notice.ts', 'src/lib/brain-served.ts', 'src/routes/brain.ts', 'src/routes/members.ts']
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const lines = (s) => s.split(/\r?\n/).filter(Boolean)
const approvalKeys = ['approvedCommit', 'approvedApiCommit', 'approvedBrainHash', 'approvedHashIncludesCatalog']
const require = createRequire(import.meta.url)

function jsonAt(cwd, rev, path) {
  try { return JSON.parse(git(cwd, 'show', `${rev}:${path}`)) } catch { return null }
}

// A commit recording an approval is exempt from --check. Keep accepting the previous receipt format.
function isApproval(cwd, commit, path, board, pin, isApi) {
  if (!board.lastApproval?.gate?.length) return false
  const now = jsonAt(cwd, commit, path)
  if (!now) return false
  if (isApi) return now.commit === board.approvedApiCommit && now.approvedBrainHash === board.approvedBrainHash && now.servedHash === pin.servedHash
  const before = jsonAt(cwd, `${commit}^`, path)
  return approvalKeys.every((key) => now[key] === board[key]) &&
    JSON.stringify(now.lastApproval) === JSON.stringify(board.lastApproval) &&
    now.lastApproval.from === before?.approvedCommit
}

// A comment edit in the access code changes no entitlement. Opening or closing a block can change code.
function commentOnly(diff) {
  const changed = lines(diff).filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l)).map((l) => l.slice(1).trim())
  return changed.length > 0 && changed.every((l) => !l.includes('/*') && !l.includes('*/') && (l === '' || l.startsWith('//') || /^\*( |$)/.test(l)))
}

function pending(cwd, from, watched, path, board, pin, isApi = false) {
  return lines(git(cwd, 'log', '--reverse', '--format=%H%x09%h %s', `${from}..HEAD`, '--', ...watched)).flatMap((line) => {
    const [commit, label] = line.split('\t', 2)
    const files = lines(git(cwd, 'show', '--name-only', '--format=', commit, '--', ...watched))
    if (files.length === 1 && files[0] === path && isApproval(cwd, commit, path, board, pin, isApi)) return []
    if (isApi && files.every((file) => API_ACCESS.includes(file)) &&
        commentOnly(git(cwd, 'show', '--format=', '-U0', commit, '--', ...watched))) return []
    return [{ label: isApi ? `slates-api ${label}` : label, pin: files.includes(path) }]
  })
}

const tscDry = (dir) => execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--build', 'packages/shared', '--dry'], { cwd: dir, encoding: 'utf8' })

export function approvalHashRefusal(current, approved) {
  if (current !== approved) return `this build hands agents brain ${current}, approval pins ${approved}`
}

/** Upgrade only the comparison baseline when a pin predates the tool catalog. */
export async function releaseBaselineHash(dir, brain, board) {
  const hashes = await brainHashes(dir, { brain })
  if ((await unbuiltSkills(dir, { brain })).length || tscDry(dir).includes('would build project')) {
    throw new Error('the approved baseline build is stale; rebuild it before running the release batch')
  }
  if (hashes.current === board.approvedBrainHash) return hashes.current
  if (board.approvedHashIncludesCatalog || hashes.legacy !== board.approvedBrainHash) {
    throw new Error(`the baseline build is brain ${hashes.current}, approval pins ${board.approvedBrainHash}`)
  }
  const paths = ['packages/shared', 'package.json', 'package-lock.json', 'tsconfig.json']
  const pinned = git(ROOT, 'rev-parse', board.approvedCommit).trim()
  if (git(dir, 'rev-parse', 'HEAD').trim() !== pinned ||
      git(dir, 'status', '--porcelain', '--untracked-files=all', '--', ...paths).trim()) {
    throw new Error(`catalog hash migration requires a clean build of approved MCP commit ${board.approvedCommit}`)
  }
  return hashes.current
}

async function builtBrain(dir = ROOT, brain) {
  try {
    return await currentBrain(dir, { brain })
  } catch (error) {
    return { error: `no build to hash under ${dir} (${String(error?.message ?? error).split('\n')[0]}); npm run build first` }
  }
}

const servedHashAt = (api, commit) => execFileSync(process.execPath, ['scripts/brain-snapshot.mjs', '--served-hash', commit], { cwd: api, encoding: 'utf8' }).trim()

/** Exercise the prospective pin without changing either repo's live pins or API snapshot. */
export function checkCandidateApi({ api, apiHead, current }) {
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'slates-brain-check-'))
  const checkout = join(scratch, 'slates-api')
  const candidateMcp = join(scratch, 'slates-mcp')
  const env = { ...process.env, SLATES_API_DIR: checkout, SLATES_MCP_DIR: candidateMcp }
  const opts = { cwd: checkout, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  const npm = (...args) => process.platform === 'win32'
    ? execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], opts)
    : execFileSync('npm', args, opts)
  let action = 'git worktree add --detach'
  let added = false
  let outcome
  try {
    git(api, 'worktree', 'add', '--detach', checkout, apiHead)
    added = true
    action = 'npm ci --no-bin-links --no-audit --no-fund'
    npm('ci', '--no-bin-links', '--no-audit', '--no-fund')
    // Overlay the candidate @slatesvideo/shared build into the scratch API worktree so a coordinated
    // model + brain release can pass check:brain before shared is published to npm.
    const candidateShared = join(ROOT, 'packages', 'shared')
    const targetShared = join(checkout, 'node_modules', '@slatesvideo', 'shared')
    rmSync(targetShared, { recursive: true, force: true })
    mkdirSync(targetShared, { recursive: true })
    for (const part of ['dist', 'skills', 'exports', 'package.json']) {
      const from = join(candidateShared, part)
      if (existsSync(from)) cpSync(from, join(targetShared, part), { recursive: true })
    }
    action = 'node scripts/brain-snapshot.mjs'
    const approvedBrainHash = current.brainHash
    const servedHash = servedHashAt(checkout, apiHead)
    const writeJson = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
    mkdirSync(join(candidateMcp, 'scripts', 'brain-eval'), { recursive: true })
    writeJson(join(candidateMcp, BOARD_PATH), { approvedApiCommit: apiHead, approvedBrainHash })
    writeJson(join(checkout, API_PIN), { commit: apiHead, approvedBrainHash, servedHash })
    // Snapshot and lint share SLATES_MCP_DIR. The scratch scoreboard supplies the candidate pin,
    // while the lint still imports the canonical MCP checks and their dependencies.
    const lint = pathToFileURL(join(ROOT, 'scripts', 'served-guide-lint.mjs')).href
    writeFileSync(join(candidateMcp, 'scripts', 'served-guide-lint.mjs'), `export * from ${JSON.stringify(lint)}\n`)
    const syncPartials = pathToFileURL(join(ROOT, 'packages', 'shared', 'scripts', 'sync-partials.mjs')).href
    mkdirSync(join(candidateMcp, 'packages', 'shared', 'scripts'), { recursive: true })
    writeFileSync(join(candidateMcp, 'packages', 'shared', 'scripts', 'sync-partials.mjs'), `import ${JSON.stringify(syncPartials)}\n`)
    execFileSync(process.execPath, ['scripts/brain-snapshot.mjs'], opts)
    action = 'npm run check:brain'
    npm('run', 'check:brain')
    console.log(`✓ slates-api check:brain passed at ${apiHead.slice(0, 12)}`)
    outcome = { servedHash }
  } catch (error) {
    const cause = [error.stderr, error.stdout].filter(Boolean).join('\n').trim()
    outcome = { refusal: `slates-api ${apiHead.slice(0, 12)}: ${action} failed\n${cause || error.message}\nRun node scripts/brain-snapshot.mjs and npm run check:brain from a clean checkout of that candidate commit with its candidate pin.` }
  }
  if (added) {
    if (dirname(realpathSync(checkout)) !== realpathSync(scratch) ||
        readdirSync(checkout, { recursive: true, withFileTypes: true }).some((entry) => entry.isSymbolicLink())) {
      throw new Error(`Cannot safely remove the brain check worktree at ${checkout}; inspect its links before removing it.`)
    }
    git(api, 'worktree', 'remove', '--force', checkout)
  }
  rmSync(scratch, { recursive: true, force: true })
  return outcome
}

/** Shared preflight for a release batch, approval and the npm publish guard. */
export async function buildRefusals() {
  if (process.env.SLATES_API_DIR) process.env.SLATES_BRAIN_DIR = join(resolve(process.env.SLATES_API_DIR), 'brain')
  let brain
  try { brain = brainDir({ optional: true }) } catch { /* A standalone or relocated checkout needs an API path. */ }
  if (!brain || !existsSync(join(dirname(brain), API_PIN))) {
    return { refuse: ['slates-api is missing. Check out slates-api beside slates-mcp or set SLATES_API_DIR to its checkout.'] }
  }
  const api = dirname(brain)
  const apiWatched = [basename(brain), ...API_ACCESS, API_PIN]
  const pinFile = join(api, API_PIN)
  const board = readBoard()
  const pin = JSON.parse(readFileSync(pinFile, 'utf8'))
  const refuse = []
  const mcpHead = git(ROOT, 'rev-parse', '--short', 'HEAD').trim()
  // Ignore Remote-only commits. Include the prior pin receipt so it falls behind the new pin
  // even when this approval changes only the shared package.
  const apiHead = git(api, 'log', '-1', '--format=%H', `${pin.commit}..HEAD`, '--', ...apiWatched).trim() || pin.commit
  const dirty = [
    ...lines(git(ROOT, 'status', '--porcelain', '--', 'packages/shared', ...MCP_WATCHED)).map((line) => line.slice(3)),
    ...lines(git(api, 'status', '--porcelain', '--', ...apiWatched)).map((line) => `slates-api/${line.slice(3)}`),
  ]
  if (dirty.length) refuse.push(`commit or revert the uncommitted brain files: ${dirty.join(', ')}`)
  if (pin.commit !== board.approvedApiCommit || pin.approvedBrainHash !== board.approvedBrainHash) {
    refuse.push('brain-approved.json and scoreboard.json disagree; both pins must move together through --approve')
  }
  if (pin.servedHash !== servedHashAt(api, pin.commit)) refuse.push('brain-approved.json servedHash differs from the pinned brain')
  const commits = [
    ...pending(ROOT, board.approvedCommit, MCP_WATCHED, BOARD_PATH, board, pin),
    ...pending(api, pin.commit, apiWatched, API_PIN, board, pin, true),
  ]
  const pinEdits = commits.filter((c) => c.pin)
  if (pinEdits.length) refuse.push(`approval pins changed outside --approve: ${pinEdits.map((c) => c.label).join(', ')}`)
  const current = await builtBrain(ROOT, brain)
  if (current.error) refuse.push(current.error)
  else if (current.unbuilt.length) refuse.push(`the build is older than the skills on disk (${current.unbuilt.join(', ')}); npm run build first`)
  // Skill comparison alone cannot catch committed TypeScript changes made since the build.
  if (tscDry(ROOT).includes('would build project')) refuse.push('the shared TypeScript build is stale; npm run build first')
  return { refuse, commits, current, board, pin, pinFile, api, apiHead, mcpHead }
}

const argv = process.argv
// npm can invoke this from packages/shared, with a different spelling of the script's path on Windows.
const realPath = (p) => process.platform === 'win32' ? realpathSync(p).toLowerCase() : realpathSync(p)
const isMain = realPath(resolve(argv[1] ?? '.')) === realPath(fileURLToPath(import.meta.url))
const flagAll = (name) => argv.flatMap((a, i) => a === `--${name}` && argv[i + 1] ? [argv[i + 1]] : [])
const stop = (reasons) => {
  console.error(`✗ brain approval: ${reasons.join('\n  ')}`)
  process.exit(1)
}

if (isMain && argv.includes('--check')) {
  const { refuse, commits, current, board } = await buildRefusals()
  if (!current) stop(refuse)
  if (commits.length) refuse.push(`brain commits awaiting eval approval since ${board.approvedCommit}:\n    ${commits.map((c) => c.label).join('\n    ')}`)
  const hashRefusal = !current.error && approvalHashRefusal(current.brainHash, board.approvedBrainHash)
  if (hashRefusal) refuse.push(hashRefusal)
  if (refuse.length) stop([...refuse, 'Run scripts/brain-eval/release-batch.mjs, then --approve.'])
  console.log(`✓ brain approval: this build matches the approved brain (${board.approvedCommit}, brain ${current.brainHash})`)
} else if (isMain && argv.includes('--pin-approved-hash')) {
  const board = readBoard()
  const approved = board.approvedCommit
  // The baseline build's source must match the approved commit byte for byte.
  const dir = resolve(flagAll('pin-approved-hash')[0] ?? '')
  const refuse = []
  const sources = lines(git(ROOT, 'ls-tree', '-r', '--name-only', approved, '--', 'packages/shared/skills', 'packages/shared/src', 'packages/shared/scripts'))
  const differs = sources.filter((p) => {
    try { return !readFileSync(join(dir, p)).equals(execFileSync('git', ['show', `${approved}:${p}`], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })) } catch { return true }
  })
  if (!sources.length) refuse.push(`the approved commit ${approved} has no packages/shared sources`)
  if (differs.length) refuse.push(`${dir} is not the approved commit ${approved}: ${differs.length} source files differ or are missing (${differs.slice(0, 5).join(', ')})`)
  const built = await builtBrain(dir, flagAll('baseline-brain')[0])
  if (built.error) refuse.push(built.error)
  else if (built.unbuilt.length) refuse.push(`the build in ${dir} is older than its skills (${built.unbuilt.join(', ')}); npm run build there`)
  if (board.approvedBrainHash && !built.error && board.approvedBrainHash !== built.brainHash) refuse.push(`scoreboard.json already pins ${board.approvedBrainHash}; only --approve moves it`)
  if (refuse.length) stop(['approved brain hash not pinned', ...refuse])
  board.approvedBrainHash = built.brainHash
  board.approvedHashIncludesCatalog = true
  writeFileSync(BOARD, JSON.stringify(board, null, 2) + '\n')
  console.log(`✓ brain approval: ${approved} hands agents brain ${built.brainHash}; pinned`)
} else if (isMain && argv.includes('--approve')) {
  const ericOverride = flagAll('eric-override')[0]?.trim() || ''
  const files = { routing: flagAll('routing'), craft: flagAll('craft') }
  if (!ericOverride && (!files.craft.length || !files.routing.length)) {
    stop(['--approve requires --craft <gemini craft.json> --craft <opus craft.json> and --routing <routing.json> (or --eric-override "<reason>" on Eric\'s explicit instruction)'])
  }
  const preflight = await buildRefusals()
  const { refuse, current, board, pin, pinFile, apiHead, mcpHead } = preflight
  if (refuse.length) stop(['not approved', ...refuse])
  let gate
  if (ericOverride) {
    gate = { lines: [`eric-override: ${ericOverride}`], fail: [] }
    console.log(gate.lines[0])
  } else {
    let comparisonBoard = board
    if (!board.approvedHashIncludesCatalog || argv.includes('--baseline') || argv.includes('--baseline-brain')) {
      const [baseline] = flagAll('baseline')
      const [baselineBrain] = flagAll('baseline-brain')
      if (!baseline || !baselineBrain) stop(['pass --baseline and --baseline-brain together to verify the release baseline build'])
      try {
        comparisonBoard = { ...board, approvedBrainHash: await releaseBaselineHash(resolve(baseline), resolve(baselineBrain), board) }
      } catch (error) {
        stop(['not approved', error.message])
      }
    }
    gate = compareRelease(comparisonBoard, readResults(files), current)
    if (gate.lines.length) console.log(gate.lines.join('\n'))
    if (gate.fail.length) stop(['not approved', ...gate.fail.map((f) => `gate: ${f}`)])
  }
  const { servedHash, refusal } = checkCandidateApi(preflight)
  if (refusal) stop(['not approved', refusal])

  board.lastApproval = { from: board.approvedCommit, gate: gate.lines }
  board.approvedCommit = mcpHead
  board.approvedBrainHash = current.brainHash
  board.approvedHashIncludesCatalog = true
  board.approvedApiCommit = apiHead
  board.approvedOn = new Date().toISOString().slice(0, 10)
  delete board.firstBaseline
  board.about = "The approved brain's slates-mcp commit, slates-api commit and brain hash. brain-review.mjs --approve moves both repos' pins after the routing and craft evals and the candidate API's check:brain pass. lastApproval records the previous slates-mcp pin and the gate's report."
  pin.about = "The slates-api commit whose brain/ is served. scripts/brain-snapshot.mjs checks this pin against the slates-mcp scoreboard and verifies servedHash before exporting the files. brain-review.mjs --approve moves both pins after the routing and craft evals and the candidate API's check:brain pass."
  pin.commit = apiHead
  pin.approvedOn = board.approvedOn
  pin.approvedBrainHash = current.brainHash
  pin.servedHash = servedHash
  pin.standsFor = `the approved brain with slates-mcp ${mcpHead} (brain ${current.brainHash})`
  const previousBoard = readFileSync(BOARD)
  writeFileSync(BOARD, JSON.stringify(board, null, 2) + '\n')
  try {
    writeFileSync(pinFile, JSON.stringify(pin, null, 2) + '\n')
  } catch (error) {
    writeFileSync(BOARD, previousBoard)
    throw error
  }
  console.log(`✓ brain approval: ${mcpHead} here and ${apiHead.slice(0, 7)} in slates-api (brain ${current.brainHash}). Rebuild the plugins and commit the scoreboard and API pin.`)
} else if (isMain) {
  console.error('usage: brain-review.mjs --check | --approve --craft <gemini craft.json> --craft <opus craft.json> --routing <routing.json> [--baseline <checkout> --baseline-brain <dir>] | --pin-approved-hash <checkout> [--baseline-brain <dir>]')
  process.exit(2)
}

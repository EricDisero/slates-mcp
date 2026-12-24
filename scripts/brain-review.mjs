#!/usr/bin/env node
// A brain change ships like a code change (second-brain context/decisions-log.md; scripts/brain-eval/README.md): a reason,
// the free checks, a push. No model runs here and no result file is read.
//   --approve --why "<reason>"  moves both repos' pins to the committed brain, once the builds are current and the free
//                               checks pass here (brain-check.mjs) and on the slates-api commit (its check:brain)
//   --back                      moves both pins to the approval before this one; a second --back returns
//   --check                     guards shared's prepublishOnly: refuses unapproved commits, dirty files, stale builds and pin drift
//   --self-test                 the pins survive an approval, an undo and its undo
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { brainHash, unbuiltSkills } from './brain-eval/brain-hash.mjs'
import { brainDir } from './brain-source.mjs'

const ROOT = join(import.meta.dirname, '..')
const BOARD_PATH = 'scripts/brain-eval/scoreboard.json'
const BOARD = join(ROOT, BOARD_PATH)
const API_PIN = 'brain-approved.json'
const MCP_WATCHED = [
  'packages/shared/skills', 'scripts/brain-shape.json', BOARD_PATH,
  'packages/shared/src/prompts/agent-doctrine.ts', 'packages/shared/src/prompts/brain.ts',
  'packages/shared/src/prompts/guide-discovery.ts',
]
const API_ACCESS = ['src/lib/brain.ts', 'src/lib/brain-notice.ts', 'src/lib/brain-served.ts', 'src/routes/brain.ts', 'src/routes/members.ts']
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const lines = (s) => s.split(/\r?\n/).filter(Boolean)
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
const require = createRequire(import.meta.url)

function jsonAt(cwd, rev, path) {
  try { return JSON.parse(git(cwd, 'show', `${rev}:${path}`)) } catch { return null }
}

// A commit that only records an approval or an undo is exempt from --check: it says which pin it moved from, and that is
// the pin the commit before it held. (The slates-api receipt of 2026-12-21 and earlier names no pin; it stands while current, and only where the pin moved.)
function isReceipt(cwd, commit, path, pin, isApi) {
  const now = jsonAt(cwd, commit, path)
  const before = jsonAt(cwd, `${commit}^`, path)
  if (!now || !before) return false
  if (isApi) return now.movedFrom ? now.movedFrom === before.commit : now.commit !== before.commit && ['commit', 'approvedBrainHash', 'servedHash'].every((key) => now[key] === pin[key])
  return !!(now.lastApproval?.why || now.lastApproval?.gate?.length) && now.lastApproval.from === before.approvedCommit
}

// A comment edit in the access code changes no entitlement. Opening or closing a block can change code.
function commentOnly(diff) {
  const changed = lines(diff).filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l)).map((l) => l.slice(1).trim())
  return changed.length > 0 && changed.every((l) => !l.includes('/*') && !l.includes('*/') && (l === '' || l.startsWith('//') || /^\*( |$)/.test(l)))
}

function pending(cwd, from, watched, path, pin, isApi = false) {
  return lines(git(cwd, 'log', '--reverse', '--format=%H%x09%h %s', `${from}..HEAD`, '--', ...watched)).flatMap((line) => {
    const [commit, label] = line.split('\t', 2)
    const files = lines(git(cwd, 'show', '--name-only', '--format=', commit, '--', ...watched))
    if (files.length === 1 && files[0] === path && isReceipt(cwd, commit, path, pin, isApi)) return []
    if (isApi && files.every((file) => API_ACCESS.includes(file)) &&
        commentOnly(git(cwd, 'show', '--format=', '-U0', commit, '--', ...watched))) return []
    return [{ label: isApi ? `slates-api ${label}` : label, pin: files.includes(path) }]
  })
}

const tscDry = (dir) => execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--build', 'packages/shared', '--dry'], { cwd: dir, encoding: 'utf8' })

export function approvalHashRefusal(current, approved) {
  if (current !== approved) return `this build hands agents brain ${current}, approval pins ${approved}`
}

/** The build's hash and the skills it is older than. */
async function builtBrain(dir, brain) {
  try {
    return { brainHash: await brainHash(dir, { brain }), unbuilt: await unbuiltSkills(dir, { brain }) }
  } catch (error) {
    return { error: `no build to hash under ${dir} (${String(error?.message ?? error).split('\n')[0]}); npm run build first` }
  }
}

const servedHashAt = (api, commit) => execFileSync(process.execPath, ['scripts/brain-snapshot.mjs', '--served-hash', commit], { cwd: api, encoding: 'utf8' }).trim()

/** Exercise the prospective pin without changing either repo's live pins or API snapshot. */
function checkCandidateApi({ api, apiHead, current }) {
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

/** The slates-api brain folder beside this checkout, or null. */
function pairedBrain() {
  if (process.env.SLATES_API_DIR) process.env.SLATES_BRAIN_DIR = join(resolve(process.env.SLATES_API_DIR), 'brain')
  let brain
  try { brain = brainDir({ optional: true }) } catch { /* A standalone or relocated checkout needs an API path. */ }
  return brain && existsSync(join(dirname(brain), API_PIN)) ? brain : null
}
const NO_API = 'slates-api is missing. Check out slates-api beside slates-mcp or set SLATES_API_DIR to its checkout.'

/** What stands in the way of an approval or an npm publish. */
async function buildRefusals() {
  const brain = pairedBrain()
  if (!brain) return { refuse: [NO_API] }
  const api = dirname(brain)
  const apiWatched = [basename(brain), ...API_ACCESS, API_PIN]
  const pinFile = join(api, API_PIN)
  const board = readJson(BOARD)
  const pin = readJson(pinFile)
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
    refuse.push('brain-approved.json and scoreboard.json disagree; both pins move together, through --approve or --back')
  }
  if (pin.servedHash !== servedHashAt(api, pin.commit)) refuse.push('brain-approved.json servedHash differs from the pinned brain')
  const commits = [
    ...pending(ROOT, board.approvedCommit, MCP_WATCHED, BOARD_PATH, pin),
    ...pending(api, pin.commit, apiWatched, API_PIN, pin, true),
  ]
  const pinEdits = commits.filter((c) => c.pin)
  if (pinEdits.length) refuse.push(`approval pins changed outside --approve and --back: ${pinEdits.map((c) => c.label).join(', ')}`)
  const current = await builtBrain(ROOT, brain)
  if (current.error) refuse.push(current.error)
  else if (current.unbuilt.length) refuse.push(`the build is older than the skills on disk (${current.unbuilt.join(', ')}); npm run build first`)
  // Skill comparison alone cannot catch committed TypeScript changes made since the build.
  if (tscDry(ROOT).includes('would build project')) refuse.push('the shared TypeScript build is stale; npm run build first')
  return { refuse, commits, current, board, pin, pinFile, api, apiHead, mcpHead }
}

const BOARD_KEYS = ['approvedCommit', 'approvedBrainHash', 'approvedApiCommit', 'approvedOn']
const PIN_KEYS = ['commit', 'approvedOn', 'approvedBrainHash', 'servedHash', 'standsFor']
const pick = (from, keys) => Object.fromEntries(keys.map((key) => [key, from[key]]))
const BOARD_ABOUT = "The approved brain's slates-mcp commit, slates-api commit and brain hash. brain-review.mjs --approve moves both repos' pins once the free checks pass, --back returns them to `previous`."
const PIN_ABOUT = 'The slates-api commit whose brain/ is served. scripts/brain-snapshot.mjs checks this pin against the slates-mcp scoreboard and verifies servedHash before exporting the files. Only slates-mcp brain-review.mjs moves it: --approve, or --back to `previous`.'

/** Both pins after an approval, each keeping the one it replaces. */
function approvedPins({ board, pin }, { mcp, api, hash, servedHash, on, why }) {
  return {
    board: { about: BOARD_ABOUT, approvedCommit: mcp, approvedBrainHash: hash, approvedApiCommit: api, approvedOn: on, lastApproval: { from: board.approvedCommit, why }, previous: pick(board, BOARD_KEYS) },
    pin: { about: PIN_ABOUT, commit: api, approvedOn: on, approvedBrainHash: hash, servedHash, standsFor: `the approved brain with slates-mcp ${mcp} (brain ${hash})`, movedFrom: pin.commit, previous: pick(pin, PIN_KEYS) },
  }
}

/**
 * Both pins on the approval before this one. `undone` names the brain taken back, so slates-api can deploy without it
 * (its brain-route-check.mjs refuses a bump guide nobody is served); going forward again clears it.
 */
function previousPins({ board, pin }) {
  if (!board.previous || !pin.previous) throw new Error('these pins hold no approval before this one')
  if (board.previous.approvedApiCommit !== pin.previous.commit || board.previous.approvedBrainHash !== pin.previous.approvedBrainHash) throw new Error('the two pins name different previous approvals')
  const forward = pin.undone === pin.previous.commit
  const { undone: _undone, ...rest } = pin
  return {
    board: { ...board, ...board.previous, lastApproval: { from: board.approvedCommit, why: `${forward ? 'returned to' : 'undone, back to'} the brain approved ${board.previous.approvedOn}` }, previous: pick(board, BOARD_KEYS) },
    pin: { ...rest, ...pin.previous, movedFrom: pin.commit, ...(forward ? {} : { undone: pin.commit }), previous: pick(pin, PIN_KEYS) },
  }
}

/** Write both pins, or neither. */
function writePins(pinFile, next) {
  const was = readFileSync(BOARD)
  writeJson(BOARD, next.board)
  try { writeJson(pinFile, next.pin) } catch (error) {
    writeFileSync(BOARD, was)
    throw error
  }
}

function selfTest() {
  const start = {
    board: { about: '', approvedCommit: 'm1', approvedBrainHash: 'h1', approvedApiCommit: 'a1', approvedOn: '2026-12-01', lastApproval: { from: 'm0', gate: ['old'] } },
    pin: { about: '', commit: 'a1', approvedOn: '2026-12-01', approvedBrainHash: 'h1', servedHash: 's1', standsFor: 'one' },
  }
  const held = ({ board, pin }) => ({ board: pick(board, BOARD_KEYS), pin: pick(pin, PIN_KEYS) })
  const approved = approvedPins(start, { mcp: 'm2', api: 'a2', hash: 'h2', servedHash: 's2', on: '2026-12-24', why: 'a reason' })
  assert.deepEqual(held({ board: approved.board.previous, pin: approved.pin.previous }), held(start), 'an approval keeps the one it replaces')
  const back = previousPins(approved)
  assert.deepEqual(held(back), held(start), '--back holds the earlier approval exactly')
  assert.equal(back.pin.undone, 'a2', 'and names what it took back')
  assert.equal(back.board.lastApproval.from, 'm2')
  const forward = previousPins(back)
  assert.deepEqual(held(forward), held(approved), 'a second --back returns to the later one')
  assert.ok(!('undone' in forward.pin))
  assert.throws(() => previousPins(start), /no approval before/)
  assert.throws(() => previousPins({ board: approved.board, pin: { ...approved.pin, previous: { ...approved.pin.previous, commit: 'a9' } } }), /different previous/)
  assert.throws(() => approvalReason(['--approve']), /needs --why/)
  assert.throws(() => approvalReason(['--approve', '--why', '  ']), /needs --why/)
  assert.equal(approvalReason(['--approve', '--why', 'captions were grouped']), 'captions were grouped')
  console.log('✓ brain pins: an approval, its undo and the undo of that each hold exactly what they should; no approval without a reason')
}

/** Why this brain ships: a real miss, a provider's docs, Eric's word. */
function approvalReason(args) {
  const why = args[args.indexOf('--why') + 1]?.trim()
  if (!args.includes('--why') || !why || why.startsWith('--')) throw new Error('--approve needs --why "<reason>": the miss, the provider page or the word this change comes from')
  return why
}

const argv = process.argv
// npm can invoke this from packages/shared, with a different spelling of the script's path on Windows.
const realPath = (p) => process.platform === 'win32' ? realpathSync(p).toLowerCase() : realpathSync(p)
const isMain = realPath(resolve(argv[1] ?? '.')) === realPath(fileURLToPath(import.meta.url))
const stop = (reasons) => {
  console.error(`✗ brain approval: ${reasons.join('\n  ')}`)
  process.exit(1)
}

if (isMain && argv.includes('--check')) {
  const { refuse, commits, current, board } = await buildRefusals()
  if (!current) stop(refuse)
  if (commits.length) refuse.push(`brain commits awaiting approval since ${board.approvedCommit}:\n    ${commits.map((c) => c.label).join('\n    ')}`)
  const hashRefusal = !current.error && approvalHashRefusal(current.brainHash, board.approvedBrainHash)
  if (hashRefusal) refuse.push(hashRefusal)
  if (refuse.length) stop([...refuse, 'Then: node scripts/brain-review.mjs --approve --why "<reason>"'])
  console.log(`✓ brain approval: this build matches the approved brain (${board.approvedCommit}, brain ${current.brainHash})`)
} else if (isMain && argv.includes('--approve')) {
  let why
  try { why = approvalReason(argv) } catch (error) { stop([error.message]) }
  const preflight = await buildRefusals()
  const { refuse, current, board, pin, pinFile, apiHead, mcpHead } = preflight
  if (refuse.length) stop(['not approved', ...refuse])
  try {
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'brain-check.mjs')], { cwd: ROOT, stdio: 'inherit' })
  } catch {
    stop(['not approved', 'a free check failed (npm run check:brain)'])
  }
  const { servedHash, refusal } = checkCandidateApi(preflight)
  if (refusal) stop(['not approved', refusal])
  const on = new Date().toLocaleDateString('en-CA')
  writePins(pinFile, approvedPins({ board, pin }, { mcp: mcpHead, api: apiHead, hash: current.brainHash, servedHash, on, why }))
  console.log(`✓ brain approved: ${mcpHead} here and ${apiHead.slice(0, 7)} in slates-api (brain ${current.brainHash}). Rebuild the plugins, then commit the scoreboard here and the pin in slates-api.`)
} else if (isMain && argv.includes('--back')) {
  const brain = pairedBrain()
  if (!brain) stop([NO_API])
  const api = dirname(brain)
  const pinFile = join(api, API_PIN)
  const dirty = [git(ROOT, 'status', '--porcelain', '--', BOARD_PATH), git(api, 'status', '--porcelain', '--', API_PIN)].join('').trim()
  if (dirty) stop([`commit or revert the pins first: ${dirty}`])
  let next
  try { next = previousPins({ board: readJson(BOARD), pin: readJson(pinFile) }) } catch (error) { stop([error.message]) }
  if (next.pin.servedHash !== servedHashAt(api, next.pin.commit)) stop([`slates-api brain/ at ${next.pin.commit.slice(0, 7)} is not the brain that approval served`])
  writePins(pinFile, next)
  console.log(`✓ brain ${next.board.lastApproval.why}: ${next.board.approvedCommit} here and ${next.pin.commit.slice(0, 7)} in slates-api (brain ${next.board.approvedBrainHash}). Rebuild the plugins, commit the scoreboard here and the pin in slates-api, then build and deploy slates-api.`)
} else if (isMain && argv.includes('--self-test')) {
  selfTest()
} else if (isMain) {
  console.error('usage: brain-review.mjs --approve --why "<reason>" | --back | --check | --self-test')
  process.exit(2)
}

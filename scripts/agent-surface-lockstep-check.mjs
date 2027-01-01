// ============================================================
// AGENT SURFACE LOCKSTEP CHECK
//
// The capability layer has been SSOT since the ops registry was built, and it
// held. The GUIDANCE layer never was, and it drifted the moment a second
// surface existed: a 37K-character system prompt reached ONLY the desktop
// Studio Agent while the MCP server shipped no `instructions` at all.
//
// This script is the thing that keeps it from happening again. It asserts, on
// every build:
//
//   1. SURFACE PARITY   — both surfaces expose the same op id set, and neither
//                         has grown a private tool (the desktop's `present_plan`
//                         is the single documented exception).
//   2. MCP INSTRUCTIONS — the MCP server passes a non-empty `instructions`
//                         built from buildAgentDoctrine, within a pinned byte
//                         ceiling so growth is a review decision.
//   3. NO PRIVATE COPY  — neither consumer contains doctrine prose of its own.
//   4. BANNED TOKENS    — every token inlined into a generate op's description
//                         still appears inside its source skill's @banned
//                         block. The generation is real, not stale.
//   5. ROUTING PURITY   — MODEL_FACTS.notes stays ROUTING, and does not grow
//                         back into a fourth copy of the price list and the
//                         capability table.
//   6. ANNOTATIONS      — every op declares all four MCP hints, and none is
//                         CONTRADICTED by its own transport verbs. A
//                         `readOnlyHint` on an op that POSTs is the one lie
//                         that lets a host auto-approve a mutation.
//   7. SURFACE BUDGET   — the CORE tool surface stays under its byte ceiling,
//                         every deferred op is reachable through
//                         `slates_load_tools`, and the per-turn total is
//                         PRINTED so nothing downstream has to restate it.
//   8. CRAFT CARDS      — every per-model skill carries a card, under its
//                         ceiling, LEADING the file, naming at least five
//                         levers as backticked phrases; and the estimate op
//                         still attaches it.
//   9. ROUTES<->CALLERS — every desktop route has a caller, and every route an
//                         op calls exists.
//  10. API HOST MIRROR  — slate's PROD_API_URL equals shared SLATES_API_URL.
//  11. CAPABILITY GATES — an op reaching a route the last released desktop
//                         lacks checks a token that desktop lacks.
//  12. VIEW LISTS       — the view ops' lenses, timeline sides, navigator
//                         sections and window layouts equal slate's `@shared/types/view`,
//                         and the overlay ops' styles, limits, ranges, defaults and batch
//                         cap, the caption tiers and default style, and the motion
//                         registry's item types equal slate's.
//  13. ASSET NAME LIMITS — the label and note limits equal slate's `assetLabel.ts`.
//  14. SCHEMAS RENDER    — every op schema renders as an object; a zod 4 schema is refused.
//  15. DRAFT 2020-12     — every op schema compiles as JSON Schema draft 2020-12.
//  16. PREVIS MIRROR     — the previs ops' aspects, grounds, silhouettes, easings, bounds and id
//                         pattern equal slate's `src/shared/previs.ts`, and the schemas use them.
//  17. FRAME RATES       — the rates a timeline takes, how each is named, and every number taken or refused
//                         equal slate's `src/shared/frameRates.ts`, run, not read.
//
// 🚨 A CHECKER NOBODY HAS SEEN FAIL IS NOT A CHECKER. Each of them has been
// mutation-tested (break it, confirm red, restore, confirm green). If you add
// another, mutation-test it too or it is decoration.
//
// This is a SOURCE-LEVEL check for the two consumers on purpose. The desktop
// mapper lives in a sibling repo and imports Electron main-process modules and
// a path alias, so it cannot be imported here; the honest alternative to
// "import it and compare" is "assert the source still says what we claim it
// says", with anchors precise enough that a real change moves them.
//
// Local checks require the selected desktop. Single-repo CI can warn and skip
// an implicit sibling; an explicitly selected but missing source always fails.
// ============================================================

import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
import { desktopSource } from './desktop-source.mjs'
import { brainDir } from './brain-source.mjs'
import { readAllOperationsSource, readOperationsFiles } from './ops-source.mjs'
import { score } from './scorecard.mjs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..')
const sharedRoot = join(repoRoot, 'packages', 'shared')
const mcpServerPath = join(repoRoot, 'packages', 'mcp', 'src', 'server.ts')
const desktopRoot = desktopSource()
const desktopContextPath = join(desktopRoot, 'src', 'main', 'studio-agent', 'context.ts')
const desktopOpsPath = join(desktopRoot, 'src', 'main', 'studio-agent', 'ops.ts')

/**
 * The MCP `instructions` string is injected into EVERY client session, in a
 * context we do not own and cannot cache. This ceiling is not a style rule —
 * it is the review trigger. Raise it deliberately, with a reason, never to make
 * a red build green.
 *
 * It started at 37,976, of which the MODEL ROUTING table was 17,700 and the
 * full-description guide index 14,556 — 85% of the whole thing in two blocks
 * that mostly duplicated MODEL_CAPABILITIES, the rate functions and the skills.
 * Routing now rides the op that makes the choice; the index is compressed to
 * names plus a first sentence. Check 2 PRINTS the current size every build —
 * read it there. (The figure that used to sit in this comment was 11% stale
 * within three days of being written, which is the whole argument for printing
 * a number rather than narrating it.)
 *
 * 2026-10-17: the server sends buildMcpInstructions() (the Essentials and the
 * every-request rules) and serves the full MCP doctrine through the guide topic
 * "working-method", so the always-loaded ceiling dropped from 14,000 to 8,000.
 * The full doctrine keeps its own ceiling below: it is still read, once per
 * production workflow, on request.
 *
 * ⚠️ AND THE INSTRUCTIONS ARE NOT THE BIG NUMBER — the TOOL SURFACE is, by an
 * order of magnitude. Check 7 owns that ceiling and prints the per-turn total.
 * If you came here to shrink the agent's context, this constant is the small
 * end of the problem.
 */
const SURFACE_BUDGET = JSON.parse(readFileSync(join(here, 'surface-budget.json'), 'utf8'))
const MCP_INSTRUCTIONS_CEILING = SURFACE_BUDGET.mcpSurface.mcpInstructionsCeiling
const MCP_WORKING_METHOD_CEILING = SURFACE_BUDGET.mcpSurface.mcpWorkingMethodCeiling

const failures = []
const warnings = []
const fail = (check, msg) => failures.push(`[${check}] ${msg}`)
const warn = (msg) => warnings.push(msg)
const pass = (check, msg) => console.log(`  ok  ${check}: ${msg}`)

// ── comment stripping ───────────────────────────────────────────────────────
//
// Check 3 asks whether a consumer contains doctrine PROSE — text that reaches
// the model. A comment that NAMES the doctrine ("the MODEL ROUTING block lives
// in the shared module") is exactly the pointer we want people to write, so
// comments must be excluded or the check punishes good documentation. Done with
// a real scanner rather than a regex because `//` inside a string (a URL, a
// path) would otherwise eat the rest of the line and hide a violation.
function stripComments(src) {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    const next = src[i + 1]
    if (c === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i++
      continue
    }
    if (c === '/' && next === '*') {
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c
      out += c
      i++
      while (i < n) {
        if (src[i] === '\\') {
          out += src[i] + (src[i + 1] ?? '')
          i += 2
          continue
        }
        out += src[i]
        if (src[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }
    out += c
    i++
  }
  return out
}

// ── 0. load the built package ───────────────────────────────────────────────
//
// The DIST, not the source: this runs after `tsc` in the build chain, and the
// dist is what both surfaces actually import. A check that reads the source
// could pass while the shipped artifact is stale.
const distIndex = join(sharedRoot, 'dist', 'index.js')
if (!existsSync(distIndex)) {
  console.error(
    `[agent-surface-lockstep] ${distIndex} is missing — run \`npm run build -w packages/shared\` first.`
  )
  process.exit(1)
}
const shared = await import(pathToFileURL(distIndex).href)
const {
  ALL_OPERATIONS,
  buildAgentDoctrine,
  buildMcpInstructions,
  WORKING_METHOD_TOPIC,
  BANNED_PROMPT_TOKENS,
  describeBannedTokens,
  bannedTokensForSkill,
  MODEL_FACTS,
  describeRouting,
  toolDefinitions,
  craftCard,
  CRAFT_CARD_CEILING,
  oversizedCraftCards,
} = shared
// The model guides checks 4 and 8 read are the brain's (slates-api brain/), held the way a member's server holds them.
const brain = brainDir()
if (brain) shared.useBrainSource(brain)
const SKILLS = shared.brainFiles()

console.log('agent-surface-lockstep-check')

// ── 1. SURFACE PARITY ───────────────────────────────────────────────────────
{
  const CHECK = '1 surface-parity'
  const opIds = ALL_OPERATIONS.map((o) => o.id)
  const dupes = opIds.filter((id, i) => opIds.indexOf(id) !== i)
  if (dupes.length > 0) fail(CHECK, `duplicate op ids in ALL_OPERATIONS: ${dupes.join(', ')}`)

  const server = readFileSync(mcpServerPath, 'utf8').replace(/\r\n/g, '\n')
  // The MCP tool list must be ALL_OPERATIONS and nothing else.
  if (!/const ops = ALL_OPERATIONS as readonly Operation<unknown>\[\]/.test(server)) {
    fail(CHECK, `${mcpServerPath}: the tool list is no longer \`ALL_OPERATIONS\` — parity is unprovable.`)
  }
  // ONE RENDERER, both surfaces. Two renderers meant "the same tools" was true
  // of the id set and unproven of the bytes.
  if (!/const TOOLS = toolDefinitions\(ops, \{ surface: 'mcp' \}\)/.test(server)) {
    fail(CHECK, `${mcpServerPath}: ListTools no longer renders through the shared \`toolDefinitions()\` — a surface-private tool or a divergent schema can now hide here.`)
  }
  function mapsEveryTool(source) {
    const ast = ts.createSourceFile(mcpServerPath, source, ts.ScriptTarget.Latest, true)
    const handlers = []
    const unwrap = node => ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node
    const visit = node => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'setRequestHandler' && node.arguments[0]?.getText(ast) === 'ListToolsRequestSchema') handlers.push(node)
      ts.forEachChild(node, visit)
    }
    visit(ast)
    if (handlers.length !== 1 || !ts.isArrowFunction(handlers[0].arguments[1])) return false
    const body = unwrap(handlers[0].arguments[1].body)
    if (!ts.isObjectLiteralExpression(body)) return false
    const tools = body.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(ast) === 'tools')
    const value = tools && unwrap(tools.initializer)
    return !!value && ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)
      && ts.isIdentifier(value.expression.expression) && value.expression.expression.text === 'TOOLS'
      && value.expression.name.text === 'map'
  }
  if (!mapsEveryTool(server)) {
    fail(CHECK, `${mcpServerPath}: ListTools must map every rendered definition directly; filtering or omitting tools breaks the fixed MCP surface.`)
  }
  // Mutation test in memory: the same guard must reject a real list omission.
  const omittedTool = server.replace('tools: TOOLS.map(', 'tools: TOOLS.filter(tool => tool.name !== "slates_generate_video").map(')
  if (omittedTool === server || mapsEveryTool(omittedTool)) fail(CHECK, 'the full-list guard did not reject its omitted-tool mutation.')

  if (!existsSync(desktopOpsPath)) {
    warn(`sibling repo ../slate is not on disk — the DESKTOP half of checks 1 and 3 was skipped.`)
  } else {
    const ops = readFileSync(desktopOpsPath, 'utf8')
    if (!/toolDefinitions\(ALL_OPERATIONS,\s*\{\s*surface: 'desktop'/.test(ops)) {
      fail(CHECK, `${desktopOpsPath}: buildTools() no longer renders through the shared \`toolDefinitions()\` — the surfaces can now diverge in schema bytes, not just in ids.`)
    }
    // Exactly ONE loop-level tool is allowed past the shared registry, and it
    // is UI protocol (the cost-approval card), not a capability. Anything else
    // appearing here is a capability the MCP surface will never see.
    const extras = /const tools = \[\.\.\.opTools,\s*([A-Za-z0-9_,\s()]*?)\]/.exec(ops)
    if (!extras) {
      fail(CHECK, `${desktopOpsPath}: could not find the buildTools() tool assembly — anchor moved, check is blind.`)
    } else {
      const names = extras[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      if (names.length !== 1 || !['PRESENT_PLAN_TOOL', 'presentPlanTool()'].includes(names[0])) {
        fail(
          CHECK,
          `${desktopOpsPath}: the desktop adds loop-level tools the MCP surface cannot see: ` +
            `${names.join(', ') || '(none parsed)'}. Only PRESENT_PLAN_TOOL is allowed — ` +
            `a new CAPABILITY belongs in ALL_OPERATIONS so both surfaces get it.`
        )
      }
    }
  }
  if (!failures.some((f) => f.startsWith(`[${CHECK}]`))) {
    pass(CHECK, `${opIds.length} ops, one registry, no surface-private capabilities`)
  }
}

// ── 2. MCP INSTRUCTIONS ─────────────────────────────────────────────────────
{
  const CHECK = '2 mcp-instructions'
  const server = readFileSync(mcpServerPath, 'utf8').replace(/\r\n/g, '\n')
  // Evaluate the actual consumer composition with deterministic inputs. It may
  // split the canonical instructions to put their first paragraph before the
  // notice; it must preserve every byte and introduce no private guidance.
  try {
    const ast = ts.createSourceFile(mcpServerPath, server, ts.ScriptTarget.Latest, true)
    const declarations = ast.statements.filter(statement => ts.isVariableStatement(statement)
      && statement.declarationList.declarations.some(declaration => ['versionLine', 'doctrine', 'firstParagraphEnd', 'instructions'].includes(declaration.name.getText(ast))))
    const code = declarations.map(statement => statement.getText(ast)).join('\n') + '\ninstructions'
    const javascript = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const canonical = buildMcpInstructions()
    const boundary = canonical.indexOf('\n\n')
    // The npm copy, with and without the update notice, and the copy inside the Slates app, which
    // names itself and never carries the notice.
    for (const [notice, bundled] of [[undefined, false], ['UPDATE AVAILABLE: fixture notice', false], [undefined, true]]) {
      let calls = 0
      const composed = runInNewContext(javascript, {
        pkg: { version: '0.0.0' }, PKG_NAME: '@slatesvideo/mcp-server', updateAdvice: notice, BUNDLED: bundled,
        buildMcpInstructions: () => {
          calls++
          return canonical
        },
      }, { timeout: 1000 })
      const versionLine = bundled
        ? 'Slates MCP server v0.0.0 (inside the Slates app).'
        : 'Slates MCP server v0.0.0 (@slatesvideo/mcp-server).'
      const expected = [versionLine, canonical.slice(0, boundary), notice, canonical.slice(boundary + 2)].filter(Boolean).join('\n\n')
      if (calls !== 1 || composed !== expected) fail(CHECK, 'MCP instructions do not preserve buildMcpInstructions() with its first paragraph ahead of the optional notice.')
    }
    // The longest prefix a user's client gets: the server's own update notice, as a cache claiming a newer
    // release writes it. Claude Code keeps the first 4,096 characters (2,048 before v2.1.296,
    // second-brain rules/mcp-server-design.md § The instructions), so the Essentials end inside 2,048 and the
    // Director card, how every job starts, inside 4,096.
    const KEEPS = 4096
    const OLDER_KEEPS = 2048
    // In source order: the server declares the notice before the instructions that use it.
    const withNotice = ast.statements.filter(statement => ts.isVariableStatement(statement)
      && statement.declarationList.declarations.some(declaration => ['updateAdvice', 'versionLine', 'doctrine', 'firstParagraphEnd', 'instructions'].includes(declaration.name.getText(ast))))
    const longest = runInNewContext(ts.transpileModule(withNotice.map(statement => statement.getText(ast)).join('\n') + '\ninstructions', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, {
      pkg: { version: '0.0.0' }, PKG_NAME: '@slatesvideo/mcp-server', BUNDLED: false, buildMcpInstructions: () => canonical,
      updateNotice: shared.updateNotice, cachedLatestVersion: () => '99.0.0',
    }, { timeout: 1000 })
    const essentialsEnd = longest.indexOf('\n## ', longest.indexOf('## Essentials') + 1)
    const cardStart = longest.indexOf(shared.DIRECTOR_CARD)
    const cardEnd = cardStart < 0 ? -1 : cardStart + shared.DIRECTOR_CARD.length
    if (!longest.includes('UPDATE AVAILABLE')) fail(CHECK, 'the longest-prefix composition carries no update notice; the check below would measure the short case.')
    if (essentialsEnd < 0 || essentialsEnd > OLDER_KEEPS) fail(CHECK, `with the update notice the Essentials end at character ${essentialsEnd}, past the ${OLDER_KEEPS} older Claude Code builds keep.`)
    if (cardStart < 0 || cardEnd > KEEPS) fail(CHECK, `with the update notice the Director card ${cardStart < 0 ? 'is missing from the instructions' : `ends at character ${cardEnd}`}, past the ${KEEPS} Claude Code keeps; a host that cuts there never sees how a job starts.`)
    else console.log(`  ..  [${CHECK}] with the update notice: Essentials end at ${essentialsEnd} of ${OLDER_KEEPS}, the Director card at ${cardEnd} of ${KEEPS}`)
  } catch (error) {
    fail(CHECK, `${mcpServerPath}: cannot verify canonical instruction composition: ${error.message}`)
  }
  // `instructions` must reach the constructor. The capabilities object grew
  // (prompts, resources, logging), so the anchor is the field, not the literal.
  if (!/new Server\([\s\S]{0,600}?\n\s*instructions,\n\s*\}\n\s*\)/.test(server)) {
    fail(CHECK, `${mcpServerPath}: the Server is constructed without passing \`instructions\` — MCP clients get no doctrine at all, which is the exact regression this plan closed.`)
  }
  // The four protocol capabilities the 2026-09-02 review found unused. Each one
  // removes a reason the host has to route something through the model.
  for (const cap of ['tools', 'prompts', 'resources', 'logging']) {
    if (!new RegExp(`\\n\\s*${cap}: \\{`).test(server)) {
      fail(CHECK, `${mcpServerPath}: the \`${cap}\` capability is no longer advertised.`)
    }
  }
  const mcp = buildAgentDoctrine({ surface: 'mcp' })
  const desktop = buildAgentDoctrine({ surface: 'desktop' })
  const sent = buildMcpInstructions()
  if (mcp.length === 0) fail(CHECK, 'buildAgentDoctrine({surface:"mcp"}) returned an empty string.')
  if (sent.length > MCP_INSTRUCTIONS_CEILING) {
    fail(
      CHECK,
      `MCP instructions are ${sent.length} chars, over the ${MCP_INSTRUCTIONS_CEILING} ceiling. ` +
        `This is injected into every client session with no prompt cache behind it. ` +
        `Move a rule behind the "${WORKING_METHOD_TOPIC}" topic, or raise the ceiling deliberately with a reason in the constant's comment.`
    )
  }
  if (mcp.length > MCP_WORKING_METHOD_CEILING) {
    fail(CHECK, `the full MCP working method is ${mcp.length} chars, over the ${MCP_WORKING_METHOD_CEILING} ceiling.`)
  }
  // What the server sends: the Essentials first, the every-request rules, and
  // the pointer that makes everything else reachable.
  // An MCP client has the card in its instructions, so the method it fetches names the card instead of repeating it.
  if (!sent.includes(shared.DIRECTOR_CARD)) fail(CHECK, 'the MCP instructions no longer carry the Director card, and the working method points to it there.')
  if (mcp.includes(shared.DIRECTOR_CARD)) fail(CHECK, 'the full MCP working method repeats the Director card its instructions already carry.')
  if (!mcp.includes('The Director card, how every job starts, is in your instructions')) fail(CHECK, 'the full MCP working method does not say where the Director card is.')
  if (!desktop.includes(shared.DIRECTOR_CARD)) fail(CHECK, 'the desktop doctrine has no Director card.')
  for (const spine of ['## Essentials', '## Every request', 'REAL NUMBERS ONLY', 'MODEL KINDS', `topic: "${WORKING_METHOD_TOPIC}"`, 'Working without skill files']) {
    if (!sent.includes(spine)) fail(CHECK, `the MCP instructions are missing "${spine}".`)
  }
  // The pointer must resolve: the guide op serves the full MCP doctrine, byte for byte.
  try {
    const guideOp = ALL_OPERATIONS.find((o) => o.id === 'slates_get_prompting_guide')
    const served = await guideOp.run({ topic: WORKING_METHOD_TOPIC }, {})
    if (served?.data?.guide !== mcp) fail(CHECK, `slates_get_prompting_guide(topic: "${WORKING_METHOD_TOPIC}") does not return the full MCP doctrine.`)
  } catch (error) {
    fail(CHECK, `slates_get_prompting_guide(topic: "${WORKING_METHOD_TOPIC}") failed: ${error.message}`)
  }
  // Both surfaces must carry the full shared spine — including all six every-request rules in
  // fetched `working-method` because hosts like Claude Code truncate MCP server instructions at
  // 4,096 chars (2,048 on older builds), cutting off the tail of `buildMcpInstructions()`.
  for (const spine of ['## How you work', '## Hard rules', '## Guide index', 'REAL NUMBERS ONLY', 'MODEL KINDS']) {
    if (!desktop.includes(spine)) fail(CHECK, `desktop doctrine is missing "${spine}".`)
    if (!mcp.includes(spine)) fail(CHECK, `mcp doctrine is missing "${spine}".`)
  }
  for (const required of ['For HOW/WHERE questions', 'HAND IT OVER:', "- SAY THE APP'S WORDS.", '- ASSET CODES + STALENESS:', '- A SHOT LIST IS SHOTS:', '- MODEL KINDS:']) {
    if (!mcp.includes(required)) fail(CHECK, `fetched working-method is missing every-request rule "${required}" (required when host truncates MCP instructions).`)
  }
  if (!failures.some((f) => f.startsWith(`[${CHECK}]`))) {
    pass(CHECK, `desktop ${desktop.length} chars, mcp instructions ${sent.length} chars (ceiling ${MCP_INSTRUCTIONS_CEILING}), full mcp working method ${mcp.length} chars (ceiling ${MCP_WORKING_METHOD_CEILING})`)
  }
}

// ── 3. NO PRIVATE COPY OF THE DOCTRINE ──────────────────────────────────────
{
  const CHECK = '3 no-private-copy'
  const SENTINEL = ['SLATES', 'AGENT', 'DOCTRINE', 'SSOT'].join('-')
  const doctrineSrc = readFileSync(join(sharedRoot, 'src', 'prompts', 'agent-doctrine.ts'), 'utf8')
  if (!doctrineSrc.includes(SENTINEL)) {
    fail(CHECK, `agent-doctrine.ts no longer carries the ${SENTINEL} sentinel — check 3 is blind without it.`)
  }

  // Load-bearing phrases from the working method and the hard rules. Any of
  // these appearing in a CONSUMER (outside comments) means the doctrine has
  // been copied instead of composed.
  const DOCTRINE_PHRASES = [
    'UNDERSTAND the outcome',
    'ORIENT: call slates_get_workspace_state',
    'LOAD KNOWLEDGE ON DEMAND',
    'ONE STEP AT A TIME: they choose',
    'PLAN + GET APPROVAL',
    'HAND IT OVER: put the care in BEFORE',
    'COST DISCIPLINE (slates-cost-discipline)',
    'CONTENT POLICY: before writing prompts',
    'PROMPT IS LAW',
    'RESOLUTION DEFAULT IS UNIFORM',
    'ASSET CODES + STALENESS',
    'CREDITS ONLY: every generation',
    'TOKEN DISCIPLINE: every tool result',
    'REAL NUMBERS ONLY — NEVER approximate',
    'MODEL IDS ARE FIXED',
    'AUDIO LENGTH IS PROMPT-DRIVEN',
    '- MODEL KINDS: image, video and audio models are disjoint',
  ]
  const consumers = [
    ['packages/mcp/src/server.ts', mcpServerPath],
    [desktopContextPath, desktopContextPath],
  ]
  for (const [label, path] of consumers) {
    if (!existsSync(path)) continue // sibling-absent case already warned in check 1
    const code = stripComments(readFileSync(path, 'utf8'))
    for (const phrase of DOCTRINE_PHRASES) {
      if (code.includes(phrase)) {
        fail(
          CHECK,
          `${label} contains doctrine prose ("${phrase}"). Consumers COMPOSE the doctrine, ` +
            `they never author it — move the line into agent-doctrine.ts (use fork() if it is ` +
            `only true on one surface).`
        )
      }
    }
    if (code.includes(SENTINEL)) {
      fail(CHECK, `${label} carries the ${SENTINEL} sentinel — it belongs only to agent-doctrine.ts.`)
    }
  }
  if (!failures.some((f) => f.startsWith(`[${CHECK}]`))) {
    pass(CHECK, `${consumers.length} consumer(s) compose the doctrine, none author it`)
  }
}

// ── 4. MODEL-SCOPED WARNINGS ────────────────────────────────────────────────
{
  const CHECK = '4 banned-tokens'
  const { findBannedTokens } = await import('../packages/shared/dist/prompts/banned-tokens.js')
  if (findBannedTokens('photorealistic cinematic', 'image', 'slates-prompting-gpt-image-2-6').length) fail(CHECK, 'Sunburst inherited another model’s warnings')
  // The never-use lists live in the model guides, which are the brain's (slates-api brain/). Single-repo CI has
  // no brain, so the Nano Banana list is absent there and this half is skipped, loudly; a local run always has one.
  if (!brain) warn(`${CHECK}: the model guides are in slates-api brain/, absent in single-repo CI; Nano Banana's own warnings skipped`)
  else if (findBannedTokens('photorealistic cinematic', 'image', 'slates-prompting-nano-banana-3').length !== 2) fail(CHECK, 'Nano Banana warnings no longer reach its own calls')
  for (const skill of Object.keys(SKILLS).filter((s) => s.startsWith('slates-prompting-'))) {
    for (const entry of bannedTokensForSkill(skill)) {
      if (!SKILLS[skill].includes('`' + entry.token + '`')) fail(CHECK, `${skill}: warning is not derived from the skill`)
    }
  }
  if (!failures.some((f) => f.startsWith(`[${CHECK}]`))) pass(CHECK, 'model-specific lists; no borrowed modality blacklist')
}

// ── 5. ROUTING PURITY ───────────────────────────────────────────────────────
//
// `notes` is the routing SSOT, and it had quietly become the dumping ground for
// everything that had nowhere else to go: 16,799 characters carrying 80
// resolution tokens, 42 duration claims, 23 hard-typed prices and two skills'
// worth of prompting craft — all of it in a prompt prefix that is ALWAYS in
// context, and all of it already owned by MODEL_CAPABILITIES, the rate
// functions, or a slates-prompting-* skill.
//
// Worse than the size: those prices contradicted the agent's own REAL NUMBERS
// ONLY rule, which forbids it repeating a figure it cannot point to in a tool
// result — so the prompt was handing the model 23 numbers it was told not to
// use, that went stale on the next rate change.
//
// Resolution words are NOT policed. "The only Seedance with native 4K" is a
// routing claim and there is no generated sentence that says it; the length cap
// is what stops the block re-inflating around them.
{
  const CHECK = '5 routing-purity'
  const SEP = String.fromCharCode(10)
  const MAX_NOTE = 700
  const BANNED = [
    [/\$\d/, 'a price — the rate functions own those, and REAL NUMBERS ONLY forbids the agent repeating a figure it cannot point to in a tool result'],
    [/\b\d[\d,]*\s*credits?\b/i, 'a credit figure — call slates_estimate_generation_cost instead'],
    [/\b\d+\s*(s|sec|seconds)\b/, 'a duration — MODEL_CAPABILITIES owns it and already generates it into the duration param'],
    [/\b\d+\s+(images?|clips?|files?|subjects?|references?|frames?)\b/i, 'a reference count — MODEL_CAPABILITIES owns it and already generates it'],
  ]
  for (const fact of MODEL_FACTS) {
    for (const [re, why] of BANNED) {
      const hit = re.exec(fact.notes)
      if (hit) {
        fail(
          CHECK,
          `MODEL_FACTS["${fact.id}"].notes contains ${JSON.stringify(hit[0])} — that is ${why}. ` +
            `notes is ROUTING ONLY: why you would pick this seat over its neighbour.`
        )
      }
    }
    if (fact.notes.length > MAX_NOTE) {
      fail(
        CHECK,
        `MODEL_FACTS["${fact.id}"].notes is ${fact.notes.length} chars, over the ${MAX_NOTE} cap. ` +
          `A routing note that needs a page is carrying something that belongs in a skill.`
      )
    }
  }
  // …and the ops must CONSUME the renderer rather than restating it. This is
  // the rule slates-mcp/CLAUDE.md already had and the video op broke for 1,282
  // characters.
  for (const [opId, kind, route] of [
    ['slates_generate_image', 'image', 'generate'],
    ['slates_generate_video', 'video', 'generate'],
  ]) {
    const op = ALL_OPERATIONS.find((o) => o.id === opId)
    if (!op) {
      fail(CHECK, `${opId} is not in ALL_OPERATIONS.`)
      continue
    }
    const generated = describeRouting(kind, route)
    // Joined, never JSON.stringify'd: that escapes the newlines inside the
    // generated block and the verbatim comparison can then never match.
    const surface = [op.description, ...zodDescriptions(op)].join(SEP)
    if (!surface.includes(generated)) {
      fail(
        CHECK,
        `${opId} does not carry describeRouting('${kind}', '${route}') verbatim. Routing prose is ` +
          `GENERATED — a hand-written model list here is a second copy that drifts.`
      )
    }
  }
  // 🚨 ORPHAN LANES. Every (kind, route) pair present in MODEL_FACTS must reach
  // an agent through some op, or those models are invisible: the fact compiles,
  // sits in the registry, and nothing ever tells the agent they exist. Audio
  // nearly shipped that way when buildModelRouting() filtered to two kinds while
  // the type union said three.
  //
  // This replaces a `console.error` that lived inside the prompt renderer and
  // was deleted with it. It is stronger in two ways: it FAILS THE BUILD, and it
  // asserts the routing actually REACHES a surface rather than that a filter
  // exists to drop it.
  const lanes = new Set(MODEL_FACTS.map((f) => `${f.kind}|${f.route}`))
  const everySurface = ALL_OPERATIONS.map((o) => [o.description, ...zodDescriptions(o)].join(SEP)).join(SEP)
  for (const lane of lanes) {
    const [kind, route] = lane.split('|')
    const rendered = describeRouting(kind, route)
    if (rendered && !everySurface.includes(rendered)) {
      fail(
        CHECK,
        `no op carries describeRouting('${kind}', '${route}') — every model in that lane is INVISIBLE ` +
          `to the agent. A MODEL_FACTS row whose lane reaches no op compiles, sits in the registry, ` +
          `and is never mentioned to anyone.`
      )
    }
  }
  if (!failures.some((f) => f.startsWith(`[${CHECK}]`))) {
    const total = MODEL_FACTS.reduce((n, f) => n + f.notes.length, 0)
    pass(
      CHECK,
      `${MODEL_FACTS.length} notes, ${total} chars total, no prices/durations/counts, ` +
        `${lanes.size} lanes all reach an op`
    )
  }
}

// ── 6. ANNOTATIONS ARE PRESENT AND DO NOT LIE ───────────────────────────────
//
// A `readOnlyHint: true` on an op that WRITES is the one annotation bug that
// actually costs something: a host reads it and auto-approves a mutation the
// user never saw. So this does not trust the declaration — it re-derives the
// verb from the op's OWN SOURCE (`desktop().post(`, `cloud().post(`) and
// compares. Mutation-tested: flip one op's id into READ_ONLY_PREFIXES in
// surface.ts and this goes red.
{
  const CHECK = '6 annotations'
  const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']
  const opsFiles = readOperationsFiles(repoRoot)

  /** The `run` body of one op, by source slicing inside its owning file between
   *  `id: '<id>'` and the next top-level `export const`. Crude on purpose: a
   *  parser here would be a second implementation of TypeScript to check four booleans. */
  const bodyOf = (id) => {
    for (const { content } of opsFiles) {
      const start = content.indexOf(`id: '${id}'`)
      if (start === -1) continue
      const next = content.indexOf('\nexport const ', start)
      return content.slice(start, next === -1 ? content.length : next)
    }
    return null
  }

  /**
   * Ops that POST but READ. Each entry is a decision, not a waiver: the verb is
   * a proxy for "does this change anything", and these four are the places the
   * proxy is wrong. A new entry here needs a reason on the same line.
   */
  const READ_VIA_POST = new Map([
    ['slates_look_at_assets', 'POSTs because the id LIST is the payload; it writes nothing'],
    ['slates_blender_status', 'runs a read-only scene summary over the bridge'],
    ['slates_blender_scene', 'runs a read-only scene summary over the bridge'],
    ['slates_blender_docs', 'reads the API reference and manual the add-on ships'],
    ['slates_estimate_generation_cost', 'POSTs the prompt to the look check, which reads the words and writes nothing'],
    ['slates_search_spoken', 'POSTs because the words are the payload; it reads stored transcripts and writes nothing'],
    ['slates_check_composition', 'POSTs because the composition is the payload; the check writes nothing'],
    ['slates_quote_v2v_passes', 'POSTs because the pass list is the payload. A quote spends nothing and changes no pass.'],
    ['slates_quote_drafts', 'POST carries target resolutions for the cut. A quote spends nothing and changes no media or edits.'],
    ['slates_render_timeline_frames', 'POSTs because frame/time lists are payload; renders frames in memory and changes no timeline state.'],
    ['slates_probe_timeline', 'POSTs because frame/range lists are payload; computes clip pixel rects in memory and changes no timeline state.'],
    ['slates_get_html_clip_parts', 'POSTs like the patch it comes before; reads a layer and writes nothing.'],
    ['slates_get_audio_analysis', 'POSTs because analysis options and target selectors are payload; reads audio metrics only and writes nothing.'],
  ])

  let missing = 0
  for (const op of ALL_OPERATIONS) {
    const a = op.annotations
    if (!a || HINTS.some((h) => typeof a[h] !== 'boolean')) {
      fail(CHECK, `${op.id} is missing one of ${HINTS.join('/')} — a host reads an absent hint as false, which is the wrong default for destructiveHint.`)
      missing++
      continue
    }
    if (op.billable && !a.openWorldHint) {
      fail(CHECK, `${op.id} is billable but not openWorldHint — every billable op reaches a provider outside this system.`)
    }
    if (a.readOnlyHint && a.destructiveHint) {
      fail(CHECK, `${op.id} claims to be both read-only and destructive.`)
    }
    const body = bodyOf(op.id)
    if (body === null) {
      fail(CHECK, `${op.id} has no findable source block — check 6 is blind for it.`)
      continue
    }
    // A write verb in the body: an HTTP post (with or without a type
    // parameter — `ctx.desktop().post(` and `desktop.post<T>(` are both real
    // call shapes here), or the blender execute path.
    const writes = /\.post\s*[<(]/.test(body) || /BlenderBridgeClient|client\.call\(/.test(body)
    const reads = /\.get\s*[<(]/.test(body)
    if (reads && !writes && !a.readOnlyHint) {
      fail(CHECK, `${op.id} only GETs but is not annotated readOnlyHint; keep status and mutation tools separate.`)
    }
    if (a.readOnlyHint && writes && !READ_VIA_POST.has(op.id)) {
      fail(
        CHECK,
        `${op.id} is annotated readOnlyHint but its run body POSTs. A host auto-approves a read — ` +
          `this hint would let it auto-approve a mutation. Fix the derivation in operations/surface.ts.`
      )
    }
  }
  for (const id of ['slates_export_cuts', 'slates_get_export_batch', 'slates_cancel_export_batch', 'slates_get_variant_grid', 'slates_reframe_clip', 'slates_get_reframe_report', 'slates_export_google_ads_editor_csv']) {
    const op = ALL_OPERATIONS.find(o => o.id === id)
    if (!op || op.billable !== false || op.annotations.openWorldHint) {
      fail(CHECK, `${id} must exist and explicitly remain non-billable and local; export/retry never generates media.`)
    }
  }
  const editorCsv = ALL_OPERATIONS.find(o => o.id === 'slates_export_google_ads_editor_csv')
  if (editorCsv?.tier !== 'extended' || editorCsv.group !== 'ads') {
    fail(CHECK, 'The Google Ads Editor export must be available in the deferred ads group.')
  }
  if (missing === 0 && !failures.some((f) => f.startsWith(`[${CHECK}]`))) {
    const reads = ALL_OPERATIONS.filter((o) => o.annotations.readOnlyHint).length
    const destructive = ALL_OPERATIONS.filter((o) => o.annotations.destructiveHint).length
    pass(CHECK, `${ALL_OPERATIONS.length} ops annotated (${reads} read-only, ${destructive} destructive), none contradicted by its own transport`)
  }
}

// ── 7. THE SURFACE BUDGET ───────────────────────────────────────────────────
//
// 🚨 THIS IS THE NUMBER THE 2026-09-02 REVIEW WAS ABOUT. Every Studio Agent
// turn sends the doctrine plus every CORE op's name, description and JSON
// schema. It was 112,114 bytes across 90 ops before the diet; the ceilings
// below are where it landed after (delete + compress + defer), pinned so the
// next 15 KB of prose is a review decision instead of an accident.
//
// ⚠️ THE PLAN'S TARGET WAS 60,000 AND THIS IS NOT THERE. What is left is not
// slack: `slates_generate_video`'s `model` param alone is ~4.8 KB of
// `describeRouting()`, which is the routing SSOT and belongs exactly where the
// model is chosen. Getting under 60 KB from here means either cutting the
// routing doctrine or deferring generation ops behind a fifth group — both of
// which are product decisions, not tidying. Raise these deliberately, with a
// reason, and never to make a red build green.
//
// The ceiling includes the core preset-listing op and Shot voice fields.
// Keep headroom by trimming repeated guidance; do not raise it for routine edits.
//
// 2026-09-09: 69,000 -> 69,500, and this one IS a review decision rather than
// an accident. A schema audit found four fal fields we had never shipped on
// GPT Image (`background`, and the real ceilings behind num_images /
// image_urls / prompt length); surfacing `backgroundMode` on generate + edit,
// and `gptBackground` on the Shot params, costs ~740 B of enum schema and
// describe text that a capability genuinely needs.
//
// ~1,000 B of repeated guidance was cut FIRST and stays cut — duplicated
// reference-cap prose, a doubled 'call slates_get_prompting_guide' line, and
// two routing notes that had drifted wordy. The raise buys back only the
// headroom that cut created, so the next edit is not forced to pay for this
// one. It was green at 68,994 before the raise: this is not a red build being
// made green, it is a 6-byte margin being made honest.
{
  const CHECK = '7 surface-budget'
  const { OPERATION_GROUPS } = shared
  const budget = SURFACE_BUDGET.mcpSurface
  const CORE_CEILING = budget.coreBytesCeiling
  const DEFAULT_PER_TOOL_CEILING = budget.defaultPerToolBytesCeiling
  const PER_TOOL_OVERRIDES = budget.perToolOverrides ?? {}
  const TOTAL_CEILING = budget.totalBytesCeiling
  const GROUP_CATALOG_CEILING = budget.groupCatalogBytesCeiling
  const MAX_UNGROUPED = budget.maxUngroupedExtendedOps
  const core = toolDefinitions(ALL_OPERATIONS, { surface: 'desktop' })
  const full = toolDefinitions(ALL_OPERATIONS, { surface: 'mcp' })
  const bytes = (d) => Buffer.byteLength(d.name + d.description + JSON.stringify(d.inputSchema), 'utf8')
  const total = core.reduce((n, d) => n + bytes(d), 0)
  if (total > CORE_CEILING) {
    fail(
      CHECK,
      `the CORE tool surface is ${total} bytes, over the ${CORE_CEILING} ceiling. Every desktop turn ` +
        `pays for all of it. Cut prose, or defer an op into a slates_load_tools group — see operations/surface.ts.`
    )
  }
  const all = full.reduce((n, d) => n + bytes(d), 0)
  if (all > TOTAL_CEILING) {
    fail(
      CHECK,
      `the full MCP tool surface is ${all} bytes, over the ${TOTAL_CEILING} ceiling in scripts/surface-budget.json.`
    )
  }
  // Per-tool byte ceiling across ALL tools (zero uncapped extended tools!).
  for (const d of full) {
    const b = bytes(d)
    const ceiling = PER_TOOL_OVERRIDES[d.name] ?? DEFAULT_PER_TOOL_CEILING
    if (b > ceiling) {
      fail(CHECK, `${d.name} is ${b} bytes, over its ${ceiling} per-tool ceiling in scripts/surface-budget.json.`)
    }
  }
  // Verify slates_generate_video reference-model lists only name live VIDEO_MODELS with the right capability.
  const genVideo = full.find((d) => d.name === 'slates_generate_video')
  const vidRefDesc = String(genVideo?.inputSchema?.properties?.videoReferenceAssetIds?.description ?? '')
  const audRefDesc = String(genVideo?.inputSchema?.properties?.audioReferenceAssetIds?.description ?? '')
  const audOnlyLine = audRefDesc.split('. ')[1] ?? ''
  if (audOnlyLine.includes('omni-flash-1-2')) fail(CHECK, 'slates_generate_video.audioReferenceAssetIds falsely lists omni-flash-1-2 (refuses audio refs).')
  for (const bad of ['muse-video-2-edit', 'muse-video-2-continue', 'seed-audio-1.5']) {
    if (vidRefDesc.includes(bad) || audRefDesc.includes(bad)) fail(CHECK, `slates_generate_video falsely lists ${bad} in its reference descriptions.`)
  }
  // Every deferred op must belong to a group (0 ungrouped!) and every group catalog must stay <= ceiling.
  const groupedIds = new Set(Object.values(OPERATION_GROUPS).flat())
  const ungrouped = ALL_OPERATIONS.filter((o) => o.tier === 'extended' && !groupedIds.has(o.id)).map((o) => o.id)
  if (ungrouped.length > MAX_UNGROUPED) {
    fail(CHECK, `${ungrouped.length} extended op(s) belong to no OPERATION_GROUPS entry (max ${MAX_UNGROUPED}): ${ungrouped.slice(0, 10).join(', ')}`)
  }
  // Every deferred op must be reachable, or it is simply gone.
  const loader = ALL_OPERATIONS.find((o) => o.id === 'slates_load_tools')
  if (!loader) fail(CHECK, 'slates_load_tools is not in ALL_OPERATIONS — every extended op is unreachable from the desktop.')
  if (loader && loader.tier !== 'core') fail(CHECK, 'slates_load_tools is not itself core — nothing could ever load a group.')
  let worstGroup = { name: '', bytes: 0 }
  if (loader) {
    for (const group of Object.keys(OPERATION_GROUPS)) {
      const cat = await loader.run({ group }, { loadedToolNames: new Set() })
      const gb = Buffer.byteLength(JSON.stringify(cat.data), 'utf8')
      if (gb > worstGroup.bytes) worstGroup = { name: group, bytes: gb }
      if (gb > GROUP_CATALOG_CEILING) {
        fail(CHECK, `OPERATION_GROUPS.${group} catalog is ${gb} bytes, over the ${GROUP_CATALOG_CEILING} ceiling in scripts/surface-budget.json.`)
      }
    }
  }
  for (const op of ALL_OPERATIONS) {
    if (op.tier === 'extended') {
      const loaded = await loader.run({ names: [op.id] })
      if (!loaded.data?.tools?.some((t) => t.name === op.id)) fail(CHECK, `${op.id} cannot be loaded by name`)
    }
  }
  const perTurn = total + Buffer.byteLength(buildAgentDoctrine({ surface: 'desktop' }), 'utf8')
  score({ tools: full.length, coreToolBytes: total, allToolBytes: all, largestToolBytes: Math.max(...full.map(bytes)), worstGroupBytes: worstGroup.bytes, directorTurnBytes: perTurn })
  if (!failures.some((f) => f.startsWith(`[${CHECK}]`))) {
    pass(
      CHECK,
      `core ${core.length} ops / ${total} B (ceiling ${CORE_CEILING}), full surface ${ALL_OPERATIONS.length} ops / ${all} B (ceiling ${TOTAL_CEILING}), ` +
        `worst group ${worstGroup.name} ${worstGroup.bytes} B (ceiling ${GROUP_CATALOG_CEILING}), 0 ungrouped extended ops, ` +
        `desktop per-turn ≈ ${perTurn} B`
    )
  }
}

// ── 8. CRAFT CARDS AND PER-MODEL BANNED LISTS ───────────────────────────────
//
// The banned-token enforcement that measured 0/8 → 30/32 covered TWO skills of
// fifteen: `describeBannedTokens('image')` was Nano Banana's list and
// `('video')` was Seedance's. Every other model's prompt was matched against
// someone else's rules. And the POSITIVE half — the levers that make a shot
// good rather than merely un-bad — reached the model only if it chose to fetch
// the guide, which it did 13% of the time, before AND after.
{
  const CHECK = '8 craft-cards'
  const perModel = Object.keys(SKILLS).filter((n) => n.startsWith('slates-prompting-'))
  // A served card over the ceiling is skipped at run time (craft-cards.ts), so the build is where it fails.
  for (const skill of oversizedCraftCards()) {
    fail(CHECK, `${skill}'s card is over the ${CRAFT_CARD_CEILING} ceiling; move the overflow into the body of the skill.`)
  }
  for (const skill of perModel) {
    if (oversizedCraftCards().includes(skill)) continue
    if (!craftCard(skill)) {
      fail(CHECK, `${skill}.md has no <!-- @card:start --> block. The card is the ONE piece of positive craft guidance that reaches the agent without a fetch — write one, 250-400 words.`)
    }
    if (bannedTokensForSkill(skill).length === 0) {
      fail(CHECK, `${skill}.md has no @banned block with backticked tokens. Its prompts are matched against another model's never-use list.`)
    }
    const card = craftCard(skill)
    // 🚨 A CARD MUST NAME ITS LEVERS AS LITERAL PHRASES. The eval scorer's
    // `craft_levers_present` reads the BACKTICKED spans out of the card — never
    // a hand-typed word list, for the same reason `banned.mjs` imports its list
    // rather than retyping it. A card of pure prose teaches nothing checkable
    // and scores every prompt the same.
    const ticks = card ? (card.match(/`[^`\n]+`/g) ?? []).length : 0
    if (card && ticks < 5) {
      fail(
        CHECK,
        `${skill}'s card has ${ticks} backticked lever phrase(s), under the 5 minimum. ` +
          `Write the levers as literal phrases (\`slow push in\`, \`85mm f/1.4\`) — that is what the ` +
          `agent copies and what craft_levers_present scores.`
      )
    }
    // 🚨 THE CARD LEADS. `slates install-skills` writes each file verbatim into
    // .claude/skills/<name>/SKILL.md, and Claude Code's skill preview shows the
    // TOP of the file — so a card buried on page four is a card nobody sees
    // when deciding whether to load the skill. First quarter, measured on the
    // raw file, so this cannot be satisfied by a short skill alone.
    const raw = SKILLS[skill] ?? ''
    const at = raw.indexOf('@card:start')
    if (at !== -1 && at > raw.length * 0.25) {
      fail(
        CHECK,
        `${skill}.md's @card block starts ${Math.round((at / raw.length) * 100)}% of the way in. ` +
          `It must lead — the installed SKILL.md is what a skill preview shows, and the levers are what makes it worth loading.`
      )
    }
  }
  // …and the card must actually REACH an agent. It rides the estimate result;
  // an estimate op that stopped attaching it would silently undo all of this.
  const estimateSrc = readAllOperationsSource(repoRoot)
  // The second argument is the skill as the user's brain serves it, so their My brain card rides (my-brain-check).
  if (!/craft_card: card/.test(estimateSrc) || !/describeCraftCard\(skill[,)]/.test(estimateSrc)) {
    fail(CHECK, `slates_estimate_generation_cost no longer attaches the craft card to its result — the positive half reaches nobody again.`)
  }
  if (!failures.some((f) => f.startsWith(`[${CHECK}]`))) {
    const total = perModel.reduce((n, s) => n + (craftCard(s)?.length ?? 0), 0)
    pass(CHECK, `${perModel.length} per-model skills, all carrying a card (${total} chars total) and their own never-use list`)
  }
}

/** Every `.describe()` string on an op's input schema, for substring checks. */
function zodDescriptions(op) {
  const out = []
  const shape = op.input?._def?.shape?.() ?? {}
  for (const key of Object.keys(shape)) {
    let node = shape[key]
    // unwrap optional/default/nullable chains
    for (let i = 0; i < 6 && node?._def; i++) {
      if (node._def.description) out.push(node._def.description)
      node = node._def.innerType ?? node._def.schema ?? null
      if (!node) break
    }
  }
  return out
}

// ── 9. desktop routes ↔ callers, BOTH directions ───────────────────────────
// (a) Every `r.add('METHOD', '/agent/...')` in slate's agent route files has a
//     caller: an op in the shared operations index, code elsewhere in slate, or
//     a trailing `// legacy: <who>` marker naming the PUBLISHED client that
//     still calls it (a `.mcpb` install is frozen at install time, so "no op
//     calls it today" is not "nothing calls it"). A route with none is dead
//     surface that still ships, still needs auth review, and still reads as
//     capability in the docs. Seven were found that way on 2026-09-05.
// (b) Every route an op calls EXISTS in slate. This is the direction users
//     feel: the same sweep deleted `/agent/environments/generate-plate`, which
//     `slates_generate_environment_plate` in the published package still
//     called — a 404 on every install until it was restored.
{
  const CHECK = '9 routes<->callers'
  const routesDir = join(desktopRoot, 'src', 'main', 'agent')
  if (!existsSync(routesDir)) {
    warn(`${CHECK}: slate not on disk beside slates-mcp; skipped`)
  } else {
    const { readdirSync } = await import('node:fs')
    const routeFiles = readdirSync(routesDir).filter((n) => /^routes.*\.ts$/.test(n)).map((n) => join(routesDir, n))
    const routes = new Map() // path -> file
    const legacy = new Map() // path -> who still calls it
    for (const f of routeFiles) {
      const src = readFileSync(f, 'utf8')
      // `[^\r\n]`, not `[^\n]`: slate's route files are CRLF on Windows, and a
      // trailing `\r` would keep the `legacy:` tag below from matching `$`.
      for (const m of src.matchAll(/r\.add\(\s*'(GET|POST|PUT|DELETE)'\s*,\s*'([^']+)'[^\r\n]*/g)) {
        routes.set(m[2], f)
        const tag = /\/\/\s*legacy:\s*(.+)$/.exec(m[0])
        if (tag) legacy.set(m[2], tag[1].trim())
      }
    }
    // Every ops file, the client that asks the app on their behalf (the account's prices, balance and guides), and the
    // app's own client, which says when a connection closes.
    const opFiles = readdirSync(join(sharedRoot, 'src', 'operations')).filter((n) => n.endsWith('.ts')).map((n) => `operations/${n}`)
    const opsSrc = [...opFiles, 'clients/account.ts', 'clients/desktop.ts'].map((file) => readFileSync(join(sharedRoot, 'src', file), 'utf8')).join('\n')
    const called = new Set()
    for (const m of opsSrc.matchAll(/desktop(?:\(\))?\s*\.\s*(?:get|post|put|delete|request|quote)\s*(?:<[^(]*?>)?\s*\(\s*['"`]([^'"`]+)['"`]/gs)) {
      // A templated path cannot be matched against a static route table; none
      // exist today, and one would be reported here rather than skipped.
      if (m[1].includes('${')) fail(CHECK, `op calls a templated desktop path this check cannot resolve: ${m[1]}`)
      else called.add(m[1])
    }
    // callers inside slate itself, outside the route files
    const walk = (dir, out = []) => {
      for (const n of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, n.name)
        if (n.isDirectory()) { if (n.name !== 'node_modules') walk(p, out) }
        else if (/\.(ts|tsx)$/.test(n.name) && !routeFiles.includes(p)) out.push(p)
      }
      return out
    }
    const slateSrc = walk(join(desktopRoot, 'src')).map((f) => readFileSync(f, 'utf8')).join('\n')
    const dead = [...routes.keys()].filter((path) => !called.has(path) && !legacy.has(path) && !slateSrc.includes(`'${path}'`) && !slateSrc.includes(`"${path}"`) && !slateSrc.includes('`' + path))
    const missing = [...called].filter((path) => !routes.has(path))
    if (dead.length) fail(CHECK, `${dead.length} desktop route(s) with no caller in the ops index or in slate, and no legacy marker: ${dead.join(', ')}`)
    if (missing.length) fail(CHECK, `${missing.length} route(s) called by an op but not registered in slate — a 404 on every install: ${missing.join(', ')}`)
    if (!dead.length && !missing.length) {
      pass(CHECK, `${routes.size} desktop routes, every one called (${legacy.size} legacy alias${legacy.size === 1 ? '' : 'es'} kept for published clients), and every op-called route exists`)
    }
  }
}

// ── 10. the API host, mirrored exactly once ────────────────────────────────
// `SLATES_API_URL` is the one literal for the production host. The desktop
// cannot import it into `src/shared/constants.ts` — that file is bundled into
// the renderer, and the package barrel reaches node built-ins — so it carries a
// mirror that must stay byte-equal. A drifted host is a login that quietly goes
// to the wrong API.
{
  const CHECK = '10 api-host-mirror'
  const constantsFile = join(desktopRoot, 'src', 'shared', 'constants.ts')
  if (!existsSync(constantsFile)) {
    warn(`${CHECK}: slate not on disk beside slates-mcp; skipped`)
  } else {
    const { SLATES_API_URL } = await import(pathToFileURL(join(sharedRoot, 'dist', 'api-url.js')).href)
    const m = /export const PROD_API_URL = '([^']+)'/.exec(readFileSync(constantsFile, 'utf8'))
    if (!m) fail(CHECK, 'slate/src/shared/constants.ts no longer declares PROD_API_URL as a string literal')
    else if (m[1] !== SLATES_API_URL) fail(CHECK, `slate PROD_API_URL '${m[1]}' ≠ shared SLATES_API_URL '${SLATES_API_URL}'`)
    else pass(CHECK, `slate mirrors SLATES_API_URL (${SLATES_API_URL})`)
  }
}

// ── 11. an op on a route newer than the last released desktop is gated ─────
// mcp-server publishes BEFORE the desktop that serves its new routes (runbook
// step 2 before step 5), so for a while every new op runs against the previous
// desktop. `requireCapability` turns that into "Update Slates" only when the op
// checks a token the previous desktop does NOT advertise; gating on an old
// token passes and then 404s. 28 ops shipped to the 1.6.0 candidate that way.
// The previous desktop is derived, never typed: the highest vX.Y.Z tag in
// ../slate, its routes and its AGENT_CAPABILITIES read with `git show`.
// Also asserted: every token an op checks is one the current desktop
// advertises (else the op refuses on every install), and the CLI doctor's
// REQUIRED_CAPABILITIES names exactly the tokens the ops check.
// NOT covered: an old route whose MEANING changed (a new field the previous
// desktop ignores, a new default it does not share). Those need a reading of
// the previous desktop's handler; sheet-tool-seats, image-variations,
// shot-position and edit-references-all-models are the 1.6.0 examples.
{
  const CHECK = '11 capability gates'
  const { execFileSync } = await import('node:child_process')
  const git = (...args) => execFileSync('git', ['-C', desktopRoot, ...args], { encoding: 'utf8' })
  let released = null
  try {
    const semver = (t) => t.slice(1).split('.').map(Number)
    const tags = git('tag', '--list', 'v*').split(/\r?\n/).filter((t) => /^v\d+\.\d+\.\d+$/.test(t))
    tags.sort((a, b) => { const [x, y] = [semver(a), semver(b)]; return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] })
    released = tags.at(-1) ?? null
  } catch { /* no git or no clone: warned below */ }
  if (!released) {
    warn(`${CHECK}: no released vX.Y.Z tag readable in ../slate; skipped`)
  } else {
    const capsIn = (src) => {
      const m = /const AGENT_CAPABILITIES = \[([\s\S]*?)\] as const/.exec(src)
      return new Set(m ? [...m[1].replace(/\/\/[^\r\n]*/g, '').matchAll(/'([^']+)'/g)].map((x) => x[1]) : [])
    }
    const routesIn = (src) => new Set([...src.matchAll(/r\.add\(\s*'(?:GET|POST|PUT|DELETE)'\s*,\s*'([^']+)'/g)].map((x) => x[1]))
    const oldCaps = capsIn(git('show', `${released}:src/main/agent/server.ts`))
    const nowCaps = capsIn(readFileSync(join(desktopRoot, 'src', 'main', 'agent', 'server.ts'), 'utf8'))
    const oldRoutes = new Set()
    for (const f of git('ls-tree', '--name-only', `${released}:src/main/agent/`).split(/\r?\n/).filter((n) => /^routes.*\.ts$/.test(n))) {
      for (const p of routesIn(git('show', `${released}:src/main/agent/${f}`))) oldRoutes.add(p)
    }
    if (oldCaps.size === 0 || oldRoutes.size === 0) fail(CHECK, `could not read ${released}'s capabilities or routes; the parser is stale`)

    // Top-level declarations across all operations modules: an op object, or a helper an op calls.
    const opsFiles = readOperationsFiles(repoRoot)
    const opsSrc = opsFiles.map((f) => f.content).join('\n')
    const decl = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+))/
    const blocks = []
    for (const { content } of opsFiles) {
      const lines = content.split(/\r?\n/)
      const fileBlocks = []
      for (let i = 0; i < lines.length; i++) {
        const m = decl.exec(lines[i])
        if (m) fileBlocks.push({ name: m[1] ?? m[2], start: i })
      }
      fileBlocks.forEach((b, k) => { b.body = lines.slice(b.start, fileBlocks[k + 1]?.start ?? lines.length).join('\n') })
      blocks.push(...fileBlocks)
    }
    const callRe = /desktop(?:\(\))?\s*\.\s*(?:get|post|put|delete|request|quote)\s*(?:<[^(]*?>)?\s*\(\s*['"`]([^'"`]+)['"`]/gs
    const byName = new Map(blocks.map((b) => [b.name, b]))
    // `hasCapability` gates too: the op asks for the token and takes an older route, or none, without it.
    const tokensIn = (b) => [...b.body.matchAll(/(?:requireCapability|hasCapability)\(\s*'([^']+)'/g)].map((x) => x[1])
    const gatedByNew = (b) => tokensIn(b).some((t) => nowCaps.has(t) && !oldCaps.has(t))
    const routesOf = (b, seen = new Set()) => {
      if (seen.has(b.name)) return new Set()
      seen.add(b.name)
      // A helper that checks a new token itself (orderPlaced) covers its own calls, for every op that uses it.
      const out = new Set(seen.size > 1 && gatedByNew(b) ? [] : [...b.body.matchAll(callRe)].map((x) => x[1]))
      for (const [, callee] of b.body.matchAll(/\b(\w+)\(/g)) {
        const h = byName.get(callee)
        if (h && h !== b && !/id:\s*'slates_/.test(h.body)) for (const p of routesOf(h, seen)) out.add(p)
      }
      return out
    }
    // Every token the file checks, in an op or in a helper an op calls (textSetItems, requireSoundPrecision):
    // doctor must list each one, or it reads green on a desktop that refuses the op.
    const used = new Set([...opsSrc.matchAll(/requireCapability\(\s*'([^']+)'/g)].map((x) => x[1]))
    const ungated = []
    for (const b of blocks) {
      const id = /\bid:\s*'(slates_[a-z0-9_]+)'/.exec(b.body)?.[1]
      if (!id) continue
      const tokens = tokensIn(b)
      const fresh = [...routesOf(b)].filter((p) => !oldRoutes.has(p))
      if (fresh.length && !gatedByNew(b)) {
        ungated.push(`${id} calls ${fresh.join(', ')}${tokens.length ? ` but checks only ${tokens.join(', ')}, which ${released} already advertises` : ' and checks no capability'}`)
      }
    }
    // A token an op only asks about (`hasCapability`) must be advertised too, or its newer route is never taken.
    const { readdirSync } = await import('node:fs')
    const beside = ['clients/account.ts', ...readdirSync(join(sharedRoot, 'src', 'operations')).filter((n) => n.endsWith('.ts') && n !== 'index.ts').map((n) => `operations/${n}`)]
      .map((file) => readFileSync(join(sharedRoot, 'src', file), 'utf8')).join('\n')
    const asked = [...`${opsSrc}\n${beside}`.matchAll(/hasCapability\(\s*'([^']+)'/g)].map((x) => x[1])
    const unknown = [...new Set([...used, ...asked])].filter((t) => !nowCaps.has(t))
    const doctorSrc = readFileSync(join(repoRoot, 'packages', 'cli', 'src', 'commands', 'doctor.ts'), 'utf8')
    const doctorList = /REQUIRED_CAPABILITIES[^=]*=\s*\[([\s\S]*?)\n\]/.exec(doctorSrc)?.[1] ?? ''
    const doctor = new Set([...doctorList.matchAll(/\[\s*'([^']+)'/g)].map((x) => x[1]))
    const doctorMissing = [...used].filter((t) => !doctor.has(t))
    const doctorExtra = [...doctor].filter((t) => !used.has(t) && !asked.includes(t))
    if (ungated.length) fail(CHECK, `${ungated.length} op(s) reach a route ${released} does not serve without a capability ${released} lacks — on that desktop they 404 instead of saying "Update Slates": ${ungated.join('; ')}`)
    if (unknown.length) fail(CHECK, `op(s) check capabilities the desktop does not advertise, so they refuse on every install: ${unknown.join(', ')}`)
    if (doctorMissing.length || doctorExtra.length) fail(CHECK, `packages/cli doctor REQUIRED_CAPABILITIES drifted from the ops: missing ${doctorMissing.join(', ') || 'none'}; extra ${doctorExtra.join(', ') || 'none'}`)
    if (!ungated.length && !unknown.length && !doctorMissing.length && !doctorExtra.length) {
      pass(CHECK, `every op on a route newer than ${released} checks a token ${released} lacks; ${used.size} tokens in use, all advertised, all in doctor`)
    }
  }
}

// ── 12. the view's lists, mirrored exactly ─────────────────────────────────
// `slates_get_view` / `slates_set_view` speak the desktop's `ViewReport`, whose
// lists (the lenses, the timeline's sides, the navigator's sections) live in
// slate's `src/shared/types/view.ts`. This package cannot import that file, so
// the ops carry a copy; a list that drifts is a schema refusing a value the app
// takes, or offering one it rejects.
{
  const CHECK = '12 view-lists-mirror'
  const viewFile = join(desktopRoot, 'src', 'shared', 'types', 'view.ts')
  if (!existsSync(viewFile)) {
    warn(`${CHECK}: slate not on disk beside slates-mcp; skipped`)
  } else {
    const view = readFileSync(viewFile, 'utf8')
    const opsSrc = readAllOperationsSource(repoRoot)
    const list = (src, name) => {
      const m = new RegExp(`const ${name}\\b[^=]*=\\s*\\[([^\\]]*)\\]`).exec(src)
      return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).join(',') : null
    }
    // 1.6.1: the selection op's surfaces and modes (`slates_set_selection`), and the seats the viewer's Cells
    // box offers (`slates_extract_grid_cells`), which live beside the cell prompt in storyboard-grids.ts.
    const gridFile = join(desktopRoot, 'src', 'shared', 'prompts', 'storyboard-grids.ts')
    const grids = existsSync(gridFile) ? readFileSync(gridFile, 'utf8') : ''
    const pairs = [
      ['LENSES', 'VIEW_LENSES', view],
      ['SETTINGS_PANES', 'VIEW_SETTINGS_PANES', view],
      ['CUT_SIDES', 'VIEW_CUT_SIDES', view],
      ['DOCK_SECTIONS', 'VIEW_DOCK_SECTIONS', view],
      ['WINDOW_LAYOUTS', 'VIEW_WINDOW_LAYOUTS', view],
      ['VIEWER_MODES', 'VIEW_VIEWER_MODES', view],
      ['SHAPE_SETTINGS', 'VIEW_SHAPE_SETTINGS', view],
      ['SELECTION_TARGETS', 'SELECTION_TARGETS', view],
      ['SELECTION_MODES', 'SELECTION_MODES', view],
      ['GRID_EXTRACT_MODELS', 'GRID_EXTRACT_SEATS', grids],
    ]
    const drift = pairs.flatMap(([desk, mine, from]) => {
      const a = list(from, desk)
      const b = list(opsSrc, mine)
      return a === null || b === null ? [`${a === null ? desk : mine} not found`] : a === b ? [] : [`${mine} [${b}] ≠ slate ${desk} [${a}]`]
    })
    // The overlay ops' look (L1): the text styles are a type union in slate, the rest single values.
    const read = (...parts) => {
      const file = join(desktopRoot, ...parts)
      return existsSync(file) ? readFileSync(file, 'utf8') : ''
    }
    const styles = read('src', 'shared', 'textStyles.ts')
    const sharedOverlays = read('src', 'shared', 'overlays.ts')
    const overlayPatch = read('src', 'shared', 'overlayPatch.ts')
    // Every quoted member, across lines: `type X = 'a' | 'b'` or one member per `|` line. Line comments
    // are dropped first, so one between members neither ends the union nor adds a quoted word.
    const union = (src, name) => {
      const m = new RegExp(`type ${name}\\s*=((?:\\s*\\|?\\s*'[^']+')+)`).exec(src.replace(/\/\/.*$/gm, ''))
      return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).join(',') : null
    }
    // The whole right-hand side, so 3.5 or 3 * 2 never reads as 3; quotes, `as const` and a line comment dropped.
    const value = (src, name) => {
      const m = new RegExp(`const ${name}\\b[^=]*=\\s*([^;\\n]+)`).exec(src)
      return m ? m[1].replace(/\/\/.*$/, '').replace(/\s+as\s+const\s*$/, '').trim().replace(/^'(.*)'$/, '$1') : null
    }
    // A { min, max } range: slate writes it inline at the field's check, this package as a named constant.
    const range = (src, re) => {
      const m = re.exec(src)
      return m ? `${Number(m[1])}..${Number(m[2])}` : null
    }
    const deskRange = (field) => range(sharedOverlays, new RegExp(`fraction\\(\\s*[\\w.]+\\s*,\\s*'${field}'\\s*,\\s*\\{\\s*min:\\s*([\\d.]+)\\s*,\\s*max:\\s*([\\d.]+)\\s*\\}`))
    // A named { min, max }: this package's, and slate's where it names one (the crossfade's milliseconds).
    const namedRange = (src, name) => range(src, new RegExp(`const ${name}\\b[^=]*=\\s*\\{\\s*min:\\s*([\\d.]+)\\s*,\\s*max:\\s*([\\d.]+)\\s*\\}`))
    const myRange = (name) => namedRange(opsSrc, name)
    // A list of numbers (the export's bitrates), and the sources of the sound rows below.
    const numbers = (src, name) => {
      const m = new RegExp(`const ${name}\\b[^=]*=\\s*\\[([^\\]]*)\\]`).exec(src)
      return m ? [...m[1].matchAll(/\d+(?:\.\d+)?/g)].map((x) => Number(x[0])).join(',') : null
    }
    // The ids of a list of objects, and each loudness target as `id LUFS dBTP`.
    const block = (src, name) => new RegExp(`const ${name}\\b[^=]*=\\s*[\\[{]([\\s\\S]*?)\\n[\\]}] as const`).exec(src)?.[1] ?? ''
    const ids = (src, name) => [...block(src, name).matchAll(/\bid: '([^']+)'/g)].map((x) => x[1]).join(',') || null
    const targets = (row, src) => [...block(src, 'LOUDNESS_TARGETS').matchAll(row)].map(([, ...cells]) => cells.join(' ')).join(',') || null
    const transitionsSrc = read('src', 'shared', 'transitions.ts')
    const bitrateSrc = read('src', 'shared', 'audioBitrate.ts')
    const keyframesSrc = read('src', 'shared', 'keyframes.ts')
    const gradeMaskRanges = /^(?:export )?const GRADE_MASK_KEY_RANGES = \{([\s\S]*?)^\}/m.exec(opsSrc)?.[1] ?? ''
    if (!gradeMaskRanges) drift.push('GRADE_MASK_KEY_RANGES not found')
    const effectRanges = /^(?:export )?const PICTURE_EFFECT_KEY_RANGES = \{([\s\S]*?)^\}/m.exec(opsSrc)?.[1] ?? ''
    if (!effectRanges) drift.push('PICTURE_EFFECT_KEY_RANGES not found')
    const values = [
      ['TextStyleId', union(styles, 'TextStyleId'), 'TEXT_STYLE_IDS', list(opsSrc, 'TEXT_STYLE_IDS')],
      ['DEFAULT_TEXT_STYLE', value(styles, 'DEFAULT_TEXT_STYLE'), 'TEXT_STYLE_DEFAULT', value(opsSrc, 'TEXT_STYLE_DEFAULT')],
      ['MAX_TEXT_LENGTH', value(sharedOverlays, 'MAX_TEXT_LENGTH'), 'OVERLAY_TEXT_MAX', value(opsSrc, 'OVERLAY_TEXT_MAX')],
      ['MAX_WORDS', value(overlayPatch, 'MAX_WORDS'), 'OVERLAY_WORDS_MAX', value(opsSrc, 'OVERLAY_WORDS_MAX')],
      ['MAX_WORD_LENGTH', value(overlayPatch, 'MAX_WORD_LENGTH'), 'OVERLAY_WORD_TEXT_MAX', value(opsSrc, 'OVERLAY_WORD_TEXT_MAX')],
      ["fraction(…, 'size')", deskRange('size'), 'OVERLAY_SIZE_RANGE', myRange('OVERLAY_SIZE_RANGE')],
      ['PICTURE_WIDTH', namedRange(sharedOverlays, 'PICTURE_WIDTH'), 'OVERLAY_WIDTH_RANGE', myRange('OVERLAY_WIDTH_RANGE')],
      // A text clip set exactly (slate 1.6.x): the fonts Slates carries, the exact size, the picture and the line.
      ['TextFontId', union(styles, 'TextFontId'), 'TEXT_FONT_IDS', list(opsSrc, 'TEXT_FONT_IDS')],
      ["fraction(…, 'fontSize')", deskRange('fontSize'), 'TEXT_FONT_SIZE_RANGE', myRange('TEXT_FONT_SIZE_RANGE')],
      ["fraction(…, 'pictureHeight')", deskRange('pictureHeight'), 'TEXT_PICTURE_HEIGHT_RANGE', myRange('TEXT_PICTURE_HEIGHT_RANGE')],
      ["fraction(…, 'pictureGap')", deskRange('pictureGap'), 'TEXT_PICTURE_GAP_RANGE', myRange('TEXT_PICTURE_GAP_RANGE')],
      ["fraction(…, 'gap')", deskRange('gap'), 'TEXT_LINE_GAP_RANGE', myRange('TEXT_LINE_GAP_RANGE')],
      ['MAX_LINE_NAME', value(sharedOverlays, 'MAX_LINE_NAME'), 'TEXT_LINE_NAME_MAX', value(opsSrc, 'TEXT_LINE_NAME_MAX')],
      ['MAX_LINE_PLACE', value(sharedOverlays, 'MAX_LINE_PLACE'), 'TEXT_LINE_PLACE_MAX', value(opsSrc, 'TEXT_LINE_PLACE_MAX')],
      // Sound to the sample: the sample rate, the crossfade's millisecond range and curves, the export's bitrates.
      ['AUDIO_SOURCE_FPS', value(read('src', 'shared', 'clipTiming.ts'), 'AUDIO_SOURCE_FPS'), 'SOUND_SAMPLE_RATE', value(opsSrc, 'SOUND_SAMPLE_RATE')],
      ['SOUND_CROSSFADE_MS', namedRange(transitionsSrc, 'SOUND_CROSSFADE_MS'), 'SOUND_CROSSFADE_MS', myRange('SOUND_CROSSFADE_MS')],
      ['SOUND_CURVES', list(transitionsSrc, 'SOUND_CURVES'), 'SOUND_CURVES', list(opsSrc, 'SOUND_CURVES')],
      ['AUDIO_BITRATES', numbers(bitrateSrc, 'AUDIO_BITRATES'), 'AUDIO_BITRATES', numbers(opsSrc, 'AUDIO_BITRATES')],
      ['DEFAULT_AUDIO_BITRATE', value(bitrateSrc, 'DEFAULT_AUDIO_BITRATE'), 'AUDIO_BITRATE_DEFAULT', value(opsSrc, 'AUDIO_BITRATE_DEFAULT')],
      ['DEFAULT_OVERLAY_SECONDS', value(read('src', 'main', 'editor', 'overlays.ts'), 'DEFAULT_OVERLAY_SECONDS'), 'OVERLAY_DEFAULT_SECONDS', value(opsSrc, 'OVERLAY_DEFAULT_SECONDS')],
      // slate writes the batch cap inline in `overlayItems`.
      ['overlayItems batch cap', /body\.items\.length\s*>\s*(\d+)/.exec(read('src', 'main', 'agent', 'routes-editor.ts'))?.[1] ?? null, 'OVERLAY_BATCH_MAX', value(opsSrc, 'OVERLAY_BATCH_MAX')],
      // Captions (L2): the emphasis tiers and the style add-captions falls back to (inline in slate); E4: the registry's item types.
      ['CAPTION_TIERS', list(read('src', 'shared', 'captionBuild.ts'), 'CAPTION_TIERS'), 'CAPTION_TIERS', list(opsSrc, 'CAPTION_TIERS')],
      ['RegistryType', union(read('src', 'main', 'layers', 'registry.ts'), 'RegistryType'), 'MOTION_REGISTRY_TYPES', list(opsSrc, 'MOTION_REGISTRY_TYPES')],
      ['CAPTION_COMPONENTS', list(read('src', 'main', 'layers', 'captionComponents.ts'), 'CAPTION_COMPONENTS'), 'CAPTION_COMPONENTS', list(opsSrc, 'CAPTION_COMPONENTS')],
      ['addCaptions style default', /const style = input\.style \?\? '([^']+)'/.exec(read('src', 'main', 'transcription', 'captions.ts'))?.[1] ?? null, 'CAPTION_STYLE_DEFAULT', value(opsSrc, 'CAPTION_STYLE_DEFAULT')],
      // Keyframes: the properties a key can animate, and the named curves (the op's enum; a bezier is the union's other arm).
      ['KeyframeProperty', union(read('src', 'shared', 'keyframes.ts'), 'KeyframeProperty'), 'KEYFRAME_PROPERTY_IDS', list(opsSrc, 'KEYFRAME_PROPERTY_IDS')],
      // The most moments one search returns and one call places.
      ['MAX_SPOKEN_HITS', value(read('src', 'shared', 'spokenSearch.ts'), 'MAX_SPOKEN_HITS'), 'SPOKEN_MOMENTS_MAX', value(opsSrc, 'SPOKEN_MOMENTS_MAX')],
      // Colour and sound (batch 2): the cameras and tones a grade takes, a .cube's sizes, the settings a paste carries,
      // a reverb's spaces, the shared effects a timeline holds, and each loudness target's id, LUFS and true peak.
      ['CAMERA_INPUTS', ids(read('src', 'shared', 'grade', 'cameraLog.ts'), 'CAMERA_INPUTS'), 'CAMERA_INPUT_IDS', list(opsSrc, 'CAMERA_INPUT_IDS')],
      ['TONES', list(read('src', 'shared', 'grade', 'cameraLog.ts'), 'TONES'), 'GRADE_TONES', list(opsSrc, 'GRADE_TONES')],
      ['CUBE_SIZES', numbers(read('src', 'shared', 'grade', 'cube.ts'), 'CUBE_SIZES'), 'LUT_SIZES', numbers(opsSrc, 'LUT_SIZES')],
      ['SETTING_PARTS', list(read('src', 'shared', 'clipCopy.ts'), 'SETTING_PARTS'), 'CLIP_SETTING_PARTS', list(opsSrc, 'CLIP_SETTING_PARTS')],
      ['REVERB_SPACES', list(read('src', 'shared', 'audioEffects.ts'), 'REVERB_SPACES'), 'REVERB_SPACES', list(opsSrc, 'REVERB_SPACES')],
      ['MAX_RETURNS', value(read('src', 'shared', 'sends.ts'), 'MAX_RETURNS'), 'SHARED_EFFECTS_MAX', value(opsSrc, 'SHARED_EFFECTS_MAX')],
      // Sound (batch 3): the most bands an EQ holds, what one can be and what makes it move, a saturation's characters, the built-in presets, the effects with an Auto button, a fitted song's length.
      ['EQ_MAX_BANDS', value(read('src', 'shared', 'audioEffects.ts'), 'EQ_MAX_BANDS'), 'EQ_MAX_BANDS', value(opsSrc, 'EQ_MAX_BANDS')],
      ['EQ_TYPES', list(read('src', 'shared', 'audioEffects.ts'), 'EQ_TYPES'), 'EQ_TYPES', list(opsSrc, 'EQ_TYPES')],
      ['EQ_MOVE_PARAMS', list(read('src', 'shared', 'audioEffects.ts'), 'EQ_MOVE_PARAMS'), 'EQ_MOVE_PARAMS', list(opsSrc, 'EQ_MOVE_PARAMS')],
      ['SATURATION_CHARACTERS', list(read('src', 'shared', 'audioEffects.ts'), 'SATURATION_CHARACTERS'), 'SATURATION_CHARACTERS', list(opsSrc, 'SATURATION_CHARACTERS')],
      // The hand edits: the ready-made movements by name, and the rates the timeline plays at.
      ['MOVEMENTS', [.../const MOVEMENTS = \{([\s\S]*?)\n\}/.exec(read('src', 'shared', 'clipMovement.ts'))?.[1].matchAll(/^\s*'?([\w-]+)'?: \{ slot/gm) ?? []].map((x) => x[1]).join(',') || null, 'MOVEMENT_NAMES', list(opsSrc, 'MOVEMENT_NAMES')],
      ['PLAY_RATES', numbers(read('src', 'shared', 'playRate.ts'), 'PLAY_RATES'), 'PLAY_RATES', numbers(opsSrc, 'PLAY_RATES')],
      ['CHANNEL_USES', list(read('src', 'shared', 'audioEffects.ts'), 'CHANNEL_USES'), 'CHANNEL_USES', list(opsSrc, 'CHANNEL_USES')],
      ['VOICE_STYLES', list(read('src', 'shared', 'audioEffects.ts'), 'VOICE_STYLES'), 'VOICE_STYLES', list(opsSrc, 'VOICE_STYLES')],
      ['BLEND_MODES', list(read('src', 'shared', 'clipLook.ts'), 'BLEND_MODES'), 'BLEND_MODES', list(opsSrc, 'BLEND_MODES')],
      ['AUDIO_PRESETS', [.../const AUDIO_PRESETS\b[^=]*= \[([\s\S]*?)\n\]/.exec(read('src', 'shared', 'audioPresets.ts'))?.[1].matchAll(/\bid: '([^']+)'/g) ?? []].map((x) => x[1]).join(',') || null, 'AUDIO_PRESET_IDS', list(opsSrc, 'AUDIO_PRESET_IDS')],
      ['CALIBRATED_TYPES', list(read('src', 'shared', 'audioPresets.ts'), 'CALIBRATED_TYPES'), 'CALIBRATED_EFFECTS', list(opsSrc, 'CALIBRATED_EFFECTS')],
      ['FIT_RANGE', namedRange(read('src', 'shared', 'musicFit.ts'), 'FIT_RANGE'), 'FIT_RANGE', myRange('FIT_RANGE')],
      ['LOUDNESS_TARGETS', targets(/id: '([\w-]+)',.*?integratedLufs: (-?\d+), truePeakDbtp: (-?\d+)/g, read('src', 'shared', 'loudness.ts')), 'LOUDNESS_TARGETS', targets(/'?([\w-]+)'?: \[(-?\d+), (-?\d+)\]/g, opsSrc)],
      ['Easing', union(read('src', 'shared', 'keyframes.ts'), 'Easing'), 'keyframeEasing', /const keyframeEasing = z\.union\(\[\s*z\.enum\(\[([^\]]*)\]/.exec(opsSrc)?.[1].match(/'[^']+'/g)?.map((x) => x.slice(1, -1)).join(',') ?? null],
    ]
    for (const [desk, a, mine, b] of values) {
      if (a === null || b === null) drift.push(`${a === null ? desk : mine} not found`)
      else if (a !== b) drift.push(`${mine} [${b}] ≠ slate ${desk} [${a}]`)
    }
    for (const [name, ranges] of [['GRADE_MASK_KEY_RANGES', gradeMaskRanges], ['PICTURE_EFFECT_KEY_RANGES', effectRanges]]) for (const [, id] of ranges.matchAll(/^\s*(\w+):/gm)) {
      const bounds = new RegExp('^\\s*' + id + ': \\{ min: (-?[\\d.]+), max: (-?[\\d.]+)', 'm')
      const desktopRange = range(keyframesSrc, bounds)
      if (!desktopRange || desktopRange !== range(ranges, bounds)) {
        drift.push(name + '.' + id + ' differs from slate KEYFRAME_PROPERTIES')
      }
    }
    if (drift.length) fail(CHECK, drift.join('; '))
    else pass(CHECK, `${pairs.length} view lists and ${values.length} overlay values equal slate's`)
  }
}

// ── 13. the asset name and note limits, mirrored exactly ───────────────────
// `slates_upload_reference_image` and `slates_update_asset` carry the desktop's limits on a given label and
// note (slate/src/shared/assetLabel.ts) so a model is refused before the call. The desktop enforces; a copy
// that drifts is a schema refusing a name the app takes, or passing one it rejects.
{
  const CHECK = '13 asset-name-limits-mirror'
  const file = join(desktopRoot, 'src', 'shared', 'assetLabel.ts')
  if (!existsSync(file)) {
    warn(`${CHECK}: slate not on disk beside slates-mcp; skipped`)
  } else {
    const desk = readFileSync(file, 'utf8')
    const opsSrc = readAllOperationsSource(repoRoot)
    const num = (src, name) => Number(new RegExp(`const ${name}\\s*=\\s*(\\d+)`).exec(src)?.[1] ?? NaN)
    const pairs = [['MAX_ASSET_LABEL', 'ASSET_LABEL_MAX'], ['MAX_ASSET_NOTE', 'ASSET_NOTE_MAX']]
    const drift = pairs.flatMap(([d, m]) => {
      const [a, b] = [num(desk, d), num(opsSrc, m)]
      return Number.isNaN(a) || Number.isNaN(b) ? [`${Number.isNaN(a) ? d : m} not found`] : a === b ? [] : [`${m} ${b} ≠ slate ${d} ${a}`]
    })
    if (drift.length) fail(CHECK, drift.join('; '))
    else pass(CHECK, `label and note limits equal slate's`)
  }
}

// ── 13b. slates_update_script_document says every rule Slates refuses it on ─
// The desktop refuses the whole write when one rule is broken, and until 2026-12-24 the description named none of the
// structure rules, so agents learned them one refused call at a time. Each refusal in the desktop's writer has its words
// here; a new refusal, or a dropped line, fails.
{
  const CHECK = '13b script-document-rules'
  const file = join(desktopRoot, 'src', 'main', 'storage', 'scriptDocument.ts')
  if (!existsSync(file)) {
    warn(`${CHECK}: slate not on disk beside slates-mcp; skipped`)
  } else {
    const SAYS = {
      'A scene needs at least one document block': 'at least one block',
      'Two blocks have the id ${b.id}. Give each block its own, across the whole script.': 'block ids are unique across the document',
      'The paragraphs do not cover the text of scene ${scene.id} in order. ': 'one paragraph for each line of the scene’s text',
      'Paragraph ${b.id} takes no label': 'A paragraph has no label',
      'Put the words of the ${b.kind} ${b.id} in its label': 'their words go in label',
      'Heading ${b.id} takes level 2 or 3': 'level 2 or 3',
      'A mark on block ${b.id} must be strong or em, from 0 to ${length}': 'marks are strong or em, with offsets counted inside',
      'SCRIPT_CONFLICT': 'Stale writes are refused',
      'Scene actions cannot be combined with other edits': 'move, sceneAction and restoreRevision each go alone',
      'Restore cannot be combined with edits': 'move, sceneAction and restoreRevision each go alone',
      'Move cannot be combined with edits': 'move, sceneAction and restoreRevision each go alone',
      'This newer scene now contains media or shots. Keep it and undo its text locally.': 'refused when a scene added since holds media or Shots',
      'Block cannot move farther': 'refused at either end',
      'A shot crosses these paragraphs. Move its containing section.': 'a Shot runs across those paragraphs',
      'This move would separate a saved section. Move its containing passage instead.': 'separate a saved section',
      'Invalid scene boundary': 'stay inside the scene’s text',
      'An edit runs to ${edit.at + edit.removed}, past the end of scene ${scene.id} at ${scene.script.length}. Offsets count from the text the edit before it left.': 'stay inside the scene’s text',
      'Invalid shot selection': 'stay inside the scene’s text',
      'Scene ${scene.id} is in structures twice. Send its blocks once.': 'one entry a scene',
      // The input schema refuses these before the call, or they name an id the document does not have.
      'Every block needs an id': null, 'Block ${b.id} must be a paragraph, heading or direction': null, 'An edit takes at and removed, whole numbers of 0 or more, and text': null,
      'No scene ${edit.sceneId} on this board. slates_get_script_document lists its scenes.': null, 'No scene ${structure.sceneId} on this board. slates_get_script_document lists its scenes.': null,
      'Ordered edits required': null, 'Unknown scene action': null,
      'Scene belongs to another document': null, 'Invalid block move': null,
    }
    const desk = readFileSync(file, 'utf8')
    // The checker of blocks and the writer; the suggestion and section writers below them serve other tools.
    const from = (name) => desk.slice(desk.indexOf(`function ${name}(`)).split(/\n}\r?\n/)[0]
    const refusals = [...`${from('validateBlocks')}\n${from('writeScriptDocument')}`.matchAll(/new ScriptRule\(['`]([^'`:]+)/g)].map((m) => m[1])
    const description = ALL_OPERATIONS.find((op) => op.id === 'slates_update_script_document')?.description ?? ''
    const drift = [...new Set(refusals)].flatMap((rule) =>
      !(rule in SAYS) ? [`slate refuses on "${rule}", which this check does not know: say it in the description and here`]
        : SAYS[rule] && !description.includes(SAYS[rule]) ? [`"${rule}" is not said`] : [])
    if (refusals.length < 20) drift.push(`only ${refusals.length} refusals read from slate; update this check`)
    if (description.length > 2048) drift.push(`description ${description.length} > 2048`)
    if (drift.length) fail(CHECK, drift.join('; '))
    else pass(CHECK, `the description says all ${new Set(refusals).size} rules Slates refuses on`)
  }
}

// ── 14. a schema the renderer cannot read is refused, never sent as {} ──────
// zod-to-json-schema 3 turns a zod 4 schema into `{}` without an error; an op built from
// bare `zod` instead of `zod/v3` would ship with no parameters, the shape that broke slate.
{
  const CHECK = '14 schema-renders'
  const { toolDefinition } = shared
  const broken = []
  for (const op of ALL_OPERATIONS) {
    try {
      if (toolDefinition(op).inputSchema.type !== 'object') broken.push(op.id)
    } catch {
      broken.push(op.id)
    }
  }
  let probe = 'the empty-schema refusal in toolDefinition() is gone'
  try {
    const { z: z4 } = await import('zod/v4')
    toolDefinition({ id: 'probe_zod4', description: 'probe', input: z4.object({ a: z4.string() }), billable: false })
  } catch (error) {
    probe = /not an object/.test(String(error?.message)) ? null : `the probe failed another way: ${error?.message}`
  }
  if (broken.length) fail(CHECK, `tools whose schema does not render as an object: ${broken.join(', ')}`)
  else if (probe) fail(CHECK, `a zod 4 schema rendered without the refusal: ${probe}`)
  else pass(CHECK, `${ALL_OPERATIONS.length} tools render object schemas; a zod 4 schema is refused`)
}

// ── 15. every schema is draft 2020-12, the draft Claude's API reads ─────────
// The API refuses a whole request whose tool schema is not 2020-12 (HTTP 400), and Claude Code drops
// the tool. zod-to-json-schema writes tuples the draft-07 way; toolDefinition() rewrites them. Five
// tools shipped unusable that way from 0.6.3 to 0.6.5 (2026-10-26).
{
  const CHECK = '15 schema-draft-2020'
  const { toolDefinition } = shared
  const { z } = await import('zod/v3')
  const { default: Ajv2020 } = await import('ajv/dist/2020.js')
  const ajv = new Ajv2020({ strict: false })
  const invalid = []
  for (const op of ALL_OPERATIONS) {
    try {
      ajv.compile(toolDefinition(op).inputSchema)
    } catch (error) {
      invalid.push(`${op.id} (${String(error?.message).slice(0, 120)})`)
    }
  }
  const tuple = toolDefinition({ id: 'probe_tuple', description: 'probe', input: z.object({ t: z.tuple([z.number(), z.string()]) }), billable: false })
  const probe = Array.isArray(tuple.inputSchema.properties.t.prefixItems) ? null : 'a tuple no longer renders as prefixItems'
  if (invalid.length) fail(CHECK, `tool schemas Claude's API refuses: ${invalid.join('; ')}`)
  else if (probe) fail(CHECK, probe)
  else pass(CHECK, `${ALL_OPERATIONS.length} tool schemas compile as draft 2020-12; a tuple renders as prefixItems`)
}

// ── 17. the frame rates, mirrored exactly ──────────────────────────────────
// slate's file has no imports, so it is run: a rate added, dropped or named another way there fails here.
{
  const CHECK = '17 frame-rates-mirror'
  const file = join(desktopRoot, 'src', 'shared', 'frameRates.ts')
  if (!existsSync(file)) {
    warn(`${CHECK}: slate's frameRates.ts not on disk; skipped`)
  } else {
    const js = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
    const desk = await import(`data:text/javascript,${encodeURIComponent(js)}`)
    const mine = await import(pathToFileURL(join(sharedRoot, 'dist', 'operations', 'frame-rates.js')).href)
    const drift = []
    if (desk.FRAME_RATES.join() !== mine.FRAME_RATES.join()) drift.push(`[${mine.FRAME_RATES}] ≠ slate [${desk.FRAME_RATES}]`)
    // Every hundredth and thousandth from 1 to 130, and each rate in full.
    const asked = [...desk.FRAME_RATES, ...Array.from({ length: 129_001 }, (_, i) => (1000 + i) / 1000)]
    const read = (value) => { try { return desk.readFrameRate(value) } catch { return null } }
    for (const value of asked) {
      const [a, b] = [read(value), mine.frameRateOf(value)]
      if (a !== b) drift.push(`${value} is read as ${b}, slate reads ${a}`)
      if (a !== null && desk.rateName(value) !== mine.frameRateName(value)) drift.push(`${value} is named ${mine.frameRateName(value)}, slate names it ${desk.rateName(value)}`)
    }
    // Every field that sets a rate takes every one of them.
    const project = { projectId: '00000000-0000-4000-8000-000000000001' }
    for (const [id, input] of [['slates_update_timeline_settings', (r) => ({ frameRate: r })], ['slates_update_timeline_settings', (r) => ({ delivery: { formats: ['9:16'], encoding: { fps: r } } })],
      ['slates_export_video', (r) => ({ outputPath: 'C:\\a.mp4', fps: r })], ['slates_apply_timeline', (r) => ({ settings: { frameRate: r } })]]) {
      const op = ALL_OPERATIONS.find((o) => o.id === id)
      for (const rate of desk.FRAME_RATES) for (const value of [rate, Number(desk.rateName(rate))]) if (!op.input.safeParse({ ...project, ...input(value) }).success) drift.push(`${id} refuses ${value}`)
      if (op.input.safeParse({ ...project, ...input(48) }).success) drift.push(`${id} takes 48`)
    }
    if (drift.length) fail(CHECK, `${drift.length} differ: ${drift.slice(0, 5).join('; ')}`)
    else pass(CHECK, `${mine.FRAME_RATES.length} rates, ${asked.length} numbers taken, refused and named as slate does`)
  }
}

// ── 16. the previs scene's lists and bounds, mirrored exactly ──────────────
// `slates_previs_create` / `slates_previs_patch` validate a scene before the call; slate's
// `src/shared/previs.ts` (`normalizePrevisScene`) is what enforces it. A copy that drifts is a schema refusing a
// scene the app takes, or sending one it rejects (an id with `.` or `:` breaks every human path, `actor:<id>.pos`).
{
  const CHECK = '16 previs-mirror'
  // An older app silently ignores unknown fields. Prove that only a program asks for
  // the new capability and that a refusal stops the write on both paths.
  const program = { source: 'ground(false)', params: { rate: 2 } }
  for (const action of ['create', 'patch']) {
    const op = ALL_OPERATIONS.find((o) => o.id === 'slates_previs_' + action)
    const create = action === 'create'
    const ref = create ? {} : { code: 'PRV-1' }
    const posts = []
    let modern = false
    const ctx = { desktop: () => ({
      requireCapability(cap) {
        if (!modern && cap !== 'previs-3d') throw new Error(cap)
      },
      post(path, body) {
        posts.push({ path, body })
        return { scene: { program: body.program } }
      },
    }) }
    const run = (fields) => op.run(op.input.parse({ ...ref, ...fields }), ctx)
    const scene = { version: 1, format: { durationSec: 3, aspect: '16:9' }, set: { ground: 'checker', blocks: [] }, actors: [], shots: [] }
    const nested = create ? { scene: { ...scene, program } } : { ...ref, patch: { program } }
    if (op.input.safeParse(nested).success) fail(CHECK, action + ' silently dropped a nested program')
    if (create && op.input.safeParse({ scene, program: { ...program, format: { fps: 30 } } }).success) fail(CHECK, 'accepted conflicting formats')
    await run({ name: 'Blocking' })
    if (posts.length !== 1) fail(CHECK, action + ' requires an update even for ordinary scenes')
    for (const value of create ? [program] : [program, null]) {
      try {
        await run({ program: value })
        fail(CHECK, action + ' accepted a program change on an older desktop')
      } catch (error) {
        if (error.message !== 'previs-program') fail(CHECK, action + ' refused for the wrong reason: ' + error.message)
      }
    }
    if (posts.length !== 1) fail(CHECK, action + ' wrote to an older desktop before checking capability')
    modern = true
    const sent = create ? { ...program, format: { durationSec: 3 } } : { params: { rate: 0 } }
    const result = await run({ program: sent })
    if (posts[1]?.path !== '/agent/previs/' + action ||
        JSON.stringify(result.data.scene.program) !== JSON.stringify(sent)) fail(CHECK, action + ' dropped program data')
    if (create) {
      if (op.input.safeParse({ program: null }).success) fail(CHECK, 'create accepted program removal')
    } else {
      const overrideHuman = ['program.params.rate', 'actor:prg-Wheel.pos']
      await run({ program: null, overrideHuman })
      if (posts[2]?.body.program !== null || posts[2].body.overrideHuman?.join() !== overrideHuman.join()) {
        fail(CHECK, 'patch lost removal or its explicit human edit overrides')
      }
    }
    for (const bad of [{ source: '  ' }, { source: 'x'.repeat(64001) }, { ...program, params: { rate: '2' } },
      { ...program, params: { 'a.b': 3 } }, { ...program, params: Object.fromEntries(Array.from({ length: 49 }, (_, i) => ['x' + i, 0])) },
      { ...program, compiled: {} },
      create ? { params: { rate: 1 } } : { ...program, format: { durationSec: 3 } }]) {
      if (op.input.safeParse({ ...ref, program: bad }).success) fail(CHECK, action + ' accepted ' + JSON.stringify(bad).slice(0, 96))
    }
  }
  const file = join(desktopRoot, 'src', 'shared', 'previs.ts')
  if (!existsSync(file)) {
    warn(`${CHECK}: slate not on disk beside slates-mcp; skipped`)
  } else {
    const desk = readFileSync(file, 'utf8')
    const opsSrc = readAllOperationsSource(repoRoot)
    const list = (src, name) => {
      const m = new RegExp(`const ${name}\\b[^=]*=\\s*\\[([^\\]]*)\\]`).exec(src)
      return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).join(',') : null
    }
    // Each `key: { min, max }` of the named object, in order.
    const limits = (src, name) => {
      const body = new RegExp(`const ${name}\\b[^=]*=\\s*\\{([\\s\\S]*?)\\n\\}`).exec(src)?.[1]
      return body ? [...body.matchAll(/(\w+):\s*\{\s*min:\s*([\d.]+)\s*,\s*max:\s*([\d.]+)\s*\}/g)]
        .map(([, key, min, max]) => `${key} ${Number(min)}..${Number(max)}`).join('; ') : null
    }
    const pattern = (src, name) => new RegExp(`const ${name}\\s*=\\s*(/[^\\n]+/[a-z]*)`).exec(src)?.[1] ?? null
    const pairs = [
      ['PREVIS_ASPECTS', list], ['PREVIS_GROUNDS', list], ['PREVIS_SILHOUETTES', list], ['PREVIS_EASINGS', list],
      ['PREVIS_LIMITS', limits], ['PREVIS_ID_PATTERN', pattern],
    ]
    const drift = pairs.flatMap(([name, read]) => {
      const [a, b] = [read(desk, name), read(opsSrc, name)]
      if (a === null || b === null || a === '' || b === '') return [`${name} not found in ${a ? 'slates-mcp' : 'slate'}`]
      // A mirror nothing reads is decoration: each must be used past its own declaration.
      const used = opsSrc.split(name).length - 1 >= 2
      return [...(a === b ? [] : [`${name} [${b}] ≠ slate [${a}]`]), ...(used ? [] : [`${name} is declared but no schema uses it`])]
    })
    if (drift.length) fail(CHECK, drift.join('; '))
    else pass(CHECK, `${pairs.length} previs lists, bounds and the id pattern equal slate's`)
  }
}

// ── report ──────────────────────────────────────────────────────────────────
for (const w of warnings) console.warn(`  !!  skipped: ${w}`)
if (failures.length > 0) {
  console.error('\nagent-surface-lockstep-check FAILED:')
  for (const f of failures) console.error(`  ✗ ${f}`)
  process.exit(1)
}
console.log('agent-surface-lockstep-check passed')

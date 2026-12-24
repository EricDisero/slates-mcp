#!/usr/bin/env node
// Does the MCP server actually PUT the doctrine on the wire?
//
// The lockstep check proves we pass `instructions` into `new Server(...)`. That
// is a source-level claim. This spawns the real stdio server, does a real
// initialize handshake with the real SDK client, and reads `instructions` back
// off the InitializeResult — the same field a Claude Code / Cursor / Codex
// session receives.
//
// It cannot prove a given CLIENT reads or keeps them (that is the human check in
// slate/docs/testing/2026-09-22-carried-over-checks.md), but it closes the gap
// between "we set the field" and "the field arrives".
//
//   node scripts/mcp-instructions-smoke.mjs
//
// No credentials needed: initialize happens before any tool call, so nothing
// here touches slates-api or the desktop.

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mcpFixture } from './ad-variant-export-check.mjs'
import { brainDir } from './brain-source.mjs'

// The servers spawned below hold the brain from its folder (shared/src/skills/served.ts), as a member's holds it
// from the server; this process reads the same folder to count what they should expose.
const brain = brainDir()
if (brain) {
  process.env.SLATES_DEV = '1'
  process.env.SLATES_BRAIN_DIR = brain
}
// Single-repo CI has no brain (brainDir() is null there), so the checks that read a playbook or a model guide are
// skipped, loudly; a local run always has one.
const skipNoBrain = (what) => console.log(`  ..  skipped (no brain in single-repo CI): ${what}`)

const here = dirname(fileURLToPath(import.meta.url))
const serverPath = join(here, '..', 'packages', 'mcp', 'dist', 'server.js')

if (!existsSync(serverPath)) {
  console.error(`[mcp-smoke] ${serverPath} missing — run \`npm run build\` first.`)
  process.exit(1)
}

// Claude Code keeps the first 2,048 characters of a server's instructions
// (code.claude.com/docs/en/mcp, § Scale with MCP tool search). 0.6.0's cut fell
// mid-sentence in the spend-approval step, so the whole Essentials section must
// end inside it, including when the UPDATE AVAILABLE notice follows the first paragraph.
const CLAUDE_CODE_INSTRUCTIONS_CUT = 2048
function essentialsInCut(label, text) {
  const start = text.indexOf('## Essentials')
  const next = start < 0 ? -1 : text.indexOf('\n## ', start + 1)
  check(`${label}: instructions carry an Essentials section`, start >= 0 && next > start)
  if (start < 0 || next < 0) return
  check(
    `${label}: Essentials end inside Claude Code's ${CLAUDE_CODE_INSTRUCTIONS_CUT}-character cut`,
    next <= CLAUDE_CODE_INSTRUCTIONS_CUT,
    `they end at character ${next}`
  )
  const kept = text.slice(0, CLAUDE_CODE_INSTRUCTIONS_CUT)
  for (const marker of ['FINDING TOOLS', 'slates_estimate_generation_cost', 'confirm: true', 'REAL NUMBERS ONLY', 'slates_get_workspace_state', 'slates_get_prompting_guide', 'topic: "working-method"']) {
    check(`${label}: "${marker}" survives the cut`, kept.includes(marker))
  }
  console.log(`  ..  ${label}: Essentials end at character ${next} of ${CLAUDE_CODE_INSTRUCTIONS_CUT}`)
}

// Claude Code keeps 4,096 from v2.1.296 (second-brain rules/mcp-server-design.md § The instructions). The
// Director card, how every job starts, must end inside it: behind the every-request rules it began past 6,000.
const CLAUDE_CODE_INSTRUCTIONS_KEPT = 4096
function directorCardInCut(label, text, card) {
  const start = text.indexOf(card)
  const end = start < 0 ? -1 : start + card.length
  check(`${label}: the Director card ends inside Claude Code's ${CLAUDE_CODE_INSTRUCTIONS_KEPT}-character cut`, start >= 0 && end <= CLAUDE_CODE_INSTRUCTIONS_KEPT, start < 0 ? 'the card is not in the instructions' : `it ends at character ${end}`)
  if (start >= 0) console.log(`  ..  ${label}: the Director card ends at character ${end} of ${CLAUDE_CODE_INSTRUCTIONS_KEPT}`)
}
const { DIRECTOR_CARD } = await import(pathToFileURL(join(here, '..', 'packages', 'shared', 'dist', 'index.js')).href)

// Current Codex MCP guidance asks for a self-contained first 512 characters.
function firstParagraphInCut(label, text) {
  const kept = text.slice(0, 512)
  for (const marker of ['slates_get_prompting_guide', 'spend credits', 'estimate every step', 'show the itemized total', 'wait for approval']) {
    check(`${label}: first 512 characters carry "${marker}"`, kept.includes(marker))
  }
  const versionEnd = text.indexOf('\n\n')
  const paragraphEnd = text.indexOf('\n\n', versionEnd + 2)
  const noticeStart = text.indexOf('UPDATE AVAILABLE')
  check(`${label}: update notice follows the complete first doctrine paragraph`, paragraphEnd > versionEnd && (noticeStart < 0 || noticeStart > paragraphEnd))
}

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) {
    console.log(`  ok  ${name}`)
    return
  }
  failures++
  console.error(`  !! ${name}${detail ? ` — ${detail}` : ''}`)
}

// No flag: the smoke reads what a user's client gets. It ran with `--tools=flat`
// until 0.6.1, so it never saw the nine-tool default that shipped in 0.6.0.
const fixture = await mcpFixture()
const transport = new StdioClientTransport({
  command: process.execPath,
  args: fixture.args,
  env: fixture.env,
  stderr: 'pipe',
})
const client = new Client({ name: 'slates-instructions-smoke', version: '1.0.0' })

await client.connect(transport)

const instructions = client.getInstructions()
const tools = (await client.listTools()).tools

console.log('mcp-instructions-smoke')
check(
  'the server sends `instructions` at all',
  typeof instructions === 'string' && instructions.length > 0
)
check(
  'instructions open with the running server version (so an agent can answer "what version")',
  typeof instructions === 'string' && /^Slates MCP server v\d+\.\d+\.\d+ \(@slatesvideo\/mcp-server\)\./.test(instructions)
)

if (typeof instructions === 'string') {
  // The spine. If a fork ever ate one of these, an MCP client would be briefed
  // on less than the desktop is and nobody would notice until a user did.
  // Since 2026-10-17 the wire carries the Essentials and the every-request
  // rules; the full working method is served by the guide topic checked below.
  for (const spine of [
    '## Essentials',
    '## Every request',
    'topic: "working-method"',
    'REAL NUMBERS ONLY',
    // 'MODEL ROUTING' became 'MODEL KINDS' on 2026-08-30: the per-seat table
    // moved onto the ops that make the choice, and what stays in the
    // instructions is the one thing no single op can say — that the three
    // kinds are disjoint.
    'MODEL KINDS',
    'slates_get_prompting_guide',
  ]) {
    check(`instructions carry "${spine}"`, instructions.includes(spine))
  }
  // The MCP fork: `present_plan` is a DESKTOP loop-level tool this surface never
  // sees, so naming it here would send a client after a tool that does not exist.
  check(
    'instructions do NOT name present_plan (a desktop-only tool)',
    !instructions.includes('call present_plan'),
    'the mcp fork of working-method step 4 has regressed to the desktop text'
  )
  check(
    'instructions tell a client with no skill files what to do',
    instructions.includes('Working without skill files')
  )
  console.log(`  ..  ${instructions.length} chars of instructions on the wire`)
  firstParagraphInCut('the current run', instructions)
  essentialsInCut('the current run', instructions)
  directorCardInCut('the current run', instructions, DIRECTOR_CARD)
}

check('tool list is non-empty', tools.length > 0, `${tools.length}`)
const generateImage = tools.find((t) => t.name === 'slates_generate_image')
check('slates_generate_image is exposed', !!generateImage)
check('slates_generate_video is listed by default', tools.some((t) => t.name === 'slates_generate_video'))
for (const [name, readOnly] of [
  ['slates_export_cuts', false], ['slates_get_export_batch', true], ['slates_cancel_export_batch', false],
  ['slates_get_variant_grid', true], ['slates_reframe_clip', false], ['slates_get_reframe_report', true],
  ['slates_get_recipe', true], ['slates_export_google_ads_editor_csv', false],
]) {
  const tool = tools.find(t => t.name === name)
  check(`${name} is exposed by default with correct read/write annotations`, !!tool && tool.annotations?.readOnlyHint === readOnly && tool.annotations?.openWorldHint === false)
}
if (generateImage) check('no cross-model blacklist in the schema', !generateImage.description.includes('"photorealistic"'))

// Tool discovery is read-only; it must not change the MCP list seen on startup.
{
  const search = await client.callTool({ name: 'slates_load_tools', arguments: { query: 'animate these photos' } })
  const matches = search.structuredContent?.matches ?? []
  check('a photo animation brief discovers video generation', matches.slice(0, 3).some(match => match.name === 'slates_generate_video'))
  await client.callTool({ name: 'slates_load_tools', arguments: { names: ['slates_generate_video'] } })
  check('exact tool discovery leaves the full MCP list fixed', JSON.stringify((await client.listTools()).tools) === JSON.stringify(tools))
}

// ── the guide gate over the wire: no guide read on this connection, no generation ──
if (!brain) skipNoBrain('the guide gate over the wire (the model guides are in the brain)')
else {
  const refused = await client.callTool({ name: 'slates_generate_image', arguments: { prompt: 'a quiet room' } })
  const text = (refused.content ?? []).map((c) => c.text ?? '').join('\n')
  const guide = /topic "([^"]+)"/.exec(text)?.[1]
  check('a generation before its guide is read is refused, with the guide named', refused.isError === true && /^Error: Refused: this session has not read/.test(text) && !!guide, text.slice(0, 200))
  // Read it, as an agent must, so the checks below reach the op itself.
  await client.callTool({ name: 'slates_get_prompting_guide', arguments: { topic: guide, depth: 'full' } })
  // A guide served as a prompt or a resource is read too.
  const gated = async (model) => (((await client.callTool({ name: 'slates_generate_video', arguments: { prompt: 'a quiet room', model } })).content ?? [])[0]?.text ?? '')
  const viaPrompt = 'slates-prompting-kling-v4-5'
  const viaResource = 'slates-prompting-seedance-2-5'
  const before = [await gated('kling-v4.5'), await gated('seedance-2.5')]
  await client.getPrompt({ name: viaPrompt })
  await client.readResource({ uri: `slates://skill/${viaResource}` })
  const after = [await gated('kling-v4.5'), await gated('seedance-2.5')]
  check('a guide served as a prompt or a resource opens the gate for its model',
    before.every((t) => /^Error: Refused: this session has not read/.test(t)) && after.every((t) => !/this session has not read/.test(t)),
    JSON.stringify([...before, ...after].map((t) => t.slice(0, 120))))
}

// ── the enforcement, end to end, through the real MCP call path ────────────
//
// `slates_generate_image` computes the prompt warning and then hits its
// clarification gate (aspectRatio + resolution are mandatory) BEFORE it touches
// any transport. So this round-trips a real CallTool through the real op and
// reads the real warning back, with no credentials, no network and no spend —
// which is the only part of "does the MCP surface enforce this too" that can be
// asserted without an LLM driving the client. What it cannot cover is whether
// the client's own model then ACTS on it; that is the honest limit of measuring
// a surface whose model and system prompt we do not own.
if (!brain) skipNoBrain('the banned-token warning over MCP (the never-use lists are in the model guides)')
else {
  const res = await client.callTool({
    name: 'slates_generate_image',
    arguments: {
      prompt:
        'A chestnut horse galloping across a golden meadow at sunset, warm cinematic light, photorealistic',
    },
  })
  const text = (res.content ?? []).map((c) => c.text ?? '').join('\n')
  // The op returns a JSON payload, so assert against the PARSED object rather
  // than the serialized text — a substring check for a quoted token is defeated
  // by nothing more than JSON escaping the quotes around it.
  let payload = {}
  try {
    payload = JSON.parse(text)
  } catch {
    /* leave it empty; the checks below report the failure with the raw text */
  }
  const warning = payload.prompt_warning ?? ''
  check(
    'a banned-token prompt comes back with a warning over MCP',
    warning.includes('PROMPT WARNING'),
    text.slice(0, 200)
  )
  check(
    'the warning names the tokens it found',
    warning.includes('"photorealistic"') && warning.includes('"cinematic"'),
    warning.slice(0, 200)
  )
  check(
    'the warning points at the skill that owns the rule',
    warning.includes('slates-prompting-nano-banana-3')
  )
  check(
    'and it did NOT block the call (clarification, not an error)',
    res.isError !== true && payload.requires_clarification === true,
    `isError=${res.isError}`
  )
}

// ── the protocol surface, on the wire ──────────────────────────────────────
//
// Annotations, structured content, prompts and resources are all things the
// SOURCE can claim and the WIRE can still not carry — a capability not
// advertised in `initialize`, a handler registered under the wrong schema, a
// field the SDK strips. The source-level check cannot see any of that, so this
// reads each one back through a real client.
{
  const read = tools.find((t) => t.name === 'slates_list_assets')
  const destroy = tools.find((t) => t.name === 'slates_delete_project')
  const spend = tools.find((t) => t.name === 'slates_generate_video')
  check(
    'every tool carries MCP annotations',
    tools.every((t) => t.annotations && typeof t.annotations.readOnlyHint === 'boolean'),
    `${tools.filter((t) => !t.annotations).length} without`
  )
  check('a read is annotated readOnlyHint', read?.annotations?.readOnlyHint === true)
  check(
    'a delete is annotated destructiveHint and NOT readOnly',
    destroy?.annotations?.destructiveHint === true && destroy?.annotations?.readOnlyHint === false
  )
  check('a billable op is annotated openWorldHint', spend?.annotations?.openWorldHint === true)
  check(
    'the ops with a stable result shape carry an outputSchema',
    !!tools.find((t) => t.name === 'slates_estimate_generation_cost')?.outputSchema
  )
  // An outputSchema a result can violate fails the WHOLE tool client-side, and
  // nothing in-repo exercises it: the status schema shipped non-nullable on
  // 2026-09-02 and rejected every poll until a user reported it. Replay the
  // op's own null-bearing shapes through the validator clients use (ajv,
  // via the SDK). Keep these literals in step with the op's `ok({...})`.
  {
    const { default: Ajv } = await import('ajv')
    const ajv = new Ajv({ strict: false })
    const statusSchema = tools.find((t) => t.name === 'slates_get_generation_status')?.outputSchema
    const payloads = [
      { status: 'processing', cost_credits: null, error: null, model: 'seedance-2.5', completed_at: null, asset: null },
      { status: 'processing', waiting: 'Waiting in line, 3 ahead. It is paid for.', cost_credits: 12, error: null, model: 'seedance-2.5', completed_at: null, asset: null },
      { status: 'completed', cost_credits: 12, error: null, model: 'minimax-h3', completed_at: '2026-09-14 10:31:00', asset: { id: 'a', code: 'A-1', file_path: 'x.mp4' } },
      { status: 'failed', cost_credits: null, error: 'provider refused', model: 'seedance-2.5', completed_at: '2026-09-14 10:31:00', asset: null },
      { found: false, status: 'unknown', note: 'row not inserted yet' },
    ]
    for (const p of payloads) {
      check(
        `slates_get_generation_status outputSchema admits a ${p.status} result`,
        !!statusSchema && ajv.validate(statusSchema, p),
        ajv.errorsText(ajv.errors)
      )
    }
  }

  const prompts = (await client.listPrompts()).prompts
  // Derived, not typed: the server exposes every embedded skill, so the
  // expected count is whatever the built package holds (a hand-typed "33" sat
  // here for a month after the corpus reached 34).
  const { brainFiles, useBrainSource } = await import(pathToFileURL(join(here, '..', 'packages', 'shared', 'dist', 'index.js')).href)
  if (brain) useBrainSource(brain)
  const SKILLS = brainFiles()
  const { buildAgentDoctrine } = await import(pathToFileURL(join(here, '..', 'packages', 'shared', 'dist', 'index.js')).href)
  const { buildMcpInstructions } = await import(pathToFileURL(join(here, '..', 'packages', 'shared', 'dist', 'index.js')).href)
  check('wire instructions preserve every canonical instruction byte', (() => { const canonical = buildMcpInstructions(); const first = canonical.indexOf('\n\n'); const wire = (instructions ?? '').slice((instructions ?? '').indexOf('\n\n') + 2); return wire.startsWith(canonical.slice(0, first)) && wire.endsWith(canonical.slice(first + 2)) })())
  // The pointer in the instructions resolves over the real call path.
  const method = await client.callTool({ name: 'slates_get_prompting_guide', arguments: { topic: 'working-method' } })
  const methodText = method.content?.[0]?.text ?? ''
  check('the "working-method" guide serves the full MCP doctrine', methodText === buildAgentDoctrine({ surface: 'mcp' }) && methodText.includes('LOAD KNOWLEDGE ON DEMAND') && methodText.includes('## Guide index'))
  const skillCount = Object.keys(SKILLS).length
  check('every bundled skill is exposed as an MCP prompt', prompts.length === skillCount, `${prompts.length} of ${skillCount}`)
  const promptName = brain ? 'slates-cost-discipline' : 'slates-start-here'
  const got = await client.getPrompt({ name: promptName })
  check(
    'and a prompt returns the whole skill',
    (got.messages?.[0]?.content?.text ?? '').includes(promptName)
  )

  const resources = (await client.listResources()).resources
  check(
    'the manual, capabilities and prices are exposed as resources',
    ['slates://manual', 'slates://capabilities', 'slates://prices'].every((u) =>
      resources.some((r) => r.uri === u)
    ),
    resources.map((r) => r.uri).join(', ')
  )
  const manual = await client.readResource({ uri: 'slates://manual' })
  check(
    'and reading one returns the actual product manual',
    // The manual's first line, which installed builds test and which can never change.
    (manual.contents?.[0]?.text ?? '').startsWith('# Slates — Complete Reference for AI Assistants')
  )
  // A project id that is not an id: the read fails with the op's own words, never an empty object.
  const badShots = await client.readResource({ uri: 'slates://project/not-a-uuid/shots' }).then(
    (r) => `answered ${r.contents?.[0]?.text}`,
    (e) => String(e?.message ?? e)
  )
  check('a shots resource read with a bad project id is refused by name', /Invalid arguments for slates_list_shots/.test(badShots), badShots)
  const templates = (await client.listResourceTemplates()).resourceTemplates
  check(
    'the skill and shot-list resource templates are listed',
    templates.some((t) => t.uriTemplate === 'slates://skill/{name}') &&
      templates.some((t) => t.uriTemplate === 'slates://project/{projectId}/shots')
  )

  // Structured content: the same call as the enforcement round-trip above, read
  // as DATA rather than parsed back out of prose.
  const res = await client.callTool({
    name: 'slates_generate_image',
    arguments: { prompt: 'a quiet room' },
  })
  // With no brain the guide gate refuses this call before the clarification, so only a brain run reaches it.
  if (!brain) skipNoBrain('structuredContent on the clarification result (the guide gate answers first)')
  else check(
    'a tool result carries structuredContent beside the text',
    res.structuredContent?.requires_clarification === true,
    JSON.stringify(res.structuredContent ?? null).slice(0, 120)
  )

  // A Zod failure must arrive as readable lines, not Zod's issue JSON.
  const bad = await client.callTool({
    name: 'slates_generate_image',
    arguments: { prompt: 'x', aspectRatio: '9:21' },
  })
  const badText = (bad.content ?? []).map((c) => c.text ?? '').join('\n')
  check(
    'a validation error is flattened to `field: message` lines',
    bad.isError === true && /^aspectRatio: /m.test(badText),
    badText.slice(0, 160)
  )
  check(
    'and an enum failure prints the legal set',
    /Legal values: /.test(badText),
    badText.slice(0, 200)
  )
}


// ── Update notice: a home dir whose cache says a newer package is published ──
// Spawned with HOME/USERPROFILE pointed at a temp dir so the real ~/.slates is
// never touched. The cache file is what refreshLatestVersion writes.
{
  const { writeFileSync } = await import('node:fs')
  const staleFixture = await mcpFixture()
  const home = staleFixture.home
  writeFileSync(
    join(home, '.slates', 'update-check.json'),
    JSON.stringify({ '@slatesvideo/mcp-server': { latest: '99.0.0', checkedAt: Date.now() } })
  )
  const staleTransport = new StdioClientTransport({
    command: process.execPath,
    args: staleFixture.args,
    stderr: 'pipe',
    env: { ...process.env, HOME: home, USERPROFILE: home },
  })
  const staleClient = new Client({ name: 'slates-instructions-smoke-stale', version: '1.0.0' })
  await staleClient.connect(staleTransport)
  const stale = staleClient.getInstructions() ?? ''
  check('a behind server puts UPDATE AVAILABLE in its instructions', stale.includes('UPDATE AVAILABLE'))
  check('the notice tells the agent to have the user restart the client', /quit and reopen the MCP client/.test(stale))
  firstParagraphInCut('a behind server', stale)
  essentialsInCut('a behind server (notice after first paragraph)', stale)
  directorCardInCut('a behind server (the longest prefix)', stale, DIRECTOR_CARD)
  check('the current run (no stale cache) carries no notice', !(instructions ?? '').includes('v99.0.0'))
  await staleClient.close()

  // The copy inside the Slates app, on the same stale cache: the app's update is its update, so it
  // names itself and never tells the user to update npm.
  const bundledTransport = new StdioClientTransport({
    command: process.execPath,
    args: staleFixture.args,
    stderr: 'pipe',
    env: { ...process.env, HOME: home, USERPROFILE: home, SLATES_MCP_BUNDLED: '1' },
  })
  const bundledClient = new Client({ name: 'slates-instructions-smoke-bundled', version: '1.0.0' })
  await bundledClient.connect(bundledTransport)
  const bundled = bundledClient.getInstructions() ?? ''
  check('the app\'s own copy names itself', /^Slates MCP server v\S+ \(inside the Slates app\)\./.test(bundled))
  check('the app\'s own copy carries no update notice, even on a stale cache', !bundled.includes('UPDATE AVAILABLE'))
  await bundledClient.close()
  await staleFixture.close()
}

await client.close()
await fixture.close()

// Hold a generation after it arrives and let the overlapping estimate return its card first.
const overlap = await mcpFixture()
const sharedUrl = new URL('../packages/shared/dist/index.js', import.meta.url).href
const model = 'nano-banana-3'
const preload = `
  import { operations } from ${JSON.stringify(sharedUrl)};
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const generate = operations.generateImage.run;
  operations.generateImage.run = async (input, ctx) => {
    entered.resolve();
    await release.promise;
    return generate(input, ctx);
  };
  operations.estimateGenerationCost.run = async () => {
    await entered.promise;
    setImmediate(release.resolve);
    return { text: 'Craft card', data: {
      craft_card: 'Craft card', craft_card_skill: operations.resolveGuideTopic(${JSON.stringify(model)}),
    } };
  };
`
const overlapClient = new Client({ name: 'slates-card-overlap-smoke', version: '1.0.0' })
try {
  await overlapClient.connect(new StdioClientTransport({
    command: process.execPath,
    args: [...overlap.args.slice(0, -1), '--import', 'data:text/javascript,' + encodeURIComponent(preload), overlap.args.at(-1)],
    env: overlap.env,
    stderr: 'pipe',
  }))
  const [estimate, generate] = await Promise.all([
    overlapClient.callTool({ name: 'slates_estimate_generation_cost', arguments: { model } }, undefined, { timeout: 5000 }),
    overlapClient.callTool({ name: 'slates_generate_image', arguments: { model, prompt: 'A quiet room' } }, undefined, { timeout: 5000 }),
  ])
  check('an overlapping MCP generation cannot use the estimate card', estimate.structuredContent?.craft_card === 'Craft card' &&
    generate.isError === true && /this session has not read/.test(generate.content?.[0]?.text ?? ''), generate.content?.[0]?.text)
} finally {
  await overlapClient.close()
  await overlap.close()
}

if (failures > 0) {
  console.error(`\nmcp-instructions-smoke FAILED (${failures} assertion(s))`)
  process.exit(1)
}
console.log('mcp-instructions-smoke passed')

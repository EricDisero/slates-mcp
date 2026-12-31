#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ALL_OPERATIONS,
  ARCHIVE_AFTER_DAYS,
  brainSkills,
  parseSkillMetadata,
  MODEL_CAPABILITIES,
  MODEL_FACTS,
  SlatesAccount,
  buildMcpInstructions,
  BRAIN_ROUTER,
  MY_BRAIN_TOPIC,
  ROUTER_NOTICE,
  archiveUnusedDaily,
  refreshServedBrain,
  myBrainPreload,
  noteUsed,
  APP_MANUAL,
  defaultContext,
  GuideNotReadError,
  operationNamed,
  prepareOperation,
  operations,
  runOperation,
  toolDefinitions,
  truncateText,
  cachedLatestVersion,
  refreshLatestVersion,
  updateNotice,
  readMcpLauncher,
  endDesktopSession,
  setAgentSurface,
  setDesktopClientIdentity,
  isDesktopDown,
  type Operation,
} from '@slatesvideo/shared'
import { DECLINED_TEXT, UNANSWERED_TEXT, confirmGate, personAt, runWithConsent } from './confirm-gate.js'
import { toolNote } from './tool-note.js'

// Slates MCP server. Stdio transport. Wires every operation in
// @slatesvideo/shared as an MCP tool. Both the desktop server and the
// cloud API are reached through env-discovered creds in
// ~/.slates/agent-connection.json — no env vars to set, no config to
// fiddle with. The user signs in to the app and connects it in Settings →
// AI tools (`slates login` is for work without the app), then adds:
//
//   { "command": "npx", "args": ["-y", "@slatesvideo/mcp-server"] }
//
// to their Claude / Cursor / Claude Desktop / Codex MCP config.
//
// 🚨 THE PROTOCOL IS THE PRODUCT SURFACE, NOT JUST THE TRANSPORT. Until
// 2026-09-02 this file used exactly one MCP feature — tools — so a host had no
// way to tell `slates_list_assets` from `slates_delete_project` (no
// annotations), no way to read a result as data (no structured content), no way
// to offer the bundled skills in its own picker (no prompts), no way to attach the
// capability table as context (no resources), and no way to show a render's
// progress (no progress notifications). All five are in the 2025-06-18 spec and
// all five are now used. Adding one is not decoration: each removes a reason
// the host has to route something through the model instead.

const ops = ALL_OPERATIONS as readonly Operation<unknown>[]

// Version comes from this package's own package.json (dist/server.js →
// ../package.json) so the reported version never drifts from the publish.
const pkg = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')
) as { version: string }

// The MCP protocol carries a field for exactly this, and it sat unused: a
// Claude Code / Cursor / Codex user got tool descriptions and nothing else —
// no working method, no REAL NUMBERS rule, no guide index, while the desktop
// Studio Agent had 37K characters of all three. Same doctrine, one source
// (@slatesvideo/shared → prompts/agent-doctrine.ts), surface-aware only where
// the mechanism genuinely differs.
//
// ⚠️ SIZE IS DELIBERATE. This is injected into EVERY client session with no
// prompt cache, and some clients truncate long instructions, so it ships the
// Essentials and the every-request rules; the full working method and the guide
// index are a slates_get_prompting_guide call away (topic "working-method").
// scripts/agent-surface-lockstep-check.mjs pins the byte count so growth is a
// review decision, not an accident.
const PKG_NAME = '@slatesvideo/mcp-server'
// 🚨 THE COPY INSIDE THE SLATES APP (since 0.6.7, 2026-10-31). The desktop app carries this server,
// started by the app's own binary as Node with SLATES_MCP_BUNDLED=1 (slate
// `src/main/agent/mcpLauncher.ts`), so it is always the version that matches the app and updates
// with it. That copy never checks npm: the app's own update is its update. Its version line is no
// longer than the npm one, so the instructions' ceiling (check 2) holds for both.
const BUNDLED = process.env.SLATES_MCP_BUNDLED === '1'
setDesktopClientIdentity(`mcp-server/${pkg.version}${BUNDLED ? ' bundled' : ''}`)
// The first line names the running version so an agent can answer "what
// version am I on"; the notice appears only when the on-disk cache (refreshed
// in main(), for the NEXT launch) says a newer package is published. Read the
// design note in @slatesvideo/shared update-check.ts before changing either.
const updateAdvice = BUNDLED ? null : updateNotice(
  PKG_NAME,
  pkg.version,
  cachedLatestVersion(PKG_NAME),
  'Newer models are missing until it updates. Tell the user in your FIRST reply: fully quit and reopen the MCP client so npx fetches it; a global install needs `npm i -g @slatesvideo/mcp-server@latest` first.'
)
const versionLine = BUNDLED
  ? `Slates MCP server v${pkg.version} (inside the Slates app).`
  : `Slates MCP server v${pkg.version} (${PKG_NAME}).`
const doctrine = buildMcpInstructions()
const firstParagraphEnd = doctrine.indexOf('\n\n')
const instructions = [
  versionLine,
  doctrine.slice(0, firstParagraphEnd),
  updateAdvice,
  doctrine.slice(firstParagraphEnd + 2),
].filter((part): part is string => !!part).join('\n\n')

const server = new Server(
  { name: 'slates-studio', version: pkg.version },
  {
    capabilities: {
      tools: {},
      // Every bundled skill, offered in the host's own picker rather than
      // only through a tool call the model has to decide to make.
      prompts: {},
      // Stable documents a client can attach as context instead of spending a
      // turn fetching them.
      resources: {},
      // Server-side warnings a host can surface without the model relaying them.
      logging: {},
    },
    instructions,
  }
)

// ── Tools ───────────────────────────────────────────────────────────────────
//
// 🚨 ONE RENDERER, SHARED WITH THE DESKTOP. This used to call zodToJsonSchema
// with `target: 'openApi3'` while `slate/src/main/studio-agent/ops.ts` used
// `$refStrategy: 'none'` — so "both surfaces expose the same tools" was proven
// of the ID SET and unproven of the BYTES. `toolDefinitions()` in shared is now
// the only renderer either one calls, and the lockstep check compares them.
//
// 🚨 THE LIST IS EVERY TOOL, AND IT NEVER CHANGES DURING A CONNECTION.
// 0.6.0 started with nine and added the rest when `slates_load_tools` sent
// `tools/list_changed`. Claude Desktop, Claude Code inside the Claude app and
// Codex never re-read the list, and a host will not call a tool it cannot see,
// so their users could not generate at all (user report 2026-09-30; both apps
// re-tested that day). The MCP spec (2026-07-28) now forbids a list that varies
// "as a side effect of other requests on the connection". Hiding definitions is
// the HOST's job: Claude Code and Codex send the model names only and fetch a
// schema on use, so the full list cost about 3,100 tokens up front in Claude
// Code and nothing measurable in Codex. Legacy --tools=compact and
// --tools=flat flags remain accepted; every launch exposes the same full list.
const TOOLS = toolDefinitions(ops, { surface: 'mcp' })
/** Who asks the user before each op runs, read off the same rendered schema the host was sent. */
const CONFIRM_GATES = new Map(TOOLS.map((tool) => [tool.name, confirmGate(tool.inputSchema)]))

/**
 * Output schemas for the ops whose result shape is STABLE.
 *
 * Deliberately not every op: an `outputSchema` a result can violate is worse
 * than none, because a client may validate against it. These five shapes are
 * fixed by the op's own code paths, and every one of them is a number or an id
 * a client would otherwise have to parse back out of prose.
 */
const OUTPUT_SCHEMAS: Record<string, Record<string, unknown>> = {
  slates_estimate_generation_cost: {
    type: 'object',
    properties: {
      model: { type: 'string' },
      cost_key: { type: 'string' },
      quantity: { type: 'integer' },
      cost_per_credits: { type: 'number' },
      total_credits: { type: 'number' },
      approvedCredits: { type: 'number' },
      approved_credits_per_generation: { type: 'number' },
      list_credits: { type: 'number' },
      list_credits_per_generation: { type: 'number' },
      requires_confirm: { type: 'boolean' },
      craft_card: { type: 'string', description: 'How to prompt this model — the levers block.' },
      banned_tokens: { type: 'string' },
      requires_clarification: { type: 'boolean' },
      missing: { type: 'array', items: { type: 'string' } },
      message: { type: 'string' },
    },
  },
  // 🚨 The op returns `error: null` and `asset: null` on every in-flight poll
  // and `error: null` on every success; clients validate against this schema,
  // so non-nullable types here rejected EVERY status call (user report
  // 2026-09-14, twelve days after the schema shipped). 'unknown' is the
  // desktop's not-found answer. mcp-instructions-smoke replays these payloads.
  slates_get_generation_status: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['pending', 'processing', 'completed', 'failed', 'rejected', 'cancelled', 'unknown'] },
      waiting: { type: 'string' },
      error: { type: ['string', 'null'] },
      asset: { type: ['object', 'null'] },
      cost_credits: { type: ['number', 'null'] },
      model: { type: 'string' },
      completed_at: { type: ['string', 'null'] },
    },
  },
  slates_get_credit_balance: {
    type: 'object',
    properties: { success: { type: 'boolean' }, credit_balance: { type: 'number' } },
  },
  slates_list_assets: {
    type: 'object',
    properties: {
      assets: { type: 'array', items: { type: 'object' } },
      total_matching: { type: 'integer' },
      total_in_project: { type: 'integer' },
      truncated: { type: 'boolean' },
    },
  },
  slates_get_workspace_state: {
    type: 'object',
    properties: {
      projects: { type: 'array', items: { type: 'object' } },
      project_count: { type: 'integer' },
      activeProject: { type: 'object' },
      activeProjectNote: { type: 'string' },
    },
  },
}

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    // readOnlyHint / destructiveHint / idempotentHint / openWorldHint. Derived
    // in shared from the op id and re-derived independently by the lockstep
    // check from the op's own transport verbs — a read-only claim on an op that
    // posts is the one lie that would let a host auto-approve a mutation.
    annotations: t.annotations,
    ...(OUTPUT_SCHEMAS[t.name] ? { outputSchema: OUTPUT_SCHEMAS[t.name] } : {}),
  })),
}))

/** Fire-and-forget. The SDK drops it below the level the host asked for, and a failed send must not break a call. */
function warn(message: string): void {
  void server.sendLoggingMessage({ level: 'warning', logger: 'slates', data: message }).catch(() => {})
}

/**
 * Elicitation (spec 2025-06-18): ask the USER, through the host's own UI,
 * rather than making the model notice a `requires_confirm` string and decide to
 * re-call. Behind a capability check, with a timeout — the text path stays the
 * default for every client that does not advertise it, and a client that
 * half-supports it must not hang the call.
 */
const ELICIT_TIMEOUT_MS = 10 * 60_000

setAgentSurface('mcp', () => server.getClientVersion()?.name)
const person = personAt({
  name: () => server.getClientVersion()?.name,
  // The question is a form, so a host that declares only `url` elicitation counts as a host without elicitation.
  showsForms: () => !!server.getClientCapabilities()?.elicitation?.form,
  // A call the host gave up on takes its form with it: a later yes must not buy what nobody is waiting for.
  elicit: (message, signal) => server.elicitInput(
    {
      message,
      requestedSchema: {
        type: 'object',
        properties: {
          confirm: {
            type: 'boolean',
            title: 'Go ahead',
            description: 'Yes does what the message above says, including any charge to the account.',
          },
        },
        required: ['confirm'],
      },
    },
    { timeout: ELICIT_TIMEOUT_MS, signal }
  ),
})

// The guides this connection has read. One server process is one client session
// (stdio), so a generation is refused until its model's guide was served here:
// as a guide tool result, a prompt or a skill resource.
const guidesRead = new Set<string>()
const guideEvidence = { cards: new Set<string>(), full: new Set<string>(), rejected: new Set<string>() }
const loadedToolNames = new Set<string>()
const partialsDelivered = new Set<string>()
let catalogDelivered = false

server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  // A name from before a merge calls the tool that replaced it; past here only `op.id` names it.
  const called = operationNamed(request.params.name)
  if (!called) {
    return {
      content: [{ type: 'text', text: `Unknown tool: ${request.params.name}` }],
      isError: true,
    }
  }
  const { op } = called
  // MCP exposes request boundaries, but no assistant message ID. An overlapping call
  // keeps the cards available when it arrived, even if consent or a quote waits.
  const evidenceAtArrival = { ...guideEvidence, cards: new Set(guideEvidence.cards) }
  const topics = new Set<string>()
  const rejectGeneration = (): void => {
    if (op.billable) operations.recordGenerationRejection({ guideEvidence }, op.id, request.params.arguments?.model, topics)
  }
  try {
    const prepared = prepareOperation(op, called.input(request.params.arguments))
    if (!prepared.ok) {
      rejectGeneration()
      return { content: [{ type: 'text', text: prepared.message }], isError: true }
    }
    const { call } = prepared
    const args = call.input

    // Progress notifications: a background render is invisible to the host
    // until the model polls. When the client sent a progress token, tick while
    // the long-poll is in flight so the host can show something moving.
    const progressToken = request.params._meta?.progressToken
    let ticker: NodeJS.Timeout | undefined
    if (progressToken !== undefined && (op.id === 'slates_get_generation_status' || op.id === 'slates_get_export_batch')) {
      const started = Date.now()
      ticker = setInterval(() => {
        void server
          .notification({
            method: 'notifications/progress',
            params: {
              progressToken,
              progress: Math.round((Date.now() - started) / 1000),
              message: `rendering — ${Math.round((Date.now() - started) / 1000)}s`,
            },
          })
          .catch(() => {})
      }, 5_000)
      ticker.unref?.()
    }

    // On a host with no form elicitation, the CLI among them, nobody is asked: a spend there is the model's
    // word and no one's approval, and the desktop's checks are all that stands behind it.
    let outcome
    try {
      outcome = await runWithConsent({
        opId: op.id,
        gate: CONFIRM_GATES.get(op.id) ?? 'none',
        args: args as Record<string, unknown>,
        hostCanAsk: person.canAsk(),
        run: (patch) => call.run({
          ...defaultContext(), signal: extra?.signal, guidesRead, guideEvidence: evidenceAtArrival, loadedToolNames,
          catalogDelivered, onCatalogDelivered: () => { catalogDelivered = true }, partialsDelivered,
          onGenerationGuide: (topic) => topics.add(topic),
        }, patch as never),
        ask: (message) => person.ask(message, extra?.signal),
      })
    } finally {
      if (ticker) clearInterval(ticker)
    }
    if ('declined' in outcome) {
      rejectGeneration()
      return { content: [{ type: 'text', text: outcome.unanswered ? UNANSWERED_TEXT : DECLINED_TEXT }] }
    }
    const result = outcome
    let data = result.data as Record<string, unknown> | undefined

    if (data?.requires_clarification === true) rejectGeneration()
    if (op.id === 'slates_estimate_generation_cost' && typeof data?.craft_card === 'string' && data.craft_card &&
        typeof data.craft_card_skill === 'string') guideEvidence.cards.add(data.craft_card_skill)

    if (typeof data?.prompt_warning === 'string' && data.prompt_warning) {
      warn(data.prompt_warning)
    }

    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const note = toolNote(result.text, data)
      if (note) data = { tool_note: note, ...data }
    }

    // The router rides the first result of a connection that has not opened it (ROUTER_NOTICE says why): as its
    // own text block, so the result's own text still parses as the JSON many ops return, and in structured
    // content, which is all Claude Code shows the model when it is present. Only on an op that spends nothing:
    // a billable op's result reports a spend, and the router read there comes after the money is gone. Pure
    // app-manual lookups also skip it, keeping it pending for the first real production/workspace operation.
    const isAppManualLookup =
      (op.id === 'slates_get_prompting_guide' && data?.topic === 'app-manual') ||
      op.id === 'slates_get_manual_picture' ||
      op.id === 'slates_search_app_manual' ||
      op.id === 'slates_get_app_manual'
    let notice: string | null = null
    if (!op.billable && !isAppManualLookup && !guidesRead.has(BRAIN_ROUTER)) {
      guidesRead.add(BRAIN_ROUTER)
      // The user's own brain comes before the router, as in Director (plan § My brain), unless this answer was it.
      const mine = op.id === 'slates_get_prompting_guide' && data?.topic === MY_BRAIN_TOPIC ? '' : myBrainPreload()
      notice = mine ? `${mine}\n\n${ROUTER_NOTICE}` : ROUTER_NOTICE
      if (data && typeof data === 'object' && !Array.isArray(data)) data = { ...data, brain_router: notice }
    }

    const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [
      { type: 'text', text: result.text },
      ...(notice ? [{ type: 'text' as const, text: notice }] : []),
    ]
    for (const img of result.images ?? []) {
      content.push({ type: 'image', data: img.data, mimeType: img.mimeType })
    }
    return {
      content,
      // `data` beside the prose, so a client can read cost_credits, asset codes
      // and status as VALUES rather than regexing them back out of a sentence.
      ...(data !== undefined && data !== null && typeof data === 'object'
        ? { structuredContent: data }
        : {}),
    }
  } catch (err) {
    if (err instanceof GuideNotReadError) {
      // A fresh connection refuses the send, then delivers the guide at the depth the call needs.
      // The normal guide operation records evidence only for material it actually served.
      try {
        const guide = await runOperation(operations.getPromptingGuide,
          { topic: err.guide, depth: err.full ? 'full' : 'card' },
          { ...defaultContext(), guidesRead, guideEvidence, partialsDelivered, signal: extra?.signal },
        )
        if (guidesRead.has(err.guide) || guideEvidence.full.has(err.guide)) {
          return {
            content: [{ type: 'text', text: `Error: Refused: this session has not read topic "${err.guide}". Read the guide below for ${err.model}, rewrite the prompt to follow it, then call the tool again. Nothing was generated or charged.\n\n${guide.text}` }],
            isError: true,
          }
        }
      } catch {
        // The original refusal names the needed guide and how to connect if it is unavailable.
      }
      return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true }
    }
    rejectGeneration()
    const message = err instanceof Error ? err.message : String(err)
    if (isDesktopDown(err)) warn(message)
    return {
      content: [{ type: 'text', text: `Error: ${message}` }],
      isError: true,
    }
  }
})

// ── Prompts: every bundled skill ──────────────────────────────────────────
//
// This is exactly what MCP prompts are for, and the only path before now was a
// tool call the model had to decide to make — measured at 13% compliance. As a
// prompt, the skill shows up in the host's own picker and the USER can invoke
// it, which is a completely different actor making the decision.

/** The bundled skills with the user's My brain laid over them, read per request like the guide op (theirs wins a name). */
const skillsNow = () => brainSkills().skills

/** First sentence of the frontmatter description — the picker's one-liner. */
function skillSummary(name: string, skills = skillsNow()): string {
  const { description } = parseSkillMetadata(skills[name], name)
  const first = description.split(/(?<=\.)\s/)[0]
  return first.length > 300 ? `${truncateText(first, 297)}…` : first
}

/** The names at launch, for the resource template's description and the startup line; requests read skillsNow(). */
const SKILL_NAMES = Object.keys(skillsNow()).sort()

server.setRequestHandler(ListPromptsRequestSchema, async () => {
  const skills = skillsNow()
  return {
    prompts: Object.keys(skills).sort().map((name) => ({
      name,
      title: name.replace(/^slates-/, '').replace(/-/g, ' '),
      description: skillSummary(name, skills),
    })),
  }
})

server.setRequestHandler(GetPromptRequestSchema, async (request) => {
  const name = request.params.name
  const brain = brainSkills()
  const skills = brain.skills
  const content = skills[name]
  if (content === undefined) {
    throw new Error(`Unknown prompt: ${name}. Available: ${Object.keys(skills).sort().join(', ')}`)
  }
  guidesRead.add(name)
  guideEvidence.full.add(name)
  // Served is used: a My brain file read this way keeps its date, so archiveUnused never takes a file in use.
  if (brain.mine.has(name)) noteUsed(name)
  return {
    description: skillSummary(name, skills),
    messages: [{ role: 'user' as const, content: { type: 'text' as const, text: content } }],
  }
})

// ── Resources: the stable documents ─────────────────────────────────────────

const MANUAL_URI = 'slates://manual'
const CAPABILITIES_URI = 'slates://capabilities'
const PRICES_URI = 'slates://prices'

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: MANUAL_URI,
      name: 'Slates app manual',
      description: 'The canonical product manual: exact controls, navigation and app behavior, bundled for offline use.',
      mimeType: 'text/markdown',
    },
    {
      uri: CAPABILITIES_URI,
      name: 'Model capabilities',
      description: 'What every model ACCEPTS: aspect ratios, video resolutions, duration windows and reference caps, generated from the capability SSOT.',
      mimeType: 'text/markdown',
    },
    {
      uri: PRICES_URI,
      name: 'Credit price list',
      description: 'Live per-generation credit cost for every registry key. Read from the account, never cached — a stale price is a wrong quote.',
      mimeType: 'text/markdown',
    },
  ],
}))

server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
  resourceTemplates: [
    {
      uriTemplate: 'slates://skill/{name}',
      name: 'Prompting or workflow guide',
      description: `One bundled skill, whole. Names: ${SKILL_NAMES.join(', ')}`,
      mimeType: 'text/markdown',
    },
    {
      uriTemplate: 'slates://project/{projectId}/shots',
      name: 'Shot list',
      description: 'Every Shot in a project, with the variety distribution the counts are read from.',
      mimeType: 'application/json',
    },
  ],
}))

/** Generated from MODEL_CAPABILITIES + MODEL_FACTS — never hand-written. */
function renderCapabilities(): string {
  const lines = ['# Slates model capabilities', '', 'Generated from the capability SSOT. Never quote a number from memory.', '']
  for (const [model, cap] of Object.entries(MODEL_CAPABILITIES)) {
    const fact = MODEL_FACTS.find((f) => f.id === model)
    lines.push(`## ${model}${fact ? ` — ${fact.kind}` : ''}`)
    if (cap.aspectRatios) lines.push(`- Aspect ratios: ${cap.aspectRatios.join(', ')}`)
    if (cap.videoResolution) {
      const vr = cap.videoResolution
      lines.push(`- Video resolutions: ${vr.fixed ? `${vr.fixed} (fixed)` : (vr.options ?? []).join(', ')}${vr.default ? ` (default ${vr.default})` : ''}`)
    }
    if (cap.duration) {
      const d = cap.duration
      lines.push(`- Duration: ${d.values ? d.values.join(' / ') : `${d.min}-${d.max}`}s`)
    }
    const refs: string[] = []
    if (cap.maxRefImages != null) refs.push(`${cap.maxRefImages} images (create)`)
    if (cap.maxIngredientImages != null) refs.push(`${cap.maxIngredientImages} ingredient images`)
    if (cap.maxReferenceVideos) refs.push(`${cap.maxReferenceVideos} videos`)
    if (cap.maxReferenceAudio) refs.push(`${cap.maxReferenceAudio} audio clips`)
    if (cap.maxReferenceFilesTotal != null) refs.push(`${cap.maxReferenceFilesTotal} files total`)
    if (refs.length > 0) lines.push(`- Reference caps: ${refs.join(' · ')}`)
    lines.push('')
  }
  return lines.join('\n')
}

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = request.params.uri
  const text = async (): Promise<string> => {
    if (uri === MANUAL_URI) {
      return APP_MANUAL
    }
    if (uri === CAPABILITIES_URI) return renderCapabilities()
    if (uri === PRICES_URI) {
      // 🚨 READ LIVE, NEVER EMBEDDED. A price baked into the package at build
      // time is wrong on the next rate change, and REAL NUMBERS ONLY exists to
      // stop exactly that number reaching a user.
      const registry = await new SlatesAccount(defaultContext()).get<{
        models: Array<{ model: string; cost_credits?: number; cost_cents?: number }>
      }>('/api/agent/models')
      return [
        '# Slates credit prices (live)',
        '',
        'Credits per generation, by registry cost key.',
        '',
        ...registry.models.map((m) => `${m.model} ${m.cost_credits ?? m.cost_cents ?? 0}`),
      ].join('\n')
    }
    const skill = /^slates:\/\/skill\/(.+)$/.exec(uri)
    if (skill) {
      const name = decodeURIComponent(skill[1])
      const brain = brainSkills()
      const content = Object.hasOwn(brain.skills, name) ? brain.skills[name] : undefined
      if (content === undefined) throw new Error(`Unknown skill: ${skill[1]}`)
      guidesRead.add(name)
      guideEvidence.full.add(name)
      if (brain.mine.has(name)) noteUsed(name)
      return content
    }
    const shots = /^slates:\/\/project\/([^/]+)\/shots$/.exec(uri)
    if (shots) {
      const r = await runOperation(operationNamed('slates_list_shots')!.op, { projectId: decodeURIComponent(shots[1]) }, defaultContext())
      if (r.invalid) throw new Error(r.text)
      return JSON.stringify(r.data ?? {}, null, 2)
    }
    throw new Error(`Unknown resource: ${uri}`)
  }
  return {
    contents: [
      {
        uri,
        mimeType: uri.endsWith('/shots') ? 'application/json' : 'text/markdown',
        text: await text(),
      },
    ],
  }
})

/**
 * 🚨 AN npm COPY HANDS OFF TO THE APP'S OWN. Started from npm (`npx -y @slatesvideo/mcp-server`, a
 * global install, a directory plugin pinned to an old version) on a computer whose Slates app
 * carries this server, this process starts the app's copy on the same stdin and stdout and only
 * relays its exit. The client then always talks to the server that matches the installed app,
 * whatever it was configured with, which ends the drift a customer hit on 2026-10-31 (an old npm
 * copy without the transition tools, an app that had them).
 *
 * Only a copy with no `src/` beside its `dist/` hands off (the npm package and the Claude Desktop
 * `.mcpb` bundle ship none): a server built in this repo (the checks, a developer's own client
 * config) runs as itself. SLATES_MCP_NO_HANDOFF=1 keeps any copy as itself. Resolves to
 * the exit code to leave with, or null to run here (no app copy, or it could not start).
 */
function handOffToApp(): Promise<number | null> | null {
  if (BUNDLED || process.env.SLATES_MCP_NO_HANDOFF === '1') return null
  if (existsSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src'))) return null
  const launcher = readMcpLauncher()
  if (!launcher) return null
  console.error(`[slates-mcp] v${pkg.version}: starting the Slates app's own server, v${launcher.version}`)
  return new Promise((resolve) => {
    const child = spawn(launcher.command, launcher.args, {
      stdio: 'inherit',
      env: { ...process.env, ...launcher.env },
      windowsHide: true,
    })
    let started = false
    child.on('spawn', () => {
      started = true
      // Only once the app's copy runs: a copy that falls back to itself keeps Node's own exit on a signal.
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal))
    })
    // A launch that fails before it starts (the app moved since it wrote the file) runs this copy:
    // nothing has read stdin yet, so the client is none the wiser.
    child.on('error', (err) => {
      if (started) return
      console.error(`[slates-mcp] the app's server did not start (${err.message}); running v${pkg.version} instead`)
      resolve(null)
    })
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
  })
}

async function main(): Promise<void> {
  const handoff = handOffToApp()
  if (handoff) {
    const code = await handoff
    if (code !== null) process.exit(code)
  }
  if (process.argv.includes('--tools=compact')) console.error('[slates-mcp] --tools=compact is deprecated; the server always exposes the full fixed tool list. Clients control selective loading.')
  const transport = new StdioServerTransport()
  await server.connect(transport)
  // The app is told when this connection closes, again after any call that was still running then, and on a signal.
  process.stdin.once('end', () => void endDesktopSession())
  process.on('beforeExit', () => void endDesktopSession())
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    process.once(signal, () => void endDesktopSession().finally(() => process.exit(code)))
  }
  if (updateAdvice) console.error(`[slates-mcp] ${updateAdvice}`)
  // Background refresh; the result is read by the next launch, never awaited.
  if (!BUNDLED) void refreshLatestVersion(PKG_NAME)
  // The playbooks, rules and model guides by the account's tier (shared skills/served.ts): the cache serves this
  // session at once, and the first guide answer waits for this check if it is still in flight.
  void refreshServedBrain(() => new SlatesAccount(defaultContext())).then((brain) => {
    const count = Object.keys(brain.files).length
    const source = { dir: 'the local folder', server: 'the Slates account', cache: 'the cache' }
    const status = brain.source === 'none' ? 'No Slates guides are available' : `Loaded ${count} Slates guide${count === 1 ? '' : 's'} from ${source[brain.source]}`
    console.error(`[slates-mcp] ${status}${brain.problem ? ` (${brain.problem})` : ''}.`)
  })
  // My brain files long unused move to its archive/ (skills/my-brain.ts): at most once a day, and never
  // fatal, since a server starts with every client session.
  const archived = archiveUnusedDaily()
  if (archived.length) console.error(`[slates-mcp] My brain: archived ${archived.length} file(s) unused for ${ARCHIVE_AFTER_DAYS} days: ${archived.join(', ')}`)
  console.error(
    `[slates-mcp] server started, v${pkg.version}, ${ops.length} tools registered, ` +
      `${SKILL_NAMES.length} skills as prompts, 3 resources + 2 templates, ` +
      `${instructions.length} chars of agent doctrine sent as instructions`
  )
}

main().catch((err) => {
  console.error('[slates-mcp] fatal:', err)
  process.exit(1)
})

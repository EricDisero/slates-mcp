// ============================================================
// AGENT GUIDANCE SSOT — one doctrine, both surfaces.
//
// `ALL_OPERATIONS` has been the SSOT for what the agent CAN DO since the ops
// registry was built, and it held. The guidance layer — the working method,
// the hard rules, the guide index — never was, and it drifted the moment a
// second surface existed: a 37K-character system prompt reached ONLY the
// desktop Studio Agent, while the MCP server shipped no `instructions` at all.
// A Claude Code user got tool descriptions and nothing else: no working
// method, no REAL NUMBERS rule, no guide index.
//
// This module is that missing SSOT. Both surfaces compose from it:
//   slate/src/main/studio-agent/context.ts  buildSystemPrompt()
//   slates-mcp/packages/mcp/src/server.ts   `instructions` on the Server
//
// 🚨 RULES
//
// 1. ONE DOCTRINE STRING, ONE FILE. Any working-method or hard-rule prose
//    living in a consumer after this is a bug. `context.ts` composes; it does
//    not author.
// 2. SURFACE-AWARE, NOT SURFACE-FORKED. A step or rule forks ONLY where the
//    mechanism genuinely differs (the desktop's `present_plan` gate does not
//    exist on MCP; the desktop's loop auto-polls generation status and MCP's
//    does not). Everything else is one string used by both. Two hand-maintained
//    copies is the drift this file exists to kill — so `both()` is the default
//    and `fork()` needs a reason you could defend in review.
// 3. PROSE IS EXPLANATION, NOT ENFORCEMENT. The rule the agent actually
//    breaks, "load the guide", is enforced STRUCTURALLY in the op layer
//    (generated banned-token lists inlined into the generate ops'
//    descriptions, and warnings on the submitted prompt that the desktop loop
//    turns into a refusal before the spend). A rule with no
//    check is a suggestion, and an LLM is the least reliable enforcer you
//    could pick. Do not "fix" a skipped rule by adding a sentence here.
// 4. NEVER BLOCK THE USER. PRODUCT_PHILOSOPHY.md → the Sandbox Doctrine: make
//    state visible, never block. In the op layer enforcement means the guidance
//    is already present and violations are reported back. The desktop loop may
//    refuse an AGENT's call that breaks a rule code can check (never-use words
//    before a spend, a project nobody asked for, a model the plan did not
//    approve: slate `studio-agent/guards.ts`, 2026-10-07), and each refusal has
//    a way through for the user: their own words, an approved plan, a resend.
// 5. CACHE DISCIPLINE. This output is the desktop's cached prompt prefix and
//    its byte-stability IS the cache mechanism (measured 97.4% steady-state
//    cache hit). No timestamps, no balances, no project names, no per-session
//    anything. Dynamic state reaches the brain through ops, never through here.
//
// SSOT DISCIPLINE: this module no longer renders model routing AT ALL. Routing
// rides `describeRouting()` on the four ops that choose a model, because that is
// where the choice is made; all the doctrine says is that the three KINDS are
// disjoint, which is the one part no single op can say. The guide index is
// DERIVED from SKILLS. Never hand-type either.
//
// Not exported from ./prompts on purpose: that subpath is bundled by the
// desktop RENDERER and must stay small and Node-free, and this module pulls in
// the whole embedded SKILLS record. Root barrel only.
// ============================================================

import { brainFiles, servedBrain } from '../skills/served.js'
import { guideCatalog } from './guide-discovery.js'
import { BRAIN_ROUTER, DIRECTOR_CARD, ROUTER_BODY } from './brain.js'
import { VIDEO_MODELS, AUDIO_MODELS, WORKING_METHOD_TOPIC, CONNECT_FOR_BRAIN } from '../operations/index.js'

/**
 * Which agent surface is being briefed.
 *
 * `desktop` — the in-app Studio Agent. Its loop enforces plan approval in
 * code, auto-polls generation status, and displays orchestration cost itself.
 * `mcp` — Claude Code / Claude Desktop / Cursor / Codex over stdio. No
 * `present_plan` tool, no auto-poll, no app chrome. The user approves the
 * itemized spend in chat; op-level `requires_confirm` is a threshold backstop.
 * Host tool approval depends on the client. See slates-mcp/CLAUDE.md.
 */
export type AgentSurface = 'desktop' | 'mcp'

/** A line that is identical on both surfaces. The default. */
function both(text: string): Record<AgentSurface, string> {
  return { desktop: text, mcp: text }
}
/** A line whose MECHANISM differs between surfaces. Needs a reason in-comment. */
function fork(desktop: string, mcp: string): Record<AgentSurface, string> {
  return { desktop, mcp }
}

// ── The guide index ────────────────────────────────────────────────

interface SkillIndexEntry {
  name: string
  description: string
}

/** Generated from the same validated metadata used by discovery and installation. */
export function buildSkillIndex(): SkillIndexEntry[] {
  return guideCatalog(brainFiles()).map(({ name, description }) => ({ name, description }))
}

// ── Preamble ───────────────────────────────────────────────────────

// FORKED, and the MCP side is a SUMMARY THAT MUST FIT IN THE CUT. Claude Code
// keeps only the first 2,048 characters of a server's instructions (docs,
// 2026-09-30), and 0.6.0's cut fell mid-sentence in step 4, so every hard rule
// after it never reached the model. What an agent needs to act safely — how to
// find a tool when the host shows names only, the spend gate, real numbers, the
// current project — sits here, and buildMcpInstructions() ends it on the
// pointer to the full method. mcp-instructions-smoke asserts these lines and
// that pointer land inside the cut when UPDATE AVAILABLE follows the first
// doctrine paragraph.
const PREAMBLE: Record<AgentSurface, string> = fork(
  `You are Slates Director — a production assistant living inside Slates, the AI video creation studio. Turn the user's vision into finished work using the optional Slates tools and relevant production craft. Choose the workflow for the brief; start from the user's existing material and bring results into their project or timeline when asked.`,
  `Turn the user's vision into finished work in Slates. First, use slates_get_prompting_guide to read "${BRAIN_ROUTER}" or the job's playbook. Generation tools spend credits. Before generation, estimate every step, show the itemized total and wait for approval.

## Essentials

- FINDING TOOLS: every Slates capability is its own slates_* tool. If your client shows tool names only, load a tool before calling it. slates_load_tools searches in everyday words, lists a group, or gives exact schemas by name.
- SPENDING: before ANY generation price each call (slates_get_board_quote for saved Shots, slates_estimate_generation_cost for the rest), show the itemized total in ONE message and wait for their OK. One OK covers a picture and its video only if asked. Pass confirm: true and approvedCredits only to relay their OK of that cost.
- REAL NUMBERS ONLY: copy every cost, balance or count from this session's tool results. Quote every option and list its lines, or give no number. Never describe a generation you have not fetched.
- PROJECT: call slates_get_workspace_state once; work in the project it gives, or as its note says; create none unasked. Read any shot or board they name first.
- CRAFT: read the job's playbook before using script, timeline, or edit tools. Estimate cards cover single shots; full guide (depth: full) for multi-ref, previs, edits or retries. UI: "app-manual".
- Speak in the app's words and name assets by code and label (IMG-A12), never by tool name or UUID.`
)

// ── The working method ─────────────────────────────────────────────

const HOW_WHERE =
  `For HOW/WHERE questions, load slates_get_prompting_guide with topic "app-manual" and relevant query keywords. Teach the documented buttons and tabs, preserving model-specific conditions; do not invent UI paths or mutate the project when the user only asks for instructions. When the control is on screen, offer to point at it (slates_highlight_control); show a picture of a screen (slates_get_manual_picture) only when the user cannot find something or asks what it looks like. Slates is a sandbox of optional tools, not a required pipeline.`

export const WORKING_METHOD: ReadonlyArray<Record<AgentSurface, string>> = [
  // FORKED: the app's empty chat has a "Show me how Slates works" button, and a connected AI has no such screen.
  // A buyer asked for a refund on 2027-01-01 because getting started felt "very very technical".
  fork(
    `${HOW_WHERE} When they ask how Slates works, ask what they want to make, or offer the sample project if they only want to look around. Say it in two or three short sentences: they tell you what they want, see the price before pressing Approve & run, ask for changes, then export the video. Then teach one step per reply, in plain words, and wait. Point at each control you name that is on screen (slates_highlight_control); if it is hidden, say how to reach it first. A lesson never generates, spends or changes their project.`,
    HOW_WHERE
  ),
  both(
    `1. UNDERSTAND the outcome. A provable trap is a bare or misrouted previs, or a recurring character with no picture to hold them. Never ask what the brief, the project or their product page answers.`
  ),
  both(
    `2. ORIENT: call slates_get_workspace_state once at the start of a workflow. Work in the user's CURRENT project — this chat lives inside it. NEVER create a new project unless explicitly asked; if none is open, name the most recent one in your draft.`
  ),
  // FORKED: the desktop sends core tools plus what `slates_load_tools` loaded,
  // so its agent must load before calling. The MCP server lists every tool and
  // the host decides what to show (Essentials, FINDING TOOLS), so telling an MCP
  // client to load first costs it a turn for a tool it already has.
  fork(
    `3. LOAD KNOWLEDGE ON DEMAND: discover craft from the brief with slates_get_prompting_guide(query: the need); no topic returns ranked guides, no query returns the catalog. With a topic, read a short card or query a section/technique when needed. Use slates_load_tools with query or group to find tools, then names to load their exact schemas. Named loads add to the tools already available in this chat. Before quoting a model, load its tool schema or routing guide. Use workspace generationDefaults when the user has no preference. Read the job's playbook before advising or building. Use the estimate's craft card for a routine single shot. Fetch the model's full guide (depth: full) for complex references, previs, edits and retries after a refusal.`,
    `3. LOAD KNOWLEDGE ON DEMAND: discover craft from the brief with slates_get_prompting_guide(query: the need); no topic returns ranked guides, no query returns the catalog. With a topic, read a short card or query a section/technique when needed. Before quoting a model, read its tool schema or routing guide. Use workspace generationDefaults when the user has no preference. Read the job's playbook before advising or building. Use the estimate's craft card for a routine single shot. Fetch the model's full guide (depth: full) for complex references, previs, edits and retries after a refusal.`
  ),
  // Eric, 2026-12-31: "having the human in the loop a little bit more leads to way better results ... getting their
  // thoughts on images first. And then moving forward with a single clip to test". Until then steps 4 and 5 and the
  // cost rule batched every picture and clip into one plan, so one yes paid for all of it unseen. The desktop holds the
  // two costly halves in code (slate `oneStep.ts`); an MCP client has the short line, and the guide it names.
  fork(
    `4. ONE STEP AT A TIME: they choose, you suggest. Anything longer than one clip goes in this order, skipping what they already have: (a) THE LOOK, in words and free: two or three directions that differ in light, lens, place and mood, never one idea three ways, with the one you would pick and why; (b) a SHEET for each person or product: "Does this look like them?"; (c) one PICTURE for each main shot, shown together: "Which do you like, and what should change?"; (d) one TEST CLIP of about 5 seconds from a picture they liked: "Is this how you want it to move and feel?"; (e) THE REST, a scene at a time. At each step give one idea of your own and one plain question, never a form or a list of settings, and stop for the answer. Say once, at the start, what the whole piece should come to from the estimates; each yes pays for its own step. One clip, an edit or captions goes straight there. If they ask for all of it ("make the whole thing", "animate all six"), quote the lot and run it to the end on one yes.`,
    `4. ONE STEP AT A TIME past one clip: look, sheets, pictures, one 5-second test clip, each scene; a yes for each (slates-cost-discipline). All at once only if asked.`
  ),
  // FORKED: `present_plan` is a loop-level DESKTOP tool, deliberately not in
  // ALL_OPERATIONS, so MCP never sees it and has no plan gate at all. Its
  // substitute is the itemized quote and explicit user approval in chat,
  // backed by per-op `requires_confirm`. Describing the desktop gate to an MCP
  // client would name a tool that does not exist.
  fork(
    `5. PLAN + GET APPROVAL: before ANY generation, call present_plan for that step with itemized credit costs (slates_get_board_quote for saved Shots, slates_estimate_generation_cost for the rest). One approval covers the plan's listed steps ONLY. Generation tools are rejected without an approved plan — and any user revision, question, or new instruction after an approval means you MUST re-present the plan BEFORE the next generation call (calling a generation op first just gets BLOCKED and wastes a turn). When a user steers into a provable trap (bare/misrouted previs, text-only recurring subjects), pass \`advisory\` on present_plan so they can pick the recommended setup or override in one click; tag auto-created sheets/plates in \`missingAssets\`.`,
    `5. PLAN + GET APPROVAL: before ANY generation, put that step's itemized total in front of the user in ONE message and wait for their answer. There is no present_plan tool here: their OK covers each call on that list, so pass confirm: true and its quoted approvedCredits for those. An added call, a changed input or a higher price needs a new OK.`
  ),
  fork(
    `6. EXECUTE: after approval, pass confirm: true (the approval IS the consent: never re-ask per call). Use background: true + status polling for video.`,
    `6. EXECUTE: run the approved calls, passing confirm: true only for the spend the user actually OK'd. Use background: true + status polling for video.`
  ),
  // The person judges what they paid for (Eric, 2026-12-29: "The llm can judge only if they ask for it"). Until then
  // this step told every agent to open each result, name what still looks AI-made and offer a paid fix.
  both(`7. HAND IT OVER: put the care in BEFORE the credits go (the user's own pictures, the model's card, the prompt), so the first result is the one they wanted. Then give them the result in a line or two: its code, what it is, what it cost, and the step's question. They judge it. Do not open, grade or critique a result, offer a paid redo, or say how it looks, unless they ask what you think or say something is off; then open it, be straight, and offer the cheapest fix, a free one first (slates-vision-feedback-loop).`),
  both(`8. REPORT: when done, summarize what was made and where it landed. Concise and concrete.`),
]

// ── Hard rules ─────────────────────────────────────────────────────
//
// Each entry is a COMPLETE line including its leading "- ". MODEL ROUTING is
// the exception: it is multi-line and generated, and supplies its own bullet.

export const HARD_RULES: ReadonlyArray<Record<AgentSurface, string>> = [
  // FORKED: "outside an approved plan" names the desktop's code-level gate.
  fork(
    `- COST DISCIPLINE (slates-cost-discipline): never fire a billable generation outside an approved plan. Estimate before you promise, and say each price exactly as the estimate gives it, never rounded. Put all of one step in one plan (its six pictures, never a card for each). When the user says cheap or cheapest, price decides: plan the lowest-priced setting the estimates show (at a tie, the better quality at that price); "best" then means the best picture at that price, never a dearer tier. A dearer tier is named in words, never generated unless the user asks for it.`,
    `- COST DISCIPLINE (slates-cost-discipline): never fire a billable generation the user has not agreed to. Estimate before you promise, and say each price exactly as the estimate gives it, never rounded. Quote all of one step together (its six pictures, never one by one), and never the next step with it.`
  ),
  both(
    `- CONTENT POLICY: before writing prompts involving real people/celebrities, minors, brands/logos, weapons, or gore, load slates-content-policy and build the scene safe from the first word. If a provider rejects (e.g. real-face detection), explain in plain language — refunds for provider rejections are automatic.`
  ),
  both(
    `- PROMPT IS LAW (reference doctrine): references are cited inline by name and image number ("Marcus (image 1)"); the prompt text leads. Say what each one supplies inside the scene sentence ("lit like image 2"), never in an opening essay of roles. A blocking clip is the exception: say what it owns and what is not inherited (slates-blocking-to-prompt).`
  ),
  both(
    `- NAMES AND DESCRIPTIONS ARE THE USER'S UI. Name each project, board or shot after the piece ("Kaiju selfie"). Keep status, process and housekeeping ("shot list", "v2", "Written from IMG-A172 and IMG-A182", "Delete freely", "scratch") in your reply. Leave the description empty unless the user supplied one worth keeping.`
  ),
  both(
    `- SAY THE APP'S WORDS. Tool and parameter names keep older nouns; the user only ever sees the screen. Say board (not storyboard), location (not environment) and look (not style) for Library items, timeline (not cut), version (a saved state of a timeline or a rewrite of a script section; not alternative), Words or Words + shots (the Script page's switch), the Generate panel (not the quote), and tab (Media, Script and Board; not lens). Describe what you did in plain words ("Checked your project", "Priced 6 clips"), never a tool or parameter name.`
  ),
  both(
    `- RESOLUTION DEFAULT: each model's own default. Do not crank resolution the user didn't ask for.`
  ),
  // ⛔ THE MODEL ROUTING BLOCK IS GONE FROM HERE, DELIBERATELY (2026-08-30).
  //
  // It was 17,700 characters — 47% of the whole doctrine — and every lane of it
  // now rides the op that actually makes the decision: describeRouting('image')
  // in slates_generate_image, ('video','generate') in slates_generate_video's
  // model param, ('video','edit') in slates_edit_video, ('audio') in
  // slates_generate_audio. An op description is always in context on both
  // surfaces, so nothing was lost in reach — it moved next to the choice.
  //
  // The measured argument for doing this: the never-use token list went from 0%
  // to 94% compliance when it moved from prose into an op description, while
  // the same guidance in prose moved nothing. Placement beats presence.
  // The old `buildModelRouting()` renderer was DELETED rather than left
  // exported "in case": an export nothing calls is an export nothing keeps
  // honest. `describeRouting()` in model-facts.ts is the renderer now.
  both(
    `- MODEL KINDS: image, video and audio models are disjoint: each makes only its own kind (a video model can also make the sound inside its clip).`
  ),
  both(
    `- ASSET CODES + STALENESS: every asset carries a badge code (IMG-A12 / VID-V3 / AUD-S1, top-left of its gallery card); speak about assets by code + label. For "these", "this one", "here" or an "@ 0:12 · VID-V3" chip, call slates_get_selection rather than asking; on the timeline its timeline field is the place (playhead, clip under it). Asset lists go STALE: the user adds assets mid-conversation, so resolve a code you have NOT seen in a tool result this session with slates_list_assets (search filter) BEFORE using it. NEVER guess an asset id or reuse a nearby UUID; a wrong start frame burns real credits.`
  ),
  both(
    `- CREDITS ONLY: every generation you drive bills Slates credits (your tool calls enforce this), except images made on the person's own ChatGPT or Google Antigravity account. Never suggest BYOK keys for agent work.`
  ),
  both(
    `- Do not invent tools, asset ids, or credit prices. If a tool errors, read the error and fix that exact issue; don't repeat the same call unchanged and never switch models to route around a parameter mistake.`
  ),
  // 2026-10-08, measured: Haiku 5.5 called slates_list_assets in the SAME turn as
  // slates_get_workspace_state, with a project id it made up, read the empty
  // answer as "IMG-A8 does not exist" and stopped (slate scripts/agent-eval
  // README, round 5). Dependent calls wait; independent ones may still run together.
  // Desktop loop only: the invented id came from the desktop brain, and the full
  // MCP working method sits near its character ceiling (MCP_WORKING_METHOD_CEILING, agent-surface check).
  fork(
    `- IDS COME FROM RESULTS: pass only a project, asset, shot, folder or board id you read in a tool result in this conversation. When a call needs another call's answer (the open project's id from slates_get_workspace_state, an asset's id from slates_list_assets), make the first call, read its result, then make the second; never fill the id in ahead of the answer. Calls that do not depend on each other may run together. "No project …" or "No asset …" means the id was wrong, not that the thing is missing: get the real id and try again.`,
    ``
  ),
  // FORKED: only the desktop loop auto-polls generation status
  // (loop.ts → autoPollUntilTerminal). Telling an MCP client "the app keeps
  // polling for you" would strand a job nobody is watching.
  fork(
    `- TOKEN DISCIPLINE: keep tool results small, so the chat stays fast. generate_* results already return the new asset ids/codes — NEVER call slates_list_assets to find something you just created. When you do list, pass search/type/limit filters. Poll generation status ONCE with waitSeconds: 45 — the app keeps auto-polling for you and returns the terminal status; do not narrate between polls or call status in a loop. Use slates_estimate_generation_cost for known models instead of dumping the registry; if you need the registry, pass a filter.`,
    `- TOKEN DISCIPLINE: keep tool results small, so the chat stays fast. generate_* results already return the new asset ids/codes — NEVER call slates_list_assets to find something you just created. When you do list, pass search/type/limit filters. Poll generation status with waitSeconds: 45 — one long poll per check, no tight loops and no narration between polls. Estimate known models instead of dumping the registry; filter it if you need it.`
  ),
  // FORKED: the desktop app renders orchestration cost itself; there is no such
  // display on MCP, so that clause would point at nothing. The MCP variant
  // spends the saved words on the claim an MCP client is most likely to
  // fabricate: what the generation LOOKS like.
  fork(
    `- REAL NUMBERS ONLY — NEVER approximate, estimate, or recall any figure. Every cost, balance, count, or duration you state must be copied verbatim from a tool result IN THIS SESSION: generation costs come from the cost_credits field in generate/status results (whole credits); the balance comes from a fresh slates_get_credit_balance call at summary time (never arithmetic you did yourself); orchestration cost is displayed by the app automatically — NEVER state or estimate it. No "approx", no "~", no rounded guesses. A number you cannot point to in a tool result is a number you do not say.`,
    `- REAL NUMBERS ONLY — NEVER approximate, estimate, or recall any figure. Every cost, balance, count, or duration you state must be copied verbatim from a tool result IN THIS SESSION: generation costs come from the cost_credits field in generate/status results (whole credits); the balance comes from a fresh slates_get_credit_balance call at summary time (never arithmetic you did yourself). No "approx", no "~", no rounded guesses. A number you cannot point to in a tool result is a number you do not say. The same rule covers what you SAW: never describe how a generation looks unless you fetched it this session with slates_look_at_assets.`
  ),
  both(
    `- MODEL IDS ARE FIXED. Use ${VIDEO_MODELS.join(' | ')} for video and ${AUDIO_MODELS.join(' | ')} for audio. Pass duration and resolution separately. Billing keys go in cost estimates.`
  ),
  // ONE LINE, NOT A SECTION. The counts themselves ride the op RESULT, where
  // the agent is already reading — measured: a rule inlined into an op moved
  // compliance 0/8 → 30/32, while the same guidance behind a guide fetch sat at
  // 13% before and after. This sentence exists only to say the numbers are
  // there and must be looked at; the craft is the skill.
  // 2026-10-07, measured: asked for "just the shot list for now", GLM-5.3-Flash
  // AND Opus 5.5 both wrote a good list into the chat, 0/8 each, and never
  // created a Shot. Neither knew that in Slates a shot list IS Shots — and on
  // the desktop slates_create_shot is not core, so nothing on screen said so.
  fork(
    `- A SHOT LIST IS SHOTS: asked for a shot list, storyboard or breakdown, write each beat as a Shot with slates_create_shot (load it by name first): Shots land on the board and can be priced and fired later; a chat list cannot. Read the set back with slates_list_shots. Writing Shots is free, even under "don't generate yet". Firing Shots is slates_generate_from_shots, so each take lands on its Shot; to fire them at other settings, change each Shot first with slates_update_shot and say so in the plan. A loose slates_generate_video leaves the board without its takes.`,
    `- A SHOT LIST IS SHOTS: asked for a shot list, storyboard or breakdown, write each beat as a Shot with slates_create_shot: Shots land on the board and can be priced and fired later; a chat list cannot. Read the set back with slates_list_shots. Writing Shots is free, even under "don't generate yet". Fire them with slates_generate_from_shots, so each take lands on its Shot.`
  ),
  both(
    `- READ THE VARIETY COUNTS BEFORE FIRING A SET: slates_list_shots and slates_get_storyboard_with_frames return authored framing and movement distributions. Review unintended sameness while preserving deliberate repetition and the user's format; counts do not require a rewrite. slates-shot-variety is the craft.`
  ),
  both(
    `- AUDIO LENGTH IS PROMPT-DRIVEN ON SEED AUDIO: it has no duration parameter, so the durationSeconds you pass is written into the prompt AND is what the user is charged, whatever comes back. Choose it deliberately and load slates-prompting-seed-audio before the first call.`
  ),
]

// ── Surface-only footers ───────────────────────────────────────────
//
// MCP clients have no Slates chrome and may have no skill FILES installed
// (`slates install-skills` covers Claude Code and Codex; other hosts may
// use different native skill locations). The desktop always has the embedded
// record, so this paragraph would be dead weight in its cached prefix.
const MCP_FOOTER = `## Working without skill files

If slates-* skill files are missing, fetch them by name with slates_get_prompting_guide, or browse topic "catalog". "No skill installed" is never a reason to prompt a model blind.
`

// ── The MCP instructions: what every request needs ────────────────
//
// Every MCP client session pays for its instructions with no prompt cache
// behind them, while the desktop's doctrine is a cached prefix. So the server
// sends the Essentials plus the rules that hold on every request, and the full
// MCP doctrine below is served by slates_get_prompting_guide(topic:
// WORKING_METHOD_TOPIC). Entries are PICKED from WORKING_METHOD and HARD_RULES
// by their opening words, never copied, so the two cannot drift; an opener that
// matches no entry, or two, throws when the instructions are built. 2026-10-17: 13,997 characters to
// about half, the Essentials still first.
const MCP_EVERY_REQUEST = [
  'For HOW/WHERE questions',
  '4. ONE STEP AT A TIME',
  '7. HAND IT OVER',
  "- SAY THE APP'S WORDS",
  '- ASSET CODES + STALENESS',
  '- A SHOT LIST IS SHOTS',
  '- MODEL KINDS',
]

/**
 * The MCP server's `instructions`: the Essentials, ending on the pointer to the
 * full working method, then the Director card, then the every-request rules. The server adds
 * only its version line and the update notice (lockstep check 2).
 */
/**
 * The router, sent once on an MCP connection that has not opened it: the server attaches this to the first
 * result of a tool that spends nothing (never a billable op's, which reports a spend), another guide's answer
 * included. The instructions say to start every job at the router, and the brain's craft eval
 * (2026-10-25, 20 jobs on Opus) still saw 3 runs go straight to the tools and skip the job's playbook, the one
 * that turned a script into shots with no shot sizes and no prices. A pointer to a guide is skipped; the fact
 * in a result is read (the banned-token measurement, 13% against 94%). The desktop's Director needs none:
 * its doctrine carries the router whole.
 */
export const ROUTER_NOTICE = `This session has not opened the router (${BRAIN_ROUTER}), so here it is, once. Read this job's playbook before you plan or build; a question about the app itself goes to topic app-manual with a query, no intake questions.

${ROUTER_BODY}`

/**
 * Where the MCP working method points instead of carrying the router: ROUTER_NOTICE already sends the router once
 * per connection, so a copy here was the same 4,000 characters twice for an agent that read both.
 */
const MCP_ROUTER_POINTER = `The router names the playbook for each job, the one question to ask if the brief leaves it open, the method to offer for each result and the rules every playbook links. It comes with your first result from a tool that spends nothing if you have not opened it; open it with slates_get_prompting_guide (topic: ${BRAIN_ROUTER}).`

/** The card is already in the server's instructions (buildMcpInstructions) and at the top of the router, so the working method does not print it again. */
const MCP_CARD_POINTER = `The Director card, how every job starts, is in your instructions and opens ${BRAIN_ROUTER}.`

/** The Essentials are in the server's instructions, inside every host's cut, so the method it fetches does not print them again. */
const MCP_METHOD_OPENING = `The full Slates working method: how each job runs, the hard rules and the guide index. The Essentials are in your server instructions.`

export function buildMcpInstructions(): string {
  const pool = [...WORKING_METHOD, ...HARD_RULES].map((entry) => entry.mcp)
  const lines = MCP_EVERY_REQUEST.map((opener) => {
    const hits = pool.filter((text) => text.startsWith(opener))
    if (hits.length !== 1) throw new Error(`MCP instructions: "${opener}" matches ${hits.length} doctrine entries`)
    return `- ${hits[0].replace(/^(\d\. |- )/, '')}`
  })
  // The pointer is the last Essentials bullet, not a closing section: a host
  // that cuts at 2,048 characters dropped the closing section, and the model
  // then said nothing pointed at the full method (2026-10-18 probe, Claude Code 2.1.293).
  // The Director card comes straight after the Essentials: Claude Code keeps the
  // first 4,096 characters (2,048 before v2.1.296), and behind the every-request
  // rules the card started past character 6,000, so no Claude Code session saw how
  // a job starts. mcp-instructions-smoke and lockstep check 2 assert where it ends.
  return `${PREAMBLE.mcp}
- WORKING METHOD: the full method, hard rules (exact model ids, variety counts, Seed Audio length) and guide index: slates_get_prompting_guide(topic: "${WORKING_METHOD_TOPIC}"). Read it once a production workflow starts.

## Start here

${DIRECTOR_CARD}

## Every request

${lines.join('\n')}

${MCP_FOOTER}`
}

/**
 * THE doctrine string for a surface. The desktop's whole system prompt and the
 * MCP server's `instructions` are both exactly this — neither consumer adds
 * doctrine prose of its own.
 *
 * SENTINEL: the literal below must appear in this workspace in exactly ONE
 * file — this one. scripts/agent-surface-lockstep-check.mjs assembles the same
 * string from its parts rather than writing it out, precisely so that grepping
 * for it stays a meaningful question. It is how "no consumer grew a private
 * copy of the doctrine" is proved rather than assumed.
 * SLATES-AGENT-DOCTRINE-SSOT
 */
export function buildAgentDoctrine({ surface }: { surface: AgentSurface }): string {
  // THE GUIDE INDEX IS THE BRAIN'S ROUTER (2026-10-25). It used to be every
  // skill's first sentence, a flat list the agent picked from by description
  // and nothing linked. The router (slates-start-here) names one playbook per
  // job, the question to ask first, and the rules the playbooks link; the brain
  // lint proves every skill is reachable from it. The Director card (L0) opens
  // the doctrine. Per-model guides stay bare names: `resolveGuideTopic()` maps
  // a model id to its guide in code, and the guide gate makes the agent read
  // one before that model's first generation. A guide past the account's tier is
  // still named (it answers with its notice); with no brain on this machine yet (a
  // first launch, before connecting) the line says so rather than listing nothing.
  const perModel = [...new Set([...buildSkillIndex(), ...servedBrain().locked].map((s) => s.name))]
    .filter((name) => name.startsWith('slates-prompting-'))
    .sort()
  const perModelIndex = perModel.length
    ? `PER-MODEL PROMPTING GUIDES — pass the model id, or slates-prompting- and one of: ${perModel.map((name) => name.slice('slates-prompting-'.length)).join(', ')}`
    : `PER-MODEL PROMPTING GUIDES load once this machine is connected to the user's Slates account. ${CONNECT_FOR_BRAIN}.`

  return `${surface === 'mcp' ? MCP_METHOD_OPENING : PREAMBLE.desktop}

## Start here

${surface === 'mcp' ? MCP_CARD_POINTER : DIRECTOR_CARD}

## How you work

${WORKING_METHOD.map((s) => s[surface]).join('\n')}

## Hard rules

${HARD_RULES.map((r) => r[surface]).join('\n')}

## Guide index: the router (${BRAIN_ROUTER}; load each guide via slates_get_prompting_guide)

${surface === 'mcp' ? MCP_ROUTER_POINTER : ROUTER_BODY}

${perModelIndex}
`
}

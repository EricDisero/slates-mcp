# slates-mcp — Claude code notes

This is the MCP server + CLI + skills monorepo for Slates. Treat it as a thin transport layer over slates-api (cloud) and the slate desktop app's local HTTP server.

## Layout

```
slates-mcp/
├── package.json                ← npm workspaces root
├── tsconfig.json               ← shared compiler options
├── smithery.yaml               ← Smithery registry config (stdio via npx)
└── packages/
    ├── shared/                 ← @slatesvideo/shared
    │   skills/*.md             ← the brain's Director card and router only; the rest of it is slates-api/brain/, served by tier
    │   src/skills/served.ts    ← where the served brain comes from (SLATES_BRAIN_DIR, the cache, the account)
    │   scripts/embed-skills.mjs← prebuild: skills/*.md → src/skills/content.ts (gitignored, generated)
    │   src/
    │     auth.ts               ← read/write ~/.slates/agent-connection.json
    │     clients/cloud.ts      ← slates-api HTTP client
    │     clients/desktop.ts    ← 127.0.0.1:PORT HTTP client (+ healthz capability handshake)
    │     clients/blender.ts    ← 127.0.0.1:9876-9879 TCP bridge into the slates-blender add-on
    │     operations/index.ts   ← single source of truth for the tool surface
    │     prompts/shot-spec.ts  ← ShotSpec + THE attachment-role list + the script layer (mirrored into slate)
    │     prompts/shot-grammar.ts ← framing buckets + the MEASURED speech rate (leaf subpath)
    │     skills/content.ts     ← GENERATED — embedded SKILLS record, do not edit
    │     index.ts              ← public re-exports
    ├── mcp/                    ← @slatesvideo/mcp-server (stdio MCP, bin: slates-mcp-server)
    │   src/server.ts
    │   manifest.json           ← Claude Desktop .mcpb manifest
    │   scripts/stage-mcpb.mjs  ← stages dist-mcpb/ for `npm run build:mcpb`
    └── cli/                    ← @slatesvideo/cli (bin: slates)
        src/index.ts
        src/commands/{login,logout,status,doctor,setup,use,op,install-skills,mcp,completion}.ts
```

## Hard rules

- **Never duplicate operation logic.** Both surfaces register the same `ALL_OPERATIONS` array. Adding a new tool = one edit in `packages/shared/src/operations/index.ts`, then both surfaces ship it.
- **No native deps.** Pure TypeScript packages only: no FFmpeg, no sharp, no canvas. The desktop side handles binary work.
- **Bearer tokens only flow to their intended hosts.** `slates_sk_` to `slates-api.fly.dev` or this machine; the desktop token to `127.0.0.1:PORT`. The clients enforce this — never bypass.
- **One sign-in, and one answer to what a call costs.** Work in a project is priced, asked about and paid on the account signed in to the app, read through the app (`SlatesAccount` in `clients/account.ts`, capability `account-read`); the app's session token never leaves it. The cloud key is for calls with no project. Every op that names a price calls `priceOf` (`operations/price.ts`), never the registry itself. `quote-ops-check` section 11 runs every paid tool with no key, an ended one and another account's.
- **Connection file is the single source of truth.** Don't add a second format or file. `SLATES_AGENT_DIR` (with `SLATES_DEV=1`) names the folder it sits in, for a second copy of Slates on one computer (vault `rules/made-in-slates.md` § Several Slates at once); unset, `~/.slates`. The CLI's `slates login` writes it, the desktop app writes the desktop side, both surfaces read it. The CLI's own `slates use` default lives in `~/.slates/cli.json` (`CLI_STATE_FILE`), since the desktop rewrites the connection file whole.
- **Cost-key builders must byte-match the desktop's.** `videoCostKey()` in `operations/index.ts` mirrors `klingCreditKey`/`seedanceCreditKey` in `slate/src/shared/pricing.ts` — every key dimension (resolution incl 4K, face/realface, audio) must be reflected here or agent pre-flight quotes diverge from what's billed (the Kling-4K quote gap shipped exactly this way, caught 2026-07-02). Any key-shape change in either repo updates both in the same pass. Full contract: `slate/.claude/pricing.md`.
- **Everything below `operations/index.ts` and `prompts/` is SSOT for something downstream.**
  Prompting tips, model facts and routing, model capabilities, the agent doctrine, banned tokens,
  the shot spec and its attachment-role union, the framing grammar and the measured speech rate,
  the variety counts and `Operation.billable` all live in this package and are consumed by the
  desktop, the MCP server and the CLI. **Never hand-type one of those facts downstream, and never
  restate model routing in an op description or a skill.** Each lock, why it exists and the
  publish-before-you-build obligation it creates: `.claude/rules/ssot.md`, which loads on any file
  under `packages/shared/src/prompts/` or in the ops registry.
- **No generation before its model's guide is read (Eric, 2026-10-23: *"That needs to be a hard blocker"*).** MCP tracks guides per connection, the desktop per chat, the CLI not at all (no gate). For a routine single shot the estimate's craft card is enough; anything else, or a retry after a rejection, needs the full guide. Estimates and reads stay open. A new generate op calls `requireGuideRead` once its model is resolved, passing `routineOp` only for a routine call. `scripts/guide-gate-check.mjs`.
- **Asset params take UUIDs OR badge codes.** Generation ops resolve refs ("IMG-A8", bare "a8") against the project AT CALL TIME via `resolveAssetRefs()` and echo the resolved code+label in every result. New ops with asset-id params must use the same helper — stale-code guessing burned a real $4.44 render on the wrong start frame (2026-07-03).
- **Which server version a tool runs: the version handshake and the app's own copy, which every other copy hands over to.** `.claude/rules/versions.md`, which loads with `server.ts`, `update-check.ts` and `auth.ts`.
- **The desktop consumes the PUBLISHED npm package, not this working tree.** Local iteration: `npm run build`, then copy `packages/shared/{dist,package.json,skills}` into `slate/node_modules/@slatesvideo/shared/` so the in-app Studio Agent picks changes up without a publish. Copy over the files, never replace the folder. Ops import `zod/v3`: `toolDefinition()` throws on a real zod 4 schema. `slate/scripts/check-shared-version.mjs` screams on version drift at dev startup. ⚠️ **The copy is not enough on its own — restart the app**: `context.ts` caches the system prompt for the process lifetime, so a rebuilt doctrine or a changed op description is invisible until it reboots. Shipping to users: **`slates-api/docs/coordinated-release-runbook.md` owns the order**, and it is the only copy.
- **🚨 The Blender bridge is a SEPARATE GPL-3.0 program — keep the boundary clean (added 2026-08-28).** `slates_blender_*` ops talk over a localhost TCP socket to the `slates-blender` add-on (its own repo, `C:\Coding Projects\slates\slates-blender`). That add-on links `bpy` and is therefore GPL, as every Blender add-on is; **this repo stays MIT because the boundary is a socket, and GPL propagates through linkage, not across a process.** So: never vendor add-on code into this package, and never import from it. The wire protocol (NUL-delimited JSON, a `hello` then HMAC-signed requests and replies) is the whole contract, it is documented in `clients/blender.ts`, and **changing it is a two-repo edit**.
  - **No camera-move library, ever.** Camera work is `bpy` written by the agent against the Blender docs the add-on ships, steered by the `slates-previs-blocking` / `slates-camera-language` skills. A fixed menu of moves caps the workflow at whatever we thought of; the skills are where this evolves, and they cost nothing to change.
  - `https://slates.video/blender` serves the add-on, so `BLENDER_SETUP_HINT` promises no 404. The six ops are the `blender` tier group: the desktop sends them only when `slates_load_tools` asks. They stay last in `ALL_OPERATIONS`, because registry order is the reading order on the MCP surface.
  - **The blocking clip is just a video asset.** `slates_blender_render_blocking` imports through the same `/agent/assets/upload` route as `slates_upload_reference_image`, and its asset id goes into `slates_generate_video`'s existing `videoReferenceAssetIds`. No bespoke generation path — if you find yourself adding one, the design has drifted.
- **A Slates feature ships → the manual first (slate's `.claude/rules/llm-manual.md`), then the skills and tool descriptions that cover it, in the same release.** `check:app-manual` fails on an undescribed tool, on a skill naming a tool or guide the package lacks, and on a tool definition naming a missing tool or a retired model.

## Build

`scripts/desktop-source.mjs` reads the desktop from `SLATES_DESKTOP_DIR`, which a worktree must set, else `../slate`. A missing desktop fails locally; only single-repo CI skips it, with a warning.

```bash
npm install
npm run build       # shared → mcp → cli, then the agent-surface lockstep check
npm run typecheck   # whole-monorepo type check
npm run check:agent-surface   # just the lockstep check (needs a built dist)
node scripts/mcp-hosts-check.mjs   # host contract: exit codes, flags, `slates use` (needs dist)
```

`npm run build` runs `scripts/agent-surface-lockstep-check.mjs`, whose numbered checks
**print their own numbers** (op count, doctrine size, per-turn bytes), so no prose restates them:

| # | Asserts |
|---|---|
| 1 | Both surfaces render through the ONE `toolDefinitions()`, same op id set, no surface-private capability (`present_plan` is the documented exception) |
| 2 | The MCP server passes `buildMcpInstructions()` within its ceiling, the guide topic `working-method` serves the full MCP doctrine within its own, and the server advertises the four protocol capabilities |
| 3 | Neither consumer contains doctrine prose of its own |
| 4 | Each model's never-use list comes from its own guide; no model inherits another's |
| 5 | `MODEL_FACTS.notes` stays ROUTING — no prices, durations or counts — and every lane reaches an op |
| 6 | Every op carries all four MCP annotations, and none is contradicted by its own transport verbs |
| 7 | The CORE tool surface is under its byte ceiling, every deferred op is loadable, and the per-turn total is reported |
| 8 | Every per-model skill carries a craft card (under its ceiling, leading the file, naming ≥5 levers) and its own never-use list |
| 9 | Desktop routes ↔ callers, BOTH directions: every `r.add` route in slate has a caller (an op, slate itself, or a trailing `// legacy:` marker naming the published client it still serves), and every route an op calls EXISTS in slate — the direction that deleted a live route on 2026-09-05 |
| 10 | slate's `PROD_API_URL` literal equals `SLATES_API_URL` — the one host the renderer cannot import from the package and must mirror |
| 11 | An op on a route the last released desktop lacks checks a capability token that desktop lacks; `doctor` lists every token |
| 12 | The view ops' lists equal slate's `@shared/types/view`, and the overlay, caption and motion-registry ops' lists, limits, ranges and defaults equal slate's |
| 13 | The asset label and note limits equal slate's `assetLabel.ts` |
| 14 | Every tool renders an object schema; `toolDefinition()` refuses one that does not (a zod 4 schema renders as `{}`) |
| 15 | Every tool schema is JSON Schema draft 2020-12, the draft Claude's API reads |

**Every one is mutation-tested** (break, red, restore, green). `scripts/mcp-instructions-smoke.mjs` then reads the doctrine, annotations, a prompt, a resource,
structured content and a validation error back off the real stdio server.

## Adding a new operation

1. Open `packages/shared/src/operations/index.ts`.
2. Define a `const newThing: Operation<{...}>` with id, description, Zod input schema, and `run`.
3. Add to `ALL_OPERATIONS`.
4. Rebuild. Both MCP and CLI now expose it.

## Adding a new skill

**Of the brain, only the Director card and the router live in `packages/shared/skills/`, which ships
inside the public npm tarball. Every playbook, rule and model guide lives in the private
`slates-api/brain/`; none may ever be put in this repo**, which is public. Builds and checks read the
brain through `scripts/brain-source.mjs` (`SLATES_BRAIN_DIR`, which a worktree must set, else
`../slates-api/brain`). The tiers, the frontmatter, the four skill categories, the `resolveGuideTopic()`
alias table and the endpoint-schema-beats-model-card rule: `.claude/rules/skills.md`.

**Plugins are generated.** `plugins/slates/` (our Codex and Claude Code marketplace), `plugins/slates-claude-directory/` (Anthropic's directory, server pinned) and `dist-plugins/slates-openai-directory.zip` (OpenAI's directory, skills only) are built by `npm run build:plugins` from `plugins/spec.json`, the skills it selects from the approved brain (`scripts/brain-eval/scoreboard.json` `approvedCommit`, read with `git show`; skills awaiting approval are listed and omitted) and `plugins/src/skills/`. A skill edit therefore changes no plugin until `brain-review.mjs --approve` moves the approved commit; rebuild them then, and `npm run build` fails on drift. Directory skills are frozen at submission, so the build refuses a model name, a price or a cap in any plugin skill. Push a version bump only after its npm publish lands: the directory package pins that version. State and Eric's submission steps: second-brain `plans/2026-09-21-slates-chatgpt-plugin-distribution.md`.

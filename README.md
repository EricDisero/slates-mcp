# slates-mcp

MCP server + CLI + skills package for [Slates](https://slates.video) — drive the AI Video Creation Studio from ChatGPT via Codex, Claude Code, Cursor, Claude Desktop, or another local MCP client.

This monorepo publishes two installable packages, plus their shared core:

- **`@slatesvideo/mcp-server`** — stdio MCP server. Run with `npx -y @slatesvideo/mcp-server`.
- **`@slatesvideo/cli`** — `slates` binary. Run with `npm i -g @slatesvideo/cli`.
- **`@slatesvideo/shared`** — the operations layer both surfaces depend on (published as their dependency, not installed directly).

Agent-side recipe markdown ("skills") lives in `packages/shared/skills/` and is embedded into `@slatesvideo/shared` at build time — install into your project with `slates install-skills`, or (MCP-only clients) read any guide at runtime via the `slates_get_prompting_guide` tool.

## What it does

The MCP/CLI lets an AI agent control your Slates workspace end to end: create projects, build characters and boards, generate images and videos (blocking or in the background), surgically edit images, assemble clips on the editing timeline, export the result as an MP4 (or FCP7 XML for DaVinci Resolve), and watch the desktop app populate live as the agent works. <!-- gen:tool-count -->301<!-- /gen:tool-count --> tools total.

Both surfaces share one operations layer (`@slatesvideo/shared`) and one config file (`~/.slates/agent-connection.json`). The CLI keeps its `slates use` default project in `~/.slates/cli.json`.

> **Desktop version note:** the timeline, export, background-generation, edit-image, and image-reference tools need a Slates desktop on agent API v2. If a tool reports a version error, update Slates (Settings → About → Check for updates) and retry. Everything else works on older desktops.

## Setup

1. Install or update Slates desktop. Open it.
2. **Settings → AI tools → enter your email → Email authorization link.** This one click starts the local HTTP server on `127.0.0.1:27272` (or the next free port) AND emails you a sign-in link.
3. Click the link in your email to authorize this machine.
4. The connection file is now written with both:
   - `desktop` — port + token for the local server
   - `cloud` — `slates_sk_` token for [slates-api](https://slates-api.fly.dev)

That's it. Both the CLI and the MCP auto-discover the connection file. No env vars, no copy-paste. (Need the local server without the cloud token? Open **Manual CLI & other MCP tools** and turn on **Enable local bridge for API-key tools**. Most people don't need it.)

## Using it

### MCP server (ChatGPT via Codex / Claude / Cursor)

For **ChatGPT users**, use Codex in the ChatGPT desktop app, or the Codex CLI. With Slates open on the same computer, press **Connect** beside **Codex** in **Settings → AI tools**, or run:

```bash
codex mcp add slates -- npx -y @slatesvideo/mcp-server
```

Restart the ChatGPT app (or Codex), choose **Codex** in its sidebar and ask there. ChatGPT in a web browser or on a phone can't reach Slates. [Connection guide](https://slates.video/docs/connect-claude).

For **Claude Desktop or Cursor**, add to your MCP config:

```json
{
  "mcpServers": {
    "slates": {
      "command": "npx",
      "args": ["-y", "@slatesvideo/mcp-server"]
    }
  }
}
```

Restart your client. Slates tools appear in the tool palette.

**Don't want to edit JSON?** The Slates desktop app writes the config for you — **Settings → AI tools → Connect** (one click per tool, no terminal). Or, from a terminal, `npx -y @slatesvideo/cli mcp --write` detects your clients, writes Claude Desktop/Cursor configs, and prints the Codex/Claude Code setup commands. For Claude Desktop you can also drop in the one-click **`.mcpb` bundle** from the [latest GitHub release](https://github.com/EricDisero/slates-mcp/releases/latest).

### CLI (Codex, Claude Code, terminal scripts)

**Fastest path: one command** sets up Claude Desktop and Cursor, prints the line to paste for Claude Code and Codex, installs the skills, and points you at the account-connect step. For Antigravity, use **Connect** in Slates (**Settings → AI tools**).

```bash
npx -y @slatesvideo/cli setup
```

Or step by step:

```bash
npm i -g @slatesvideo/cli
slates login                  # only for work without the app: it uses the app's sign-in otherwise
slates install-skills         # installs the same skills for Claude Code and Codex
slates mcp --write            # detect clients, configure or print setup commands
slates status                 # show connection state
slates run --list             # list every operation
slates run slates_create_project --name "neon samurai"
```

In Codex or Claude Code, the agent shells out to `slates run <op> --key value` instead of loading <!-- gen:tool-count -->301<!-- /gen:tool-count --> tool schemas into context — `slates run <op> --help` prints one op's flags, and `--input '<json>'` carries the nested objects flags cannot.

The <!-- gen:skill-count -->68<!-- /gen:skill-count --> skills that come with a Slates account provide higher-level recipes: <!-- gen:workflow-skill-count -->51<!-- /gen:workflow-skill-count --> workflow guides (<!-- gen:workflow-skills -->start-here, ad-variants, blocking-to-prompt, business-promo, camera-language, captions, character-identity, chatgpt-images, cinematic-advertisement, cinematic-look, content-policy, cost-discipline, cut-recipes, cuts, dialogue-blocking, direct-response-ad, edit-and-iterate, fight-anime, fight-photoreal, launch-video, layer-brand-captions, layer-kinetic-type, layer-liquid-glass, layer-lower-third, layer-orbit, layer-papercraft, layer-particles, layer-title, layer-ui-launch, layer-whip-chain, layered-effects, matte-transitions, model-selection, motion, movie-maker, music-video, object-wipes, one-prompt-film, previs-blocking, project-organization, restyle-from-blocking, script-craft, shot-variety, signature-points-of-light, storyboard-from-script, style-prompting, transitions, ugc-advertisement, ugc-influencer-ad, vision-feedback-loop, whip-pans<!-- /gen:workflow-skills -->) and <!-- gen:per-model-skill-count -->17<!-- /gen:per-model-skill-count --> per-model prompting guides covering <!-- gen:video-roster -->Seedance 2.0, Seedance 2.5, Seedance 2.6, Seedance 2.6 Flash, Kling 4.5 Preview, Gemini Omni Flash 1.2, HappyWan, Muse Video 2, MAGI-2, MiniMax H3, MiniMax H3 Max, MiniMax H3 Max Turbo<!-- /gen:video-roster --> for video, <!-- gen:image-roster -->Nano Banana 3, GPT Image 2.6 Flare, GPT Image 2.6 Sunburst, FLUX 3 Image, Seedream 5.5<!-- /gen:image-roster --> for images, and <!-- gen:audio-roster -->Seed Audio 1.5, ElevenLabs Sound Effects v2, Seed TTS 3.0, Inworld Realtime TTS-2<!-- /gen:audio-roster --> for audio.

## Architecture

```
~/.slates/agent-connection.json          ← single source of truth
        │
        ├── cloud.token   (slates_sk_)   ← carried in Authorization headers to slates-api
        └── desktop.{port,token}         ← carried in Authorization headers to 127.0.0.1:PORT

@slatesvideo/shared
    operations/                          ← single tool surface
    clients/cloud.ts                     ← https://slates-api.fly.dev
    clients/desktop.ts                   ← http://127.0.0.1:PORT
    auth.ts                              ← read/write connection file
    skills/                              ← bundled markdown recipes (embedded at build time)

@slatesvideo/mcp-server
    server.ts                            ← stdio server, registers operations as MCP tools

@slatesvideo/cli
    src/index.ts                         ← commander entry
    src/commands/login.ts                ← magic-link polling
    src/commands/op.ts                   ← `slates run <op>` dispatcher
    src/commands/install-skills.ts       ← installs portable skills for Claude Code and Codex
```

Operations choose their transport internally. `slates_get_credit_balance` hits the cloud. `slates_create_project` hits the desktop. `slates_generate_image` hits the cloud, then the desktop client writes the resulting asset to the local project folder. The user watches it appear in the Slates UI as it lands.

## Publishing

`npm run release:npm -- <check|next|latest>` starts [`publish.yml`](.github/workflows/publish.yml) on GitHub's `main` and waits for the result. It publishes with npm Trusted Publishing: no npm token, no 2FA prompt, provenance attached. Bump the versions, commit and push first.

- `check` publishes nothing. It runs the build, the release checks and a dry run, and fails if npm does not trust the workflow for a package.
- `next` publishes `@slatesvideo/shared` and `@slatesvideo/mcp-server` under the `next` tag.
- `latest` publishes every version the registry lacks, shared first because the other two depend on it, and moves `latest` to the versions `next` holds.

After a publish, run `npm run clean && npm run build` before the desktop build: its release check compares this checkout's build with the published files byte for byte, and only a fresh build matches.

npm accepts this only from a GitHub-hosted runner, never from our PC. The runner is free for a public repo.

One-time setup:

1. A read-only deploy key on `EricDisero/slates-api`, its private half saved in this repo as the Actions secret `SLATES_API_DEPLOY_KEY`. The release checks read that repo.
2. On npmjs.com, for each of the three packages: Settings, Trusted Publisher, GitHub Actions. Organization or user `EricDisero`, repository `slates-mcp`, workflow filename `publish.yml`, environment name empty. Under Allowed actions, tick `npm publish`, and `npm dist-tag` on shared and mcp-server. A new entry expires unless that package publishes through it within 2 days, so set it up just before a release that bumps all three.

All three packages have published this way since 2026-12-30. `npm run publish:all` is the older path, from this machine with an npm token; ours expired 2026-12-31 and is not being replaced.

## Privacy + security

- The desktop server is bound to `127.0.0.1` only. It rejects any non-loopback connection at the OS level.
- Every request is rejected if it carries a cross-origin `Origin` header (kills browser-fetch attacks) or a non-loopback `Host` header (kills DNS rebinding), before the bearer token is even read.
- The `slates_sk_` token is sent only to `slates-api.fly.dev` or its allowlisted secondary route `https://slates.video/api/slates` (used automatically when `slates-api.fly.dev` cannot be reached). `SLATES_CLOUD_BASE_URL` can point it at a local API on this machine or `https://slates.video/api/slates`; any other host or path is ignored, so the token can't be exfiltrated or sent in cleartext.
- Disconnect (Slates desktop → Settings → AI tools) revokes the `slates_sk_` token server-side and clears it locally. Once revoked, that token's hash never authenticates again — so a leaked copy stops working too.

## License

MIT — see [LICENSE](LICENSE). Copyright Blueprint Online Learning Inc.

### Context on demand

The server lists every tool, and the list stays the same for the whole connection. Your client
decides how much of it to load: Claude Code and Codex send the model the tool names only and fetch a
tool's full definition when it is needed. `slates_load_tools` with `query` finds a tool by task.
Legacy `--tools=compact` and `--tools=flat` launch flags are accepted; both expose the full fixed list.

`slates_get_prompting_guide` with no topic discovers guides from a brief in `query`, or lists the
catalog without a query. With a topic it returns a short card by default. Use `query` for a section or
cinematic technique ID, `depth: "index"` for headings, or `depth: "full"` for the complete guide.
Both text and structured content include the actual guide body. No extra loading hook is required.

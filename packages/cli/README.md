# @slatesvideo/cli

The `slates` command for the [Slates](https://slates.video) AI video studio. Drive Slates from your terminal, or let Codex or Claude Code shell out to it instead of loading <!-- gen:tool-count -->301<!-- /gen:tool-count --> tool schemas into context.

## Install

```bash
npm i -g @slatesvideo/cli
```

Requires Node.js 18+ and the Slates desktop app ([slates.video](https://slates.video)).

## Commands

| Command | What it does |
|---|---|
| `slates login` | Get a cloud key for work without the app, via magic link (or `--token-stdin` to pipe in a `slates_sk_...` key) |
| `slates logout` | Clear the stored cloud key |
| `slates status` | Show connection state, account, and credit balance |
| `slates mcp` | Detect Codex, Claude and Cursor; print the Codex/Claude Code setup commands or the JSON config; `--write` merges it into Claude Desktop / Cursor configs (with a `.bak` backup) |
| `slates install-skills` | Install the same bundled skills for Claude Code and Codex; `--client claude` or `--client codex` selects one, and `--global` covers every project |
| `slates run <op>` | Invoke any Slates operation by id; `--list` shows all <!-- gen:tool-count -->301<!-- /gen:tool-count -->, `<op> --help` shows one op's flags |
| `slates run <op> --input '<json>'` | Pass a NESTED object (Shot `params`/`refs`, batch updates) — flags cannot express those |
| `slates use <project>` | Set the default project, by id or name, so ops stop needing `--projectId` |
| `slates doctor` | Check every setup precondition and print the fix for each failure |
| `slates completion bash\|zsh\|pwsh` | Shell completion for the operation ids |

## Skills

<!-- gen:skill-count -->68<!-- /gen:skill-count --> agent skills come with a Slates account (the card and the router ship in `@slatesvideo/shared`; `slates install-skills` writes the ones your account opens): <!-- gen:workflow-skill-count -->51<!-- /gen:workflow-skill-count --> workflow recipes (<!-- gen:workflow-skills -->start-here, ad-variants, blocking-to-prompt, business-promo, camera-language, captions, character-identity, chatgpt-images, cinematic-advertisement, cinematic-look, content-policy, cost-discipline, cut-recipes, cuts, dialogue-blocking, direct-response-ad, edit-and-iterate, fight-anime, fight-photoreal, launch-video, layer-brand-captions, layer-kinetic-type, layer-liquid-glass, layer-lower-third, layer-orbit, layer-papercraft, layer-particles, layer-title, layer-ui-launch, layer-whip-chain, layered-effects, matte-transitions, model-selection, motion, movie-maker, music-video, object-wipes, one-prompt-film, previs-blocking, project-organization, restyle-from-blocking, script-craft, shot-variety, signature-points-of-light, storyboard-from-script, style-prompting, transitions, ugc-advertisement, ugc-influencer-ad, vision-feedback-loop, whip-pans<!-- /gen:workflow-skills -->) and <!-- gen:per-model-skill-count -->17<!-- /gen:per-model-skill-count --> per-model prompting guides covering <!-- gen:video-roster -->Seedance 2.0, Seedance 2.5, Seedance 2.6, Seedance 2.6 Flash, Kling 4.5 Preview, Gemini Omni Flash 1.2, HappyWan, Muse Video 2, MAGI-2, MiniMax H3, MiniMax H3 Max, MiniMax H3 Max Turbo<!-- /gen:video-roster -->, <!-- gen:image-roster -->Nano Banana 3, GPT Image 2.6 Flare, GPT Image 2.6 Sunburst, FLUX 3 Image, Seedream 5.5<!-- /gen:image-roster --> and <!-- gen:audio-roster -->Seed Audio 1.5, ElevenLabs Sound Effects v2, Seed TTS 3.0, Inworld Realtime TTS-2<!-- /gen:audio-roster -->.

`slates install-skills` writes each portable `SKILL.md` to `.claude/skills/<skill-name>/` for Claude Code and `.agents/skills/<skill-name>/` for Codex. Both receive identical content. Use `--global` for every project, or `--client claude` / `--client codex` to install for one client. Skills reload automatically; use `/reload-skills` in Claude Code if the root was just created, or restart Codex if its list has not refreshed. The installer preserves other files, including old flat Markdown copies.

## Using `slates run` (agent-driven)

```bash
# List every operation
slates run --list

# Create a project
slates run slates_create_project --name "neon samurai"

# Estimate before generating (the cost-discipline skill makes agents do this)
slates run slates_estimate_generation_cost --model kling-v4.5-1080p-5s

# Generate an image into a project
slates run slates_generate_image --projectId <uuid> --prompt "..." --resolution 1k --aspectRatio 16:9

# Kick off a video in the background, then poll it
slates run slates_generate_video --projectId <uuid> --model seedance-2.5 --prompt "..." --aspectRatio 16:9 --duration 8 --background true --confirm true
slates run slates_get_generation_status --generationId <uuid>

# Assemble + export
slates run slates_add_clip_to_timeline --projectId <uuid> --assetId <uuid>
slates run slates_export_video --projectId <uuid> --outputPath "C:\\Videos\\ad.mp4"
slates run slates_get_export_batch --projectId <uuid> --exportId <uuid> --waitSeconds 45

# Structured output for scripting
slates run slates_get_credit_balance --json
```

> The timeline, export, background-generation, edit-image, and image-reference ops need a Slates desktop on agent API v2 — if an op reports a version error, update Slates (Settings → About → Check for updates) and retry.

Notes for agent use:

- Repeated flags or comma lists become arrays: `--ids a,b,c`.
- `--json` emits `{text, data, images}`. Image entries carry `mimeType` and byte count only, not the binary. Use the MCP server (`@slatesvideo/mcp-server`) when the agent needs to see generated images inline.
- Generation ops gate on missing `aspectRatio`/`resolution` and on cost over <!-- gen:confirm-credits -->17<!-- /gen:confirm-credits --> credits (`confirm=true` required), so a scripted run cannot silently overspend. The exit code says which: **0** done, **1** error, **3** confirm required, **4** clarification required, **5** desktop unreachable, **6** not signed in.

## First-time setup

1. Install and open the Slates desktop app.
2. **Settings → AI tools → enter your email → Email authorization link.** Click the emailed link.
3. `slates status` should now show your account.

While the app is open and signed in, every agent on this computer prices and makes generations on that sign-in: no key to set up, and several agents can share it. `slates login` adds a cloud key for work without the app, such as a single picture with no project.

Credentials live in `~/.slates/agent-connection.json`. No env vars.

## Links

- Website: [slates.video](https://slates.video)
- Source: [github.com/EricDisero/slates-mcp](https://github.com/EricDisero/slates-mcp)
- Issues: [github.com/EricDisero/slates-mcp/issues](https://github.com/EricDisero/slates-mcp/issues)

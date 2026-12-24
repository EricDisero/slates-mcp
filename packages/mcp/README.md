# @slatesvideo/mcp-server

MCP server for the [Slates](https://slates.video) desktop app. Your AI agent (ChatGPT via Codex, Claude, Cursor, or another local MCP client) drives a local video studio: it creates projects, builds characters and boards, generates images and videos, and organizes assets. Files land on disk, and the Slates app updates live as the agent works.

## Requirements

- The Slates desktop app, installed and running. Get it at [slates.video](https://slates.video).
- Node.js 18 or newer.

## ChatGPT via Codex

Use Codex in the ChatGPT desktop app, or the Codex CLI. Keep Slates open on the same computer. In Slates, press **Connect** beside **Codex** in **Settings → AI tools**, or run:

```bash
codex mcp add slates -- npx -y @slatesvideo/mcp-server
```

Restart the ChatGPT app (or Codex) to load the tools, choose **Codex** in its sidebar and ask there. ChatGPT in a web browser or on a phone can't reach Slates. [Full connection guide](https://slates.video/docs/connect-claude).

## Claude Desktop

Add this to your config file:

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

Config file locations:

- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`

Restart Claude Desktop. The Slates tools appear in the tool palette.

## Claude Code

One command:

```bash
claude mcp add slates -s user -- npx -y @slatesvideo/mcp-server
```

Tip: with Codex or Claude Code you can skip the MCP server entirely and use the CLI instead (`npm i -g @slatesvideo/cli`), which keeps the tool schemas out of your context window. See [@slatesvideo/cli](https://www.npmjs.com/package/@slatesvideo/cli).

## Cursor

Add the same entry to `~/.cursor/mcp.json`:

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

## Connecting your account

In the Slates app: **Settings → AI tools → enter your email → Email authorization link**. Click the link in your email. Done. While the app is open and signed in, every agent on this computer prices and makes generations on that sign-in, and several can share it.

To work without the app, `npx @slatesvideo/cli login` saves a cloud key for this computer. A call that names no project uses it.

No environment variables, no API keys to paste into config files.

## What the agent can do

<!-- gen:tool-count -->313<!-- /gen:tool-count --> tools covering the full workspace: project, folder, character, location, look, and board management (create / update / delete), image generation and surgical image editing (<!-- gen:image-roster -->Nano Banana 3, GPT Image 2.6 Flare, GPT Image 2.6 Sunburst, FLUX 3 Image, Seedream 5.5<!-- /gen:image-roster --> — with project-asset reference images), video generation (<!-- gen:video-roster -->Seedance 2.0, Seedance 2.5, Seedance 2.6, Seedance 2.6 Flash, Kling 4.5 Preview, Gemini Omni Flash 1.2, HappyWan, Muse Video 2, MAGI-2, MiniMax H3, MiniMax H3 Max, MiniMax H3 Max Turbo<!-- /gen:video-roster -->), audio generation (<!-- gen:audio-roster -->Seed Audio 1.5, ElevenLabs Sound Effects v2, Seed TTS 3.0, Inworld Realtime TTS-2<!-- /gen:audio-roster -->), lip sync, motion transfer, background generation with status polling, timeline assembly (add / reorder / remove clips), MP4 export and FCP7 XML export for DaVinci Resolve, cost estimation, and credit balance. Bundled prompting/workflow guides are readable at runtime via the `slates_get_prompting_guide` tool — no skill installation needed for MCP-only clients.

Generation tools estimate cost first and ask for confirmation on anything over <!-- gen:confirm-credits -->17<!-- /gen:confirm-credits --> credits, so the agent cannot silently burn credits. Every tool also carries MCP annotations, so a host can auto-approve a read and warn on a delete; the <!-- gen:skill-count -->63<!-- /gen:skill-count --> skills your Slates account opens are exposed as MCP **prompts**, and the manual, the model capability table and the live price list as **resources**.

The timeline, export, background-generation, edit-image, and image-reference tools require a Slates desktop on agent API v2 — if a tool reports a version error, update Slates (Settings → About → Check for updates) and retry.

## Links

- Website: [slates.video](https://slates.video)
- Source: [github.com/EricDisero/slates-mcp](https://github.com/EricDisero/slates-mcp)
- Issues: [github.com/EricDisero/slates-mcp/issues](https://github.com/EricDisero/slates-mcp/issues)

### Context on demand

The server lists every tool, and the list stays the same for the whole connection. Your client
decides how much of it to load: Claude Code and Codex send the model the tool names only and fetch a
tool's full definition when it is needed. `slates_load_tools` with `query` finds a tool by task.
Legacy `--tools=compact` and `--tools=flat` launch flags are accepted; both expose the full fixed list.

`slates_get_prompting_guide` with no topic discovers guides from a brief in `query`, or lists the
catalog without a query. With a topic it returns a short card by default. Use `query` for a section or
cinematic technique ID, `depth: "index"` for headings, or `depth: "full"` for the complete guide.
Both text and structured content include the actual guide body. No extra loading hook is required.

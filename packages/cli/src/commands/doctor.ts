import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  NoSlatesAccountError,
  readConnection,
  CONNECTION_FILE,
  SlatesDesktopClient,
  brainFiles,
  type DesktopHealth,
  refreshLatestVersion,
  compareVersions,
} from '@slatesvideo/shared'
import { EXIT } from '../exit-codes.js'
import { readAccount } from './account.js'
import { skillInstallTargets, inspectSkillInstallation } from './install-skills.js'
import { CODEX_MCP_SETUP, inspectCodexMcpConfig, inspectJsonMcpConfigs } from './mcp-config.js'

// `slates doctor` — every setup precondition, in one command, each failure
// printing its own fix.
//
// The five things that can be wrong were checked in FOUR different places
// (`status`, `setup`, the MCP client detector, and the op layer's own errors),
// so "why isn't this working" meant running three commands and reading a stack
// trace. One command, five checks, and the fix beside each one.

interface Check {
  name: string
  ok: boolean
  detail: string
  fix?: string
}

/** Every capability an op checks with `requireCapability`, and what needs it.
 *  scripts/agent-surface-lockstep-check.mjs (check 11) fails when this list and
 *  the ops' call sites disagree. A third entry marks a token whose ops fall back
 *  without it: what runs instead, so doctor reports it and still passes. */
const REQUIRED_CAPABILITIES: Array<[token: string, what: string, fallback?: string]> = [
  ['shots', 'Shots — the whole shot-list surface'],
  ['background-generation', 'background: true on any generate op'],
  ['image-references', 'reference images on image generation'],
  ['image-models-v3', 'GPT Image at all (five quality tiers)'],
  ['image-models-v4', 'nano-banana-2-1 / flux-3'],
  ['image-models-v5', 'gpt-image-2-6-flare / gpt-image-2-6-sunburst', 'GPT Image 2.5 runs in their place, at the same price, until Slates updates'],
  ['image-models-v6', 'seedream-5-5', 'a call naming no model runs gpt-image-2-6-sunburst, the previous default, until Slates updates'],
  ['image-models-v7', 'nano-banana-3', 'Nano Banana 2.1 runs at the same price through 4K. 8K and explicit backgrounds require an update'],
  ['nb3-studio-v1', 'Nano Banana 3 Studio, including video references and masks'],
  ['audio-models-v2', 'seed-tts-3, seed-audio-1.5, and voice clone status lookup'],
  ['sheet-tool-seedream', 'character sheets and establishing images on seedream-5-5', 'they render on gpt-image-2-6-sunburst, the previous sheet model, until Slates updates'],
  ['edit-image', 'image edits'],
  ['edit-video', 'video edits'],
  ['video-models-v2', 'omni-flash-1-2 / omni-flash-1-2-edit', 'Gemini Omni Flash 1.1 runs in their place up to 10s, at the same price, until Slates updates'],
  ['audio-generation', 'making audio'],
  ['voices', 'the preset voice shelf'],
  ['timeline', 'the timeline'],
  ['timeline-tracks', 'timeline tracks and settings'],
  ['timeline-overlays', 'text and image overlays'],
  ['text-fonts', 'bundled fonts, exact sizes, pictures and lines on text clips'],
  ['timeline-keyframes', 'clip keyframes'],
  ['keys-between-frames', 'keys between frames (a frame such as 110.4)'],
  ['timeline-transitions', 'transitions on cuts'],
  ['timeline-editing', 'trim, roll, ripple, slip, move, split and clip settings'],
  ['clip-look', "a clip's blend, grain and colour"],
  ['audio-effects', 'audio effects and speed ramps'],
  ['eq-bands', "an EQ's bands"],
  ['eq-list', 'an EQ with any number of bands'],
  ['matte-transitions', 'luma fades, track mattes and object wipes'],
  ['sound-precision', 'sound edges to the sample, millisecond crossfades and the sound bitrate'],
  ['transcripts', 'transcribing speech on this machine'],
  ['captions', 'captions'],
  ['transcript-edit', 'correcting a transcript'],
  ['caption-components', 'captions drawn by a caption component'],
  ['caption-html', 'caption layers an agent writes (html)'],
  ['html-clips', 'HTML motion layers and the motion block library'],
  ['export', 'video and XML export'],
  ['ad-variant-export', 'variant batch export, grid, delivery framing and selection'],
  ['google-ads-editor-export', 'paused Search campaign CSV for Google Ads Editor'],
  ['reframe-follow', 'follow face: a clip focus keyed to the face'],
  ['chatgpt-image-generation', 'connected ChatGPT images'],
  ['antigravity-images-v1', 'connected Antigravity Images and its app setting'],
  ['external-image-metadata', 'saving an external image with its generation record'],
  ['selection', 'reading the live selection'],
  ['view', 'the window layout'],
  ['pins', 'pinned references'],
  ['asset-favorite', 'favorites'],
  ['asset-naming', 'naming an upload and renaming an asset'],
  ['asset-export', 'exporting media'],
  ['library', 'the Library'],
  ['templates', 'templates'],
  ['takes', 'moving takes between Shots'],
  ['script', 'the Script page'],
  ['board-quote', 'Shot prices and the board quote'],
  ['board-progress', 'board progress'],
  ['cut-edit', 'editing a cut'],
  ['seedance-drafts', 'finishing draft takes and cuts'],
  ['video-batch', 'Batch video'],
  ['happywan', 'HappyWan video generation'],
  ['seedance-2-6', 'Seedance 2.6, 2.6 Flash and HappyWan at 4K'],
  ['muse-video-2', 'Muse Video 2 generation, edits and continuations'],
  ['kling-4-5', 'Kling 4.5 Preview video generation and 480p draft finish'],
  ['kling-4-5-references', 'reference images on Kling 4.5 Preview'],
  ['recipe-lookup', 'what made an exported ad'],
  ['sheet-tool-seats', 'sheet tools on the default image seat'],
  ['image-variations', 'more than 4 images per call'],
  ['shot-position', 'placing a new Shot at a slot'],
  ['edit-references-all-models', 'references on every image edit model'],
  ['script-documents', 'script documents, sections, suggestions and variations'],
  ['named-cuts', 'named cuts and batch export'],
  ['timeline-markers', 'timeline markers'],
  ['project-relocate', 'moving a project into the current projects folder'],
  ['manual-pictures', "the manual's pictures of each screen"],
  ['ui-pointer', 'pointing at a control in the window'],
  ['composer', 'reading and staging the prompt box'],
  ['reorder', 'reordering folders and pins'],
  ['usage', 'usage'],
  ['app-settings', 'app settings'],
  ['agent-host', "choosing who does Slates Director's thinking"],
  ['agent-host-antigravity', 'putting Slates Director on Antigravity'],
  ['asset-detail', 'reading one asset in full'],
  ['asset-link', 'linking a clip to its picture'],
  ['frame-extract', 'extracting a frame from a clip'],
  ['view-v2', 'showing and opening things in the window'],
  ['layout-presets', 'choosing a layout or the window shape'],
  ['selection-set', 'ticking cards and shots'],
  ['timeline-select', 'selecting timeline clips'],
  ['first-frames', 'using pictures as first frames'],
  ['grid-extract', 'extracting cells from a grid picture'],
  ['frame-preferred-clip', 'choosing the clip a slot uses'],
  ['trim-pieces', 'cutting a clip into pieces'],
  ['shot-from-asset', 'saving a result as a Shot'],
  ['media-folder', 'choosing the folder a generation or upload lands in'],
  ['reference-breakdown', 'breaking a reference ad into shots'],
  ['reference-cancel', 'stopping a reference breakdown'],
  ['product-intake', 'adding products from their pages'],
  ['product-fill', 'filling an item already in the Library from a product page'],
  ['ad-variants', 'ad variants on one shared body'],
  ['variant-grid', 'the variant grid and its export from the segment cache'],
  ['loudness', 'measuring the loudness of a mix'],
  ['spend-limits', 'spend limits for a project and an agent session'],
  ['beat-grid', "a music clip's beat grid and cutting to it"],
  ['subject-mask', 'subject masks on your video clips'],
  ['clip-panels', 'layers behind the subject, 3D panels, lens blur and compartments'],
  ['panel-colour-keys', "keys on a panel's shadow and border colours"],
  ['picture-effects', 'outline, glow, hiding a face, sharpen, colour split, masks that move and the newer blends'],
  ['clip-merge', 'changing one picture setting of a clip and keeping the rest'],
  ['grade-mask-keys', 'keys on grade, LUT strength and mask amounts'],
  ['whip-pans', 'whip pans in your footage and joining shots on them'],
  ['transcript-cut', 'cut by transcript'],
  ['proxies', "a clip's proxy and Make proxies automatically at import"],
  ['export-encoding', 'platform presets, codec, bitrate and frame rate on export'],
  ['audio-suite', 'denoise, Voice tone, auto duck and loudness match'],
  ['clip-grade', 'the grade, LUTs, auto colour, colour keys, shape masks and reverse'],
  ['freeze-frame', 'freeze frame'],
  ['dialogue-cleanup', 'dialogue clean-up'],
  ['punch-in', 'punch in'],
  ['subject-follow', 'reframing to follow a subject mask'],
  ['slide-edit', 'slide edit'],
  ['stabilize', 'stabilize'],
  ['image-upscale', 'picture upscale'],
  ['review-mode', 'Review mode packets and answers'],
  ['view-review', 'turning Review mode on and off'],
  ['meta-winners', 'ad results per recipe, winner marks, More like this and split tests'],
  ['client-ads', 'connected ad accounts and export-linked performance'],
  ['visual-qa', 'Visual QA rounds on a cut'],
  ['join-pictures', 'pictures of the sound at each join of the speech'],
  ['v2v-edits', 'stacked video edits on a clip'],
  ['diagnostics', 'the crash and error report status'],
  ['winning-ads', 'searching winning ads and breaking one down'],
  ['director-packs', 'browsing Director Packs and setting the active pack on a project'],
  ['motion-tracking', 'tracking a point or a plane in a clip and pinning another clip to it'],
  ['track-continues', 'carrying a motion track on through what it never saw'],
  ['pin-stands', 'standing a pinned clip upright'],
  ['adjustment-and-compound', 'adjustment layers over the cut and compound clips'],
  ['motion-effects', 'motion blur and camera shake on a clip'],
  ['pro-audio', 'voice isolation, and the compressor, limiter, de-esser and stereo pan'],
  ['dialogue-leveler', 'leveling the dialogue on a track or a clip'],
  ['audio-presets', 'audio presets, and Auto on a compressor, de-esser or limiter'],
  ['waveform-sync', 'lining up cameras and a recorder by their sound'],
  ['layer-parts', "changing a layer's words, colours, fonts and timing in place"],
  ['blueprints', 'whole edits made from raw footage'],
  ['timeline-checks', 'the timeline checks'],
  ['playback-health', 'playback health'],
  ['clip-anchors', 'clips attached to other clips'],
  ['layered-editing', 'atomic layered timeline apply, exact output-space box placement, and geometry probing'],
  ['retiming-and-headless', 'smooth slow motion, and exports that leave the window alone'],
  ['lane-stills', 'pictures of some tracks on their own, or see-through'],
  ['reorder-linked-sound', 'reordering clips with their linked sound', 'the sound stays behind: put its own track in the same order too'],
  ['export-background', 'a video export that answers as it starts, with its progress to ask for'],
  ['export-stop', 'stopping one video export'],
  ['frame-repair', 'scanning for and repairing dropped or frozen frames'],
  ['previs-3d', 'built-in 3D previs scenes and their baked blocking clips'],
  ['previs-program', 'programmable 3D scenes and camera animation'],
  ['editor-superpowers', 'WYSIWYG frame capture, audio event analysis, timeline checkpoints, editing parity and post-export verification'],
  ['stock-sfx', 'Stock SFX, My SFX and placing a sound by its attack'],
  ['write-up', 'turning the write-up of short prompts on or off'],
  ['look-check', 'one note on how a shot will look, and turning walkthroughs on or off'],
  ['subtitle-files', 'subtitle files'],
  ['spoken-search', 'finding footage by what is said in it'],
  ['sample-project', 'the sample project'],
  ['colour-grade', "colour wheels, curves, camera conversions and reading a shot's colour"],
  ['colour-looks', 'saved looks, matching two shots and saving a look as a LUT'],
  ['clip-copy', "copying clips and pasting one clip's settings on others"],
  ['audio-space', 'reverb and delay'],
  ['audio-mix', "the auto duck's voices and kept settings, and loudness targets"],
  ['shared-effects', 'shared effects'],
  ['shot-orders', 'asking again for a board batch without paying twice', 'after a timeout, look at the running generations and do not send the batch again'],
  ['shots-background', 'background: true when generating saved Shots', 'the call waits until every Shot is made; after a timeout, ask again with the same requestId'],
  ['import-without-copy', 'importing without a second copy'],
  ['audio-tone', 'the gate, saturation and the hum remover'],
  ['audio-bands', 'the multiband compressor'],
  ['audio-pitch', 'changing the pitch of a sound'],
  ['recorder', 'the recorder'],
  ['close-gaps', 'closing gaps'],
  ['export-sound', 'exporting only the sound'],
  ['export-range', 'exporting part of a timeline'],
  ['timeline-import', "opening another editor's timeline"],
  ['find-missing', 'finding moved files'],
  ['repeat-clip', 'repeating a clip'],
  ['stretch-clip', 'stretching a clip to fit'],
  ['movement-presets', 'ready-made movements'],
  ['play-rate', 'playing backward and faster'],
  ['own-shortcuts', 'keyboard shortcuts of your own'],
  ['audio-voices', 'robot, whisper and the other character voices'],
  ['audio-channels', 'finding a sound on one side only and playing it on both'],
  ['saved-voices', 'saved voices'],
  ['effects-copy', 'copying sound effects from one place to others'],
  ['music-fit', 'fitting music to a length'],
  ['remove-range', 'taking a stretch of time out of a timeline'],
  ['first-cut', 'a first cut of raw footage'],
  ['put-back-words', 'bringing back words a cut took out'],
  ['unreached-takes', 'asking about a take Slates cannot reach'],
  ['cover-words', 'covering words with a picture or a video'],
  ['timeline-copy', 'copying a whole timeline'],
  ['timeline-changes', 'what changed since a version'],
]

export async function runDoctor(): Promise<void> {
  const checks: Check[] = []
  const conn = readConnection()

  // 1. The connection file.
  checks.push({
    name: 'Connection file',
    ok: existsSync(CONNECTION_FILE),
    detail: existsSync(CONNECTION_FILE) ? CONNECTION_FILE : `not found at ${CONNECTION_FILE}`,
    fix: 'Open Slates → Settings → AI tools → Email authorization link. To work without the app, run `slates login`.',
  })

  // 2. The account agents here use, asked of the server: the app's sign-in, else the cloud key.
  try {
    const { me, credits, via } = await readAccount()
    checks.push({
      name: 'Slates account',
      ok: true,
      detail: `${me.user.email} · ${me.user.tier} · ${credits.toLocaleString('en-US')} credits · ${via}`,
    })
  } catch (err) {
    checks.push({
      name: 'Slates account',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      // An app too old to be asked is signed in already: its own message names the update.
      fix: err instanceof NoSlatesAccountError && err.appTooOld
        ? 'In Slates: Settings → About → Check for updates. Or authorize this computer in Settings → AI tools with Email authorization link.'
        : 'Open the Slates app and sign in. To work without the app, run `slates login`.',
    })
  }

  // 3. The desktop server: enabled, on a port, and actually answering.
  let health: DesktopHealth | null = null
  if (!conn.desktop.enabled || !conn.desktop.port || !conn.desktop.token) {
    checks.push({
      name: 'Desktop server',
      ok: false,
      detail: conn.desktop.signedOut ? 'closed because Slates is signed out' : 'not enabled in the connection file',
      fix: conn.desktop.signedOut ? 'Open Slates and sign in. The tools come back by themselves.' : 'Open Slates → Settings → AI tools and press Email authorization link (with a Slates API key, turn on Enable local bridge for API-key tools instead). Every workspace op needs this.',
    })
  } else {
    try {
      health = await new SlatesDesktopClient().healthz()
      checks.push({
        name: 'Desktop server',
        ok: true,
        detail: `127.0.0.1:${conn.desktop.port} · v${health.version ?? '?'} · agent API v${health.agentApiVersion ?? 1}`,
      })
    } catch (err) {
      checks.push({
        name: 'Desktop server',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
        fix: 'Open the Slates app. If it IS open, the stored port is stale — in Settings → AI tools, Disconnect and connect again.',
      })
    }
  }

  // 4. Desktop capabilities vs the ops that need them.
  if (health) {
    const have = new Set(health.capabilities ?? [])
    const missing = REQUIRED_CAPABILITIES.filter(([cap, , fallback]) => !have.has(cap) && !fallback)
    const fallingBack = REQUIRED_CAPABILITIES.filter(([cap, , fallback]) => !have.has(cap) && fallback)
    const advisory = fallingBack.map(([cap, what, fallback]) => `${cap} absent (${what}): ${fallback}`).join('; ')
    checks.push({
      name: 'Desktop capabilities',
      ok: missing.length === 0,
      detail:
        (missing.length === 0
          ? `${have.size} capabilities, all the ops need present`
          : `missing: ${missing.map(([cap, what]) => `${cap} (${what})`).join(', ')}`) + (advisory ? `; ${advisory}` : ''),
      fix: 'Update Slates (Settings → About → Check for updates). The ops that need these will refuse until you do.',
    })
  }

  // Native skill files are optional with MCP. Inspect both scopes for each client.
  for (const target of skillInstallTargets('both', process.cwd())) {
    const globalTarget = skillInstallTargets(target.client, homedir())[0]
    const state = inspectSkillInstallation([target.path, globalTarget.path])
    const absent = state.installed === 0
    checks.push({
      name: `Agent skills (${target.client})`,
      ok: absent || (!state.missing.length && !state.stale.length),
      detail: absent
        ? 'not installed; MCP guides remain available'
        : `${state.installed} of ${Object.keys(brainFiles()).length} installed; ${state.missing.length} missing, ${state.stale.length} outdated, ${state.duplicates.length} duplicate names`,
      fix: `Run slates install-skills --client ${target.client}; also add --global if you have a global copy.`,
    })
  }

  // 6. MCP client configs — present is enough; `slates mcp` owns the detail.
  const { files: mcpConfigs, configured: wired } = inspectJsonMcpConfigs()
  const codex = inspectCodexMcpConfig()
  checks.push({
    name: 'MCP client config',
    ok: codex.configured || wired.length > 0,
    detail:
      codex.configured
        ? 'Slates entry found in Codex config (configuration only; connection checked separately)'
        : wired.length > 0
          ? `slates entry found in ${wired.length} of ${mcpConfigs.length} detected JSON config(s)`
          : codex.invalid.length
            ? `Codex config could not be parsed: ${codex.invalid.join(', ')}`
            : `${mcpConfigs.length + codex.files.length} client config(s) detected; no enabled Slates entry found`,
    fix: `For Codex, run ${CODEX_MCP_SETUP}; for Claude Desktop or Cursor, run slates mcp --write. Restart the client.`,
  })

  // ── Package version ──
  const version = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8')
  ) as { version: string }
  const latest = await refreshLatestVersion('@slatesvideo/cli')
  const behind = latest !== null && compareVersions(version.version, latest) < 0
  checks.push({
    name: 'CLI version',
    ok: !behind,
    detail: latest === null
      ? `v${version.version} installed; registry unreachable, could not compare`
      : behind
        ? `v${version.version} installed, v${latest} published`
        : `v${version.version} is the latest`,
    fix: 'Run `npm i -g @slatesvideo/cli@latest`, then `slates install-skills` to refresh skill files.',
  })

  // ── Report ──
  console.log(`slates doctor — CLI v${version.version}\n`)
  for (const c of checks) {
    console.log(`${c.ok ? '  ok  ' : '  ✗   '}${c.name}: ${c.detail}`)
    if (!c.ok && c.fix) console.log(`        → ${c.fix}`)
  }
  const failed = checks.filter((c) => !c.ok)
  console.log(
    failed.length === 0
      ? `\nAll ${checks.length} checks passed.`
      : `\n${failed.length} of ${checks.length} checks failed. Fix them top-down — a later one often depends on an earlier one.`
  )
  if (failed.length > 0) process.exit(EXIT.ERROR)
}

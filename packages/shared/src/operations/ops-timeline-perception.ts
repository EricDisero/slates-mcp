import { resolveAssetRefs } from './asset-refs.js'
import { FRAME_RATE_NAMES, frameRateInput, requireFrameRates } from './frame-rates.js'
import { ok, type Operation, requireProjectIds, UUID_RE } from './op-contract.js'
import { placesOf } from './speech.js'
import { deliveryAspectInput, keyframeEasing } from './timeline-inputs.js'
import { refuseAppliedVoiceSpeed, refuseHeardSpeed } from './voice-speed.js'
import { z } from 'zod/v3'

// ── Agent perception, checkpoints & UI↔Agent editing parity ────
const SUPERPOWERS = 'timeline perception, checkpoints, and editing parity'

export const renderTimelineFrames: Operation<{
  projectId?: string
  timelineId?: string
  frames?: number[]
  timesSec?: number[]
  range?: { from: number; to: number; step?: number }
  around?: { frame: number; before?: number; after?: number; step?: number }
  output?: 'inline' | 'files'
  sheet?: boolean
  aspect?: string
  maxLongSide?: number
  format?: 'jpeg' | 'png'
  lanes?: string[]
  transparent?: boolean
  compareCheckpointId?: string
}> = {
  id: 'slates_render_timeline_frames',
  billable: false,
  description:
    'Render exact composited frames from the live timeline engine (including colour grading, LUTs, subject masks, 3D panels, blend modes, transitions, text, pictures, and motion layers) with automated exposure scope and horizontal black-band/gap detection (`findings`, `blackBands`). Select frames with `frames`, `timesSec`, `range: {from, to, step}`, or `around: {frame, before, after, step}` (up to 16 inline, or up to 240 with `output: "files"`, each at the full size asked for). Set `sheet: true` for a labelled contact sheet. `lanes` draws only the picture tracks named, and `transparent: true` gives PNGs see-through where nothing is drawn (both need lane-stills). Pass `compareCheckpointId` from slates_timeline_checkpoint for side-by-side before/after diffs. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
    frames: z.array(z.number().int().min(0)).min(1).max(240).optional().describe('Timeline frame numbers to render (up to 16 inline, 240 with output:"files").'),
    timesSec: z.array(z.number().min(0)).min(1).max(240).optional().describe('Timeline timestamps in seconds to render.'),
    range: z.object({ from: z.number().int().min(0), to: z.number().int().min(0), step: z.number().int().min(1).optional() }).optional().describe('Render a frame range {from, to, step}.'),
    around: z.object({ frame: z.number().int().min(0), before: z.number().int().min(0).optional(), after: z.number().int().min(0).optional(), step: z.number().int().min(1).optional() }).optional().describe('Render frames around a transition/cut frame.'),
    output: z.enum(['inline', 'files']).optional().describe('inline (default) returns images directly; files writes PNGs under the OS temp folder (slates-agent-frames) and allows up to 240 frames.'),
    sheet: z.boolean().optional().describe('When true, builds a labelled contact sheet of all rendered frames.'),
    aspect: deliveryAspectInput.optional().describe('Optional delivery aspect to preview.'),
    maxLongSide: z.number().int().min(160).max(1920).optional().describe('Longest output edge in pixels (default 960, max 1920).'),
    format: z.enum(['jpeg', 'png']).optional().describe('Image encoding (default jpeg).'),
    lanes: z.array(z.string().min(1)).min(1).optional().describe('Track ids of the only picture tracks to draw, a hidden one too. Not with compareCheckpointId.'),
    transparent: z.boolean().optional().describe('true: PNGs with a see-through background instead of black. Not with compareCheckpointId.'),
    compareCheckpointId: z.string().min(1).optional().describe('Optional checkpointId from slates_timeline_checkpoint for side-by-side before/after diff.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    if (input.lanes || input.transparent) await ctx.desktop().requireCapability('lane-stills', 'pictures of some tracks on their own, or see-through')
    const r = await ctx.desktop().post<{
      timelineId: string
      fps: number
      width: number
      height: number
      renderer: 'engine' | 'fallback'
      output?: 'inline' | 'files'
      dir?: string
      contactSheetPath?: string
      contactSheetData?: string
      findings?: Array<{ frame: number; kind: string; detail: string }>
      frames: Array<{
        frame: number
        sec: number
        width: number
        height: number
        mimeType: string
        data?: string
        filePath?: string
        scope: { meanLuma: number; p98Luma: number; highlightClipPct: number; shadowCrushPct: number }
        maxBlackBandPx?: number
        comparison?: { checkpointId: string; checkpointFrame?: number; meanPixelDiff?: number; sideBySideData?: string; sideBySidePath?: string; mimeType: string }
      }>
      warnings?: string[]
    }>('/agent/timeline/render-frames', input)
    const images: Array<{ data: string; mimeType: string }> = []
    // What each picture is, in the order they are sent: nothing on the pictures says so.
    const shown: string[] = []
    const show = (data: string, mimeType: string, what: string): void => { shown.push(`${images.push({ data, mimeType })} ${what}`) }
    if (r.contactSheetData) show(r.contactSheetData, 'image/png', 'contact sheet')
    const metaFrames = (r.frames ?? []).map((f) => {
      if (f.data) show(f.data, f.mimeType, `f${f.frame}${f.comparison ? ' now' : ''}`)
      if (f.comparison?.sideBySideData) show(f.comparison.sideBySideData, f.comparison.mimeType, `f${f.frame}, checkpoint left, now right`)
      return {
        frame: f.frame,
        sec: f.sec,
        width: f.width,
        height: f.height,
        ...(f.filePath ? { filePath: f.filePath } : {}),
        scope: f.scope,
        ...(f.maxBlackBandPx !== undefined ? { maxBlackBandPx: f.maxBlackBandPx } : {}),
        ...(f.comparison ? { comparison: { checkpointId: f.comparison.checkpointId, checkpointFrame: f.comparison.checkpointFrame, meanPixelDiff: f.comparison.meanPixelDiff, ...(f.comparison.sideBySidePath ? { sideBySidePath: f.comparison.sideBySidePath } : {}) } } : {}),
      }
    })
    const data = {
      timelineId: r.timelineId,
      fps: r.fps,
      width: r.width,
      height: r.height,
      renderer: r.renderer,
      ...(r.dir ? { dir: r.dir } : {}),
      ...(r.contactSheetPath ? { contactSheetPath: r.contactSheetPath } : {}),
      ...(r.findings?.length ? { findings: r.findings } : {}),
      ...(r.warnings?.length ? { warnings: r.warnings } : {}),
      frames: metaFrames,
    }
    return {
      text: `${JSON.stringify(data)}\n\nRendered ${metaFrames.length} frame(s) via ${r.renderer}: ${metaFrames.map((f) => `f${f.frame} (${f.sec}s)`).join(', ')}.${r.findings?.length ? ` Findings: ${r.findings.length} black-band issue(s).` : ''}${shown.length ? ` Pictures, in order: ${shown.join('; ')}.` : ''}`,
      images,
      data,
    }
  },
}

/** Slates measures Reels and Stories by Meta's rule for ads, the stricter one. */
const META_AD_AREA = "The safe area here is Meta's rule for ads, whose text and button cover the bottom. A post that is not an ad covers less: do not move a title for it alone."

const BLUEPRINTS = 'whole edits made from raw footage'

const LAYERED_EDITING = 'atomic layered timeline apply, exact output-space box placement, and geometry probing'

const boxSides = { x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive(), unit: z.enum(['px', 'frac']).optional() }

const boxInput = z.object({
  ...boxSides,
  fit: z.enum(['cover', 'contain']).optional(),
  focusX: z.number().min(0).max(1).optional(),
  focusY: z.number().min(0).max(1).optional(),
  zoom: z.number().positive().optional(),
  clipBox: z.object(boxSides).strict().optional(),
}).strict()

const boxKeyInput = boxInput.extend({ frame: z.number().min(0), timelineFrame: z.boolean().optional(), easing: keyframeEasing.optional() }).strict()

/** The same object as a field beside it, held to the same shape: its fields are not listed a second time, which every session would load. */
const asAbove = <T extends z.ZodTypeAny>(shape: T): z.ZodType<z.infer<T>> => z.record(z.unknown()).superRefine((value, ctx) => {
  for (const issue of shape.safeParse(value).error?.issues ?? []) ctx.addIssue(issue)
}) as unknown as z.ZodType<z.infer<T>>

const boxWords = 'Where the picture goes in the finished frame: x and y are its left and top, unit px, or frac for 0 to 1 of the frame (told from the numbers when left out). fit cover (default) fills the box and crops, contain shows the whole picture; focusX and focusY, 0 to 1, choose what a crop keeps; clipBox cuts the picture to a second box.'

const boxKeysWords = "The box moving: the same fields with frame, counted from the clip's start (timelineFrame: true counts on the timeline), and easing to the next key (linear, ease, ease-in, ease-out, ease-in-out, hold or { cubicBezier: [x1, y1, x2, y2] })."

const APPLY_CLIP_WORDS = 'What it shows: assetId (a code or id) for a video or sound; on an overlay track a picture is { kind: "image", assetId }, a graphic { html, variables }, a title { kind: "text", overlay: { text, style, x, y, size, color } }. ' +
  'When: startFrame or startSec (default 0), then durationSec, durationFrames, or endFrame, which is a place on the timeline after the start. Which part of the file: sourceInSec, sourceOutSec, or sourceInFrame, sourceOutFrame in its own frames. ' +
  'Also speed, reversed, volume, muted, opacity, scale, positionX, positionY, fadeInFrames, fadeOutFrames, audioFadeInFrames, audioFadeOutFrames, box and boxKeys as slates_fit_box has them, keyframes { property: [{ frame, value, easing }] }, look, reframes, ref, attachTo. Any other field is refused.'

export const applyTimeline: Operation<{
  projectId?: string
  timelineId?: string
  name?: string
  mode?: 'replace' | 'merge'
  dryRun?: boolean
  allowHtmlErrors?: boolean
  setDefault?: boolean
  settings?: { width?: number; height?: number; frameRate?: number }
  tracks?: Array<{
    ref?: string
    type: 'video' | 'overlay' | 'audio'
    name: string
    muted?: boolean
    locked?: boolean
    volume?: number
    clips?: Array<Record<string, unknown>>
  }>
  blueprint?: { id: string; footage: Record<string, unknown>; words: Record<string, unknown>; accent?: string }
}> = {
  id: 'slates_apply_timeline',
  billable: false,
  description:
    'Atomically build or replace a complete multi-track layered timeline in ONE transaction and ONE live window refresh (auto-checkpoints before replace). Supports video, overlay (image/html/text), and audio tracks; every clip requires explicit duration (`endFrame`, `durationFrames`, or `durationSec`) and accepts exact output-space `box` / `boxKeys` (`{x, y, width, height, unit, fit, focusX, focusY, zoom, clipBox}`), keyframes, looks, fades, speeds, and HTML compositions (lint-checked before writing; errors fail unless `allowHtmlErrors: true`). `attachTo` on a clip names the `ref` of another to stay with through later edits. Or send `blueprint` in place of `tracks` to make a whole finished edit from raw footage (slates_list_blueprints). Use `dryRun: true` to validate without writing; with a blueprint it returns the tracks, to change and send yourself. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe('Existing timeline ID to replace or merge into.'),
    name: z.string().min(1).optional().describe('Timeline name (finds existing by name or creates new).'),
    mode: z.enum(['replace', 'merge']).optional().describe('replace (default) replaces all tracks after saving a checkpoint and keeps the markers (markersKept in the answer); merge prepends picture tracks above existing tracks and appends audio tracks.'),
    dryRun: z.boolean().optional().describe('Validate specs and HTML compositions without writing.'),
    allowHtmlErrors: z.boolean().optional().describe('When true, write HTML clips even if lint reports errors (default false: errors reject).'),
    setDefault: z.boolean().optional().describe('Make this the project default timeline.'),
    settings: z.object({ width: z.number().int().min(64).optional(), height: z.number().int().min(64).optional(), frameRate: frameRateInput.optional().describe(FRAME_RATE_NAMES) }).optional(),
    tracks: z.array(z.object({
      ref: z.string().optional(),
      type: z.enum(['video', 'overlay', 'audio']),
      name: z.string().min(1),
      muted: z.boolean().optional(),
      locked: z.boolean().optional(),
      volume: z.number().min(0).max(2).optional(),
      clips: z.array(z.record(z.unknown())).optional().describe(APPLY_CLIP_WORDS),
    })).min(1).optional().describe('Ordered tracks (index 0 = topmost on screen), each with {type, name, clips:[...]}. This or blueprint.'),
    blueprint: z.object({
      id: z.string().min(1),
      footage: z.record(z.unknown()).describe('Each slot: a list of asset ids, or {assetId, inSec, outSec, atSec, focusX, focusY}. inSec and outSec trim the file; atSec is seconds into the cut; focusX and focusY (0 to 1) keep a face in a crop.'),
      words: z.record(z.unknown()).describe('The words it puts on screen. A list entry may be {text, atSec} where the blueprint says timed.'),
      accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('Brand colour, #rrggbb.'),
    }).strict().optional().describe('A whole edit from slates_list_blueprints, in place of tracks.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layered-editing', LAYERED_EDITING)
    await requireFrameRates(ctx.desktop(), input.settings?.frameRate)
    if (!input.tracks === !input.blueprint) throw new Error('Send tracks, or a blueprint from slates_list_blueprints: one of them.')
    if (input.blueprint || input.tracks?.some((t) => t.clips?.some((c) => c.attachTo !== undefined))) await ctx.desktop().requireCapability('blueprints', BLUEPRINTS)
    const codes = (input.tracks ?? []).flatMap((t) => (t.clips ?? []).flatMap((c) => (typeof c.assetId === 'string' && c.assetId && !UUID_RE.test(c.assetId) ? [c.assetId] : [])))
    if (codes.length) {
      const refs = await resolveAssetRefs(ctx, input.projectId, codes)
      const tracks = input.tracks!.map((t) => ({ ...t, clips: t.clips?.map((c) => (codes.includes(c.assetId as string) ? { ...c, assetId: refs.id(c.assetId as string) } : c)) }))
      input = { ...input, tracks }
    }
    await refuseAppliedVoiceSpeed(ctx.desktop(), input)
    return ok(await ctx.desktop().post('/agent/timeline/apply', input))
  },
}

export const listBlueprints: Operation<Record<string, never>> = {
  id: 'slates_list_blueprints',
  billable: false,
  description:
    'List the whole edits Slates can make from raw footage in one call: a split-screen property showcase for real estate, a direct-response ad, a software or SaaS launch film, and a founder or talking-head reel. Each says what footage and words it takes. Look here first when someone hands over footage and wants a finished video; then call slates_apply_timeline with `blueprint`. Writes nothing. Free.',
  input: z.object({}).strict(),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('blueprints', BLUEPRINTS)
    return ok(await ctx.desktop().get('/agent/blueprints'))
  },
}

export const fitBox: Operation<{
  projectId?: string
  timelineId?: string
  clipId?: string
  box?: z.infer<typeof boxInput>
  boxKeys?: z.infer<typeof boxKeyInput>[]
  items?: Array<{ clipId: string; box?: z.infer<typeof boxInput>; boxKeys?: z.infer<typeof boxKeyInput>[] }>
}> = {
  id: 'slates_fit_box',
  billable: false,
  description:
    'Place one or more timeline clips into exact output-space rectangles (split-screen panes, picture-in-picture, animated windows) using `frameLeft..frameBottom` + cover/contain `scale` and `position` in one transaction. Pass `{clipId, box | boxKeys}` or `items: [...]`. Free.',
  input: z.object({
    projectId: z.string().uuid().optional(),
    timelineId: z.string().min(1).optional(),
    clipId: z.string().uuid().optional(),
    box: boxInput.optional().describe(boxWords),
    boxKeys: z.array(asAbove(boxKeyInput)).optional().describe(boxKeysWords),
    items: z.array(z.object({ clipId: z.string().uuid(), box: asAbove(boxInput).optional(), boxKeys: z.array(asAbove(boxKeyInput)).optional() }).strict()).min(1).optional().describe('Several clips at once, each with its own box or boxKeys, as those fields are above.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layered-editing', LAYERED_EDITING)
    if (!input.items && !input.clipId) throw new Error('Name the clip: clipId with box or boxKeys, or items.')
    if ((input.items ?? [input]).some((item) => !item.box && !item.boxKeys?.length)) throw new Error('Each clip needs a box { x, y, width, height } or boxKeys.')
    return ok(await ctx.desktop().post('/agent/timeline/fit-box', input))
  },
}

const TIMELINE_CHECKS = ['contrast', 'safe-area', 'occlusion', 'audio', 'pacing'] as const

const TIMELINE_PLATFORMS = ['tiktok', 'reels', 'meta-feed', 'stories', 'shorts', 'youtube'] as const

export const probeTimeline: Operation<{
  projectId?: string
  timelineId?: string
  frames?: number[]
  timesSec?: number[]
  range?: { from: number; to: number; step?: number }
  checks?: 'all' | Array<(typeof TIMELINE_CHECKS)[number]>
  platform?: (typeof TIMELINE_PLATFORMS)[number]
}> = {
  id: 'slates_probe_timeline',
  billable: false,
  description:
    'Zero-GPU instant geometry probe of a timeline: returns exact per-layer output pixel rects `{left, top, right, bottom, width, height}`, source rects, opacity, sourceSeconds, and automated `uncoveredVertical` gap findings across up to 256 frames. With `checks`, also the faults in the whole cut before anyone renders it: text too faint to read, text off the frame or under the buttons a platform draws, text hidden behind another layer, sound that clips, vanishes or clicks, and shots too short to see or text too quick to read. Each finding says what, where and how to fix it; `unknown` means it could not tell (it never looks inside a graphic or a compound clip), so look at that frame. Use before or alongside `slates_render_timeline_frames` to verify pixel-exact pane alignment. Free.',
  input: z.object({
    projectId: z.string().uuid().optional(),
    timelineId: z.string().min(1).optional(),
    frames: z.array(z.number().int().min(0)).min(1).max(256).optional(),
    timesSec: z.array(z.number().min(0)).min(1).max(256).optional(),
    range: z.object({ from: z.number().int().min(0), to: z.number().int().min(0), step: z.number().int().min(1).optional() }).optional(),
    checks: z.union([z.literal('all'), z.array(z.enum(TIMELINE_CHECKS)).min(1)]).optional().describe('Which faults to look for; "all" for every one.'),
    platform: z.enum(TIMELINE_PLATFORMS).optional().describe('Where the cut will be posted, for what its own interface covers.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layered-editing', LAYERED_EDITING)
    if (input.checks !== undefined) await ctx.desktop().requireCapability('timeline-checks', 'the timeline checks')
    const r = await ctx.desktop().post<Record<string, unknown>>('/agent/timeline/probe', input)
    return ok(input.checks !== undefined && (input.platform === 'reels' || input.platform === 'stories') ? { ...r, platformNote: META_AD_AREA } : r)
  },
}

export const getPlaybackHealth: Operation<{ limit?: number }> = {
  id: 'slates_get_playback_health',
  billable: false,
  description:
    'What went wrong while the preview played in the open Slates window: dropped frames, a blank or frozen picture, slow decoding, sound drifting from the picture or dropping out, and a lost graphics card. Use it when someone says playback stutters, freezes, goes black or loses sync. It holds what happened since Slates opened, stays on this machine, and says nothing about an exported file. Writes nothing. Free.',
  input: z.object({ limit: z.number().int().min(1).max(256).optional().describe('How many of the latest faults to list.') }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('playback-health', 'playback health')
    return ok(await ctx.desktop().get('/agent/playback/health', input))
  },
}

export const reloadWindow: Operation<{
  projectId?: string
  scope?: string
  resetHistoryOf?: string
}> = {
  id: 'slates_reload_window',
  billable: false,
  description:
    'Broadcast a live refresh event to the open Slates desktop window (defaults to scope "timeline") so external changes appear immediately without restarting Slates. Free.',
  input: z.object({
    projectId: z.string().uuid().optional(),
    scope: z.string().optional(),
    resetHistoryOf: z.string().optional(),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layered-editing', LAYERED_EDITING)
    return ok(await ctx.desktop().post('/agent/reload', input))
  },
}

export const getAudioAnalysis: Operation<{
  projectId?: string
  timelineId?: string
  trackId?: string
  clipId?: string
  assetId?: string
  fromSec?: number
  toSec?: number
  binsPerSec?: number
  silenceThresholdDb?: number
  minSilenceSec?: number
  minOnsetGapSec?: number
  maxTransients?: number
}> = {
  id: 'slates_get_audio_analysis',
  billable: false,
  description:
    'Analyze audio energy and events for a clip, asset, track, or full timeline mix: returns peak and RMS dBFS envelopes, audio-energy quiet spans (loudness alone, for music, effects and ambience: a quiet word ending reads as silence, so never cut speech by them; use the word times of slates_get_asset_transcript), and transient/impact onset timestamps (with timeline frame numbers) for snapping cuts, zoom punch-ins, speed ramps, flashes, and SFX hits. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Analyze this timeline's mix (defaults to the project's default timeline when clipId/assetId are omitted)."),
    trackId: z.string().min(1).optional().describe('Solo and analyze one track of the timeline.'),
    clipId: z.string().min(1).optional().describe('Analyze the part of its file one clip plays; each hit carries the timeline frame it is heard on.'),
    assetId: z.string().min(1).optional().describe('Analyze one library/project asset directly (id or badge code).'),
    fromSec: z.number().min(0).optional().describe('Start time in seconds (default 0): on the timeline, or in the source file with clipId or assetId.'),
    toSec: z.number().min(0).optional().describe('Optional end time in seconds, after fromSec.'),
    binsPerSec: z.number().int().min(1).max(100).optional().describe('Envelope bins per second (default 10). Lowered to keep at most 1,200 bins; the answer gives the rate used.'),
    silenceThresholdDb: z.number().min(-90).max(-5).optional().describe('Silence threshold in dBFS (default -40).'),
    minSilenceSec: z.number().min(0.05).max(30).optional().describe('Minimum silence span duration in seconds (default 0.35).'),
    minOnsetGapSec: z.number().min(0.04).max(5).optional().describe('Minimum gap between transient peaks in seconds (default 0.15).'),
    maxTransients: z.number().int().min(1).max(250).optional().describe('Maximum transient timestamps returned (default 60).'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    let body = { ...input }
    if (input.assetId) {
      const resolved = await resolveAssetRefs(ctx, input.projectId, [input.assetId])
      body = { ...body, assetId: resolved.id(input.assetId) }
    }
    return ok(await ctx.desktop().post('/agent/timeline/audio-analysis', body))
  },
}

export const timelineCheckpoint: Operation<{ projectId?: string; timelineId?: string; label?: string }> = {
  id: 'slates_timeline_checkpoint',
  billable: false,
  description:
    'Save an immutable snapshot of a timeline (settings, tracks, clips, keyframes, transitions, and markers) before making bold or experimental edits. It stays after Slates closes and the person sees it in Versions, so label it in words they would know ("Before the faster middle"). Slates saves one by itself before your first change. The ones you save stay (up to 200); of those Slates saves by itself, the newest 40, then the last of each hour, and after two days of each day. Use the returned checkpointId with slates_timeline_restore to roll back atomically or with slates_render_timeline_frames compareCheckpointId to inspect before/after diffs. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
    label: z.string().max(120).optional().describe('Optional human-readable label for this checkpoint.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().post('/agent/timeline/checkpoint', input))
  },
}

export const listTimelineCheckpoints: Operation<{ projectId?: string; timelineId?: string }> = {
  id: 'slates_list_timeline_checkpoints',
  billable: false,
  description:
    'List a timeline\'s versions, newest first: yours, the ones the person named, and the ones Slates kept as they worked. Go back to one with slates_timeline_restore, or see what changed since with slates_timeline_changes. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().get('/agent/timeline/checkpoints', input))
  },
}

export const timelineRestore: Operation<{ projectId?: string; checkpointId: string }> = {
  id: 'slates_timeline_restore',
  billable: false,
  description:
    'Atomically restore a timeline to a previously saved checkpointId (from slates_timeline_checkpoint), reverting tracks, clips, keyframes, transitions, markers, and timeline settings in one transaction while preserving original IDs. To undo one change and keep the rest, use slates_timeline_put_back. The cut it replaces is saved first: restore the returned beforeRestoreCheckpointId to undo it. The timeline\'s own Undo history is cleared. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    checkpointId: z.string().min(1).describe('Checkpoint ID returned by slates_timeline_checkpoint or slates_list_timeline_checkpoints.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().post('/agent/timeline/restore', input))
  },
}

const TIMELINE_CHANGES = 'what changed since a version'

export const timelineChanges: Operation<{ projectId?: string; checkpointId: string }> = {
  id: 'slates_timeline_changes',
  billable: false,
  description:
    'List what changed on a timeline since a checkpoint, one line per change: shots taken out or added, trims, moves, takes, words, colour, sound, transitions, track effects. Later clips that only moved along are not listed. Read it after your own edits to check them and to tell the user what you did in their words; slates_timeline_put_back undoes any one line. alsoChanged is what only going back to the whole checkpoint undoes. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    checkpointId: z.string().min(1).describe('From slates_timeline_checkpoint or slates_list_timeline_checkpoints.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('timeline-changes', TIMELINE_CHANGES)
    return ok(await ctx.desktop().get('/agent/timeline/changes', input))
  },
}

export const timelinePutBack: Operation<{ projectId?: string; checkpointId: string; changeId: string }> = {
  id: 'slates_timeline_put_back',
  billable: false,
  description:
    'Undo one change since a checkpoint and keep every other edit: a shot returns to its place and the timeline opens to make room, a trim returns, a setting returns. Use it when the user likes the new version apart from one thing. It refuses, in words, when something else is in that place now. Returns what it put back and left, how many changes remain. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    checkpointId: z.string().min(1).describe('The checkpoint slates_timeline_changes was read against.'),
    changeId: z.string().min(1).describe('The line to undo, from slates_timeline_changes.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('timeline-changes', TIMELINE_CHANGES)
    return ok(await ctx.desktop().post('/agent/timeline/put-back', input))
  },
}

export const muteClips: Operation<{ projectId?: string; clipIds: string[]; muted: boolean }> = {
  id: 'slates_mute_clips',
  billable: false,
  description:
    'Mute or unmute one or more audio-bearing clips on a timeline without muting their track. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    clipIds: z.array(z.string().min(1)).min(1).describe('Clip IDs to mute or unmute.'),
    muted: z.boolean().describe('True to mute, false to unmute.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    if (!input.muted) await refuseHeardSpeed(ctx.desktop(), { projectId: input.projectId, clipIds: input.clipIds, change: { muted: false } })
    return ok(await ctx.desktop().post('/agent/timeline/mute-clips', input))
  },
}

export const linkClips: Operation<{ projectId?: string; clipIds: string[]; link: boolean }> = {
  id: 'slates_link_clips',
  billable: false,
  description:
    'Link clips so they move and trim together (e.g. a video clip and its split audio), or unlink them so each moves independently. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    clipIds: z.array(z.string().min(1)).min(1).describe('Clip IDs to link (at least 2 when link=true) or unlink.'),
    link: z.boolean().describe('True to link together, false to unlink.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().post('/agent/timeline/link-clips', input))
  },
}

export const attachClips: Operation<{ projectId: string; clipIds: string[]; parentClipId: string | null }> = {
  id: 'slates_attach_clips',
  billable: false,
  description:
    'Attach graphics, captions, lower thirds, callouts, cutaways or sound effects to the clip they belong to, such as the person talking, so each stays on its own word or moment when that clip is split, trimmed, moved, slipped, retimed or cut by transcript. Attach them before you recut a take. Pass `parentClipId: null` to let them go; they stay where they are. Undoable. Free.',
  input: z.object({
    projectId: z.string().uuid(),
    clipIds: z.array(z.string().min(1)).min(1).describe('The clips to attach, or let go.'),
    parentClipId: z.string().min(1).nullable().describe('The clip they stay with, on the same timeline; null to let them go.'),
  }).strict(),
  async run({ projectId, clipIds, parentClipId }, ctx) {
    await ctx.desktop().requireCapability('clip-anchors', 'clips attached to other clips')
    return ok(parentClipId === null
      ? await ctx.desktop().post('/agent/timeline/detach-clips', { projectId, clipIds })
      : await ctx.desktop().post('/agent/timeline/attach-clips', { projectId, clipIds, parentClipId }))
  },
}

export const rippleToFrame: Operation<{
  projectId?: string
  timelineId?: string
  frame?: number
  sec?: number
  side: 'start' | 'end'
  trackIds?: string[]
  anchorId?: string
  linked?: boolean
}> = {
  id: 'slates_ripple_to_frame',
  billable: false,
  description:
    'Ripple-trim the start or end of the clip under a frame (playhead) and close the gap across all unlocked tracks (or named trackIds) in sync, matching the editor Q/W ripple-to-playhead action. Pass frame or sec. Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
    frame: z.number().int().min(0).optional().describe('Timeline frame number (or pass sec).'),
    sec: z.number().min(0).optional().describe('Timeline timestamp in seconds (or pass frame).'),
    side: z.enum(['start', 'end']).describe('start removes before the frame; end removes after the frame.'),
    trackIds: z.array(z.string().min(1)).optional().describe('Limit ripple to these track IDs; omit for all unlocked tracks.'),
    anchorId: z.string().min(1).optional().describe('Explicit anchor clip ID under the frame.'),
    linked: z.boolean().optional().describe('Include linked clips on other tracks (default true).'),
  }).strict().refine((d) => d.frame !== undefined || d.sec !== undefined, { message: 'Pass frame or sec' }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().post('/agent/timeline/ripple-to-frame', input))
  },
}

const removeTimelineInput = z.object({
  projectId: z.string().uuid().optional().describe('Defaults to the open project. Required with ripple.'),
  timelineId: z.string().min(1).optional().describe('For time ranges. Defaults to the project timeline.'),
  clipId: z.string().uuid().optional().describe('Remove this one clip and leave its gap.'),
  ripple: z.boolean().optional().describe('With clipId: remove it and its linked clips, and move later clips left. Needs projectId.'),
  startFrame: z.number().int().min(0).optional().describe('Where the time to remove starts, in frames. Or use startSec.'),
  startSec: z.number().min(0).optional().describe('Where the time to remove starts, in seconds. Or use startFrame.'),
  endFrame: z.number().int().min(1).optional().describe('First frame that stays. Or use endSec.'),
  endSec: z.number().positive().optional().describe('Where the time to remove ends, in seconds. Or use endFrame.'),
  trackIds: z.array(z.string().min(1)).min(1).optional().describe('For start and end: take it from these tracks. Default: every unlocked track.'),
  ranges: z.array(z.object({
    trackId: z.string().min(1),
    startFrame: z.number().int().min(0),
    endFrame: z.number().int().min(1),
  }).strict()).min(1).optional().describe('Track spans to clear. Later clips stay at their times.'),
  among: z.array(z.string().min(1)).optional().describe('With ranges: allow only these clip IDs to be cut.'),
  linked: z.boolean().optional().describe('With ranges: also clear covered linked sound. Default true.'),
}).strict().superRefine((input, issues) => {
  const { clipId, ripple, timelineId, startFrame, startSec, endFrame, endSec, trackIds, ranges, among, linked } = input
  const hasBounds = [startFrame, startSec, endFrame, endSec, trackIds].some(value => value !== undefined)
  const hasSpanOptions = among !== undefined || linked !== undefined
  const refuse = (message: string) => issues.addIssue({ code: 'custom', message })
  if (clipId !== undefined) {
    if (hasBounds || ranges || hasSpanOptions || timelineId !== undefined) refuse('Give clipId with optional ripple, or a time range, whichever you want to remove.')
    return
  }
  if (ripple !== undefined) refuse('ripple goes with clipId.')
  if (ranges) {
    if (hasBounds) refuse('Give ranges to clear track spans, or a single start and end to close the gap.')
    return
  }
  if (hasSpanOptions) refuse('among and linked go with ranges.')
  if ((startFrame === undefined) === (startSec === undefined)) refuse('Pass exactly one of startFrame or startSec')
  if ((endFrame === undefined) === (endSec === undefined)) refuse('Pass exactly one of endFrame or endSec')
})

export const removeTimelineClips: Operation<z.infer<typeof removeTimelineInput>> = {
  id: 'slates_remove_timeline_clips',
  billable: false,
  description: 'Delete a clip or cut out a time range, with an option to close the gap. Source files stay in the project. Give clipId to leave a gap (black on video, or no overlay). Set ripple: true with projectId to close it; its linked sound or picture then goes too. Text and image overlays keep their times. Give a start and end to cut out that time and close the gap across unlocked tracks, keeping picture, sound and captions in sync in one undo step. Give ranges to clear separate spans on named tracks and leave room for inserts in one edit. Use slates_cut_by_transcript to take out words.',
  input: removeTimelineInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    if (input.clipId !== undefined) {
      await desktop.requireCapability('timeline', 'timeline editing')
      if (input.ripple) {
        await desktop.requireCapability('timeline-editing', 'ripple delete')
        if (!input.projectId) throw new Error('ripple needs projectId.')
      }
      if (input.projectId) {
        const places = await placesOf(desktop, input.projectId, [input.clipId])
        requireProjectIds(input.projectId, 'clip', [input.clipId], places.map(({ clip, timeline }) => ({ id: clip.id, projectId: timeline.projectId })))
      }
      return ok(await desktop.post('/agent/timeline/remove-clip', input))
    }
    if (input.ranges) {
      await desktop.requireCapability('editor-superpowers', SUPERPOWERS)
      return ok(await desktop.post('/agent/timeline/overwrite-range', input))
    }
    await desktop.requireCapability('remove-range', 'taking a stretch of time out of a timeline')
    return ok(await desktop.post('/agent/timeline/remove-range', input))
  },
}

export const placeObjectWipe: Operation<{
  projectId?: string
  fromClipId: string
  toClipId: string
  maskId: string
  sourceFirst: number
}> = {
  id: 'slates_place_object_wipe',
  billable: false,
  description:
    'Place a detected subject-crossing object wipe transition on a cut (fromClipId → toClipId), automatically performing the candidate roll/ripple trim onto the crossing and adding the object wipe transition in one atomic step. Discover candidates first with slates_get_timeline (objectWipes: true). Free.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    fromClipId: z.string().min(1).describe('Outgoing clip ID at the cut.'),
    toClipId: z.string().min(1).describe('Incoming clip ID at the cut.'),
    maskId: z.string().min(1).describe('Subject mask ID from the object-wipe candidate.'),
    sourceFirst: z.number().int().min(0).describe('Starting source frame of the crossing from the object-wipe candidate.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().post('/agent/timeline/place-object-wipe', input))
  },
}

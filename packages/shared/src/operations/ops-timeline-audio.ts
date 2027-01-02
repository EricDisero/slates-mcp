import { resolveAssetRefs } from './asset-refs.js'
import { ok, okWith, type Operation, requireActionFields } from './op-contract.js'
import { asksSoundEdges, ATTACK_ALIGN_MODES, type AttackAlign, attackAlignInput, attackAlignOf, AUDIO_TONE, CHARACTER_VOICES, loudnessTargetInput, PRO_AUDIO, requireLoudnessTarget, requireNamedCut, requireSoundPrecision, SOUND_EDGE_FIELDS, SOUND_SIDES, type SoundEdges, soundEdgesInput, type TimelineView } from './timeline-inputs.js'
import { z } from 'zod/v3'

const duckTargetInput = {
  trackId: z.string().min(1).optional().describe('The music track. Or clipId.'),
  clipId: z.string().uuid().optional().describe('One clip. Or trackId.'),
}

const ONE_TRACK_OR_CLIP = 'Name trackId (a track) or clipId (one clip), not both.'

const oneTrackOrClip = (d: { trackId?: string; clipId?: string }): boolean => (d.trackId === undefined) !== (d.clipId === undefined)

const AUTO_DUCK_SETTINGS = "the auto duck's voices and kept settings"

export const getAutoDuck: Operation<{ projectId: string; trackId?: string; clipId?: string }> = {
  id: 'slates_get_auto_duck',
  billable: false,
  description:
    "Check whether the music still dips under the speech: read the auto duck on a track or clip without changing it. duck is null when there is none, else its settings, dips (how many), `lanes` (the tracks that set it off), changedByHand (the dips a person changed) and outOfDate. outOfDate: true means the speech has moved since the dip was written: run slates_auto_duck with only the track or clip to bring it back in line. Check it before an export if you moved any voice clip. Free.",
  input: z.object({ projectId: z.string().uuid(), ...duckTargetInput }).strict().refine(oneTrackOrClip, ONE_TRACK_OR_CLIP),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('audio-mix', AUTO_DUCK_SETTINGS)
    return ok(await ctx.desktop().get('/agent/timeline/auto-duck', input))
  },
}

export const autoDuck: Operation<{
  projectId: string; trackId?: string; clipId?: string; duckDb?: number; attackSec?: number; releaseSec?: number
  holdSec?: number; bridgeSec?: number; triggerTrackIds?: string[] | null; fresh?: boolean; off?: boolean
}> = {
  id: 'slates_auto_duck',
  billable: false,
  description:
    "First read slates_get_prompting_guide (topic: slates-cuts). Dip music under speech, as the track's Auto duck does: a music track (trackId) or one clip (clipId) drops by duckDb wherever another track speaks, read from the transcripts (a clip with no transcript counts as speech for its whole sound). attackSec and releaseSec shape the dip, holdSec keeps it down past each word, bridgeSec joins gaps shorter than that. Written as one effect on the track or clip; off: true takes it away. Call it again after you move, trim or replace any voice clip: it follows the speech, keeps its settings and leaves alone any dip the person changed by hand (a desktop without audio-mix goes back to the defaults instead, so send the settings again there). triggerTrackIds leaves out tracks of effects or room sound. Returns dips, the number of dips, keptByHand, how many the person changed and this left alone, and duck, as slates_get_auto_duck reads it. Transcribe the voice first for word-tight dips (slates_transcribe_asset, free). Free.",
  input: z.object({
    projectId: z.string().uuid(),
    ...duckTargetInput,
    duckDb: z.number().min(-40).max(0).optional().describe("The dip in dB, -40 to 0. Left out, this and the settings below keep the dip's own; a new dip starts at -12."),
    attackSec: z.number().min(0).max(10).optional().describe('How fast it dips. A new dip: 0.15.'),
    releaseSec: z.number().min(0).max(10).optional().describe('How fast it comes back. A new dip: 0.3.'),
    holdSec: z.number().min(0).max(10).optional().describe('How long it stays down past a word. A new dip: 0.1.'),
    bridgeSec: z.number().min(0).max(10).optional().describe('Gaps in speech shorter than this stay ducked. A new dip: 0.6.'),
    triggerTrackIds: z.array(z.string().min(1)).nullable().optional().describe('The only tracks whose speech sets it off; null for every other track (the default).'),
    fresh: z.boolean().optional().describe('True starts over: default settings, and dips changed by hand are written again. Only when the person asks to start over.'),
    off: z.boolean().optional().describe('True removes the auto duck.'),
  }).strict(),
  async run(input, ctx) {
    if (!oneTrackOrClip(input)) throw new Error(ONE_TRACK_OR_CLIP)
    await ctx.desktop().requireCapability('audio-suite', 'auto duck')
    if (input.triggerTrackIds !== undefined || input.fresh !== undefined) await ctx.desktop().requireCapability('audio-mix', AUTO_DUCK_SETTINGS)
    return ok(await ctx.desktop().post('/agent/timeline/auto-duck', input))
  },
}

// ── Loudness: the mix as its export writes it, measured ──────────
// The desktop renders the cut's sound with the export's own core and measures it (slate
// src/main/editor/loudness.ts); the answer's shape is slate's src/shared/loudness.ts.
interface LoudnessView {
  mix?: { integratedLufs: number | null; loudnessRangeLu: number | null; truePeakDbtp: number | null }
  lanes?: Array<{ name: string; integratedLufs: number | null; truePeakDbtp: number | null }>
  target?: { id?: string | null; integratedLufs: number; truePeakDbtp: number }
}

const loudnessInput = z.object({
  projectId: z.string().uuid(),
  timelineId: z.string().uuid().optional().describe("The cut to measure; absent: the project's default timeline."),
  fromSec: z.number().min(0).optional().describe('Measure from here (timeline seconds), as if the span were exported alone.'),
  toSec: z.number().positive().optional().describe('Measure to here (timeline seconds); absent: the end.'),
  trackId: z.string().min(1).optional().describe('Read this one track alone (with the mix); absent: every track heard.'),
  ...loudnessTargetInput,
})

export const getTimelineLoudness: Operation<z.infer<typeof loudnessInput>> = {
  id: 'slates_get_timeline_loudness',
  description:
    "Measure a timeline's loudness as its export writes it: integrated LUFS (gated, ITU-R BS.1770), loudness range (LRA, LU), " +
    'true peak (dBTP, read 4x oversampled) and sample peak of the whole mix, the same for each track alone (every other track muted), ' +
    'and a short-term (3 s) and momentary (400 ms) reading per second in `mix.trace`. Read-only: the desktop renders the sound to a ' +
    'temporary file and measures it; nothing is saved and nothing is spent. Check a mix before exporting: name the `target` the video is ' +
    'going to, then read `spots`: over (seconds more than 3 LU above the target), under (10 LU or more below it, silence too) and peaks ' +
    '(a true peak past the most allowed), each a list of fromSec and toSec. Fix what is loud, quiet or peaking there before you touch the ' +
    'whole mix, then bring it to the target with slates_match_loudness. fromSec and toSec measure one span alone; trackId reads one track. Null means silence, or a span too short (range and ' +
    "short-term need 3 s). Same numbers as the Output level popover's Measure. Requires the desktop's loudness capability; update Slates on refusal.",
  billable: false,
  input: loudnessInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('loudness', 'the loudness meter')
    await requireLoudnessTarget(desktop, input)
    await requireNamedCut(desktop, input.timelineId)
    const r = await desktop.get<LoudnessView>('/agent/timeline/loudness', input)
    const show = (n: number | null | undefined, unit: string): string => (n == null ? '-' : `${n} ${unit}`)
    const lanes = (r.lanes ?? []).map((l) => `${l.name} ${show(l.integratedLufs, 'LUFS')}`).join(', ')
    return ok(
      r,
      `Mix: ${show(r.mix?.integratedLufs, 'LUFS')} integrated, range ${show(r.mix?.loudnessRangeLu, 'LU')}, true peak ${show(r.mix?.truePeakDbtp, 'dBTP')} ` +
        `(target ${r.target?.integratedLufs ?? '?'} LUFS, ${r.target?.truePeakDbtp ?? '?'} dBTP).${lanes ? ` Tracks: ${lanes}.` : ''}\n\n` +
        JSON.stringify(r)
    )
  },
}

const SFX_CATEGORY_IDS = ['impacts', 'whooshes', 'suckbacks-risers', 'downers-falls', 'clicks-ui', 'foley-subtle', 'stings'] as const

type AlignedAnswer = { timelineStartSec?: number; alignedTargetSec?: number; attackSec?: number | null; alignMode?: string; trimmed?: boolean }

const alignedLine = (r: AlignedAnswer): string =>
  `Its ${r.alignMode ?? 'start'} lands at ${r.alignedTargetSec ?? '?'}s (clip starts ${r.timelineStartSec ?? '?'}s${r.attackSec != null ? `, attack ${r.attackSec}s into the file` : ''}${r.trimmed ? ', in-point trimmed' : ''}).`

export const addClipToTimeline: Operation<{
  projectId: string; timelineId?: string
  assetId: string
  trackId?: string
  startFrame?: number
  sourceInFrame?: number
  sourceOutFrame?: number
  align?: AttackAlign
  targetSec?: number
} & SoundEdges> = {
  id: 'slates_add_clip_to_timeline',
  description:
    "Put a video, a sound or a photo from the project on its timeline, at the end or at an explicit startFrame. A photo fills the frame and lasts 3 seconds (in and out points are for video and sound); an older Slates takes one only through slates_add_image_overlay. Defaults match the desktop UI: video clips go to the end of the first video track; audio clips (music, voiceover, AI audio) go after the last clip on the first AUDIO track and are mixed under the video on export. An empty timeline auto-adopts the first video clip's resolution and frame rate; later higher-resolution clips raise the canvas. Overlapping video clips resolve top-track-wins. Optionally trim with sourceInFrame/sourceOutFrame (frames at the SOURCE fps). An audio asset may instead take startSec, sourceInSec and sourceOutSec (or sourceInSample/sourceOutSample) to the sample, for a music edit between frames; with no startSec it starts where the track's last sound ends, so clips appended in turn butt exactly. A sound effect lands on a cut or beat by its hit: align attack (or peak) with targetSec puts that moment of the sound at targetSec, trimming its in-point if the lead-in would start before 0; the answer gives timelineStartSec, alignedTargetSec, attackSec and trimmed. align needs no frame fields; targetSec alone aligns by start. Use slates_get_timeline first to see current clips and pick positions. To lay a board's chosen clips in board order, use slates_edit_cut (build) instead.",
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    assetId: z.string().min(1).describe('A video, sound or picture from Media: its code (VID-V3) or id.'),
    trackId: z.string().uuid().optional().describe('Target track: a video track for a video, an audio track for a sound. Leave it out for a photo. Default: the first track that fits.'),
    startFrame: z.number().int().min(0).optional().describe('Timeline frame to place the clip at. Default: append after the last clip. A frame another clip on that track covers is refused.'),
    sourceInFrame: z.number().int().min(0).optional(),
    sourceOutFrame: z.number().int().min(1).optional(),
    ...soundEdgesInput,
    ...attackAlignInput,
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline', 'timeline editing')
    await requireNamedCut(desktop, input.timelineId)
    const align = await attackAlignOf(desktop, input)
    // Zero is the same origin at every frame and sample rate. Keep the more precise fields.
    if (input.startFrame === 0 && input.startSec === 0) input = { ...input, startFrame: undefined }
    if (input.sourceInFrame === 0 && (input.sourceInSec === 0 || input.sourceInSample === 0)) input = { ...input, sourceInFrame: undefined }
    if (align && (input.startFrame !== undefined || input.sourceInFrame !== undefined || input.sourceOutFrame !== undefined)) {
      throw new Error('With align, send targetSec (and sourceOutSec to trim its end), not frames.')
    }
    const precise = asksSoundEdges(input)
    if (precise && (input.startFrame !== undefined || input.sourceInFrame !== undefined || input.sourceOutFrame !== undefined)) {
      throw new Error("Send the clip's edges in frames or in seconds and samples, not both.")
    }
    if (precise) await requireSoundPrecision(desktop)
    const asset = (await resolveAssetRefs(ctx, input.projectId, [input.assetId], { anyProject: true })).row(input.assetId)
    const r = await desktop.post<
      TimelineView & {
        success: boolean
        clip?: {
          id?: string
          assetId?: string
          startFrame?: number
          durationFrames?: number
          endFrame?: number
          code?: string | null
          label?: string | null
        }
      }
    >('/agent/timeline/add-clip', {
      projectId: input.projectId, timelineId: input.timelineId,
      assetId: asset.id,
      trackId: input.trackId,
      startFrame: input.startFrame,
      sourceInFrame: input.sourceInFrame,
      sourceOutFrame: input.sourceOutFrame,
      ...Object.fromEntries(SOUND_EDGE_FIELDS.map((field) => [field, input[field]])),
      ...align,
    })
    const clip = r.clip ?? {}
    // Code + label for the chat reference: prefer fields on the clip, fall
    // back to the clipIndex entry for this clip / its source asset.
    const idx = (r.clipIndex ?? []).find(
      (c) => (clip.id && c.clipId === clip.id) || (!clip.id && clip.assetId && c.assetId === clip.assetId)
    )
    const code = clip.code ?? idx?.code ?? asset.code
    const label = clip.label ?? idx?.label ?? asset.label
    const ref = code ? (label ? `${code} — ${label}` : code) : input.assetId
    const frames =
      clip.durationFrames ??
      (clip.endFrame != null && clip.startFrame != null ? clip.endFrame - clip.startFrame : '?')
    const aligned = align ? ` ${alignedLine(r as AlignedAnswer)}` : ''
    return ok(r, `Added ${ref} to timeline at frame ${clip.startFrame ?? '?'} (${frames} frames long).${aligned}`)
  },
}

// ── Stock SFX and My SFX (SFX starter pack plan) ──
// The bundled pack and the person's saved sounds are on disk: listing, placing and saving spend nothing.

export const listStockSfx: Operation<{ category?: typeof SFX_CATEGORY_IDS[number]; tag?: string; q?: string; maxDurationSec?: number; includeMine?: boolean }> = {
  id: 'slates_list_stock_sfx',
  description:
    "List the sound effects that come with Slates (the curated Stock SFX pack: impacts, whooshes, risers and suckbacks, downers, clicks, quiet foley, stings) and the user's saved My SFX. Free: 0 credits, on this machine, instant. Each sound gives id, name, category, tags, durationSec, attackSec, peakSec and its source. Check here before generating a sound effect: offer the user these first, and a paid generated one only for a sound the pack lacks. Filter by category, tag, words (q) or longest length; includeMine false leaves out My SFX. Place one with slates_add_stock_sfx.",
  input: z
    .object({
      category: z.enum(SFX_CATEGORY_IDS).optional(),
      tag: z.string().min(1).optional().describe('One tag, such as dark or transition.'),
      q: z.string().min(1).optional().describe('Words to match in the name, description, tags or mood.'),
      maxDurationSec: z.number().positive().optional().describe('Only sounds this long or shorter.'),
      includeMine: z.boolean().optional().describe('Include My SFX. Default true.'),
    })
    .strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('stock-sfx', 'Stock SFX')
    const r = await desktop.get<{ sounds: unknown[]; count: number }>('/agent/sfx/stock', {
      category: input.category, tag: input.tag, q: input.q, maxDurationSec: input.maxDurationSec,
      includeMine: input.includeMine === false ? false : undefined,
    })
    return okWith(r, `${r.count} sound${r.count === 1 ? '' : 's'}, 0 credits each.`)
  },
}

export const addStockSfx: Operation<{
  projectId: string; timelineId?: string; stockSfxId: string; targetSec: number; trackId?: string; align?: AttackAlign; volumeDb?: number
}> = {
  id: 'slates_add_stock_sfx',
  description:
    "Put a Stock SFX or My SFX sound (an id from slates_list_stock_sfx) on the timeline so its hit lands on targetSec: a cut, a beat or a motion landing. align attack (the default for a hit; a bed defaults to start), start or peak. It goes on the first free audio track, or trackId, and joins the project as an audio card the first time, reused after. Free: 0 credits. Answers clipId, assetId, assetCode, trackId, timelineStartSec, alignedTargetSec, attackSec, alignMode and trimmed (the in-point moved because the lead-in would start before 0). Move it later with slates_edit_timeline_clips (move, align, targetSec).",
  input: z
    .object({
      projectId: z.string().uuid(),
      timelineId: z.string().uuid().optional().describe("A named cut; omit for the project's timeline."),
      stockSfxId: z.string().min(1).describe('A sound id from slates_list_stock_sfx.'),
      targetSec: z.number().min(0).describe('The timeline second the sound lands on.'),
      trackId: z.string().uuid().optional().describe('An audio track. Default: the first free one, or a new one.'),
      align: z.enum(ATTACK_ALIGN_MODES).optional().describe("Which moment lands on targetSec. Default: attack for a hit, start for a bed."),
      volumeDb: z.number().min(-60).max(12).optional().describe('Clip gain in dB.'),
    })
    .strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('stock-sfx', 'adding a Stock SFX sound')
    await requireNamedCut(desktop, input.timelineId)
    const r = await desktop.post<AlignedAnswer & { clipId?: string; assetCode?: string | null }>('/agent/sfx/add', input)
    return ok(r, `Added ${r.assetCode ?? input.stockSfxId} (clip ${r.clipId ?? '?'}), 0 credits. ${alignedLine(r)}`)
  },
}

export const saveMySfx: Operation<{ projectId: string; assetId: string; name?: string; category?: typeof SFX_CATEGORY_IDS[number]; tags?: string[] }> = {
  id: 'slates_save_my_sfx',
  description:
    "Save a project's audio asset into My SFX, as Save to my SFX on its card does: kept for every project on this computer with its attack and tags, listed by slates_list_stock_sfx and placed by slates_add_stock_sfx at 0 credits. Bank a generated sound effect that came out well, so it is paid for once. Saving the same sound again updates its row. Free.",
  input: z
    .object({
      projectId: z.string().uuid(),
      assetId: z.string().min(1).describe('An audio asset: its code (AUD-S1) or id.'),
      name: z.string().min(1).max(80).optional(),
      category: z.enum(SFX_CATEGORY_IDS).optional().describe('Default: guessed from its shape.'),
      tags: z.array(z.string().min(1)).max(12).optional().describe('Words to find it by.'),
    })
    .strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('stock-sfx', 'saving to My SFX')
    const asset = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).row(input.assetId)
    const r = await desktop.post<{ sound?: { id?: string; name?: string } }>('/agent/sfx/save-mine', { ...input, assetId: asset.id })
    const ref = asset.code ? (asset.label ? `${asset.code} — ${asset.label}` : asset.code) : asset.id
    return ok(r, `Saved ${ref} to My SFX as ${r.sound?.name ?? '?'} (id ${r.sound?.id ?? '?'}).`)
  },
}

export const reorderClips: Operation<{ trackId: string; clipIds: string[] }> = {
  id: 'slates_reorder_clips',
  description:
    "Reorder the clips on one timeline track. Pass every clip id on that track, once each, in the order they should play: one left out, one from another track (a linked sound's) or one sent twice is refused. Clips are repacked back-to-back from frame 0 (existing gaps are removed). For video and audio tracks, and photos that fill the frame back to back on an overlay track; move a title, logo or graphic with slates_edit_timeline_clips (move). The answer says whether linked sound moved too, or still has to be put in the same order. Get current clip ids from slates_get_timeline.",
  input: z.object({
    trackId: z.string().uuid(),
    clipIds: z.array(z.string().uuid()).min(1),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline', 'timeline editing')
    const r = await desktop.post<{ track?: { clips?: Array<{ linkId?: string | null }> }; clips?: Array<{ trackId?: string }> }>('/agent/timeline/reorder-clips', input)
    // An app from before 'reorder-linked-sound' moves the named track alone, so a shot would play under another's voice.
    if (await desktop.hasCapability('reorder-linked-sound')) {
      return r.clips?.some((c) => c.trackId !== input.trackId) ? okWith(r, 'Reordered, and linked sound went with its picture: clips lists every clip that moved.') : ok(r)
    }
    return r.track?.clips?.some((c) => c.linkId)
      ? okWith(r, "Reordered, but on this version of Slates only this track moved: the sound linked to these clips is still where it was, so shots may play under each other's sound. Now put the sound's own track in the same order with slates_reorder_clips, then read slates_get_timeline and check that each sound starts with its picture.")
      : ok(r)
  },
}

// ── Voice isolation (routes-audio-pro.ts) ─

const VOICE_ENGINE_IDS = ['auto', 'neural', 'neural-light', 'spectral'] as const

export const isolateVoice: Operation<{
  projectId?: string; timelineId?: string; clipId: string; enabled?: boolean; amount?: number; engine?: (typeof VOICE_ENGINE_IDS)[number]; clear?: boolean
}> = {
  id: 'slates_isolate_voice',
  billable: false,
  description:
    "Isolate the voice in a clip: lift the speech out of traffic, wind, a crowd, a fan or a noisy room, as the Inspector's Isolate voice does. It runs on this machine, on the whole source file (a few seconds a minute of sound), and the original file is untouched; the cut and the export then play the isolated voice mixed with the clip's own sound by amount, before the clip's effects. Asking again for the same file runs nothing, so call again to change amount, or if a long one timed out. A picture whose sound is its own clip answers with that clip. Stronger than the denoise effect, which only quietens the gaps between words. Returns the clip, engineUsed, cachePath and noiseReductionDb, how far the noise dropped. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the clip's own timeline."),
    clipId: z.string().min(1).describe('A clip with sound (slates_get_timeline).'),
    enabled: z.boolean().optional().describe('false plays the clip\'s own sound and keeps the setting. Default true.'),
    amount: z.number().min(0).max(1).optional().describe('How much of the isolated voice plays; lower lets some of the room back in. Default 0.85.'),
    engine: z.enum(VOICE_ENGINE_IDS).optional().describe('auto (default) takes the best this machine has. neural is the best and neural-light a lighter one, each downloading a small model once; spectral needs no download.'),
    clear: z.boolean().optional().describe('true takes voice isolation off the clip.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('pro-audio', PRO_AUDIO)
    return ok(await ctx.desktop().post('/agent/timeline/isolate-voice', input))
  },
}

// ── Level dialogue (routes-audio-pro.ts) ─

const LEVELER_ENGINE_IDS = ['auto', 'neural', 'energy'] as const

export const levelDialogue: Operation<{
  projectId?: string; timelineId?: string; trackId?: string; clipId?: string; targetLufs?: number | 'auto'; strength?: number; maxBoostDb?: number; maxCutDb?: number
  engine?: (typeof LEVELER_ENGINE_IDS)[number]; clear?: boolean
}> = {
  id: 'slates_level_dialogue',
  billable: false,
  description:
    "Even out a voice, as the Inspector's Level dialogue does: each spoken phrase is brought toward one loudness, like a hand on the fader. Only speech is measured, so breaths, pauses and room tone are never turned up. Name trackId to match every unmuted clip on a track to the same loudness (a voiceover or VSL cut from many takes), or clipId for one. It writes a keyed gain on each clip (the effect with id dialogue-leveler, before any compressor, de-esser, limiter or voice_enhance), which splits, trims and moves keep; leave its leveler in when you send a clip's effects back. Run slates_isolate_voice first on noisy sound; run this again after changing a clip's sound or speed. Returns clipsLeveled, phraseCount, beforeSpreadDb and afterSpreadDb (how far apart the phrases are), maxBoostAppliedDb, maxCutAppliedDb, engineUsed and each clip's loudness, never the keys. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the track's or clip's own timeline."),
    trackId: z.string().min(1).optional().describe('A track with sound (slates_get_timeline): all its clips, to one loudness. This or clipId.'),
    clipId: z.string().min(1).optional().describe('One clip with sound. This or trackId.'),
    targetLufs: z.union([z.number().min(-24).max(-10), z.literal('auto')]).optional().describe("The loudness speech is brought to, or auto for the voice's own middle loudness. Defaults to 2 LU below Made for in the app. Slates 1.6.27 and older default to -16 LUFS."),
    strength: z.number().min(0.1).max(1).optional().describe('How much of the way each phrase goes: 1 evens it fully, less keeps some of the performance. Default 0.75.'),
    maxBoostDb: z.number().min(0).max(12).optional().describe('The most a phrase is turned up. Default 8.'),
    maxCutDb: z.number().min(0).max(24).optional().describe('The most a phrase is turned down. Default 10.'),
    engine: z.enum(LEVELER_ENGINE_IDS).optional().describe('What finds the speech. auto (default) takes the best this machine has; neural downloads a small model once; energy needs no download.'),
    clear: z.boolean().optional().describe('true takes the leveling off.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('dialogue-leveler', 'leveling dialogue')
    return ok(await ctx.desktop().post('/agent/timeline/level-dialogue', input))
  },
}

// ── Audio presets (routes-audio-pro.ts) ─

const AUDIO_PRESETS_CAPABILITY = 'audio presets'

const SAVED_VOICES = 'saved voices'

// Mirrors of slate's src/shared/audioPresets.ts (lockstep check 12).
const AUDIO_PRESET_IDS = ['standardize-dialogue', 'echoey-room', 'podcast-dialogue', 'voice-over', 'master-broadcast',
  'deeper-voice', 'higher-voice', 'disguised-voice', 'robot-voice', 'whisper-voice', 'monster-voice', 'radio-voice', 'phone-voice', 'own-voice'] as const

/** The voices put on over a person's own, and own-voice, which takes one off. */
const CHARACTER_VOICE_IDS: readonly string[] = AUDIO_PRESET_IDS.slice(AUDIO_PRESET_IDS.indexOf('deeper-voice'))

const CALIBRATED_EFFECTS = ['compressor', 'de_esser', 'limiter', 'dehum'] as const

/** The presets every desktop with audio presets has; the rest came with saved voices. */
const FIRST_AUDIO_PRESETS: readonly string[] = ['standardize-dialogue', 'podcast-dialogue', 'master-broadcast']

const audioTargetInput = {
  projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
  timelineId: z.string().min(1).describe('From slates_get_timeline.'),
  clipId: z.string().min(1).optional().describe('One clip with sound. This, trackId or master.'),
  trackId: z.string().min(1).optional().describe('A track with sound (slates_get_timeline). This, clipId or master.'),
  master: z.boolean().optional().describe('true: the whole mix. This, clipId or trackId.'),
}

export const applyAudioPreset: Operation<{
  projectId?: string; timelineId: string; presetId: string; clipId?: string; clipIds?: string[]; trackId?: string; master?: boolean
  includeVoiceIsolation?: boolean; includeMasterLimiter?: boolean; levelerStrength?: number
}> = {
  id: 'slates_apply_audio_preset',
  billable: false,
  description:
    "Make a voice or a whole mix sound finished in one call: it listens to the sound and sets every effect to suit it. Use this first for a voiceover, talking head, VSL, ad or podcast, and pick by the recording, not by the effect. standardize-dialogue (Make voice clear) for any raw talking video: voice isolation on a clip or across a track, EQ, the dialogue level, a compressor, a de-esser, and a limiter on the master at the chosen loudness. echoey-room (Phone in an echoey room) for a phone or webcam in a hard, bare room: voice isolation on a clip or across a track, the room turned down between words, and a limiter on the master. podcast-dialogue (Podcast or interview) for a long talk: warmer and firmer, no isolation, no limiter. voice-over for a dry read close to a good microphone, no isolation, no limiter. master-broadcast (Finish the mix, with master: true) last, once every track sounds right. deeper-voice to phone-voice change who a voice sounds like, and own-voice undoes that: only when asked, for the app has no button for them, and never as a fix for a person talking. presetId also takes a saved voice's id or name; one made on this person's own microphone beats any preset (slates_list_saved_voices). Name a track's trackId for a voice cut from many takes: the chain goes on the track, and each clip is leveled. It replaces the EQ, Voice tone, de-esser and compressor there and keeps other effects, each still editable with slates_update_clip, slates_update_timeline_track or slates_update_timeline_settings. Returns the effects written, calibrations, leveled, and notIsolated (clipId, name and reason for each clip it could not isolate). A long track may pass the 300-second wait: call again and it continues. Slates 1.6.27 and older use -14 LUFS on the master. Returns checkpointId, which slates_timeline_restore goes back to. Free.",
  input: z.object({
    ...audioTargetInput,
    presetId: z.string().trim().min(1).describe(`${AUDIO_PRESET_IDS.join(', ')}, or a saved voice's id or name. disguised is harder to recognise: never promise it keeps them anonymous.`),
    clipIds: z.array(z.string().uuid()).min(1).optional().describe('A saved voice only, in place of clipId: several clips of one timeline.'),
    includeVoiceIsolation: z.boolean().optional().describe('Dialogue presets. Defaults on for standardize-dialogue and echoey-room on a clip or track, except where the person turned isolation off. Set true to isolate those clips too. Slates 1.6.27 and older isolate one clip.'),
    includeMasterLimiter: z.boolean().optional().describe('Dialogue presets, never a saved voice: also a limiter on the master. Default: standardize-dialogue and echoey-room.'),
    levelerStrength: z.number().min(0.1).max(1).optional().describe('Dialogue presets, never a saved voice: how much of the way each phrase goes to one loudness. Default 0.75, echoey-room 0.85, podcast-dialogue 0.8, voice-over 0.45.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('audio-presets', AUDIO_PRESETS_CAPABILITY)
    if (CHARACTER_VOICE_IDS.includes(input.presetId)) await ctx.desktop().requireCapability('audio-voices', CHARACTER_VOICES)
    else if (!FIRST_AUDIO_PRESETS.includes(input.presetId)) {
      await ctx.desktop().requireCapability('saved-voices', AUDIO_PRESET_IDS.some((id) => id === input.presetId) ? `the ${input.presetId} preset` : SAVED_VOICES)
    }
    return ok(await ctx.desktop().post('/agent/timeline/apply-audio-preset', input))
  },
}

export const fixSoundSides: Operation<{ projectId?: string; clipId?: string; trackId?: string; fix?: boolean }> = {
  id: 'slates_fix_sound_sides',
  billable: false,
  description:
    "Find a recording with one empty side, so heard in one ear, on a clip or track; not one panned there. A swap alone still plays in one ear. Returns clips and skipped names with reasons. Only fix: true saves a checkpoint (checkpointId) and puts the recorded side on both, marking changed clips fixed. Edit the effect with slates_update_clip. Free. Requires audio-channels.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    clipId: z.string().uuid().optional().describe('One clip with sound. This or trackId.'),
    trackId: z.string().min(1).optional().describe('Every clip on one track with sound. This or clipId.'),
    fix: z.boolean().optional().describe('true plays the one side on both. Omit to only look.'),
  }).strict().refine(oneTrackOrClip, { message: ONE_TRACK_OR_CLIP }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('audio-channels', SOUND_SIDES)
    return ok(await ctx.desktop().post('/agent/timeline/sound-sides', input))
  },
}

export const autoCalibrateEffect: Operation<{
  projectId?: string; timelineId: string; effectType: (typeof CALIBRATED_EFFECTS)[number]; effectId?: string; clipId?: string; trackId?: string; master?: boolean
}> = {
  id: 'slates_auto_calibrate_effect',
  billable: false,
  description:
    "Set one compressor, de-esser, limiter or hum remover by listening to the sound that plays into it, as its Auto button in the Inspector does. compressor: about 3 dB off the loudest words, and the level given back. de_esser: at the frequency the voice's s is loudest, taking more off the harsher the s stands over the voice (4 to 9 dB, heard.cutDb). limiter: uses the chosen loudness on the master and 2 LU below it on a clip or track, with the chosen target's true-peak ceiling. Slates 1.6.27 and older use -14 LUFS on the master, -16 on a clip or track, and a -1 dB true-peak ceiling. dehum: for a recording that buzzes or hums, whether the mains are 50 or 60 Hz, how far up the buzz goes and how deep to cut, which is safer than guessing the country; 'There is no hum in this sound' is an answer, not a failure: the noise is something else, so use slates_isolate_voice on a voice. With no such effect there it adds one, last, and a dehum first. It replaces that effect's values and their keys. Run it again after changing the sound before it. For a whole chain use slates_apply_audio_preset. Returns calibration (params, and what it heard in dB or LUFS) and the effects there now. Free.",
  input: z.object({
    ...audioTargetInput,
    effectType: z.enum(CALIBRATED_EFFECTS),
    effectId: z.string().min(1).optional().describe('Which one, when there are several. Default the first of its type.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('audio-presets', AUDIO_PRESETS_CAPABILITY)
    if (input.effectType === 'dehum') await ctx.desktop().requireCapability('audio-tone', AUDIO_TONE)
    return ok(await ctx.desktop().post('/agent/timeline/auto-calibrate-effect', input))
  },
}

// ── Saved voices and copied effects (routes-audio-pro.ts) ─

const clipOrTrackInput = {
  clipId: z.string().uuid().optional().describe('One clip with sound. This or trackId.'),
  trackId: z.string().min(1).optional().describe('A track with sound. This or clipId.'),
}

const savedVoiceInput = z.string().trim().min(1).describe("The saved voice's id or name (slates_list_saved_voices).")

export const listSavedVoices: Operation<Record<string, never>> = {
  id: 'slates_list_saved_voices',
  billable: false,
  description:
    "List the voice sounds this person saved for their own recordings (own: true), then the built-in presets, each named for a kind of recording, with what is in each in plain words. Read it before you build a voice's effects by hand: a sound saved on this person's own microphone beats any preset. Put one on with slates_apply_voice. For the voices that read text aloud, use slates_list_voices. Free.",
  input: z.object({}).strict(),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('saved-voices', SAVED_VOICES)
    return ok(await ctx.desktop().get('/agent/voices/saved'))
  },
}

export const saveVoice: Operation<{ action: 'save' | 'update'; projectId: string; clipId?: string; trackId?: string; name?: string; voice?: string }> = {
  id: 'slates_save_voice',
  billable: false,
  description:
    "Save how a person's voice sounds on a clip or track, under a name, to use on their next recording in any project. It keeps voice isolation, the effects in order, Level dialogue's settings and how loud the voice was recorded, which is how the next recording is matched. Automation, dips under speech, volume and loudness matches belong to one cut and are not kept. After you build a voice sound the person likes, offer to save it. save needs name; update needs voice, and answers was, the voice as it stood before: slates_edit_voice (restore) takes it back. It listens to the sound first, about a minute for each few minutes of speech. Free.",
  input: z.object({
    action: z.enum(['save', 'update']).describe('save makes a new one; update writes over one.'),
    projectId: z.string().uuid(),
    ...clipOrTrackInput,
    name: z.string().trim().min(1).max(60).optional().describe('save: what to call it, as "Eric, desk mic".'),
    voice: savedVoiceInput.optional().describe('update: the saved voice, by id or name.'),
  }).strict().refine(oneTrackOrClip, ONE_TRACK_OR_CLIP),
  async run(input, ctx) {
    requireActionFields(input, { save: ['name'], update: ['voice'] })
    await ctx.desktop().requireCapability('saved-voices', SAVED_VOICES)
    return ok(await ctx.desktop().post('/agent/voices', input))
  },
}

export const applyVoice: Operation<{ projectId: string; voice: string; clipId?: string; clipIds?: string[]; trackId?: string; includeVoiceIsolation?: boolean }> = {
  id: 'slates_apply_voice',
  billable: false,
  description:
    "Make a new recording sound like the same person did last time: put a saved voice on it, even when it was recorded quieter or louder. It listens to the take, sets one gain first (Match level) so every setting after it holds the voice as it did when saved, then corrects what is left. On a track every clip is matched, one gain for each recording. A built-in preset's id or name works too. Read voice.notes and tell the person what it says: a take too quiet or too noisy will not sound quite the same (gainDb under wantedDb is one too quiet to reach). Returns the effects written and checkpointId, which slates_timeline_restore goes back to. Free.",
  input: z.object({
    projectId: z.string().uuid(),
    voice: savedVoiceInput,
    clipId: z.string().uuid().optional().describe('One clip. This, clipIds or trackId.'),
    clipIds: z.array(z.string().uuid()).min(1).optional().describe('Several clips of one timeline (a saved voice only).'),
    trackId: z.string().min(1).optional().describe('A whole track.'),
    includeVoiceIsolation: z.boolean().optional().describe("False leaves the sound's own noise in."),
  }).strict().refine((d) => [d.clipId, d.clipIds, d.trackId].filter((v) => v !== undefined).length === 1, { message: 'Pass exactly one of clipId, clipIds or trackId' }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('saved-voices', SAVED_VOICES)
    return ok(await ctx.desktop().post('/agent/voices', { action: 'apply', ...input }))
  },
}

export const editVoice: Operation<{ action: 'rename' | 'delete' | 'restore'; voice: string | Record<string, unknown>; name?: string }> = {
  id: 'slates_edit_voice',
  billable: false,
  description:
    "Rename or delete a saved voice sound, or bring back one that was just changed or deleted. Clips that already have the sound keep it. delete answers deleted, the whole voice: keep it until the person is happy, because restore needs it and there is no other way back. Free.",
  input: z.object({
    action: z.enum(['rename', 'delete', 'restore']),
    voice: z.union([z.string().trim().min(1), z.record(z.unknown())]).describe('rename and delete: its id or name. restore: the whole object an update answered as was, or a delete as deleted.'),
    name: z.string().trim().min(1).max(60).optional().describe('rename: the new name.'),
  }).strict().refine((d) => (d.action === 'restore') === (typeof d.voice === 'object'), { message: 'restore takes the whole voice object; rename and delete take its id or name', path: ['voice'] }),
  async run(input, ctx) {
    requireActionFields(input, { rename: ['name'], delete: [], restore: [] })
    await ctx.desktop().requireCapability('saved-voices', SAVED_VOICES)
    return ok(await ctx.desktop().post('/agent/voices', input))
  },
}

const effectsMaster = z.object({ master: z.literal(true), timelineId: z.string().uuid() }).strict()

const effectsClip = z.object({ clipId: z.string().uuid() }).strict()

const effectsLane = z.object({ trackId: z.string().min(1) }).strict()

const effectsFrom = z.union([effectsClip, effectsLane, effectsMaster])

const effectsTo = z.union([effectsClip, z.object({ clipIds: z.array(z.string().uuid()).min(1) }).strict(), effectsLane, effectsMaster])

export const copyEffects: Operation<{ projectId: string; from: z.infer<typeof effectsFrom>; to: z.infer<typeof effectsTo> }> = {
  id: 'slates_copy_effects',
  billable: false,
  description:
    "Copy the sound effects of one clip, track or the whole mix onto others in one edit, in place of what they had. Use it when one clip sounds right and its neighbours came from the same recording. The settings go over as they are: for a recording that is quieter or louder use slates_apply_voice, which matches it first. An auto duck dip and a dialogue level are never copied, and a target keeps its own. leftOut says why any clip named was not written, and checkpointId is the way back (slates_timeline_restore). For colour, framing or a clip's volume and fades, use slates_paste_clip_settings. Free.",
  input: z.object({
    projectId: z.string().uuid(),
    from: effectsFrom.describe('One of { clipId }, { trackId } or { master: true, timelineId }.'),
    to: effectsTo.describe('One of { clipId }, { clipIds } (all on one timeline), { trackId } or { master: true, timelineId }.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('effects-copy', 'copying sound effects from one place to others')
    return ok(await ctx.desktop().post('/agent/timeline/copy-effects', input))
  },
}

export const syncAudioWaveform: Operation<{
  projectId?: string; timelineId: string; clipIds?: string[]; referenceClipIds?: string[]; targetClipIds?: string[]
  cameraAudioAction?: 'mute-linked' | 'keep' | 'replace'; applyDriftCorrection?: boolean; dryRun?: boolean
}> = {
  id: 'slates_sync_audio_waveform',
  billable: false,
  description:
    "Line up cameras and the recorder or microphone that ran beside them by their sound, as the timeline's Sync audio button does. Use it for multi-camera and separate-sound shoots. Name clipIds, or referenceClipIds (what stays) and targetClipIds (what lines up with it), or neither for every camera and recorder on the cut. A camera against a recorder: the picture stays, and its own piece of the recording goes under it to the sample, linked; the recording's clip is cut into those pieces. A camera against a camera: the target moves to the reference and keeps its own speed, so drift between two cameras is measured (driftPpm) and not corrected (offsetOnly: true). Between a camera and a recorder, clock drift past half a frame over a clip is played out by the recording's speed (driftCorrected); under a minute of shared sound no drift can be read. A recorder that ran for only part of a take goes under that part, and the camera keeps its own sound playing (partialCoverage, coveredRange in frames). A clip under 5 seconds, or one it is not sure of, is left in place: never move those by guesswork, ask instead. It runs on this machine, a few seconds for ten minutes of sound. Returns summary (one line to tell the user), matched, uncertain and unmatched (each clip's offsetMs into the reference's file, driftPpm, roughPeakRatio, windowAgreement, and reason when left), driftPpmByPair, and checkpointId, which slates_timeline_restore goes back to. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).describe('From slates_get_timeline.'),
    clipIds: z.array(z.string().min(1)).min(2).optional().describe('The recordings to line up with each other. This, or the two lists below.'),
    referenceClipIds: z.array(z.string().min(1)).min(1).optional().describe('What stays: a recorder, or the main camera.'),
    targetClipIds: z.array(z.string().min(1)).min(1).optional().describe('What lines up with it.'),
    cameraAudioAction: z.enum(['mute-linked', 'keep', 'replace']).optional().describe("A synced camera's own sound. mute-linked (default) mutes it and keeps it linked; keep leaves it playing; replace takes it off the timeline."),
    applyDriftCorrection: z.boolean().optional().describe('Default true. false lines clips up at their start and leaves any drift.'),
    dryRun: z.boolean().optional().describe('true: hear and report, move nothing.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('waveform-sync', 'syncing audio by its waveform')
    return ok(await ctx.desktop().post('/agent/timeline/sync-audio-waveform', input))
  },
}

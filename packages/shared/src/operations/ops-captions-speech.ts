import { DesktopTimeoutError, SlatesDesktopClient } from '../clients/desktop.js'
import { resolveAssetRefs } from './asset-refs.js'
import { ok, okWith, type Operation, throwIfCancelled } from './op-contract.js'
import { agreedPauses, type Doubt, doubtfulPauses, Pauses, rangesInsideWords } from './speech-cuts.js'
import { placesOf, type Word } from './speech.js'
import { beatTargetBody, type BeatTargetInput } from './timeline-inputs.js'
import { z } from 'zod/v3'

// Transcripts (slate's finished-ads plan L2): speech recognition and word alignment run on the user's
// machine, so neither op spends credits or sends audio anywhere. One transcript per asset, reused by media hash.
type TranscribeResult = { assetId: string; reused: boolean; noSpeech: boolean; edited: boolean; downloadedModelsMB?: number; transcript: unknown }

export const transcribeAsset: Operation<{ projectId: string; assetId: string; force?: boolean }> = {
  id: 'slates_transcribe_asset',
  billable: false,
  description:
    "Transcribe a video or audio asset's speech into words timed to within a frame, as the card's Transcribe command does. Free: it runs on the user's machine and spends no credits. The first run downloads the speech models once (the result's downloadedModelsMB says how much) and can take minutes; if the call times out, the desktop keeps working, so read slates_get_asset_transcript before trying again. A repeat, or another asset with the same bytes, reuses the stored transcript (reused: true); force re-runs it, and an edited transcript (edited: true) is kept unless forced. noSpeech: true means the audio holds no speech. slates_add_captions transcribes on its own, so call this when you want the words themselves.",
  input: z
    .object({
      projectId: z.string().uuid(),
      assetId: z.string().min(1).describe('A video or audio asset: its code (VID-V3) or id.'),
      force: z.boolean().optional().describe('Transcribe again even when a stored transcript exists.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('transcripts', 'transcripts')
    const id = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId)
    // A long recording, or a first run downloading the models, outlasts one request (300 s) while the desktop keeps at it.
    // Asking again without force joins that same run, or reads what it stored.
    let r: TranscribeResult | undefined
    let waits = 0
    for (; !r && waits < 6; waits++) {
      throwIfCancelled(ctx)
      r = await ctx.desktop().post<TranscribeResult>('/agent/assets/transcribe', { assetId: id, ...(input.force && !waits ? { force: true } : {}) })
        .catch((error: unknown) => { if (error instanceof DesktopTimeoutError) return undefined; throw error })
    }
    if (!r) return ok({ assetId: id, status: 'processing' }, 'Still transcribing: the desktop is working on it. Read slates_get_asset_transcript in a few minutes; do not start it again.')
    const what = r.noSpeech ? 'No speech in this asset.' : r.reused && waits === 1 ? 'Reused the stored transcript.' : 'Transcribed.'
    const models = r.downloadedModelsMB ? ` Downloaded ${r.downloadedModelsMB} MB of speech models first.` : ''
    return okWith(r, `${what}${models}`)
  },
}

export const getAssetTranscript: Operation<{ projectId: string; assetId: string }> = {
  id: 'slates_get_asset_transcript',
  description:
    "Read an asset's stored transcript: its words with their times in the asset's own seconds, whether it holds speech, whether the user edited it, and when it was made. Never transcribes: transcript null with a hint means nobody has transcribed it yet (slates_transcribe_asset, free).",
  input: z
    .object({
      projectId: z.string().uuid(),
      assetId: z.string().min(1).describe('A video or audio asset: its code (VID-V3) or id.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('transcripts', 'transcripts')
    const id = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId)
    return ok(await ctx.desktop().get('/agent/assets/transcript', { assetId: id }))
  },
}

export const editAssetTranscript: Operation<{ projectId: string; assetId: string; text: string; recaption?: boolean }> = {
  id: 'slates_edit_asset_transcript',
  billable: false,
  description:
    "Correct an asset's transcript by sending its whole text back, edited, as the transcript editor in the app does: a corrected word keeps its time, a removed word goes, and a new word takes time shared out from its neighbours (the silence between them, or the word before it). Paragraph breaks are free; only the words count. By default the captions heard from this asset are made again from the corrected words, on the same tracks in the same style (recaption false skips that); captions estimated from the Shot's line or written from your own words are left alone. Read the current text first with slates_get_asset_transcript. Newer apps refuse if the transcript changed since that read. Read it again, apply the edits to the new text and resend. Free. The machine's own words stay stored, so slates_transcribe_asset with force starts fresh.",
  input: z
    .object({
      projectId: z.string().uuid(),
      assetId: z.string().min(1).describe('A video or audio asset with a transcript: its code (VID-V3) or id.'),
      text: z.string().min(1).describe('The whole transcript, edited. Words are separated by spaces or line breaks.'),
      recaption: z.boolean().optional().describe("Make this asset's captions again from the edited words. Default true."),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('transcript-edit', 'transcript editing')
    const id = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId)
    const r = await ctx.desktop().post<{ changed: { corrected: number; added: number; removed: number }; recaptioned: string[] }>('/agent/assets/transcript/edit', {
      assetId: id, text: input.text, ...(input.recaption === false ? { recaption: false } : {}),
    })
    const c = r.changed
    const summary = { assetId: id, changed: c, recaptioned: r.recaptioned }
    return ok(summary, `Saved: ${c.corrected} corrected, ${c.added} added, ${c.removed} removed.${r.recaptioned.length ? ` Remade ${r.recaptioned.length} caption clip${r.recaptioned.length === 1 ? '' : 's'}: ${r.recaptioned.join(', ')}.` : ''}`)
  },
}

/** The words of the file a clip plays; null when nobody has transcribed it, or no timeline has the clip. A read that fails is thrown: a cut never goes on without it. */
async function clipWords(desktop: SlatesDesktopClient, projectId: string, clipId: string): Promise<{ assetId: string; words: Word[] | null; rough: boolean } | null> {
  const assetId = (await placesOf(desktop, projectId, [clipId]))[0]?.clip.assetId
  if (!assetId) return null
  const heard = await desktop.get<{ transcript: { words?: Word[]; timing?: string | null } | null }>('/agent/assets/transcript', { assetId })
  return { assetId, words: heard.transcript?.words ?? null, rough: heard.transcript?.timing === 'recognizer' }
}

/** A read before a cut: when it fails, the call stops there and says so. */
const beforeCutting = <T>(what: string, read: Promise<T>): Promise<T> => read.catch((error: unknown) => {
  if (error instanceof Error) error.message = `Nothing was cut: Slates could not check these ${what}, so it cut none of them. Try again. (${error.message})`
  throw error
})

// Cut by transcript (slate roadmap item 13): the desktop route is POST /agent/timeline/cut-transcript, the same
// core as the transcript page's Cut (slate `src/main/editor/transcriptCut.ts`).
export const cutByTranscript: Operation<{
  projectId: string; clipId: string; words?: Array<{ from: number; to: number }>; pauses?: number[]; confirmPauses?: Array<{ startSec: number; endSec: number }>
  ranges?: Array<{ startSec: number; endSec: number }>; linked?: boolean; trackIds?: string[]
}> = {
  id: 'slates_cut_by_transcript',
  billable: false,
  description:
    "Cut words or pauses out of a video or audio clip on the timeline by its transcript, as Cut on the clip's Transcript page does: each stretch leaves the clip, which splits around it, and the gap closes (ripple), at the clip's own in point and speed. Name words by their index in slates_get_asset_transcript's words (from and to, inclusive), pauses by the index of the word each follows, or stretches of the file's own seconds. A word's cut reaches up to 60 ms before it and 100 ms after it into silence, never into a neighbouring word; a pause loses only the middle of its silence, measured in the sound as well as the word times, with 150 ms left either side, so no quiet ending is lost. The clear ones are cut; one with something audible in it, or in a room too loud to tell, is left and named with its times, and confirmPauses, repeating those times, cuts it once the person agrees. Send ranges only inside silence by the word times: one that lands in a word is named back to you. The clip's linked sound and the captions heard from it are cut the same way; trackIds adds more tracks (a picture above it, a music bed) to keep in sync; linked false cuts only the clip's track. Words an earlier cut left in later pieces are found there. Transcribe a talking clip before you cut it: slates_get_audio_analysis finds quiet, and a quiet word ending is quiet. Returns the clips written, ids deleted, durationFrames, each stretch cut in timeline seconds (latest first), removedSec, and timing: aligned words land within a frame or two, recognizer words within about a quarter second (transcribe again with force first). Free.",
  input: z
    .object({
      projectId: z.string().uuid(),
      clipId: z.string().uuid().describe('The video or audio clip on the timeline whose words to cut.'),
      words: z.array(z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }).strict()).min(1).optional()
        .describe("Runs of words to cut, by index in the asset's transcript words, from and to inclusive."),
      pauses: z.array(z.number().int().min(0)).min(1).optional().describe('Pauses to cut, each by the index of the word it follows.'),
      confirmPauses: z.array(z.object({ startSec: z.number().min(0), endSec: z.number().min(0) }).strict()).min(1).optional()
        .describe('Pass ONLY after the person agreed: the exact times of the doubtful pauses they said yes to, as an earlier call gave them. Send pauses with it. A doubtful pause whose times are not here is asked about, never cut.'),
      ranges: z.array(z.object({ startSec: z.number().min(0), endSec: z.number().min(0) }).strict()).min(1).optional()
        .describe("Stretches of the file's own seconds to cut, as the transcript counts them."),
      linked: z.boolean().optional().describe("False: cut only the clip's track, not its linked sound's. Default true."),
      trackIds: z.array(z.string().uuid()).min(1).optional().describe('More tracks to cut and close up the same way, to keep them in sync.'),
    })
    .strict(),
  async run(input, ctx) {
    if (input.confirmPauses && !input.pauses) throw new Error('Send confirmPauses with the pauses it is about.')
    if (!input.words && !input.pauses && !input.ranges) throw new Error('Name words, pauses or ranges to cut.')
    await ctx.desktop().requireCapability('transcript-cut', 'cut by transcript')
    const { pauses, confirmPauses, ...cut } = input
    const file = pauses || input.ranges ? await beforeCutting(pauses ? 'pauses' : 'ranges', clipWords(ctx.desktop(), input.projectId, input.clipId)) : null
    const words = file?.words, roughTimes = file?.rough === true
    let body: typeof input = cut, left = '', waitingPauses: Doubt[] = []
    // The app cuts a pause by the word times alone, so none is ever sent to it by its number.
    if (pauses) {
      if (!file) throw new Error('Nothing was cut: this clip is not on any timeline of the project. slates_get_timeline lists the clips.')
      if (!words) throw new Error('Nothing was cut: nobody has transcribed this clip yet. Run slates_transcribe_asset on its file first (free).')
      const { cut: clear, agreed, doubts, nothing } = await beforeCutting('pauses', new Pauses(ctx.desktop(), input.projectId, file.assetId, words, file.rough).sort(pauses, confirmPauses ?? []))
      waitingPauses = doubts
      left = `${agreed.length ? ` ${agreedPauses(agreed)}` : ''}${nothing.length ? ` Left alone: ${nothing.join('; ')}.` : ''}${doubts.length ? ` ${doubtfulPauses(doubts, roughTimes)}` : ''}`
      if (!clear.length && !input.words && !input.ranges) {
        if (!doubts.length) throw new Error(`Nothing was cut.${left}`)
        return ok({ requires_clarification: true, waitingPauses, roughTimes }, `Nothing was cut yet.${left}`)
      }
      const ranges = [...(input.ranges ?? []), ...clear]
      body = { ...cut, ...(ranges.length ? { ranges } : {}) }
    }
    const inside = input.ranges && words ? rangesInsideWords(words, input.ranges) : []
    const r = await ctx.desktop().post<{ cut: Array<{ startSec: number; endSec: number }>; removedSec: number; durationFrames: number; timing: string | null }>('/agent/timeline/cut-transcript', body)
    const rough = r.timing === 'recognizer' ? " These words have the recognizer's rough timing: transcribe again with force for aligned edges." : ''
    return ok(waitingPauses.length ? { ...r, waitingPauses, roughTimes } : r, `Cut ${r.cut.length} stretch${r.cut.length === 1 ? '' : 'es'}, ${r.removedSec.toFixed(2)} s in all; the timeline is now ${r.durationFrames} frames.${rough}${inside.length ? ` Check this cut: ${inside.join('; ')}. Undo it and cut between words.` : ''}${left}`)
  },
}

export const putBackWords: Operation<{ projectId: string; clipId: string; from: number; to: number; linked?: boolean }> = {
  id: 'slates_put_back_words',
  billable: false,
  description:
    "Bring back words a cut took out: a line a first cut left out, a filler, a word somebody cut by hand. They play again in their place, as a clip of their own with captions, and everything after moves along, as one undo step. Take from and to from the leftOut of slates_make_first_cut, or from slates_get_asset_transcript. It refuses, in words, when the words still play or more than one cut took them out. Free.",
  input: z.object({
    projectId: z.string().uuid(),
    clipId: z.string().uuid().describe('A clip of the same file, on either side of the cut.'),
    from: z.number().int().min(0).describe("The first word, by its index in the file's transcript."),
    to: z.number().int().min(0).describe('The last word, included.'),
    linked: z.boolean().optional().describe("False leaves the clip's linked sound or picture alone. Default true."),
  }).strict().refine((d) => d.to >= d.from, { message: 'to must not be before from', path: ['to'] }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('put-back-words', 'bringing back words a cut took out')
    return ok(await ctx.desktop().post('/agent/timeline/put-back-words', input))
  },
}

export const coverWords: Operation<{
  projectId: string; clipId: string; assetId: string; words?: { from: number; to: number }; startFrame?: number; endFrame?: number; replace?: string
}> = {
  id: 'slates_cover_words',
  billable: false,
  description:
    "Show a picture or a video (b-roll) over words somebody says, exactly as long as they say them: silent, in front of the speaker and behind captions, and held to the speaker's clip, so later cuts carry it along. Read the words with slates_get_asset_transcript, then pick footage the project already has that shows what the line says; one on a jump cut hides it. Look at a frame with slates_render_timeline_frames before you say it is done. To try another, send the last one's clipId as replace. short: true means the video ended before the words did. Free.",
  input: z.object({
    projectId: z.string().uuid(),
    clipId: z.string().uuid().describe('The clip the words are said in.'),
    assetId: z.string().min(1).describe('A picture or video of the project, by code or id.'),
    words: z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }).strict().optional()
      .describe("The first and last word to cover, by index in the clip's transcript, both included. Or startFrame and endFrame."),
    startFrame: z.number().int().min(0).optional().describe('In place of words: the first timeline frame covered.'),
    endFrame: z.number().int().min(1).optional().describe('In place of words: the first frame after it.'),
    replace: z.string().uuid().optional().describe("An earlier cover's clipId: this one takes its place."),
  }).strict()
    .refine((d) => (d.startFrame === undefined) === (d.endFrame === undefined) && (d.words === undefined) !== (d.startFrame === undefined), { message: 'Pass words, or both startFrame and endFrame' })
    .refine((d) => !d.words || d.words.to >= d.words.from, { message: 'to must not be before from', path: ['words', 'to'] }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('cover-words', 'covering words with a picture or a video')
    const refs = await resolveAssetRefs(ctx, input.projectId, [input.assetId])
    return ok(await ctx.desktop().post('/agent/timeline/cover-words', { ...input, assetId: refs.id(input.assetId) }))
  },
}

export const makeFirstCut: Operation<{ projectId: string; assetIds: string[] }> = {
  id: 'slates_make_first_cut',
  billable: false,
  description:
    "Edit raw footage of somebody talking to the camera into a first cut on a new timeline: each line once, its last full try, with retakes, filler words and long pauses out and captions on. Runs on the user's computer; the first call on a file transcribes it, about 1 minute for 30 minutes of film. The files are never cut. Read the result with slates_get_timeline before you say it is done: it keeps what it is unsure of, so look for a line that is still there twice. leftOut is every line it dropped, and slates_put_back_words brings one back. captions: false means they could not be made (slates_add_captions). To cut words or pauses out of a clip already on the timeline, use slates_cut_by_transcript. Free.",
  input: z.object({
    projectId: z.string().uuid(),
    assetIds: z.array(z.string().min(1)).min(1).describe('Videos or sounds of the project somebody talks in, by code (VID-V3) or id.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('first-cut', 'a first cut of raw footage')
    const refs = await resolveAssetRefs(ctx, input.projectId, input.assetIds)
    const r = await ctx.desktop().post<{ name: string; timelineId: string; filmed: number; length: number; repeats: number; pauses: number; fillers: number }>(
      '/agent/timeline/first-cut', { ...input, assetIds: input.assetIds.map((id) => refs.id(id)) })
    return okWith(r, `Made "${r.name}": ${Math.round(r.filmed)} s filmed, ${Math.round(r.length)} s kept.`)
  },
}

// A music clip's beat grid (slate 1.6.4 plan step 3): the desktop routes are /agent/timeline/beats (GET reads,
// POST finds), /agent/timeline/beats/edit and /agent/timeline/cut-to-beats, the same core as the Inspector's
// Beat grid section (slate `src/main/beats/service.ts`, `src/main/editor/beatCuts.ts`).
const beatTarget = {
  assetId: z.string().min(1).optional().describe('An audio or video asset: its code (AUD-A2) or id. Or name clipId.'),
  clipId: z.string().uuid().optional().describe('A clip on the timeline: the grid of its file, plus where each beat lands on the cut (onTimeline, in frames).'),
}

type BeatGridAnswer = {
  assetId: string
  beats: Array<{ sec: number; downbeat: boolean; confidence: number }> | null
  hint?: string
  summary?: { bpm: number | null; beatsPerBar: number | null; beats: number; tempoChanges: boolean }
  lowConfidence?: Array<{ fromSec: number; toSec: number; reason: string }>
  edits?: unknown[]
  picture?: string
  downloadedModelMB?: number
}

function beatGridWords(r: BeatGridAnswer): string {
  if (!r.beats || !r.summary) return r.hint ?? 'No beat grid yet.'
  const s = r.summary
  const spans = r.lowConfidence?.length ?? 0
  const spots = spans ? ` ${spans} span${spans === 1 ? '' : 's'} to check (lowConfidence).` : ''
  const edits = r.edits?.length ? ` ${r.edits.length} hand edit${r.edits.length === 1 ? '' : 's'} kept.` : ''
  return `${s.bpm ?? '?'} BPM, ${s.beatsPerBar ?? '?'} beats a bar, ${s.beats} beats${s.tempoChanges ? ', the tempo changes' : ''}.${spots}${edits}${r.picture ? ` Picture: ${r.picture}` : ''}`
}

export const getBeatGrid: Operation<BeatTargetInput & { picture?: boolean; fromSec?: number; toSec?: number }> = {
  id: 'slates_get_beat_grid',
  description:
    "Read a music file's beat grid, to check it before cutting to it: every beat in the file's own seconds with its downbeat flag and a confidence from 0 to 1 (hand-placed beats read 1), a summary (BPM, beats a bar, the tempo sections, whether the tempo changes), lowConfidence (the spans to check: runs of unsure beats, and gaps where the tempo says a beat belongs) and the hand edits kept on it. With a clipId it also gives onTimeline: where each beat lands on the cut, in frames, at the clip's in point and speed. picture true saves a PNG of the grid over the waveform (downbeats bright with bar numbers, unsure beats amber) and returns its path; fromSec and toSec frame a stretch. Look at it to judge a span. Never finds beats: beats null with a hint means none yet (slates_find_beats, free). Fix a wrong beat with slates_edit_beat_grid.",
  input: z
    .object({
      projectId: z.string().uuid(),
      ...beatTarget,
      picture: z.boolean().optional().describe('Save a picture of the grid over the waveform and return its path.'),
      fromSec: z.number().min(0).optional().describe("The picture's first second, in the file's own time."),
      toSec: z.number().min(0).optional().describe("The picture's last second, in the file's own time."),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('beat-grid', 'beat grids')
    const body = await beatTargetBody(ctx, input)
    const r = await ctx.desktop().get<BeatGridAnswer>('/agent/timeline/beats', {
      ...body, ...(input.picture ? { picture: true } : {}), fromSec: input.fromSec, toSec: input.toSec,
    })
    return okWith(r, `${beatGridWords(r)}`)
  },
}

export const findBeats: Operation<BeatTargetInput> = {
  id: 'slates_find_beats',
  billable: false,
  description:
    "Find a music file's beats, downbeats and tempo on the user's machine, as Find beats in the clip's Inspector does. Free: it spends no credits and nothing leaves the machine. The first run downloads the beat model once (the result's downloadedModelMB says how much) and can take a few minutes; if the call times out, the desktop keeps working, so read slates_get_beat_grid before trying again. Hand edits already on the grid are kept and applied over the new beats. Returns the grid as slates_get_beat_grid does; read its lowConfidence spans before you cut.",
  input: z.object({ projectId: z.string().uuid(), ...beatTarget }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('beat-grid', 'finding beats')
    const r = await ctx.desktop().post<BeatGridAnswer>('/agent/timeline/beats', await beatTargetBody(ctx, input))
    const model = r.downloadedModelMB ? ` Downloaded the ${r.downloadedModelMB} MB beat model first.` : ''
    return okWith(r, `Found the beats.${model} ${beatGridWords(r)}`)
  },
}

const beatEditInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('shift'), sec: z.number().describe('Seconds to move every beat; negative is earlier.') }).strict(),
  z.object({
    kind: z.literal('downbeat'),
    at: z.number().min(0).describe('The beat nearest this second starts a bar; the bars around it follow.'),
    beatsPerBar: z.number().int().min(1).max(16).optional().describe('Also set the meter, in beats a bar.'),
  }).strict(),
  z.object({
    kind: z.literal('tempo'),
    fromSec: z.number().min(0),
    toSec: z.number().min(0),
    bpm: z.number().min(30).max(300).describe('Lay beats at this tempo over the span, from the beat nearest fromSec (or fromSec itself).'),
  }).strict(),
  z.object({ kind: z.literal('add'), at: z.number().min(0), downbeat: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('move'), from: z.number().min(0).describe('The beat nearest this second moves...'), to: z.number().min(0).describe('...to this second.') }).strict(),
  z.object({ kind: z.literal('delete'), at: z.number().min(0).describe('The beat nearest this second goes.') }).strict(),
])

export const editBeatGrid: Operation<BeatTargetInput & { edits?: Array<z.infer<typeof beatEditInput>>; undo?: boolean; clearEdits?: boolean }> = {
  id: 'slates_edit_beat_grid',
  billable: false,
  description:
    "Correct a music file's beat grid by hand, as the Beat grid controls in the clip's Inspector do: shift the whole grid (sec), set the downbeat (the beat at a second starts a bar; beatsPerBar sets the meter), lay a tempo over a span (fromSec, toSec, bpm; it works with no grid yet, so a known tempo needs no detection), or add, move or delete one beat. Times are the file's own seconds, as slates_get_beat_grid gives them; a beat is named by the nearest one within 0.15 s. Edits apply in order and are kept: finding the beats again never overwrites them. undo takes back the last edit; clearEdits drops them all. The marks on the clip and the snapping follow at once. Free. Returns the grid as slates_get_beat_grid does.",
  input: z
    .object({
      projectId: z.string().uuid(),
      ...beatTarget,
      edits: z.array(beatEditInput).min(1).optional().describe('Edits to apply, in order.'),
      undo: z.boolean().optional().describe('Take back the last hand edit.'),
      clearEdits: z.boolean().optional().describe('Drop every hand edit and show the found beats.'),
    })
    .strict(),
  async run(input, ctx) {
    if (!input.edits && !input.undo && !input.clearEdits) throw new Error('Send edits, undo: true or clearEdits: true.')
    await ctx.desktop().requireCapability('beat-grid', 'editing a beat grid')
    const r = await ctx.desktop().post<BeatGridAnswer>('/agent/timeline/beats/edit', {
      ...(await beatTargetBody(ctx, input)),
      ...(input.undo ? { undo: true } : input.clearEdits ? { clearEdits: true } : { edits: input.edits }),
    })
    return okWith(r, `Saved. ${beatGridWords(r)}`)
  },
}

/** Mirrors slate's src/shared/musicFit.ts (lockstep check 12): the lengths a song can be cut to, in seconds. */
const FIT_RANGE = { min: 3, max: 1800 } as const

export const fitMusic: Operation<{ projectId: string; clipId: string; seconds?: number; dryRun?: boolean }> = {
  id: 'slates_fit_music',
  billable: false,
  description:
    "Make a song an exact length by cutting on its bars and keeping its opening and real ending. Newer apps refuse when a file with speech or singing would change speed by more than half a percent unless it is marked as a song (its name starts with 'Song:'). Only suggest a song label if the person said it is a song. Use it instead of fading a song out or trimming its end. With dryRun it writes nothing, so you can compare lengths by match, how alike the two sides of each join sound (0 to 1). Tell the person summary. The result is ordinary clips; run it again on any of them for another length. It finds the beats first when there are none, which downloads a small model once. checkpointId is the way back (slates_timeline_restore). Free.",
  input: z.object({
    projectId: z.string().uuid(),
    clipId: z.string().uuid().describe('Any clip of the song, on a sound track.'),
    seconds: z.number().min(FIT_RANGE.min).max(FIT_RANGE.max).optional().describe('How long. Left out: it ends where the video does.'),
    dryRun: z.boolean().optional().describe('True plans it and writes nothing.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('music-fit', 'fitting music to a length')
    const r = await ctx.desktop().post<{ summary: string }>('/agent/timeline/fit-music', input)
    return okWith(r, r.summary)
  },
}

export const cutToBeats: Operation<{
  projectId: string; musicClipId: string; trackId?: string; mode?: 'snap' | 'split'; on?: 'beat' | 'downbeat'
  every?: number; fromFrame?: number; toFrame?: number; reachFrames?: number
}> = {
  id: 'slates_cut_to_beats',
  billable: false,
  description:
    "Cut a track to the music, so its cuts land on the beats of a music clip's grid. mode snap (default) rolls each existing cut on the track (two clips that meet) to the nearest chosen beat within reachFrames (default half a beat), so the edit keeps its order and its length; mode split cuts the track's clips at every chosen beat. on downbeat uses only the first beat of each bar; every 2 takes every second one; fromFrame and toFrame hold it to a stretch of the timeline. trackId names the track (default: the first unlocked video track with clips). Read the grid first (slates_get_beat_grid) and fix any lowConfidence span it lists, or cuts land on wrong beats. Returns the clips written, cuts (clipId, fromFrame, toFrame), skipped (each cut left where it was, and why) and beatFrames. Free.",
  input: z
    .object({
      projectId: z.string().uuid(),
      musicClipId: z.string().uuid().describe('The music clip on the timeline whose beats the cuts land on.'),
      trackId: z.string().uuid().optional().describe('The track to cut. Default: the first unlocked video track with clips.'),
      mode: z.enum(['snap', 'split']).optional().describe('snap: move the existing cuts onto beats (default). split: cut the clips at every chosen beat.'),
      on: z.enum(['beat', 'downbeat']).optional().describe('Every beat (default) or only downbeats.'),
      every: z.number().int().min(1).max(64).optional().describe('Use every Nth chosen beat. Default 1.'),
      fromFrame: z.number().min(0).optional().describe('Only beats from this timeline frame on.'),
      toFrame: z.number().min(0).optional().describe('Only beats up to this timeline frame.'),
      reachFrames: z.number().min(0).optional().describe('snap: how far a cut may move to reach a beat, in frames. Default half a beat.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('beat-grid', 'cutting to the beat')
    const r = await ctx.desktop().post<{ cuts: Array<{ clipId: string; fromFrame: number; toFrame: number }>; skipped: Array<{ reason: string }> }>('/agent/timeline/cut-to-beats', input)
    const split = input.mode === 'split'
    const skipped = r.skipped.length ? ` ${r.skipped.length} left where ${r.skipped.length === 1 ? 'it was' : 'they were'}: ${r.skipped[0].reason}.` : ''
    return ok(r, `${split ? 'Cut at' : 'Moved'} ${r.cuts.length} ${split ? 'beat' : 'cut'}${r.cuts.length === 1 ? '' : 's'}${split ? '' : ' onto the beat'}.${skipped}`)
  },
}

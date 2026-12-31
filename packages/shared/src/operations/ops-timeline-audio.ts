import { DesktopTimeoutError, SlatesDesktopClient } from '../clients/desktop.js'
import { type Doubt, Pauses, agreedPauses, doubtfulPauses, rangesInsideWords } from './speech-cuts.js'
import { type Word, placesOf } from './speech.js'
import { z } from 'zod/v3'
import { ATTACK_ALIGN_MODES, AUDIO_TONE, type AttackAlign, type BeatTargetInput, CHARACTER_VOICES, type Operation, PRO_AUDIO, SOUND_EDGE_FIELDS, SOUND_SIDES, type SoundEdges, type TimelineView, asksSoundEdges, attackAlignInput, attackAlignOf, beatTargetBody, loudnessTargetInput, ok, okWith, requireActionFields, requireLoudnessTarget, requireNamedCut, requireSoundPrecision, resolveAssetRefs, soundEdgesInput, throwIfCancelled } from './ops-core.js'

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
    "Cut words or pauses out of a video or audio clip on the timeline by its transcript, as Cut on the clip's Transcript page does: each stretch leaves the clip, which splits around it, and the gap closes (ripple), at the clip's own in point and speed. Name words by their index in slates_get_asset_transcript's words (from and to, inclusive), pauses by the index of the word each follows, or stretches of the file's own seconds. A word's cut reaches up to 60 ms before it and 100 ms after it into silence, never into a neighbouring word; a pause loses only the middle of its silence, measured in the sound as well as the word times, with 150 ms left either side, so no quiet ending is lost. The clear ones are cut; one with something audible in it, or in a room too loud to tell, is left and named with its times, and confirmPauses, repeating those times, cuts it once the person agrees. Send ranges only inside silence by the word times: one that lands in a word is named back to you. The clip's linked sound and the captions heard from it are cut the same way; trackIds adds more tracks (a picture above it, a music bed) to keep in sync; linked false cuts only the clip's track. Words an earlier cut left in later pieces are found there. Transcribe a talking clip before you cut it: slates_get_audio_analysis finds quiet, and a quiet word ending is quiet. Returns the clips written, ids deleted, durationFrames, each stretch cut in timeline seconds (latest first), removedSec, and timing: aligned words land within a frame or two, recognizer words within about a quarter second (transcribe again with force first). Free. Requires transcript-cut; update Slates on capability refusal.",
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
    "Bring back words a cut took out: a line a first cut left out, a filler, a word somebody cut by hand. They play again in their place, as a clip of their own with captions, and everything after moves along, as one undo step. Take from and to from the leftOut of slates_make_first_cut, or from slates_get_asset_transcript. It refuses, in words, when the words still play or more than one cut took them out. Free. Requires put-back-words; update Slates on capability refusal.",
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
    "Show a picture or a video (b-roll) over words somebody says, exactly as long as they say them: silent, in front of the speaker and behind captions, and held to the speaker's clip, so later cuts carry it along. Read the words with slates_get_asset_transcript, then pick footage the project already has that shows what the line says; one on a jump cut hides it. Look at a frame with slates_render_timeline_frames before you say it is done. To try another, send the last one's clipId as replace. short: true means the video ended before the words did. Free. Requires cover-words; update Slates on capability refusal.",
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
    "Edit raw footage of somebody talking to the camera into a first cut on a new timeline: each line once, its last full try, with retakes, filler words and long pauses out and captions on. Runs on the user's computer; the first call on a file transcribes it, about 1 minute for 30 minutes of film. The files are never cut. Read the result with slates_get_timeline before you say it is done: it keeps what it is unsure of, so look for a line that is still there twice. leftOut is every line it dropped, and slates_put_back_words brings one back. captions: false means they could not be made (slates_add_captions). To cut words or pauses out of a clip already on the timeline, use slates_cut_by_transcript. Free. Requires first-cut; update Slates on capability refusal.",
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
    "Read a music file's beat grid, to check it before cutting to it: every beat in the file's own seconds with its downbeat flag and a confidence from 0 to 1 (hand-placed beats read 1), a summary (BPM, beats a bar, the tempo sections, whether the tempo changes), lowConfidence (the spans to check: runs of unsure beats, and gaps where the tempo says a beat belongs) and the hand edits kept on it. With a clipId it also gives onTimeline: where each beat lands on the cut, in frames, at the clip's in point and speed. picture true saves a PNG of the grid over the waveform (downbeats bright with bar numbers, unsure beats amber) and returns its path; fromSec and toSec frame a stretch. Look at it to judge a span. Never finds beats: beats null with a hint means none yet (slates_find_beats, free). Fix a wrong beat with slates_edit_beat_grid. Requires beat-grid; update Slates on capability refusal.",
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
    "Find a music file's beats, downbeats and tempo on the user's machine, as Find beats in the clip's Inspector does. Free: it spends no credits and nothing leaves the machine. The first run downloads the beat model once (the result's downloadedModelMB says how much) and can take a few minutes; if the call times out, the desktop keeps working, so read slates_get_beat_grid before trying again. Hand edits already on the grid are kept and applied over the new beats. Returns the grid as slates_get_beat_grid does; read its lowConfidence spans before you cut. Requires beat-grid; update Slates on capability refusal.",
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
    "Correct a music file's beat grid by hand, as the Beat grid controls in the clip's Inspector do: shift the whole grid (sec), set the downbeat (the beat at a second starts a bar; beatsPerBar sets the meter), lay a tempo over a span (fromSec, toSec, bpm; it works with no grid yet, so a known tempo needs no detection), or add, move or delete one beat. Times are the file's own seconds, as slates_get_beat_grid gives them; a beat is named by the nearest one within 0.15 s. Edits apply in order and are kept: finding the beats again never overwrites them. undo takes back the last edit; clearEdits drops them all. The marks on the clip and the snapping follow at once. Free. Returns the grid as slates_get_beat_grid does. Requires beat-grid; update Slates on capability refusal.",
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
    "Make a song an exact length by cutting on its bars and keeping its opening and real ending. Newer apps refuse when a file with speech or singing would change speed by more than half a percent unless it is marked as a song (its name starts with 'Song:'). Only suggest a song label if the person said it is a song. Use it instead of fading a song out or trimming its end. With dryRun it writes nothing, so you can compare lengths by match, how alike the two sides of each join sound (0 to 1). Tell the person summary. The result is ordinary clips; run it again on any of them for another length. It finds the beats first when there are none, which downloads a small model once. checkpointId is the way back (slates_timeline_restore). Free. Requires music-fit; update Slates on capability refusal.",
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
    "Cut a track to the music, so its cuts land on the beats of a music clip's grid. mode snap (default) rolls each existing cut on the track (two clips that meet) to the nearest chosen beat within reachFrames (default half a beat), so the edit keeps its order and its length; mode split cuts the track's clips at every chosen beat. on downbeat uses only the first beat of each bar; every 2 takes every second one; fromFrame and toFrame hold it to a stretch of the timeline. trackId names the track (default: the first unlocked video track with clips). Read the grid first (slates_get_beat_grid) and fix any lowConfidence span it lists, or cuts land on wrong beats. Returns the clips written, cuts (clipId, fromFrame, toFrame), skipped (each cut left where it was, and why) and beatFrames. Free. Requires beat-grid; update Slates on capability refusal.",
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
    "Check whether the music still dips under the speech: read the auto duck on a track or clip without changing it. duck is null when there is none, else its settings, dips (how many), `lanes` (the tracks that set it off), changedByHand (the dips a person changed) and outOfDate. outOfDate: true means the speech has moved since the dip was written: run slates_auto_duck with only the track or clip to bring it back in line. Check it before an export if you moved any voice clip. Free. Requires audio-mix; update Slates on capability refusal.",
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
    "First read slates_get_prompting_guide (topic: slates-cuts). Dip music under speech, as the track's Auto duck does: a music track (trackId) or one clip (clipId) drops by duckDb wherever another track speaks, read from the transcripts (a clip with no transcript counts as speech for its whole sound). attackSec and releaseSec shape the dip, holdSec keeps it down past each word, bridgeSec joins gaps shorter than that. Written as one effect on the track or clip; off: true takes it away. Call it again after you move, trim or replace any voice clip: it follows the speech, keeps its settings and leaves alone any dip the person changed by hand (a desktop without audio-mix goes back to the defaults instead, so send the settings again there). triggerTrackIds leaves out tracks of effects or room sound. Returns dips, the number of dips, keptByHand, how many the person changed and this left alone, and duck, as slates_get_auto_duck reads it. Transcribe the voice first for word-tight dips (slates_transcribe_asset, free). Free. Requires audio-suite; update Slates on capability refusal.",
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
    "List the sound effects that come with Slates (the curated Stock SFX pack: impacts, whooshes, risers and suckbacks, downers, clicks, quiet foley, stings) and the user's saved My SFX. Free: 0 credits, on this machine, instant. Each sound gives id, name, category, tags, durationSec, attackSec, peakSec and its source. Check here before generating a sound effect: offer the user these first, and a paid generated one only for a sound the pack lacks. Filter by category, tag, words (q) or longest length; includeMine false leaves out My SFX. Place one with slates_add_stock_sfx. Requires stock-sfx; update Slates on capability refusal.",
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
    "Put a Stock SFX or My SFX sound (an id from slates_list_stock_sfx) on the timeline so its hit lands on targetSec: a cut, a beat or a motion landing. align attack (the default for a hit; a bed defaults to start), start or peak. It goes on the first free audio track, or trackId, and joins the project as an audio card the first time, reused after. Free: 0 credits. Answers clipId, assetId, assetCode, trackId, timelineStartSec, alignedTargetSec, attackSec, alignMode and trimmed (the in-point moved because the lead-in would start before 0). Move it later with slates_edit_timeline_clips (move, align, targetSec). Requires stock-sfx; update Slates on capability refusal.",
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
    "Save a project's audio asset into My SFX, as Save to my SFX on its card does: kept for every project on this computer with its attack and tags, listed by slates_list_stock_sfx and placed by slates_add_stock_sfx at 0 credits. Bank a generated sound effect that came out well, so it is paid for once. Saving the same sound again updates its row. Free. Requires stock-sfx; update Slates on capability refusal.",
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
    "Isolate the voice in a clip: lift the speech out of traffic, wind, a crowd, a fan or a noisy room, as the Inspector's Isolate voice does. It runs on this machine, on the whole source file (a few seconds a minute of sound), and the original file is untouched; the cut and the export then play the isolated voice mixed with the clip's own sound by amount, before the clip's effects. Asking again for the same file runs nothing, so call again to change amount, or if a long one timed out. A picture whose sound is its own clip answers with that clip. Stronger than the denoise effect, which only quietens the gaps between words. Returns the clip, engineUsed, cachePath and noiseReductionDb, how far the noise dropped. Free. Requires pro-audio; update Slates on capability refusal.",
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
    "Even out a voice, as the Inspector's Level dialogue does: each spoken phrase is brought toward one loudness, like a hand on the fader. Only speech is measured, so breaths, pauses and room tone are never turned up. Name trackId to match every unmuted clip on a track to the same loudness (a voiceover or VSL cut from many takes), or clipId for one. It writes a keyed gain on each clip (the effect with id dialogue-leveler, before any compressor, de-esser, limiter or voice_enhance), which splits, trims and moves keep; leave its leveler in when you send a clip's effects back. Run slates_isolate_voice first on noisy sound; run this again after changing a clip's sound or speed. Returns clipsLeveled, phraseCount, beforeSpreadDb and afterSpreadDb (how far apart the phrases are), maxBoostAppliedDb, maxCutAppliedDb, engineUsed and each clip's loudness, never the keys. Free. Requires dialogue-leveler; update Slates on capability refusal.",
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
    "Make a voice or a whole mix sound finished in one call: it listens to the sound and sets every effect to suit it. Use this first for a voiceover, talking head, VSL, ad or podcast, and pick by the recording, not by the effect. standardize-dialogue (Make voice clear) for any raw talking video: voice isolation on a clip or across a track, EQ, the dialogue level, a compressor, a de-esser, and a limiter on the master at the chosen loudness. echoey-room (Phone in an echoey room) for a phone or webcam in a hard, bare room: voice isolation on a clip or across a track, the room turned down between words, and a limiter on the master. podcast-dialogue (Podcast or interview) for a long talk: warmer and firmer, no isolation, no limiter. voice-over for a dry read close to a good microphone, no isolation, no limiter. master-broadcast (Finish the mix, with master: true) last, once every track sounds right. deeper-voice to phone-voice change who a voice sounds like, and own-voice undoes that: only when asked, for the app has no button for them, and never as a fix for a person talking. presetId also takes a saved voice's id or name; one made on this person's own microphone beats any preset (slates_list_saved_voices). Name a track's trackId for a voice cut from many takes: the chain goes on the track, and each clip is leveled. It replaces the EQ, Voice tone, de-esser and compressor there and keeps other effects, each still editable with slates_update_clip, slates_update_timeline_track or slates_update_timeline_settings. Returns the effects written, calibrations, leveled, and notIsolated (clipId, name and reason for each clip it could not isolate). A long track may pass the 300-second wait: call again and it continues. Slates 1.6.27 and older use -14 LUFS on the master. Returns checkpointId, which slates_timeline_restore goes back to. Free. Requires audio-presets; update Slates on capability refusal.",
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
    "Set one compressor, de-esser, limiter or hum remover by listening to the sound that plays into it, as its Auto button in the Inspector does. compressor: about 3 dB off the loudest words, and the level given back. de_esser: at the frequency the voice's s is loudest, taking more off the harsher the s stands over the voice (4 to 9 dB, heard.cutDb). limiter: uses the chosen loudness on the master and 2 LU below it on a clip or track, with the chosen target's true-peak ceiling. Slates 1.6.27 and older use -14 LUFS on the master, -16 on a clip or track, and a -1 dB true-peak ceiling. dehum: for a recording that buzzes or hums, whether the mains are 50 or 60 Hz, how far up the buzz goes and how deep to cut, which is safer than guessing the country; 'There is no hum in this sound' is an answer, not a failure: the noise is something else, so use slates_isolate_voice on a voice. With no such effect there it adds one, last, and a dehum first. It replaces that effect's values and their keys. Run it again after changing the sound before it. For a whole chain use slates_apply_audio_preset. Returns calibration (params, and what it heard in dB or LUFS) and the effects there now. Free. Requires audio-presets; update Slates on capability refusal.",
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
    "List the voice sounds this person saved for their own recordings (own: true), then the built-in presets, each named for a kind of recording, with what is in each in plain words. Read it before you build a voice's effects by hand: a sound saved on this person's own microphone beats any preset. Put one on with slates_apply_voice. For the voices that read text aloud, use slates_list_voices. Free. Requires saved-voices; update Slates on capability refusal.",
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
    "Save how a person's voice sounds on a clip or track, under a name, to use on their next recording in any project. It keeps voice isolation, the effects in order, Level dialogue's settings and how loud the voice was recorded, which is how the next recording is matched. Automation, dips under speech, volume and loudness matches belong to one cut and are not kept. After you build a voice sound the person likes, offer to save it. save needs name; update needs voice, and answers was, the voice as it stood before: slates_edit_voice (restore) takes it back. It listens to the sound first, about a minute for each few minutes of speech. Free. Requires saved-voices; update Slates on capability refusal.",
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
    "Make a new recording sound like the same person did last time: put a saved voice on it, even when it was recorded quieter or louder. It listens to the take, sets one gain first (Match level) so every setting after it holds the voice as it did when saved, then corrects what is left. On a track every clip is matched, one gain for each recording. A built-in preset's id or name works too. Read voice.notes and tell the person what it says: a take too quiet or too noisy will not sound quite the same (gainDb under wantedDb is one too quiet to reach). Returns the effects written and checkpointId, which slates_timeline_restore goes back to. Free. Requires saved-voices; update Slates on capability refusal.",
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
    "Rename or delete a saved voice sound, or bring back one that was just changed or deleted. Clips that already have the sound keep it. delete answers deleted, the whole voice: keep it until the person is happy, because restore needs it and there is no other way back. Free. Requires saved-voices; update Slates on capability refusal.",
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
    "Copy the sound effects of one clip, track or the whole mix onto others in one edit, in place of what they had. Use it when one clip sounds right and its neighbours came from the same recording. The settings go over as they are: for a recording that is quieter or louder use slates_apply_voice, which matches it first. An auto duck dip and a dialogue level are never copied, and a target keeps its own. leftOut says why any clip named was not written, and checkpointId is the way back (slates_timeline_restore). For colour, framing or a clip's volume and fades, use slates_paste_clip_settings. Free. Requires effects-copy; update Slates on capability refusal.",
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
    "Line up cameras and the recorder or microphone that ran beside them by their sound, as the timeline's Sync audio button does. Use it for multi-camera and separate-sound shoots. Name clipIds, or referenceClipIds (what stays) and targetClipIds (what lines up with it), or neither for every camera and recorder on the cut. A camera against a recorder: the picture stays, and its own piece of the recording goes under it to the sample, linked; the recording's clip is cut into those pieces. A camera against a camera: the target moves to the reference and keeps its own speed, so drift between two cameras is measured (driftPpm) and not corrected (offsetOnly: true). Between a camera and a recorder, clock drift past half a frame over a clip is played out by the recording's speed (driftCorrected); under a minute of shared sound no drift can be read. A recorder that ran for only part of a take goes under that part, and the camera keeps its own sound playing (partialCoverage, coveredRange in frames). A clip under 5 seconds, or one it is not sure of, is left in place: never move those by guesswork, ask instead. It runs on this machine, a few seconds for ten minutes of sound. Returns summary (one line to tell the user), matched, uncertain and unmatched (each clip's offsetMs into the reference's file, driftPpm, roughPeakRatio, windowAgreement, and reason when left), driftPpmByPair, and checkpointId, which slates_timeline_restore goes back to. Free. Requires waveform-sync; update Slates on capability refusal.",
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

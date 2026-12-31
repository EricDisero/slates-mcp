import { SlatesDesktopClient } from '../clients/desktop.js'
import { clearable } from './clip-merge.js'
import { frameRateName } from './frame-rates.js'
import { joinPictures, JOINS_ASKED_FOR } from './join-pictures.js'
import { absolutePath, localFile, ok, type Operation, type OperationContext, type OperationResult, withoutNulls } from './op-contract.js'
import { describeSpeech, speechOf } from './speech-cuts.js'
import { agentSchema } from './surface.js'
import { audioEffectList, clipGradeInput, clipPanel, type CutOptions, cutOptionsInput, deliveryInput, exportTimelineTarget, gridBindingInput, requireDeliveryEncoding, requireNamedCut, sharedEffectsInput, timelineFrames, type TimelinePlace, type TimelineView, type TracksWithClips } from './timeline-inputs.js'
import { z } from 'zod/v3'

interface ListedTimeline {
  id: string; name: string; width: number; height: number; frameRate: number
  tracks: TracksWithClips; delivery?: unknown; taxonomy?: unknown
}

/** The timeline the window shows, when the desktop can say. */
async function openTimelineId(desktop: SlatesDesktopClient): Promise<string | undefined> {
  if (!(await desktop.hasCapability('selection'))) return undefined
  return desktop.get<{ timeline?: TimelinePlace | null }>('/agent/selection').then((r) => r.timeline?.timelineId, () => undefined)
}

export const listTimelines: Operation<{ projectId: string }> = {
  id: 'slates_list_timelines', description: "List the independent named cuts in a project (not a slot's alternative timelines: slates_get_variants names those). Each has its id, name, size, frame rate, length and clip count, its delivery and naming when set, and onScreen for the one open in the window; slates_get_timeline has the clips. Use the selected timelineId for edits, builds and exports.",
  input: z.object({ projectId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('named-cuts', 'named cuts')
    const [{ timelines }, open] = await Promise.all([
      ctx.desktop().get<{ timelines: ListedTimeline[] }>('/agent/timelines', input),
      openTimelineId(ctx.desktop()),
    ])
    return ok({
      timelines: timelines.map(({ id, name, width, height, frameRate, tracks, delivery, taxonomy }) => ({
        id, name, width, height, frameRate, durationSec: Math.round((timelineFrames(tracks) / frameRate) * 100) / 100,
        clips: tracks.reduce((sum, track) => sum + track.clips.length, 0),
        ...(id === open ? { onScreen: true } : {}), ...(delivery ? { delivery } : {}), ...(taxonomy ? { taxonomy } : {}),
      })),
    })
  },
}

export const saveTimeline: Operation<{ projectId: string; timelineId?: string; copyFrom?: string; name: string } & CutOptions> = {
  id: 'slates_save_timeline', description: 'Make a new timeline (a named cut), copy a whole one, or rename the explicit timelineId, with optional delivery, naming taxonomy and explicit variant grid bindings. Existing cuts and the legacy default stay intact. New fields require ad-variant-export; null clears them. Read delivery ids and dimensions from slates_get_variant_grid; never infer slot roles from labels. To make another version of an ad, copy the timeline with copyFrom and change the copy; do not rebuild it clip by clip.',
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    copyFrom: z.string().min(1).optional().describe('A timeline or checkpoint id of this project: the new timeline is a full copy of it (tracks with their levels and effects, clips, keyframes, transitions, markers, size, export settings). delivery, taxonomy and gridBinding sent along replace the copy\'s. Not with timelineId.'),
    name: z.string().min(1), ...cutOptionsInput,
  }).refine((d) => !d.copyFrom || !d.timelineId, { message: 'copyFrom makes a new timeline: leave timelineId out', path: ['copyFrom'] }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('named-cuts', 'named cuts')
    if (input.delivery !== undefined || input.taxonomy !== undefined || input.gridBinding !== undefined) {
      await ctx.desktop().requireCapability('ad-variant-export', 'cut delivery, naming and grid bindings')
    }
    await requireDeliveryEncoding(ctx.desktop(), input.delivery)
    // An older desktop ignores copyFrom and makes an empty timeline.
    if (input.copyFrom) await ctx.desktop().requireCapability('timeline-copy', 'copying a whole timeline')
    return ok(withoutNulls(await ctx.desktop().post('/agent/timelines', input)))
  },
}

/** What can be picked, not what is on the timeline: the same on every read, so it is sent when asked for. */
const TIMELINE_LISTS: readonly string[] = ['transitionKinds', 'audioEffects', 'eq', 'textStyles', 'textFonts', 'captionPalette', 'safeArea', 'audioBitrates', 'speedRampRange']

/** Fields too long for every tool that takes them: their one home, sent when named. */
const FIELD_GUIDES = ['effects', 'grade', 'panel', 'delivery', 'gridBinding', 'returns'] as const

const FIELD_GUIDE_SCHEMAS: Record<(typeof FIELD_GUIDES)[number], unknown> = {
  effects: audioEffectList,
  grade: clearable(clipGradeInput),
  panel: clearable(clipPanel),
  delivery: deliveryInput,
  gridBinding: gridBindingInput,
  returns: sharedEffectsInput,
}

const fieldGuide = (name: (typeof FIELD_GUIDES)[number]) => agentSchema(FIELD_GUIDE_SCHEMAS[name], true)

/** Only the lists asked for by name. How to write a field is ours, so it needs no app. */
async function namedLists({ lists, ...cut }: { projectId: string; timelineId?: string; lists: string[] }, ctx: OperationContext): Promise<OperationResult> {
  const guides = FIELD_GUIDES.filter((name) => lists.includes(name)), picked = lists.filter((name) => TIMELINE_LISTS.includes(name))
  const sent: Record<string, unknown> = Object.fromEntries(guides.map((name) => [name, fieldGuide(name)]))
  if (picked.length) {
    await ctx.desktop().requireCapability('timeline', 'timeline editing')
    await requireNamedCut(ctx.desktop(), cut.timelineId)
    const read = await ctx.desktop().get<Record<string, unknown>>('/agent/timeline', cut)
    for (const name of picked) sent[name] = read[name] ?? 'This version of Slates sends no such list. Update Slates.'
  }
  return ok(sent)
}

export const getTimeline: Operation<{ projectId: string; timelineId?: string; objectWipes?: boolean; lists?: boolean | string[]; joinPictures?: number }> = {
  id: 'slates_get_timeline',
  description:
    'Get (or lazily create) a named editing timeline, or the stable legacy default when timelineId is omitted, with all tracks, clips, markers, and a flat clipIndex mapping every clip back to its source asset (assetId + code + label). Frames are the unit of time; durationSec is provided. Call this before adding, reordering, or removing clips, and before exporting — it tells you the timeline id, frame rate, resolution, and current end frame. A field left out is at its default. hideLost on a clip that hides something says from when to when it was lost, so the whole picture is hidden there, naming which of several (panel.hide.also[0]). hideOff: where its keys take Hide to 0, so what it hides shows. Mend a loss, best first: a face with a subject mask as its cover (slates_mask_subject, then slates_update_clip); a plate, a sign or a screen with slates_track_motion and continues. A clip whose file has or needs a proxy carries proxy (needed with a reason, making, ready, failed; playsSlowly when the monitor measured it stuttering); notices, printed first, name the clips that may show no picture or play slowly: tell the user and offer the proxy, making one only on their yes. eqs reads every EQ on a clip, a track or the master as its bands, each with its id, and its level in dB by octave. objectWipes: true adds objectWipes: candidates, the cuts a subject crossing the frame could carry as an object wipe, best first, each with its confidence, the transition to add and the trim that puts the crossing on the cut (make the trim with slates_edit_timeline_clips in the trim’s mode: roll where the other clip has the media to give, else ripple; then slates_add_transition); and unmasked, the clips at a cut whose footage has no subject mask yet: make the mask of what moves there and ask again. lists adds what can be picked: transition kinds, title styles and fonts, safe areas; or alone, how to write a clip\'s effects or grade.',
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    objectWipes: z.boolean().optional().describe('Also find object wipes: cuts a moving subject could carry, read from the subject masks the clips already have.'),
    lists: z.union([z.boolean(), z.array(z.enum([...FIELD_GUIDES, ...TIMELINE_LISTS])).min(1)], { errorMap: () => ({ message: `true, or a list of any of these: ${[...FIELD_GUIDES, ...TIMELINE_LISTS].join(', ')}` }) }).optional().describe(`What can be picked, with defaults and ranges: true adds ${TIMELINE_LISTS.join(', ')}; names send only those, without the timeline. Field schemas (${FIELD_GUIDES.map(n => `"${n}"`).join(', ')}) explain every control, range and option. Ask once, before writing one or adding a transition, title or captions.`),
    joinPictures: z.number().int().min(1).optional().describe(`Also draw the sound at the speech joins, ${JOINS_ASKED_FOR} at a time, the doubtful ones first: 1 for the first, then the number the last answer names. Look at them before you call speech cut well.`),
  }).refine((d) => !Array.isArray(d.lists) || (!d.objectWipes && !d.joinPictures), { message: 'named lists come alone: ask for objectWipes or joinPictures in another call', path: ['lists'] }),
  async run(input, ctx) {
    if (Array.isArray(input.lists)) return namedLists(input as { projectId: string; timelineId?: string; lists: string[] }, ctx)
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline', 'timeline editing')
    await requireNamedCut(desktop, input.timelineId)
    if (input.objectWipes) await desktop.requireCapability('matte-transitions', 'object wipes')
    const r = await desktop.get<TimelineView & { success: boolean }>('/agent/timeline', {
      projectId: input.projectId, timelineId: input.timelineId, ...(input.objectWipes ? { objectWipes: 'true' } : {}),
    })
    const t = r.timeline ?? {}
    const clipCount =
      r.clipIndex?.length ??
      (t.tracks ?? []).reduce((n, tr) => n + (tr.clips?.length ?? 0), 0)
    const durationSec = t.durationSec ?? r.durationSec
    const dims = t.width && t.height ? `${t.width}x${t.height}` : '?'
    const notices = (r as { notices?: string[] }).notices ?? []
    // A null says a field is at its default, and more than half of an answer was nulls.
    const view: Record<string, unknown> = withoutNulls(Object.fromEntries(Object.entries(r).filter(([key]) => input.lists || !TIMELINE_LISTS.includes(key))))
    if (!input.lists) view.listsLeftOut = `${TIMELINE_LISTS.join(', ')}: pass lists: true to read them.`
    const check = await speechOf(desktop, input), speech = describeSpeech(check)
    const joins = input.joinPictures ? await joinPictures(desktop, check, input.joinPictures, JOINS_ASKED_FOR) : null
    const read = ok(
      view,
      (notices.length ? `Notices:\n${notices.map((n) => `- ${n}`).join('\n')}\n\n` : '') +
        `Timeline for project ${input.projectId}: ${clipCount} clip(s) on ${t.tracks?.length ?? '?'} track(s), ` +
        `${durationSec ?? '?'}s at ${t.frameRate ? frameRateName(t.frameRate) : '?'} fps, ${dims}.\n\n` +
        (speech ? `${speech}\n\n` : '') +
        (joins ? `${joins.text}\n\n` : '') +
        JSON.stringify(view)
    )
    return joins ? { ...read, images: joins.images } : read
  },
}

// ── The recorder (slate's routes-recorder.ts and src/shared/recorder.ts, lockstep check 12) ─

const RECORDER = 'the recorder'

interface RecorderAnswer {
  phase: 'off' | 'waiting' | 'starting' | 'counting' | 'recording' | 'paused' | 'saving'
  seconds: number
  recording: string[]
  /** While it waits for the person: what it is filled in with. */
  ready?: string[]
  saved?: { clips: { assetId?: string }[]; clipIds: string[]; note?: string }
  error?: string
  next?: string
  startFrame?: number
  playsTimeline?: boolean
}

interface RecordFrom { id: string; name: string }

interface RecorderSources { screens?: RecordFrom[]; cameras?: RecordFrom[]; microphones?: RecordFrom[]; computerSound?: string; blocked?: string }

/** Director reads only the text, so the ids a start needs are in it. */
const describeSources = (s: RecorderSources): string => {
  const list = (what: string, from: RecordFrom[] = []): string => `${what}: ${from.map((d) => `${d.name} (${d.id})`).join(', ') || 'none'}.`
  return [list('Screens and windows', s.screens), list('Cameras', s.cameras), list('Microphones', s.microphones), s.computerSound && `Computer sound: ${s.computerSound}.`, s.blocked].filter(Boolean).join(' ')
}

const RECORDED_WORDS: Record<string, string> = { mic: 'microphone', computer: 'computer sound' }

/** `asked`: what this start asked for. An older app does not say what its waiting recorder is filled in with. */
const describeRecorder = (r: RecorderAnswer, asked: string[] = []): string => {
  const at = `${Math.round(r.seconds)} s`, what = (r.phase === 'waiting' ? r.ready ?? asked : r.recording ?? []).map((kind) => RECORDED_WORDS[kind] ?? kind).join(', ')
  const now = r.phase === 'waiting' ? `NOT recording yet: the recorder is open${what ? `, ready to record ${what},` : ''} and waits for the person to press Start recording.`
    : r.phase === 'starting' || r.phase === 'counting' ? `Starting: ${what}.`
    : r.phase === 'recording' ? `Recording ${what}, ${at} so far.`
    : r.phase === 'paused' ? `Paused at ${at} (${what}).`
    : r.phase === 'saving' ? 'Saving the recording: read slates_get_recorder again until it is off.'
    : 'Not recording.'
  const { saved } = r, n = saved?.clipIds.length ?? 0, files = saved?.clips.flatMap((c) => c.assetId ?? []).join(', ')
  // Saved comes first: an app from before also calls a take it saved failed when a device dropped out of it.
  const last = r.phase !== 'off' ? (r.error ? ` ${r.error.replace(/\.?$/, '.')}` : '') : saved ? ` The last one is saved${n ? `, ${n} ${n === 1 ? 'clip' : 'clips'} on the timeline: ${saved.clipIds.join(', ')}` : ` in Media, not on the timeline${files ? `: ${files}` : ''}`}.${saved.note ? ` ${saved.note}` : ''}`
    : r.error ? ` ${r.error.replace(/\.?$/, '.')}` : ''
  const frame = r.startFrame === undefined ? 'the playhead' : `frame ${r.startFrame}`
  const plays = r.phase === 'off' || r.playsTimeline === undefined ? '' : r.playsTimeline ? ` The timeline plays from ${frame}.`
    : r.phase === 'recording' || r.phase === 'paused' ? ' The timeline is not playing.' : ` The timeline has nothing after ${frame}, so nothing plays.`
  return `${now}${plays}${last}${r.next ? ` ${r.next}` : ''}`
}

export const getRecorder: Operation<{ sources?: boolean }> = {
  id: 'slates_get_recorder',
  billable: false,
  description:
    "See whether Slates is recording the screen, camera, microphone or computer sound, for how long, what it is ready to record while it waits for the person (ready), and what the last recording became (saved, with its clips). sources: true also lists what can be recorded: screens and windows, cameras and microphones with their ids, whether computer sound can be had, and blocked, what the computer has turned off, such as a Mac's screen permission.",
  input: z.object({ sources: z.boolean().optional().describe('true: also what there is to record. Ask before slates_start_recording.') }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('recorder', RECORDER)
    const status = await desktop.get<RecorderAnswer>('/agent/recorder/status')
    const sources = input.sources ? await desktop.get<RecorderSources>('/agent/recorder/sources') : undefined
    return ok({ ...status, ...(sources ? { sources } : {}) }, `${describeRecorder(status)}${sources ? ` ${describeSources(sources)}` : ''}`)
  },
}

export const startRecording: Operation<{
  projectId: string; screen?: string; camera?: boolean | string; microphone?: boolean | string; computerSound?: boolean
  playTimeline?: boolean; hideSlates?: boolean; startFrame?: number
}> = {
  id: 'slates_start_recording',
  billable: false,
  description:
    "Record the person's screen, a window, their camera, microphone and computer sound together; each lands on the timeline as its own clip, linked and in sync. Only when the person asked to record, and only the kinds they asked for: it captures them and what is on their screen. Name at least one. The first time in a session each kind is asked for, Slates opens the recorder filled in and answers phase waiting: nothing records until the person presses Start recording, so tell them to. After that it counts down 3 seconds and starts, at the timeline's frame rate. If the recorder already waits for the person, records or saves, it says so and starts nothing. For a voiceover, microphone with playTimeline and no screen plays the timeline as they speak; they should wear headphones. Stop it with slates_control_recording. Free and local.",
  input: z.object({
    projectId: z.string().uuid().describe('Slates shows this project, and the clips go on its timeline.'),
    screen: z.string().regex(/^(screen|window):/).optional().describe('A screen or window id from slates_get_recorder with sources: true.'),
    camera: z.union([z.boolean(), z.string().min(1)]).optional().describe("true for the computer's own default, or a camera's id."),
    microphone: z.union([z.boolean(), z.string().min(1)]).optional().describe("true for the computer's own default, or a microphone's id."),
    computerSound: z.boolean().optional().describe('What the computer plays.'),
    playTimeline: z.boolean().optional().describe('Plays the timeline from startFrame while it records, for a voiceover. Never with screen.'),
    hideSlates: z.boolean().optional().describe("Slates' own window is left out of a recorded screen by default. false shows it, for a film of Slates itself; the first time, that waits for the person's Start."),
    startFrame: z.number().int().min(0).optional().describe('The timeline frame the clips start at; the playhead when left out.'),
  }).strict().refine((d) => !!(d.screen || d.camera || d.microphone || d.computerSound), { message: 'Choose at least one of screen, camera, microphone and computerSound' })
    .refine((d) => !(d.screen && d.playTimeline), { message: 'The timeline cannot play while a screen is recorded. Leave screen out to speak over the cut, or playTimeline out to record the screen' }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('recorder', RECORDER)
    const r = await desktop.post<RecorderAnswer>('/agent/recorder/start', input)
    const asked = [input.screen && 'screen', input.camera && 'camera', input.microphone && 'mic', input.computerSound && 'computer'].filter((kind) => typeof kind === 'string')
    return ok(r, describeRecorder(r, asked))
  },
}

export const controlRecording: Operation<{ action: 'pause' | 'resume' | 'stop' }> = {
  id: 'slates_control_recording',
  billable: false,
  description:
    "Pause, resume or stop the recording under way. A pause is cut out of the clips. stop saves it to Media and the timeline; a long one is still saving when this answers, so read slates_get_recorder until it is off, then saved names the clips; stopped during the countdown, nothing was recorded. To throw the recording away, use slates_delete_recording.",
  input: z.object({ action: z.enum(['pause', 'resume', 'stop']) }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('recorder', RECORDER)
    const r = input.action === 'stop' ? await desktop.post<RecorderAnswer>('/agent/recorder/stop', {})
      : await desktop.post<RecorderAnswer>('/agent/recorder/pause', { paused: input.action === 'pause' })
    return ok(r, describeRecorder(r))
  },
}

export const deleteRecording: Operation<Record<string, never>> = {
  id: 'slates_delete_recording',
  billable: false,
  description:
    "Stop the recording under way and throw it away: nothing is saved, and it cannot be brought back. When this answers it is gone, so another can start. Only when the person says to discard it. To keep it, use slates_control_recording with stop.",
  input: z.object({}).strict(),
  async run(_input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('recorder', RECORDER)
    const r = await desktop.post<RecorderAnswer>('/agent/recorder/stop', { discard: true })
    return ok(r, r.phase === 'off' ? 'Thrown away: nothing was saved. Not recording.' : describeRecorder(r))
  },
}

export const importTimeline: Operation<{ projectId: string; path: string; sequence?: string }> = {
  id: 'slates_import_timeline',
  billable: false,
  description:
    "Open an edit made in Premiere, DaVinci Resolve or Final Cut 7 as a new timeline in this project, from an XML (Final Cut 7 XML, the kind Premiere and Resolve export). Nothing that is already here changes. It uses the media where the file says it is; clips whose file is not there come in as missing, and slates_find_missing_files reconnects them. shows lists what was hidden there and is in the open here: tell the person first. toCheck lists what is on the timeline but not as it was, and notCarried what was left out: tell the person both. It keeps its own frame rate where Slates has it: use the frameRate returned; toCheck says when it differs. Free.",
  input: z.object({
    projectId: z.string().uuid(),
    path: localFile('path', ['xml']).describe('Absolute path of the .xml file.'),
    sequence: z.string().min(1).optional().describe('Which timeline, by name, when the file holds more than one.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('timeline-import', "opening another editor's timeline")
    return ok(await ctx.desktop().post('/agent/timeline/import', input))
  },
}

export const findMissingFiles: Operation<{ projectId?: string; timelineId?: string; foundAt?: string; missing?: string; apply?: boolean }> = {
  id: 'slates_find_missing_files',
  billable: false,
  description:
    "List the project's missing files. Give foundAt (a folder or one file's new place) to preview found, notFound and otherProjects (how many other projects also reconnect). Finding one file finds others that moved with it. Show the preview first. Only apply: true reconnects clips across all those projects and clears Undo on affected timelines. Free. Requires find-missing.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('This or timelineId.'),
    timelineId: z.string().uuid().optional().describe('Any timeline of the project.'),
    foundAt: absolutePath('foundAt').optional().describe("A folder to look in, or the missing file's new place."),
    missing: z.string().min(1).optional().describe('One missing file, by the path it had, when foundAt is a file. Needs foundAt.'),
    apply: z.boolean().optional().describe('true reconnects what was found. Needs foundAt.'),
  }).strict().refine((d) => !!(d.projectId || d.timelineId), { message: 'Pass projectId or timelineId' })
    .refine((d) => d.foundAt !== undefined || (d.missing === undefined && d.apply === undefined), { message: "Give foundAt: the file's new place, or a folder to look in" }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('find-missing', 'finding moved files')
    return ok(await ctx.desktop().post('/agent/timeline/find-missing', input))
  },
}

export const exportTimelineXml: Operation<{
  projectId?: string
  timelineId?: string
  outputPath: string
  overwrite?: boolean
}> = {
  id: 'slates_export_timeline_xml',
  timelineOwnsProject: true,
  description:
    "Export the project's timeline as FCP7/XMEML XML — the file DaVinci Resolve imports directly (File → Import → Timeline) to recreate the edit with references to the original clip media on disk. Use this for DaVinci Resolve or Premiere; current Final Cut Pro requires FCPXML, which this tool does not export. Newer apps write each file's own timecode, switch off muted clips, and export constant speed changes and ramps as Time Remap on picture and sound. In 1.6.27 and older, a ramp's sound plays at one average speed. Each graded shot's colour goes beside the XML as a LUT, named in the clip's comment, because this file format cannot hold a grade: tell the person to put them on in Resolve or Premiere, and what leftOut says a LUT could not hold. A timeline that hides a face or a plate is refused, because the file points at the footage where it still shows: export a video. Never take Hide off yourself. Pass an absolute outputPath ending in .xml; fails if the file exists unless overwrite=true. Use projectId for the default timeline or timelineId for a named cut. If you give both, the timeline must belong to that project.",
  input: z
    .object({
      projectId: z.string().uuid().optional(),
      timelineId: z.string().uuid().optional(),
      outputPath: localFile('outputPath', ['xml'])
        .describe('Absolute path for the XML file, ending in .xml (e.g. C:\\Users\\you\\Videos\\ad.xml or /Users/you/ad.xml).'),
      overwrite: z.boolean().optional(),
    })
    .refine((d) => !!(d.projectId || d.timelineId), {
      message: 'Pass projectId or timelineId',
    }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('export', 'timeline XML export')
    const r = await desktop.post<{ success: boolean; outputPath?: string; looksPath?: string | null; notCarried?: string[]; looks?: Array<{ name: string; clipIds: string[]; leftOut?: string[] }> }>(
      '/agent/timeline/export-xml',
      {
        ...await exportTimelineTarget(desktop, input),
        outputPath: input.outputPath,
        overwrite: input.overwrite,
      }
    )
    const looks = r.looks ?? []
    const left = looks.filter((l) => l.leftOut?.length).map((l) => `${l.name} (${l.leftOut?.join(', ')})`)
    const colour = looks.length
      ? ` The colour is in ${r.looksPath} as ${looks.length} LUT${looks.length === 1 ? '' : 's'}, each named in its clip's comment, to put on by hand.${left.length ? ` Not in a LUT: ${left.join('; ')}.` : ''}`
      : ''
    const lost = r.notCarried?.length ? ` Not in this XML, so tell the person: ${r.notCarried.join(', ')}.` : ''
    return ok(r, `Exported timeline XML to ${r.outputPath ?? input.outputPath}. Import in DaVinci Resolve via File → Import → Timeline.${colour}${lost}`)
  },
}

export const revealFile: Operation<{ path: string }> = {
  id: 'slates_reveal_file',
  description:
    'Open the OS file manager (Explorer/Finder) with the given file selected — use after slates_export_video / slates_export_timeline_xml so the user can see the file you wrote. Absolute path required; the file must exist.',
  input: z.object({ path: absolutePath('path') }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('export', 'revealing files in the file manager')
    return ok(await desktop.post('/agent/reveal-file', input))
  },
}

// The timeline's reads and its colour, copy and mix tools, against a fake desktop:
//   1  each tool sends its route exactly what the route reads, and on a desktop without its token sends nothing and says
//      to update; so does every new field on an older tool
//   2  slates_get_timeline leaves out the pick lists and the empty fields unless asked, and names what it left out
//   3  slates_get_selection's text alone tells two clips of the same footage apart
//   4  a call that lacks only its projectId is told where to read it
//   5  the list of timelines, a new overlay and a first cut answer short; a project tool takes projectId as its id
// Runs against the built package (npm run build -w packages/shared first).
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { ALL_OPERATIONS, SlatesDesktopClient } from '../packages/shared/dist/index.js'
import { DesktopTimeoutError } from '../packages/shared/dist/clients/desktop.js'
import { parseOperationInput } from '../packages/shared/dist/operations/parse-input.js'

const id = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`
const [projectId, clipId, other, timelineId, trackId, assetId] = [1, 2, 3, 4, 5, 6].map(id)
const opOf = (name) => ALL_OPERATIONS.find((op) => op.id === `slates_${name}`)
const parse = (name, input) => {
  const parsed = parseOperationInput(opOf(name), input)
  assert.ok(parsed.ok, parsed.message)
  return parsed.input
}

/** Runs an op against a desktop that lacks `without`; `answers` maps a path to its answer. */
async function call(name, input, { without, answers = {} } = {}) {
  const sent = [], asked = []
  const answer = (method) => async (path, body) => {
    if (path === '/agent/assets') return { assets: [{ id: assetId, code: 'IMG-A8', type: 'image', projectId }] }
    if (path === '/agent/view' && method === 'GET') return { view: null }
    // The voice speed refusal looks the clips up before a paste (operations/voice-speed.ts; tested in voice-speed-check).
    if (path === '/agent/timelines' && method === 'GET' && !answers[path]) return { timelines: [] }
    sent.push({ method, path, body })
    return answers[path] ?? { ok: true }
  }
  const desktop = {
    requireCapability: async (cap) => { asked.push(cap); if (cap === without) throw new Error(`Update Slates for ${cap}`) },
    hasCapability: async (cap) => cap !== without,
    get: answer('GET'), post: answer('POST'),
  }
  const result = await opOf(name).run(parse(name, input), { desktop: () => desktop }).catch((error) => ({ error }))
  return { ...result, sent, asked }
}

{
  assert.deepEqual(parse('list_stock_sfx', { category: 'whoosh', tag: 'dark' }), { q: 'whoosh', tag: 'dark' })
  const search = parseOperationInput(opOf('list_stock_sfx'), { category: 'whoosh' })
  assert.match(search.ignored, /impacts, whooshes, suckbacks-risers, downers-falls, clicks-ui, foley-subtle, stings/)
  assert.deepEqual(parse('list_stock_sfx', { category: 'whooshes' }), { category: 'whooshes' })
  assert.equal(parseOperationInput(opOf('list_stock_sfx'), { category: 'whoosh', q: 'door' }).ok, false)
  const html = { projectId, timelineId, startFrame: 12, endFrame: 60, durationSec: 2, block: 'card' }
  const answers = { '/agent/timeline': { timeline: { id: timelineId, frameRate: 24 } }, '/agent/timeline/add-html-clip': { clipId, trackId } }
  const same = await call('add_html_clip', html, { answers })
  assert.ifError(same.error)
  assert.equal(same.sent.at(-1).body.endFrame, 60)
  assert.ok(!('durationSec' in same.sent.at(-1).body))
  const conflict = await call('add_html_clip', { ...html, endFrame: 61 }, { answers })
  assert.match(conflict.error.message, /disagree/)
  assert.ok(!conflict.sent.some(r => r.method === 'POST'))
  const sound = { projectId, assetId, startFrame: 0, startSec: 0, sourceInFrame: 0, sourceInSample: 0 }
  const precise = await call('add_clip_to_timeline', sound)
  assert.ifError(precise.error)
  assert.equal(precise.sent.at(-1).body.startFrame, undefined)
  assert.equal(precise.sent.at(-1).body.sourceInFrame, undefined)
  assert.equal(precise.sent.at(-1).body.sourceInSample, 0)
  const different = await call('add_clip_to_timeline', { ...sound, startFrame: 2 })
  assert.match(different.error.message, /not both/)
  assert.ok(!different.sent.some(r => r.method === 'POST'))
}

// ── 0. Linked sound in a reorder: said to have gone along only by an app that announces it and moved some ──
{
  for (const [name, extension, path] of [
    ['export_video', 'mp4', '/agent/timeline/export-video'],
    ['export_timeline_xml', 'xml', '/agent/timeline/export-xml'],
    ['export_sound', 'wav', '/agent/timeline/export-sound'],
  ]) {
    const input = { projectId, timelineId, outputPath: `C:\\exports\\cut.${extension}` }
    const timelinePath = '/agent/timeline'
    const allowed = await call(name, input, { answers: { [timelinePath]: { timeline: { id: timelineId } }, [path]: { exportId: 'export', success: true } } })
    assert.ifError(allowed.error)
    const sent = allowed.sent.find(request => request.path === path)
    assert.equal(sent.body.timelineId, timelineId)
    assert.equal(sent.body.projectId, undefined)
    const refused = await call(name, input)
    assert.match(refused.error?.message ?? '', /does not belong/)
    assert.ok(!refused.sent.some(request => request.path === path))
  }
  const description = opOf('update_clip').description
  assert.doesNotMatch(description, /\b(?:audioFadeIn|audioFadeOut|fadeIn|fadeOut)\b/)
  assert.match(description, /audioFadeInFrames\/audioFadeOutFrames/)
  const invalid = parseOperationInput(opOf('estimate_generation_cost'), { voiceClone: true })
  assert.match(invalid.message, /activate.*first.*reuse.*repeat/i)
}

{
  const videoPath = '/agent/timeline/export-video'
  const outputPath = 'C:\\exports\\result.mp4'
  const send = async (reply) => call('export_video', { projectId, outputPath }, { without: 'export-background', answers: { [videoPath]: reply } })
  // Part of a timeline goes as asked, and never to a desktop that would drop it and write the whole.
  const range = { from: 24, to: 96 }, part = await call('export_video', { projectId, outputPath, range }, { answers: { [videoPath]: { exportId: 'e1', projectId } } })
  assert.deepEqual(part.sent.at(-1).body.range, range)
  const whole = await call('export_video', { projectId, outputPath, range }, { without: 'export-range' })
  assert.match(whole.error.message, /Update Slates/); assert.deepEqual(whole.sent, [])
  const wav = await call('export_sound', { projectId, outputPath: 'C:\\exports\\mix.wav' }, { answers: { '/agent/timeline/export-sound': { outputPath: 'C:\\exports\\mix.wav', durationSec: 3 } } })
  assert.match(wav.text, /^Exported 3s of sound \(WAV\)/)
  const stopped = await send({ canceled: true })
  assert.equal(stopped.data.canceled, true)
  assert.match(stopped.text, /stopped.*no output file/)
  const done = await send({ outputPath, notInReview: 'disk full', segments: { parts: 3, reused: 2 } })
  assert.equal(done.data.notInReview, 'disk full')
  assert.deepEqual(done.data.segments, { parts: 3, reused: 2 })
  assert.match(done.text, /Review: disk full.*3 parts, reusing 2/)
  const slidePath = '/agent/timeline/slide-clip'
  const slideInput = { projectId, clipId, deltaFrames: 3 }
  const slide = await call('slide_clip', slideInput)
  assert.deepEqual(slide.sent, [{ method: 'POST', path: slidePath, body: slideInput }])
  assert.match(opOf('slide_clip').description, /Unrelated sound.*locked track.*1\.6\.27/)
  const folders = { deleted: projectId, foldersLeft: ['C:\\locked'], foldersNotTouched: ['D:\\backup'] }
  const removed = await call('delete_project', { id: projectId, confirm: true }, { answers: { '/agent/projects/delete': folders } })
  assert.deepEqual(removed.data, folders)
  assert.match(removed.text, /Could not remove.*locked.*May be backups.*backup/)
  assert.match(opOf('apply_audio_preset').description, /notIsolated.*300-second.*1\.6\.27/)
  assert.match(opOf('auto_calibrate_effect').description, /2 LU below.*1\.6\.27.*-14 LUFS/)
  assert.match(opOf('export_timeline_xml').description, /Time Remap on picture and sound.*average speed/)
  // A TV rate opens at a TV rate: the words name no number, the answer does.
  assert.match(opOf('import_timeline').description, /the frameRate returned/); assert.doesNotMatch(opOf('import_timeline').description, /at 60/)
  assert.match(opOf('fix_sound_sides').description, /recording with one empty side.*not .*panned/)
  assert.match(opOf('track_motion').description, /glides between .*holds past the ends, and a Hide covers the whole picture/)
  assert.match(opOf('extract_video_frame').description, /full size.*fullRes/)
  // What the file could not hold is in the words, not only in the data: a voice disguised here is plain there.
  const xml = (more) => call('export_timeline_xml', { timelineId, outputPath: 'C:\\cuts\\ad.xml' }, { answers: { '/agent/timeline': { timeline: { id: timelineId } }, '/agent/timeline/export-xml': { success: true, ...more } } })
  assert.match((await xml({ notCarried: ['transitions', 'sound effects (a changed voice is heard as it was recorded)'] })).text, /Not in this XML, so tell the person: transitions, sound effects \(a changed voice is heard as it was recorded\)\./)
  assert.doesNotMatch((await xml({})).text, /Not in this XML/)
  assert.match(opOf('fit_music').description, /half a percent.*Song:/)
}

{
  const input = { trackId, clipIds: [other, clipId] }, path = '/agent/timeline/reorder-clips', track = { id: trackId, clips: [{ id: clipId, linkId: 'l1' }, { id: other }] }
  const said = async (answer, without) => (await call('reorder_clips', input, { without, answers: { [path]: answer } })).text.split('{')[0]
  assert.match(await said({ track, clips: [{ id: clipId, trackId }, { id: 'sound', trackId: timelineId }] }), /linked sound went with/i)
  assert.doesNotMatch(await said({ track, clips: [{ id: clipId, trackId }] }), /went with/)
  const old = await said({ track }, 'reorder-linked-sound')
  assert.match(old, /only this track moved.*still where it was.*slates_reorder_clips/)
  assert.doesNotMatch(await said({ track: { id: trackId, clips: [{ id: clipId }] } }, 'reorder-linked-sound'), /still where it was/, 'nothing linked, nothing to move')
  assert.doesNotMatch(opOf('reorder_clips').description, /sound goes with its picture/, 'the description is read on every app')
}

{
  // A card's code places as its id does, alone or inside a whole timeline.
  const placed = await call('add_clip_to_timeline', { projectId, assetId: 'IMG-A8' }, { answers: { '/agent/timeline/add-clip': { success: true, clip: { startFrame: 0, durationFrames: 72 } } } })
  assert.equal(placed.sent.at(-1).body.assetId, assetId)
  assert.match(placed.text, /^Added IMG-A8 /)
  const laid = await call('apply_timeline', { projectId, tracks: [{ type: 'overlay', name: 'Photos', clips: [{ kind: 'image', assetId: 'img-a8', durationSec: 2 }] }] })
  assert.equal(laid.sent.at(-1).body.tracks[0].clips[0].assetId, assetId)
  const box = { x: 0, y: 0, width: 1, height: 0.5 }
  assert.deepEqual((await call('fit_box', { projectId, clipId, box })).sent.at(-1).body.box, box)
  assert.deepEqual((await call('fit_box', { projectId, clipId, box, boxKeys: [] })).sent.at(-1).body.box, box)
  assert.match((await call('fit_box', { projectId, clipId, boxKeys: [] })).error.message, /needs a box/)
  assert.equal(parseOperationInput(opOf('fit_box'), { projectId, clipId, box: { left: 0, top: 0, width: 1, height: 1 } }).ok, false)
}

// ── 1. What each tool sends, and what it needs ──
const grade = {
  input: 'slog3', tone: 'soft', strength: 0.8, wheels: { gain: [1.02, 1, 0.98] }, logWheels: { shadow: [0, 0, 0.02], low: 0.3 },
  curves: { master: [[0, 0], [0.5, 0.55], [1, 1]] }, hueCurves: { saturation: [[0.333, -0.2]] },
  parts: [{ name: 'Sky', key: { hue: { low: 0.9, high: 0.1 } }, exposure: -0.5 }],
}
const reverb = [{ type: 'reverb', params: { space: 'hall', mix: 0.2 } }]
for (const [name, input, method, path, token, body = input] of [
  ['read_colour', { projectId, clipId }, 'GET', '/agent/timeline/colour', 'colour-grade'],
  ['read_colour', { projectId, timelineId, sec: 2 }, 'GET', '/agent/timeline/colour', 'colour-grade'],
  ['match_colour', { projectId, clipId, to: { clipId: other, sec: 1 } }, 'POST', '/agent/timeline/match-colour', 'colour-looks'],
  ['match_colour', { projectId, clipId, to: { assetId: 'IMG-A8' } }, 'POST', '/agent/timeline/match-colour', 'colour-looks', { projectId, clipId, to: { assetId } }],
  ['list_looks', {}, 'GET', '/agent/looks', 'colour-looks', undefined],
  ['manage_look', { action: 'save', projectId, clipId, name: 'Warm' }, 'POST', '/agent/looks', 'colour-looks'],
  ['manage_look', { action: 'apply', projectId, lookId: 'starter-warm', clipIds: [clipId] }, 'POST', '/agent/looks', 'colour-looks'],
  ['export_look', { projectId, clipId, outputPath: 'C:\\looks\\warm.cube', size: 33 }, 'POST', '/agent/timeline/export-look', 'colour-looks'],
  ['copy_clips', { clipIds: [clipId], atSec: 4 }, 'POST', '/agent/timeline/copy-clips', 'clip-copy'],
  ['paste_clip_settings', { fromClipId: clipId, toClipIds: [other], parts: ['colour', 'sound'] }, 'POST', '/agent/timeline/paste-settings', 'clip-copy'],
  ['get_auto_duck', { projectId, trackId }, 'GET', '/agent/timeline/auto-duck', 'audio-mix'],
  ['auto_duck', { projectId, trackId, triggerTrackIds: [other], fresh: true }, 'POST', '/agent/timeline/auto-duck', 'audio-mix'],
  ['match_loudness', { projectId, target: 'podcast' }, 'POST', '/agent/timeline/match-loudness', 'audio-mix'],
  ['get_timeline_loudness', { projectId, truePeakDbtp: -2 }, 'GET', '/agent/timeline/loudness', 'audio-mix'],
  ['update_clip', { projectId, clipId, grade }, 'POST', '/agent/timeline/update-clip', 'colour-grade'],
  ['update_clip', { projectId, clipId, effects: reverb }, 'POST', '/agent/timeline/update-clip', 'audio-space'],
  ['update_timeline_track', { projectId, trackId, sends: { room: 0.2 } }, 'POST', '/agent/timeline/update-track', 'shared-effects'],
  ['update_timeline_settings', { projectId, returns: [{ name: 'Room', effects: reverb }] }, 'POST', '/agent/timeline/update-settings', 'shared-effects'],
  ['update_timeline_settings', { projectId, returns: [{ name: 'Room', effects: reverb }] }, 'POST', '/agent/timeline/update-settings', 'audio-space'],
  ['set_view', { colourRoom: { open: true } }, 'POST', '/agent/view', 'colour-grade'],
  ['list_saved_voices', {}, 'GET', '/agent/voices/saved', 'saved-voices', undefined],
  ['save_voice', { action: 'save', projectId, clipId, name: 'Desk mic' }, 'POST', '/agent/voices', 'saved-voices'],
  ['apply_voice', { projectId, voice: 'Desk mic', clipIds: [clipId, other] }, 'POST', '/agent/voices', 'saved-voices', { action: 'apply', projectId, voice: 'Desk mic', clipIds: [clipId, other] }],
  ['edit_voice', { action: 'rename', voice: 'Desk mic', name: 'Studio' }, 'POST', '/agent/voices', 'saved-voices'],
  ['apply_audio_preset', { projectId, timelineId, clipId, presetId: 'Desk mic' }, 'POST', '/agent/timeline/apply-audio-preset', 'saved-voices'],
  // Picture effects, moving masks, newer blends and their keys; pitch, character voices and one-sided sound.
  ...[
    { panel: { outline: {}, glow: { size: 0.1, inside: true } } },
    { panel: { hide: { blur: 1, pixelate: 0.4, cover: { shape: { kind: 'ellipse', x: 0.5, y: 0.5, w: 0.2, h: 0.3, trackId: 'track-1' } } } } },
    { panel: { hide: { blur: 1, cover: { maskId: 'mask-1' } } } },
    { panel: { shadow: { shape: true } } },
    { panel: { sharpen: 0.4, split: { amount: 0.01, angle: 90 } } },
    { matte: { shape: { kind: 'rect', x: 0.5, y: 0.5, w: 0.4, h: 0.4, trackId: 'track-1' } } },
    { look: { blend: 'add' } },
  ].map((change) => ['update_clip', { projectId, clipId, ...change }, 'POST', '/agent/timeline/update-clip', 'picture-effects']),
  ['set_clip_keyframes', { projectId, timelineId, clipId, properties: { coverX: [{ frame: 0, value: 0.2 }, { frame: 24, value: 0.8 }], hideBlur: [{ frame: 0, value: 1 }] } }, 'POST', '/agent/timeline/keyframes', 'picture-effects'],
  ['set_clip_keyframes', { projectId, timelineId, clipId, properties: { matteWidth: [{ frame: 0, value: 0.5 }] } }, 'POST', '/agent/timeline/keyframes', 'picture-effects'],
  ['update_clip', { projectId, clipId, effects: [{ type: 'pitch', params: { semitones: -4, natural: 1 } }] }, 'POST', '/agent/timeline/update-clip', 'audio-pitch'],
  ['update_timeline_track', { projectId, trackId, effects: [{ type: 'voice_change', params: { style: 'whisper' } }] }, 'POST', '/agent/timeline/update-track', 'audio-voices'],
  ['update_timeline_settings', { projectId, effects: [{ type: 'channels', params: { use: 'left' } }] }, 'POST', '/agent/timeline/update-settings', 'audio-channels'],
  ['apply_audio_preset', { projectId, timelineId, clipId, presetId: 'robot-voice' }, 'POST', '/agent/timeline/apply-audio-preset', 'audio-voices'],
  ['close_timeline_gaps', { projectId, trackId, sec: 2 }, 'POST', '/agent/timeline/close-gaps', 'close-gaps'],
  ['repeat_clip', { projectId, clipId, times: 3, backAndForth: true }, 'POST', '/agent/timeline/repeat', 'repeat-clip'],
  ['add_movement', { projectId, clipId, preset: 'push-in', amount: 0.2, lengthSec: 3 }, 'POST', '/agent/timeline/movement', 'movement-presets'],
  ['set_view', { cut: { playRate: -2 } }, 'POST', '/agent/view', 'play-rate'],
  ['set_view', { settings: { shortcuts: { 'cut.split': 'Ctrl+Shift+K', 'cut.trim': null } } }, 'POST', '/agent/view', 'own-shortcuts'],
  ['export_sound', { projectId, outputPath: 'C:\\exports\\mix.mp3', audioBitrate: 192, range: { from: 24, to: 96 } }, 'POST', '/agent/timeline/export-sound', 'export-sound', { projectId, outputPath: 'C:\\exports\\mix.mp3', audioBitrate: 192, range: { from: 24, to: 96 }, background: true }],
  ['export_sound', { projectId, outputPath: 'C:\\exports\\mix.wav', range: { from: 0, to: 9 } }, 'POST', '/agent/timeline/export-sound', 'export-range', { projectId, outputPath: 'C:\\exports\\mix.wav', range: { from: 0, to: 9 }, background: true }],
  ['import_timeline', { projectId, path: 'C:\\cuts\\ad.xml', sequence: 'Main' }, 'POST', '/agent/timeline/import', 'timeline-import'],
  ['find_missing_files', { projectId }, 'POST', '/agent/timeline/find-missing', 'find-missing'],
  ['find_missing_files', { projectId, foundAt: 'D:\\footage', apply: true }, 'POST', '/agent/timeline/find-missing', 'find-missing'],
  ['start_recording', { projectId, screen: 'screen:1:0', microphone: true, startFrame: 24 }, 'POST', '/agent/recorder/start', 'recorder'],
  ['control_recording', { action: 'resume' }, 'POST', '/agent/recorder/pause', 'recorder', { paused: false }],
  ['control_recording', { action: 'stop' }, 'POST', '/agent/recorder/stop', 'recorder', {}],
  ['fix_sound_sides', { projectId, trackId, fix: true }, 'POST', '/agent/timeline/sound-sides', 'audio-channels'],
  ['auto_calibrate_effect', { projectId, timelineId, clipId, effectType: 'dehum' }, 'POST', '/agent/timeline/auto-calibrate-effect', 'audio-tone'],
  ['update_clip', { projectId, clipId, effects: [{ type: 'saturation', params: { character: 'tape' } }] }, 'POST', '/agent/timeline/update-clip', 'audio-tone'],
  ['update_clip', { projectId, clipId, effects: [{ type: 'eq', bands: [{ type: 'bell', frequency: 300, gain: -3 }] }] }, 'POST', '/agent/timeline/update-clip', 'eq-bands'],
  ['update_clip', { projectId, clipId, effects: [{ type: 'eq', bands: [{ type: 'bell', range: -6, threshold: -32 }] }] }, 'POST', '/agent/timeline/update-clip', 'eq-list'],
  ['update_timeline_track', { projectId, trackId, effects: [{ id: 'fx-12', type: 'eq', changeBands: [{ id: 'b2', gain: -4 }, { type: 'bell', frequency: 3200 }], removeBands: ['b1'] }] }, 'POST', '/agent/timeline/update-track', 'eq-list'],
  ['update_clip', { projectId, clipId, effects: [{ type: 'multiband' }] }, 'POST', '/agent/timeline/update-clip', 'audio-bands'],
  ['copy_effects', { projectId, from: { clipId }, to: { clipIds: [other] } }, 'POST', '/agent/timeline/copy-effects', 'effects-copy'],
  ['fit_music', { projectId, clipId, seconds: 30 }, 'POST', '/agent/timeline/fit-music', 'music-fit'],
  ['remove_timeline_clips', { clipId }, 'POST', '/agent/timeline/remove-clip', 'timeline'],
  ['remove_timeline_clips', { projectId, clipId }, 'POST', '/agent/timeline/remove-clip', 'timeline'],
  ['remove_timeline_clips', { projectId, clipId, ripple: true }, 'POST', '/agent/timeline/remove-clip', 'timeline-editing'],
  ['remove_timeline_clips', { projectId, startSec: 10, endSec: 15 }, 'POST', '/agent/timeline/remove-range', 'remove-range'],
  ['remove_timeline_clips', { projectId, timelineId, ranges: [{ trackId, startFrame: 2, endFrame: 9 }], among: [clipId], linked: false }, 'POST', '/agent/timeline/overwrite-range', 'editor-superpowers'],
  ['make_first_cut', { projectId, assetIds: ['IMG-A8'] }, 'POST', '/agent/timeline/first-cut', 'first-cut', { projectId, assetIds: [assetId] }],
  ['put_back_words', { projectId, clipId, from: 4, to: 9 }, 'POST', '/agent/timeline/put-back-words', 'put-back-words'],
  ['cover_words', { projectId, clipId, assetId: 'IMG-A8', words: { from: 4, to: 9 } }, 'POST', '/agent/timeline/cover-words', 'cover-words', { projectId, clipId, assetId, words: { from: 4, to: 9 } }],
  ['check_shot_take', { takes: ['gen-1'], action: 'check' }, 'POST', '/agent/shots/take', 'unreached-takes'],
  ['save_timeline', { projectId, copyFrom: timelineId, name: 'Version B' }, 'POST', '/agent/timelines', 'timeline-copy'],
  ['timeline_changes', { projectId, checkpointId: other }, 'GET', '/agent/timeline/changes', 'timeline-changes'],
  ['timeline_put_back', { projectId, checkpointId: other, changeId: 'trim:1' }, 'POST', '/agent/timeline/put-back', 'timeline-changes'],
]) {
  const checkClip = path === '/agent/timeline/remove-clip' && input.projectId
  const answers = checkClip ? { '/agent/timeline': { timeline: { id: timelineId, projectId, tracks: [{ clips: [{ id: clipId }] }] } } } : {}
  const now = await call(name, input, { answers })
  assert.ifError(now.error)
  const reads = checkClip ? [{ method: 'GET', path: '/agent/timeline', body: { projectId } }] : []
  assert.deepEqual(now.sent, [...reads, { method, path, body: Object.keys(input).length ? body : undefined }], `${name} sends its route what the route reads`)
  const older = await call(name, input, { without: token })
  assert.match(older.error?.message ?? '', /Update Slates/, `${name} says a desktop without ${token} needs updating`)
  assert.deepEqual(older.sent, [], `${name} sends nothing to a desktop without ${token}`)
}
// A clip's grouped settings are a change: null at any depth goes through, and nothing is dropped without a word on a desktop that replaces them whole.
{
  const path = '/agent/timeline/update-clip', has = { panel: { shadow: { color: '#112233' }, hide: { pixelate: 0.6 } }, look: { exposure: 0.5, contrast: null }, grade: { wheels: { lift: [0, 0, 0.1] } } }
  const answers = { '/agent/timeline': { timeline: { id: timelineId, projectId, frameRate: 24, tracks: [{ id: trackId, type: 'video', clips: [{ id: clipId, startFrame: 0, endFrame: 48, ...has }] }] } }, '/agent/timelines': { timelines: [{ id: timelineId, projectId }] } }
  const border = { panel: { border: { width: 0.004 } } }
  const schema = opOf('update_clip').input.shape
  // Every field of the five groups takes null, so a new one cannot be left without it.
  const unwrap = (t) => (t._def.innerType ? unwrap(t._def.innerType) : t)
  let fields = 0
  const walk = (type, at) => { for (const [name, field] of Object.entries(unwrap(type).shape ?? {})) { fields++; assert.ok(field.isNullable() && field.isOptional(), `${at}.${name} can be left out or null`); assert.equal(unwrap(field)._def.unknownKeys ?? 'strict', 'strict'); if (name !== 'cover') walk(field, `${at}.${name}`) } }
  for (const group of ['look', 'grade', 'space', 'panel', 'blur']) walk(schema[group], group)
  assert.ok(fields > 60, `${fields} fields read`)
  for (const change of [border, { panel: { hide: null, shadow: { color: null } } }, { grade: { wheels: { lift: null }, input: null, parts: null }, look: { lutPath: null, blend: null } }, { blur: { maskId: null } }, { space: { yaw: null } }, { panel: { hide: { cover: null } } },
    // Two faces in one call; a second thing beside the one it hides; the list taken off.
    { panel: { hide: { cover: { shape: { kind: 'rect', x: 0.25, y: 0.5, w: 0.08, h: 0.12, pictureKey: 'original', feather: 0.01 } },
      also: [{ shape: { kind: 'rect', x: 0.25, y: 0.5, w: 0.08, h: 0.12, pictureKey: 'v2-abcdef1234-light.mp4' } }] } } },
    { panel: { hide: { pixelate: 0.5, cover: { maskId: 'driver' }, also: [{ maskId: 'passenger' }] } } }, { panel: { hide: { also: [{ shape: { kind: 'ellipse', x: 0.8, y: 0.4, w: 0.1, h: 0.2 } }, { maskId: 'plate', mode: 'subject', feather: 0.1 }] } } }, { panel: { hide: { also: null } } }]) {
    const now = await call('update_clip', { projectId, clipId, ...change }, { answers })
    assert.ifError(now.error)
    assert.deepEqual(now.sent, [{ method: 'POST', path, body: { projectId, clipId, ...change } }], 'sent as it was asked, with nothing read first')
  }
  const old = (change) => call('update_clip', { projectId, clipId, ...change }, { without: 'clip-merge', answers }), posted = ({ sent }) => sent.filter((s) => s.method === 'POST').map((s) => s.body)
  for (const [change, names] of [[border, /panel\.shadow, panel\.hide/], [{ panel: { shadow: { opacity: 0.4 }, hide: { pixelate: 0.6 } } }, /take off panel\.shadow\.color\. Update Slates/], [{ look: { grain: 0.2 } }, /look\.exposure\. /], [{ grade: { wheels: { gain: [1, 1, 1.1] } } }, /grade\.wheels\.lift/]]) {
    const refused = await old(change)
    assert.match(refused.error?.message ?? '', names); assert.match(refused.error.message, /^Nothing was changed.*Update Slates/); assert.deepEqual(posted(refused), [], 'nothing is sent')
  }
  const several = { ...answers, '/agent/timeline': { timeline: { ...answers['/agent/timeline'].timeline, tracks: [{ id: trackId, type: 'video', clips: [{ id: clipId, startFrame: 0, endFrame: 48, panel: { hide: { pixelate: 0.5, cover: { maskId: 'driver' }, also: [{ maskId: 'passenger' }] } } }] }] } } }
  assert.match((await call('update_clip', { projectId, clipId, panel: { hide: { pixelate: 0.7, cover: { maskId: 'driver' } } } }, { without: 'clip-merge', answers: several })).error?.message ?? '', /take off panel\.hide\.also\. /)
  for (const change of [{ panel: { ...has.panel, ...border.panel } }, { panel: { ...border.panel, hide: null, shadow: null } }, { panel: null }, { blur: { amount: 0.2 } }, { matte: null }]) {
    const sent = await old(change)
    assert.ifError(sent.error); assert.deepEqual(posted(sent), [{ projectId, clipId, ...change }], 'a call that loses nothing goes through')
  }
}
// The older halves of the extended tools still work on a desktop from before this batch.
for (const [name, input] of [['auto_duck', { projectId, trackId, duckDb: -9 }], ['match_loudness', { projectId }], ['get_timeline_loudness', { projectId }]]) {
  assert.equal((await call(name, input, { without: 'audio-mix' })).sent.length, 1, `${name} without a new field needs no new desktop`)
}
for (const [name, input, token] of [
  ['apply_audio_preset', { projectId, timelineId, clipId, presetId: 'podcast-dialogue' }, 'saved-voices'],
  ['auto_calibrate_effect', { projectId, timelineId, clipId, effectType: 'limiter' }, 'audio-tone'],
  ['update_clip', { projectId, clipId, effects: [{ type: 'eq', bands: [{ band: 'bell3', type: 'bell', gain: -3 }] }] }, 'eq-list'],
  ['save_timeline', { projectId, name: 'Version B' }, 'timeline-copy'],
  ['update_clip', { projectId, clipId, look: { blend: 'soft-light' }, panel: { radius: 0.1, shadow: {}, border: {} } }, 'picture-effects'],
  ['set_clip_keyframes', { projectId, timelineId, clipId, properties: { shadowBlur: [{ frame: 0, value: 0.1 }] } }, 'picture-effects'],
]) assert.equal((await call(name, input, { without: token })).sent.length, 1, `${name} without a new field needs no ${token}`)
for (const [name, input, why] of [
  ['read_colour', { projectId }, /Pass clipId/],
  ['get_auto_duck', { projectId }, /not both/],
  ['get_auto_duck', { projectId, trackId, clipId }, /not both/],
  ['copy_clips', { clipIds: [clipId], atSec: 1, atFrame: 24 }, /exactly one/],
  ['match_colour', { projectId, clipId, to: { clipId: other, assetId } }, /to/],
  ['export_look', { projectId, clipId, outputPath: 'C:\\looks\\warm.png' }, /\.cube/],
  ['update_clip', { projectId, clipId, grade: { parts: [{ exposure: 1 }] } }, /needs a key, a shape or a maskId/],
  ['update_clip', { projectId, clipId, grade: { wheels: { lift: [2, 0, 0] } } }, /lift/],
  ['update_timeline_settings', { projectId, returns: [{ sends: { a: 1 } }] }, /sends/],
  ['save_voice', { action: 'save', projectId, name: 'x' }, /clipId/],
  ['apply_voice', { projectId, voice: 'x', clipId, trackId }, /exactly one/],
  ['edit_voice', { action: 'restore', voice: 'x' }, /whole voice object/],
  ['edit_voice', { action: 'delete', voice: { id: 'x' } }, /whole voice object/],
  ['copy_effects', { projectId, from: { clipId, trackId }, to: { trackId } }, /from/],
  ['update_clip', { projectId, clipId, effects: [{ type: 'eq', bands: [{ gain: 3 }] }] }, /new band needs its type/],
  ['update_clip', { projectId, clipId, effects: [{ type: 'eq', changeBands: [{ id: 'b1', gain: 3 }] }] }, /need the eq's own id/],
  ['update_clip', { projectId, clipId, effects: [{ id: 'fx-1', type: 'eq', bands: [], removeBands: ['b1'] }] }, /no bands beside them/],
  ['update_clip', { projectId, clipId, effects: [{ type: 'gate', gateFor: 'hits', bands: [] }] }, /only an eq/],
  ['update_clip', { projectId, clipId, effects: [{ type: 'gate', params: { threshold: -45 } }] }, /use slates_isolate_voice/],
  ['update_timeline_track', { projectId, trackId, effects: [{ type: 'gate' }] }, /use slates_isolate_voice/],
  ['fit_music', { projectId, clipId, seconds: 1 }, /seconds/],
  ['update_clip', { projectId, clipId, panel: { hide: { blur: 2 } } }, /blur/],
  ['update_clip', { projectId, clipId, panel: { wave: { size: 0.02 } } }, /wave/],
  ['update_clip', { projectId, clipId, panel: { tape: { amount: 0.7 } } }, /tape/],
  ['update_clip', { projectId, clipId, panel: { shadow: { shape: 'edge' } } }, /shape/],
  ['update_clip', { projectId, clipId, panel: { hide: { blur: 1, cover: { chroma: { color: '#00ff00', tolerance: 0.3, softness: 0.2 } } } } }, /cover/],
  ['update_clip', { projectId, clipId, panel: { hide: { also: { shape: { kind: 'ellipse', x: 0.8, y: 0.4, w: 0.1, h: 0.2 } } } } }, /also/],
  ['update_clip', { projectId, clipId, panel: { hide: { also: [{ chroma: { color: '#00ff00', tolerance: 0.3, softness: 0.2 } }] } } }, /also/],
  ['update_clip', { projectId, clipId, panel: { hide: { also: Array(8).fill({ maskId: 'm' }) } } }, /also.*7/s],
  ['update_clip', { projectId, clipId, grade: { parts: [{ shape: { kind: 'rect', x: 0.5, y: 0.5, w: 0.4, h: 0.4, trackId: 'track-1' }, exposure: 1 }] } }, /trackId/],
  ['fix_sound_sides', { projectId, clipId, trackId }, /not both/],
  ['start_recording', { projectId, camera: false }, /at least one of screen/],
  ['start_recording', { projectId, screen: 'Desktop' }, /screen/],
  ['start_recording', { projectId, camera: true, fps: 30 }, /fps/],
  ['start_recording', { projectId, camera: true, countIn: 3 }, /countIn/],
  ['export_sound', { projectId, outputPath: 'C:\\exports\\mix.mp4' }, /\.wav, \.mp3/],
  ['export_sound', { projectId, outputPath: 'C:\\exports\\mix.wav', audioBitrate: 192 }, /for an MP3/],
  ['export_video', { projectId, outputPath: 'C:\\exports\\a.mp4', range: { from: 9, to: 9 } }, /after from/],
  ['import_timeline', { projectId, path: 'C:\\cuts\\ad.prproj' }, /\.xml/],
  ['import_timeline', { projectId, path: 'C:\\cuts\\ad.edl' }, /\.xml/],
  ['import_timeline', { projectId, path: 'C:\\cuts\\ad.xml', frameRate: 25 }, /frameRate/],
  ['find_missing_files', { projectId, apply: true }, /Give foundAt/],
  ['close_timeline_gaps', { projectId, trackId, sec: 2, frame: 4 }, /not both/],
  ['repeat_clip', { projectId, clipId }, /exactly one of times/],
  ['repeat_clip', { projectId, clipId, times: 2, lengthSec: 9 }, /exactly one of times/],
  ['stretch_clip', { projectId, clipId, edge: 'end' }, /exactly one of frame or sec/],
  ['set_view', { cut: { playRate: 3 } }, /-8, -4, -2, -1, 1, 2, 4, 8/],
  ['set_view', { settings: { pane: 'shortcuts' } }, /say open/],
  ['remove_timeline_clips', { projectId, startSec: 1 }, /exactly one of endFrame or endSec/],
  ['remove_timeline_clips', { clipId, startFrame: 0, endFrame: 2 }, /Give clipId with optional ripple/],
  ['remove_timeline_clips', { startFrame: 0, endFrame: 2, ranges: [{ trackId, startFrame: 3, endFrame: 4 }] }, /Give ranges to clear/],
  ['put_back_words', { projectId, clipId, from: 4, to: 3 }, /before from/],
  ['cover_words', { projectId, clipId, assetId }, /Pass words, or both/],
  ['cover_words', { projectId, clipId, assetId, startFrame: 4 }, /Pass words, or both/],
  ['save_timeline', { projectId, timelineId, copyFrom: other, name: 'x' }, /leave timelineId out/],
]) {
  const parsed = parseOperationInput(opOf(name), input)
  assert.ok(!parsed.ok && why.test(parsed.message), `${name} refuses ${JSON.stringify(input)}: ${parsed.message}`)
}
// A gate says why it is right, the app never sees the reason, and a saved gate goes back as it was read.
{
  const { sent } = await call('update_clip', { projectId, clipId, effects: [{ type: 'gate', gateFor: 'mic_bleed', params: { threshold: -45 } }, { id: 'fx-9', type: 'gate' }] })
  assert.deepEqual(sent[0].body.effects, [{ type: 'gate', params: { threshold: -45 } }, { id: 'fx-9', type: 'gate' }], 'gateFor stays here')
}
assert.match((await call('manage_look', { action: 'apply', projectId })).error.message, /apply needs lookId and clipIds/)
assert.match((await call('save_voice', { action: 'update', projectId, clipId })).error.message, /update needs voice/)
assert.match((await call('edit_voice', { action: 'rename', voice: 'x' })).error.message, /rename needs name/)

// The recorder, against a stand-in: an agent is never told that it records while it waits for the person.
{
  const status = '/agent/recorder/status', off = { phase: 'off', seconds: 0, recording: [] }
  const waiting = { phase: 'waiting', seconds: 0, recording: [] }
  const waits = async (input, answer) => (await call('start_recording', { projectId, ...input }, { answers: { '/agent/recorder/start': { ...waiting, ...answer, next: 'Ask the person to press Start recording.' } } })).text
  const asked = { screen: 'screen:0:0', microphone: true, camera: false, computerSound: true }
  assert.match(await waits(asked, { ready: ['screen', 'mic', 'computer'] }), /^NOT recording yet.*ready to record screen, microphone, computer sound.*press Start recording/)
  // An app from before it said so: what was asked for is what it was filled in with.
  assert.match(await waits(asked), /^NOT recording yet.*ready to record screen, microphone, computer sound.*press Start recording/)
  for (const [answer, says] of [[{ ready: ['camera'] }, /ready to record camera/], [{}, /^NOT recording yet: the recorder is open and waits for the person/]]) {
    const { text } = await call('get_recorder', {}, { answers: { [status]: { ...waiting, ...answer } } })
    assert.match(text, says); assert.doesNotMatch(text, /nothing chosen/)
  }
  const read = await call('get_recorder', {}, { answers: { [status]: { ...off, saved: { clips: [{ assetId: 'a1' }, { assetId: 'a2' }], clipIds: ['c1', 'c2'] } } } })
  assert.match(read.text, /^Not recording\. The last one is saved, 2 clips on the timeline: c1, c2\./); assert.deepEqual(read.sent.map((s) => s.path), [status])
  const listed = await call('get_recorder', { sources: true }, { answers: { [status]: off, '/agent/recorder/sources': { screens: [{ id: 'screen:1:0', name: 'Screen 1' }, { id: 'window:7:0', name: 'Notes' }], cameras: [{ id: 'c1', name: 'Webcam' }], microphones: [], computerSound: 'no', blocked: 'Windows is keeping the microphone from Slates.' } } })
  assert.equal(listed.data.sources.cameras[0].id, 'c1')
  // The in-app agent reads only the text: the ids a start needs, and what is blocked, are in it.
  assert.match(listed.text, /Screens and windows: Screen 1 \(screen:1:0\), Notes \(window:7:0\)\. Cameras: Webcam \(c1\)\. Microphones: none\. Computer sound: no\. Windows is keeping the microphone from Slates\.$/)
  // A take that was saved is said as saved, whatever went wrong with it; an app from before said both.
  const note = 'A device or the drive stopped. What was recorded up to then is kept.', media = await call('get_recorder', {}, { answers: { [status]: { ...off, saved: { clips: [{ assetId: 'a1' }], clipIds: [], note }, error: note } } })
  assert.match(media.text, /^Not recording\. The last one is saved in Media, not on the timeline: a1\. A device or the drive stopped\. What was recorded up to then is kept\.$/)
  const count = await call('control_recording', { action: 'stop' }, { answers: { '/agent/recorder/stop': { ...off, error: 'Nothing was recorded: it was stopped before the recording began.' } } })
  assert.equal(count.text, 'Not recording. Nothing was recorded: it was stopped before the recording began.')
  // A voiceover says where the timeline plays from; one with a screen is refused before the app is asked.
  const speaks = async (answer) => (await call('start_recording', { projectId, microphone: true, playTimeline: true }, { answers: { '/agent/recorder/start': { phase: 'counting', seconds: 0, recording: ['mic'], ...answer } } })).text
  assert.match(await speaks({ startFrame: 240, playsTimeline: true }), /The timeline plays from frame 240\./)
  assert.match(await speaks({ startFrame: 2999, playsTimeline: false }), /nothing after frame 2999, so nothing plays/)
  assert.doesNotMatch(await speaks({}), /plays/)
  // Paused with another timeline open it does not play, and what to do is in the words the in-app agent reads.
  const away = await call('get_recorder', {}, { answers: { [status]: { phase: 'paused', seconds: 4, recording: ['mic'], startFrame: 60, playsTimeline: false, error: 'Open the timeline this recording was started on, then go on recording.' } } })
  assert.equal(away.text, 'Paused at 4 s (microphone). The timeline is not playing. Open the timeline this recording was started on, then go on recording.')
  const screened = opOf('start_recording').input.safeParse({ projectId, screen: 'screen:1:0', microphone: true, playTimeline: true })
  assert.ok(!screened.success && /Leave screen out to speak over the cut, or playTimeline out to record the screen/.test(screened.error.message))
  const gone = await call('delete_recording', {}, { answers: { '/agent/recorder/stop': off } })
  assert.match(gone.text, /^Thrown away/)
  assert.deepEqual(gone.sent, [{ method: 'POST', path: '/agent/recorder/stop', body: { discard: true } }])
  assert.equal(opOf('delete_recording').annotations.destructiveHint, true, 'throwing a recording away asks first')
  for (const [name, input] of [['get_recorder', {}], ['delete_recording', {}]]) {
    const older = await call(name, input, { without: 'recorder' })
    assert.match(older.error.message, /Update Slates/); assert.deepEqual(older.sent, [])
  }
}
// Steadying works through a whole source file, so a long one outlives the connection: that is told as still going, never as failed or to be asked again.
{
  const input = { projectId, clipId, strength: 'standard' }, late = { requireCapability: async () => {}, hasCapability: async () => true, post: async () => { throw new DesktopTimeoutError('no answer in time') } }
  const told = await opOf('stabilize_clip').run(parse('stabilize_clip', input), { desktop: () => late }).then(() => null, (e) => e)
  // The clip may have been steadied another way before: only the strength asked for says it is done.
  assert.match(told?.message ?? '', /still steadying.*Do not call again.*slates_get_timeline.*stabilize as standard, not the one it had/s)
  // Captions wait for every clip to be heard, then land: asked again, a second set would sit on the first.
  const captions = async (input) => (await opOf('add_captions').run(parse('add_captions', { projectId, timelineId: clipId, ...input }), { desktop: () => late }).then(() => null, (e) => e))?.message ?? ''
  // A silent or unreadable clip never gets words, so the wait is for each clip to end, however it ends.
  assert.match(await captions({}), /Do not call this again yet.*slates_transcribe_asset.*ends with the words, no speech, or an error.*slates_get_timeline.*nothing to caption.*only if a clip had words/s)
  // Written lines and the agent's own words are never heard, so no transcript says they are done.
  for (const input of [{ source: 'script' }, { words: [{ text: 'Hi', start: 0, end: 1 }] }]) {
    const said = await captions(input)
    assert.match(said, /Do not call this again yet.*slates_get_timeline in 10 minutes.*ask before you call this again/s)
    assert.ok(!/transcri/.test(said), said)
  }
  assert.match(opOf('stabilize_clip').description, /has not failed: .*the strength asked for/)
  assert.deepEqual((await call('stabilize_clip', input)).sent, [{ method: 'POST', path: '/agent/timeline/stabilize', body: input }])
}
// A cut that hides a face is refused by the app for another editor: its words reach the agent whole, through the real client.
{
  let why = 'This timeline hides part of a picture, and another editor would show it: these files point at your original footage. Export a video instead, or turn Hide off first'
  const server = createServer((req, res) => {
    const healthy = req.url.startsWith('/agent/healthz')
    res.writeHead(healthy ? 200 : 400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(healthy ? { ok: true, service: 'slates', agentApiVersion: 2, capabilities: ['export', 'recorder'] } : { error: why }))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const client = new SlatesDesktopClient({ port: server.address().port, token: 'test' })
  const refusal = (name, input) => opOf(name).run(parse(name, input), { desktop: () => client }).then(() => null, (e) => e)
  const error = await refusal('export_timeline_xml', { projectId, outputPath: 'C:\\cuts\\ad.xml' })
  assert.ok(error?.message.includes(why), `the refusal passes through in full: ${error?.message}`)
  // Why a recording cannot start, in the app's words: an open recorder is never told as one that records.
  for (why of ['The recorder is already open, waiting for the person to press Start recording. Nothing is being recorded yet', 'Slates is still saving the last recording', 'Slates is already recording']) {
    const told = await refusal('start_recording', { projectId, microphone: true })
    assert.ok(told?.message.includes(why), `start_recording passes it through: ${told?.message}`)
  }
  server.close()
}

// ── 2. The timeline read ──
const lists = { transitionKinds: [{ id: 'dissolve' }], audioEffects: [{ type: 'eq' }], eq: { maxBands: 24 }, textStyles: [{ id: 'clean' }], textFonts: [{ id: 'geist-bold' }],
  captionPalette: ['#fff'], safeArea: { '9x16': null }, audioBitrates: [128, 320], speedRampRange: { min: 0.05, max: 20 } }
const read = {
  success: true, timeline: { id: timelineId, frameRate: 24, width: 1080, height: 1920, taxonomy: null, tracks: [{ id: trackId, muted: false, clips: [{ id: clipId, look: null }] }] },
  clipIndex: [{ clipId, code: 'VID-V2', speed: null, volume: 1, startFrame: 0, keys: [1, null, 0] }], durationSec: 16, notices: ['Clip VID-V2 plays slowly'], ...lists,
}
const timelineOf = (input) => call('get_timeline', { projectId, ...input }, { answers: { '/agent/timeline': structuredClone(read) } })
const short = await timelineOf({})
for (const list of Object.keys(lists)) {
  assert.ok(!(list in short.data), `${list} waits to be asked for`)
  assert.ok(short.data.listsLeftOut.includes(list), `and the answer names ${list}`)
}
assert.deepEqual(short.data.clipIndex, [{ clipId, code: 'VID-V2', volume: 1, startFrame: 0, keys: [1, null, 0] }], 'an empty field goes, a 0, a false and an array\'s own places stay')
assert.equal(short.data.timeline.tracks[0].muted, false)
assert.ok(short.text.startsWith('Notices:\n- Clip VID-V2 plays slowly') && short.text.endsWith(JSON.stringify(short.data)), 'the text carries the same answer on one line')
const full = await timelineOf({ lists: true })
assert.deepEqual(Object.keys(lists).filter((list) => !(list in full.data)), [], 'lists: true sends every list')
assert.equal(full.data.listsLeftOut, undefined)
assert.deepEqual(full.sent[0].body, short.sent[0].body, 'the desktop is asked the same thing either way')
// Named, they come alone: how to write a field from the tool itself, an app's list from the app.
const named = await timelineOf({ lists: ['effects', 'eq', 'transitionKinds'] })
assert.deepEqual(Object.keys(named.data).sort(), ['effects', 'eq', 'transitionKinds'])
assert.deepEqual([named.data.eq, named.data.transitionKinds], [lists.eq, lists.transitionKinds])
assert.match(named.data.effects.items.properties.type.description, /reverb: puts the sound in a space/)
assert.match(JSON.stringify((await timelineOf({ lists: ['grade'] })).data), /lift \(the darks\)/)
assert.match(parseOperationInput(opOf('get_timeline'), { projectId, lists: ['efects'] }).message, /lists: true, or a list of any of these: effects, grade, panel, delivery, gridBinding, returns, transitionKinds/)
assert.match(parseOperationInput(opOf('get_timeline'), { projectId, lists: ['effects'], objectWipes: true }).message, /named lists come alone/)

// ── 3. The selection, read from its text ──
const at = (n, code, trackType, frame, timecode) => ({ id: id(n), code, label: null, trackType, start: { frame, timecode } })
const place = {
  timelineId, projectId, name: 'Timeline', playhead: { frame: 96, timecode: '00:00:04:00', seconds: 4 }, underPlayhead: [],
  selectedClips: [at(20, 'VID-V2', 'video', 0, '00:00:00:00'), at(21, 'VID-V2', 'video', 96, '00:00:04:00'), at(22, 'VID-V2', 'audio', 96, '00:00:04:00')],
}
const { text } = await call('get_selection', {}, { answers: { '/agent/selection': { selection: null, viewing: null, timeline: place } } })
assert.ok(text.includes(`VID-V2 at 00:00:00:00, clipId ${id(20)}; VID-V2 with its sound at 00:00:04:00, clipId ${id(21)} (sound ${id(22)})`), text)
assert.ok(text.includes(`projectId ${projectId}, timelineId ${timelineId}.`), text)

// ── 4. A missing project ──
const missing = (input) => parseOperationInput(opOf('get_timeline'), input).message
assert.match(missing({}), /projectId: Required\. slates_get_workspace_state gives the open project's id\.$/)
assert.doesNotMatch(missing({ projectId: 'x' }), /workspace_state/)
assert.doesNotMatch(parseOperationInput(opOf('update_clip'), {}).message, /workspace_state/, 'only when it is the one thing missing')

// ── 4b. A frame rate goes by its short name or its fraction, reaches the app exact, and one an older app lacks is asked for first ──
{
  const outputPath = 'C:\\exports\\a.mp4', encoding = (fps) => ({ delivery: { formats: ['9:16'], encoding: { fps } } })
  for (const [name, input, rateSent] of [
    ['update_timeline_settings', (r) => ({ projectId, frameRate: r }), (b) => b.frameRate],
    ['update_timeline_settings', (r) => ({ projectId, timelineId, ...encoding(r) }), (b) => b.delivery.encoding.fps],
    ['save_timeline', (r) => ({ projectId, name: 'x', ...encoding(r) }), (b) => b.delivery.encoding.fps],
    ['export_video', (r) => ({ projectId, outputPath, fps: r }), (b) => b.fps],
    ['apply_timeline', (r) => ({ projectId, settings: { frameRate: r }, tracks: [{ type: 'video', name: 'V' }] }), (b) => b.settings.frameRate],
  ]) {
    for (const [asked, exact] of [[23.976, 24000 / 1001], [24000 / 1001, 24000 / 1001], [23.98, 24000 / 1001], [29.97, 30000 / 1001], [59.94, 60000 / 1001], [25, 25], [50, 50]]) {
      const now = await call(name, input(asked))
      assert.ifError(now.error); assert.equal(rateSent(now.sent.find((sent) => sent.method === 'POST').body), exact, `${name} sends ${asked} exact`)
      const older = await call(name, input(asked), { without: 'timeline-import' })
      assert.match(older.error?.message ?? '', /Update Slates/, `${name} ${asked}`); assert.deepEqual(older.sent, [])
    }
    for (const rate of [24, 30, 60]) assert.equal((await call(name, input(rate), { without: 'timeline-import' })).sent.filter((sent) => sent.method === 'POST').length, 1, `${name} at ${rate} needs no new app`)
    for (const rate of [23, 24.5, 48, 120]) assert.match(parseOperationInput(opOf(name), input(rate)).message, /must be one of 23\.976, 24, 25, 29\.97, 30, 50, 59\.94, 60/)
  }
  const shown = await call('get_timeline', { projectId }, { answers: { '/agent/timeline': { timeline: { id: timelineId, frameRate: 24000 / 1001, width: 1080, height: 1920, tracks: [] } } } })
  assert.match(shown.text, / at 23\.976 fps/)
}

// ── 4b. A motion track carried on: sent as it is, refused before anything is sent by an app that would make a second track of it ──
{
  const on = { projectId, clipId, mode: 'point', continues: 'track-1', referenceFrame: 60, point: { x: 0.4, y: 0.5 } }
  const went = await call('track_motion', on)
  assert.ifError(went.error)
  assert.deepEqual(went.sent, [{ method: 'POST', path: '/agent/timeline/motion-track', body: on }])
  const older = await call('track_motion', on, { without: 'track-continues' })
  assert.match(older.error?.message ?? '', /Update Slates/); assert.deepEqual(older.sent, [], 'no loose second track')
  const { continues: _c, ...fresh } = on
  assert.equal((await call('track_motion', fresh, { without: 'track-continues' })).sent.length, 1, 'a new track needs no new app')
  for (const [wrong, says] of [[{ name: 'New' }, /leave out name/], [{ startFrame: 0, endFrame: 9 }, /leave out startFrame, endFrame/], [{ referenceFrame: undefined }, /referenceFrame/], [{ point: undefined }, /point/], [{ mode: 'planar', point: undefined }, /corners/]]) {
    const refused = await call('track_motion', { ...on, ...wrong })
    assert.match(refused.error?.message ?? '', says); assert.deepEqual(refused.sent, [])
  }
}

// ── 5. Short answers, and the project's own id ──
const listed = (n, clips) => ({ id: id(n), name: `Cut ${n}`, width: 1080, height: 1920, frameRate: 24, tracks: [{ id: trackId, clips }], delivery: null, taxonomy: null })
const cuts = await call('list_timelines', { projectId }, { answers: {
  '/agent/timelines': { timelines: [listed(4, [{ id: clipId, startFrame: 120, endFrame: 240 }, { id: other, startFrame: 0, endFrame: 120 }]), listed(7, [])] }, '/agent/selection': { timeline: { timelineId } } } })
const cut = { name: 'Cut 4', width: 1080, height: 1920, frameRate: 24, durationSec: 10 }
assert.deepEqual(cuts.data.timelines, [{ id: timelineId, ...cut, clips: 2, onScreen: true }, { id: id(7), ...cut, name: 'Cut 7', durationSec: 0, clips: 0 }], 'one short row per timeline, and which is on screen')

// Auto duck and Level dialogue keep a record on their gain: the list read is the list sent back.
const kept = [{ id: 'auto-duck', type: 'volume', keyframes: { gainDb: [{ frame: 0, value: -12 }] }, duck: { depthDb: 12 } }, { id: 'leveler', type: 'volume', params: { gainDb: 0 }, leveler: { strength: 0.5 } }]
for (const [op, target] of [['update_timeline_track', { projectId, trackId }], ['update_clip', { projectId, clipId }]]) {
  const back = parseOperationInput(opOf(op), { ...target, effects: kept })
  assert.deepEqual(back.ok ? back.input.effects : back.message, kept, `${op} takes back the effect list it was read`)
}

const photo = (fill) => call('add_image_overlay', { projectId, timelineId, items: [{ assetId: 'IMG-A8', startSec: 0, durationSec: 3, fill: true }] },
  { answers: { '/agent/timeline/add-image-overlay': { clips: [{ clip: { id: clipId, overlay: { fill } } }], timeline: { id: timelineId, frameRate: 24, tracks: [{ clips: [{ endFrame: 72 }] }] } } } })
const [filled, dropped] = [await photo(true), await photo()]
assert.ifError(filled.error)
assert.ok(!('timeline' in filled.data) && filled.data.durationFrames === 72, 'a new overlay answers with its clips, not the whole timeline')
assert.doesNotMatch(filled.text, /update Slates/)
assert.match(dropped.text, /cannot fill the frame.*update Slates/, 'a desktop that dropped fill is named')

const first = await call('make_first_cut', { projectId, assetIds: ['IMG-A8'] }, { answers: { '/agent/timeline/first-cut': { name: 'First cut', timelineId, filmed: 100.4, length: 60.2, leftOut: [] } } })
assert.match(first.text, /^Made "First cut": 100 s filmed, 60 s kept\./)

assert.equal(parse('get_project', { projectId }).id, projectId, 'a project tool takes projectId as its id')
assert.equal(parse('delete_asset', { assetId }).id, assetId, 'an asset tool takes assetId as its id')
assert.ok(!parseOperationInput(opOf('get_project'), { assetId }).ok, 'and only its own')

console.log('timeline-ops: colour, copy and mix tools send what their routes read and refuse an older desktop; a timeline read carries its lists only when asked; the selection reads from its text; lists and overlays answer short')

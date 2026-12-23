// The timeline's reads and its colour, copy and mix tools, against a fake desktop:
//   1  each tool sends its route exactly what the route reads, and on a desktop without its token sends nothing and says
//      to update; so does every new field on an older tool
//   2  slates_get_timeline leaves out the pick lists and the empty fields unless asked, and names what it left out
//   3  slates_get_selection's text alone tells two clips of the same footage apart
//   4  a call that lacks only its projectId is told where to read it
// Runs against the built package (npm run build -w packages/shared first).
import assert from 'node:assert/strict'
import { ALL_OPERATIONS } from '../packages/shared/dist/index.js'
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
]) {
  const now = await call(name, input)
  assert.ifError(now.error)
  assert.deepEqual(now.sent, [{ method, path, body: name === 'list_looks' ? undefined : body }], `${name} sends its route what the route reads`)
  const older = await call(name, input, { without: token })
  assert.match(older.error?.message ?? '', /Update Slates/, `${name} says a desktop without ${token} needs updating`)
  assert.deepEqual(older.sent, [], `${name} sends nothing to a desktop without ${token}`)
}
// The older halves of the extended tools still work on a desktop from before this batch.
for (const [name, input] of [['auto_duck', { projectId, trackId, duckDb: -9 }], ['match_loudness', { projectId }], ['get_timeline_loudness', { projectId }]]) {
  assert.equal((await call(name, input, { without: 'audio-mix' })).sent.length, 1, `${name} without a new field needs no new desktop`)
}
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
]) {
  const parsed = parseOperationInput(opOf(name), input)
  assert.ok(!parsed.ok && why.test(parsed.message), `${name} refuses ${JSON.stringify(input)}: ${parsed.message}`)
}
assert.match((await call('manage_look', { action: 'apply', projectId })).error.message, /apply needs lookId and clipIds/)

// ── 2. The timeline read ──
const lists = { transitionKinds: [{ id: 'dissolve' }], audioEffects: [{ type: 'eq' }], eq: { bands: 10 }, textStyles: [{ id: 'clean' }], textFonts: [{ id: 'geist-bold' }],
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

console.log('timeline-ops: colour, copy and mix tools send what their routes read and refuse an older desktop; a timeline read carries its lists only when asked; the selection reads from its text')

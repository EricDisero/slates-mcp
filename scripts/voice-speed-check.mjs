// A voice is never sped up or slowed down by an agent, and a cut that lands in a word is named (operations/voice-speed.ts,
// speech-cuts.ts; Eric, 2026-12-24):
//   1. every tool that can set a speed refuses one on speech, sends nothing, and says what to do instead; no parameter
//      gets past it, and music, effects, silent pictures and going back to normal speed are let through;
//   2. the speed option is not offered for a voice anywhere: not in a parameter, and a new tool that takes a speed fails
//      here until it asks the refusal;
//   3. a clip edge inside a word, an unfinished sentence and two voices at once are named with the clip, the time and
//      the words, on the reads and exports an agent reviews with, on real word times; a clean cut says nothing;
//   4. a pause loses only the middle of a silence the sound agrees is silent, by the room under this voice, reading only
//      the sound around it;
//   5. the sound at the joins comes back as pictures with a review and an export, the doubtful first and the rest when
//      asked for; an app that cannot draw them says so, and a drawing that fails never costs the call;
//   6. singing is not talking: what the person named a song keeps its speed and its cuts, words over a beat are asked
//      about and never guessed, and one voice on two microphones is one voice.
// Reads the built package: run after `npm run build -w packages/shared`.
import assert from 'node:assert/strict'
import { throughApp } from './desktop-double.mjs'

const { ALL_OPERATIONS, TTS_MODELS } = await import(new URL('../packages/shared/dist/index.js', import.meta.url))
const { roomUnder } = await import(new URL('../packages/shared/dist/operations/speech-cuts.js', import.meta.url))
const op = (id) => ALL_OPERATIONS.find((o) => o.id === `slates_${id}`)
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const projectId = uuid(1)

// ── What the app holds ──
// Real word times: the shipping aligner on one of our own test voiceovers (slate docs/testing/results/2026-10-18-aligner).
const VO = [['This', 0.0127, 0.1768], ['is', 0.1946, 0.3183], ['a', 0.3362, 0.3968], ['voice', 0.3968, 0.7001], ['test', 0.7001, 0.9855], ['in', 1.0236, 1.1271], ['slates.', 1.1652, 1.5719],
  ['The', 2.2029, 2.3436], ['recording', 2.3436, 2.8061], ['should', 2.8061, 3.0273], ['sound', 3.0273, 3.3088], ['like', 3.3088, 3.4924], ['me', 3.5098, 3.6734], ['with', 4.1527, 4.3162], ['clear.', 4.35, 4.7]]
const words = (rows) => rows.map(([text, start, end]) => ({ text, start, end }))
const ASSETS = {
  tts: { type: 'audio', code: 'AUD-S1', model: 'inworld-tts-2', duration: 6.6, words: words(VO) },
  recorded: { type: 'audio', code: 'AUD-S2', model: 'uploaded', duration: 6.6, words: words(VO) },
  unheard: { type: 'audio', code: 'AUD-S3', model: 'uploaded', duration: 6.6, words: null, willHear: words(VO) },
  long: { type: 'audio', code: 'AUD-S4', model: 'uploaded', duration: 3600, words: null, willHear: words(VO) },
  song: { type: 'audio', code: 'AUD-S5', label: 'Song: Golden Hour', model: 'uploaded', duration: 60, words: words(VO), beats: { bpm: 120, beats: 118, unsure: 4 } },
  handGrid: { type: 'audio', code: 'AUD-S6', model: 'uploaded', duration: 6.6, words: words(VO), beats: { bpm: 120, beats: 118, unsure: 0, edits: 1 } },
  shakyGrid: { type: 'audio', code: 'AUD-S7', model: 'uploaded', duration: 6.6, words: words(VO), beats: { bpm: 97, beats: 40, unsure: 25 } },
  music: { type: 'audio', code: 'AUD-S8', model: 'uploaded', duration: 60, words: [] },
  sfx: { type: 'audio', code: 'AUD-S9', model: 'eleven-sfx', duration: 2, words: null },
  stock: { type: 'audio', code: 'AUD-S10', model: 'uploaded', duration: 1, words: null, settings: { stockSfxId: 'whoosh' } },
  grunt: { type: 'audio', code: 'AUD-S11', model: 'uploaded', duration: 5, words: words([['Uh', 0.4, 0.7], ['Hmm.', 2, 2.4]]) },
  talk: { type: 'video', code: 'VID-V1', model: 'seedance', duration: 8, fps: 24, words: words([['Hello', 4.0, 4.4], ['there', 4.45, 4.8], ['friend.', 4.85, 5.3]]) },
  // Nobody has said what these are: words over a beat, in a sound file and in a video, and a song nobody has looked at.
  overBeat: { type: 'audio', code: 'AUD-S12', model: 'uploaded', duration: 60, words: words(VO), beats: { bpm: 120, beats: 118, unsure: 4 } },
  clipOverBeat: { type: 'video', code: 'VID-V3', model: 'uploaded', duration: 60, fps: 24, words: words(VO), beats: { bpm: 120, beats: 118, unsure: 4 } },
  sung: { type: 'audio', code: 'AUD-S13', model: 'uploaded', duration: 60, words: words([['Golden', 0.2, 0.9], ['hour', 1.0, 1.9], ['on', 2.3, 2.5], ['the', 2.5, 2.7], ['water', 2.7, 3.9]]) },
  tune: { type: 'audio', code: 'AUD-S14', model: 'uploaded', duration: 60, words: null, beats: { bpm: 120, beats: 118, unsure: 4 } },
  musicVideo: { type: 'video', code: 'VID-V4', label: 'Music video: Golden Hour', model: 'uploaded', duration: 60, fps: 24, words: words(VO) },
  said: { type: 'audio', code: 'AUD-S15', label: 'Voice: the read with music', model: 'uploaded', duration: 60, words: words(VO), beats: { bpm: 120, beats: 118, unsure: 4 } },
  namedTts: { type: 'audio', code: 'AUD-S16', label: 'Song: not really', model: 'inworld-tts-2', duration: 6.6, words: words(VO) },
  camera: { type: 'video', code: 'VID-V5', model: 'uploaded', duration: 6.6, fps: 24, words: words(VO.map(([w, a, b]) => [w === 'slates.' ? 'plates' : w, a + 0.03, b + 0.02])) },
  hour: { type: 'audio', code: 'AUD-S17', model: 'uploaded', duration: 3600, words: Array.from({ length: 700 }, (_, i) => ({ text: `w${i}`, start: i * 5, end: i * 5 + 0.6 })) },
  river: { type: 'video', code: 'VID-V2', model: 'uploaded', duration: 10, fps: 24, words: [] },
}
const ids = Object.fromEntries(Object.keys(ASSETS).map((name, i) => [name, uuid(100 + i)]))
const rows = Object.entries(ASSETS).map(([name, a]) => ({ id: ids[name], code: a.code, label: a.label ?? null, type: a.type, model: a.model, duration: a.duration, fps: a.fps ?? null, settings: a.settings ?? {}, filePath: `C:/p/${name}` }))
const assetOf = (id) => ASSETS[Object.keys(ids).find((name) => ids[name] === id)]

let made = 0
/** A clip of an asset from `from` to `to` in the file, at `at` on the timeline, in seconds. */
const clip = (name, at, from, to, more = {}) => ({
  id: uuid(1000 + made++), assetId: name && ids[name], assetPath: `C:/p/${name}`, sourceFps: 1000, sourceInFrame: Math.round(from * 1000), sourceOutFrame: Math.round(to * 1000),
  startFrame: Math.round(at * 24), endFrame: Math.round((at + (to - from) / (more.speed ?? 1)) * 24), volume: 1, ...more,
})
const lane = (type, clips, more = {}) => ({ id: uuid(5000 + made++), type, muted: false, volume: 1, clips, ...more })
const cut = (tracks, more = {}) => ({ id: uuid(9000 + made++), projectId, name: 'Main', frameRate: 24, width: 1080, height: 1920, tracks, ...more })

const READS = new Set()
function app(timelines, { fails, loud, older, draws, room = -70, home, timing = 'aligned' } = {}) {
  const sent = [], drawn = [], heardSpans = [], heard = new Map()
  const desktop = {
    requireCapability: async () => {},
    hasCapability: async (cap) => cap !== 'selection' && cap !== older,
    get: async (path, q = {}) => {
      READS.add(path)
      if (path === fails) throw new Error('the read failed')
      if (path === '/agent/timeline' && !q.projectId) throw new Error('projectId query param required')
      if (home && path === '/agent/timelines' && !q.projectId) throw new Error('projectId is required')
      if (path === '/agent/projects') return { projects: [{ id: uuid(2) }, { id: projectId }] }
      if (path === '/agent/timelines' && q.projectId === uuid(2)) return { timelines: [] }
      if (path === '/agent/timeline') { const t = q.timelineId ? timelines.find((x) => x.id === q.timelineId) : timelines[0]; if (!t) throw new Error('Timeline not found'); return { success: true, timeline: t, clipIndex: t.tracks.flatMap((l) => l.clips.map((c) => ({ clipId: c.id, assetId: c.assetId }))) } }
      if (path === '/agent/timelines') return { timelines: timelines.filter((t) => !t.hidden) }
      if (path === '/agent/timeline/export-cuts/status') return { exportId: q.exportId, projectId, timelineId: timelines[0].id, outputPath: 'C:/a.mp4', status: 'completed', percent: 100, result: { success: true, outputPath: 'C:/a.mp4' } }
      if (path === '/agent/timeline/variants') return { slots: timelines[0].slots ?? [] }
      if (path === '/agent/assets') return { assets: rows }
      if (path === '/agent/assets/get') return { asset: rows.find((r) => r.id === q.id) }
      if (path === '/agent/assets/transcript') { const w = heard.get(q.assetId) ?? assetOf(q.assetId).words; return { assetId: q.assetId, transcript: w && { words: w, timing } } }
      if (path === '/agent/timeline/beats') { const b = assetOf(q.assetId).beats; return b ? { beats: [{}], summary: { bpm: b.bpm, beats: b.beats }, lowConfidence: [{ beats: b.unsure }], edits: Array(b.edits ?? 0).fill({}) } : { beats: null } }
      return {}
    },
    post: async (path, body) => {
      if (path === fails) throw new Error('the read failed')
      if (path === '/agent/assets/transcribe') { const w = assetOf(body.assetId).willHear ?? []; heard.set(body.assetId, w); return { transcript: { words: w } } }
      if (path === '/agent/timeline/audio-analysis') {
        // Speech at -20 dB, a room at `room`, and whatever `loud` says can still be heard.
        if (!body.projectId) throw new Error('projectId is required')
        const from = body.fromSec ?? 0, to = Math.min(assetOf(body.assetId).duration, body.toSec ?? 1e9), rate = Math.min(body.binsPerSec, 1200 / (to - from))
        heardSpans.push([from, to])
        const said = (t) => assetOf(body.assetId).words.some((w) => t >= w.start && t < w.end)
        return { binsPerSec: rate, rmsDbSeries: Array.from({ length: Math.round((to - from) * rate) }, (_, i) => { const t = from + (i + 0.5) / rate; const l = (loud ?? []).find(([a, b]) => t >= a && t < b); return l ? l[2] : said(t) ? -20 : room + (i % 3) }) }
      }
      if (path === '/agent/timeline/join-pictures') {
        drawn.push(body)
        if (draws) return draws(body)
        return { pictures: body.joins.map((_, join) => ({ join, data: `picture ${join}`, mimeType: 'image/jpeg' })), notDrawn: [] }
      }
      sent.push({ path, body })
      return { success: true, clips: [], cut: [{}], removedSec: 0, durationFrames: 1, timing: 'aligned', asset: { id: uuid(8) }, stills: [], outputPath: 'C:/a.mp4' }
    },
  }
  const cloud = { get: async (path) => ({ models: [{ model: new URL(path, 'http://x').searchParams.get('costKey') ?? 'seed-tts-3', cost_credits: 8 }] }) }
  return { ctx: throughApp({ desktop: () => desktop, cloud: () => cloud }), sent, drawn, heardSpans }
}
const run = async (id, input, timelines, options) => {
  const { ctx, sent, drawn, heardSpans } = app(timelines ?? [cut([])], options)
  const parsed = op(id).input.parse(input)
  const r = await op(id).run(parsed, ctx).then((ok) => ({ text: ok.text ?? '', data: ok.data, images: ok.images ?? [] }), (error) => ({ error: error.message }))
  return { ...r, sent, drawn, heardSpans }
}
const refused = (r, what) => {
  assert.match(r.error ?? '(it went through)', /^Refused, and nothing was changed/, `not refused: ${what}`)
  assert.equal(r.sent.length, 0, `refused, but something was sent: ${what}`)
  assert.match(r.error, /natural speed[\s\S]*middle of its silences[\s\S]*fit the picture to the voice[\s\S]*by hand/, `the refusal does not say what to do instead: ${what}`)
}
// Slates cannot tell, so it asks: nothing sent, the person asked, and no way round taught.
const asked = (r, about, what) => {
  assert.match(r.error ?? '(it went through)', about, `not asked about: ${what}`)
  assert.equal(r.sent.length, 0, `asked, but something was sent: ${what}`)
  assert.doesNotMatch(r.error, /slates_find_beats/, `the answer names a way round: ${what}`)
}
const OVER_BEAT = /^Nothing was changed: \S+ has words over a steady beat\. That is a song, or a voice with music under it[\s\S]*Ask the person, and never decide it yourself\. If they say it is a song[\s\S]*starts “Song:”/
const passes = (r, what) => { assert.equal(r.error, undefined, `${what}: ${r.error}`); assert.ok(r.sent.length > 0, `nothing was sent: ${what}`) }
let checked = 0
const each = async (cases, test) => { for (const [what, value] of Object.entries(cases)) { await test(value, what); checked++ } }

// ── 1a. Making a voice ──
const speak = (extra) => run('generate_audio', { projectId, prompt: 'Welcome to the tour.', confirm: true, approvedCredits: 8, ...extra })
for (const model of TTS_MODELS) for (const speed of [0.5, 0.86, 0.99, 1.05, 2]) refused(await speak({ model, voiceId: 'v', speed }), `${model} at ${speed}`)
for (const model of TTS_MODELS) {
  for (const speed of [undefined, 1]) {
    const r = await speak({ model, voiceId: 'v', ...(speed ? { speed } : {}) })
    if (r.sent.length) assert.equal(r.sent.at(-1).body.speed, undefined, 'a voice is sent with a speed')
    assert.doesNotMatch(r.error ?? '', /^Refused/, `${model} at its own speed is refused`)
  }
}
// Seed Audio makes voices and places alike: it asks, whatever the language, until the prompt says that nobody speaks.
const seed = (prompt) => speak({ model: 'seed-audio-1.5', durationSeconds: 5, prompt, speed: 0.8 })
await each(Object.fromEntries(['A tired man at a bus stop says "I missed it again."', 'A warm narrator reads the opening line over soft rain', "A woman yells 'get out' in a stairwell", 'An old man mutters about the weather',
  'Two people arguing in the next room, muffled', 'A commentator calls the last lap of the race', 'Una mujer dice: ven aqui, por favor', 'Man: I missed it again. Rain outside.', 'A man at a bar. No music, no other voices.',
  'Heavy rain on a tin roof, distant thunder', 'A blown guitar amp speaker hums'].map((p) => [p, p])),
  async (prompt) => asked(await seed(prompt), /^Nothing was made and nothing was charged: does anybody speak in this sound\?[\s\S]*leave speed out[\s\S]*“No voices\.” in the prompt/, `Seed Audio: ${prompt}`))
refused(await speak({ model: 'seed-audio-1.5', durationSeconds: 5, prompt: 'Rain in @Audio 1', audioReferenceAssetIds: [ids.tts], speed: 0.8 }), 'Seed Audio on a voice reference')
await each(Object.fromEntries(['Heavy rain on a tin roof, distant thunder. No voices.', 'A small empty bar at night, a fridge hum, no voices and no music', 'A diesel engine idles in a tunnel, without any people talking',
  'A blown guitar amp speaker hums. No voices.', 'A neon sign reading "OPEN" buzzes, no talking', 'A cat asks for food with a long meow. Nobody speaks.', 'Footsteps on gravel, a host of crows, no music or speech'].map((p) => [p, p])),
  async (prompt) => { const r = await seed(prompt); assert.doesNotMatch(r.error ?? '', /does anybody speak|^Refused/, `a sound bed is refused its speed: ${prompt}`) })

// ── 1b. A clip on the timeline ──
const onLane = (name, more) => { const c = clip(name, 0, 0, 6, more); return { c, t: [cut([lane(ASSETS[name].type, [c])])] } }
const setSpeed = (c, t, change) => run('update_clip', { projectId, clipId: c.id, ...change }, t)
const ramp = [{ frame: 0, value: 1 }, { frame: 24, value: 0.5 }]
const apply = (clips, type = 'audio', more = {}) => run('apply_timeline', { projectId, settings: { frameRate: 30 }, tracks: [{ type, name: 'L', clips, ...more }] })
await each({ 'a generated voice': 'tts', 'a recorded voice': 'recorded', 'a voice nobody has transcribed': 'unheard', 'a voice with a grid laid by hand': 'handGrid', 'a voice the beat finder was unsure of': 'shakyGrid', 'a video where somebody talks': 'talk' }, async (name, what) => {
  const { c, t } = onLane(name)
  for (const speed of [0.86, 1.01, 2]) refused(await setSpeed(c, t, { speed }), `${what} at ${speed}`)
  refused(await setSpeed(c, t, { speedRamp: ramp }), `${what} on a ramp`)
  for (const change of [{ speed: 1 }, { speed: null }, { speedRamp: null }, { volume: 0.5 }]) passes(await setSpeed(c, t, change), `${what}: ${JSON.stringify(change)}`)
})
await each({ music: 'music', 'a song with singing': 'song', 'a made effect': 'sfx', 'a stock effect': 'stock', 'a sound with no real words': 'grunt', 'a music video, as the person named it': 'musicVideo', 'a silent picture': 'river' }, async (name, what) => {
  const { c, t } = onLane(name)
  passes(await setSpeed(c, t, { speed: 0.5 }), `${what} slowed`)
  passes(await setSpeed(c, t, { speedRamp: ramp }), `${what} on a ramp`)
})
await each({ 'words over a beat': 'overBeat', 'a video with words over a beat': 'clipOverBeat' }, async (name, what) => {
  const { c, t } = onLane(name)
  asked(await setSpeed(c, t, { speed: 0.5 }), OVER_BEAT, what); asked(await setSpeed(c, t, { speedRamp: ramp }), OVER_BEAT, `${what}, on a ramp`)
  asked(await apply([{ assetId: ids[name], durationSec: 5, speed: 0.86 }], ASSETS[name].type), OVER_BEAT, `${what}, written slow`)
})
await each({ 'a voice with music under it, as the person named it': 'said', 'a generated voice named a song': 'namedTts' }, async (name, what) => { const { c, t } = onLane(name); refused(await setSpeed(c, t, { speed: 0.5 }), what) })
assert.match((await setSpeed(...Object.values(onLane('recorded')), { speed: 0.5 })).error, /Is it singing, not talking\? Ask the person/, 'a singer has no way to say so')
assert.doesNotMatch((await setSpeed(...Object.values(onLane('tts')), { speed: 0.5 })).error, /singing/, 'a generated voice is asked whether it is a song')
{
  // Judged as the call leaves it: nothing in one call both slows a voice and lets it be heard.
  await each({ 'turned up from nothing': { volume: 0 }, 'already slowed and silent': { speed: 0.5, volume: 0 } }, async (more, what) => {
    for (const change of [{ speed: 0.5, volume: 1 }, { speedRamp: ramp, volume: 1 }, { speed: 0.5, volume: null }]) { const { c, t } = onLane('talk', more); refused(await setSpeed(c, t, change), `a talking video ${what}: ${JSON.stringify(change)}`) }
  })
  { const { c, t } = onLane('talk', { speed: 0.5, speedRamp: ramp, volume: 0 }); refused(await setSpeed(c, t, { speedRamp: null, volume: 1 }), 'its ramp taken off, slow under it, and turned up') }
  { const { c, t } = onLane('talk', { volume: 0 }); passes(await setSpeed(c, t, { speed: 1, volume: 1 }), 'turned up at its own speed') }
  { const { c, t } = onLane('talk', { muted: true }); passes(await setSpeed(c, t, { speed: 0.5, volume: 1 }), 'turned up and still muted') }
  // A split edit that lets the sound of a silent picture run on into somebody talking.
  { const c = clip('talk', 0, 0, 3); refused(await setSpeed(c, [cut([lane('video', [c])])], { speed: 0.5, audioOffsetFrames: 48 }), 'a split edit that reaches a voice') }
  { const c = clip('talk', 0, 0, 3, { speed: 0.5 }); refused(await setSpeed(c, [cut([lane('video', [c])])], { audioOffsetFrames: 48 }), 'the same on a clip already slowed') }
  // What a person slowed by hand stays theirs: a call about something else goes through.
  { const { c, t } = onLane('talk', { speed: 0.5 }); passes(await setSpeed(c, t, { volume: 0.8 }), 'the level of a voice a person slowed') }
}
{
  // A talking video slows when nobody hears it: muted, faded to nothing, on a muted lane, or silenced by the same call.
  for (const more of [{ muted: true }, { volume: 0 }]) { const { c, t } = onLane('talk', more); passes(await setSpeed(c, t, { speed: 0.5 }), `a talking video, ${JSON.stringify(more)}`) }
  { const c = clip('talk', 0, 0, 6); passes(await setSpeed(c, [cut([lane('video', [c], { muted: true })])], { speed: 0.5 }), 'a talking video on a muted lane') }
  { const { c, t } = onLane('talk'); passes(await setSpeed(c, t, { speed: 0.5, volume: 0 }), 'slowed and silenced at once') }
  { const c = clip('talk', 0, 0, 3); passes(await setSpeed(c, [cut([lane('video', [c])])], { speed: 0.5 }), 'the part of a video before anybody talks') }
  // Muting does not make a voice file fair game: its pieces are unmuted later.
  { const { c, t } = onLane('tts', { muted: true }); refused(await setSpeed(c, t, { speed: 0.5 }), 'a muted voice file') }
  // Its picture and its sound are two linked clips: the picture's speed reaches the sound.
  const linkId = uuid(77), picture = clip('talk', 0, 0, 6, { linkId, soundSplit: true }), sound = clip('talk', 0, 0, 6, { linkId })
  refused(await setSpeed(picture, [cut([lane('video', [picture]), lane('audio', [sound])])], { speed: 0.5 }), 'a picture whose linked sound talks')
  refused(await setSpeed(picture, [cut([lane('video', [picture]), lane('audio', [sound])])], { speed: 0.5, volume: 0 }), 'a silenced picture whose linked sound still talks')
  passes(await setSpeed(picture, [cut([lane('video', [picture]), lane('audio', [{ ...sound, muted: true }])])], { speed: 0.5 }), 'a picture whose linked sound is muted')
  // A picture linked to a separate recording (review 11, Y-7): muting that one is no way through, unlinking is, and it says so.
  const shot = clip('river', 0, 0, 6, { linkId: uuid(78) }), read = clip('recorded', 0, 0, 6, { linkId: uuid(78), muted: true }), pair = [cut([lane('video', [shot]), lane('audio', [read])])]
  const held = await setSpeed(shot, pair, { speed: 0.5 })
  refused(held, 'a picture linked to a voice recording'); assert.match(held.error, /linked to the clip you named[\s\S]*slates_link_clips with link: false/)
  assert.doesNotMatch((await setSpeed(read, pair, { speed: 0.5 })).error, /unlink/, 'the voice itself is told to unlink')
  passes(await setSpeed(shot, [cut([lane('video', [{ ...shot, linkId: null }]), lane('audio', [{ ...read, linkId: null }])])], { speed: 0.5 }), 'the same picture, unlinked')
}
{
  // Wherever the clip is: a named cut, inside a compound clip, a slot's alternative. A compound clip is what plays in it.
  const c = clip('tts', 0, 0, 6), other = cut([lane('audio', [c])], { name: 'Other' })
  refused(await setSpeed(c, [cut([]), other], { speed: 0.9 }), 'a voice on another cut')
  const inner = cut([lane('audio', [c])], { hidden: true }), compound = clip(null, 0, 0, 6, { kind: 'compound', compoundTimelineId: inner.id, assetId: null })
  const holds = [cut([lane('video', [compound])]), inner]
  refused(await setSpeed(compound, holds, { speed: 0.9 }), 'a compound clip with a voice in it')
  refused(await setSpeed(c, holds, { speed: 0.9 }), 'a voice inside a compound clip')
  refused(await setSpeed(c, [cut([], { slots: [{ alternatives: [{ sequenceId: inner.id }] }] }), inner], { speed: 0.9 }), "a voice in a slot's alternative")
  const lost = await setSpeed({ id: uuid(4) }, [cut([])], { speed: 0.9 })
  assert.match(lost.error, /Nothing was changed/, 'a clip nobody can find is let through'); assert.equal(lost.sent.length, 0)
  const { c: l, t } = onLane('long'), long = await setSpeed(l, t, { speed: 0.9 })
  assert.match(long.error, /slates_transcribe_asset/, 'a long file nobody has heard is let through'); assert.equal(long.sent.length, 0)
}
{
  // Stretched to fit, a voice would change speed too; a plain picture stretches, and a slowed voice may go back to its own.
  const interview = clip(null, 0, 0, 10, { assetPath: 'C:/m/interview.mov' })
  const stretchImport = () => run('stretch_clip', { projectId, clipId: interview.id, sec: 12 }, [cut([lane('video', [interview])])])
  refused(await stretchImport(), 'a file outside Media stretched from ten seconds to twelve')
  interview.muted = true
  passes(await stretchImport(), 'a muted import')
  const voice = clip('recorded', 0, 0, 4), river = clip('river', 5, 0, 4), slowed = clip('recorded', 20, 0, 4, { speed: 0.5 })
  const t = [cut([lane('audio', [voice, slowed]), lane('video', [river])])], stretch = (c, at) => run('stretch_clip', { projectId, clipId: c.id, ...at }, t)
  refused(await stretch(voice, { frame: 120 }), 'a voice stretched by its end'); refused(await stretch(voice, { edge: 'start', sec: 1 }), 'a voice stretched by its start')
  passes(await stretch(river, { frame: 240 }), 'a silent picture stretched'); passes(await stretch(slowed, { frame: 480 + 96 }), 'a slowed voice stretched back to its own speed')
}
{
  // Slow it silent, then turn the sound on; or put a voice in a slowed clip's place; or paste a slowed clip's speed.
  const slow = clip('talk', 0, 0, 6, { speed: 0.5, muted: true }), t = [cut([lane('video', [slow])])]
  refused(await run('mute_clips', { projectId, clipIds: [slow.id], muted: false }, t), 'unmuting a slowed voice')
  passes(await run('mute_clips', { projectId, clipIds: [slow.id], muted: true }, t), 'muting one')
  const faded = clip('talk', 0, 0, 6, { speed: 0.5, volume: 0 })
  refused(await run('update_clip', { projectId, clipId: faded.id, volume: 1 }, [cut([lane('video', [faded])])]), 'turning a slowed voice up')
  const under = clip('talk', 0, 0, 6, { speed: 0.5 }), quiet = lane('video', [under], { muted: true })
  refused(await run('update_timeline_track', { projectId, trackId: quiet.id, muted: false }, [cut([quiet])]), 'unmuting the lane of a slowed voice')
  const ordinary = clip('talk', 0, 0, 6, { muted: true })
  passes(await run('mute_clips', { projectId, clipIds: [ordinary.id], muted: false }, [cut([lane('video', [ordinary])])]), 'unmuting a voice at its own speed')
  const river = clip('river', 0, 0, 6, { speed: 0.5 }), voice = clip('recorded', 0, 0, 6), bed = clip('music', 7, 0, 6), plain = clip('river', 7, 0, 6)
  const all = [cut([lane('video', [river, plain]), lane('audio', [voice, bed])])]
  const paste = (from, to, parts) => run('paste_clip_settings', { projectId, fromClipId: from.id, toClipIds: [to.id], parts }, all)
  refused(await paste(river, voice, ['speed']), 'pasting a slowed speed on a voice')
  passes(await paste(river, bed, ['speed']), 'pasting it on music'); passes(await paste(plain, voice, ['speed']), 'pasting normal speed on a voice'); passes(await paste(river, voice, ['sound']), 'pasting the sound settings')
  // Speed and level pasted together, or a level alone on a slowed silent clip.
  const loudSlow = clip('river', 0, 0, 6, { speed: 0.5, volume: 1 }), hushed = clip('talk', 7, 0, 6, { volume: 0 }), hushedSlow = clip('talk', 14, 0, 6, { volume: 0, speed: 0.5 })
  const pasteOn = (to, parts) => run('paste_clip_settings', { projectId, fromClipId: loudSlow.id, toClipIds: [to.id], parts }, [cut([lane('video', [loudSlow, hushed, hushedSlow])])])
  refused(await pasteOn(hushed, ['speed', 'sound']), 'a slow speed and a level pasted at once'); refused(await pasteOn(hushedSlow, ['sound']), 'a level pasted on a slowed silent voice')
  passes(await pasteOn(hushed, ['speed']), 'a slow speed pasted on a silent clip'); passes(await pasteOn(hushed, ['sound']), 'a level pasted on a voice at its own speed')
  refused(await run('edit_cut', { projectId, action: 'replace', clipId: river.id, assetId: ids.talk }, all), 'a talking take in a slowed place')
  passes(await run('edit_cut', { projectId, action: 'replace', clipId: plain.id, assetId: ids.talk }, all), 'a talking take in an ordinary place')
}

// ── 1c. A whole timeline written at once ──
await each({
  'a speed': { durationSec: 5, speed: 0.86 }, 'a clip longer than its file': { durationSec: 7.7 }, 'an in and out longer than the clip': { sourceInSec: 0, sourceOutSec: 6, durationSec: 4 },
  'the same in frames': { startFrame: 0, endFrame: 200, sourceInFrame: 0, sourceOutFrame: 100, sourceFps: 25 },
}, async (spec, what) => { refused(await apply([{ assetId: ids.recorded, ...spec }]), `slates_apply_timeline, ${what}`); passes(await apply([{ assetId: ids.music, ...spec }]), `music, ${what}`) })
{
  // A voice the person slowed by hand does not hold up a whole timeline written again (review 12, Z-7); a new speed, or another voice at that one, does.
  const old = cut([lane('audio', [clip('recorded', 0, 0, 4, { speed: 0.8 }), clip('tts', 6, 0, 4)]), lane('video', [clip('talk', 0, 0, 6, { speed: 0.5, muted: true })])], { name: 'Film' })
  const again = (spec, where = { timelineId: old.id }, type = 'audio') => run('apply_timeline', { projectId, ...where, tracks: [{ type, name: 'L', clips: [spec] }] }, [old])
  const slowed = { assetId: ids.recorded, durationSec: 5, speed: 0.8 }
  passes(await again({ ...slowed, startSec: 3 }), 'a voice already slowed by hand, written again'); passes(await again(slowed, { name: 'Film' }), 'the same, by the name of its timeline')
  passes(await again({ assetId: ids.recorded, sourceInSec: 0, sourceOutSec: 4, durationSec: 5 }), 'the same, by its length')
  refused(await again({ ...slowed, speed: 0.6 }), 'it is slowed further'); refused(await again({ ...slowed, assetId: ids.tts }), 'another voice at that speed')
  refused(await again({ assetId: ids.talk, durationSec: 12, speed: 0.5 }, undefined, 'video'), 'a silent slowed picture written with its sound on'); refused(await apply([slowed]), 'a new timeline with that voice')
}
refused(await apply([{ assetPath: 'c:/P/RECORDED', durationSec: 5, speed: 0.9 }]), 'a voice named by its file')
refused(await apply([{ assetPath: 'C:/m/interview.mov', durationSec: 12, sourceOutSec: 10 }]), 'an unchecked import stretched by a timeline write')
await each({ 'its own length': { durationSec: 6.6 }, 'a part of it': { sourceInSec: 1, sourceOutSec: 3, durationSec: 2 }, 'speed 1': { durationSec: 3, speed: 1 }, 'a rounded frame': { sourceInSec: 1, sourceOutSec: 3, durationFrames: 61 } },
  async (spec, what) => passes(await apply([{ assetId: ids.recorded, ...spec }]), `a voice at ${what}`))
refused(await apply([{ assetId: ids.talk, durationSec: 8, speed: 0.75 }], 'video'), 'a talking video written slow')
passes(await apply([{ assetId: ids.talk, durationSec: 8, speed: 0.75, muted: true }], 'video'), 'the same with its sound off')
passes(await apply([{ assetId: ids.river, durationSec: 8, speed: 0.75 }], 'video'), 'a silent picture written slow')

// ── 2. Nobody is offered it, and nobody gets past ──
{
  const fields = (schema, path = '', out = []) => {
    const def = schema?._def
    if (!def) return out
    if (def.typeName === 'ZodObject') for (const [key, value] of Object.entries(schema.shape)) { out.push([`${path}${key}`, value]); fields(value, `${path}${key}.`, out) }
    for (const inner of [def.innerType, def.schema, def.type, def.valueType, ...(def.options ?? [])]) if (inner && typeof inner === 'object') fields(inner, path, out)
    return out
  }
  const said = (v) => v?.description ?? v?._def?.innerType?.description ?? ''
  const takes = ALL_OPERATIONS.flatMap((o) => fields(o.input).filter(([name]) => /(?:^|\.)(?:speed|speedRamp|speakingRate|speechRate|playbackRate|tempo|rate)$/.test(name)).map(([name, field]) => [`${o.id} ${name}`, said(field)]))
  assert.deepEqual(takes.map(([name]) => name).sort(), ['slates_generate_audio speed', 'slates_update_clip speed', 'slates_update_clip speedRamp'],
    'a tool gained or lost a speed: it must ask operations/voice-speed.ts first, and be tested above')
  for (const [name, text] of takes) assert.match(text, /refused/i, `${name} does not say a voice is refused`)
  assert.doesNotMatch(said(op('generate_audio').input.shape.speed), /seed-tts|inworld|speech rate/i, 'speed is offered for a voice again')
  // No parameter carries a refused speed on.
  const { c, t } = onLane('tts'), extras = { confirm: true, confirmAdvisory: true, force: true, allowVoiceSpeed: true, ripple: true, speedSound: 'keep-pitch' }
  const { ctx, sent } = app(t)
  await assert.rejects(() => op('update_clip').run({ projectId, clipId: c.id, speed: 0.86, ...extras }, ctx), /^Error: Refused/, 'something carries a voice speed on')
  assert.equal(sent.length, 0)
}

// ── 3. The speech check ──
const look = async (tracks) => (await run('get_timeline', { projectId }, [cut(tracks)]))
const speechOf = (text) => /Speech check[\s\S]*?(?=\nSpeech joins|\n\n)/.exec(text)?.[0] ?? ''
const joinsOf = (text) => (/Speech joins[^\n]*\n([\s\S]*?)(?=\n\n)/.exec(text)?.[1] ?? '').split('\n').filter(Boolean)
{
  // The real case: the same voiceover, cut at 3.45 s inside "like", and cut cleanly after "slates."
  const bad = clip('recorded', 1, 0, 3.4), clean = clip('recorded', 0, 0, 1.85)
  const said = speechOf((await look([lane('audio', [bad])])).text)
  assert.match(said, /AUD-S2 ends at 4\.4\d? s inside the word “like” \(“[^”]*sound like”\)/, `a cut inside a word is not named: ${said}`)
  assert.equal(speechOf((await look([lane('audio', [clean])])).text), '', 'a clean cut is warned about')
  const late = speechOf((await look([lane('audio', [clip('recorded', 0, 2.6, 4.95)])])).text)
  assert.match(late, /AUD-S2 starts at 0 s inside the word “recording”/, 'a clip starting inside a word is not named')
  assert.match(speechOf((await look([lane('audio', [clip('recorded', 0, 0, 3.05)])])).text), /in the middle of a sentence: it plays “[^”]*should” and leaves out “sound like me/, 'an unfinished sentence is not named')
  assert.match(speechOf((await look([lane('audio', [clip('recorded', 0, 0, 1.58)])])).text), /right on the end of “slates\.”: a quiet ending is lost/, 'a cut on the very end of a word is not named')
  // A split that plays straight on, words taken out of a take, a reversed or silent clip and a song are nobody's mistake.
  assert.equal(speechOf((await look([lane('audio', [clip('recorded', 0, 0, 3.4), clip('recorded', 3.4, 3.4, 4.95)])])).text), '', 'a split in a take that plays on is warned about')
  assert.equal(speechOf((await look([lane('audio', [clip('recorded', 0, 0, 1.85), clip('recorded', 1.85, 2.15, 4.95)])])).text), '', 'a shortened pause is warned about')
  for (const [name, more] of [['recorded', { muted: true }], ['song', {}], ['music', {}], ['sfx', {}]]) assert.equal(speechOf((await look([lane('audio', [clip(name, 0, 0, 1.4, more)])])).text), '', `${name} ${JSON.stringify(more)} is warned about`)

  // Narration over somebody talking.
  const talking = clip('talk', 0, 0, 8), over = clip('recorded', 3, 0, 4.95), after = clip('recorded', 5.5, 0, 4.95)
  const both = speechOf((await look([lane('video', [talking]), lane('audio', [over])])).text)
  assert.match(both, /Two voices talk at once from 4 s to 4\.57 s: AUD-S2 says “in slates\.” while VID-V1 says “Hello there”/, `two voices at once are not named: ${both}`)
  for (const [tracks, what] of [[[lane('video', [talking]), lane('audio', [after])], 'narration after the line'], [[lane('video', [{ ...talking, muted: true }]), lane('audio', [over])], 'narration over a muted clip'], [[lane('video', [{ ...talking, volume: 0.05 }]), lane('audio', [over])], 'a voice turned down to a bed']]) {
    assert.doesNotMatch(speechOf((await look(tracks)).text), /Two voices/, `${what} is warned about`)
  }
  assert.match(speechOf((await look([lane('audio', [clip('recorded', 0, 0, 6, { speed: 0.86 })])])).text), /AUD-S2 at 0 s is a voice playing at 86% speed/, 'a voice at another speed is not named')
  assert.match(speechOf((await look([lane('audio', [clip('unheard', 0, 0, 6)])])).text), /Not checked, because nobody has transcribed them: AUD-S3/, 'a file nobody has heard is passed over in silence')

  // Singing: named, over a beat, on a music lane or under the voice, its words are not dialogue.
  const lyric = (name, more) => lane(ASSETS[name].type, [clip(name, 0, 0, 3.4), clip(name, 3.4, 4.5, 6)], more)
  for (const [tracks, what] of [[[lyric('song')], 'a song cut in a lyric'], [[lyric('musicVideo')], 'a music video cut in a lyric'], [[lyric('sung', { name: 'Music' })], 'a song on a lane named Music'], [[lane('audio', [clip('musicVideo', 0, 0, 5, { speed: 0.5 })])], 'a music video a person slowed'], [[lane('audio', [clip('tune', 0, 0, 5)])], 'music with a beat and no words read']]) {
    const { text } = await look(tracks)
    assert.equal(speechOf(text), '', `${what} is warned about: ${text.slice(0, 300)}`); assert.deepEqual(joinsOf(text), [], `${what} has speech joins`)
  }
  for (const [name, code] of [['overBeat', 'AUD-S12'], ['clipOverBeat', 'VID-V3']]) {
    const found = speechOf((await look([lyric(name)])).text)
    assert.match(found, new RegExp(`Not judged: ${code}\\. Words over a steady beat[^\\n]*Ask the person which`)); assert.doesNotMatch(found, /inside the word|to fix/, 'its cuts are judged all the same')
  }
  assert.match(speechOf((await look([lane('audio', [clip('said', 0, 0, 3.4)])])).text), /AUD-S15 ends at 3\.4\d? s inside the word “like”/, 'a voice with music under it, as the person named it, is not checked')
  assert.doesNotMatch(speechOf((await look([lane('audio', [clip('tts', 0, 0, 6)]), lane('audio', [clip('sung', 0, 0, 5, { volume: 0.15 })])])).text), /Two voices/, 'a song 16.5 dB under the voice is a second voice')
  assert.match(speechOf((await look([lane('audio', [clip('sung', 0, 0, 3.4)])])).text), /inside the word “water”[\s\S]*If one of these is singing, these are not faults: ask the person/, 'a warning in a song nobody named does not say it may be one')
  assert.doesNotMatch(speechOf((await look([lane('audio', [clip('tts', 0, 0, 3.4)])])).text), /singing/, 'a generated voice is called singing')
  // A camera and its recorder: the same words at the same moment, however each was transcribed.
  const mics = (more) => [lane('video', [clip('camera', 0, 0, 1.85), clip('camera', 1.85, 2.1, 4.95)]), lane('audio', [clip('recorded', more, 0, 1.85), clip('recorded', more + 1.85, 2.1, 4.95)])]
  const pair = (await look(mics(0))).text
  assert.equal(speechOf(pair), '', `a camera and its recorder are warned about: ${speechOf(pair)}`); assert.equal(joinsOf(pair).length, 3, `one voice on two microphones hands over to itself: ${joinsOf(pair)}`)
  assert.match(speechOf((await look(mics(0.8))).text), /Two voices talk at once/, 'the same voice twice, out of step, is let by')

  // Every join, clean or not, with the words that play either side and the gap: an agent reads the flow back.
  const joins = async (tracks) => joinsOf((await look(tracks)).text)
  assert.deepEqual(await joins([lane('audio', [clip('recorded', 0, 0, 1.75), clip('recorded', 1.75, 2.0, 4.95)])]), [
    '1. 0 s: starts “This is a voice test in”', '2. 1.75 s: “is a voice test in slates.” | 381 ms | “The recording should sound like me”', '3. 4.71 s: ends “should sound like me with clear.”',
  ], 'the joins of a clean cut')
  const chopped = await joins([lane('audio', [clip('recorded', 0, 0, 3.4), clip('recorded', 3.4, 2.6, 4.95)])])
  assert.match(chopped[1], /sound like…” \| 17 ms \| “…recording should/, `a word cut in half is not shown cut: ${chopped}`)
  assert.equal((await joins([lane('audio', [clip('recorded', 0, 0, 3.4), clip('recorded', 3.4, 3.4, 4.95)])])).length, 2, 'a split that plays straight on is shown as a cut')
  const lanes = await joins([lane('video', [clip('talk', 0, 0, 8)]), lane('audio', [clip('recorded', 3, 0, 1.85), clip('recorded', 9, 2, 4.95)])])
  assert.match(lanes[0], /^1\. 3 s: starts “This is a voice/, `the first voice heard is not the first shown: ${lanes}`)
  assert.match(lanes[1], /^2\. 4 s: “is a voice test in slates\.” \| overlap 5\d\d ms \| “Hello there friend\.”/, `narration over a line is not shown as an overlap: ${lanes}`)
  assert.match(lanes[2], /^3\. 9 s: “Hello there friend\.” \| 39\d\d ms \| “The recording/, `the voice heard last, on the other lane, is not the one shown before: ${lanes}`)
  // A line dropped into a pause of a longer take: both of its sides are joins.
  const inside = await joins([lane('audio', [clip('recorded', 0, 0, 6.6)]), lane('audio', [clip('talk', 1.6, 4.0, 4.42)])])
  assert.equal(inside.length, 4, `a line inside a pause: ${inside}`); assert.match(inside[1], /slates\.” \| \d+ ms \| “Hello”/); assert.match(inside[2], /“Hello” \| \d+ ms \| “The recording/)
  assert.deepEqual(await joins([lane('audio', [clip('song', 0, 0, 5), clip('music', 5, 0, 5)]), lane('audio', [clip('recorded', 0, 0, 5, { muted: true })])]), [], 'a song or a muted voice has joins')
  const many = await joins([lane('audio', Array.from({ length: 60 }, (_, i) => clip('recorded', i * 2, 0, 1.85)))])
  assert.equal(many.length, 41); assert.match(many.at(-1), /and 21 more, after 78 s/, 'joins left out are not counted')

  // On every read and export an agent reviews with, and while it cuts. It warns: the work goes through.
  const t = () => { const c = clip('recorded', 1, 0, 3.4); return { c, t: [cut([lane('audio', [c])])] } }
  const reviews = { visual_qa_sample: () => ({ projectId }), export_video: () => ({ projectId, outputPath: 'C:/a.mp4' }), edit_timeline_clips: (c) => ({ projectId, action: 'trim', clipId: c.id, edge: 'end', frame: 105 }) }
  for (const [id, input] of Object.entries(reviews)) { const { c, t: timelines } = t(); const r = await run(id, input(c), timelines); passes(r, id); assert.match(r.text, /inside the word “like”/, `slates_${id} does not name the word it cut`); assert.match(r.text, /Speech joins/, `slates_${id} does not give the joins`) }
  // Named by its timeline alone, with Slates on its home screen: found all the same. If it cannot be read, it says so.
  {
    const film = cut([lane('audio', [clip('recorded', 1, 0, 3.4)])]), out = { timelineId: film.id, outputPath: 'C:/a.mp4' }
    const found = await run('export_video', out, [film], { home: true })
    passes(found, 'an export by its timeline alone'); assert.match(found.text, /inside the word “like”/, 'an export by its timeline alone is not checked'); assert.equal(found.images.length, 2); assert.equal(found.drawn[0].projectId, projectId)
    const lost = await run('export_video', { ...out, timelineId: uuid(3) }, [film], { home: true })
    passes(lost, 'an export nobody can check'); assert.match(lost.text, /The speech of this cut was not checked \(Slates could not tell which project/)
  }
  // An app that cannot say stays silent, and never fails the read.
  const { ctx } = app([cut([lane('audio', [clip('recorded', 1, 0, 3.4)])])]), mute = { ...ctx, desktop: () => ({ ...ctx.desktop(), hasCapability: async (cap) => cap !== 'transcripts' }) }
  assert.doesNotMatch((await op('get_timeline').run({ projectId }, mute)).text, /Speech check/)
}

// ── 4. Pauses ──
{
  const c = clip('recorded', 0, 0, 6.6), t = [cut([lane('audio', [c])])]
  const pause = (pauses, options) => run('cut_by_transcript', { projectId, clipId: c.id, pauses }, t, options)
  const kept = async (options) => { const r = await pause([6], options); passes(r, 'a pause'); const [range] = r.sent.at(-1).body.ranges; assert.equal(r.sent.at(-1).body.pauses, undefined); return range }
  const quiet = await kept()
  assert.ok(quiet.startSec >= 1.5719 + 0.12 && quiet.endSec <= 2.2029 - 0.12 && quiet.endSec > quiet.startSec, `a cut pause leaves too little air: ${JSON.stringify(quiet)}`)
  // A soft ending 20 dB under the voice runs 130 ms past where its word seems to stop: the cut waits for real silence.
  assert.ok((await kept({ loud: [[1.5719, 1.7, -40]] })).startSec >= 1.7 + 0.12, 'a quiet word ending is cut off')
  const waits = (r, why, label) => { assert.equal(r.error, undefined, label); assert.equal(r.sent.length, 0, `${label}: it was cut`); assert.equal(r.data.requires_clarification, true, label); assert.match(r.text, /^Nothing was cut yet\. One pause waits for the person: the pause after “slates\.”, 1\.72 s to 2\.05 s in the file: [\s\S]*confirmPauses: \[\{"startSec":1\.72,"endSec":2\.05\}\]/, label); assert.match(r.text, why, label) }
  const HEARD = /something can be heard in it/
  waits(await pause([6], { loud: [[1.8, 2.0, -24]] }), HEARD, 'a word the transcript missed')
  assert.match((await pause([4])).error, /too short/, 'a pause with no room is cut')
  assert.match((await run('cut_by_transcript', { projectId, clipId: c.id, ranges: [{ startSec: 1.6, endSec: 2.5 }] }, t)).text, /2\.5 s is inside “recording”/, 'a range that lands in a word is not named')
  const cleanUp = async (extra) => (await run('clean_up_dialogue', { projectId, clipId: c.id, action: 'apply', ...extra }, t)).sent.at(-1).body.options
  assert.ok((await cleanUp({})).keepAirSec >= 0.12 && (await cleanUp({ options: { fillers: false } })).keepAirSec >= 0.12, 'a clean-up leaves too little air')
  assert.equal(op('clean_up_dialogue').input.safeParse({ projectId, clipId: c.id, options: { keepAirSec: 0.05 } }).success, false, 'a clean-up may leave 50 ms')
  // The room under this voice, not a fixed level: an ordinary room is cut, a soft word in it is not, and a room too loud to tell says so.
  for (const room of [-60, -48, -46]) {
    const range = await kept({ room }); assert.ok(range.startSec >= 1.5719 + 0.12 && range.endSec <= 2.2029 - 0.12, `a pause in a room at ${room} dB is cut too close`)
    waits(await pause([6], { room, loud: [[1.8, 2.0, room + 12]] }), HEARD, `a soft word 12 dB over a room at ${room} dB`)
  }
  // An ordinary room, 15 to 24 dB under the voice (review 11, Y-1): a pause as flat as the room is cut, a soft word 5 dB over it waits.
  for (const room of [-43, -40, -38]) {
    const range = await kept({ room }); assert.ok(range.startSec >= 1.5719 + 0.12 && range.endSec <= 2.2029 - 0.12, `a pause in a room at ${room} dB is cut too close`)
    waits(await pause([6], { room, loud: [[1.8, 2.0, room + 6]] }), HEARD, `a soft word 5 dB over a room at ${room} dB`)
  }
  // One doubtful pause never stops the clear ones, and the person's yes is enough for the rest, between the words.
  const soft = { room: -40, loud: [[1.8, 2.0, -33]] }, mixed = await pause([6, 12], soft)
  passes(mixed, 'one doubtful pause of two'); assert.equal(mixed.sent.at(-1).body.ranges.length, 1); assert.ok(mixed.sent.at(-1).body.ranges[0].startSec > 3.6734, 'the clear pause is not the one cut')
  assert.match(mixed.text, /^Cut 1 stretch[\s\S]*One pause waits for the person: the pause after “slates\.”, 1\.72 s to 2\.05 s in the file/)
  const SIX = { startSec: 1.72, endSec: 2.05 }, TWELVE = { startSec: 3.82, endSec: 4 }, say = (pauses, confirmPauses, options) => run('cut_by_transcript', { projectId, clipId: c.id, pauses, confirmPauses }, t, options)
  const yes = async (pauses, options) => { const r = await say(pauses, [SIX, TWELVE], options); passes(r, 'the person said yes'); assert.doesNotMatch(r.text, /waits? for the person/); assert.match(r.text, /Cut on the person's yes, though in doubt: the pause after “slates\.”, 1\.72 s to 2\.05 s/); const { body } = r.sent.at(-1); assert.ok(!('confirmPauses' in body) && !('pauses' in body), 'the yes is sent to the app'); return body.ranges }
  const tooLoud = { room: -32 }
  waits(await pause([6], tooLoud), /the room is only 1[0-4] dB under the voice/, 'a room too loud to tell')
  for (const options of [soft, tooLoud]) for (const range of await yes([6, 12], options)) {
    assert.ok(!VO.some(([, from, to]) => range.startSec < to && range.endSec > from), `the yes cuts through a word: ${JSON.stringify(range)}`)
  }
  assert.equal((await yes([6, 12], soft)).length, 2)
  assert.match((await say([4], [SIX])).error, /too short/, 'a yes cuts a pause with no room')
  // A yes is for the times it repeats (review 11, Y-8): nobody was asked about the others, whatever a first call sends.
  assert.equal(op('cut_by_transcript').input.safeParse({ projectId, clipId: c.id, pauses: [6], confirmPauses: true }).success, false, 'a bare yes is taken')
  waits(await say([6], [TWELVE], tooLoud), /dB under the voice/, 'a yes to another pause')
  waits(await say([6], [{ startSec: 1.6, endSec: 2.2 }], tooLoud), /dB under the voice/, 'a yes with made-up times')
  const half = await say([6, 12], [TWELVE], tooLoud)
  passes(half, 'a yes to one of two'); assert.deepEqual(half.sent.at(-1).body.ranges.length, 1); assert.ok(half.sent.at(-1).body.ranges[0].startSec > 3.6734); assert.match(half.text, /though in doubt: the pause after “me”[\s\S]*One pause waits for the person: the pause after “slates\.”/); assert.deepEqual(half.data.waitingPauses.map(({ why, ...rest }) => rest), [{ index: 6, confirm: SIX, after: 'slates.', before: 'The' }]); assert.equal(half.data.roughTimes, false); assert.ok(half.data.waitingPauses[0].why)
  assert.match((await run('cut_by_transcript', { projectId, clipId: c.id, words: [{ from: 0, to: 0 }], confirmPauses: [SIX] }, t)).error, /with the pauses it is about/)
  // A read that fails once stops the cut (review 11, Y-11): the app would take every pause unchecked.
  for (const fails of ['/agent/assets/transcript', '/agent/timeline', '/agent/timelines', '/agent/timeline/audio-analysis']) {
    const r = await run('cut_by_transcript', { projectId, clipId: c.id, pauses: [6, 12] }, fails === '/agent/timelines' ? [cut([]), ...t] : t, { fails })
    assert.match(r.error ?? `(it went through: ${r.text})`, /^Nothing was cut: Slates could not check these pauses[\s\S]*the read failed/, fails); assert.equal(r.sent.length, 0, `${fails} failed and the pauses were cut unchecked`)
  }
  const plain = clip('unheard', 0, 0, 6), none = await run('cut_by_transcript', { projectId, clipId: plain.id, pauses: [6] }, [cut([lane('audio', [plain])])])
  assert.match(none.error, /^Nothing was cut: nobody has transcribed[\s\S]*slates_transcribe_asset/); assert.equal(none.sent.length, 0)
  const gone = await run('cut_by_transcript', { projectId, clipId: uuid(5), pauses: [6] }, t)
  assert.match(gone.error, /^Nothing was cut: this clip is not on any timeline/); assert.equal(gone.sent.length, 0)
  // A pause a hair over its air has nothing to lose (review 11, Y-13): it is never asked about, and never spoils the rest.
  ASSETS.close = { ...ASSETS.recorded, words: words([['One', 0, 1.2], ['two', 1.504, 2], ['three', 3, 3.6]]) }; ids.close = uuid(191); rows.push({ ...rows[1], id: ids.close, code: 'AUD-S91' })
  const near = clip('close', 0, 0, 5), closeBy = (pauses, options) => run('cut_by_transcript', { projectId, clipId: near.id, pauses }, [cut([lane('audio', [near])])], options)
  assert.match((await closeBy([0], tooLoud)).error, /too short to lose anything/); assert.match((await closeBy([0])).error, /too short to lose anything/)
  const beside = await closeBy([0, 1], tooLoud); assert.equal(beside.data.waitingPauses.length, 1); assert.match(beside.text, /Left alone: the pause after “One” is too short/)
  ASSETS.close.words = words([['One', 0, 1.21], ['two', 1.551, 2], ['three', 3, 3.6]]); assert.match((await closeBy([0])).error, /too short to lose anything/, 'a short quiet pause is asked about')
  // Rough word times (review 11, Y-9): said in the question, with 0.4 s left either side, and never cut where that leaves nothing.
  const rough = { ...tooLoud, timing: 'recognizer' }, w = clip('hour', 0, 0, 60), film = [cut([lane('audio', [w])])]
  const asked = await run('cut_by_transcript', { projectId, clipId: w.id, pauses: [1] }, film, rough)
  assert.equal(asked.sent.length, 0); assert.deepEqual([asked.data.roughTimes, asked.data.waitingPauses[0].confirm], [true, { startSec: 6, endSec: 9.6 }]); assert.match(asked.text, /6 s to 9\.6 s/); assert.match(asked.text, /word times of this file are rough[\s\S]*0\.4 s is left either side[\s\S]*force: true/); assert.doesNotMatch((await pause([6], tooLoud)).text, /rough/)
  const [wide] = (await run('cut_by_transcript', { projectId, clipId: w.id, pauses: [1], confirmPauses: [{ startSec: 6, endSec: 9.6 }] }, film, rough)).sent.at(-1).body.ranges
  assert.ok(wide.startSec >= 5.6 + 0.399 && wide.endSec <= 10 - 0.399, `rough times leave too little: ${JSON.stringify(wide)}`)
  assert.match((await pause([6], rough)).error, /too rough to cut it by: transcribe the file again/)
  assert.ok((await kept({ timing: 'recognizer' })).startSec < 1.75, 'a clear pause is held up by rough times')
  // Two voices at once: a word that is still going, or that starts first, is not in the pause.
  ASSETS.two = { ...ASSETS.recorded, words: words([['Well', 0, 2], ['yes', 0.5, 0.9], ['no', 3, 3.4], ['but', 2.8, 3.6]]) }; ids.two = uuid(190); rows.push({ ...rows[1], id: ids.two, code: 'AUD-S90' })
  const both = clip('two', 0, 0, 4), [between] = (await run('cut_by_transcript', { projectId, clipId: both.id, pauses: [1], confirmPauses: [{ startSec: 2.15, endSec: 2.65 }] }, [cut([lane('audio', [both])])], tooLoud)).sent.at(-1).body.ranges
  assert.ok(between.startSec >= 2.12 && between.endSec <= 2.68, `a pause between two voices goes through one: ${JSON.stringify(between)}`)
  assert.equal(roomUnder([...Array(80).fill(-20), ...Array(19).fill(-90), -72], [...Array(80).fill(true), ...Array(20).fill(false)]).silent.at(-1), true, 'the hiss of a clean voice counts as speech')
  // Fifty pauses of an hour: the sound around each, never the hour, and each stretch read once.
  const h = clip('hour', 0, 0, 3500), many = await run('cut_by_transcript', { projectId, clipId: h.id, pauses: Array.from({ length: 50 }, (_, i) => i * 13) }, [cut([lane('audio', [h])])])
  passes(many, 'fifty pauses'); assert.equal(many.sent.at(-1).body.ranges.length, 50)
  assert.ok(many.heardSpans.length <= 50 && many.heardSpans.every(([a, b]) => b - a <= 24), `the file is read whole: ${JSON.stringify(many.heardSpans.slice(0, 3))}`)
  assert.equal((await run('cut_by_transcript', { projectId, clipId: h.id, pauses: [0, 1] }, [cut([lane('audio', [h])])])).heardSpans.length, 1, 'two pauses side by side are read apart')
  assert.match(op('get_audio_analysis').description, /never cut speech by them/)
}

// ── 5. The joins as pictures ──
{
  // Ten clean pieces, then one that ends inside "like", then a file nobody has transcribed.
  const pieces = Array.from({ length: 10 }, (_, i) => clip('recorded', i * 2, 0, 1.85)), bad = clip('recorded', 20, 0, 3.4), unread = clip('unheard', 24, 0, 6)
  const film = [cut([lane('audio', [...pieces, bad, unread])])]
  for (const [id, input] of [['visual_qa_sample', { projectId }], ['export_video', { projectId, outputPath: 'C:/a.mp4' }], ['get_export_batch', { projectId, exportId: uuid(7) }]]) {
    const r = await run(id, input, film)
    assert.equal(r.error, undefined, `slates_${id}: ${r.error}`)
    assert.equal(r.images.length, 4, `slates_${id} hands on ${r.images.length} pictures`)
    const [first] = r.drawn[0].joins
    assert.deepEqual([first.clipIds[0], first.label], [bad.id, 'Join 12'], `slates_${id} does not draw the cut word first`)
    assert.match(r.text, /in order: Join 12, Join \d+, Join \d+, Join \d+\. In each, FINISHED[\s\S]*9 more: slates_get_timeline with joinPictures: 5\./, `slates_${id} does not say what the pictures are and where the rest is: ${r.text}`)
    assert.match(r.text, /^12\. 23\.4\d? s: ends/m, 'a picture and its line in the report have different numbers')
  }
  assert.deepEqual((await run('visual_qa_sample', { projectId }, film)).drawn[0].joins[0].clipIds, [bad.id, unread.id], 'a cut between a voice and a file nobody has transcribed is drawn twice, half at a time')
  const seen = async (joinPictures, options) => run('get_timeline', { projectId, ...(joinPictures ? { joinPictures } : {}) }, film, options)
  assert.equal((await seen()).drawn.length, 0, 'a plain read draws')
  const rest = await seen(5), end = await seen(13)
  assert.deepEqual([rest.images.length, end.images.length], [8, 1]); assert.match(rest.text, /1 more: slates_get_timeline with joinPictures: 13\./); assert.doesNotMatch(end.text, /more: slates_get_timeline/)
  assert.deepEqual(end.drawn[0].joins.map((j) => [j.label, j.before, j.clipIds]), [['Cut 1 with no words', '', [unread.id, null]]], 'a file nobody has transcribed is not drawn, last and without words')
  assert.equal((await seen(99)).images.length, 0)
  // Two voices at once and a clipped ending count as doubtful.
  const talking = clip('talk', 0, 0, 8), over = clip('recorded', 3, 0, 1.58), later = [clip('recorded', 9, 0, 1.85), clip('recorded', 10.85, 0, 1.85)]
  const two = await run('visual_qa_sample', { projectId }, [cut([lane('video', [talking]), lane('audio', [over, ...later])])])
  assert.deepEqual(new Set(two.drawn[0].joins[0].clipIds), new Set([talking.id, over.id]), 'two voices at once are not drawn first')
  // Nobody talks: nothing is drawn unasked. An older app and a failed drawing say so, and the call goes through.
  assert.equal((await run('visual_qa_sample', { projectId }, [cut([lane('audio', [unread])])])).drawn.length, 0, 'clips with no known speech are drawn unasked')
  const old = await run('export_video', { projectId, outputPath: 'C:/a.mp4' }, film, { older: 'join-pictures' })
  passes(old, 'an export on an older app'); assert.equal(old.drawn.length, 0); assert.match(old.text, /This version of Slates cannot draw the sound at the joins; that comes with a later version/); assert.doesNotMatch(old.text, /Check for updates/)
  const broken = await run('export_video', { projectId, outputPath: 'C:/a.mp4' }, film, { draws: () => { throw new Error('ffmpeg is gone') } })
  passes(broken, 'an export whose pictures fail'); assert.match(broken.text, /could not be drawn \(ffmpeg is gone\)\. Nobody has looked/)
  const some = await run('export_video', { projectId, outputPath: 'C:/a.mp4' }, film, { draws: () => ({ pictures: [{ join: 1, data: 'x', mimeType: 'image/jpeg' }], notDrawn: [{ join: 0, reason: 'no sound' }] }) })
  assert.match(some.text, /Not drawn: Join 12 \(no sound\)/)
}
console.log(`[voice-speed] a voice keeps its speed in ${7} tools and ${checked} kinds of case, a cut in a word is named, and a pause keeps its air, the joins come as pictures`)

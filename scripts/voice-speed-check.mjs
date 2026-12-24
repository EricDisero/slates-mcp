// A voice is never sped up or slowed down by an agent, and a cut that lands in a word is named (operations/voice-speed.ts,
// speech-cuts.ts; Eric, 2026-12-24):
//   1. every tool that can set a speed refuses one on speech, sends nothing, and says what to do instead; no parameter
//      gets past it, and music, effects, silent pictures and going back to normal speed are let through;
//   2. the speed option is not offered for a voice anywhere: not in a parameter, and a new tool that takes a speed fails
//      here until it asks the refusal;
//   3. a clip edge inside a word, an unfinished sentence and two voices at once are named with the clip, the time and
//      the words, on the reads and exports an agent reviews with, on real word times; a clean cut says nothing;
//   4. a pause loses only the middle of a silence the sound agrees is silent;
//   5. the sound at the joins comes back as pictures with a review and an export, the doubtful first and the rest when
//      asked for; an app that cannot draw them says so, and a drawing that fails never costs the call.
// Reads the built package: run after `npm run build -w packages/shared`.
import assert from 'node:assert/strict'
import { throughApp } from './desktop-double.mjs'

const { ALL_OPERATIONS, TTS_MODELS } = await import(new URL('../packages/shared/dist/index.js', import.meta.url))
const { quietUnder } = await import(new URL('../packages/shared/dist/operations/speech-cuts.js', import.meta.url))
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
  song: { type: 'audio', code: 'AUD-S5', model: 'uploaded', duration: 60, words: words(VO), beats: { bpm: 120, beats: 118, unsure: 4 } },
  handGrid: { type: 'audio', code: 'AUD-S6', model: 'uploaded', duration: 6.6, words: words(VO), beats: { bpm: 120, beats: 118, unsure: 0, edits: 1 } },
  shakyGrid: { type: 'audio', code: 'AUD-S7', model: 'uploaded', duration: 6.6, words: words(VO), beats: { bpm: 97, beats: 40, unsure: 25 } },
  music: { type: 'audio', code: 'AUD-S8', model: 'uploaded', duration: 60, words: [] },
  sfx: { type: 'audio', code: 'AUD-S9', model: 'eleven-sfx', duration: 2, words: null },
  stock: { type: 'audio', code: 'AUD-S10', model: 'uploaded', duration: 1, words: null, settings: { stockSfxId: 'whoosh' } },
  grunt: { type: 'audio', code: 'AUD-S11', model: 'uploaded', duration: 5, words: words([['Uh', 0.4, 0.7], ['Hmm.', 2, 2.4]]) },
  talk: { type: 'video', code: 'VID-V1', model: 'seedance', duration: 8, fps: 24, words: words([['Hello', 4.0, 4.4], ['there', 4.45, 4.8], ['friend.', 4.85, 5.3]]) },
  river: { type: 'video', code: 'VID-V2', model: 'uploaded', duration: 10, fps: 24, words: [] },
}
const ids = Object.fromEntries(Object.keys(ASSETS).map((name, i) => [name, uuid(100 + i)]))
const rows = Object.entries(ASSETS).map(([name, a]) => ({ id: ids[name], code: a.code, type: a.type, model: a.model, duration: a.duration, fps: a.fps ?? null, settings: a.settings ?? {}, filePath: `C:/p/${name}` }))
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
function app(timelines, { loud, older, draws } = {}) {
  const sent = [], drawn = [], heard = new Map()
  const desktop = {
    requireCapability: async () => {},
    hasCapability: async (cap) => cap !== 'selection' && cap !== older,
    get: async (path, q = {}) => {
      READS.add(path)
      if (path === '/agent/timeline') { const t = q.timelineId ? timelines.find((x) => x.id === q.timelineId) : timelines[0]; if (!t) throw new Error('Timeline not found'); return { success: true, timeline: t, clipIndex: t.tracks.flatMap((l) => l.clips.map((c) => ({ clipId: c.id, assetId: c.assetId }))) } }
      if (path === '/agent/timelines') return { timelines: timelines.filter((t) => !t.hidden) }
      if (path === '/agent/timeline/variants') return { slots: timelines[0].slots ?? [] }
      if (path === '/agent/assets') return { assets: rows }
      if (path === '/agent/assets/get') return { asset: rows.find((r) => r.id === q.id) }
      if (path === '/agent/assets/transcript') { const w = heard.get(q.assetId) ?? assetOf(q.assetId).words; return { assetId: q.assetId, transcript: w && { words: w, timing: 'aligned' } } }
      if (path === '/agent/timeline/beats') { const b = assetOf(q.assetId).beats; return b ? { beats: [{}], summary: { bpm: b.bpm, beats: b.beats }, lowConfidence: [{ beats: b.unsure }], edits: Array(b.edits ?? 0).fill({}) } : { beats: null } }
      return {}
    },
    post: async (path, body) => {
      if (path === '/agent/assets/transcribe') { const w = assetOf(body.assetId).willHear ?? []; heard.set(body.assetId, w); return { transcript: { words: w } } }
      if (path === '/agent/timeline/audio-analysis') {
        // Speech at -20 dB, a room at -70 dB, and whatever `loud` says can still be heard.
        const from = body.fromSec ?? 0, to = body.toSec ?? 6.6, rate = body.binsPerSec
        const said = (t) => VO.some(([, a, b]) => t >= a && t < b)
        return { binsPerSec: rate, rmsDbSeries: Array.from({ length: Math.round((to - from) * rate) }, (_, i) => { const t = from + (i + 0.5) / rate; const l = (loud ?? []).find(([a, b]) => t >= a && t < b); return l ? l[2] : said(t) ? -20 : -70 }) }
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
  return { ctx: throughApp({ desktop: () => desktop, cloud: () => cloud }), sent, drawn }
}
const run = async (id, input, timelines, options) => {
  const { ctx, sent, drawn } = app(timelines ?? [cut([])], options)
  const parsed = op(id).input.parse(input)
  const r = await op(id).run(parsed, ctx).then((ok) => ({ text: ok.text ?? '', data: ok.data, images: ok.images ?? [] }), (error) => ({ error: error.message }))
  return { ...r, sent, drawn }
}
const refused = (r, what) => {
  assert.match(r.error ?? '(it went through)', /^Refused, and nothing was changed/, `not refused: ${what}`)
  assert.equal(r.sent.length, 0, `refused, but something was sent: ${what}`)
  assert.match(r.error, /natural speed[\s\S]*middle of its silences[\s\S]*fit the picture to the voice[\s\S]*by hand/, `the refusal does not say what to do instead: ${what}`)
}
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
await each({
  quoted: 'A tired man at a bus stop says "I missed it again."', narrator: 'A warm narrator reads the opening line over soft rain', dialogue: 'Two women in conversation at a cafe',
  voice: 'A radio voice under heavy static', whisper: 'Someone whispers in a church',
}, async (prompt, what) => refused(await speak({ model: 'seed-audio-1.5', durationSeconds: 5, prompt, speed: 0.8 }), `Seed Audio, ${what}`))
refused(await speak({ model: 'seed-audio-1.5', durationSeconds: 5, prompt: 'Rain in @Audio 1', audioReferenceAssetIds: [ids.tts], speed: 0.8 }), 'Seed Audio on a voice reference')
await each({ rain: 'Heavy rain on a tin roof, distant thunder', quiet: 'A small empty bar at night, a fridge hum, no voices and no music', engine: 'A diesel engine idles in a tunnel, without any people talking' },
  async (prompt, what) => { const r = await speak({ model: 'seed-audio-1.5', durationSeconds: 5, prompt, speed: 0.8 }); assert.doesNotMatch(r.error ?? '', /^Refused/, `a sound bed is refused its speed: ${what}`) })

// ── 1b. A clip on the timeline ──
const onLane = (name, more) => { const c = clip(name, 0, 0, 6, more); return { c, t: [cut([lane(ASSETS[name].type, [c])])] } }
const setSpeed = (c, t, change) => run('update_clip', { projectId, clipId: c.id, ...change }, t)
const ramp = [{ frame: 0, value: 1 }, { frame: 24, value: 0.5 }]
await each({ 'a generated voice': 'tts', 'a recorded voice': 'recorded', 'a voice nobody has transcribed': 'unheard', 'a voice with a grid laid by hand': 'handGrid', 'a voice the beat finder was unsure of': 'shakyGrid', 'a video where somebody talks': 'talk' }, async (name, what) => {
  const { c, t } = onLane(name)
  for (const speed of [0.86, 1.01, 2]) refused(await setSpeed(c, t, { speed }), `${what} at ${speed}`)
  refused(await setSpeed(c, t, { speedRamp: ramp }), `${what} on a ramp`)
  for (const change of [{ speed: 1 }, { speed: null }, { speedRamp: null }, { volume: 0.5 }]) passes(await setSpeed(c, t, change), `${what}: ${JSON.stringify(change)}`)
})
await each({ music: 'music', 'a song with singing': 'song', 'a made effect': 'sfx', 'a stock effect': 'stock', 'a sound with no real words': 'grunt', 'a silent picture': 'river' }, async (name, what) => {
  const { c, t } = onLane(name)
  passes(await setSpeed(c, t, { speed: 0.5 }), `${what} slowed`)
  passes(await setSpeed(c, t, { speedRamp: ramp }), `${what} on a ramp`)
})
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
  refused(await run('edit_cut', { projectId, action: 'replace', clipId: river.id, assetId: ids.talk }, all), 'a talking take in a slowed place')
  passes(await run('edit_cut', { projectId, action: 'replace', clipId: plain.id, assetId: ids.talk }, all), 'a talking take in an ordinary place')
}

// ── 1c. A whole timeline written at once ──
const apply = (clips, type = 'audio', more = {}) => run('apply_timeline', { projectId, settings: { frameRate: 30 }, tracks: [{ type, name: 'L', clips, ...more }] })
await each({
  'a speed': { durationSec: 5, speed: 0.86 }, 'a clip longer than its file': { durationSec: 7.7 }, 'an in and out longer than the clip': { sourceInSec: 0, sourceOutSec: 6, durationSec: 4 },
  'the same in frames': { startFrame: 0, endFrame: 200, sourceInFrame: 0, sourceOutFrame: 100, sourceFps: 25 },
}, async (spec, what) => { refused(await apply([{ assetId: ids.recorded, ...spec }]), `slates_apply_timeline, ${what}`); passes(await apply([{ assetId: ids.music, ...spec }]), `music, ${what}`) })
refused(await apply([{ assetPath: 'c:/P/RECORDED', durationSec: 5, speed: 0.9 }]), 'a voice named by its file')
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
  const missed = await pause([6], { loud: [[1.8, 2.0, -24]] })
  assert.match(missed.error, /Nothing was cut: something can be heard in the pause after “slates\.”/, 'a word the transcript missed is cut out'); assert.equal(missed.sent.length, 0)
  assert.match((await pause([4])).error, /too short/, 'a pause with no room is cut')
  assert.match((await run('cut_by_transcript', { projectId, clipId: c.id, ranges: [{ startSec: 1.6, endSec: 2.5 }] }, t)).text, /2\.5 s is inside “recording”/, 'a range that lands in a word is not named')
  const cleanUp = async (extra) => (await run('clean_up_dialogue', { projectId, clipId: c.id, action: 'apply', ...extra }, t)).sent.at(-1).body.options
  assert.ok((await cleanUp({})).keepAirSec >= 0.12 && (await cleanUp({ options: { fillers: false } })).keepAirSec >= 0.12, 'a clean-up leaves too little air')
  assert.equal(op('clean_up_dialogue').input.safeParse({ projectId, clipId: c.id, options: { keepAirSec: 0.05 } }).success, false, 'a clean-up may leave 50 ms')
  for (const room of [-120, -75, -45]) assert.ok(quietUnder([...Array(70).fill(-20), ...Array(10).fill(-45), ...Array(20).fill(room)]) < -45, `a level only 25 dB under the voice counts as silence with the room at ${room} dB`)
  assert.ok(quietUnder([...Array(80).fill(-20), ...Array(20).fill(-90)]) > -70, 'the hiss of a clean voice counts as speech')
  assert.match(op('get_audio_analysis').description, /never cut speech by them/)
}

// ── 5. The joins as pictures ──
{
  // Ten clean pieces, then one that ends inside "like", then a file nobody has transcribed.
  const pieces = Array.from({ length: 10 }, (_, i) => clip('recorded', i * 2, 0, 1.85)), bad = clip('recorded', 20, 0, 3.4), unread = clip('unheard', 24, 0, 6)
  const film = [cut([lane('audio', [...pieces, bad, unread])])]
  for (const [id, input] of [['visual_qa_sample', { projectId }], ['export_video', { projectId, outputPath: 'C:/a.mp4' }]]) {
    const r = await run(id, input, film)
    passes(r, id)
    assert.equal(r.images.length, 4, `slates_${id} hands on ${r.images.length} pictures`)
    const [first] = r.drawn[0].joins
    assert.deepEqual([first.clipIds[0], first.label], [bad.id, 'Join 12'], `slates_${id} does not draw the cut word first`)
    assert.match(r.text, /in order: Join 12, Join \d+, Join \d+, Join \d+\. In each, FINISHED[\s\S]*10 more: slates_get_timeline with joinPictures: 5\./, `slates_${id} does not say what the pictures are and where the rest is: ${r.text}`)
    assert.match(r.text, /^12\. 23\.4\d? s: ends/m, 'a picture and its line in the report have different numbers')
  }
  const seen = async (joinPictures, options) => run('get_timeline', { projectId, ...(joinPictures ? { joinPictures } : {}) }, film, options)
  assert.equal((await seen()).drawn.length, 0, 'a plain read draws')
  const rest = await seen(5), end = await seen(13)
  assert.deepEqual([rest.images.length, end.images.length], [8, 2]); assert.match(rest.text, /2 more: slates_get_timeline with joinPictures: 13\./); assert.doesNotMatch(end.text, /more: slates_get_timeline/)
  assert.deepEqual(end.drawn[0].joins.map((j) => [j.label, j.before, j.clipIds]), [['Cut 1 with no words', '', [bad.id, unread.id]], ['Cut 2 with no words', '', [unread.id, null]]], 'a file nobody has transcribed is not drawn, last and without words')
  assert.equal((await seen(99)).images.length, 0)
  // Two voices at once and a clipped ending count as doubtful.
  const talking = clip('talk', 0, 0, 8), over = clip('recorded', 3, 0, 1.58), later = [clip('recorded', 9, 0, 1.85), clip('recorded', 10.85, 0, 1.85)]
  const two = await run('visual_qa_sample', { projectId }, [cut([lane('video', [talking]), lane('audio', [over, ...later])])])
  assert.deepEqual(new Set(two.drawn[0].joins[0].clipIds), new Set([talking.id, over.id]), 'two voices at once are not drawn first')
  // Nobody talks: nothing is drawn unasked. An older app and a failed drawing say so, and the call goes through.
  assert.equal((await run('visual_qa_sample', { projectId }, [cut([lane('audio', [unread])])])).drawn.length, 0, 'clips with no known speech are drawn unasked')
  const old = await run('export_video', { projectId, outputPath: 'C:/a.mp4' }, film, { older: 'join-pictures' })
  passes(old, 'an export on an older app'); assert.equal(old.drawn.length, 0); assert.match(old.text, /This version of Slates cannot draw the sound at the joins/)
  const broken = await run('export_video', { projectId, outputPath: 'C:/a.mp4' }, film, { draws: () => { throw new Error('ffmpeg is gone') } })
  passes(broken, 'an export whose pictures fail'); assert.match(broken.text, /could not be drawn \(ffmpeg is gone\)\. Nobody has looked/)
  const some = await run('export_video', { projectId, outputPath: 'C:/a.mp4' }, film, { draws: () => ({ pictures: [{ join: 1, data: 'x', mimeType: 'image/jpeg' }], notDrawn: [{ join: 0, reason: 'no sound' }] }) })
  assert.match(some.text, /Not drawn: Join 12 \(no sound\)/)
}
console.log(`[voice-speed] a voice keeps its speed in ${7} tools and ${checked} kinds of case, a cut in a word is named, and a pause keeps its air, the joins come as pictures`)

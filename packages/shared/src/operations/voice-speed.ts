import { isRetimed, isVoiceModel, nameOf, rateOf, soundIsOff, placesOf, spanSec, Speech, timelinesOf, type AssetRow, type CutTimeline, type Desktop, type PlacedClip, type TimelineClip } from './speech.js'

// A voice always plays at the speed it was spoken. A tutorial voiced at 0.86 to fill its picture came out slurred, its
// consonants smeared (Eric, 2026-12-24: "never", "totally blocking"). Every tool that can set a speed asks here first.
// There is deliberately no parameter that lets an agent past it: a person can still change a clip's speed by hand.

export const VOICE_SPEED_RULE =
  'A voice always plays at its natural speed. Space it by cutting in the middle of its silences and moving the pieces apart, keeping about 150 ms after the last sound and before the next (slates_get_asset_transcript has the word times). ' +
  'To make it shorter, take out whole pauses or whole lines, or record it again with fewer words. Then fit the picture to the voice: trim, hold or retime the silent shots.'
const BY_HAND = "There is no setting that turns this off for an agent. The person can still change a clip's speed by hand, in the timeline's Inspector."

const refusal = (what: string, extra = ''): Error => new Error(`Refused, and nothing was changed: ${what}. ${extra ? `${extra} ` : ''}${VOICE_SPEED_RULE} ${BY_HAND}`)

const asks = (speed: number | null | undefined): boolean => typeof speed === 'number' && Math.abs(speed - 1) > 0.0005

// ── Making a voice ─────────────────────────────────────────────────

/** The prompt says that nobody speaks. "No other voices" says that somebody does. */
const NO_VOICE = /\b(?:no|without(?: any)?|free of)\s+(?!(?:[\w-]+\s+)?(?:other|more|further|extra|additional|background|loud|clear|distinct|male|female)\b)(?:[\w-]+\s+){0,2}?(?:voices?|speech|dialogue|talking|speaking|narration|spoken words|people (?:talking|speaking)|(?:one|body) (?:talks|speaks|is talking|is speaking))\b|\bnobody (?:talks|speaks|is talking|is speaking)\b/i

/**
 * Refuses to make speech at any speed but its own. Seed Audio makes voices, places and effects from one description,
 * and no list of words tells which, in every language: it is asked instead, and the answer goes in the prompt, where
 * it also keeps a voice out of the sound.
 */
export function refuseVoiceSpeed(input: { model: string; prompt: string; speed?: number; audioReferenceAssetIds?: string[] }): void {
  if (!asks(input.speed)) return
  if (isVoiceModel(input.model)) throw refusal(`speed ${input.speed} was asked of a voice`)
  if (input.model === 'eleven-sfx') return
  if (input.audioReferenceAssetIds?.length) throw refusal(`speed ${input.speed} was asked of a sound made from a recorded voice`, 'Only a sound bed or an effect with no voice takes a speed here.')
  if (!NO_VOICE.test(input.prompt)) {
    throw new Error(`Nothing was made and nothing was charged: does anybody speak in this sound? Slates cannot tell from the description, and a voice is never made at speed ${input.speed}. If somebody speaks, leave speed out. If nobody does, write “No voices.” in the prompt and call again: that also keeps one from being added.`)
  }
}

// ── Clips on the timeline ──────────────────────────────────────────

/** A clip and every clip linked to it: a change of speed reaches them all. */
function withLinked(places: readonly PlacedClip[]): PlacedClip[] {
  const out = new Map<string, PlacedClip>()
  for (const place of places) {
    out.set(place.clip.id, place)
    if (!place.clip.linkId) continue
    for (const track of place.timeline.tracks) for (const clip of track.clips) if (clip.linkId === place.clip.linkId) out.set(clip.id, { ...place, clip, track })
  }
  return [...out.values()]
}

/** The longest video a speed change waits to hear: past this it asks for the transcript first. */
const LISTEN_SEC = 600

interface Voiced { what: string; name: string; video: boolean; unsure: boolean; made: boolean }

/** Why this clip's speed may not change, or null. */
async function voiceIn(speech: Speech, { clip, track, timeline }: PlacedClip, projectId: string | undefined, depth = 0): Promise<Voiced | null> {
  if (clip.kind === 'compound' && clip.compoundTimelineId) {
    if (soundIsOff(clip, track) || depth > 8) return null
    const inner = (await speech.desktop.get<{ timeline?: CutTimeline }>('/agent/timeline', { projectId: projectId ?? timeline.projectId, timelineId: clip.compoundTimelineId })).timeline
    for (const t of inner?.tracks ?? []) for (const c of t.clips) {
      const voice = soundIsOff(c, t) ? null : await voiceIn(speech, { clip: c, track: t, timeline: inner! }, projectId, depth + 1)
      if (voice) return { ...voice, what: `${voice.what}, inside this compound clip,` }
    }
    return null
  }
  if (clip.kind) return null
  const asset = clip.assetId && await speech.asset(clip.assetId)
  if (!clip.assetId || !asset) {
    if (soundIsOff(clip, track)) return null
    throw refusal('this file is missing from Media, so Slates cannot check for speech', 'Add the file to Media and relink the clip first.')
  }
  const video = asset?.type ? asset.type === 'video' : track.type === 'video'
  if (video && soundIsOff(clip, track)) return null
  const name = nameOf(asset, clip.assetId)
  if (!isVoiceModel(asset?.model) && (asset?.duration ?? 0) > LISTEN_SEC && !(await speech.words(clip.assetId).catch(() => null))) {
    throw new Error(`Nothing was changed: ${name} is long and nobody has transcribed it, so Slates cannot tell whether somebody talks in it, and a voice never changes speed. Run slates_transcribe_asset on it first (free)${video ? ', or mute the clip if its sound is not needed' : ''}, then try again.`)
  }
  // A split edit plays sound from outside the picture's part of the file.
  const span = spanSec(clip), lap = video ? (clip.audioOffsetFrames ?? 0) / timeline.frameRate : 0
  const from = span.from + Math.min(0, lap), to = span.to + Math.max(0, lap)
  const talks = await (video ? speech.talksIn(clip.assetId, from, to) : speech.hasWords(clip.assetId)).catch((error: unknown) => {
    throw new Error(`Nothing was changed: Slates could not listen to ${name} to tell whether somebody talks in it, and a voice never changes speed. ${video ? 'Mute the clip first if its sound is not needed. ' : ''}(${error instanceof Error ? error.message : String(error)})`)
  })
  if (!talks) return null
  const words = await speech.wordsAre(clip.assetId, projectId ?? timeline.projectId)
  if (words === 'song') return null
  return { what: video ? `somebody talks in ${name}, and its sound is on` : `${name} is a voice`, name, video, unsure: words === 'unsure', made: isVoiceModel(asset?.model) }
}

const MUTE_FIRST = 'If its sound is not needed, mute the clip first (slates_mute_clips) and slow it then.'
const UNLINK_FIRST = 'It is linked to the clip you named, so it would change speed with it, muted or not. To change the picture alone, unlink the two first (slates_link_clips with link: false and the clip you named).'
/** How an agent passes on what the person said. It never decides it. */
const SAY_SONG = 'Ask the person, and never decide it yourself. If they say it is a song or a music video, give the file a name that starts “Song:” (slates_update_asset, label) and try again.'

function refuseVoiced(voice: Voiced, doing: string, mute = MUTE_FIRST, linked = false): never {
  const way = linked ? UNLINK_FIRST : voice.video && mute
  if (voice.unsure) {
    throw new Error(`Nothing was changed: ${voice.name} has words over a steady beat. That is a song, or a voice with music under it, and Slates cannot tell which; ${doing}. ${SAY_SONG} If it is a voice: ${VOICE_SPEED_RULE}${way ? ` ${way}` : ''}`)
  }
  throw refusal(`${voice.what}, and ${doing}`, [way, !voice.made && `Is it singing, not talking? ${SAY_SONG}`].filter(Boolean).join(' '))
}

async function refuseVoices(desktop: Desktop, projectId: string | undefined, places: readonly PlacedClip[], doing: string): Promise<void> {
  const speech = new Speech(desktop)
  for (const place of places) {
    const voice = await voiceIn(speech, place, projectId)
    if (voice) refuseVoiced(voice, doing)
  }
}

/** What a call sets on a clip that decides whether a voice is heard, and at what speed. A field left out stays as it is. */
export interface HeardChange { speed?: number | null; speedRamp?: TimelineClip['speedRamp']; volume?: number | null; muted?: boolean; audioOffsetFrames?: number | null }

/** The clip as the call will leave it. Its linked clips get the speed and keep their own sound. */
const leftAs = (clip: TimelineClip, change: HeardChange, named: boolean): TimelineClip => ({
  ...clip,
  ...(change.speed !== undefined ? { speed: change.speed ?? 1, speedRamp: null } : change.speedRamp !== undefined ? { speedRamp: change.speedRamp } : {}),
  ...(named && change.volume !== undefined ? { volume: change.volume ?? 1 } : {}),
  ...(named && change.muted !== undefined ? { muted: change.muted } : {}),
  ...(named && change.audioOffsetFrames !== undefined ? { audioOffsetFrames: change.audioOffsetFrames } : {}),
})

/**
 * Refuses a change that would leave a voice playing at another speed than its own: by its speed, or by turning up a
 * voice that is already slowed. Each clip is judged as the call will leave it. Going back to normal speed always goes
 * through, and so does a call that leaves alone what a person set by hand.
 */
export async function refuseHeardSpeed(desktop: Desktop, input: { projectId?: string; clipIds: readonly string[]; change: HeardChange }): Promise<void> {
  const { change } = input, sets = change.speed !== undefined || change.speedRamp !== undefined
  const normal = change.speed !== undefined ? !asks(change.speed) : !!change.speedRamp && !change.speedRamp.some((k) => asks(k.value))
  const louder = !!change.volume || change.volume === null || change.muted === false || !!change.audioOffsetFrames
  if (normal || (!sets && !louder)) return
  const places = await placesOf(desktop, input.projectId, input.clipIds)
  if (sets && places.length < new Set(input.clipIds).size) throw new Error('Nothing was changed: this clip is not on any timeline of the project, so Slates cannot tell whether it is a voice. slates_get_timeline lists the clips.')
  const speech = new Speech(desktop), named = new Set(input.clipIds)
  for (const place of sets ? withLinked(places) : places) {
    const fps = place.timeline.frameRate, after = leftAs(place.clip, change, named.has(place.clip.id))
    const rate = rateOf(after, fps)
    if (change.speed !== undefined || rate === 'ramp' ? rate !== 'ramp' && !asks(rate) : !isRetimed(after, fps)) continue
    if (!sets && soundIsOff(after, place.track)) continue
    const voice = await voiceIn(speech, { ...place, clip: after }, input.projectId)
    if (!voice) continue
    // Already heard like this before the call: the person's own doing, and not this call's.
    if (!sets && !soundIsOff(place.clip, place.track) && (await voiceIn(speech, place, input.projectId))) continue
    refuseVoiced(voice, !sets ? 'turning its sound on would play it at a changed speed: set its speed to 1 first'
      : rate === 'ramp' ? 'a speed ramp would change how fast it speaks' : `speed ${Math.round(rate * 1000) / 1000} would change how fast it speaks`,
    undefined, !named.has(place.clip.id))
  }
}

/** The same for a clip stretched by one edge, whose new speed is what makes its media fill the new length. */
export async function refuseHeardStretch(desktop: Desktop, input: { projectId?: string; clipId: string; edge?: 'start' | 'end'; frame?: number; sec?: number }): Promise<void> {
  const [place] = await placesOf(desktop, input.projectId, [input.clipId])
  if (!place) throw new Error('Nothing was changed: this clip is not on any timeline of the project, so Slates cannot tell whether it is a voice. slates_get_timeline lists the clips.')
  const { clip, timeline } = place, at = input.frame ?? Math.round((input.sec ?? 0) * timeline.frameRate)
  const length = input.edge === 'start' ? clip.endFrame - at : at - clip.startFrame, now = rateOf(clip, timeline.frameRate)
  if (length < 1) return
  await refuseHeardSpeed(desktop, { projectId: input.projectId, clipIds: [clip.id], change: now === 'ramp' ? { speedRamp: clip.speedRamp } : { speed: (now * (clip.endFrame - clip.startFrame)) / length } })
}

/** Refuses to paste a speed, or a level, that would play a voice at a changed speed on the clips that get it. */
export async function refusePastedSpeed(desktop: Desktop, input: { projectId?: string; fromClipId: string; toClipIds: readonly string[]; parts: readonly string[] }): Promise<void> {
  const [from] = await placesOf(desktop, input.projectId, [input.fromClipId])
  // A clip Slates cannot find is the desktop's to refuse, in its own words.
  if (!from) return
  const rate = input.parts.includes('speed') && isRetimed(from.clip, from.timeline.frameRate) ? rateOf(from.clip, from.timeline.frameRate) : null
  const sound = withLinked([from]).find((p) => p.track.type === 'audio') ?? from
  const change: HeardChange = {
    ...(input.parts.includes('speed') ? (rate === 'ramp' ? { speedRamp: from.clip.speedRamp } : { speed: rate ?? 1 }) : {}),
    // The level goes to the clip that makes each one's sound; a mute stays where it is.
    ...(input.parts.includes('sound') ? { volume: sound.clip.volume ?? 1 } : {}),
  }
  if (!change.speed && !change.speedRamp && !change.volume) return
  const to = await placesOf(desktop, input.projectId, input.toClipIds)
  const all = input.parts.includes('sound') ? withLinked(to) : to
  await refuseHeardSpeed(desktop, { projectId: input.projectId, clipIds: all.map((p) => p.clip.id), change })
}

/** Refuses to turn a lane's sound back on where that would play a voice at a changed speed: slow it silent, then unmute it, is the same thing. */
export async function refuseWakingLane(desktop: Desktop, input: { projectId?: string; trackId: string }): Promise<void> {
  for await (const timeline of timelinesOf(desktop, input.projectId)) {
    const track = timeline.tracks.find((t) => t.id === input.trackId)
    if (!track) continue
    if (!track.muted && track.volume !== 0) return
    const slowed = track.clips.filter((c) => !c.muted && c.volume !== 0 && isRetimed(c, timeline.frameRate)).map((clip) => ({ clip, timeline, track: { ...track, muted: false, volume: track.volume || 1 } }))
    await refuseVoices(desktop, input.projectId, slowed, 'turning its sound on would play it at a changed speed: set its speed to 1 first')
    return
  }
}

/** Refuses to put a voice in the place of a clip whose speed was changed: the new file takes the old one's speed. */
export async function refuseVoiceInSlowedPlace(desktop: Desktop, input: { projectId: string; clipId: string; assetId: string }): Promise<void> {
  const [place] = await placesOf(desktop, input.projectId, [input.clipId])
  if (!place || !isRetimed(place.clip, place.timeline.frameRate)) return
  await refuseVoices(desktop, input.projectId, [{ ...place, clip: { ...place.clip, assetId: input.assetId } }], 'the clip it would replace plays at a changed speed: set that to 1 first')
}

// ── A whole timeline written at once ───────────────────────────────

type ApplySpec = Record<string, unknown>
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/**
 * Refuses a written clip that would play a voice at another speed: by its `speed`, or without one, by an in, out and
 * length that do not agree, or a length past the file's end, which stretches the file to fill it. The sums are the
 * desktop's (slate `src/main/agent/routes-layered.ts`). A voice the person slowed by hand may be written again as it is.
 */
export async function refuseAppliedVoiceSpeed(desktop: Desktop, input: { projectId?: string; timelineId?: string; name?: string; settings?: { frameRate?: number }; tracks?: ReadonlyArray<{ type: string; muted?: boolean; volume?: number; clips?: ReadonlyArray<ApplySpec> }> }): Promise<void> {
  const specs = (input.tracks ?? []).flatMap((track, ti) => (track.type === 'overlay' ? [] : (track.clips ?? []).map((spec, ci) => ({ spec, track, at: `tracks[${ti}].clips[${ci}]` }))))
    .filter(({ spec }) => !spec.kind && typeof spec.html !== 'string' && (spec.assetId || spec.assetPath))
  if (!specs.length) return
  const { assets = [] } = await desktop.get<{ assets?: AssetRow[] }>('/agent/assets', { projectId: input.projectId })
  const find = (spec: ApplySpec): AssetRow | undefined =>
    assets.find((a) => (spec.assetId ? a.id === spec.assetId : a.filePath?.toLowerCase() === String(spec.assetPath).toLowerCase()))
  const { timelines = [] } = input.timelineId || input.name ? await desktop.get<{ timelines?: CutTimeline[] }>('/agent/timelines', { projectId: input.projectId }) : {}
  const there = timelines.find((t) => (input.timelineId ? t.id === input.timelineId : t.name === input.name))
  const fps = input.settings?.frameRate || (there?.frameRate ?? 30)
  // Written again as it already plays: the person's own doing, and not this call's.
  let was: Promise<CutTimeline | undefined> | undefined
  const asItWas = async (assetId: string, rate: number): Promise<boolean> => {
    was ??= there ? desktop.get<{ timeline?: CutTimeline }>('/agent/timeline', { projectId: input.projectId, timelineId: there.id }).then((r) => r.timeline) : Promise.resolve(undefined)
    const old = await was
    return !!old?.tracks?.some((t) => t.clips.some((c) => {
      const speed = c.assetId === assetId && !soundIsOff(c, t) ? rateOf(c, old.frameRate) : 'ramp'
      return speed !== 'ramp' && Math.abs(speed - rate) <= 0.005
    }))
  }
  const speech = new Speech(desktop)
  for (const { spec, track, at } of specs) {
    const asset = find(spec)
    if (asset?.type === 'image') continue
    const start = num(spec.startFrame) ?? (num(spec.startSec) ?? 0) * fps
    const end = num(spec.endFrame) ?? start + (num(spec.durationFrames) ?? (num(spec.durationSec) ?? 0) * fps)
    const length = (end - start) / fps
    if (!(length > 0)) continue
    const sourceFps = num(spec.sourceFps) ?? asset?.fps ?? 24
    const speed = num(spec.speed)
    const fileSec = num(spec.sourceDuration) !== undefined ? num(spec.sourceDuration)! / sourceFps : asset?.duration ?? length
    const from = num(spec.sourceInFrame) !== undefined ? num(spec.sourceInFrame)! / sourceFps : num(spec.sourceInSec) ?? 0
    const to = num(spec.sourceOutFrame) !== undefined ? num(spec.sourceOutFrame)! / sourceFps : num(spec.sourceOutSec) ?? Math.min(fileSec, from + length * (speed ?? 1))
    const drawnOut = Math.abs(to - from - length) > 1.5 * Math.max(1 / fps, 1 / sourceFps)
    if (!asks(speed) && !drawnOut) continue
    const clip: TimelineClip = {
      id: at, assetId: asset?.id, startFrame: start, endFrame: end, sourceInFrame: from * sourceFps, sourceOutFrame: Math.max(to, from) * sourceFps, sourceFps,
      volume: num(spec.volume), muted: spec.muted === true, audioOffsetFrames: num(spec.audioOffsetFrames),
    }
    const voice = await voiceIn(speech, { clip, track: { id: at, type: track.type, muted: track.muted, volume: track.volume, clips: [] }, timeline: { id: '', frameRate: fps, tracks: [] } }, input.projectId)
    if (!voice || (asset && await asItWas(asset.id, asks(speed) ? speed! : (to - from) / length))) continue
    const why = asks(speed) ? `${at} plays it at speed ${speed}`
      : `${at} lasts ${length.toFixed(2)} s but plays ${Math.max(0, to - from).toFixed(2)} s of it, which would stretch or squeeze the voice to fit: make the clip as long as the part of the file it plays`
    refuseVoiced(voice, why, 'If its sound is not needed, send muted: true on that clip.')
  }
}

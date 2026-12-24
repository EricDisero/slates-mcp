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

const NO_VOICE = /\b(?:no|without(?: any)?|free of)\s+(?:[\w-]+\s+){0,2}?(?:voices?|speech|dialogue|talking|narration|words|vocals|people(?:\s+(?:talking|speaking))?)\b(?:(?:,|\s+(?:or|and))\s*(?:no\s+)?(?:voices?|speech|dialogue|talking|narration|words|vocals|music)\b)*/gi
const VOICE = /["“”]|\b(?:voices?|voice-?over|speech|speak(?:s|ing|er)?|spoken|says?|saying|said|talk(?:s|ing)?|narrat\w*|dialogue|conversation|monologue|announcer|presenter|host|whisper(?:s|ing|ed)?|shout(?:s|ing|ed)?|reads?|reading|reply|replies|asks?|tells?)\b/i

/** Refuses to make speech at any speed but its own. Seed Audio also makes places and effects, which may be sped up. */
export function refuseVoiceSpeed(input: { model: string; prompt: string; speed?: number; audioReferenceAssetIds?: string[] }): void {
  if (!asks(input.speed)) return
  if (isVoiceModel(input.model)) throw refusal(`speed ${input.speed} was asked of a voice`)
  if (input.model === 'eleven-sfx') return
  if (input.audioReferenceAssetIds?.length || VOICE.test(input.prompt.replace(NO_VOICE, ''))) {
    throw refusal(`speed ${input.speed} was asked of a sound with somebody talking in it`, 'Only a sound bed or an effect with no voice takes a speed here.')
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

/** Why this clip's speed may not change, or null. `off`: the call also silences the clips it names. */
async function voiceIn(speech: Speech, { clip, track, timeline }: PlacedClip, projectId: string | undefined, off = false, depth = 0): Promise<{ what: string; video: boolean } | null> {
  if (clip.kind === 'compound' && clip.compoundTimelineId) {
    if (off || soundIsOff(clip, track) || depth > 8) return null
    const inner = (await speech.desktop.get<{ timeline?: CutTimeline }>('/agent/timeline', { projectId: projectId ?? timeline.projectId, timelineId: clip.compoundTimelineId })).timeline
    for (const t of inner?.tracks ?? []) for (const c of t.clips) {
      const voice = soundIsOff(c, t) ? null : await voiceIn(speech, { clip: c, track: t, timeline: inner! }, projectId, false, depth + 1)
      if (voice) return { ...voice, what: `${voice.what}, inside this compound clip,` }
    }
    return null
  }
  if (clip.kind || !clip.assetId) return null
  const asset = await speech.asset(clip.assetId)
  const video = asset?.type ? asset.type === 'video' : track.type === 'video'
  if (video && (off || soundIsOff(clip, track))) return null
  const name = nameOf(asset, clip.assetId)
  if (!isVoiceModel(asset?.model) && (asset?.duration ?? 0) > LISTEN_SEC && !(await speech.words(clip.assetId).catch(() => null))) {
    throw new Error(`Nothing was changed: ${name} is long and nobody has transcribed it, so Slates cannot tell whether somebody talks in it, and a voice never changes speed. Run slates_transcribe_asset on it first (free)${video ? ', or mute the clip if its sound is not needed' : ''}, then try again.`)
  }
  const { from, to } = spanSec(clip)
  const talks = await (video ? speech.talksIn(clip.assetId, from, to) : speech.isVoiceFile(clip.assetId, projectId ?? timeline.projectId)).catch((error: unknown) => {
    throw new Error(`Nothing was changed: Slates could not listen to ${name} to tell whether somebody talks in it, and a voice never changes speed. ${video ? 'Mute the clip first if its sound is not needed. ' : ''}(${error instanceof Error ? error.message : String(error)})`)
  })
  return talks ? { what: video ? `somebody talks in ${name}, and its sound is on` : `${name} is a voice`, video } : null
}

const MUTE_FIRST = 'If its sound is not needed, mute the clip first (slates_mute_clips) and slow it then.'
const IF_A_SONG = 'If this file is a song with singing, run slates_find_beats on it first: a steady beat tells Slates it is music.'

async function refuseVoices(desktop: Desktop, projectId: string | undefined, places: readonly PlacedClip[], doing: string, silenced: readonly string[] = []): Promise<void> {
  const speech = new Speech(desktop)
  for (const place of places) {
    const voice = await voiceIn(speech, place, projectId, silenced.includes(place.clip.id))
    if (!voice) continue
    const model = voice.video || !place.clip.assetId ? null : (await speech.asset(place.clip.assetId))?.model
    throw refusal(`${voice.what}, and ${doing}`, voice.video ? MUTE_FIRST : isVoiceModel(model) ? '' : IF_A_SONG)
  }
}

/** Refuses a speed or a speed ramp on clips where somebody can be heard speaking. Going back to normal speed is always let through. */
export async function refuseClipSpeed(desktop: Desktop, input: { projectId?: string; clipIds: readonly string[]; speed?: number | null; speedRamp?: ReadonlyArray<{ value: number }> | null; silenced?: boolean }): Promise<void> {
  const ramp = input.speedRamp?.some((k) => asks(k.value)) ?? false
  if (!ramp && !asks(input.speed)) return
  const places = await placesOf(desktop, input.projectId, input.clipIds)
  if (places.length < new Set(input.clipIds).size) throw new Error('Nothing was changed: this clip is not on any timeline of the project, so Slates cannot tell whether it is a voice. slates_get_timeline lists the clips.')
  await refuseVoices(desktop, input.projectId, withLinked(places), ramp ? 'a speed ramp would change how fast it speaks' : `speed ${input.speed} would change how fast it speaks`, input.silenced ? input.clipIds : [])
}

/** Refuses to paste one clip's speed on clips that speak. */
export async function refusePastedSpeed(desktop: Desktop, input: { projectId?: string; fromClipId: string; toClipIds: readonly string[] }): Promise<void> {
  const [from] = await placesOf(desktop, input.projectId, [input.fromClipId])
  // A clip Slates cannot find is the desktop's to refuse, in its own words.
  if (!from || !isRetimed(from.clip, from.timeline.frameRate)) return
  const rate = rateOf(from.clip, from.timeline.frameRate)
  await refuseClipSpeed(desktop, { projectId: input.projectId, clipIds: input.toClipIds, ...(rate === 'ramp' ? { speedRamp: from.clip.speedRamp } : { speed: rate }) })
}

/** Refuses to turn the sound back on where that would play a voice at a changed speed: slow it silent, then unmute it, is the same thing. */
export async function refuseWakingSlowedVoice(desktop: Desktop, input: { projectId?: string; clipIds?: readonly string[]; trackId?: string }): Promise<void> {
  const places: PlacedClip[] = []
  if (input.clipIds) places.push(...(await placesOf(desktop, input.projectId, input.clipIds)))
  else for await (const timeline of timelinesOf(desktop, input.projectId)) {
    const track = timeline.tracks.find((t) => t.id === input.trackId)
    if (!track) continue
    places.push(...track.clips.filter((c) => !c.muted && c.volume !== 0).map((clip) => ({ clip, track, timeline })))
    break
  }
  const slowed = places.filter((p) => isRetimed(p.clip, p.timeline.frameRate) && soundIsOff(p.clip, p.track) && !p.clip.soundSplit)
  if (!slowed.length) return
  const heard = slowed.map((p) => ({ ...p, clip: { ...p.clip, muted: false, volume: p.clip.volume || 1 }, track: { ...p.track, muted: false, volume: p.track.volume || 1 } }))
  await refuseVoices(desktop, input.projectId, heard, 'turning its sound on would play it at a changed speed: set its speed to 1 first')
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
 * desktop's (slate `src/main/agent/routes-layered.ts`).
 */
export async function refuseAppliedVoiceSpeed(desktop: Desktop, input: { projectId?: string; timelineId?: string; name?: string; settings?: { frameRate?: number }; tracks?: ReadonlyArray<{ type: string; muted?: boolean; volume?: number; clips?: ReadonlyArray<ApplySpec> }> }): Promise<void> {
  const specs = (input.tracks ?? []).flatMap((track, ti) => (track.type === 'overlay' ? [] : (track.clips ?? []).map((spec, ci) => ({ spec, track, at: `tracks[${ti}].clips[${ci}]` }))))
    .filter(({ spec }) => !spec.kind && typeof spec.html !== 'string' && (spec.assetId || spec.assetPath))
  if (!specs.length) return
  const { assets = [] } = await desktop.get<{ assets?: AssetRow[] }>('/agent/assets', { projectId: input.projectId })
  const find = (spec: ApplySpec): AssetRow | undefined =>
    assets.find((a) => (spec.assetId ? a.id === spec.assetId : a.filePath?.toLowerCase() === String(spec.assetPath).toLowerCase()))
  let fps = input.settings?.frameRate
  if (!fps && (input.timelineId || input.name)) {
    const { timelines = [] } = await desktop.get<{ timelines?: CutTimeline[] }>('/agent/timelines', { projectId: input.projectId })
    fps = timelines.find((t) => (input.timelineId ? t.id === input.timelineId : t.name === input.name))?.frameRate
  }
  fps ??= 30
  const speech = new Speech(desktop)
  for (const { spec, track, at } of specs) {
    const asset = find(spec)
    if (!asset || asset.type === 'image') continue
    const start = num(spec.startFrame) ?? (num(spec.startSec) ?? 0) * fps
    const end = num(spec.endFrame) ?? start + (num(spec.durationFrames) ?? (num(spec.durationSec) ?? 0) * fps)
    const length = (end - start) / fps
    if (!(length > 0)) continue
    const sourceFps = num(spec.sourceFps) ?? asset.fps ?? 24
    const speed = num(spec.speed)
    const fileSec = num(spec.sourceDuration) !== undefined ? num(spec.sourceDuration)! / sourceFps : asset.duration ?? length
    const from = num(spec.sourceInFrame) !== undefined ? num(spec.sourceInFrame)! / sourceFps : num(spec.sourceInSec) ?? 0
    const to = num(spec.sourceOutFrame) !== undefined ? num(spec.sourceOutFrame)! / sourceFps : num(spec.sourceOutSec) ?? Math.min(fileSec, from + length * (speed ?? 1))
    const drawnOut = Math.abs(to - from - length) > 1.5 * Math.max(1 / fps, 1 / sourceFps)
    if (!asks(speed) && !drawnOut) continue
    const clip: TimelineClip = {
      id: at, assetId: asset.id, startFrame: start, endFrame: end, sourceInFrame: from * sourceFps, sourceOutFrame: Math.max(to, from) * sourceFps, sourceFps,
      volume: num(spec.volume), muted: spec.muted === true,
    }
    const voice = await voiceIn(speech, { clip, track: { id: at, type: track.type, muted: track.muted, volume: track.volume, clips: [] }, timeline: { id: '', frameRate: fps, tracks: [] } }, input.projectId)
    if (!voice) continue
    const why = asks(speed) ? `${at} plays it at speed ${speed}`
      : `${at} lasts ${length.toFixed(2)} s but plays ${Math.max(0, to - from).toFixed(2)} s of it, which would stretch or squeeze the voice to fit: make the clip as long as the part of the file it plays`
    throw refusal(`${voice.what}, and ${why}`, voice.video ? 'If its sound is not needed, send muted: true on that clip.' : isVoiceModel(asset.model) ? '' : IF_A_SONG)
  }
}

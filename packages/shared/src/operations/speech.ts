import type { SlatesDesktopClient } from '../clients/desktop.js'

// What the timeline tools know about talking: which clips are somebody speaking, and when each word is said. Read by
// the voice speed refusal (voice-speed.ts) and the speech check of a cut (speech-cuts.ts).

export type Desktop = Pick<SlatesDesktopClient, 'get' | 'post' | 'hasCapability'>

export interface Word { text: string; start: number; end: number }

/** A clip as the desktop's timeline read returns it (slate `src/shared/types/editor.ts`). */
export interface TimelineClip {
  id: string
  assetId?: string | null
  assetPath?: string
  kind?: string | null
  startFrame: number
  endFrame: number
  startSubframe?: number | null
  endSubframe?: number | null
  sourceInFrame: number
  sourceOutFrame: number
  sourceFps: number
  speed?: number | null
  speedRamp?: Array<{ frame: number; value: number }> | null
  volume?: number | null
  muted?: boolean
  soundSplit?: boolean | null
  linkId?: string | null
  reversed?: boolean | null
  audioOffsetFrames?: number | null
  compoundTimelineId?: string | null
}
export interface TimelineTrack { id: string; type: string; name?: string | null; muted?: boolean; volume?: number | null; clips: TimelineClip[] }
export interface CutTimeline { id: string; name?: string; projectId?: string; frameRate: number; tracks: TimelineTrack[] }
export interface PlacedClip { clip: TimelineClip; track: TimelineTrack; timeline: CutTimeline }

export interface AssetRow { id: string; code?: string | null; label?: string | null; type?: string; filePath?: string; model?: string; duration?: number | null; fps?: number | null; settings?: Record<string, unknown> | null }

/** What a person would call the file: its code, else its name. */
export const nameOf = (asset: AssetRow | undefined, id?: string | null): string => asset?.code || asset?.label || id || 'this clip'

/** Sounds a recognizer hears in engines, crowds and music, which are nobody saying anything. */
const NOT_WORDS = /^(?:u+h+|u+m+|m+|h+m+|mm-?hmm|o+h+|a+h+|hu+h|wh?oa+|woo+|la|na|e+h+)$/i
export const spokenWords = (words: readonly Word[]): Word[] => words.filter((w) => !NOT_WORDS.test(w.text.replace(/[^\p{L}\p{N}'-]/gu, '')) && /[\p{L}\p{N}]/u.test(w.text))

/** A model that only ever makes a voice. */
export const isVoiceModel = (model: string | null | undefined): boolean => /(?:^|-)tts(?:-|$)/i.test(model ?? '')
/** A sound made or picked as an effect: nobody has to listen to it. */
export const isEffect = (asset: AssetRow | undefined): boolean => /(?:^|-)sfx(?:-|$)/i.test(asset?.model ?? '') || typeof asset?.settings?.stockSfxId === 'string'

/**
 * What the person said a file is, kept in its name, where they can see it and change it: "Song: Golden Hour",
 * "Music video: ...", "Voice: ...". No reading of the sound tells singing from talking for certain.
 */
export function saidToBe(asset: AssetRow | undefined): 'song' | 'voice' | null {
  if (isVoiceModel(asset?.model)) return 'voice'
  const said = /^\s*(song|music(?: video)?|voice)\s*:/i.exec(asset?.label ?? '')?.[1].toLowerCase()
  return !said ? null : said === 'voice' ? 'voice' : 'song'
}

export const spanSec = (clip: TimelineClip): { from: number; to: number } => ({ from: clip.sourceInFrame / clip.sourceFps, to: clip.sourceOutFrame / clip.sourceFps })
export const startSec = (clip: TimelineClip, fps: number): number => (clip.startFrame + (clip.startSubframe ?? 0)) / fps
export const endSec = (clip: TimelineClip, fps: number): number => (clip.endFrame + (clip.endSubframe ?? 0)) / fps

/** The clip's one speed, 'ramp' for a keyed one. Its media against its length when none is set, less a frame's rounding. */
export function rateOf(clip: TimelineClip, fps: number): number | 'ramp' {
  if (clip.speedRamp?.length) return clip.speedRamp.every((k) => k.value === 1) ? 1 : 'ramp'
  if (typeof clip.speed === 'number') return clip.speed
  const { from, to } = spanSec(clip)
  const length = endSec(clip, fps) - startSec(clip, fps)
  if (!(length > 0) || !(to > from)) return 1
  return Math.abs(to - from - length) <= 1.5 * Math.max(1 / fps, 1 / clip.sourceFps) ? 1 : (to - from) / length
}
/** Off by more than the hair a synced recorder or a song's last bar is given. */
export const isRetimed = (clip: TimelineClip, fps: number): boolean => {
  const rate = rateOf(clip, fps)
  return rate === 'ramp' || Math.abs(rate - 1) > 0.005
}

/** Whether a clip's own sound cannot be heard. A split picture's sound is its linked clip. */
export const soundIsOff = (clip: TimelineClip, track: TimelineTrack): boolean =>
  clip.muted === true || clip.volume === 0 || track.muted === true || track.volume === 0 || (track.type === 'video' && clip.soundSplit === true)

/** Files and words, each read once a call. */
export class Speech {
  private readonly rows = new Map<string, Promise<AssetRow | undefined>>()
  private readonly heard = new Map<string, Promise<{ words: Word[]; rough: boolean } | null>>()
  private readonly beats = new Map<string, Promise<boolean>>()
  constructor(readonly desktop: Desktop) {}

  asset(id: string): Promise<AssetRow | undefined> {
    let row = this.rows.get(id)
    if (!row) this.rows.set(id, (row = this.desktop.get<{ asset?: AssetRow }>('/agent/assets/get', { id }).then((r) => r.asset, () => undefined)))
    return row
  }

  /** The stored words of a file; null when nobody has transcribed it. */
  words(id: string): Promise<{ words: Word[]; rough: boolean } | null> {
    let words = this.heard.get(id)
    if (!words) {
      words = this.desktop.get<{ transcript: { words: Word[]; timing?: string } | null }>('/agent/assets/transcript', { assetId: id })
        .then((r) => (r.transcript ? { words: r.transcript.words ?? [], rough: r.transcript.timing === 'recognizer' } : null))
      this.heard.set(id, words)
    }
    return words
  }

  /** The words of a file, transcribing it on this machine (free) when nobody has. */
  async listen(id: string): Promise<Word[]> {
    const stored = await this.words(id)
    if (stored) return stored.words
    const made = await this.desktop.post<{ transcript?: { words?: Word[] } | null }>('/agent/assets/transcribe', { assetId: id })
    const words = made.transcript?.words ?? []
    this.heard.set(id, Promise.resolve({ words, rough: false }))
    return words
  }

  /** The beat finder heard a steady beat through most of it. A grid laid by hand proves nothing. */
  hasBeat(id: string, projectId: string | undefined): Promise<boolean> {
    let beat = this.beats.get(id)
    if (!beat) this.beats.set(id, (beat = this.readBeat(id, projectId)))
    return beat
  }

  private async readBeat(id: string, projectId: string | undefined): Promise<boolean> {
    if (!(await this.desktop.hasCapability('beat-grid'))) return false
    const grid = await this.desktop.get<{ beats?: unknown[] | null; summary?: { bpm: number | null; beats: number; meanConfidence?: number | null }; lowConfidence?: Array<{ beats: number }>; edits?: unknown[] }>(
      '/agent/timeline/beats', { projectId, assetId: id }).catch(() => null)
    if (!grid?.beats || !grid.summary?.bpm || grid.edits?.length) return false
    const unsure = (grid.lowConfidence ?? []).reduce((sum, s) => sum + s.beats, 0) / Math.max(1, grid.summary.beats)
    return grid.summary.beats >= 16 && unsure <= 0.25 && (grid.lowConfidence ?? []).filter((s) => s.beats === 0).length <= grid.summary.beats / 16
  }

  /**
   * What the words in a file are. Words over a steady beat are a song or a voice with music under it, and only the
   * person knows which (`saidToBe`): 'unsure' is to be asked, never guessed.
   */
  async wordsAre(id: string, projectId: string | undefined): Promise<'voice' | 'song' | 'unsure'> {
    return saidToBe(await this.asset(id)) ?? ((await this.hasBeat(id, projectId)) ? 'unsure' : 'voice')
  }

  /** Whether a sound file has somebody's words in it: made by a voice model, or its transcript is words. */
  async hasWords(id: string): Promise<boolean> {
    const asset = await this.asset(id)
    if (isVoiceModel(asset?.model)) return true
    if (isEffect(asset)) return false
    const words = spokenWords(await this.listen(id))
    const spoken = words.reduce((sum, w) => sum + w.end - w.start, 0)
    return words.length >= 3 || !!(asset?.duration && spoken >= asset.duration * 0.25)
  }

  /** Whether somebody talks in the part of a video file a clip plays. */
  async talksIn(id: string, from: number, to: number): Promise<boolean> {
    return spokenWords(await this.listen(id)).some((w) => w.end > from && w.start < to)
  }
}

// ── Finding a clip ─────────────────────────────────────────────────

/** Every timeline a clip can be on, nearest first: the project's own, its named cuts, what plays inside them, and a slot's alternatives. */
export async function* timelinesOf(desktop: Desktop, projectId: string | undefined): AsyncGenerator<CutTimeline> {
  const seen = new Set<string>()
  const read = async (query: { projectId?: string; timelineId?: string }): Promise<CutTimeline | undefined> =>
    (await desktop.get<{ timeline?: CutTimeline }>('/agent/timeline', query)).timeline
  const fresh = (t: CutTimeline | undefined): t is CutTimeline => !!t && !seen.has(t.id) && !!seen.add(t.id)
  const all: CutTimeline[] = []
  if (projectId) {
    const own = await read({ projectId })
    if (fresh(own)) { all.push(own); yield own }
  }
  if (await desktop.hasCapability('named-cuts')) {
    for (const t of (await desktop.get<{ timelines?: CutTimeline[] }>('/agent/timelines', { projectId })).timelines ?? []) if (fresh(t)) { all.push(t); yield t }
  }
  const project = projectId ?? all[0]?.projectId
  const inside = (t: CutTimeline): string[] => t.tracks.flatMap((track) => track.clips.flatMap((c) => c.compoundTimelineId ?? []))
  const slots = await desktop.hasCapability('ad-variants')
  for (let i = 0; i < all.length; i++) {
    const ids = inside(all[i])
    if (slots) {
      const set = await desktop.get<{ slots?: Array<{ alternatives?: Array<{ sequenceId?: string }> }> }>('/agent/timeline/variants', { projectId: project, timelineId: all[i].id }).catch(() => null)
      ids.push(...(set?.slots ?? []).flatMap((s) => (s.alternatives ?? []).flatMap((a) => a.sequenceId ?? [])))
    }
    for (const timelineId of ids) {
      if (seen.has(timelineId)) continue
      const t = await read({ projectId: project, timelineId })
      if (fresh(t)) { all.push(t); yield t }
    }
  }
}

export async function placesOf(desktop: Desktop, projectId: string | undefined, clipIds: readonly string[]): Promise<PlacedClip[]> {
  const wanted = new Set(clipIds), found: PlacedClip[] = []
  for await (const timeline of timelinesOf(desktop, projectId)) {
    for (const track of timeline.tracks) for (const clip of track.clips) if (wanted.delete(clip.id)) found.push({ clip, track, timeline })
    if (!wanted.size) break
  }
  return found
}

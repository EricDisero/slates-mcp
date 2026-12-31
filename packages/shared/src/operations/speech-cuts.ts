import { endSec, isEffect, isRetimed, isVoiceModel, nameOf, placesOf, rateOf, saidToBe, soundIsOff, spanSec, Speech, spokenWords, startSec, type CutTimeline, type Desktop, type TimelineClip, type TimelineTrack, type Word } from './speech.js'

// The speech check of a cut: every clip edge inside a spoken word or an unfinished sentence, and every place two
// voices talk at once, by the stored word times. A warning beside the answer, never a refusal: a person may want it
// (Eric, 2026-12-24: a tutorial went out with dialogue cut mid-word and narration laid over people talking).

/** Air a cut leaves beside a word: a quiet ending outlasts where its word seems to stop. */
export const CUT_AIR_SEC = 0.15
/** A clip this far down is a bed, not a voice anyone follows. */
const BED_GAIN = 0.1
/** And so is one this far under the voice it plays with: 14 dB. Music sits 16 to 20 dB under (slates-cuts). */
const UNDER_GAIN = 0.2
/** A track named for its music holds music. */
const MUSIC_TRACK = /\b(?:music|songs?|score|soundtrack)\b/i

export interface SpeechFinding {
  kind: 'inside-word' | 'ending-clipped' | 'unfinished-sentence' | 'two-voices' | 'changed-speed'
  clipIds: string[]
  /** Timeline seconds. */
  atSec: number
  words: string
  text: string
}
/** Where one piece of speech hands over to the next, or a voice starts or stops at a cut: what an agent reads to judge the flow. */
export interface SpeechJoin {
  /** Timeline seconds of the cut. */
  atSec: number
  /** The clip that ends and the clip that starts; null at the first start and the last end. */
  clipIds: [string | null, string | null]
  before: string
  after: string
  /** Silence between the two words by the word times; below 0 they overlap. Null where only one side speaks. */
  gapMs: number | null
  /** Where the first clip's sound ends and the second's starts. */
  edges: [number | null, number | null]
}
export interface SpeechCheck {
  findings: SpeechFinding[]
  joins: SpeechJoin[]
  notTranscribed: string[]
  /** The cuts of the clips nobody has transcribed: places to look at, with no words to read. */
  unread: SpeechJoin[]
  /** Words over a steady beat: a song, or a voice with music under it. Only the person knows, so their cuts are not judged. */
  songOrVoice: string[]
  /** Findings in recordings that could be singing, for all Slates knows. */
  maybeSinging?: boolean
  /** The timeline that was read. */
  where?: { projectId: string; timelineId: string }
  /** Why the speech could not be checked. */
  failed?: string
}

interface Voice { clip: TimelineClip; name: string; start: number; end: number; from: number; to: number; words: Word[]; rough: boolean; gain: number; laneId: string }

const sec = (n: number): string => `${Math.round(n * 100) / 100} s`
const quote = (words: readonly Word[]): string => `“${words.map((w) => w.text).join(' ')}”`
const endsSentence = (w: Word): boolean => /[.!?…]["”’')\]]*$/.test(w.text)

const bare = (w: Word): string => w.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
/** One person heard by two microphones: most of what both say at that moment is the same words at the same time (a camera and its recorder). */
function sameSpeech(a: { v: Voice; words: Word[] }, b: { v: Voice; words: Word[] }): boolean {
  const placed = (p: { v: Voice; words: Word[] }): Array<{ word: string; at: number }> => p.words.map((w) => ({ word: bare(w), at: p.v.start + (w.start + w.end) / 2 - p.v.from }))
  const one = placed(a), two = placed(b)
  const from = Math.max(one[0].at, two[0].at) - 0.3, to = Math.min(one.at(-1)!.at, two.at(-1)!.at) + 0.3
  const inside = (list: typeof one): typeof one => list.filter((w) => w.at >= from && w.at <= to)
  const [few, many] = [inside(one), inside(two)].sort((x, y) => x.length - y.length)
  return few.length > 0 && few.filter((w) => many.some((m) => m.word === w.word && Math.abs(m.at - w.at) < 0.3)).length >= few.length * 0.6
}

/** The findings for voices already read. Pure, so a check can hand it real word times. */
export function speechFindings(voices: readonly Voice[]): SpeechFinding[] {
  const found: SpeechFinding[] = []
  const at = (v: Voice, t: number): number => v.start + (t - v.from)
  const near = (a: number, b: number, by: number): boolean => Math.abs(a - b) <= by
  for (const v of voices) {
    // A split that plays straight on is not a cut anyone hears.
    const others = voices.filter((o) => o !== v && o.clip.assetId === v.clip.assetId)
    const runsOn = others.some((o) => near(o.start, v.end, 0.06) && near(o.from, v.to, 0.06))
    const runsIn = others.some((o) => near(o.end, v.start, 0.06) && near(o.to, v.from, 0.06))
    const slack = (w: Word): number => Math.min(v.rough ? 0.15 : 0.04, (w.end - w.start) * 0.3)
    const punctuated = v.words.some(endsSentence)
    const context = (i: number, dir: -1 | 1): Word[] => (dir < 0 ? v.words.slice(Math.max(0, i - 4), i + 1) : v.words.slice(i, i + 5))
    const more = (i: number): boolean => v.words[i + 1] !== undefined && v.words[i + 1].start - v.words[i].end < 0.6

    if (!runsOn) {
      const cut = v.words.findIndex((w) => w.start + slack(w) < v.to && w.end - slack(w) > v.to)
      if (cut >= 0) {
        const w = v.words[cut], left = v.words[cut + 1] ? Math.min(CUT_AIR_SEC, (v.words[cut + 1].start - w.end) / 2) : CUT_AIR_SEC
        found.push({ kind: 'inside-word', clipIds: [v.clip.id], atSec: v.end, words: w.text, text: `${v.name} ends at ${sec(v.end)} inside the word ${quote([w])} (${quote(context(cut, -1))}). Let it run ${sec(w.end + Math.max(0, left) - v.to)} longer, or end it before that word.` })
      } else {
        const last = v.words.reduce((found, w, i) => (w.end - slack(w) <= v.to && w.start >= v.from - 0.05 ? i : found), -1)
        const w = v.words[last]
        if (w) {
          const air = v.to - w.end, room = (v.words[last + 1]?.start ?? Infinity) - w.end
          if (!v.rough && air < 0.05 && room > 0.1 && v.to - w.end > -0.05) {
            found.push({ kind: 'ending-clipped', clipIds: [v.clip.id], atSec: v.end, words: w.text, text: `${v.name} ends at ${sec(v.end)}, right on the end of ${quote([w])}: a quiet ending is lost there. Leave ${Math.round(CUT_AIR_SEC * 1000)} ms after the word.` })
          }
          const goesOn = others.some((o) => o.start >= v.end - 0.06 && o.start - v.end < 1.5)
          if (punctuated && !endsSentence(w) && more(last) && !goesOn) {
            found.push({ kind: 'unfinished-sentence', clipIds: [v.clip.id], atSec: v.end, words: quote(context(last, -1)), text: `${v.name} stops at ${sec(v.end)} in the middle of a sentence: it plays ${quote(context(last, -1))} and leaves out ${quote(v.words.slice(last + 1, last + 6))}.` })
          }
        }
      }
    }
    if (!runsIn) {
      const cut = v.words.findIndex((w) => w.start + slack(w) < v.from && w.end - slack(w) > v.from)
      if (cut >= 0) {
        const w = v.words[cut]
        found.push({ kind: 'inside-word', clipIds: [v.clip.id], atSec: v.start, words: w.text, text: `${v.name} starts at ${sec(v.start)} inside the word ${quote([w])} (${quote(context(cut, 1))}). Start it ${sec(v.from - w.start + 0.06)} earlier in the file, or after that word.` })
      } else {
        const first = v.words.findIndex((w) => w.start + slack(w) >= v.from && w.end <= v.to + 0.05)
        const before = v.words[first - 1]
        const cameFrom = others.some((o) => o.end <= v.start + 0.06 && v.start - o.end < 1.5)
        if (first > 0 && punctuated && !endsSentence(before) && more(first - 1) && !cameFrom) {
          found.push({ kind: 'unfinished-sentence', clipIds: [v.clip.id], atSec: v.start, words: quote(context(first, 1)), text: `${v.name} comes in at ${sec(v.start)} in the middle of a sentence: ${quote(v.words.slice(Math.max(0, first - 4), first))} comes before ${quote(context(first, 1))}.` })
        }
      }
    }
  }

  // Two voices at once: stretches of talking (words with under a third of a second between them) that share time.
  const phrases = voices.filter((v) => v.gain > BED_GAIN).flatMap((v) => {
    const out: Array<{ v: Voice; start: number; end: number; words: Word[] }> = []
    for (const w of spokenWords(v.words).filter((x) => x.end > v.from && x.start < v.to)) {
      const start = at(v, Math.max(w.start, v.from)), end = at(v, Math.min(w.end, v.to)), last = out.at(-1)
      if (last && start - last.end < 0.35) { last.end = end; last.words.push(w) } else out.push({ v, start, end, words: [w] })
    }
    return out
  }).sort((a, b) => a.start - b.start)
  const pairs = new Map<string, SpeechFinding & { until: number }>()
  phrases.forEach((a, i) => {
    for (const b of phrases.slice(i + 1)) {
      if (b.start >= a.end) break
      const start = b.start, end = Math.min(a.end, b.end)
      const [soft, loud] = [a.v.gain, b.v.gain].sort((x, y) => x - y)
      if (a.v === b.v || end - start < 0.15 || soft <= loud * UNDER_GAIN || sameSpeech(a, b)) continue
      const said = (p: typeof a): Word[] => p.words.filter((w) => at(p.v, w.end) > start && at(p.v, w.start) < end).slice(0, 8)
      const key = [a.v.clip.id, b.v.clip.id].sort().join(' ')
      const known = pairs.get(key)
      if (known) { known.until = Math.max(known.until, end); continue }
      pairs.set(key, { kind: 'two-voices', clipIds: [a.v.clip.id, b.v.clip.id], atSec: start, until: end, words: `${quote(said(a))} / ${quote(said(b))}`, text: `${a.v.name} says ${quote(said(a))} while ${b.v.name} says ${quote(said(b))}` })
    }
  })
  for (const { until, ...pair } of pairs.values()) {
    found.push({ ...pair, text: `Two voices talk at once from ${sec(pair.atSec)} to ${sec(until)}: ${pair.text}. Move one, or let the first finish.` })
  }
  return found.sort((a, b) => a.atSec - b.atSec)
}

/**
 * Every join of the cut in the order it is heard, whichever tracks the voices are on: where one clip's talking hands
 * over to another's, with the words either side. A word cut in half is shown with '…' at the cut.
 */
export function speechJoins(voices: readonly Voice[]): SpeechJoin[] {
  type Phrase = { v: Voice; words: Word[]; from: number; to: number; start: number; end: number }
  // Back to the file's own seconds, as the words are stored.
  const raw = (p: Phrase): Word[] => p.words.slice(p.from, p.to).map((w) => ({ ...w, start: w.start - p.v.start + p.v.from, end: w.end - p.v.start + p.v.from }))
  const all = voices.filter((v) => v.gain > BED_GAIN).flatMap((v) => {
    const words = v.words.filter((w) => Math.min(w.end, v.to) - Math.max(w.start, v.from) > 0.02).map((w) => ({
      text: `${w.start < v.from - 0.04 ? '…' : ''}${w.text}${w.end > v.to + 0.04 ? '…' : ''}`,
      start: v.start + Math.max(w.start, v.from) - v.from, end: v.start + Math.min(w.end, v.to) - v.from,
    }))
    const out: Phrase[] = []
    words.forEach((w, i) => {
      const last = out.at(-1)
      if (last && w.start - last.end < 0.35) { last.end = w.end; last.to = i + 1 } else out.push({ v, words, from: i, to: i + 1, start: w.start, end: w.end })
    })
    return out
  }).sort((a, b) => a.start - b.start)
  // The second microphone on one voice is not a second speaker taking over.
  const heard: Phrase[] = []
  for (const p of all) {
    const twin = heard.findIndex((q) => q.v !== p.v && q.start < p.end && p.start < q.end && sameSpeech({ v: q.v, words: raw(q) }, { v: p.v, words: raw(p) }))
    if (twin < 0) heard.push(p)
    else if (p.end - p.start > heard[twin].end - heard[twin].start) heard[twin] = p
  }
  const loudest = Math.max(0, ...heard.map((p) => p.v.gain)), phrases = heard.filter((p) => p.v.gain > loudest * UNDER_GAIN).sort((a, b) => a.start - b.start)
  const said = (words: readonly Word[]): string => words.map((w) => w.text).join(' ')
  const before = (p: Phrase): string => said(p.words.slice(Math.max(0, p.to - 6), p.to)), after = (p: Phrase): string => said(p.words.slice(p.from, p.from + 6))
  const first = phrases[0], last = phrases.at(-1)
  if (!first || !last) return []
  const joins: SpeechJoin[] = [{ atSec: first.v.start, clipIds: [null, first.v.clip.id], before: '', after: after(first), gapMs: null, edges: [null, first.v.start] }]
  phrases.slice(1).forEach((b, i) => {
    const a = phrases[i]
    // A split that plays straight on is not a cut anyone hears.
    const playsOn = a.v.clip.assetId === b.v.clip.assetId && Math.abs(b.v.start - a.v.end) <= 0.06 && Math.abs(b.v.from - a.v.to) <= 0.06
    if (a.v === b.v || playsOn) return
    const between = (t: number): boolean => t >= a.end - 0.05 && t <= b.start + 0.05
    joins.push({ atSec: between(b.v.start) ? b.v.start : between(a.v.end) ? a.v.end : b.start, clipIds: [a.v.clip.id, b.v.clip.id], before: before(a), after: after(b), gapMs: Math.round((b.start - a.end) * 1000), edges: [a.v.end, b.v.start] })
  })
  joins.push({ atSec: last.v.end, clipIds: [last.v.clip.id, null], before: before(last), after: '', gapMs: null, edges: [last.v.end, null] })
  return joins
}

/** Reads a timeline's voices and checks them. `only` keeps what touches these clips. */
export async function checkSpeech(desktop: Desktop, timeline: CutTimeline, only?: ReadonlySet<string>): Promise<SpeechCheck> {
  const speech = new Speech(desktop)
  const fps = timeline.frameRate
  const heard = timeline.tracks.flatMap((track) => (track.type === 'overlay' ? [] : track.clips.map((clip) => ({ clip, track }))))
    .filter(({ clip, track }) => !clip.kind && !!clip.assetId && clip.endFrame > clip.startFrame && clip.sourceOutFrame > clip.sourceInFrame && clip.sourceFps > 0 && !soundIsOff(clip, track))
  const voices: Voice[] = [], unheard = new Set<string>(), unreadClips = new Set<TimelineClip>(), changed: SpeechFinding[] = [], songOrVoice = new Set<string>()
  const recordings = new Set<string>()
  const one = async ({ clip, track }: { clip: TimelineClip; track: TimelineTrack }): Promise<void> => {
    const [asset, stored] = await Promise.all([speech.asset(clip.assetId!), speech.words(clip.assetId!)])
    const name = nameOf(asset, clip.assetId)
    // Music is not dialogue: its words are sung, and every cut on the beat lands in one.
    if (isEffect(asset) || saidToBe(asset) === 'song' || (!saidToBe(asset) && MUSIC_TRACK.test(track.name ?? ''))) return
    if (!stored) { if (!(await speech.hasBeat(clip.assetId!, timeline.projectId))) { unheard.add(name); unreadClips.add(clip) } return }
    const { from, to } = spanSec(clip)
    if (!spokenWords(stored.words).some((w) => w.end > from && w.start < to)) return
    if ((await speech.wordsAre(clip.assetId!, timeline.projectId)) === 'unsure') { songOrVoice.add(name); return }
    if (!saidToBe(asset) && !isVoiceModel(asset?.model)) recordings.add(clip.id)
    const start = startSec(clip, fps), end = endSec(clip, fps)
    if (isRetimed(clip, fps)) {
      const rate = rateOf(clip, fps)
      changed.push({ kind: 'changed-speed', clipIds: [clip.id], atSec: start, words: '', text: `${name} at ${sec(start)} is a voice playing ${rate === 'ramp' ? 'on a speed ramp' : `at ${Math.round(rate * 100)}% speed`}. Set it back to 1 (slates_update_clip speed: 1) unless the person set it by hand.` })
      return
    }
    if (clip.reversed) return
    // A video clip's split edit lets its own sound start earlier or run later than its picture.
    const lead = track.type === 'video' ? Math.min(0, clip.audioOffsetFrames ?? 0) / fps : 0
    const tail = track.type === 'video' ? Math.max(0, clip.audioOffsetFrames ?? 0) / fps : 0
    voices.push({ clip, name, start: start + lead, end: end + tail, from: from + lead, to: to + tail, words: stored.words, rough: stored.rough, gain: (clip.volume ?? 1) * (track.volume ?? 1), laneId: track.id })
  }
  for (let i = 0; i < heard.length; i += 8) await Promise.all(heard.slice(i, i + 8).map(one))
  const findings = [...changed, ...speechFindings(voices)]
    .filter((f) => !only || f.clipIds.some((id) => only.has(id))).sort((a, b) => a.atSec - b.atSec)
  const joins = speechJoins(voices).filter((j) => !only || j.clipIds.some((id) => id !== null && only.has(id)))
  // Every edge of a clip nobody has transcribed, beside whatever sounds next to it on its track.
  const unread = only ? [] : timeline.tracks.flatMap((track) => {
    const trackClips = heard.filter((h) => h.track === track).map((h) => h.clip).sort((a, b) => a.startFrame - b.startFrame)
    return [null, ...trackClips].flatMap((a, i): SpeechJoin[] => {
      const b = trackClips[i] ?? null
      if (!(a && unreadClips.has(a)) && !(b && unreadClips.has(b))) return []
      const out = a && endSec(a, fps), next = b && startSec(b, fps)
      if (a && b && a.assetId === b.assetId && Math.abs(next! - out!) <= 0.06 && Math.abs(spanSec(b).from - spanSec(a).to) <= 0.06) return []
      return [{ atSec: next ?? out ?? 0, clipIds: [a?.id ?? null, b?.id ?? null], before: '', after: '', gapMs: null, edges: [out, next] }]
    })
  }).sort((a, b) => a.atSec - b.atSec)
  return {
    findings, joins, notTranscribed: only ? [] : [...unheard], unread, songOrVoice: only ? [] : [...songOrVoice],
    maybeSinging: findings.some((f) => f.clipIds.some((id) => recordings.has(id))),
    ...(timeline.projectId ? { where: { projectId: timeline.projectId, timelineId: timeline.id } } : {}),
  }
}

const MOST_LINES = 12, MOST_JOINS = 40
const joinLine = (j: SpeechJoin, i: number): string => {
  const at = `${i + 1}. ${sec(j.atSec)}: `
  if (!j.before) return `${at}starts “${j.after}”`
  if (!j.after) return `${at}ends “${j.before}”`
  return `${at}“${j.before}” | ${j.gapMs! < 0 ? `overlap ${-j.gapMs!} ms` : `${j.gapMs} ms`} | “${j.after}”`
}
/** The check in words, or '' when nobody speaks. */
export function describeSpeech(check: SpeechCheck | null): string {
  if (!check) return ''
  if (check.failed) return `The speech of this cut was not checked (${check.failed}). Nobody has looked for words cut in half or two voices at once.`
  const { findings, joins, notTranscribed, songOrVoice } = check, parts: string[] = []
  const lines = findings.slice(0, MOST_LINES).map((f) => `- ${f.text}`)
  if (findings.length > MOST_LINES) lines.push(`- and ${findings.length - MOST_LINES} more.`)
  const some = (names: readonly string[]): string => `${names.slice(0, 12).join(', ')}${names.length > 12 ? ` and ${names.length - 12} more` : ''}`
  if (check.maybeSinging) lines.push('- If one of these is singing, these are not faults: ask the person, and if they say it is a song, name its file “Song: …” (slates_update_asset).')
  if (songOrVoice.length) lines.push(`- Not judged: ${some(songOrVoice)}. Words over a steady beat are a song, or a voice with music under it. Ask the person which, and start the file's name with “Song:” or “Voice:” (slates_update_asset).`)
  if (notTranscribed.length) lines.push(`- Not checked, because nobody has transcribed them: ${some(notTranscribed)}. Where somebody talks, slates_transcribe_asset is free. Music needs none.`)
  if (lines.length) parts.push(`Speech check${findings.length ? ` (${findings.length} to fix or to tell the person about; nothing is held back)` : ''}:\n${lines.join('\n')}`)
  if (joins.length) {
    parts.push(`Speech joins, the words either side and the gap. Read each as a listener would: does the thought carry on? These are word times, not the sound itself.\n${joins.slice(0, MOST_JOINS).map(joinLine).join('\n')}` +
      (joins.length > MOST_JOINS ? `\n- and ${joins.length - MOST_JOINS} more, after ${sec(joins[MOST_JOINS - 1].atSec)}.` : ''))
  }
  return parts.join('\n')
}

/** The project a timeline is in, when the call names only the timeline: the open project's first, then every other's. */
async function projectWith(desktop: Desktop, timelineId: string | undefined): Promise<string> {
  const open = (await desktop.get<{ timelines?: CutTimeline[] }>('/agent/timelines', {}).catch(() => ({ timelines: [] as CutTimeline[] }))).timelines ?? []
  if (open[0]?.projectId && (!timelineId || open.some((t) => t.id === timelineId))) return open[0].projectId
  const { projects = [] } = timelineId ? await desktop.get<{ projects?: Array<{ id: string }> }>('/agent/projects') : {}
  for (const { id } of projects) {
    const { timelines = [] } = await desktop.get<{ timelines?: CutTimeline[] }>('/agent/timelines', { projectId: id }).catch(() => ({ timelines: [] }))
    if (timelines.some((t) => t.id === timelineId)) return id
  }
  throw new Error('Slates could not tell which project this timeline is in: pass projectId')
}

/** The check for a cut named by its ids; null when this desktop has no transcripts. It never fails the call it rides on. */
export async function speechOf(desktop: Desktop, where: { projectId?: string; timelineId?: string }, only?: readonly string[]): Promise<SpeechCheck | null> {
  try {
    if (!(await desktop.hasCapability('transcripts'))) return null
    const projectId = where.projectId ?? (await projectWith(desktop, where.timelineId))
    const { timeline } = await desktop.get<{ timeline?: CutTimeline }>('/agent/timeline', { projectId, timelineId: where.timelineId })
    return timeline?.tracks ? await checkSpeech(desktop, { projectId, ...timeline }, only && new Set(only)) : null
  } catch (error) {
    return { findings: [], joins: [], notTranscribed: [], unread: [], songOrVoice: [], failed: (error instanceof Error ? error.message : String(error)).split('\n')[0].replace(/[.\s]+$/, '') }
  }
}

/** The check for the timeline these clips are on, about them alone. */
export async function speechAround(desktop: Desktop, projectId: string, clipIds: readonly string[]): Promise<SpeechCheck | null> {
  const [place] = await placesOf(desktop, projectId, clipIds.slice(0, 1)).catch(() => [])
  return place ? speechOf(desktop, { projectId, timelineId: place.timeline.id }, clipIds) : null
}

/** Where a cut by hand would land inside a word. `ranges` are the file's own seconds. */
export function rangesInsideWords(words: readonly Word[], ranges: ReadonlyArray<{ startSec: number; endSec: number }>): string[] {
  return ranges.flatMap((r) => [r.startSec, r.endSec]).flatMap((t) => {
    const w = words.find((x) => t > x.start + 0.02 && t < x.end - 0.02)
    return w ? [`${sec(t)} is inside ${quote([w])} (${sec(w.start)} to ${sec(w.end)})`] : []
  })
}
/** How far over the room a sound has to be to be somebody, and how far the voice has to be over the room to tell. */
const OVER_ROOM_DB = 6, VOICE_OVER_ROOM_DB = 24
/** Nearer the voice than that, a pause is silent only where it stays as flat as the room: every 100 ms this near the quietest. Under the least, nobody can tell. */
const FLAT_DB = 2, LEAST_OVER_ROOM_DB = 15
/**
 * Which readings of this take are silent, by the room under this voice; null where the room is too near the voice to
 * tell. Measured on 74 s of our own speech with a room put under it (2026-12-24). The room 24 dB or more under: no word
 * the transcript missed was cut. 15 to 24 dB under, by loudness alone: 5 of 138 words were; by flatness: none of 3,060
 * soft words 5 dB or more over the room, 3 of 1,020 at 3 dB over it, and 16 of 17 real pauses are still cut.
 */
export function roomUnder(levels: readonly number[], spoken: readonly boolean[]): { voice: number; room: number; silent: boolean[] | null } {
  const share = (list: readonly number[], p: number): number => { const sorted = [...list].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? -120 }
  const voice = share(levels.filter((_, i) => spoken[i]), 0.75), room = share(levels, 0.1), over = voice - room
  if (over >= VOICE_OVER_ROOM_DB) return { voice, room, silent: levels.map((db) => db <= Math.max(room + OVER_ROOM_DB, voice - 42)) }
  if (over < LEAST_OVER_ROOM_DB) return { voice, room, silent: null }
  const around = levels.map((_, i) => { const near = levels.slice(Math.max(0, i - 2), i + 3); return 10 * Math.log10(near.reduce((sum, db) => sum + 10 ** (db / 10), 0) / near.length) })
  const flat = share(around, 0.1) + FLAT_DB
  return { voice, room, silent: levels.map((db, i) => around[i] <= flat && db <= room + OVER_ROOM_DB) }
}

/** Seconds read around a pause: the voice and the room beside it, at the finest step the app answers (1200 readings). */
const WINDOW_SEC = 24, STEP_SEC = 12, FINE = 50

type Stretch = { startSec: number; endSec: number }
/** A pause for the person to settle, as `data.waitingPauses` hands it on: `confirm` is what they are asked about, what their yes repeats and what is then cut, in the file's seconds, to the hundredth. */
export interface Doubt { index: number; confirm: Stretch; after: string; before: string; why: string }
type Pause = { cut: Stretch } | { doubt: Doubt } | { nothing: string }
/** Less than about a frame is nothing to cut, and the app refuses a stretch with no length. */
const LEAST_CUT_SEC = 0.04
const hundredth = (n: number): number => Math.round(n * 100) / 100
/** What stays either side when only word times say where to cut and they are a recognizer's own, up to a quarter second off. */
const ROUGH_AIR_SEC = 0.4

/** What the pauses of one file may lose. Pauses near each other share one reading of the sound. */
export class Pauses {
  private readonly read = new Map<string, Promise<{ from: number; rate: number; levels: number[] }>>()
  constructor(private readonly desktop: Desktop, private readonly projectId: string, private readonly assetId: string, private readonly words: readonly Word[], private readonly rough = false) {}

  private levels(from: number, to: number): Promise<{ from: number; rate: number; levels: number[] }> {
    const last = this.words.at(-1)?.end ?? to
    const start = to - from > STEP_SEC ? Math.max(0, from - 6) : Math.floor(from / STEP_SEC) * STEP_SEC
    const end = to - from > STEP_SEC ? to + 6 : Math.max(to, Math.min(start + WINDOW_SEC, last))
    const key = `${start} ${end}`
    let found = this.read.get(key)
    if (!found) {
      found = this.desktop.post<{ rmsDbSeries?: number[]; binsPerSec?: number }>('/agent/timeline/audio-analysis', { projectId: this.projectId, assetId: this.assetId, fromSec: start, toSec: end, binsPerSec: FINE })
        .then((r) => ({ from: start, rate: r.binsPerSec || FINE, levels: r.rmsDbSeries ?? [] }))
      this.read.set(key, found)
    }
    return found
  }

  /**
   * What may be cut from the pause after a word: the middle of its longest stretch that is quiet all through, with
   * `CUT_AIR_SEC` of that quiet left either side. Word times alone are not proof: a recognizer misses words, and a soft
   * ending outlasts its word (Eric's tutorial, 2026-12-24). A `doubt` is for the person to settle: their yes cuts
   * between the two words, by their times alone, so rough times leave more either side.
   */
  private async pause(after: number): Promise<Pause> {
    const a = this.words[after], b = this.words[after + 1]
    if (!a || !b) return { nothing: `there is no pause after word ${after}` }
    const name = `the pause after “${a.text}”`
    // Two voices can overlap: no word that starts earlier may still be going, and none after may have begun.
    const from = this.words.slice(0, after + 1).reduce((t, w) => Math.max(t, w.end), 0), to = this.words.slice(after + 1).reduce((t, w) => Math.min(t, w.start), b.start)
    const tooShort: Pause = { nothing: `${name} is too short to lose anything and keep ${CUT_AIR_SEC * 1000} ms either side` }
    if (to - from < 2 * CUT_AIR_SEC + LEAST_CUT_SEC) return tooShort
    const air = this.rough ? ROUGH_AIR_SEC : CUT_AIR_SEC, between = { startSec: from + air, endSec: to - air }, enough = between.endSec - between.startSec >= LEAST_CUT_SEC
    const tooRough = (why: string): Pause => ({ nothing: `${name}: ${why}, and its word times are too rough to cut it by: transcribe the file again first (slates_transcribe_asset with force: true, free)` })
    if (!(await this.desktop.hasCapability('editor-superpowers'))) return enough ? { cut: between } : tooRough('Slates cannot listen to it')
    const read = await this.levels(from, to), at = (i: number): number => read.from + (i + 0.5) / read.rate
    const { voice, room, silent } = roomUnder(read.levels, read.levels.map((_, i) => this.words.some((w) => at(i) >= w.start && at(i) < w.end)))
    const doubt = (why: string): Pause => (enough ? { doubt: { index: after, confirm: { startSec: hundredth(between.startSec), endSec: hundredth(between.endSec) }, after: a.text, before: b.text, why } } : tooRough(why))
    if (!silent) return doubt(`the room is only ${Math.round(voice - room)} dB under the voice, too near to tell a soft word from silence`)
    let best = { at: 0, length: 0 }, run = 0
    silent.forEach((quiet, i) => { run = quiet && at(i) > from && at(i) < to ? run + 1 : 0; if (run > best.length) best = { at: i + 1 - run, length: run } })
    const start = Math.max(from, read.from + best.at / read.rate), end = Math.min(to, read.from + (best.at + best.length) / read.rate)
    // Quiet all through but for the reading at each end: short, and nothing heard in it.
    if (end - start < 2 * CUT_AIR_SEC + LEAST_CUT_SEC) return to - from - (end - start) <= 2 / read.rate + 0.001 ? tooShort : doubt('something can be heard in it, a soft word ending, a breath, a noise or a word the transcript missed')
    return { cut: { startSec: start + CUT_AIR_SEC, endSec: end - CUT_AIR_SEC } }
  }

  /**
   * Every pause asked for, a few readings at a time: what to cut, which doubtful ones the person agreed to, which wait for
   * them, and what has nothing to lose. A yes covers the stretches it repeats and no others.
   */
  async sort(after: readonly number[], yes: readonly Stretch[]): Promise<{ cut: Stretch[]; agreed: Doubt[]; doubts: Doubt[]; nothing: string[] }> {
    const out: Pause[] = []
    for (let i = 0; i < after.length; i += 4) out.push(...(await Promise.all(after.slice(i, i + 4).map((n) => this.pause(n)))))
    const all = out.flatMap((p) => ('doubt' in p ? [p.doubt] : [])), near = (a: number, b: number): boolean => Math.abs(a - b) < 0.005
    const isAgreed = (d: Doubt): boolean => yes.some((y) => near(y.startSec, d.confirm.startSec) && near(y.endSec, d.confirm.endSec)), agreed = all.filter(isAgreed)
    return {
      cut: [...out.flatMap((p) => ('cut' in p ? [p.cut] : [])), ...agreed.map((d) => d.confirm)],
      agreed, doubts: all.filter((d) => !isAgreed(d)), nothing: out.flatMap((p) => ('nothing' in p ? [p.nothing] : [])),
    }
  }
}

const doubtful = (d: Doubt): string => `the pause after “${d.after}”, ${sec(d.confirm.startSec)} to ${sec(d.confirm.endSec)} in the file: ${d.why}`
/** The doubtful pauses the person's yes took out. */
export const agreedPauses = (agreed: readonly Doubt[]): string => `Cut on the person's yes, though in doubt: ${agreed.map(doubtful).join('; ')}.`
/** What to do about the pauses left for the person. */
export function doubtfulPauses(doubts: readonly Doubt[], rough: boolean): string {
  const one = doubts.length === 1
  return `${one ? 'One pause waits' : `${doubts.length} pauses wait`} for the person: ${doubts.map(doubtful).join('; ')}. ` +
    (rough ? `The word times of this file are rough, up to about a quarter second off, so tell them a word beside ${one ? 'it' : 'one'} could lose its edge; ${ROUGH_AIR_SEC} s is left either side, and transcribing again gives exact times (slates_transcribe_asset with force: true, free). ` : '') +
    `Tell them these times and ask whether to cut ${one ? 'it' : 'them'}. When they say yes, send ${one ? 'that pause' : 'those pauses'} again with confirmPauses: ${JSON.stringify(doubts.map((d) => d.confirm))}, leaving out any they did not agree to.`
}

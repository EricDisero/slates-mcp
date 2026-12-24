import { endSec, isRetimed, nameOf, placesOf, rateOf, soundIsOff, spanSec, Speech, spokenWords, startSec, type CutTimeline, type Desktop, type TimelineClip, type TimelineTrack, type Word } from './speech.js'

// The speech check of a cut: every clip edge inside a spoken word or an unfinished sentence, and every place two
// voices talk at once, by the stored word times. A warning beside the answer, never a refusal: a person may want it
// (Eric, 2026-12-24: a tutorial went out with dialogue cut mid-word and narration laid over people talking).

/** Air a cut leaves beside a word: a quiet ending outlasts where its word seems to stop. */
export const CUT_AIR_SEC = 0.15
/** A clip this far down is a bed under the voice, not a second voice. */
const BED_GAIN = 0.1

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
}

interface Voice { clip: TimelineClip; name: string; start: number; end: number; from: number; to: number; words: Word[]; rough: boolean; gain: number; laneId: string }

const sec = (n: number): string => `${Math.round(n * 100) / 100} s`
const quote = (words: readonly Word[]): string => `“${words.map((w) => w.text).join(' ')}”`
const endsSentence = (w: Word): boolean => /[.!?…]["”’')\]]*$/.test(w.text)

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
      // One take on two lanes in step is one voice (a camera and its recorder).
      if (a.v === b.v || end - start < 0.15 || (a.v.clip.assetId === b.v.clip.assetId && near(a.v.start - a.v.from, b.v.start - b.v.from, 0.1))) continue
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
 * Every join of the cut in the order it is heard, whichever lanes the voices are on: where one clip's talking hands
 * over to another's, with the words either side. A word cut in half is shown with '…' at the cut.
 */
export function speechJoins(voices: readonly Voice[]): SpeechJoin[] {
  type Phrase = { v: Voice; words: Word[]; from: number; to: number; start: number; end: number }
  const phrases = voices.filter((v) => v.gain > BED_GAIN).flatMap((v) => {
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
  const voices: Voice[] = [], unheard = new Set<string>(), unreadClips = new Set<TimelineClip>(), changed: SpeechFinding[] = []
  const one = async ({ clip, track }: { clip: TimelineClip; track: TimelineTrack }): Promise<void> => {
    const [asset, stored] = await Promise.all([speech.asset(clip.assetId!), speech.words(clip.assetId!)])
    const name = nameOf(asset, clip.assetId)
    if (!stored) { if (!/(?:^|-)sfx(?:-|$)/i.test(asset?.model ?? '') && !asset?.settings?.stockSfxId) { unheard.add(name); unreadClips.add(clip) } return }
    const { from, to } = spanSec(clip)
    if (!spokenWords(stored.words).some((w) => w.end > from && w.start < to)) return
    const start = startSec(clip, fps), end = endSec(clip, fps)
    if (isRetimed(clip, fps)) {
      const rate = rateOf(clip, fps)
      // A song is let change speed; anything else with words is not.
      if (!(asset?.type === 'audio' && (await speech.isSong(clip.assetId!, timeline.projectId)))) {
        changed.push({ kind: 'changed-speed', clipIds: [clip.id], atSec: start, words: '', text: `${name} at ${sec(start)} is a voice playing ${rate === 'ramp' ? 'on a speed ramp' : `at ${Math.round(rate * 100)}% speed`}. Set it back to 1 (slates_update_clip speed: 1) unless the person set it by hand.` })
      }
      return
    }
    if (clip.reversed) return
    // A video clip's split edit lets its own sound start earlier or run later than its picture.
    const lead = track.type === 'video' ? Math.min(0, clip.audioOffsetFrames ?? 0) / fps : 0
    const tail = track.type === 'video' ? Math.max(0, clip.audioOffsetFrames ?? 0) / fps : 0
    voices.push({ clip, name, start: start + lead, end: end + tail, from: from + lead, to: to + tail, words: stored.words, rough: stored.rough, gain: (clip.volume ?? 1) * (track.volume ?? 1), laneId: track.id })
  }
  for (let i = 0; i < heard.length; i += 8) await Promise.all(heard.slice(i, i + 8).map(one))
  // A song's words are not dialogue, and every cut on the beat lands in one.
  const songs = new Set<string>()
  await Promise.all([...new Set(voices.map((v) => v.clip.assetId!))].map(async (id) => {
    if ((await speech.asset(id))?.type === 'audio' && (await speech.isSong(id, timeline.projectId))) songs.add(id)
  }))
  const talking = voices.filter((v) => !songs.has(v.clip.assetId!))
  const findings = [...changed, ...speechFindings(talking)]
    .filter((f) => !only || f.clipIds.some((id) => only.has(id))).sort((a, b) => a.atSec - b.atSec)
  const joins = speechJoins(talking).filter((j) => !only || j.clipIds.some((id) => id !== null && only.has(id)))
  // Every edge of a clip nobody has transcribed, beside whatever sounds next to it on its lane.
  const unread = only ? [] : timeline.tracks.flatMap((track) => {
    const lane = heard.filter((h) => h.track === track).map((h) => h.clip).sort((a, b) => a.startFrame - b.startFrame)
    return [null, ...lane].flatMap((a, i): SpeechJoin[] => {
      const b = lane[i] ?? null
      if (!(a && unreadClips.has(a)) && !(b && unreadClips.has(b))) return []
      const out = a && endSec(a, fps), next = b && startSec(b, fps)
      if (a && b && a.assetId === b.assetId && Math.abs(next! - out!) <= 0.06 && Math.abs(spanSec(b).from - spanSec(a).to) <= 0.06) return []
      return [{ atSec: next ?? out ?? 0, clipIds: [a?.id ?? null, b?.id ?? null], before: '', after: '', gapMs: null, edges: [out, next] }]
    })
  }).sort((a, b) => a.atSec - b.atSec)
  return { findings, joins, notTranscribed: only ? [] : [...unheard], unread }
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
  const { findings, joins, notTranscribed } = check, parts: string[] = []
  const lines = findings.slice(0, MOST_LINES).map((f) => `- ${f.text}`)
  if (findings.length > MOST_LINES) lines.push(`- and ${findings.length - MOST_LINES} more.`)
  if (notTranscribed.length) lines.push(`- Not checked, because nobody has transcribed them: ${notTranscribed.slice(0, 12).join(', ')}${notTranscribed.length > 12 ? ` and ${notTranscribed.length - 12} more` : ''}. slates_transcribe_asset is free.`)
  if (lines.length) parts.push(`Speech check${findings.length ? ` (${findings.length} to fix or to tell the person about; nothing is held back)` : ''}:\n${lines.join('\n')}`)
  if (joins.length) {
    parts.push(`Speech joins, the words either side and the gap. Read each as a listener would: does the thought carry on? These are word times, not the sound itself.\n${joins.slice(0, MOST_JOINS).map(joinLine).join('\n')}` +
      (joins.length > MOST_JOINS ? `\n- and ${joins.length - MOST_JOINS} more, after ${sec(joins[MOST_JOINS - 1].atSec)}.` : ''))
  }
  return parts.join('\n')
}

/** The check for a cut named by its ids; null when the desktop cannot say. It never fails the call it rides on. */
export async function speechOf(desktop: Desktop, where: { projectId?: string; timelineId?: string }, only?: readonly string[]): Promise<SpeechCheck | null> {
  try {
    if (!(await desktop.hasCapability('transcripts'))) return null
    let { projectId } = where
    if (!projectId) {
      const { timelines = [] } = await desktop.get<{ timelines?: CutTimeline[] }>('/agent/timelines', {})
      projectId = timelines[0]?.projectId
      if (!projectId) return null
    }
    const { timeline } = await desktop.get<{ timeline?: CutTimeline }>('/agent/timeline', { projectId, timelineId: where.timelineId })
    return timeline?.tracks ? await checkSpeech(desktop, { projectId, ...timeline }, only && new Set(only)) : null
  } catch {
    return null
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
type Levels = { rmsDbSeries?: number[]; binsPerSec?: number }
/** The level under which a take is silent: well under its own speech and near its own room, never a fixed one, which eats soft consonants. A room too loud to tell from a soft ending has no silence to cut. */
export function quietUnder(series: readonly number[]): number {
  const sorted = [...series].sort((a, b) => a - b), share = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? -120
  const speech = share(0.9), room = share(0.05)
  return Math.min(speech - 28, Math.max(room + 9, -60))
}

/**
 * What may be cut from the pause after a word: the middle of its longest stretch that is quiet all through, with
 * `CUT_AIR_SEC` of that quiet left either side. Word times alone are not proof: a recognizer misses words, and a soft
 * ending outlasts its word (Eric's tutorial, 2026-12-24). A string says why nothing may go.
 */
export async function middleOfPause(desktop: Desktop, assetId: string, words: readonly Word[], after: number): Promise<{ startSec: number; endSec: number } | string> {
  const a = words[after], b = words[after + 1]
  if (!a || !b) return `there is no pause after word ${after}`
  const name = `the pause after “${a.text}”`
  let from = a.end, to = b.start
  if (to - from <= 2 * CUT_AIR_SEC) return `${name} is too short to lose anything and keep ${CUT_AIR_SEC * 1000} ms either side`
  if (await desktop.hasCapability('editor-superpowers')) {
    const measure = (more: object): Promise<Levels> => desktop.post<Levels>('/agent/timeline/audio-analysis', { assetId, ...more })
    const [whole, gap] = await Promise.all([measure({ binsPerSec: 20 }), measure({ fromSec: from, toSec: to, binsPerSec: 50 })])
    const bins = gap.rmsDbSeries ?? [], rate = gap.binsPerSec || 50, limit = quietUnder(whole.rmsDbSeries ?? [])
    let best = { at: 0, length: 0 }, run = 0
    bins.forEach((db, i) => { run = db <= limit ? run + 1 : 0; if (run > best.length) best = { at: i + 1 - run, length: run } })
    const start = from + best.at / rate
    to = Math.min(to, start + best.length / rate)
    from = start
    if (to - from <= 2 * CUT_AIR_SEC) return `something can be heard in ${name}, a soft word ending, a breath or a word the transcript missed: listen to it`
  }
  return { startSec: from + CUT_AIR_SEC, endSec: to - CUT_AIR_SEC }
}

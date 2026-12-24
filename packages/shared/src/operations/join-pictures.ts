import type { SpeechCheck, SpeechJoin } from './speech-cuts.js'
import type { Desktop } from './speech.js'

// The sound at a cut's speech joins as pictures, drawn by the app on the person's own computer (slate
// src/main/editor/joinPictures.ts): not every agent can hear, and every one can look (Eric, 2026-12-24). Which joins,
// and in what order, is decided here from the speech check; where each sound plays is the app's.

/** How many come along with a review or an export, and how many a call that asks for them gets: a picture is some 150 KB. */
export const JOINS_SENT_ALONG = 4, JOINS_ASKED_FOR = 8

/** The joins in the order to look at them: what the check found, then the tightest, then the cuts nobody has transcribed. */
export function doubtfulFirst(check: SpeechCheck): Array<{ join: SpeechJoin; label: string }> {
  const at = (t: number, edge: number | null): boolean => edge !== null && Math.abs(t - edge) < 0.02
  const doubted = (j: SpeechJoin): boolean => check.findings.some((f) => f.kind === 'two-voices'
    ? j.clipIds.every((id) => id !== null && f.clipIds.includes(id))
    : j.clipIds.some((id, side) => id !== null && f.clipIds.includes(id) && (f.kind === 'changed-speed' || at(f.atSec, j.edges[side]))))
  // Where a voice stops beside a clip nobody has transcribed, the two are one cut: drawn once, with both sides.
  const unread = [...check.unread]
  const whole = (j: SpeechJoin): SpeechJoin => {
    const side = j.clipIds.indexOf(null)
    const at = side < 0 ? -1 : unread.findIndex((u) => u.clipIds[1 - side] !== null && u.clipIds[1 - side] === j.clipIds[1 - side])
    if (at < 0) return j
    const [cut] = unread.splice(at, 1)
    return { ...j, clipIds: cut.clipIds, edges: cut.edges }
  }
  const read = check.joins.map((join, i) => ({ join: whole(join), label: `Join ${i + 1}`, doubt: doubted(join) }))
    .sort((a, b) => Number(b.doubt) - Number(a.doubt) || (a.join.gapMs ?? 1e9) - (b.join.gapMs ?? 1e9))
  return [...read, ...unread.map((join, i) => ({ join, label: `Cut ${i + 1} with no words` }))]
}

const HOW = 'In each, FINISHED is the cut as it plays and UNCUT is the file it came from, running on past the cut (the blue line). ' +
  'Sound just past the line in UNCUT that is gone in FINISHED was cut off. Look at every one before you call it good, and say so if you have only looked and not listened.'

/** The pictures from the `from`th join on, with what to say about them. It never fails the call it rides on. */
export async function joinPictures(
  desktop: Desktop, check: SpeechCheck | null, from: number, most: number,
): Promise<{ text: string; images: Array<{ data: string; mimeType: string }> }> {
  const none = (text: string) => ({ text, images: [] })
  const asked = most === JOINS_ASKED_FOR, all = check ? doubtfulFirst(check) : []
  // With a review or an export, only a cut that is known to have talking in it: silent pictures are nobody's to look at.
  if (!asked && !check?.joins.length) return none('')
  if (check?.failed) return none('')
  if (!all.length) return none('No speech joins to draw on this timeline.')
  if (!(await desktop.hasCapability('join-pictures'))) {
    return none('This version of Slates cannot draw the sound at the joins; a newer one can (Settings → About → Check for updates). Go by the words and gaps above, and say that nobody has looked at or heard the joins.')
  }
  const now = all.slice(from - 1, from - 1 + most)
  if (!now.length) return none(`There are ${all.length} joins; joinPictures starts at one of them.`)
  try {
    const drawn = await desktop.post<{ pictures: Array<{ join: number; data: string; mimeType: string }>; notDrawn?: Array<{ join: number; reason: string }> }>('/agent/timeline/join-pictures', {
      ...check!.where,
      joins: now.map(({ join: { atSec, clipIds, before, after, gapMs }, label }) => ({ label, atSec, clipIds, before, after, gapMs })),
    }, undefined, 180_000)
    const next = from + now.length, left = all.length - next + 1
    return {
      images: drawn.pictures.map(({ data, mimeType }) => ({ data, mimeType })),
      text: [
        drawn.pictures.length && `Pictures of the sound at the joins, the doubtful first, in order: ${drawn.pictures.map((p) => now[p.join].label).join(', ')}. ${HOW}`,
        drawn.notDrawn?.length && `Not drawn: ${drawn.notDrawn.map((n) => `${now[n.join].label} (${n.reason})`).join('; ')}.`,
        left > 0 && `${left} more: slates_get_timeline with joinPictures: ${next}.`,
      ].filter(Boolean).join(' '),
    }
  } catch (error) {
    return none(`The joins could not be drawn (${(error instanceof Error ? error.message : String(error)).split('\n')[0]}). Nobody has looked at or heard them.`)
  }
}

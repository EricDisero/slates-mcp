/**
 * What a tool's text says that its data does not.
 *
 * Claude Code shows the model `structuredContent` alone when a result has it, so a line an op puts only in its text
 * ("look at it before you report", the note on a list of shots all one size) was never read there. The server sends
 * the difference as `tool_note`: the text without the data's own JSON and without the long strings the data already
 * carries (a guide, a craft card), so nothing is paid for twice. One inside a sentence (a file's path) stays: cut out,
 * an export answered "It writes , and a long cut takes minutes". A long one there (a prompt) is named by its first words:
 * whole, it pushed the lines after it past the cap, and an agent was not told its model had been swapped.
 */
import { truncateText } from '@slatesvideo/shared'

const MAX_CHARS = 1500
const LONG_STRING = 80
/** The longest a string inside a sentence stays whole, and how much of a longer one names it. */
const WHOLE_IN_SENTENCE = 300
const FIRST_WORDS = 40
/** Past this, sentences keep only the paths and addresses in them whole. */
const WORDY = 600
const ADDRESS = /^(?:[a-z]:[\\/]|[\\/]|https?:|file:)/i

function longStrings(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') {
    if (value.length >= LONG_STRING) found.push(value)
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) longStrings(child, found)
  }
  return found
}

/** `text` without `s` wherever it is a block of its own (several lines long, or alone on its line). Inside a sentence it stays, or is shortened. */
function without(text: string, s: string, whole: boolean): string {
  let out = '', from = 0
  for (let at = text.indexOf(s); at >= 0; at = text.indexOf(s, from)) {
    const end = at + s.length
    const alone = (at === 0 || text[at - 1] === '\n') && (end === text.length || text[end] === '\n')
    out += text.slice(from, at) + (alone || s.includes('\n') ? '' : whole ? s : `${truncateText(s, FIRST_WORDS).trimEnd()}…`)
    from = end
  }
  return out + text.slice(from)
}

export function toolNote(text: string, data: object): string | null {
  const said = text.replace(JSON.stringify(data), () => '')
  // The longest first: a short string can sit inside a long one, and would break it before it is matched.
  const strings = [...new Set(longStrings(data))].sort((a, b) => b.length - a.length)
  // A heading left with nothing under it, and the gaps the cuts made.
  const cutTo = (whole: (s: string) => boolean): string => strings.reduce((rest, s) => without(rest, s, whole(s)), said).replace(/^---.*---$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
  let rest = cutTo((s) => s.length <= WHOLE_IN_SENTENCE)
  if (rest.length > WORDY) rest = cutTo((s) => s.length <= WHOLE_IN_SENTENCE && ADDRESS.test(s))
  if (!rest) return null
  if (rest.length <= MAX_CHARS) return rest
  // The end says what to do next: a long list loses its middle.
  const head = rest.lastIndexOf('\n', MAX_CHARS * 0.7), tail = rest.indexOf('\n', rest.length - MAX_CHARS * 0.3)
  return `${truncateText(rest, head > 0 ? head : MAX_CHARS * 0.7).trimEnd()}\n…${tail > 0 ? rest.slice(tail) : ''}`
}

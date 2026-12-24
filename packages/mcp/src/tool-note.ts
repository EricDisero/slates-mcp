/**
 * What a tool's text says that its data does not.
 *
 * Claude Code shows the model `structuredContent` alone when a result has it, so a line an op puts only in its text
 * ("look at it before you report", the note on a list of shots all one size) was never read there. The server sends
 * the difference as `tool_note`: the text without the data's own JSON and without the long strings the data already
 * carries (a guide, a craft card), so nothing is paid for twice.
 */
const MAX_CHARS = 1500
const LONG_STRING = 80

function longStrings(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') {
    if (value.length >= LONG_STRING) found.push(value)
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) longStrings(child, found)
  }
  return found
}

export function toolNote(text: string, data: object): string | null {
  let rest = text.replace(JSON.stringify(data), () => '')
  // The longest first: a short string can sit inside a long one, and would break it before it is matched.
  for (const s of longStrings(data).sort((a, b) => b.length - a.length)) rest = rest.replace(s, () => '')
  // A heading left with nothing under it, and the gaps the cuts made.
  rest = rest.replace(/^---.*---$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
  if (!rest) return null
  if (rest.length <= MAX_CHARS) return rest
  const cut = rest.lastIndexOf('\n', MAX_CHARS)
  return `${rest.slice(0, cut > 0 ? cut : MAX_CHARS).trimEnd()}\n…`
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Keep a prefix within a UTF-16 length budget, ending on a whole character. */
export function truncateText(text: string, limit: number): string {
  if (text.length <= limit) return text
  const edge = graphemes.segment(text).containing(limit)
  return text.slice(0, edge?.index ?? 0)
}

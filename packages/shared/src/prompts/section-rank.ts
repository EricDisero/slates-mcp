/**
 * WHICH SECTION ANSWERS A QUESTION: the one scorer, for the app manual (manual/index.ts) and for every guide
 * (guide-retrieval.ts). It weighs a word by how rare it is across the sections (IDF), so "export" outranks
 * "video", and heading words four times body words: headings carry the words people type.
 */

export interface RankedSection {
  heading: string
  /** The heading a section sits under, for context in the answer and in scoring. */
  parent: string | null
  body: string
  words: Map<string, number>
  /** Heading words with their counts: a heading that names a thing three times is about it. */
  headingWords: Map<string, number>
  /** Adjacent heading words ("new project"), so a question's phrasing counts, not only its words. */
  headingPairs: Set<string>
  parentWords: Set<string>
}

const STOP = new Set(
  // Question words and filler: "that has no video yet" should not steer toward a heading that says "yet".
  'a an and are as at be by can could do does don doesn for from get got had has have how i in into is isn it its just ll me my of on or re s should t than that the then there this to ve what when where which while who why will with won would you your'.split(' ')
)

/**
 * One form per word, so the question's word meets the manual's: "saved", "saves" and "save" are one, as
 * are "running" and "run", "categories" and "category". A light stemmer, not Porter: plural, then -ing or
 * -ed, then a doubled final consonant, then a final e. Both sides go through it, so a crude root is fine.
 */
function stem(word: string): string {
  let w = word
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1)
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3)
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2)
  const last = w[w.length - 1]
  if (w.length > 3 && last === w[w.length - 2] && !'lsz'.includes(last) && !/[aeiou0-9]/.test(last)) w = w.slice(0, -1)
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1)
  return w
}

/** Lowercase, split, drop stop words, stem. */
function terms(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w)).map(stem)
}

const pairs = (list: string[]): Set<string> => new Set(list.slice(1).map((w, i) => `${list[i]} ${w}`))

const counts = (list: string[]): Map<string, number> => {
  const m = new Map<string, number>()
  for (const w of list) m.set(w, (m.get(w) ?? 0) + 1)
  return m
}

/** A section with its words counted. Count once and keep it where the text does not change. */
export function rankedSection(heading: string, body: string, parent: string | null = null): RankedSection {
  return {
    heading,
    parent,
    body,
    words: counts(terms(body)),
    headingWords: counts(terms(heading)),
    headingPairs: pairs(terms(heading)),
    parentWords: new Set(terms(parent ?? '')),
  }
}

function score(s: RankedSection, qTerms: string[], idf: Map<string, number>, phrase: string): number {
  let n = 0
  for (const t of new Set(qTerms)) {
    const w = idf.get(t) ?? 0
    if (!w) continue
    // A heading word counts 4, a second mention of it 2 more; the surface's words 1; the body up to 1.5.
    const h = s.headingWords.get(t) ?? 0
    n += w * ((h ? 4 : 0) + (h > 1 ? 2 : 0) + (s.parentWords.has(t) ? 1 : 0) + Math.min(s.words.get(t) ?? 0, 3) * 0.5)
  }
  // Two question words side by side in the heading ("new project", "video from a picture") are the
  // phrasing the heading was written for.
  for (let i = 1; i < qTerms.length; i++) {
    if (s.headingPairs.has(`${qTerms[i - 1]} ${qTerms[i]}`)) n += 2 * ((idf.get(qTerms[i - 1]) ?? 0) + (idf.get(qTerms[i]) ?? 0))
  }
  if (phrase.length > 3) {
    if (s.heading.toLowerCase().includes(phrase)) n += 6
    else if (s.body.toLowerCase().includes(phrase)) n += 2
  }
  return n
}

/** The sections that share a word with the query, best first; a tie goes to the shorter, then the earlier. */
export function rankSections<T extends RankedSection>(all: readonly T[], query: string): Array<{ s: T; score: number }> {
  const q = query.trim().toLowerCase()
  const qTerms = terms(q)
  const df = new Map<string, number>()
  for (const t of new Set(qTerms)) df.set(t, all.filter((s) => s.words.has(t) || s.headingWords.has(t)).length)
  const idf = new Map([...df].map(([t, d]) => [t, d ? Math.log(1 + all.length / d) : 0]))
  return all
    .map((s, index) => ({ s, index, score: score(s, qTerms, idf, q) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.s.body.length - b.s.body.length || a.index - b.index)
}

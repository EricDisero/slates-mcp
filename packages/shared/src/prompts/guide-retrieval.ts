import { craftCardOf } from './craft-cards.js'
import { truncateText } from '../truncate-text.js'
import { BRAIN_ROUTER, OVERLAY_LEAD, OVERLAY_SHARED_LEAD, PLAYBOOKS, operativeSummary, splitOverlay } from './brain.js'
import { rankSections, rankedSection } from './section-rank.js'

export type GuideDepth = 'card' | 'summary' | 'index' | 'section' | 'full'

const INJECT_BLOCK_RE = /<!--\s*@inject:([a-z0-9-]+)\s*-->([\s\S]*?)<!--\s*@end(?::\1)?\s*-->/g
const COMMENT_RE = /<!--[\s\S]*?-->/g

/**
 * Resolve `@inject:<name>` partial blocks for a session: on the first delivery the partial body is sent whole and
 * recorded in `pending`; on any repeat delivery in the same session it collapses to a one-line recovery pointer.
 * Callers pass a temporary `pending` copy and commit it back to `partialsDelivered` only after deciding to return
 * the body (never on a rejected section). When `pending` is absent (standalone read, section query, or repeat full
 * read), every block is delivered whole for 100% self-containment and post-compaction recovery.
 */
function resolvePartials(text: string, pending?: Set<string>): string {
  const deduped = pending
    ? text.replace(INJECT_BLOCK_RE, (_match, name: string, body: string) => {
      if (pending.has(name)) return `[Already delivered above: ${name} — re-read this guide or query this section to load in full]`
      pending.add(name)
      return body.trim()
    })
    : text
  return deduped.replace(COMMENT_RE, '').replace(/\n{3,}/g, '\n\n')
}

function commitPartials(target: Set<string> | undefined, pending: Set<string> | undefined): void {
  if (!target || !pending) return
  for (const name of pending) target.add(name)
}

/** Parse headings while optionally preserving `@inject:` / `@end:` markers for session partial deduplication. */
function parseSections(content: string, keepInjects: boolean): Array<{ title: string; body: string }> {
  const stripped = keepInjects
    ? content.replace(/<!--(?!\s*@(?:inject|end)\b)[\s\S]*?-->/g, '')
    : content.replace(COMMENT_RE, '')
  const clean = stripped.trimStart().replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
  const sections: Array<{ title: string; body: string }> = []
  let current = { title: 'Overview', body: '' }
  let fenced = false
  for (const line of clean.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fenced = !fenced
    if (!fenced && /^#{1,3} /.test(line)) {
      if (current.body.trim()) sections.push(current)
      current = { title: line.replace(/^#+ /, ''), body: line }
    } else current.body += '\n' + line
  }
  if (current.body.trim()) sections.push(current)
  return sections
}

/** Parse headings outside code fences; maintainer comments never reach agents. */
export function guideSections(content: string): Array<{ title: string; body: string }> {
  return parseSections(content, false)
}

/** What a file leads with: a model guide's craft card, else its operative summary, else the top of its first section. */
function leadOf(skill: string, content: string, pending?: Set<string>): string {
  const raw = craftCardOf(skill, content) ?? operativeSummary(content) ?? truncateText(guideSections(content)[0]?.body.trim() ?? 'No overview available.', 1600)
  return resolvePartials(raw, pending).trim()
}

/**
 * The depth a request is served at. The router, the index of the brain, and every playbook, whose steps the
 * Director card says to follow (a summary of steps is not the steps), are served whole at the default depth;
 * rules and model guides stay at their card. `summary` always stays `summary` (for linked cross-playbook reads).
 */
export function servedDepth(skill: string, depth: GuideDepth, query?: string): GuideDepth {
  return (skill === BRAIN_ROUTER || PLAYBOOKS.has(skill)) && depth === 'card' && !query?.trim() ? 'full' : depth
}

/** Bounded retrieval. A missing card never silently expands to the full guide. */
export function retrieveGuide(
  skill: string,
  content: string,
  requested: GuideDepth,
  query?: string,
  partialsDelivered?: Set<string>,
): string {
  const depth = servedDepth(skill, requested, query)
  // Section queries ALWAYS bypass partial dedup so compacted sessions or focused lookups get the self-contained
  // block whole (and rejected >6,000-char sections can never pollute `partialsDelivered`).
  const activePartials = query?.trim() ? undefined : partialsDelivered
  const overlay = splitOverlay(content)
  if (overlay) {
    // Their file over a shared guide: their summary or card, then the shared one; a deeper read takes both bodies.
    if (depth === 'full') return retrieveOne(skill, content, depth, undefined, activePartials)
    if (depth === 'index' || query?.trim()) return `${OVERLAY_LEAD}\n\n${retrieveOne(skill, content, depth, query, activePartials)}`
    const pending = activePartials ? new Set(activePartials) : undefined
    const index = guideSections(content).map((s) => `- ${s.title}`).join('\n')
    const out = `${OVERLAY_LEAD}\n\n${leadOf(skill, overlay.theirs, pending)}\n\n${OVERLAY_SHARED_LEAD}\n\n${leadOf(skill, overlay.shared, pending)}\n\nSections (request with query, or depth "full"):\n${index}`
    commitPartials(activePartials, pending)
    return out
  }
  return retrieveOne(skill, content, depth, query, activePartials)
}

/** A code block this long is a whole page to paste (a layer's composition), not an example to read. */
const LONG_CODE_CHARS = 10_000

/** A section's body with each long code block replaced by how to ask for it: the page is most of the guide, and only building from it needs it. */
function withoutLongCode(section: { title: string; body: string }): string {
  return section.body.trim().replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, (code) =>
    code.length < LONG_CODE_CHARS ? code : `The code is ${code.length.toLocaleString('en-US')} characters long, so it is left out here. When you build from it, ask for this guide again with query "${section.title}".`)
}

function retrieveOne(
  skill: string,
  content: string,
  depth: GuideDepth,
  query?: string,
  partialsDelivered?: Set<string>,
): string {
  const effectivePartials = query?.trim() ? undefined : partialsDelivered
  const pending = effectivePartials ? new Set(effectivePartials) : undefined
  const rawSections = parseSections(content, Boolean(pending))
  const sections = pending ? rawSections.map((s) => ({ title: s.title, body: s.body.replace(COMMENT_RE, '') })) : rawSections
  const index = sections.map((s) => `- ${s.title}`).join('\n')
  // Stripped maintainer comments leave runs of blank lines behind.
  if (depth === 'full') {
    const out = rawSections
      .map((section) => resolvePartials(withoutLongCode(section), pending).trim())
      .join('\n\n')
      .replace(/\n{3,}/g, '\n\n')
    commitPartials(effectivePartials, pending)
    return out
  }
  if (depth === 'index') return index
  if (depth === 'summary' && !query?.trim()) {
    const out = `${leadOf(skill, content, pending)}\n\nSections (request with query, or depth "full"):\n${index}`
    commitPartials(effectivePartials, pending)
    return out
  }
  if (query?.trim()) {
    const q = query.trim().toLowerCase()
    // Exact technique IDs return one complete row with its source heading.
    for (const s of sections) {
      const row = s.body.split('\n').find((line) => line.toLowerCase().startsWith(`| \`${q}\` |`))
      if (row) return `${s.title}\n\n| Technique | Evidence | What it does | Reach for · skip | Say |\n|---|---|---|---|---|\n${row}`
    }
    const namedIndex = sections.findIndex((s) => s.title.toLowerCase() === q)
    const named = namedIndex >= 0 ? sections[namedIndex] : undefined
    const rawNamed = namedIndex >= 0 ? rawSections[namedIndex] : undefined
    // Asked for by its heading, a section comes with its long code: the one place that is served.
    if (named && rawNamed && withoutLongCode(named) !== named.body.trim()) {
      const out = resolvePartials(rawNamed.body.trim(), pending).trim()
      commitPartials(effectivePartials, pending)
      return out
    }
    const ranked = named
      ? { heading: named.title, body: withoutLongCode(named), rawBody: withoutLongCode(rawNamed!) }
      : (() => {
        const hit = rankSections(sections.map((s, i) => ({ ...rankedSection(s.title, withoutLongCode(s)), i })), q)[0]?.s
        return hit ? { heading: hit.heading, body: hit.body, rawBody: withoutLongCode(rawSections[hit.i]) } : undefined
      })()
    if (!ranked) return `No section matches "${query}". Available sections:\n${index}`
    const delivered = resolvePartials(ranked.rawBody, pending).trim()
    if (delivered.length <= 6000) {
      commitPartials(effectivePartials, pending)
      return delivered
    }
    // Never cut a table row or a worked prompt mid-sentence, and never commit `pending` on rejection.
    return `Section "${ranked.heading}" is too large for a selective response. Use a technique ID or depth "full".\n${index}`
  }
  // A model guide's summary is its craft card; every other file leads with an operative summary.
  const out = `${leadOf(skill, content, pending)}\n\nSections (request with query, or depth "full"):\n${index}`
  commitPartials(effectivePartials, pending)
  return out
}

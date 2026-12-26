import { craftCardOf } from './craft-cards.js'
import { truncateText } from '../truncate-text.js'
import { BRAIN_ROUTER, OVERLAY_LEAD, OVERLAY_SHARED_LEAD, PLAYBOOKS, operativeSummary, splitOverlay } from './brain.js'
import { rankSections, rankedSection } from './section-rank.js'

export type GuideDepth = 'card' | 'index' | 'section' | 'full'

/** Parse headings outside code fences; maintainer comments never reach agents. */
export function guideSections(content: string): Array<{ title: string; body: string }> {
  const clean = content.replace(/<!--[\s\S]*?-->/g, '').trimStart().replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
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

/** What a file leads with: a model guide's craft card, else its operative summary, else the top of its first section. */
function leadOf(skill: string, content: string): string {
  return craftCardOf(skill, content) ?? operativeSummary(content) ?? truncateText(guideSections(content)[0]?.body.trim() ?? 'No overview available.', 1600)
}

/**
 * The depth a request is served at. The router, the index of the brain, and every playbook, whose steps the
 * Director card says to follow (a summary of steps is not the steps), are served whole at the default depth;
 * rules and model guides stay at their card.
 */
export function servedDepth(skill: string, depth: GuideDepth, query?: string): GuideDepth {
  return (skill === BRAIN_ROUTER || PLAYBOOKS.has(skill)) && depth === 'card' && !query?.trim() ? 'full' : depth
}

/** Bounded retrieval. A missing card never silently expands to the full guide. */
export function retrieveGuide(skill: string, content: string, requested: GuideDepth, query?: string): string {
  const depth = servedDepth(skill, requested, query)
  const overlay = splitOverlay(content)
  if (overlay) {
    // Their file over a shared guide: their summary or card, then the shared one; a deeper read takes both bodies.
    if (depth === 'full') return retrieveOne(skill, content, depth)
    if (depth === 'index' || query?.trim()) return `${OVERLAY_LEAD}\n\n${retrieveOne(skill, content, depth, query)}`
    const index = guideSections(content).map((s) => `- ${s.title}`).join('\n')
    return `${OVERLAY_LEAD}\n\n${leadOf(skill, overlay.theirs)}\n\n${OVERLAY_SHARED_LEAD}\n\n${leadOf(skill, overlay.shared)}\n\nSections (request with query, or depth "full"):\n${index}`
  }
  return retrieveOne(skill, content, depth, query)
}

/** A code block this long is a whole page to paste (a layer's composition), not an example to read. */
const LONG_CODE_CHARS = 10_000

/** A section's body with each long code block replaced by how to ask for it: the page is most of the guide, and only building from it needs it. */
function withoutLongCode(section: { title: string; body: string }): string {
  return section.body.trim().replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, (code) =>
    code.length < LONG_CODE_CHARS ? code : `The code is ${code.length.toLocaleString('en-US')} characters long, so it is left out here. When you build from it, ask for this guide again with query "${section.title}".`)
}

function retrieveOne(skill: string, content: string, depth: GuideDepth, query?: string): string {
  const sections = guideSections(content)
  const index = sections.map((s) => `- ${s.title}`).join('\n')
  // Stripped maintainer comments leave runs of blank lines behind.
  if (depth === 'full') return sections.map(withoutLongCode).join('\n\n').replace(/\n{3,}/g, '\n\n')
  if (depth === 'index') return index
  if (query?.trim()) {
    const q = query.trim().toLowerCase()
    // Exact technique IDs return one complete row with its source heading.
    for (const s of sections) {
      const row = s.body.split('\n').find((line) => line.toLowerCase().startsWith(`| \`${q}\` |`))
      if (row) return `${s.title}\n\n| Technique | Evidence | What it does | Reach for · skip | Say |\n|---|---|---|---|---|\n${row}`
    }
    const named = sections.find((s) => s.title.toLowerCase() === q)
    // Asked for by its heading, a section comes with its long code: the one place that is served.
    if (named && withoutLongCode(named) !== named.body.trim()) return named.body.trim()
    const best = named ? { heading: named.title, body: withoutLongCode(named) } : rankSections(sections.map((s) => rankedSection(s.title, withoutLongCode(s))), q)[0]?.s
    if (!best) return `No section matches "${query}". Available sections:\n${index}`
    if (best.body.length <= 6000) return best.body
    // Never cut a table row or a worked prompt mid-sentence.
    return `Section "${best.heading}" is too large for a selective response. Use a technique ID or depth "full".\n${index}`
  }
  // A model guide's summary is its craft card; every other file leads with an operative summary.
  return `${leadOf(skill, content)}\n\nSections (request with query, or depth "full"):\n${index}`
}

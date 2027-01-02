import { parseSkillMetadata } from '../skills/metadata.js'
import { PLAYBOOKS, ROUTER_BODY, operativeSummary } from './brain.js'
import { guideSections } from './guide-retrieval.js'
import { MODEL_FACTS } from './model-facts.js'
import { RETIRED_SEATS } from './retired-models.js'
import { expandGuideQuery, searchTerms } from './search-terms.js'

export interface GuideCatalogEntry {
  name: string
  description: string
  tier: 'free' | 'paid'
  /** The motion engine's own skills (`skills/hyperframes.ts`), or the user's own My brain (`skills/my-brain.ts`). */
  source?: 'motion' | 'my-brain'
  /** What ranking reads when `description` is a listing summary. */
  searchText?: string
}

export interface DiscoverGuidesOptions {
  /** Include the unshown catalog entries (`rest`). Defaults to true when `limit` is omitted. */
  includeRest?: boolean
  /** Extra guide names (e.g. retired aliases from a bundle) to exclude from search ranking and `rest`. */
  excludeNames?: ReadonlySet<string>
  /** Optional exact model-ID → guide resolver. */
  resolveModelGuide?: (query: string) => string | null
}

/** Legacy tool guide names kept in API bundles for older clients, never ranked in search. */
const LEGACY_TOOL_GUIDE_ALIASES = ['slates-prompting-lip-sync', 'slates-prompting-motion-transfer'] as const

/** Every retired guide alias name (derived from RETIRED_SEATS + legacy tool aliases). */
export const RETIRED_GUIDE_ALIAS_NAMES: ReadonlySet<string> = new Set([
  ...LEGACY_TOOL_GUIDE_ALIASES,
  ...Object.values(RETIRED_SEATS).flatMap((seat) => (seat.oldGuide ? [seat.oldGuide] : [])),
])

/** Live model id → canonical prompting guide (derived from MODEL_FACTS so all 25 resolve exact #1). */
const MODEL_ID_TO_GUIDE: ReadonlyMap<string, string> = new Map(
  MODEL_FACTS.map((fact) => {
    const id = fact.id.toLowerCase()
    if (id === 'eleven-sfx') return [id, 'slates-prompting-elevenlabs']
    if (id === 'inworld-tts-2') return [id, 'slates-prompting-inworld-tts']
    if (id === 'seedance-2.5-edit') return [id, 'slates-prompting-seedance-2-5']
    if (id === 'kling-v4.5') return [id, 'slates-prompting-kling-v4-5']
    if (id === 'nano-banana-3') return [id, 'slates-prompting-nano-banana-3']
    if (id.startsWith('omni-flash')) return [id, 'slates-prompting-omni-flash']
    if (fact.tipsKey) return [id, `slates-prompting-${fact.tipsKey}`]
    return [id, `slates-prompting-${id}`]
  }),
)

/** Plain-language job description for each playbook, read straight from the router (SSOT). */
const PLAYBOOK_ROUTER_JOBS: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>()
  const section = /^## Playbooks[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(ROUTER_BODY)?.[1] ?? ''
  for (const line of section.split(/\r?\n/)) {
    const m = /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/.exec(line)
    if (!m || m[1].startsWith('---') || m[1] === 'Job') continue
    for (const hit of m[2].matchAll(/`(slates-[a-z0-9-]+)`/g)) {
      const prev = map.get(hit[1])
      map.set(hit[1], prev ? `${prev} ${m[1]}` : m[1])
    }
  }
  return map
})()

// Brief filler that matches guides by accident ("30 second", "how much", "what should I put over it").
const GUIDE_FILLER = ['create', 'make', 'use', 'video', 'image', 'need', 'how', 'much', 'turn', 'keep', 'get', 'like', 'just', 'about', 'every', 'second', 'minute',
  'what', 'when', 'where', 'who', 'why', 'which', 'then', 'so', 'but', 'some', 'something', 'thing', 'few', 'one', 'out', 'up', 'into', 'over',
  'had', 'has', 'did', 'doing', 'got', 'put', 'now', 'really', 'again', 'right', 'keeping', 'could', 'would', 'only', 'also', 'many', 'very', 'been', 'other', 'all']
// Keep guide synonyms local to discovery. Section and tool searches use the literal terms.
const JOB_TERMS: Readonly<Record<string, string>> = {
  'slates-direct-response-ad': 'sales conversion offer',
  'slates-ugc-influencer-ad': 'testimonial recommendation review',
  'slates-previs-blocking': 'greybox 3d blocking',
  'slates-ad-variants': 'split test batch export combination',
  'slates-business-promo': 'local store hours',
  'slates-project-organization': 'old archive webcam microphone mic screencast',
  'slates-character-identity': 'appearance',
  'slates-chatgpt-images': 'subscription free',
  'slates-fight-photoreal': 'realistic fight choreography',
  'slates-restyle-from-blocking': 'compare styles clay 3d',
  'slates-cuts': 'join speed ramp smooth slow motion clean audio',
  'slates-captions': 'transcription karaoke srt vtt',
  'slates-cost-discipline': 'cost refund',
  'slates-content-policy': 'rejected blocked moderation',
  'slates-storyboard-from-script': 'board panel breakdown',
  'slates-model-selection': 'choose best',
  'slates-launch-video': 'app product release feature demo',
}
const equivalent = new Map<string, string>()
for (const group of [
  'project workspace', 'find search locate recover retrieve missing lost', 'old earlier previous yesterday ago',
  'consistent consistency continuity recognizable', 'character mascot actor', 'identity likeness',
  'ad advert advertising', 'variant variation combination combo', 'ugc selfie influencer',
  'fight brawl combat duel boxing', 'anime manga', 'photoreal photorealistic realistic',
  'song singing lyric album', 'previs previz greybox graybox blockout',
  'place location', 'hide hidden', 'photo picture still pic', 'model generator',
  'script screenplay', 'voice narrator', 'dialogue conversation', 'silence pause filler',
  'cost quote charge price spend', 'promo promotion promotional',
]) {
  const [key, ...aliases] = group.split(' ')
  for (const alias of aliases) equivalent.set(alias, key)
}
const words = (text: string): string[] => [...new Set(searchTerms(text, GUIDE_FILLER)
  .filter(word => !/^\d{1,2}$/.test(word)).map(word => equivalent.get(word) ?? word))]
// A brief that names an ad: Slates' own guides then rank above every HyperFrames guide (engine plan § 6a).
const AD_WORDS = new Set(words('ad ads advert advertisement advertising commercial ugc campaign'))
// Playbooks answer full jobs; a modest boost lets job briefs surface the right playbook without hard-pinning over rules.
const PLAYBOOK_BOOST = 1.3

// Accept the display label and spaced IDs before tokenization drops version numbers.
const escapeModelName = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const MODEL_NAMES = MODEL_FACTS.map(({ id, label }) => {
  const name = `${escapeModelName(id).replaceAll('-', '[- ]')}|${escapeModelName(label)}`
  return { pattern: new RegExp(`(?<![a-z0-9.-])(?:${name})(?![a-z0-9.-])`, 'i'), guide: MODEL_ID_TO_GUIDE.get(id) }
})

/** Exact live model ID lookup before tokenizing (so version numbers like 2.6, 4.5, 1.2 never get stripped). */
function exactModelGuideOf(query: string, customResolver?: (q: string) => string | null): string | null {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return null
  const direct = MODEL_ID_TO_GUIDE.get(trimmed) ?? customResolver?.(trimmed) ?? null
  if (direct) return direct
  return MODEL_NAMES.find(({ pattern }) => pattern.test(trimmed))?.guide ?? null
}

/** Metadata is the catalog; headings supply technique vocabulary without returning whole guides. */
export function guideCatalog(skills: Readonly<Record<string, string>>): GuideCatalogEntry[] {
  return Object.keys(skills)
    .filter((name) => !RETIRED_GUIDE_ALIAS_NAMES.has(name))
    .sort()
    .map(name => ({ ...parseSkillMetadata(skills[name], name), tier: 'free' as const }))
}

export function discoverGuides(
  entries: readonly GuideCatalogEntry[],
  skills: Readonly<Record<string, string>>,
  query?: string,
  limit?: number,
  offset = 0,
  options?: DiscoverGuidesOptions,
) {
  const excluded = options?.excludeNames
  const activeEntries = entries.filter(
    (entry) => !RETIRED_GUIDE_ALIAS_NAMES.has(entry.name) && !excluded?.has(entry.name),
  )
  const rawQuery = query?.trim() ?? ''
  const normalized = rawQuery.toLowerCase()
  const exactGuide = activeEntries.find(entry => entry.name === normalized)?.name ??
    exactModelGuideOf(rawQuery, options?.resolveModelGuide)
  const terms = rawQuery ? words(expandGuideQuery(rawQuery)) : []
  const hasQuery = Boolean(rawQuery) && (terms.length > 0 || exactGuide !== null)
  // Scan bodies only for a bounded set of words from long briefs. searchTerms emits only letters and digits.
  const patterns = terms.filter(term => term.length <= 64).slice(0, 32).map(term => [term, new RegExp(`\\b${term}s?\\b`, 'gi')] as const)
  const documents = activeEntries.map(entry => {
    const sections = skills[entry.name] ? guideSections(skills[entry.name]) : []
    const routerJob = PLAYBOOK_ROUTER_JOBS.get(entry.name) ?? ''
    const description = entry.description.replace(/\b(?:Not |Combine with )[^.]+\.?/gi, ' ')
    const listed = new Set(words(`${entry.name} ${description} ${routerJob} ${JOB_TERMS[entry.name] ?? ''}`))
    const extra = entry.searchText ?? operativeSummary(skills[entry.name] ?? '') ?? ''
    const metadata = new Set([...listed, ...words(extra)])
    const headings = sections.map(section => ({
      heading: section.title, terms: new Set(words(section.title)), isTitle: section.body.startsWith('# '),
    }))
    const body = !patterns.length || entry.source === 'motion' ? '' : sections
      .map(section => section.body).join('\n').replace(/```[\s\S]*?```/g, ' ')
    const counts = new Map(patterns.map(([term, re]) => [term, body.match(re)?.length ?? 0]))
    return { entry, listed, metadata, headings, counts }
  })
  // Rare terms in the corpus carry more weight than generic production vocabulary. Rarity is measured
  // on Slates' own guides, so adding HyperFrames' 21 never re-weights how Slates' guides rank.
  const own = documents.filter(doc => doc.entry.source !== 'motion')
  const frequency = new Map(terms.map(term => [term, own.filter(doc => doc.metadata.has(term) || doc.headings.some(section => section.terms.has(term))).length]))
  const bodyFrequency = new Map(terms.map(term => [term, own.filter(doc => doc.counts.get(term)).length]))
  const adBrief = terms.some(term => AD_WORDS.has(term))
  const hyperframesLast = (entry: GuideCatalogEntry): number => (adBrief && entry.source === 'motion' ? 1 : 0)
  const ranked = documents.map(doc => {
    const matched = terms.filter(term => doc.metadata.has(term) || doc.headings.some(section => section.terms.has(term)))
    // A HyperFrames description is a long trigger list; only its listed summary, router job row and name weigh as metadata.
    let score = matched.reduce((sum, term) => sum + Math.log(1 + own.length / (1 + (frequency.get(term) ?? 0))) * (doc.listed.has(term) ? 3 : 1.5), 0)
    // Body hits help with specialist vocabulary. Repetition cannot outweigh a listed term.
    for (const [term, count] of doc.counts) {
      if (!count) continue
      if (!matched.includes(term)) matched.push(term)
      score += Math.log(1 + own.length / (1 + (bodyFrequency.get(term) ?? 0))) * Math.min(1.5, Math.log1p(count))
    }
    if (PLAYBOOKS.has(doc.entry.name) && score > 0) score *= PLAYBOOK_BOOST
    const exactMatch = doc.entry.name === exactGuide
    if (exactMatch) score += 1_000
    const sections = doc.headings.filter(section => !section.isTitle && matched.some(term => section.terms.has(term))).slice(0, 3).map(section => section.heading)
    return { ...doc.entry, matched, sections, score, exactMatch }
  }).filter(entry => !hasQuery || entry.score > 0)
    // A browse keeps the catalog's order, Slates' guides first; only a search re-ranks (the sort is stable).
    .sort((a, b) => (hasQuery ? Number(b.exactMatch) - Number(a.exactMatch) || hyperframesLast(a) - hyperframesLast(b) || b.score - a.score || a.name.localeCompare(b.name) : 0))
  // An unfamiliar brief still exposes the catalog and its pagination; it never asks the user to route it.
  const fallback = hasQuery && ranked.length === 0
  const candidates = fallback ? documents.map(doc => ({ ...doc.entry, matched: [] as string[], sections: [] as string[], score: 0, exactMatch: false })) : ranked
  // Browsing, or a brief with no keyword match, returns the whole catalog unless the caller pages it.
  const size = limit ?? (hasQuery && !fallback ? 8 : candidates.length)
  const page = candidates.slice(offset, offset + size).map(({ score: _score, searchText: _searchText, exactMatch: _exactMatch, ...entry }) => entry)
  // Keyword ranking only sees shared words, so the first page of a search also carries
  // every other guide's description unless `limit` was explicitly requested or the catalog was already sent.
  const shown = new Set(page.map(entry => entry.name))
  const includeRest = options?.includeRest ?? (limit === undefined)
  const rest = hasQuery && !fallback && offset === 0 && limit === undefined && includeRest
    ? activeEntries.filter(entry => !shown.has(entry.name)).map(({ searchText: _searchText, ...entry }) => entry)
    : []
  return { query: query ?? null, fallback, total: candidates.length, offset, nextOffset: offset + page.length < candidates.length ? offset + page.length : null, guides: page, rest }
}

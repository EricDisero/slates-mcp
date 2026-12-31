import { SlatesAccount } from '../clients/account.js'
import { SlatesCloudHttpError } from '../clients/cloud.js'
import { appManualIndex, appManualSections } from '../manual/index.js'
import { BRAIN_ROUTER, MY_BRAIN_TOPIC } from '../prompts/brain.js'
import { discoverGuides, guideCatalog, type GuideCatalogEntry, RETIRED_GUIDE_ALIAS_NAMES } from '../prompts/guide-discovery.js'
import { type GuideDepth, retrieveGuide, servedDepth } from '../prompts/guide-retrieval.js'
import { MODEL_CAPABILITIES, RETIRED_MODELS } from '../prompts/model-capabilities.js'
import { findHyperframesGuide, HYPERFRAMES_MAPPING, hyperframesCard, hyperframesCatalog, hyperframesFilesOf, hyperframesGuideHeader, hyperframesSkillBodies, isMotionGuideTopic, loadHyperframes } from '../skills/hyperframes.js'
import { remember } from '../skills/my-brain-write.js'
import { brainSkills, myBrainDir, myBrainPreload, noteUsed } from '../skills/my-brain.js'
import { brainFiles, refreshServedBrain, servedBrain } from '../skills/served.js'
import { resolveGuideTopic } from './guide-topics.js'
import { CONNECT_FOR_BRAIN, type Operation, type OperationContext } from './op-contract.js'
import { z } from 'zod/v3'

/** Edits between two names: insert, delete, substitute or swap two neighbours (optimal string alignment). */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

/**
 * The seat that replaced a retired model a topic names, or null. The topic is a model id or a guide name
 * (`gpt-image-2-5-sunburst`, `gpt-image-2-5`, `slates-prompting-gpt-image-2-5`); it names a retired model
 * when it is a retired id, or a stem of retired ids that no current id shares (`gpt-image-2-5`, never
 * `flux` or `nano-banana`). The guide op serves the replacement's guide and says so first, as it does for
 * a typo: an agent asking for the 2.5 guide learns 2.5 is gone, not that 2.6 is what it asked for.
 *
 * A stem covering several seats names their family (`gpt-image-2-6`), never one of them. A topic under the
 * stem of its replacement's own guide is that guide, not a retired model: `omni-flash` is the retired 1.1 id
 * and also the name of the live `slates-prompting-omni-flash`, so it and `omni-flash-edit` are null.
 */
export function retiredModelOfTopic(topic: string): { retired: string; replacement: string } | null {
  const core = topic.trim().toLowerCase().replace(/^(slates-)?prompting-/, '')
  const under = (id: string) => id === core || id.startsWith(`${core}-`)
  const retiredIds = Object.hasOwn(RETIRED_MODELS, core) ? [core]
    : Object.keys(MODEL_CAPABILITIES).some(under) ? []
    : Object.keys(RETIRED_MODELS).filter(under)
  if (retiredIds.length === 0) return null
  const seats = [...new Set(retiredIds.map(id => RETIRED_MODELS[id]))].map(id => id.split('-'))
  let common = 0
  while (common < seats[0].length && seats.every(seat => seat[common] === seats[0][common])) common++
  const replacement = seats[0].slice(0, common || seats[0].length).join('-')
  const stem = resolveGuideTopic(replacement)?.replace(/^slates-prompting-/, '')
  if (stem && (core === stem || core.startsWith(`${stem}-`))) return null
  return { retired: core, replacement }
}

/**
 * The one guide a near-miss name means: the name without its `slates-` prefix, or a typo of one name
 * ("slaes-direct-response-ad"). Two names equally close come back as `tied`, for the caller to name rather
 * than pick. Only the guide op uses it: a model id resolves exactly or not at all (resolveGuideTopic), since
 * a near guess there would gate a generation on another model's guide.
 */
export function nearestGuideName(topic: string, names: readonly string[]): { name: string } | { tied: string[] } | null {
  const t = topic.trim().toLowerCase().replace(/[\s_]+/g, '-')
  if (!t || t.length > 128) return null
  if (names.includes(t)) return { name: t }
  if (names.includes(`slates-${t}`)) return { name: `slates-${t}` }
  // Two edits in a long name, one in a short one, none under four letters: past that it is another guide.
  const core = t.replace(/^slates-/, '').length
  const allowed = core >= 8 ? 2 : core >= 4 ? 1 : 0
  // A version is not a typo: seedance-2-0 is not seedance-2-5, and kling-v2 is not kling-v3.
  const digits = (s: string) => (s.match(/\d+/g) ?? []).join('.')
  const version = digits(t)
  let best = allowed + 1
  let closest: string[] = []
  for (const name of new Set(names)) {
    if (digits(name) !== version) continue
    // A length gap past the budget, against the name as typed or prefixed, is past it in edits too.
    if (Math.abs(name.length - t.length) > allowed && Math.abs(name.length - t.length - 7) > allowed) continue
    const d = Math.min(editDistance(t, name), editDistance(`slates-${t}`, name))
    if (d < best) { best = d; closest = [name] } else if (d === best && d <= allowed) closest.push(name)
  }
  if (!closest.length) return null
  return closest.length === 1 ? { name: closest[0] } : { tied: closest.sort() }
}

// Discovery is the first call of most briefs: a slow or unentitled member check
// must not cost every call a round trip, or hang free craft behind a 30s read.
const MEMBER_CATALOG_TTL_MS = 60_000

const MEMBER_CATALOG_TIMEOUT_MS = 5_000

const memberCatalogCache = new WeakMap<OperationContext['cloud'], { at: number; value: Promise<{ entries: GuideCatalogEntry[]; access: string }> }>()

/** Private bodies stay on the entitled member feed, never in public packages. */
function memberGuideCatalog(ctx: OperationContext): Promise<{ entries: GuideCatalogEntry[]; access: string }> {
  const cached = memberCatalogCache.get(ctx.cloud)
  if (cached && Date.now() - cached.at < MEMBER_CATALOG_TTL_MS) return cached.value
  const value = fetchMemberGuideCatalog(ctx)
  memberCatalogCache.set(ctx.cloud, { at: Date.now(), value })
  return value
}

async function fetchMemberGuideCatalog(ctx: OperationContext): Promise<{ entries: GuideCatalogEntry[]; access: string }> {
  try {
    const request = new SlatesAccount(ctx).get<{ skills: Array<{ name: string; description: string; tier: string }> }>('/members/manifest.json')
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Member guide check timed out')), MEMBER_CATALOG_TIMEOUT_MS) })
    const manifest = await Promise.race([request, timeout]).finally(() => clearTimeout(timer))
    if (!Array.isArray(manifest?.skills)) throw new Error('Invalid member guide manifest')
    // A malformed entry is skipped; it never hides the account's other playbooks.
    const entries = manifest.skills
      .filter(entry => entry.tier === 'paid' && typeof entry.name === 'string' && /^slates-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name) && entry.name.length <= 64 && typeof entry.description === 'string' && entry.description.length <= 1024)
      .map(entry => ({ name: entry.name, description: entry.description, tier: 'paid' as const }))
    return { entries, access: 'available' }
  } catch (error) {
    if ((error as { code?: string }).code === 'CLOUD_TOKEN_MISSING') return { entries: [], access: 'not connected; bundled guides available' }
    if (error instanceof SlatesCloudHttpError && error.status === 402) return { entries: [], access: 'no active skills entitlement; bundled guides available' }
    if (error instanceof SlatesCloudHttpError && error.status === 404) return { entries: [], access: 'member feed unavailable on this API version; bundled guides available' }
    // Keep free craft usable during a cloud outage, but expose the failed access check.
    return { entries: [], access: error instanceof SlatesCloudHttpError && error.status === 401 ? 'reconnect Slates to access member guides; bundled guides available' : 'member access check failed; retry for private guides; bundled guides available' }
  }
}

/** The guide topic that serves the full MCP working method (agent-doctrine.ts, buildMcpInstructions). */
export const WORKING_METHOD_TOPIC = 'working-method'

const CATALOG_ALREADY_SHOWN = "Catalog already shown above; call topic: 'catalog' to view all guides again."

export const getPromptingGuide: Operation<{ topic?: string; depth?: GuideDepth; query?: string; limit?: number; offset?: number }> = {
  id: 'slates_get_prompting_guide',
  description: 'Find production craft from the user vision: pass query alone with the brief (for example "two friends talking in a rainy diner") for keyword-ranked guides with matching sections, followed once per connection by every other guide\'s description (unless limit is set) so you choose by judgment. Omit topic and query, or use topic "catalog", for the whole catalog. Then request a guide name, model id or style name with card/summary/index/section/full depth. Cards are short; summary returns a playbook\'s operative card + sections without marking it full-read; query with a topic selects one section or cinematic technique; full returns worked examples, failure modes and sources. Reuse current guidance already in context. Entitled member playbooks are fetched privately through the connected Slates account. The motion engine\'s own skills (motion-*) are in the catalog too, for HTML motion layers and editing craft; a topic can name one of their files by path. For exact buttons and UI paths use topic "app-manual" with relevant question keywords; no query returns its surface map. Users supply the vision; you find the guides.',
  input: z.object({
    query: z.string().min(1).max(1000).optional().describe('Without topic: creative brief or craft need to discover guides. With topic: section keywords, heading or technique ID.'),
    topic: z.string().min(1).optional().describe(`Optional guide name, model id, style name, catalog, app-manual, or ${WORKING_METHOD_TOPIC} (the full working method and hard rules for an MCP client; the app's Slates Director has its own). Omit to search by intent or browse.`),
    depth: z.enum(['card', 'summary', 'index', 'section', 'full']).optional().describe('Default: playbooks whole, other guides as a card; summary gives a playbook\'s card + sections; index lists sections; query picks one; full is the whole guide.'),
    limit: z.number().int().min(1).max(20).optional().describe('Page size for a search (default 8) or a catalog listing (default: the whole catalog); continue with offset from nextOffset. Does not change guide bodies.'),
    offset: z.number().int().min(0).optional().describe('Catalog/search offset from nextOffset in the preceding result.'),
  }),
  async run(input, ctx) {
    const topic = input.topic?.trim().toLowerCase()
    if (topic === WORKING_METHOD_TOPIC) {
      // Imported here: agent-doctrine imports this module at load.
      const { buildAgentDoctrine } = await import('../prompts/agent-doctrine.js')
      // Its per-model guide line reads the served brain, so the brain is checked first: a signed-in user whose brain
      // is not cached yet is otherwise told to connect.
      if (ctx) await refreshServedBrain(() => new SlatesAccount(ctx))
      const content = buildAgentDoctrine({ surface: 'mcp' })
      return { text: content, data: { topic: WORKING_METHOD_TOPIC, bytes: Buffer.byteLength(content, 'utf8'), guide: content } }
    }
    if (topic === 'app-manual') {
      const content = input.query || input.depth === 'full' ? appManualSections(input.query) : appManualIndex()
      return { text: content, data: { topic: 'app-manual', bytes: Buffer.byteLength(content, 'utf8'), guide: content } }
    }
    if (topic === MY_BRAIN_TOPIC) {
      // What an agent reads of the user's own brain before the router, on request: the router's answer carries it
      // too, and so does the router the MCP server sends a connection that has not opened it.
      const content = myBrainPreload() || `The user's own brain (My brain) is empty: no files in ${myBrainDir()}. Each file there is a markdown guide in the shared skills' shape (frontmatter, then an operative summary); a file named like a shared guide adds their rules to it, a new name adds a guide, and profile.md is read first.`
      return { text: content, data: { topic: MY_BRAIN_TOPIC, bytes: Buffer.byteLength(content, 'utf8'), guide: content } }
    }
    // The playbooks, rules and model guides come from the account's tier (skills/served.ts): checked against the
    // server at most every ten minutes, the cache when it cannot be reached.
    if (ctx) await refreshServedBrain(() => new SlatesAccount(ctx))
    const served = servedBrain()
    const retiredAliases = new Set<string>([...RETIRED_GUIDE_ALIAS_NAMES, ...Object.keys(served.aliases ?? {})])
    // A playbook past the account's tier: the job still runs, on the general rules, and the user hears once where
    // the playbook lives (the server's own words).
    const locked = topic ? served.locked.find(entry => entry.name === topic || entry.name === `slates-${topic}`) : undefined
    if (locked) {
      const guide = locked.notice ?? `${locked.name} is not open to this account. Run the job on the general rules.`
      // The guide gate makes an agent read what this account holds; a guide it cannot open never blocks a generation.
      ctx?.guidesRead?.add(locked.name)
      ctx?.guideEvidence?.full.add(locked.name)
      return { text: guide, data: { topic: locked.name, tier: locked.tier, locked: true, bytes: Buffer.byteLength(guide, 'utf8'), guide } }
    }
    // The shared brain with the user's My brain laid over it; theirs wins on a conflict (skills/my-brain.ts).
    const brain = brainSkills()
    // Defer loading the 3.21 MB motion corpus until a topic explicitly names a motion guide or native lookup misses.
    let loadedHyperframes: Awaited<ReturnType<typeof loadHyperframes>> | undefined
    const getHyperframes = async () => (loadedHyperframes ??= await loadHyperframes())
    if (topic && !Object.hasOwn(brain.skills, topic) && isMotionGuideTopic(topic)) {
      const hf = findHyperframesGuide(await getHyperframes(), topic)
      if (hf) {
        const depth = input.depth ?? 'card'
        const body = (depth === 'card' || depth === 'summary') && !input.query?.trim() ? hyperframesCard(hf.content) : retrieveGuide(hf.key, hf.content, depth, input.query, ctx?.partialsDelivered)
        const others = (depth === 'card' || depth === 'summary' || depth === 'index') && !input.query ? hyperframesFilesOf(await getHyperframes(), hf.key) : []
        const guide = `${hyperframesGuideHeader(hf.key)}${body}${others.length ? `\n\nIts other files (request each as a topic): ${others.join(', ')}` : ''}`
        return { text: guide, data: { topic: hf.key, tier: 'free', source: 'motion', depth, bytes: Buffer.byteLength(guide, 'utf8'), guide } }
      }
    }
    // A retired model serves its replacement's guide, said first (retiredModelOfTopic), even on alias-inclusive bundles.
    const retiredTopic = topic && (!Object.hasOwn(brain.skills, topic) || retiredAliases.has(topic)) ? retiredModelOfTopic(topic) : null
    const replacementGuide = retiredTopic ? resolveGuideTopic(retiredTopic.replacement) : null
    // Never back to the topic asked: a replacement guide that is the asked topic falls through to it.
    if (retiredTopic && replacementGuide && replacementGuide !== topic) {
      const replaced = await getPromptingGuide.run({ ...input, topic: replacementGuide }, ctx)
      return { ...replaced, text: `${retiredTopic.retired} is retired and ${retiredTopic.replacement} replaced it: served ${replacementGuide}.\n\n${replaced.text}` }
    }
    // The user's file by its exact name wins over an alias (their `flux-portraits` is theirs, not the FLUX guide);
    // the router's names are reserved in the loader, so none of them reaches here as a local file. A name missing
    // its `slates-` prefix is that guide, resolved here so it never waits on the member check.
    // With no brain on this machine, an exact `slates-*` name (the one a guide-gate refusal gives) is that guide, not
    // an unknown topic: it answers with how to get the brain instead of the catalog, and so never loops.
    const unheld = topic && served.source === 'none' && /^slates-[a-z0-9-]+$/.test(topic) ? topic : null
    const resolved = topic ? (Object.hasOwn(brain.skills, topic) ? topic : resolveGuideTopic(topic) ?? (Object.hasOwn(brain.skills, `slates-${topic}`) ? `slates-${topic}` : unheld)) : null
    if (resolved && !Object.hasOwn(brain.skills, resolved)) {
      // An alias named a guide this process does not hold: a locked one, or no brain at all (not connected, and
      // nothing cached yet).
      const lockedAlias = served.locked.find(entry => entry.name === resolved)
      const guide = lockedAlias?.notice ?? `The guide ${resolved} comes from the connected Slates account and is not on this machine (${served.problem ?? 'no brain received yet'}). ${CONNECT_FOR_BRAIN}, then ask again.`
      // A locked guide's notice carries its craft card (slates-api lib/brain.ts lockedNotice), so it counts as read; a
      // guide that never arrived does not, so no generation runs without the card (Eric, 2026-10-23: a hard blocker).
      if (lockedAlias) {
        ctx?.guidesRead?.add(resolved)
        ctx?.guideEvidence?.full.add(resolved)
      }
      return { text: guide, data: { topic: resolved, ...(lockedAlias ? { tier: lockedAlias.tier, locked: true } : { unavailable: true }), bytes: Buffer.byteLength(guide, 'utf8'), guide } }
    }
    if (resolved) {
      const depth = input.depth ?? 'card'
      const deliveredDepth = servedDepth(resolved, depth, input.query)
      const mine = brain.mine.has(resolved)
      if (mine) noteUsed(resolved)
      // A file laid over a shared guide says so itself (prompts/brain.ts, overlayGuide); a new name needs the line.
      const own = mine && !Object.hasOwn(brainFiles(), resolved) ? "From the user's own brain (My brain).\n\n" : ''
      // The router's answer carries the user's brain in front, as Director's prompt does: the MCP server sends the
      // router with the preload only to a connection that has not opened it, so this answer is the agent's one copy.
      const preload = resolved === BRAIN_ROUTER ? myBrainPreload() : ''
      // Repeat full reads of an already-read guide (and any section query) bypass partial dedup so compacted
      // sessions or subagents can always recover the self-contained body in full.
      const partialsForRead = deliveredDepth === 'full' && ctx?.guidesRead?.has(resolved) ? undefined : ctx?.partialsDelivered
      const guide = `${preload ? `${preload}\n\n` : ''}${own}${retrieveGuide(resolved, brain.skills[resolved], depth, input.query, partialsForRead)}`
      // `summary` NEVER satisfies the full-guide or card guide gate.
      if (deliveredDepth === 'full' || (deliveredDepth === 'card' && !input.query?.trim())) ctx?.guidesRead?.add(resolved)
      if (deliveredDepth === 'full') ctx?.guideEvidence?.full.add(resolved)
      return { text: guide, data: { topic: resolved, tier: 'free', ...(mine ? { source: 'my-brain' } : {}), depth: deliveredDepth, bytes: Buffer.byteLength(guide, 'utf8'), guide } }
    }
    // Native brain + aliases missed: now load the motion corpus to check exact motion names (e.g. non-prefixed paths) or build the catalog.
    const hyperframes = await getHyperframes()
    const hf = topic ? findHyperframesGuide(hyperframes, topic) : null
    if (hf) {
      const depth = input.depth ?? 'card'
      const body = (depth === 'card' || depth === 'summary') && !input.query?.trim() ? hyperframesCard(hf.content) : retrieveGuide(hf.key, hf.content, depth, input.query, ctx?.partialsDelivered)
      const others = (depth === 'card' || depth === 'summary' || depth === 'index') && !input.query ? hyperframesFilesOf(hyperframes, hf.key) : []
      const guide = `${hyperframesGuideHeader(hf.key)}${body}${others.length ? `\n\nIts other files (request each as a topic): ${others.join(', ')}` : ''}`
      return { text: guide, data: { topic: hf.key, tier: 'free', source: 'motion', depth, bytes: Buffer.byteLength(guide, 'utf8'), guide } }
    }
    const member = await memberGuideCatalog(ctx)
    const privateEntry = member.entries.find(entry => entry.name === topic)
    if (privateEntry) {
      // The feed's 402/404 bodies are purchase pages; the agent needs the fact, not the page.
      const result = await new SlatesAccount(ctx).get<{ markdown: string }>(`/members/skills/${encodeURIComponent(privateEntry.name)}.md?format=json`).catch((error: unknown) => {
        if (error instanceof SlatesCloudHttpError && error.status === 402) throw new SlatesCloudHttpError(`${privateEntry.name} needs an active skills entitlement; bundled guides remain available.`, 402)
        if (error instanceof SlatesCloudHttpError && error.status === 404) throw new SlatesCloudHttpError(`${privateEntry.name} is no longer in the member feed.`, 404)
        throw error
      })
      if (typeof result?.markdown !== 'string') throw new Error('Invalid member guide body')
      const depth = input.depth ?? 'card'
      const deliveredDepth = servedDepth(privateEntry.name, depth, input.query)
      const partialsForRead = deliveredDepth === 'full' && ctx?.guidesRead?.has(privateEntry.name) ? undefined : ctx?.partialsDelivered
      const guide = retrieveGuide(privateEntry.name, result.markdown, depth, input.query, partialsForRead)
      if (deliveredDepth === 'full' || (deliveredDepth === 'card' && !input.query?.trim())) ctx?.guidesRead?.add(privateEntry.name)
      if (deliveredDepth === 'full') ctx?.guideEvidence?.full.add(privateEntry.name)
      return { text: guide, data: { topic: privateEntry.name, tier: 'paid', depth: deliveredDepth, bytes: Buffer.byteLength(guide, 'utf8'), guide } }
    }
    // Slates' guides first, then HyperFrames' (they carry the craft for HTML layers and editing).
    const own = guideCatalog(brain.skills).map(entry => (brain.mine.has(entry.name) ? { ...entry, source: 'my-brain' as const } : entry))
    // Locked playbooks stay listed, so an agent can tell the user where one lives.
    const lockedEntries = served.locked.filter(entry => !retiredAliases.has(entry.name)).map(entry => ({ name: entry.name, description: `(not open to this account) ${entry.description}`, tier: 'paid' as const }))
    const catalog = [...[...own, ...member.entries, ...lockedEntries].sort((a, b) => a.name.localeCompare(b.name)), ...hyperframesCatalog(hyperframes)]
    // A typo of one guide's name serves that guide; a name as close to two is answered with both, never a guess.
    const near = topic && topic !== 'catalog' && topic !== 'index' ? nearestGuideName(topic, catalog.map(entry => entry.name)) : null
    if (near && 'name' in near) {
      const replaced = await getPromptingGuide.run({ ...input, topic: near.name }, ctx)
      // Said first, so the agent sees the substitution and learns the real name.
      return { ...replaced, text: `Served ${near.name} for "${input.topic}", the closest guide name.\n\n${replaced.text}` }
    }
    const tied = near && 'tied' in near ? near.tied : []
    const searchQuery = input.query ?? (topic && topic !== 'catalog' && topic !== 'index' ? input.topic : undefined)
    const isCatalogBrowse = !searchQuery
    const explicitLimit = input.limit !== undefined
    const alreadyDelivered = Boolean(ctx?.catalogDelivered)
    const includeRest = !explicitLimit && !alreadyDelivered
    const result = discoverGuides(
      catalog,
      { ...brain.skills, ...hyperframesSkillBodies(hyperframes) },
      searchQuery,
      input.limit,
      input.offset,
      { includeRest, excludeNames: retiredAliases },
    )
    const deliveredFullCatalog = (isCatalogBrowse && !explicitLimit && (input.offset ?? 0) === 0) || result.rest.length > 0 || (result.fallback && !explicitLimit && (input.offset ?? 0) === 0)
    if (deliveredFullCatalog && ctx) {
      ctx.catalogDelivered = true
      ctx.onCatalogDelivered?.()
    }
    const label = (entry: GuideCatalogEntry) => (entry.source === 'motion' ? 'motion' : entry.source === 'my-brain' ? 'yours' : entry.tier)
    const guide = result.guides.map(entry => `${entry.name} (${label(entry)}): ${entry.description}${entry.sections.length ? `\n  Matching sections: ${entry.sections.join('; ')}` : ''}`).join('\n\n')
    const rest = result.rest.length
      ? `\n\nEvery other guide (keyword hints above only see shared words; choose by the brief):\n${result.rest.map(entry => `- ${entry.name} (${label(entry)}): ${entry.description}`).join('\n')}`
      : (searchQuery && !result.fallback && !explicitLimit && alreadyDelivered && (input.offset ?? 0) === 0 ? `\n\n${CATALOG_ALREADY_SHOWN}` : '')
    const text = `${tied.length ? `"${input.topic}" is equally close to ${tied.join(' and ')}; request one of them by name.\n\n` : ''}${result.fallback ? 'No keyword match; choose relevant craft from the catalog.\n\n' : ''}${guide}${rest}\n\n${result.total} ${result.query && !result.fallback ? 'keyword matches' : 'guides'}; nextOffset: ${result.nextOffset ?? 'none'}. Member guides: ${member.access}. Retrieve a name with depth card/index or query for a section. Motion guides are the motion engine's own; topic motion/${HYPERFRAMES_MAPPING} maps their CLI and Studio onto Slates. The user does not need to choose guides.`
    return { text, data: { ...result, ...(tied.length ? { tied } : {}), memberAccess: member.access, bytes: Buffer.byteLength(text, 'utf8') } }
  },
}

export const rememberInMyBrain: Operation<{ lesson?: string; file?: string; source?: string; replaces?: string }> = {
  id: 'slates_remember',
  description: 'Save a lesson to the user\'s own brain (My brain, on their machine; it wins over the shared brain on every later job). Call it without asking when they say remember, always or never, or correct the same thing a second time; then tell them in one line what was saved and that "undo" removes it. One lesson per call, in their words. file groups lessons by topic (hooks, captions, profile for who they are and what they make; a shared guide\'s name adds to that guide for them). To change a rule pass replaces with the old line; to undo or forget pass replaces alone. A refusal names why (a cap, a lesson the shared brain already holds): merge into an existing line instead. Free.',
  input: z.object({
    lesson: z.string().min(3).max(300).optional().describe('One rule or preset in the user\'s words, for example "cut every hook to its first word". Omit with replaces to remove a line.'),
    file: z.string().min(1).max(60).optional().describe('Their file, lowercase-hyphenated: a topic (hooks), profile, or a shared guide name. Default my-rules.'),
    source: z.string().max(120).optional().describe('What taught it: "said always", "corrected twice", "kept take IMG-A8".'),
    replaces: z.string().min(3).max(300).optional().describe('Text of the existing line this lesson replaces; alone, the line to remove.'),
  }),
  async run(input) {
    const result = remember(input)
    const text = result.unchanged ? `Already in your brain (${result.file}): ${result.saved}`
      : result.saved ? `Saved to your brain (${result.file}): ${result.saved}${result.removed ? ` (replaces: ${result.removed})` : ''}`
      : `Removed from your brain (${result.file}): ${result.removed}`
    return { text, data: { ...result } }
  },
}

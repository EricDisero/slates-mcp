import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { ALL_OPERATIONS, MODEL_FACTS, brainFiles, useBrainSource } from '../packages/shared/dist/index.js'
import { getPromptingGuide, nearestGuideName, resolveGuideTopic, retiredModelOfTopic } from '../packages/shared/dist/operations/index.js'
import { discoverGuides, guideCatalog } from '../packages/shared/dist/prompts/guide-discovery.js'
import { retrieveGuide } from '../packages/shared/dist/prompts/guide-retrieval.js'
import { RETIRED_SEATS } from '../packages/shared/dist/prompts/model-capabilities.js'
import { SlatesCloudHttpError } from '../packages/shared/dist/clients/cloud.js'
import { HYPERFRAMES_FILES, HYPERFRAMES_SKILL_NAMES } from '../packages/shared/dist/skills/hyperframes-content.js'
import { publicGuideName, whiteLabel } from '../packages/shared/dist/skills/hyperframes.js'
import { PUBLIC_SKILLS_DIR, brainOrSkip } from './brain-source.mjs'
import { scoreAsks } from './brain-eval/score-asks.mjs'
import { score } from './scorecard.mjs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// A machine with no brain (nothing connected, nothing cached), run as a child in an empty home folder below.
// `omni-flash` is a retired id and the stem of the live guide's name; the op once sent that topic back to itself
// for ever, so the parent kills this run after a timeout and fails.
if (process.argv[2] === '--no-brain') {
  const noLogin = { cloud: () => ({ get: async () => { throw Object.assign(new Error('No Slates cloud token found.'), { code: 'CLOUD_TOKEN_MISSING' }) } }), desktop: () => { throw new Error('unexpected desktop call') } }
  const ask = topic => getPromptingGuide.run(getPromptingGuide.input.parse({ topic }), noLogin)
  for (const topic of ['omni-flash', 'omni-flash-edit', 'slates-prompting-omni-flash', 'omni-flash-1-2', 'omni-flash-1-2-edit']) {
    const answer = await ask(topic)
    assert.equal(answer.data.topic, 'slates-prompting-omni-flash', topic)
    assert(answer.data.unavailable, `${topic}: answered as a guide not on this machine`)
    assert(!answer.text.includes('is retired'), `${topic}: the live guide's own name is not a retired model`)
  }
  const gpt25 = await ask('gpt-image-2-5')
  assert(gpt25.text.startsWith('gpt-image-2-5 is retired and gpt-image-2-6 replaced it') && gpt25.data.unavailable, gpt25.text.slice(0, 160))
  process.exit(0)
}

// The guides are the card and router plus the brain (slates-api brain/), held as a member's server holds them.
const brain = brainOrSkip('guide-discovery')
useBrainSource(brain)
const SKILLS = brainFiles()

const disconnected = { cloud: () => { throw Object.assign(new Error('no token'), { code: 'CLOUD_TOKEN_MISSING' }) }, desktop: () => { throw new Error('unexpected desktop call') } }
// Counts its cloud calls: the member check swallows a cloud error, so only a count of zero proves no call was made.
const counting = () => { const ctx = { ...disconnected, calls: 0 }; ctx.cloud = () => { ctx.calls++; return disconnected.cloud() }; return ctx }
const run = async (input, ctx = disconnected) => getPromptingGuide.run(getPromptingGuide.input.parse(input), ctx)
const names = result => result.data.guides.map(guide => guide.name)
// The motion engine's guides are served under public names (`motion-core`), white-labelled (engine-test item 8).
const PUBLIC = HYPERFRAMES_SKILL_NAMES.map(publicGuideName)
const upstreamOf = Object.fromEntries(HYPERFRAMES_SKILL_NAMES.map(name => [publicGuideName(name), name]))
const hf = name => PUBLIC.includes(name)
const everyGuide = Object.keys(SKILLS).length + HYPERFRAMES_SKILL_NAMES.length

// The catalog is computed from every source skill, not a hand-maintained subset: Slates' own and
// HyperFrames' copied folders (skills/hyperframes/, its NOTICE).
// The catalog's largest page, printed in the pass message. Measured 14,113 characters on 2026-10-25 (one page,
// once slates-ad-variants joined), 14,382 on 2026-10-26, 14,543 once slates-launch-video joined and 15,212 once the
// four layered and matte playbooks joined (2026-11-01), and 16,077 once the pack's two ad playbooks moved into the
// brain (2026-11-17), and 16,704 once slates-layer-particles, slates-signature-points-of-light and
// slates-prompting-happywan joined (2026-12-07), and 17,255 once slates-prompting-muse-video-2 joined (2026-12-17),
// and 17,624 once the two fight playbooks joined (2026-12-25), and 18,006 once the 23 playbook descriptions gained
// plain-language job terms (2026-12-31); the ceiling, 18,500, sits a little above it. Raise it only by re-measuring:
// a HyperFrames guide's line is the first sentence of its upstream description, capped at 160 characters.
const CATALOG_CEILING = 18_500
// The engine's name as prose, or the company behind it in any form (the engine's code forms, `npx hyperframes`, stay).
const VENDOR_NAMES = /\bHyper[Ff]rames\b|[Hh][Ee][Yy][Gg][Ee][Nn]/
let catalogChars = 0
const found = new Set()
let offset = 0
for (;;) {
  const result = await run({ offset })
  catalogChars = Math.max(catalogChars, result.text.length)
  assert(result.text.length < CATALOG_CEILING, `the whole catalog stays bounded (${result.text.length}, ceiling ${CATALOG_CEILING})`)
  assert(!VENDOR_NAMES.test(result.text), `a catalog page names the vendor (offset ${offset})`)
  for (const name of names(result)) { assert(!found.has(name)); found.add(name) }
  if (result.data.nextOffset === null) break
  offset = result.data.nextOffset
}
assert.deepEqual([...found].sort(), [...Object.keys(SKILLS), ...PUBLIC].sort())
for (const name of found) {
  const source = hf(name) ? new URL(`../packages/shared/skills/hyperframes/${upstreamOf[name]}/SKILL.md`, import.meta.url) : pathToFileURL(join(existsSync(join(PUBLIC_SKILLS_DIR, `${name}.md`)) ? PUBLIC_SKILLS_DIR : brain, `${name}.md`))
  const body = hf(name) ? HYPERFRAMES_FILES[upstreamOf[name]] : SKILLS[name]
  assert.equal(body === readFileSync(source, 'utf8'), true, `${name}: embedded body differs from source`)
}
for (const name of HYPERFRAMES_SKILL_NAMES) assert(!Object.hasOwn(SKILLS, name), `${name}: a HyperFrames guide must not enter SKILLS (prompts, install-skills)`)

for (const [query, expected] of [
  ['a UGC skincare ad with a creator speaking to camera', 'slates-ugc-influencer-ad'],
  ['animate these photos', 'slates-model-selection'],
  ['same character identity and consistent face across scenes', 'slates-character-identity'],
  ['camera dolly tracking orbit shot movement', 'slates-camera-language'],
  ['two people conversation seating eyelines 180 rule', 'slates-dialogue-blocking'],
  ['screenplay script story dialogue scenes', 'slates-script-craft'],
  ['cinematic lighting lens color grade for a perfume ad', 'slates-cinematic-look'],
  ['transcribe the founder video and caption it with word highlights', 'slates-captions'],
  ['a lower third and an end card as motion layers on the cut', 'slates-motion'],
  ['remake this winning ad with my product', 'slates-storyboard-from-script'],
  ['a photoreal fight, one man against a gang in the rain', 'slates-fight-photoreal'],
  ['an anime fight between two rivals', 'slates-fight-anime'],
]) {
  const result = await run({ query })
  assert(names(result).includes(expected), `${query}: expected ${expected}, got ${names(result)}`)
  assert(result.data.guides.length <= 8)
}
const unfamiliar = await run({ query: 'quux flibbertigibbet' })
assert(unfamiliar.data.fallback && unfamiliar.data.guides.length === everyGuide, 'an unmatched brief returns the whole catalog')
const BUDGET = JSON.parse(readFileSync(new URL('./surface-budget.json', import.meta.url), 'utf8'))
const freshCtx = () => ({ cloud: () => { throw Object.assign(new Error('no token'), { code: 'CLOUD_TOKEN_MISSING' }) }, desktop: () => { throw new Error('unexpected desktop call') } })
// A matched brief on a fresh connection carries every other guide once; a repeat search stays compact with a 1-line pointer.
const sessionCtx = freshCtx()
const diner = await run({ query: 'Make a 30 second movie with two friends at a rainy diner' }, sessionCtx)
assert.equal(diner.data.guides.length + diner.data.rest.length, everyGuide)
assert(!names(diner).includes('slates-prompting-seedance-2-5'), 'a clip duration is not a guide match')
const repeat = await run({ query: 'cinematic lighting lens color grade' }, sessionCtx)
assert.equal(repeat.data.rest.length, 0, 'a repeat search on the same connection omits rest')
assert(repeat.text.includes("Catalog already shown above; call topic: 'catalog' to view all guides again."), 'a repeat search carries the 1-line catalog pointer')
const repeatBytes = Buffer.byteLength(repeat.text, 'utf8')
assert(repeatBytes <= BUDGET.guideDiscovery.repeatSearchBytesCeiling, `repeat search is ${repeatBytes} B, over ceiling ${BUDGET.guideDiscovery.repeatSearchBytesCeiling}`)
const catalogAgain = await run({ topic: 'catalog' }, sessionCtx)
assert.equal(catalogAgain.data.guides.length, everyGuide, 'topic: catalog always returns the full catalog')
const limited = await run({ query: 'cinematic lighting lens color grade', limit: 1 }, freshCtx())
assert.equal(limited.data.guides.length, 1, 'limit: 1 returns 1 ranked hit')
assert.equal(limited.data.rest.length, 0, 'explicit limit omits rest on structured output')
const limit1Bytes = Buffer.byteLength(limited.text, 'utf8')
assert(limit1Bytes <= BUDGET.guideDiscovery.limit1BytesCeiling, `limit: 1 search is ${limit1Bytes} B, over ceiling ${BUDGET.guideDiscovery.limit1BytesCeiling}`)
// `depth: 'summary'` on a playbook returns concise card + sections and NEVER marks the guide as read.
const summaryCtx = { ...freshCtx(), guidesRead: new Set(), guideEvidence: { cards: new Set(), full: new Set(), rejected: new Set() } }
const pbFull = await run({ topic: 'slates-direct-response-ad' }, freshCtx())
const pbSummary = await run({ topic: 'slates-direct-response-ad', depth: 'summary' }, summaryCtx)
assert(pbSummary.data.depth === 'summary' && pbSummary.text.length < pbFull.text.length, 'depth: summary stays concise on playbooks')
assert.equal(summaryCtx.guidesRead.size, 0, 'depth: summary never marks a guide read in guidesRead')
assert.equal(summaryCtx.guideEvidence.full.size, 0, 'depth: summary never marks a guide full-read')
// Session @inject: partial deduplication collapses repeat partials in the same session, while standalone reads,
// section queries, and repeat full reads of already-read guides stay whole (post-compaction recovery).
const partialCtx = { ...freshCtx(), guidesRead: new Set(), partialsDelivered: new Set() }
const firstPartialRead = await run({ topic: 'slates-character-identity', depth: 'full' }, partialCtx)
const secondPartialRead = await run({ topic: 'slates-cinematic-advertisement', depth: 'full' }, partialCtx)
assert(partialCtx.partialsDelivered.has('references-read-literally'), 'first read records delivered partial')
assert(!firstPartialRead.text.includes('[Already delivered above: references-read-literally'), 'first read delivers partial whole')
assert(secondPartialRead.text.includes('[Already delivered above: references-read-literally — re-read this guide or query this section to load in full]'), 'second read collapses repeated partial with recovery hint')
// Regression 1: rejected >6,000-char section does NOT pollute partialsDelivered.
{
  const oversizePartials = new Set()
  const oversizeDoc = `---\nname: slates-fixture-oversize\ndescription: Fixture.\n---\n# Oversize\n## Huge section\n<!-- @inject:oversize-partial -->\nUnique partial sentence for recovery.\n<!-- @end:oversize-partial -->\n${'word '.repeat(1300)}`
  const rejected = retrieveGuide('slates-fixture-oversize', oversizeDoc, 'section', 'Huge section', oversizePartials)
  assert(rejected.includes('too large for a selective response'), 'oversize section is rejected')
  assert(!oversizePartials.has('oversize-partial'), 'rejected oversize section must not pollute partialsDelivered')
  const fullAfter = retrieveGuide('slates-fixture-oversize', oversizeDoc, 'full', undefined, oversizePartials)
  assert(fullAfter.includes('Unique partial sentence for recovery.') && !fullAfter.includes('[Already delivered above:'), 'subsequent full read gets the partial intact')
}
// Regression 2: section query returns the partial whole even after it was already delivered in another guide.
{
  const sectionQueryDoc = `---\nname: slates-fixture-section\ndescription: Fixture.\n---\n# Section\n## References\n<!-- @inject:references-read-literally -->\nReferences are read literally in every take.\n<!-- @end:references-read-literally -->`
  const queried = retrieveGuide('slates-fixture-section', sectionQueryDoc, 'section', 'References', partialCtx.partialsDelivered)
  assert(queried.includes('References are read literally in every take.') && !queried.includes('[Already delivered above:'), 'section query always returns partials whole')
}
// Regression 3: repeat full read of a guide already in guidesRead returns all partials whole.
const repeatFullRead = await run({ topic: 'slates-cinematic-advertisement', depth: 'full' }, partialCtx)
assert(!repeatFullRead.text.includes('[Already delivered above:'), 'repeat full read of an already-read guide returns all partials whole')
const standaloneRead = await run({ topic: 'slates-cinematic-advertisement', depth: 'full' }, freshCtx())
assert(!standaloneRead.text.includes('[Already delivered above:'), 'standalone read without partialsDelivered stays 100% self-contained')
assert(!unfamiliar.text.includes('ask the user'))
assert.equal(resolveGuideTopic('constructor'), null)
for (const [topic, guide] of [
  ['seedance', '-2-5'], ['seedance-2', ''], ['seedance-2.0', ''], ['seedance-2-0-fast', ''], ['seedance-2-fast', ''], ['seedance 2.0', ''],
  ['seedance-2.5', '-2-5'], ['seedance-2.5-edit', '-2-5'], ['seedance-2.6', '-2-6'], ['seedance-2-6-flash', '-2-6'], ['seedance-26-flash', '-2-6'],
]) assert.equal(resolveGuideTopic(topic), `slates-prompting-seedance${guide}`, topic)
// Every Muse Video 2 seat, alias and cost key reaches its one guide; `museum` and `music` do not.
for (const topic of ['muse', 'muse-video-2', 'muse-video-2-edit', 'muse-video-2-continue', 'muse-video-2-v2v-20s', 'meta-muse-video-2', 'muse video 2']) {
  assert.equal(resolveGuideTopic(topic), 'slates-prompting-muse-video-2', topic)
}
for (const topic of ['museum', 'music']) assert.notEqual(resolveGuideTopic(topic), 'slates-prompting-muse-video-2', topic)
assert.equal(resolveGuideTopic('video-edit'), 'slates-prompting-seedance-2-5')
assert.equal(resolveGuideTopic('subtitles'), 'slates-captions')
assert.equal(resolveGuideTopic('lower third'), 'slates-motion')
assert.equal(resolveGuideTopic('remake'), 'slates-storyboard-from-script')
// The two fight styles need opposite pacing, so a fight topic never lands on the general style guide or on the other one.
for (const topic of ['fight', 'fight scene', 'photoreal fight', 'martial arts', 'photoreal fight, not anime', 'live-action fight, no cartoon look']) assert.equal(resolveGuideTopic(topic), 'slates-fight-photoreal', topic)
for (const topic of ['anime fight', 'anime-fight', '2d fight', '2-d fight', 'animated fight', 'animation fight scene', 'cel-shaded fight', 'comic book fight', 'cartoons fighting', 'manhwa fight', 'ghibli-style fight']) assert.equal(resolveGuideTopic(topic), 'slates-fight-anime', topic)
// A fight's blocking, music, sound or captions, or a car stunt, is not a question about fighting.
for (const topic of ['fight previs', 'fight blocking', 'fight music', 'fight sound effects', 'fight captions', 'car stunt']) assert.ok(!resolveGuideTopic(topic)?.startsWith('slates-fight-'), topic)
assert.equal(resolveGuideTopic('anime'), 'slates-style-prompting')
// Near-miss names: Haiku named "previs-blocking" and "slaes-direct-response-ad" in the 2026-10-25 routing eval.
// A missing prefix or a small typo serves the one closest guide; a name as close to two names gets both, not a guess.
const guideNames = Object.keys(SKILLS)
assert.deepEqual(nearestGuideName('previs-blocking', guideNames), { name: 'slates-previs-blocking' })
assert.deepEqual(nearestGuideName('Previs Blocking', guideNames), { name: 'slates-previs-blocking' })
assert.deepEqual(nearestGuideName('slaes-direct-response-ad', guideNames), { name: 'slates-direct-response-ad' })
assert.deepEqual(nearestGuideName('slates-captoins', guideNames), { name: 'slates-captions' })
assert.deepEqual(nearestGuideName('slates-cuta', ['slates-cuts', 'slates-cute']), { tied: ['slates-cute', 'slates-cuts'] })
assert.equal(nearestGuideName('slates-cut', guideNames), null, 'a name under four letters must match exactly')
assert.equal(nearestGuideName('slates-dirct-respons-adz', guideNames), null, 'three edits is another guide')
// The edit budget at its boundaries: two edits from 8 letters, one from 4, none under 4 (slates-cut above).
assert.deepEqual(nearestGuideName('slates-captoinz', guideNames), { name: 'slates-captions' }, 'two edits in 8 letters')
assert.equal(nearestGuideName('slates-moxiox', guideNames), null, 'two edits in 6 letters')
assert.deepEqual(nearestGuideName('slates-cutz', guideNames), { name: 'slates-cuts' }, 'one edit in 4 letters')
// A version digit is never a typo: another version is another model's guide.
for (const other of ['slates-prompting-seedance-2-0', 'slates-prompting-gpt-image-2', 'slates-prompting-gpt-image-2-5', 'slates-prompting-kling-v2', 'slates-prompting-flux-2']) assert.equal(nearestGuideName(other, guideNames), null, other)
assert.deepEqual(nearestGuideName('slates-prompting-gpt-imgae-2-6', guideNames), { name: 'slates-prompting-gpt-image-2-6' })
// A retired model, by id or by its old guide's name, serves its replacement's guide and says so first.
// A stem covering both seats names the family, never one seat.
assert.deepEqual(retiredModelOfTopic('gpt-image-2-5'), { retired: 'gpt-image-2-5', replacement: 'gpt-image-2-6' })
assert.deepEqual(retiredModelOfTopic('slates-prompting-gpt-image-2-5'), { retired: 'gpt-image-2-5', replacement: 'gpt-image-2-6' })
assert.deepEqual(retiredModelOfTopic('omni-flash-1-1'), null, 'a stem no retired id carries is not retired')
// The live guide's own name is not a retired model, though `omni-flash` is the retired 1.1 id.
for (const live of ['omni-flash', 'omni-flash-edit', 'slates-prompting-omni-flash']) assert.equal(retiredModelOfTopic(live), null, live)
for (const current of ['gpt-image-2-6-sunburst', 'gpt-image', 'nano-banana', 'flux', 'nano-banana-3', 'slates-captions']) assert.equal(retiredModelOfTopic(current), null, current)
const gpt26 = 'slates-prompting-gpt-image-2-6'
for (const [asked, retired, guide] of [['gpt-image-2-5', 'gpt-image-2-5', gpt26], ['slates-prompting-gpt-image-2-5', 'gpt-image-2-5', gpt26], ['gpt-image-2-5-sunburst', 'gpt-image-2-5-sunburst', gpt26], ['gpt-image-2', 'gpt-image-2', gpt26], ['nano-banana-2', 'nano-banana-2', 'slates-prompting-nano-banana-3'], ['nano-banana-2-1', 'nano-banana-2-1', 'slates-prompting-nano-banana-3'], ['slates-prompting-nano-banana-2-1', 'nano-banana-2-1', 'slates-prompting-nano-banana-3']]) {
  const served = await run({ topic: asked })
  assert(served.text.startsWith(`${retired} is retired and `), `${asked}: ${served.text.slice(0, 120)}`)
  assert.equal(served.data.topic, guide, asked)
}
assert(!(await run({ topic: 'gpt-image-2-5' })).text.split('\n')[0].includes('flare'), 'the 2.5 note names no one seat')
for (const live of ['omni-flash', 'omni-flash-edit', 'slates-prompting-omni-flash']) {
  const served = await run({ topic: live })
  assert.equal(served.data.topic, 'slates-prompting-omni-flash', live)
  assert(!served.text.includes('is retired'), `${live}: served without a retirement note`)
}
const currentGuide = await run({ topic: 'gpt-image-2-6-sunburst' })
assert.equal(currentGuide.data.topic, 'slates-prompting-gpt-image-2-6')
assert(!currentGuide.text.includes('is retired'), 'a current seat is served without a retirement note')
assert.equal(nearestGuideName(`slates-captions${'s'.repeat(120)}`, guideNames), null, 'a topic past 128 characters is not compared')
assert.equal(nearestGuideName('quux flibbertigibbet', guideNames), null)
assert.equal(resolveGuideTopic('previs-blocking'), null, 'a model id never resolves by nearness')
const prefixOffline = counting()
assert.equal((await run({ topic: 'previs-blocking' }, prefixOffline)).data.topic, 'slates-previs-blocking')
assert.equal(prefixOffline.calls, 0, 'a missing prefix must not reach the cloud')
const typo = await run({ topic: 'slaes-direct-response-ad' })
assert.equal(typo.data.topic, 'slates-direct-response-ad')
assert(typo.text.startsWith('Served slates-direct-response-ad for "slaes-direct-response-ad", the closest guide name.\n\n'), typo.text.slice(0, 120))
assert.equal((await run({ topic: 'motion-overveiw' })).data.topic, 'motion-overview')
const twins = { ...disconnected, cloud: () => ({ get: async () => ({ skills: [{ name: 'slates-captionz', description: 'Fixture captions playbook.', tier: 'paid' }] }) }) }
const tie = await run({ topic: 'slates-captionx' }, twins)
assert.deepEqual(tie.data.tied, ['slates-captions', 'slates-captionz'])
assert(tie.text.startsWith('"slates-captionx" is equally close to slates-captions and slates-captionz;'), tie.text.slice(0, 120))
assert(!('guides' in (await run({ topic: 'camera', query: 'dolly' })).data))
assert((await run({ topic: 'app-manual', query: 'export mp4' })).text.length > 0)

// HyperFrames guides carry the craft for layers; for an ad, every Slates match ranks above every one of them.
for (const query of ['a UGC skincare ad with captions and a lower third', 'a 30 second ad for my app with an end card and captions', 'commercial for a sneaker campaign with kinetic type', 'Facebook ads for my skincare app with captions']) {
  const ranked = names(await run({ query }))
  const firstHf = ranked.findIndex(hf)
  assert(ranked.some(name => !hf(name)), `${query}: no Slates guide matched (${ranked})`)
  assert(firstHf === -1 || ranked.slice(firstHf).every(hf), `${query}: a HyperFrames guide outranks a Slates guide (${ranked})`)
}
assert(names(await run({ query: 'animated lower third GSAP composition for a talking head' })).some(hf), 'a layer brief reaches HyperFrames craft')
// A paged browse lists Slates' guides first, as the unpaged one does.
assert(!names(await run({ limit: 8 })).some(hf), `a browse's first page is Slates' guides (${names(await run({ limit: 8 }))})`)
// A topic retrieves a HyperFrames skill, any of its markdown files or the mapping; an exact name beats an alias.
// The upstream names are still accepted, and answer under the public one.
for (const [topic, key] of [['motion-core', 'motion-core'], ['hyperframes-core', 'motion-core'], ['motion/motion-animation', 'motion-animation'], ['hyperframes/hyperframes-animation', 'motion-animation'], ['MOTION-REGISTRY', 'motion-registry'], ['motion-audio', 'motion-audio'], ['motion-overview', 'motion-overview'], ['motion-animation/transitions/overview.md', 'motion-animation/transitions/overview.md'], ['motion/SLATES-MAPPING.md', 'SLATES-MAPPING.md'], ['hyperframes-mapping', 'SLATES-MAPPING.md']]) {
  const hfOffline = counting()
  const result = await run({ topic }, hfOffline)
  assert.equal(hfOffline.calls, 0, `${topic}: a HyperFrames guide must not reach the cloud`)
  assert.equal(result.data.topic, key, topic)
  assert.equal(result.data.source, 'motion')
  assert(!VENDOR_NAMES.test(result.text), `${topic}: the vendor's name is served`)
  assert(result.text.length > 0 && result.text.length < 9000, `${topic}: card is bounded (${result.text.length})`)
  if (key !== 'SLATES-MAPPING.md') assert(result.text.startsWith(`Motion guide ${key} (Apache-2.0)`), `${topic}: licence header`)
}
const fullCore = await run({ topic: 'motion-core', depth: 'full' })
assert(fullCore.text.endsWith(whiteLabel(HYPERFRAMES_FILES['hyperframes-core']).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim().split(/\r?\n/).at(-1).trim()), 'full depth serves the whole upstream file')
assert.equal(resolveGuideTopic('audio'), 'slates-prompting-seed-audio')
assert.equal((await run({ topic: 'audio' })).data.topic, 'slates-prompting-seed-audio', 'a Slates alias is not captured by a HyperFrames name')

// Private metadata/body only arrive over the authorized cloud client, with no URLs or keys exposed.
const privateName = 'slates-fixture-ad'
const privateDescription = 'Proven perfume advertising workflow for a product campaign.'
const privateBody = `<!-- licensed member private-watermark -->\n---\nname: ${privateName}\ndescription: ${privateDescription}\n---\n# Private playbook\nFixture-only craft.\n## Hook\nLead with the product.`
const calls = []
const member = { ...disconnected, cloud: () => ({ get: async path => {
  calls.push(path)
  if (path === '/members/manifest.json') return { skills: [{ name: privateName, description: privateDescription, tier: 'paid', url: 'https://untrusted.example/?key=never-return-me' }] }
  assert.equal(path, `/members/skills/${privateName}.md?format=json`)
  return { markdown: privateBody }
} }) }
const privateSearch = await run({ query: 'perfume advertising campaign' }, member)
assert(names(privateSearch).includes(privateName))
assert(!JSON.stringify(privateSearch).includes('never-return-me'))
const privateGuide = await run({ topic: privateName, depth: 'full' }, member)
assert.equal(privateGuide.data.tier, 'paid')
assert(privateGuide.text.includes('Lead with the product.'))
assert(!privateGuide.text.includes('private-watermark') && !privateGuide.text.includes('description:'))
for (const status of [401, 402, 404, 503]) {
  const denied = { ...disconnected, cloud: () => ({ get: async () => { throw new SlatesCloudHttpError('sensitive upstream response', status) } }) }
  const result = await run({ query: 'perfume advertising campaign' }, denied)
  assert(!names(result).includes(privateName))
  assert(!JSON.stringify(result).includes('sensitive upstream'))
  assert.notEqual(result.data.memberAccess, 'available')
}
// Entitlement can be revoked after discovery. A failed leaf returns no private content.
const revoked = { ...disconnected, cloud: () => ({ get: async path => {
  if (path === '/members/manifest.json') return { skills: [{ name: privateName, description: privateDescription, tier: 'paid' }] }
  throw new SlatesCloudHttpError('no active skills entitlement', 402)
} }) }
await assert.rejects(run({ topic: privateName, depth: 'full' }, revoked), error => error instanceof SlatesCloudHttpError && error.status === 402)
await assert.rejects(run({ topic: privateName, depth: 'full' }, revoked), error => !error.message.includes('no active skills entitlement') && error.message.includes(privateName))
// A malformed manifest entry is skipped without hiding valid playbooks.
const mixed = { ...disconnected, cloud: () => ({ get: async () => ({ skills: [{ name: '../escape', description: 'x', tier: 'paid' }, { name: privateName, description: privateDescription, tier: 'paid' }] }) }) }
assert(names(await run({ query: 'perfume advertising campaign' }, mixed)).includes(privateName))
// The member check is cached per connection and bounded, so discovery never waits on it twice.
let manifestReads = 0
const counted = { ...disconnected, cloud: () => ({ get: async () => { manifestReads++; throw new SlatesCloudHttpError('no entitlement', 402) } }) }
await run({ query: 'rainy diner' }, counted); await run({ query: 'skincare ad' }, counted)
assert.equal(manifestReads, 1)
// A resolved free guide never reaches the network.
const offline = counting()
assert((await run({ topic: 'seedance-2.5' }, offline)).text.length > 0)
assert.equal(offline.calls, 0, 'a free guide must not reach the cloud')
assert(!Object.hasOwn(SKILLS, privateName))
assert(ALL_OPERATIONS.some(op => op.id === getPromptingGuide.id))
const home = mkdtempSync(join(tmpdir(), 'slates-guide-discovery-home-'))
const noBrain = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--no-brain'], {
  env: { ...process.env, HOME: home, USERPROFILE: home, SLATES_BRAIN_DIR: '' }, stdio: 'inherit', timeout: 30_000,
})
rmSync(home, { recursive: true, force: true })
assert.equal(noBrain.status, 0, `with no brain the Omni Flash topics answer (${noBrain.signal ? `killed by ${noBrain.signal} after the timeout: a loop` : `exit ${noBrain.status}`})`)
// A question reaches the section about it: the guides rank sections with the manual's scorer (prompts/section-rank.ts).
for (const [topic, query, heading] of [
  ['slates-cuts', 'background noise in the voice', '## Check the mix'],
  ['slates-cuts', 'hum', '## Check the mix'],
  ['slates-cuts', 'remove the ums', '## Cut words by the transcript'],
  ['slates-edit-and-iterate', 'make it look like film', '### Grade and match shots'],
  ['slates-model-selection', 'animate a photo', '### video generate'],
]) {
  const { text } = await run({ topic, depth: 'section', query })
  assert(text.startsWith(heading), `${topic}, "${query}": expected ${heading}, got ${text.slice(0, 70)}`)
}
// A layer's page of code is served whole when its section is asked for by name, and left out of every other answer.
const LAYER = 'slates-layer-papercraft'
const layerFull = (await run({ topic: LAYER, depth: 'full' })).text
const layerPage = (await run({ topic: LAYER, depth: 'section', query: 'The composition' })).text
assert(layerPage.length > 10_000 && layerPage.includes('<!doctype html>'), `${LAYER}: its composition is served by name (${layerPage.length} characters)`)
assert(layerFull.length < 5_000 && layerFull.includes('query "The composition"'), `${LAYER}: the full guide leaves the code out and says how to ask for it (${layerFull.length} characters)`)
assert((await run({ topic: LAYER, depth: 'section', query: 'code' })).text.length < 5_000, `${LAYER}: a search does not serve the code`)
// 56-ask real-user playbook discovery ratchet (zero model calls, fixture restored from e803dcc).
const benchmark = JSON.parse(readFileSync(new URL('./brain-eval/routing-cases-56.json', import.meta.url), 'utf8'))
const { top1, top3, top8, misses } = await scoreAsks(benchmark.cases, async ask => names(await run({ query: ask }, freshCtx())))
// Before the floors below, so a week that fails one still reports its numbers.
score({ asks56Top1: top1, asks56Top3: top3, asks56Top8: top8, catalogChars, repeatSearchBytes: repeatBytes, limit1Bytes, misses })
assert(top1 >= BUDGET.guideDiscovery.asks56MinTop1, `56-ask Top-1 is ${top1}/${benchmark.cases.length}, under floor ${BUDGET.guideDiscovery.asks56MinTop1}`)
assert(top3 >= BUDGET.guideDiscovery.asks56MinTop3, `56-ask Top-3 is ${top3}/${benchmark.cases.length}, under floor ${BUDGET.guideDiscovery.asks56MinTop3}`)
assert(top8 >= BUDGET.guideDiscovery.asks56MinTop8, `56-ask Top-8 is ${top8}/${benchmark.cases.length}, under floor ${BUDGET.guideDiscovery.asks56MinTop8}`)

// Out-of-fixture real-world regression asks (guarding against overfitted bare phrase triggers).
{
  const rankOf = (list, name) => {
    const i = list.indexOf(name)
    return i === -1 ? Infinity : i
  }
  const rScreenplay = names(await run({ query: "refine my screenplay's second act" }, freshCtx()))
  assert(rScreenplay.slice(0, 3).includes('slates-script-craft'), `"refine my screenplay's second act": expected slates-script-craft in Top 3, got ${rScreenplay}`)
  const rCafe = names(await run({ query: 'a woman walks past a cafe in the rain, cinematic' }, freshCtx()))
  assert(rCafe.slice(0, 3).includes('slates-cinematic-look'), `"a woman walks past a cafe in the rain, cinematic": expected slates-cinematic-look in Top 3, got ${rCafe}`)
  assert(rankOf(rCafe, 'slates-cinematic-look') < rankOf(rCafe, 'slates-object-wipes'), `"a woman walks past a cafe in the rain, cinematic": expected slates-cinematic-look above slates-object-wipes, got ${rCafe}`)
  const rEnding = names(await run({ query: 'three versions of the ending for my short film' }, freshCtx()))
  assert(rankOf(rEnding, 'slates-one-prompt-film') < rankOf(rEnding, 'slates-ad-variants'), `"three versions of the ending for my short film": expected slates-one-prompt-film above slates-ad-variants, got ${rEnding}`)
  const rNoir = names(await run({ query: 'make a black and white film noir portrait of a detective' }, freshCtx()))
  assert(rNoir.slice(0, 5).includes('slates-cinematic-look'), `"make a black and white film noir portrait of a detective": expected slates-cinematic-look in Top 5, got ${rNoir}`)
  assert(rankOf(rNoir, 'slates-cinematic-look') < rankOf(rNoir, 'slates-layered-effects'), `"make a black and white film noir portrait of a detective": expected slates-cinematic-look above slates-layered-effects, got ${rNoir}`)
}

// Guide IDs are unambiguous even for versioned names and layer presets.
for (const name of found) {
  assert.equal(names(await run({ query: name, limit: 1 }, freshCtx()))[0], name, name)
}
for (const [query, expected] of [
  ['Which workspace holds the clip I saved?', 'slates-project-organization'],
  ['Where did my old photo go?', 'slates-project-organization'],
  ['Keep the same actor across scenes', 'slates-character-identity'],
  ['Her face keeps changing between shots', 'slates-character-identity'],
  ['films themselves', 'slates-ugc-influencer-ad'],
  ['drowning out', 'slates-cuts'],
]) {
  assert.equal(names(await run({ query }, freshCtx()))[0], expected, query)
}

// 25/25 live model IDs Top-1 on both canonical and alias-inclusive bundles (derived from RETIRED_SEATS).
const aliasBundle = { ...SKILLS }
const aliasPairs = {
  'slates-prompting-lip-sync': 'slates-prompting-seedance-2-5',
  'slates-prompting-motion-transfer': 'slates-prompting-seedance-2-5',
  ...Object.fromEntries(
    Object.values(RETIRED_SEATS)
      .filter(seat => seat.oldGuide)
      .map(seat => [seat.oldGuide, resolveGuideTopic(seat.replacement)]),
  ),
}
for (const [oldName, target] of Object.entries(aliasPairs)) {
  if (SKILLS[target]) aliasBundle[oldName] = SKILLS[target].replace(/^name:\s*.+$/m, `name: ${oldName}`)
}
const aliasCatalog = Object.keys(aliasBundle).sort().map(name => {
  const m = /^description:\s*["']?([^\r\n"']+)/m.exec(aliasBundle[name])
  return { name, description: m ? m[1] : name, tier: 'free' }
})
let canonicalModelHits = 0, aliasModelHits = 0
for (const fact of MODEL_FACTS) {
  const expected = resolveGuideTopic(fact.id)
  const r1 = discoverGuides(guideCatalog(SKILLS), SKILLS, fact.id)
  const r2 = discoverGuides(aliasCatalog, aliasBundle, fact.id)
  assert.equal(r1.guides[0]?.name, expected, `canonical model search for ${fact.id}: got ${r1.guides[0]?.name}`)
  assert.equal(r2.guides[0]?.name, expected, `alias-bundle model search for ${fact.id}: got ${r2.guides[0]?.name}`)
  assert.equal(discoverGuides(aliasCatalog, aliasBundle, fact.label).guides[0]?.name, expected, fact.label)
  canonicalModelHits++
  aliasModelHits++
}
assert(canonicalModelHits >= BUDGET.guideDiscovery.modelIdsTop1Required && aliasModelHits >= BUDGET.guideDiscovery.modelIdsTop1Required)

console.log(`Guide discovery: ${found.size} source-matched guides (${HYPERFRAMES_SKILL_NAMES.length} HyperFrames), catalog ${catalogChars} characters (ceiling ${CATALOG_CEILING}), 56-ask ${top1}/${top3}/${top8} (Top-1/3/8), ${canonicalModelHits}/${MODEL_FACTS.length} live model IDs Top-1 (canonical + alias bundle), repeat ${repeatBytes} B, limit:1 ${limit1Bytes} B passed.`)

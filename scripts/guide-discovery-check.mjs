import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { ALL_OPERATIONS, brainFiles, useBrainSource } from '../packages/shared/dist/index.js'
import { getPromptingGuide, nearestGuideName, resolveGuideTopic, retiredModelOfTopic } from '../packages/shared/dist/operations/index.js'
import { SlatesCloudHttpError } from '../packages/shared/dist/clients/cloud.js'
import { HYPERFRAMES_FILES, HYPERFRAMES_SKILL_NAMES } from '../packages/shared/dist/skills/hyperframes-content.js'
import { publicGuideName, whiteLabel } from '../packages/shared/dist/skills/hyperframes.js'
import { PUBLIC_SKILLS_DIR, brainOrSkip } from './brain-source.mjs'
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
// and 17,624 once the two fight playbooks joined (2026-12-25); the ceiling, 17,900, sits a little above it. Raise it only by re-measuring:
// a HyperFrames guide's line is the first sentence of its upstream description, capped at 160 characters.
const CATALOG_CEILING = 17_900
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
// A matched brief still carries every other guide, so the model chooses by meaning, not shared words.
const diner = await run({ query: 'Make a 30 second movie with two friends at a rainy diner' })
assert.equal(diner.data.guides.length + diner.data.rest.length, everyGuide)
assert(!names(diner).includes('slates-prompting-seedance-2-5'), 'a clip duration is not a guide match')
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
console.log(`Guide discovery: ${found.size} source-matched guides (${HYPERFRAMES_SKILL_NAMES.length} HyperFrames), catalog ${catalogChars} characters (ceiling ${CATALOG_CEILING}), natural briefs, ad ranking, pagination, aliases, near-miss names, sections, manual and private access passed.`)

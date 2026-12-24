// What the tools say so a film gets proper sheets, varied shots and its own faces (operations/film-craft.ts):
//   1. an image prompt that is a character sheet written by hand gets an advisory naming the sheet tool, on every tool
//      that takes one, before anything is priced or saved; ordinary prompts, a sheet that is only cited, a prompt the
//      sheet tool built, and a prop or location sheet do not;
//   2. a sheet refused for the sign-in says to have the person sign in, wait and ask again, never to write one by hand;
//   3. the sheet's expression can be chosen, and is not named when it is not; a grim part with no face chosen is asked
//      about before anything is priced or bought;
//   4. a board whose sizes and cameras Slates cannot count says so, and an over-the-shoulder shot counts as a medium.
// Reads the built package: run after `npm run build -w packages/shared`.
import assert from 'node:assert/strict'
import { throughApp } from './desktop-double.mjs'

const { ALL_OPERATIONS } = await import(new URL('../packages/shared/dist/index.js', import.meta.url))
const prompts = await import(new URL('../packages/shared/dist/prompts/index.js', import.meta.url))
const grammar = await import(new URL('../packages/shared/dist/prompts/shot-grammar.js', import.meta.url))
const op = (id) => ALL_OPERATIONS.find((o) => o.id === `slates_${id}`)
const projectId = '00000000-0000-4000-8000-000000000001'
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

// The first four are the openings of prompts an agent really sent on 2026-12-24, past the sheet tool.
const SHEETS = [
  'Character sheet of one person, a very tall, lean man in his thirties, shown on a plain flat mid-grey background: full body from the front on the left, full body from the back in the middle, and on the right a large close-up of his head and shoulders.',
  'Use image 1 for the person, hood and coat, all the same. Character sheet of one person, shown on a plain flat mid-grey background: full body from the front on the left, full body from the back in the middle.',
  'Image 1 is the character: keep the same person, hood and coat. Full body from the front on the left, full body from the back in the middle, and on the right a large close-up of the head, on a plain flat mid-grey background.',
  prompts.buildCharacterIdentityPrompt().replace('A slight natural smile with the teeth just visible', 'A closed, hard mouth'),
  'Create a professional 3D character reference sheet: Mei, 30, noodle chef, red apron, front, side and back views, white background',
  'Character turnaround of an old fisherman in a yellow raincoat, anime style',
  'Three panels side by side of the same woman in a grey hoodie: front view, back view, and a close-up portrait. Neutral background.',
  'Make the character model sheet for Kuma, a huge man in a crimson coat.',
]
const NOT_SHEETS = [
  prompts.buildCharacterIdentityPrompt(),
  `${prompts.buildCharacterIdentityPrompt('a hand-drawn 2D anime look')}. Additional details: keep the scar on the right cheek`,
  prompts.buildEnvironmentEstablishingPrompt(),
  'A prop design sheet of three objects standing apart on a flat dark grey background, each whole and clearly lit: a soup ladle, a yellow bowl and a small radio.',
  'Prop reference sheet: a cook\'s long steel ladle, front view, side view and back view on a plain grey background, no hands.',
  'Location reference sheet of a tiny noodle shop at night: front view from the street, back view from the kitchen, plan on a white background. No people.',
  'Product turnaround of a skincare bottle, front view, side view and back view, white background, a woman\'s hand for scale.',
  'Vehicle model sheet of a 1978 van, front, side and back views on a neutral background.',
  'The woman from the character sheet in image 1 cooks at a tiny noodle counter at night, medium close-up, lit only by the stove flame.',
  'Image 1 is her character identity sheet, several views of the same person. Take her face from the biggest picture in it, and stand her on a wet street at night.',
  'Match her character sheet. She ladles broth, seen from the front, then the camera finds her from behind.',
  'An animator\'s desk at midnight, a character sheet pinned to the wall behind the lamp.',
  'The cook wipes his counter alone, seen from behind through a rain-streaked window, a red lantern the only light.',
  'Three different designs for the seven-year-old daughter of the man in image 1, standing side by side with clear space between them on a plain background.',
  'Four gangsters stand in the open doorway of a tiny noodle shop at night, uneven depths, four different postures, seen from the front.',
  'Head-and-shoulders close-up of a tall man in his thirties, turned slightly to the left, on a plain flat mid-grey background.',
  'A close-up portrait of a woman in a grey hoodie, soft window light from the left, plain wall behind her.',
  'Extreme macro of the back of a steel soup ladle, the shop bent across it, a red lantern burnt out to white.',
]

/** An app that takes every call, and keeps what it was sent. */
function app({ shots = [], variety = null, items = [], refuse } = {}) {
  const sent = []
  const desktop = {
    requireCapability: async () => {},
    hasCapability: async () => false,
    quote: async () => ({ fingerprint: 'fp', items: shots.map((s) => ({ shotId: s.id, code: s.code, name: s.name, model: s.model, credits: 8, blocked: null })) }),
    get: async (path, params) => {
      if (path === '/agent/shots/get') return { shot: shots.find((s) => s.id === params.id) }
      if (path === '/agent/shots') return { shots, variety, varietySummary: '' }
      if (path === '/agent/storyboards') return { storyboards: [{ id: uuid(50) }] }
      if (path === '/agent/assets/image') return { asset_id: params.id, code: 'IMG-A1', label: 'Portrait', file_path: '/tmp/a.png', data: 'AA==', mimeType: 'image/png', bytes: 2 }
      if (path === '/agent/assets') return { assets: [] }
      if (path === '/agent/library') return { items, categories: [{ id: 'people', template: 'person' }, { id: 'places', template: 'location' }, { id: 'props', template: null }] }
      return {}
    },
    post: async (path, body) => {
      if (refuse) throw refuse
      sent.push({ path, body })
      return { shot: { id: shots[0]?.id ?? uuid(9), code: 'SHOT-A', name: 'One' }, success: true, asset: { id: uuid(8) }, results: [] }
    },
  }
  // Every key costs 8, so a quote never stands in the way of what is being checked.
  const cloud = { get: async (path) => ({ models: [{ model: new URL(path, 'http://x').searchParams.get('costKey') ?? 'seedream-5-5-3k', cost_credits: 8 }] }) }
  return { ctx: throughApp({ desktop: () => desktop, cloud: () => cloud }), sent }
}
const kindOf = (r) => r.data?.advisory?.kind

// ── 1. The tools that take an image prompt ──
const generateImage = async (prompt, extra = {}) => {
  const { ctx, sent } = app()
  const r = await op('generate_image').run({ projectId, prompt, model: 'seedream-5-5', aspectRatio: '16:9', resolution: '3k', ...extra }, ctx).catch((error) => ({ data: { error } }))
  return { r, sent }
}
for (const prompt of SHEETS) {
  const { r, sent } = await generateImage(prompt, { confirm: true, approvedCredits: 8 })
  assert.equal(kindOf(r), 'handwritten-character-sheet', `slates_generate_image lets a hand-written sheet through: ${prompt.slice(0, 80)}`)
  assert.equal(sent.length, 0, 'an advised sheet was sent')
  assert.match(r.data.message, /slates_generate_character_identity[\s\S]*confirmAdvisory=true/, 'the advisory names the sheet tool and the way on')
}
for (const prompt of NOT_SHEETS) {
  assert.notEqual(kindOf((await generateImage(prompt)).r), 'handwritten-character-sheet', `an ordinary prompt is taken for a sheet: ${prompt.slice(0, 80)}`)
}
assert.notEqual(kindOf((await generateImage(SHEETS[0], { confirmAdvisory: true })).r), 'handwritten-character-sheet', 'confirmAdvisory does not carry slates_generate_image on')

{
  const { ctx, sent } = app()
  const advised = await op('create_shot').run({ projectId, prompt: SHEETS[0] }, ctx)
  assert.equal(kindOf(advised), 'handwritten-character-sheet', 'slates_create_shot saves a hand-written sheet as a Shot')
  assert.equal(sent.length, 0, 'the advised Shot was saved')
  assert.notEqual(kindOf(await op('create_shot').run({ projectId, prompt: SHEETS[0], confirmAdvisory: true }, ctx)), 'handwritten-character-sheet')
  assert.equal(sent.length, 1, 'confirmAdvisory does not save the Shot')
  await op('create_shot').run({ projectId, prompt: NOT_SHEETS.at(-1) }, ctx)
  assert.equal(sent.length, 2, 'an ordinary Shot is not saved')
}
{
  const shot = (n, rawPrompt) => ({ id: uuid(20 + n), projectId, code: `SHOT-${'AB'[n]}`, name: 'x', model: 'seedream-5-5', rawPrompt, composedPrompt: rawPrompt, cuts: 1, referenceCount: 0, references: [], params: {} })
  const shots = [shot(0, SHEETS[0]), shot(1, NOT_SHEETS.at(-1))]
  const fire = (list, extra) => { const a = app({ shots: list }); return op('generate_from_shots').run({ shotIds: list.map((s) => s.id), projectId, ...extra }, a.ctx).then((r) => ({ r, sent: a.sent })) }
  const quoted = await fire(shots)
  assert.equal(kindOf(quoted.r), 'handwritten-character-sheet', 'the Shots quote does not carry the advisory')
  assert.deepEqual(quoted.r.data.advisory.shotCodes, ['SHOT-A'], 'the advisory names the sheet Shot alone')
  assert.match(quoted.r.text, /SHOT-A reads like a character sheet/)
  const confirmed = await fire(shots, { confirm: true, fingerprint: 'fp' })
  assert.equal(confirmed.r.data.requires_advisory_confirm, true, 'a confirmed hand-written sheet is not held')
  assert.equal(confirmed.sent.length, 0)
  assert.equal((await fire(shots, { confirm: true, fingerprint: 'fp', confirmAdvisory: true })).sent.length, 1, 'confirmAdvisory does not carry the Shots on')
  assert.equal(kindOf((await fire([shots[1]])).r), undefined, 'an ordinary Shot is advised')
}

// The two that draw on the person's own plan: the same words, and what the sheet tool would cost them instead.
for (const [id, extra] of Object.entries({ generate_chatgpt_image: { requestId: uuid(70) }, generate_antigravity_image: {} })) {
  const make = async (prompt, more = {}) => {
    const { ctx, sent } = app()
    const r = await op(id).run(op(id).input.parse({ projectId, prompt, ...extra, ...more }), ctx)
    return { r, sent }
  }
  const advised = await make(SHEETS[0])
  assert.equal(kindOf(advised.r), 'handwritten-character-sheet', `slates_${id} lets a hand-written sheet through`)
  assert.equal(advised.sent.length, 0, `slates_${id} sent an advised sheet`)
  assert.match(advised.r.data.message, /slates_generate_character_identity[\s\S]*confirmAdvisory=true[\s\S]*spends Slates credits/, `slates_${id} does not say what the other way costs`)
  const goes = await make(SHEETS[0], { confirmAdvisory: true })
  assert.equal(goes.sent.length, 1, `confirmAdvisory does not carry slates_${id} on`)
  assert.equal('confirmAdvisory' in goes.sent[0].body, false, `slates_${id} sends the app a field it does not know`)
  assert.equal((await make(NOT_SHEETS.at(-1))).sent.length, 1, `slates_${id} stops an ordinary prompt`)
}

// ── 2 and 3. The sheet tool ──
const sheetInput = { characterId: uuid(2), projectId, baseAssetId: uuid(3), confirm: true, approvedCredits: 8 }
{
  const signedOut = Object.assign(new Error('You are signed out, so nothing was made or charged. Sign in at Settings → Account, then try again.'), { status: 401 })
  const said = await op('generate_character_identity').run(sheetInput, app({ refuse: signedOut }).ctx).then(() => '', (e) => e.message)
  assert.match(said, /Sign in at Settings → Account/, 'the refusal keeps how to sign in')
  assert.match(said, /Do not write a character sheet prompt by hand/, 'a signed-out sheet does not say what not to do instead')
  // Every way the sign-in can be missing gives the agent its next step: the person signs in, it waits, it asks again.
  const ways = [signedOut, Object.assign(new Error('slates-api rejected the auth token (401).'), { status: 401 }), Object.assign(new Error('No cloud key.'), { code: 'CLOUD_TOKEN_MISSING' }), Object.assign(new Error('Slates is signed out, so it closed to AI tools.'), { code: 'DESKTOP_SERVER_MISSING' })]
  for (const refuse of ways) {
    const told = await op('generate_character_identity').run(sheetInput, app({ refuse }).ctx).then(() => '', (e) => e.message)
    assert.match(told, /tell the person that the character sheet needs Slates open and signed in[\s\S]*wait for them[\s\S]*Then call slates_generate_character_identity again[\s\S]*Do not write/, `no way forward after: ${refuse.message}`)
  }
  // Signed out before the price is read (clients/account.ts): the same.
  const noAccount = { requireCapability: async () => {}, hasCapability: async (cap) => cap === 'account-read', get: async () => ({ signedIn: false }) }
  const unpriced = await op('generate_character_identity').run(sheetInput, { desktop: () => noAccount, cloud: () => { throw new Error('no key') } }).then(() => '', (e) => e.message)
  assert.match(unpriced, /Sign in to the app[\s\S]*Do not write a character sheet prompt by hand/, 'an unpriced sheet for want of an account does not say what not to do instead')
  const other = await op('generate_character_identity').run(sheetInput, app({ refuse: new Error('Character not found') }).ctx).then(() => '', (e) => e.message)
  assert.equal(other, 'Character not found', 'another refusal is left alone')

  const notesFor = async (extra) => {
    const { ctx, sent } = app()
    const parsed = op('generate_character_identity').input.parse({ ...sheetInput, ...extra })
    await op('generate_character_identity').run(parsed, ctx)
    return sent.at(-1).body.userNotes
  }
  assert.equal(await notesFor({}), undefined, 'a sheet with no expression named still sends one')
  assert.equal(await notesFor({ userNotes: 'keep the scar' }), 'keep the scar')
  assert.equal(
    await notesFor({ expression: 'a closed, hard mouth.', userNotes: 'keep the scar' }),
    'Expression in the portrait: a closed, hard mouth. This replaces the slight natural smile. keep the scar',
    'the chosen expression does not reach the app'
  )
  assert.match(prompts.buildCharacterIdentityPrompt(), /slight natural smile with the teeth just visible/, 'the default is no longer the smile the expression replaces')
}

// ── 3a. A grim part, and nobody chose the face ──
{
  const ask = async (item, extra = {}) => {
    const { ctx, sent } = app({ items: [{ id: uuid(2), categoryId: 'people', kind: 'thing', ...item }] })
    return { r: await op('generate_character_identity').run({ ...sheetInput, ...extra }, ctx), sent }
  }
  const GRIM = [{ name: 'Grim Noodle Cook', description: '' }, { name: 'Kuma', description: 'A huge man in a crimson coat, scowling.' }, { name: 'The Boss', description: 'villain, fifties' }, { name: 'Rei', description: 'cold-eyed woman' }, { name: 'Ana', description: 'an ANGRY dockworker' }]
  for (const item of GRIM) {
    for (const extra of [{}, { confirm: undefined, approvedCredits: undefined }]) {
      const { r, sent } = await ask(item, extra)
      assert.equal(r.data.requires_clarification, true, `a smiling sheet is priced or bought for: ${item.name}, ${item.description}`)
      assert.match(r.data.message, /0 credits spent[\s\S]*expression/, 'the question does not say nothing was spent, or what to pass')
      assert.equal(sent.length, 0, 'it was bought')
    }
    assert.equal((await ask(item, { expression: 'a slight natural smile' })).sent.length, 1, 'a chosen smile does not go through')
  }
  for (const item of [{ name: 'Mei', description: 'noodle chef, 30, warm' }, { name: 'Sten', description: 'dresses for cold weather, a hangar mechanic' }, { name: 'Pilgrim', description: 'a pilgrim on the road' }]) {
    assert.equal((await ask(item)).sent.length, 1, `an ordinary character is asked about: ${item.name}`)
  }
  // A place and a prop have no face (review 11, Y-2): a sheet of either is made without the question.
  for (const [categoryId, name] of [['places', 'The sinister mill'], ['props', 'A grim iron mask'], ['gone', 'The stern statue']]) assert.equal((await ask({ categoryId, name })).sent.length, 1, `${name} is asked for a face`)
  assert.equal((await ask(GRIM[0], { userNotes: 'mouth shut, no smile' })).sent.length, 1, 'a face named in userNotes is asked for again')
  // Asking again for a sheet already bought is never held up (an app that keeps request ids).
  const { ctx } = app({ items: [{ id: uuid(2), categoryId: 'people', ...GRIM[0] }] }), desktop = ctx.desktop()
  const again = await op('generate_character_identity').run({ ...sheetInput, requestId: uuid(71) }, { ...ctx, desktop: () => ({ ...desktop, hasCapability: async () => true }) })
  assert.equal(again.data.requires_clarification, undefined, 'asking again for a sheet already bought is held up')
}

// ── 3b. The answer never comes: Slates closed after the yes ──
{
  // Only a call that writes may have been done (review 11, Y-6).
  const { createServer } = await import('node:http')
  const { SlatesDesktopClient } = await import(new URL('../packages/shared/dist/clients/desktop.js', import.meta.url))
  const server = createServer((req) => req.socket.destroy())
  await new Promise((up) => server.listen(0, '127.0.0.1', up))
  const real = new SlatesDesktopClient({ token: 'x', port: server.address().port }), lost = (call) => call.then(() => assert.fail('it was answered'), (error) => error)
  for (const [what, call] of Object.entries({
    'reading a timeline': () => real.get('/agent/timeline'), 'measuring sound': () => real.post('/agent/timeline/audio-analysis', {}), 'a quote': () => real.post('/agent/generation/video-quote', {}), 'the v2v quote': () => real.post('/agent/timeline/v2v/quote', {}),
  })) {
    const error = await lost(call())
    assert.match(error.message, /^Slates closed while it was being read, and reading changes nothing\. Open the Slates app and ask again/, what); assert.doesNotMatch(error.message, /may have been done/, what); assert.equal(error.cutOff, false, what)
  }
  for (const path of ['/agent/timeline/cut-transcript', '/agent/generation/video', '/agent/assets/delete']) { const error = await lost(real.post(path, {})); assert.match(error.message, /may have been done/, path); assert.equal(error.cutOff, true, path) }
  await new Promise((down) => { server.close(down); server.closeAllConnections() })
}
{
  const { createServer } = await import('node:http')
  const { SlatesDesktopClient } = await import(new URL('../packages/shared/dist/clients/desktop.js', import.meta.url))
  const tools = { generate_character_identity: sheetInput, generate_environment_plate: { environmentId: uuid(2), projectId, baseAssetId: uuid(3), confirm: true, approvedCredits: 8 } }
  for (const [id, input] of Object.entries(tools)) {
    const got = []
    let answer = null
    // It takes the paid request, and the line drops, ended by a closed app or reset by a crashed one.
    const server = createServer((req, res) => { let body = ''; req.on('data', (d) => { body += d }).on('end', () => { got.push(JSON.parse(body)); if (answer) res.end(JSON.stringify(answer)); else if (id === 'generate_environment_plate') req.socket.resetAndDestroy(); else req.socket.destroy() }) })
    await new Promise((up) => server.listen(0, '127.0.0.1', up))
    const { port } = server.address(), real = new SlatesDesktopClient({ token: 'x', port })
    const ask = async (more = {}, safe = true) => {
      const { ctx } = app(), fake = ctx.desktop()
      const desktop = { ...fake, hasCapability: async (cap) => (cap === 'sheet-requests' ? safe : fake.hasCapability(cap)), post: (path, body) => real.post(path, body) }
      return op(id).run(op(id).input.parse({ ...input, ...more }), { ...ctx, desktop: () => desktop }).then((r) => ({ text: r.text }), (e) => ({ error: e.message }))
    }
    const lost = await ask()
    assert.equal(got.length, 1, `slates_${id}: ${lost.error}`)
    assert.match(lost.error, /^Slates closed before it answered[\s\S]*may already be bought[\s\S]*look first/, `slates_${id} does not say to look first: ${lost.error}`)
    assert.doesNotMatch(lost.error, /same input|signed in|open the Slates app and retry/i, `slates_${id} says to buy it again: ${lost.error}`)
    const named = /requestId=([0-9a-f-]{36})/.exec(lost.error)?.[1]
    assert.equal(named, got[0].requestId, `slates_${id} names another requestId than the one it sent`)
    answer = { success: false, status: 'processing', generationId: named }
    const again = await ask({ requestId: named })
    assert.equal(got[1].requestId, named, 'the retry is another purchase'); assert.match(again.text, /bought and still being made[\s\S]*do not start another/)
    // 1.6.26 keeps no request ids: it is told to look and to ask, and never offered a way that would pay twice.
    answer = null
    const older = await ask({}, false)
    assert.match(older.error, /look first[\s\S]*ask the person before you make another/); assert.doesNotMatch(older.error, /requestId=/); assert.equal(got[2].requestId, undefined)
    const blind = await ask({ requestId: named }, false)
    assert.match(blind.error, /Nothing was made or charged/); assert.equal(got.length, 3, 'an app that cannot look a requestId up is sent a second purchase')
    // Never reached at all: nothing was bought, so asking again is safe.
    await new Promise((down) => { server.close(down); server.closeAllConnections() })
    const closed = await ask()
    assert.match(closed.error, /not reachable/); assert.doesNotMatch(closed.error, /already be bought/)
  }
}

// ── 4. The counts ──
{
  const variety = (sizes, cameras, cuts = 34) => ({ cuts, generations: cuts, runtimeSeconds: 100, cutsWithoutDuration: 0, shotSizes: sizes, cameraMoves: cameras, runs: [], overLongLines: [], words: 0, wordBudget: null })
  const list = async (v) => (await op('list_shots').run({ projectId }, app({ variety: v }).ctx)).text
  assert.match(await list(variety([{ bucket: 'other', count: 34 }], [{ bucket: 'other', count: 34 }])),
    /34 of 34 cut\(s\) have no shot size Slates can count, 34 of 34 cut\(s\) have no camera Slates can count[\s\S]*slates_update_shot/, 'a board of blank sizes and cameras says nothing')
  const partly = await list(variety([{ bucket: 'wide', count: 32 }, { bucket: 'other', count: 2 }], [{ bucket: 'static', count: 34 }]))
  assert.match(partly, /2 of 34 cut\(s\) have no shot size/)
  assert.doesNotMatch(partly, /no camera/)
  assert.match(partly, /medium over-the-shoulder/, 'an app that does not count over-the-shoulder is not told how to be counted')
  assert.doesNotMatch(await list(variety([{ bucket: 'wide', count: 34 }], [{ bucket: 'static', count: 34 }])), /NOT COUNTED/)
}

for (const [words, size] of Object.entries({ 'over-the-shoulder': 'medium', 'Over the shoulder, her side': 'medium', "over the villain's shoulder": 'medium', 'over-the-shoulder close-up': 'close', 'wide, over his shoulder': 'wide', OTS: 'other' })) {
  assert.equal(grammar.bucketShotSize(words), size, `"${words}" counts as ${grammar.bucketShotSize(words)}`)
}
assert.equal(grammar.bucketCameraMove('over-the-shoulder'), 'other', 'where the camera sits is counted as a handheld move')
assert.equal(grammar.bucketCameraMove('over the shoulder, slow push in'), 'push')
assert.equal(grammar.bucketCameraMove('shoulder rig'), 'handheld')

console.log(`✓ film craft: ${SHEETS.length} hand-written sheets advised on five tools and ${NOT_SHEETS.length} other prompts left alone; the sheet tool's refusal, expression and default; blank sizes and cameras named`)

// The price a caller confirms is the price that is billed: the ops ask the DESKTOP what a job costs,
// send the request in a body, hold the submission to the quote, and refuse what the desktop would trim.
// The real desktop client runs here against an HTTP server on a local port that answers as the
// desktop's agent routes do; no app, provider or network is reached.
//
//   1  quote requests ride a JSON body where the desktop advertises 'quote-post'; an older desktop
//      gets the query, and a query too long to send is refused in words, never a bare 431
//   2  slates_generate_video takes its key and credits from /agent/generation/video-quote on every
//      model and sends them back as maxCredits; a higher price after confirm runs nothing
//   2b on every op that quotes, a confirm with no approvedCredits is a yes to no price: it quotes again and sends nothing, however small the price
//   3  slates_edit_image confirms the key for the ratio the desktop resolved from the picture
//   4  a lip-sync on uploaded audio is priced on the measured track, never on a one-block floor, and the two
//      tools send the desktop the credits they are held to (maxCredits): a dearer measure runs nothing; where the
//      host has its own spending decision (ctx.spend) the ceiling and the quote come from it, never the input, and
//      a withdrawn approval sends nothing
//   5  a partial image batch reports what the saved images cost
//   6  an asset id from another project is a miss; a timeline clip may point into one
//   7  references over a model's cap are refused before any spend, and the caps come from the rows
//   8  slates_list_assets shows a clip's length
//   9  a board batch whose call timed out is asked for again under one requestId: paid once, and the first run answers;
//      a desktop without 'shot-orders' is never sent a second batch. With background: true a take that outlasts any
//      wait still answers at once, with the ids to follow and the words that it is being made
//  10  an order the desktop says is placed is fetched with no second price form, through the MCP server's consent gate;
//      the same id under another tool, or on a desktop without 'order-lookup', is asked about as before
//  11  one sign-in: with the app signed in, every tool prices, asks and sends with no key, with an ended key and with
//      another account's, always at the app's account's price; signed out nothing is sent and the key never stands in;
//      a call with no project is the key's; an app before 'account-read' (1.6.26) quotes what it can and says to update.
//      An answer the key gave says it is the key's account; an app that is open and does not answer is not waited for
//  12  a quote names its account and a yes given under another is quoted again under a new requestId, nothing sent, for every paid tool and for
//      Shots alike, named or remembered by the connection, however many yeses wait and whatever is asked between them; the paid call names the account to the app; an app before
//      'approved-account' carries on as before. A yes nobody can tie to the paying account is asked for again. One account
//      has one mark, from the app and from the key; no yes is sent while the app or the server cannot say who pays
//
// Runs against the built packages (npm run build -w packages/shared -w packages/mcp first).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { accountRead, connection, noKey } from './desktop-double.mjs'
import { desktopSource } from './desktop-source.mjs'
import { SlatesCloudHttpError } from '../packages/shared/dist/clients/cloud.js'
import { SlatesDesktopClient, MAX_GET_URL_LENGTH } from '../packages/shared/dist/clients/desktop.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { confirmGate, personAt, runWithConsent } from '../packages/mcp/dist/confirm-gate.js'
import { operationNamed, prepareOperation, SlatesAccount, toolDefinition } from '../packages/shared/dist/index.js'
import * as operations from '../packages/shared/dist/operations/index.js'
import {
  getMe, getCreditBalance, getGenerationStatus, listAvailableModels,
  listShots, generateVideo, editVideo, editImage, generateImage, getAsset, editCut, listAssets,
  imageStudio, upscaleImage, generateAntigravityImage, setAppSettings, estimateGenerationCost, generateFromShots,
  videoCostKey, imageCostKey, IMAGE_MODELS, VIDEO_MODELS,
} from '../packages/shared/dist/operations/index.js'
import { MODEL_CAPABILITIES, maxIngredientImagesFor } from '../packages/shared/dist/prompts/model-capabilities.js'

// Every capability the current desktop advertises, read from its source, so a fake "current desktop"
// is never a hand-typed list. In single-repo CI (where ../slate is absent and desktopSource permits skipping),
// fall back to the capability tokens checked by shared ops/client so every runtime assertion still executes.
const serverPath = desktopSource('src/main/agent/server.ts')
let ALL_CAPS
if (existsSync(serverPath)) {
  const serverSrc = readFileSync(serverPath, 'utf8')
  ALL_CAPS = [...(/const AGENT_CAPABILITIES = \[([\s\S]*?)\] as const/.exec(serverSrc)?.[1] ?? '').replace(/\/\/[^\r\n]*/g, '').matchAll(/'([^']+)'/g)].map((m) => m[1])
  for (const cap of ['quote-post', 'video-quote', 'edit-image-quote', 'kling-4-5']) {
    assert.ok(ALL_CAPS.includes(cap), `the desktop advertises ${cap}`)
  }
} else {
  console.warn(`quote-ops: sibling repo ../slate is not on disk — reading checked capabilities from shared sources instead of ${serverPath}`)
  // Every file of it: a capability asked for in a file nobody listed here failed this check on GitHub alone.
  const shared = new URL('../packages/shared/src/', import.meta.url)
  const sharedSrc = readdirSync(shared, { recursive: true }).filter((p) => p.endsWith('.ts'))
    .map((p) => readFileSync(new URL(p.replaceAll('\\', '/'), shared), 'utf8')).join('\n')
  ALL_CAPS = [...new Set([...sharedSrc.matchAll(/(?:require|has)Capability\(\s*'([^']+)'/g)].map((m) => m[1]))]
  for (const cap of ['quote-post', 'video-quote', 'edit-image-quote', 'kling-4-5']) {
    assert.ok(ALL_CAPS.includes(cap), `shared sources check ${cap}`)
  }
}

// ── 0 (static). Every paid send of a billable op is held to the host's approval as it goes ──
// The Director withdraws a plan while an op is still pricing (the user steers or stops); an op that awaited a quote
// and then posted anyway spent on a withdrawn plan. So each billable op's paid `.post` (any post but a quote route's)
// must follow an `approvedSpend(ctx` with no await between them but the post's own.
function unheldSends(source) {
  const lines = source.split('\n')
  const starts = lines.flatMap((line, i) => (/^(export )?const \w+\s*:\s*Operation\b/.test(line) ? [i] : []))
  const found = []
  starts.forEach((start, k) => {
    const chunk = lines.slice(start, starts[k + 1] ?? lines.length).join('\n')
    if (!/\bbillable: true\b/.test(chunk)) return
    const name = /const (\w+)/.exec(lines[start])[1]
    for (const post of chunk.matchAll(/\.post\s*[<(]/g)) {
      const path = /\(\s*['`]([^'`]*)['`]/.exec(chunk.slice(post.index, post.index + 800))?.[1] ?? ''
      if (/quote/.test(path)) continue
      const held = chunk.lastIndexOf('approvedSpend(ctx', post.index)
      const between = held < 0 ? null : chunk.slice(held, post.index).replace(/\bawait\s+[\w.()]+\s*$/, '')
      if (between === null || /\bawait\b/.test(between)) found.push(`${name} → ${path || '(unnamed route)'}`)
    }
  })
  return found
}
{
  const op = (body) => `export const x: Operation<{}> = {\n  billable: true,\n  async run(input, ctx) {\n${body}\n  },\n}\n`
  assert.deepEqual(unheldSends(op("    await desktop.post('/agent/generation/x', {})")), ['x → /agent/generation/x'], 'self-test: a send with no approvedSpend')
  assert.deepEqual(unheldSends(op("    approvedSpend(ctx)\n    await desktop.requireCapability('y', 'y')\n    await desktop.post('/agent/generation/x', {})")).length, 1, 'self-test: an await between the check and the send')
  assert.deepEqual(unheldSends(op("    const q = await desktop.post('/agent/generation/x-quote', {})\n    const approved = approvedSpend(ctx, input)\n    const r = await ctx.desktop().post<{ a: 1 }>('/agent/generation/x', {})")), [], 'self-test: a quote post, then a held send')
  const unheld = unheldSends(readFileSync(new URL('../packages/shared/src/operations/index.ts', import.meta.url), 'utf8'))
  assert.deepEqual(unheld, [], `A billable op sends without checking the host's approval right before it:\n  ${unheld.join('\n  ')}\nCall approvedSpend(ctx) immediately before the paid send, after the op's last await, so a withdrawn plan sends nothing.`)
}

/** A desktop on a local port. `routes` maps "METHOD /path" to (payload) => answer; `requests` records every call. */
const servers = []
async function desktop(routes, { without = [], withCaps = [] } = {}) {
  const requests = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    let raw = ''
    req.setEncoding('utf8') // a character split across two chunks stays whole
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', async () => {
      const send = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)) }
      if (url.pathname === '/agent/healthz') return send(200, { ok: true, agentApiVersion: 2, capabilities: [...new Set([...ALL_CAPS, ...withCaps])].filter(c => !without.includes(c)) })
      const key = `${req.method} ${url.pathname}`
      const payload = req.method === 'GET' ? Object.fromEntries(url.searchParams) : (raw ? JSON.parse(raw) : null)
      requests.push({ key, payload, account: req.headers['x-slates-approved-account'] })
      // A stand-in that holds no orders says so, as the app does for an id it never saw.
      const route = routes[key] ?? (key.startsWith('GET /agent/orders/') ? () => ({ ordered: false }) : undefined)
      if (!route) return send(404, { error: `no route ${key}` })
      try { send(200, await route(payload)) } catch (error) { send(400, { error: error.message }) }
    })
  })
  // Windows can assign an ephemeral port Fetch forbids. Ask Fetch before handing that port to the client.
  for (;;) {
    await new Promise((done) => server.listen(0, '127.0.0.1', done))
    try {
      const probe = await fetch(`http://127.0.0.1:${server.address().port}/agent/healthz`)
      await probe.body.cancel()
      break
    } catch (error) {
      await new Promise((done) => server.close(done))
      if (error.cause?.message !== 'bad port') throw error
    }
  }
  servers.push(server)
  const client = new SlatesDesktopClient({ token: 'check', port: server.address().port })
  return { routes, requests, client, asksAccount: !without.includes('account-read'), sent: (key) => requests.filter((r) => r.key === key).map((r) => r.payload) }
}
/** A registry that prices any key asked by name; `prices` overrides, `each` is the default. */
const cloud = (prices = {}, each = 7) => ({
  get: async (path) => {
    const key = new URL(path, 'http://x').searchParams.get('costKey')
    return { models: key ? [{ model: key, cost_credits: prices[key] ?? each }] : Object.entries(prices).map(([model, cost_credits]) => ({ model, cost_credits })) }
  },
})
/** The mark an account's quotes carry. */
const markOf = (user) => createHash('sha256').update(`approved-account:${user}`).digest('hex').slice(0, 12)
/** The app is signed in and answers what `registry` answers; the agent holds no key unless one is given. An app without
 *  'account-read' is never asked, so its agent keeps the key it needs there. */
const ctxFor = (d, registry = cloud(), key = d.asksAccount ? null : registry) => ({
  desktop: () => { d.routes['GET /agent/account/read'] = accountRead(registry); return d.client },
  cloud: key ? () => key : noKey,
})

{
  const projectId = '95427315-6cfe-4b59-ab53-d218ad602547'
  const shot = { id: 'a9547315-6cfe-4b59-ab53-d218ad602547', projectId, code: 'SHOT-A1', name: 'Opening' }
  const other = { ...shot, id: 'b9547315-6cfe-4b59-ab53-d218ad602547', code: 'SHOT-A2' }
  const quoteRoute = 'POST /agent/shots/quote'
  const d = await desktop({
    'POST /agent/shots': () => ({ shot }),
    'GET /agent/shots/get': () => ({ shot }),
    'POST /agent/shots/update': () => ({ shot }),
    'POST /agent/shots/split': () => ({ first: shot, second: other }),
    [quoteRoute]: ({ input }) => ({
      total: 19,
      items: input.shotIds.map(id => ({
        shotId: id, code: id === shot.id ? shot.code : other.code, model: 'kling-3',
        credits: id === shot.id ? 19 : null, blocked: id === shot.id ? null : 'Add a first frame.',
      })),
    }),
  })
  try {
    const ctx = ctxFor(d)
    const shotInput = { projectId, name: shot.name, prompt: 'An opening shot' }
    const created = await operations.createShot.run(shotInput, ctx)
    assert.match(created.text, /SHOT-A1: 19 credits/)
    const split = await operations.splitShot.run({ shotId: shot.id }, ctx)
    assert.match(split.text, /SHOT-A1: 19 credits; SHOT-A2: Add a first frame\./)
    await operations.updateShot.run({ projectId, shotId: shot.id, name: 'New name' }, ctx)
    assert.deepEqual(d.sent(quoteRoute), [
      { input: { projectId, shotIds: [shot.id] } },
      { input: { projectId, shotIds: [shot.id, other.id] } },
    ])
    const shots = Array.from({ length: 6 }, (_, index) => ({ ...shot, id: `made-${index}`, code: `SHOT-B${index + 1}` }))
    d.routes['POST /agent/script/break'] = () => ({ shots, shotIds: shots.map(row => row.id) })
    d.routes[quoteRoute] = ({ input }) => ({
      total: 0.45,
      items: input.shotIds.map(id => ({ shotId: id, model: 'kling-3', credits: 19 })),
    })
    const brokenDown = await operations.breakScriptIntoShots.run({ storyboardId: projectId }, ctx)
    assert.match(brokenDown.text, /114 credits for the set/)
    assert.doesNotMatch(brokenDown.text, /0\.45 credits/)
    d.routes[quoteRoute] = () => { throw new Error('Quote unavailable') }
    const saved = await operations.createShot.run(shotInput, ctx)
    assert.deepEqual(saved.data, shot)
    assert.doesNotMatch(saved.text, /credits|unavailable/)
    console.log('quote-ops: Shot writes show one desktop quote, skip rename and survive a failed quote')
  } finally {
    await new Promise(done => servers.pop().close(done))
  }
}

const projectId = '11111111-1111-4111-8111-111111111111'
const otherProject = '33333333-3333-4333-8333-333333333333'
const id = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`
const assets = [
  { id: id(1), code: 'IMG-A1', type: 'image', projectId },
  { id: id(2), code: 'VID-V1', type: 'video', projectId, duration: 14.6 },
  { id: id(3), code: 'AUD-S1', type: 'audio', projectId, duration: 3.25 },
  ...Array.from({ length: 40 }, (_, i) => ({ id: id(100 + i), code: `IMG-B${i}`, type: 'image', projectId })),
]
const foreign = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' // an asset of otherProject
const assetRoutes = { 'GET /agent/assets': () => ({ assets }) }

try {
  // ── 1. quote requests ride a body ─────────────────────────────────────────
  {
    const shots = Array.from({ length: 400 }, (_, i) => ({ id: id(1000 + i), code: `SHOT-${i}`, name: `Shot ${i}`, model: 'seedance-2.5' }))
    const board = {
      'GET /agent/shots': () => ({ shots, variety: null, varietySummary: '' }),
      'POST /agent/shots/quote': ({ input }) => ({ items: input.shotIds.map((shotId) => ({ shotId, credits: 1 })) }),
      'GET /agent/shots/quote': ({ input }) => ({ items: JSON.parse(input).shotIds.map((shotId) => ({ shotId, credits: 1 })) }),
    }
    const current = await desktop(board)
    const listed = await listShots.run({ projectId }, ctxFor(current))
    assert.deepEqual(current.sent('POST /agent/shots/quote').map((p) => p.input.shotIds.length), [400], 'a 400-Shot board is quoted in one request, in the body')
    assert.deepEqual(current.sent('GET /agent/shots/quote'), [], 'and nothing rides the URL')
    assert.match(listed.text, /^400 shot\(s\)/)

    const older = await desktop(board, { without: ['quote-post'] })
    await assert.rejects(listShots.run({ projectId }, ctxFor(older)), /too long to send to this version of Slates.*Update Slates/s,
      'a query past the safe length is refused in words')
    assert.deepEqual(older.sent('GET /agent/shots/quote'), [], 'before any request is made')
    shots.length = 5
    await listShots.run({ projectId }, ctxFor(older))
    assert.deepEqual(older.sent('GET /agent/shots/quote').map((p) => JSON.parse(p.input).shotIds.length), [5], 'an older desktop still reads a short quote from the query')
    assert.deepEqual(older.sent('POST /agent/shots/quote'), [], 'and is never sent a body it would not read')

    // The client's own guard, on any GET.
    await assert.rejects(current.client.get('/agent/assets', { projectId: 'x'.repeat(MAX_GET_URL_LENGTH) }), /too long to send/)
    const opsSrc = readFileSync(new URL('../packages/shared/src/operations/index.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(opsSrc, /\.get(?:<[^(]*>)?\(\s*'[^']*quote'[^)]*JSON\.stringify/, 'no op sends a quote request as JSON in a query string')
    assert.doesNotMatch(opsSrc, /QUOTE_CHUNK/, 'and none splits a board to fit a URL')
    console.log('quote-ops: a 400-Shot board is quoted in one body; an older desktop reads a short query and a long one is refused in words')
  }

  // ── 2a. a video edit names the credits its confirm approves, and is sent held to them ──
  {
    let answer = { success: true, background: true, generationId: 'gen-edit' }
    let price = 60
    const d = await desktop({ ...assetRoutes, 'POST /agent/generation/edit-video': () => answer })
    const prices = { get: async (path) => {
      const key = new URL(path, 'http://x').searchParams.get('costKey') ?? 'seedance-2.5-edit-720p-15s'
      return { models: [{ model: key, cost_credits: price * 2 / 3, list_credits: price }] }
    } }
    const ctx = ctxFor(d, prices)
    const call = { projectId, model: 'seedance-2.5-edit', prompt: 'Make it a rainy night.', videoResolution: '720p', sourceVideoAssetId: 'VID-V1', background: true }
    const sent = () => d.sent('POST /agent/generation/edit-video')

    const preflight = await editVideo.run(call, ctx)
    assert.deepEqual([preflight.data.requires_confirm, preflight.data.approvedCredits], [true, 60], 'the edit quote names the credits to approve, in the unit the desktop holds')
    assert.match(preflight.text, /confirm=true, approvedCredits=60/)
    await editVideo.run({ ...call, confirm: true, approvedCredits: 60 }, ctx)
    assert.equal(sent().at(-1).maxCredits, 60, 'the edit is sent with the approved credits as its ceiling')
    price = 63
    const dearer = await editVideo.run({ ...call, confirm: true, approvedCredits: 60 }, ctx)
    assert.deepEqual([dearer.data.quote_exceeded, dearer.data.approvedCredits, sent().length], [true, 63, 1], 'a price above the approval is asked about again, and nothing is sent')
    price = 60
    await editVideo.run({ ...call, confirm: true }, { ...ctx, spend: { approvedCredits: 60, quoteFingerprint: 'fp-edit', approved: () => true } })
    assert.deepEqual([sent().at(-1).maxCredits, sent().at(-1).quoteFingerprint], [60, 'fp-edit'], "the Director's approved credits and quote go with it")
    const under = await editVideo.run({ ...call, confirm: true }, { ...ctx, spend: { approvedCredits: 40, approved: () => true } })
    assert.deepEqual([under.data.quote_exceeded, sent().length], [true, 2], 'and a Director allowance below the price sends nothing')
    answer = { success: false, quoteExceeded: { credits: 66, costKey: 'seedance-2.5-edit-720p-16s', fingerprint: 'fp-16s' } }
    const refused = await editVideo.run({ ...call, confirm: true, approvedCredits: 60 }, ctx)
    assert.deepEqual([refused.data.quote_exceeded, refused.data.approvedCredits, refused.data.quote_fingerprint], [true, 66, 'fp-16s'], "the desktop's own refusal comes back as the new price")
    console.log('quote-ops: a video edit is quoted, approved and sent at one figure, the Director\'s included')

    // Paid for, its file still on the way: an answer to wait on, never an error that invites a second one.
    for (const late of [{ status: 'processing', generationIds: ['gen-late'] }, { recovering: true, generationId: 'gen-late' }]) {
      answer = { success: false, error: 'Could not download the finished video', ...late }
      const waits = await editVideo.run({ ...call, background: false, confirm: true, approvedCredits: 60 }, ctx)
      assert.deepEqual(waits.data, { status: 'processing', generationIds: ['gen-late'], paid_count: 1, pending_count: 1, refunded_count: 0, cost_credits: 40 })
      assert.match(waits.text, /paid for.*slates_get_generation_status.*gen-late.*Do not make it again/s)
    }
    answer = { success: false, error: 'The model refused it' }
    await assert.rejects(editVideo.run({ ...call, background: false, confirm: true, approvedCredits: 60 }, ctx), /The model refused it/)
    const thrown = readFileSync(new URL('../packages/shared/src/operations/index.ts', import.meta.url), 'utf8').split(/\r?\n/)
      .flatMap((line, i, lines) => /throw new (?:GenerationFailed)?Error\(result\.error \?\?/.test(line) ? [lines.slice(Math.max(0, i - 5), i).join('\n')] : [])
    assert.deepEqual([thrown.length, thrown.filter((before) => !/stillArriving\(/.test(before)).length], [6, 0], 'image, edit image, grid cells, video, audio and edit video each read it before they call the run failed')
    console.log('quote-ops: a paid result still being fetched is told as one to wait for')
  }

  // ── 2b. a confirm carries the amount that was quoted, on every op that quotes ──
  {
    // Static: an op with a `confirm` gate also takes the figure or fingerprint that says what the yes was for.
    const gated = Object.values(operations).filter((op) => op?.billable && op.input?.safeParse && 'confirm' in (op.input.shape ?? op.input._def?.schema?.shape ?? {}))
    const shapeOf = (op) => op.input.shape ?? op.input._def.schema.shape
    assert.ok(gated.length >= 10, `${gated.length} gated ops found`)
    assert.deepEqual(gated.filter((op) => !['approvedCredits', 'maxCredits', 'fingerprint'].some((field) => field in shapeOf(op))).map((op) => op.id), [], 'a confirm that cannot say which price it approves')

    let price = 70, notes = []
    const made = () => ({ success: true, background: true, generationId: 'gen-2b' })
    const paid = ['image', 'edit-image', 'extract-cells', 'video', 'audio', 'edit-video', 'image-studio'].map((r) => `POST /agent/generation/${r}`)
    const d = await desktop({
      ...assetRoutes, ...Object.fromEntries(paid.map((r) => [r, made])),
      'POST /agent/generation/upscale-image': () => ({ asset: { id: id(50), code: 'IMG-C1' } }),
      'GET /agent/generation/upscale-quote': () => ({ credits: price, factor: 2, width: 10, height: 10, outWidth: 20, outHeight: 20 }),
      'POST /agent/generation/video-quote': () => ({ costKey: 'seedance-2.5-720p-5s', credits: price }),
      'POST /agent/generation/edit-image-quote': () => ({ costKey: 'nano-banana-3-2k', credits: price, aspectRatio: '1:1' }),
      'POST /agent/generation/extract-quote': () => ({ cells: ['1A'], credits: price, creditsPerCell: price, model: 'nano-banana-3', modelLabel: 'Nano Banana 3', resolution: '2k', aspectRatio: '1:1', notes, prompt: 'x' }),
    }, { withCaps: ['image-models-v7', 'nb3-studio-v1'] })
    const headless = []
    // One person: the app and the key are the same account, and what this section claims is claimed of it.
    const mark = markOf('one')
    const registry = { account: mark, get: async (path) => (path === '/api/agent/me' ? { success: true, user: { id: 'one' } } : cloud({}, price).get(path)), post: async (_path, body) => { headless.push(body); return { success: false, error: 'fixture' } } }
    const ctx = ctxFor(d, registry, registry) // the call with no project is paid by the key
    const sends = () => headless.length + d.requests.filter((r) => paid.includes(r.key) || r.key === 'POST /agent/generation/upscale-image').length
    const calls = {
      generateImage: { projectId, model: 'nano-banana-3', prompt: 'A lighthouse.', aspectRatio: '16:9', background: true },
      'generateImage, no project': { model: 'nano-banana-3', prompt: 'A lighthouse.', aspectRatio: '16:9' },
      editImage: { projectId, sourceAssetId: id(1), prompt: 'Red jacket.', background: true },
      extractGridCells: { projectId, assetId: 'IMG-A1', cells: ['1A'], background: true },
      generateVideo: { projectId, model: 'seedance-2.5', prompt: 'Rain on a dark window.', aspectRatio: '16:9', duration: 5, videoResolution: '720p', background: true },
      'generateVideo, reads as an edit': { projectId, model: 'seedance-2.5', prompt: 'Remove the tripod from the shot.', firstFrameAssetId: id(1), aspectRatio: '16:9', duration: 5, videoResolution: '720p', background: true },
      generateAudio: { projectId, model: 'seed-audio-1.5', prompt: 'Rain on a tin roof.', durationSeconds: 60, background: true },
      editVideo: { projectId, model: 'seedance-2.5-edit', prompt: 'Make it a rainy night.', videoResolution: '720p', sourceVideoAssetId: 'VID-V1', background: true },
      imageStudio: { projectId, action: 'svg_layering', prompt: 'Stacked blue circles.' },
      upscaleImage: { projectId, assetId: 'IMG-A1', factor: 2 },
    }
    for (const [name, call] of Object.entries(calls)) {
      const op = operations[name.split(',')[0]]
      const run = async (extra) => (await op.run(op.input.parse({ ...call, ...extra }), ctx).catch((error) => { if (error.message !== 'fixture') throw error; return { data: {} } })).data
      price = 70
      const before = sends()
      const first = await run({})
      assert.equal(first.approvedCredits, 70, `${name}: the quote names the price to approve`)
      const asEdit = name.endsWith('reads as an edit')
      assert.equal(!!first.confirm_sends_as_written, asEdit, `${name}: the question is the one this case is about`)
      price = 83 // the file grew, or the prompt gained a picture, between the quote and the yes
      assert.deepEqual([(await run({ confirm: true })).approvedCredits, sends()], [83, before], `${name}: a bare confirm is quoted again, and nothing is sent`)
      const dearer = await run({ confirm: true, approvedCredits: 70 })
      assert.deepEqual([dearer.quote_exceeded, dearer.approvedCredits, sends()], [true, 83, before], `${name}: a price above the approved one runs nothing`)
      await run({ confirm: true, approvedCredits: 83 })
      assert.equal(sends(), before + 1, `${name}: the approved price runs once`)

      // Under CONFIRM_CREDITS a call that says nothing still just runs, but a yes names its price like any other.
      price = 10
      const cheap = sends()
      const asked = await run({})
      const ran = asEdit ? 0 : 1
      assert.deepEqual([asked.approvedCredits, sends()], [ran ? undefined : 10, cheap + ran], `${name}: a cheap call with no confirm runs as it always did`)
      price = 13
      const bare = await run({ confirm: true })
      assert.deepEqual([bare.approvedCredits, sends()], [13, cheap + ran], `${name}: a bare confirm of a cheap call is quoted again, and nothing is sent`)
      const over = await run({ confirm: true, approvedCredits: 10 })
      assert.deepEqual([over.quote_exceeded, over.approvedCredits, sends()], [true, 13, cheap + ran], `${name}: 13 is not the 10 that was approved`)
      await run({ confirm: true, approvedCredits: 13 })
      assert.equal(sends(), cheap + ran + 1, `${name}: the approved cheap price runs once`)
    }
    // Pictures attached to a grid extraction whose model sends only the crop: refused at any price, so a cheap run never bills without them.
    price = 10
    notes = ['This model re-renders the cropped cell alone: added pictures are not sent.']
    const extract = async (extra) => (await operations.extractGridCells.run(operations.extractGridCells.input.parse({ ...calls.extractGridCells, ...extra }), ctx)).data
    const kept = sends(), left = await extract({ referenceAssetIds: ['IMG-A1'] })
    assert.deepEqual([left.requires_clarification, left.missing, sends()], [true, ['referenceAssetIds'], kept], 'extractGridCells: pictures it cannot send are refused before the run')
    assert.match(left.message, /^Nothing ran\. referenceAssetIds: This model re-renders the cropped cell alone: added pictures are not sent\.$/)
    assert.deepEqual([(await extract({ prompt: 'As @Marcus.' })).notes, sends()], [notes, kept + 1], 'extractGridCells: a name sent as plain words still runs, and the answer says so')
    notes = []
    // The host that decides for its user approves the call itself, with or without a ceiling of its own.
    const directed = sends()
    await editImage.run({ projectId, sourceAssetId: id(1), prompt: 'Red jacket.', background: true, confirm: true }, { ...ctx, spend: { approved: () => true } })
    assert.equal(sends(), directed + 1, "the Director's own approval still runs a call with no figure in its input")
    console.log(`quote-ops: on ${gated.length} ops that ask first, a confirm runs only at the price it names`)

    // ── 2c. who is asked and what runs: every host × every kind of confirm × every tool that takes one, through the MCP server's gate ──
    // An answer moves this clock by the time it took, so 99 and 100 ms are exact.
    const realNow = performance.now
    let clock = 0
    performance.now = () => clock
    const says = (action, ms = 5_000) => async () => { clock += ms; return { action, ...(action === 'accept' ? { content: { confirm: true } } : {}) } }
    const personWith = (elicit, { form = true, name = 'claude-code' } = {}) => personAt({ name: () => name, showsForms: () => form, elicit })
    const CODEX = { name: 'codex-mcp-client' }
    const HOSTS = {
      'person says yes': () => personWith(says('accept')),
      'person says no': () => personWith(says('decline')),
      'has no such method': () => personWith(async () => { throw new McpError(ErrorCode.MethodNotFound, 'none') }),
      'never said it can ask': () => personWith(says('decline'), { form: false }),
      'Codex, person says yes': () => personWith(says('accept'), CODEX),
      'Codex, person says no': () => personWith(says('decline'), CODEX),
      'Codex on "never", first call': () => personWith(says('decline', 21), CODEX),
      'Codex on "never", after it': async () => { const person = personWith(says('decline', 21), CODEX); assert.equal(await person.ask('first'), null); return person },
    }
    // One result per host, in that order.
    const ASKED = ['asked, runs', 'asked, nothing', 'asked, nothing', 'nothing', 'asked, runs', 'asked, nothing', 'asked, nothing', 'nothing']
    const CLAIMED = ['asked, runs', 'asked, nothing', 'asked, nothing', 'runs', 'asked, runs', 'asked, nothing', 'asked, nothing', 'runs']
    const [RUNS, NOTHING] = ['runs', 'nothing'].map((what) => Object.keys(HOSTS).map(() => what))
    const effects = [...paid, ...['generation/upscale-image', 'characters/generate-identity', 'environments/generate-plate', 'projects/delete', 'shots/batch-generate',
      'assets/finish-draft', 'timeline/cut'].map((r) => `POST /agent/${r}`)]
    const limits = 'POST /agent/spend-limits'
    const host = await desktop({
      ...d.routes, ...Object.fromEntries(effects.filter((r) => !d.routes[r]).map((r) => [r, () => ({ success: true, generationId: 'g', status: 'processing' })])),
      'GET /agent/library': () => ({ items: [] }),
      'GET /agent/shots/get': (q) => ({ shot: { id: q.id, projectId, model: 'seedance-2.5', name: 'Shot', rawPrompt: 'Rain on glass.', params: {}, referenceCount: 1, references: [{ kind: 'image' }], cuts: 1 } }),
      'POST /agent/shots/quote': ({ input }) => ({ fingerprint: 'fp-now', items: input.shotIds.map((shotId) => ({ shotId, code: 'SHOT-A1', name: 'Shot', model: 'seedance-2.5', prompt: 'Rain.', credits: 5, blocked: null })) }),
      'POST /agent/shots/batch-generate': (body) => { if (body.fingerprint !== 'fp-now') throw new Error('fixture: stale'); return { results: [{ shotId: id(1), status: 'completed' }] } },
      [limits]: (body) => (body.confirm ? { ok: true } : { requires_confirm: true, message: 'Raise the limit to 900 credits?' }),
    }, { withCaps: ['image-models-v7', 'nb3-studio-v1', 'shot-orders'] })
    const hostCtx = ctxFor(host, registry, registry)
    const done = () => headless.length + host.requests.filter((r) => effects.includes(r.key) || (r.key === limits && r.payload.confirm)).length
    const none = {}, bare = { confirm: true }
    const at = (approvedCredits) => ({ confirm: true, approvedCredits })
    const pictured = { generateCharacterIdentity: { characterId: id(7), projectId, baseAssetId: id(1) } }
    const { 'generateVideo, reads as an edit': edit, ...plain } = { ...calls, generateEnvironmentPlate: { environmentId: id(8), projectId } }
    const batch = { generateFromShots: { projectId, shotIds: [id(1)] } }
    const take = { projectId, assetId: 'VID-V1', resolution: '1080p' }
    const cut = { projectId, timelineId: id(9), quoteId: 'quote' }
    const finishes = { 'finishDrafts, take': take, 'finishDrafts, cut': cut, slates_finish_draft: take, slates_finish_cut_drafts: cut }
    const TABLE = [
      // kind, tools, price now, confirm, what is sent, then per host
      ['paid, 13 credits', plain, 13, 'none', none, RUNS],
      ['paid, 13 credits', plain, 13, 'bare', bare, ASKED],
      ['paid, 13 credits', plain, 13, 'with 13 credits', at(13), CLAIMED],
      ['paid, 13 credits', plain, 13, 'with 10, now 13', at(10), ASKED],
      ['paid, 83 credits', plain, 83, 'none', none, ASKED],
      ['paid, 83 credits', plain, 83, 'bare', bare, ASKED],
      ['paid, 83 credits', plain, 83, 'with 83 credits', at(83), CLAIMED],
      ['paid, 83 credits', plain, 83, 'with 70, now 83', at(70), ASKED],
      ['paid, 13, with a picture', pictured, 13, 'none', none, ASKED],
      ['paid, 13, with a picture', pictured, 13, 'bare', bare, ASKED],
      ['paid, 13, with a picture', pictured, 13, 'with 13 credits', at(13), CLAIMED],
      ['paid, 13, with a picture', pictured, 13, 'with 10, now 13', at(10), ASKED],
      ['video that reads as an edit', { generateVideo: edit }, 13, 'none', none, NOTHING], // the model is told to reword it or claim a yes
      ['video that reads as an edit', { generateVideo: edit }, 13, 'bare', bare, ASKED],
      ['video that reads as an edit', { generateVideo: edit }, 13, 'with 13 credits', at(13), CLAIMED],
      ['delete a project', { deleteProject: { id: projectId } }, 0, 'none', none, ASKED],
      ['delete a project', { deleteProject: { id: projectId } }, 0, 'bare', bare, CLAIMED],
      ['batch from Shots', batch, 5, 'none', none, ASKED],
      ['batch from Shots', batch, 5, 'bare', bare, ASKED],
      ['batch from Shots', batch, 5, "with the quote's fingerprint", { confirm: true, fingerprint: 'fp-now' }, CLAIMED],
      ['batch from Shots', batch, 5, 'with an old fingerprint', { confirm: true, fingerprint: 'fp-old' }, ASKED],
      ['finish drafts', finishes, 0, 'none', { maxCredits: 18 }, NOTHING], // the schema refuses it
      ['finish drafts', finishes, 0, 'bare', bare, NOTHING], // and this
      ['finish drafts', finishes, 0, 'with maxCredits', { confirm: true, maxCredits: 18 }, CLAIMED],
      ['raise a spend limit', { setSpendLimits: { projectId, projectLimitCredits: 900 } }, 0, 'none', none, ASKED],
      ['raise a spend limit', { setSpendLimits: { projectId, projectLimitCredits: 900 } }, 0, 'bare', bare, CLAIMED],
    ]
    const seen = new Set()
    /** One call of a tool as the server makes it. What was asked, whether it ran, and the answer. */
    const press = async (person, name, call, cell) => {
      const alias = name.startsWith('slates_') ? operationNamed(name) : undefined
      const op = alias?.op ?? operations[name.split(',')[0]]
      seen.add(op.id)
      const start = done()
      const asks = []
      const args = op.billable ? { ...call, approvedAccount: mark } : call
      const prepared = prepareOperation(op, alias ? alias.input(args) : args)
      const outcome = prepared.ok && await runWithConsent({
        opId: op.id, gate: confirmGate(toolDefinition(op).inputSchema), args: prepared.call.input, hostCanAsk: person.canAsk(),
        run: (patch) => prepared.call.run(hostCtx, patch).catch((error) => { if (!/fixture/.test(error.message)) throw error; return { text: '', data: {} } }),
        ask: (message) => { asks.push(message); assert.equal(done(), start, `${cell}: nothing runs before the answer`); return person.ask(message) },
      })
      const ran = done() - start
      assert.ok(asks.length <= 1 && ran <= 1, `${cell}: asked ${asks.length} times, ran ${ran} times`)
      return { asks, outcome, refused: prepared.message, what: `${asks.length ? 'asked, ' : ''}${ran ? 'runs' : 'nothing'}` }
    }
    for (const [kind, tools, now, confirm, extra, expected] of TABLE) {
      price = now
      for (const [name, call] of Object.entries(tools)) {
        for (const [n, [label, at]] of Object.entries(HOSTS).entries()) {
          const cell = `${kind}, ${name}, confirm ${confirm}, ${label}`
          const { asks, outcome, refused, what } = await press(await at(), name, { ...call, ...extra }, cell)
          assert.equal(!refused, !(kind === 'finish drafts' && confirm !== 'with maxCredits'), `${cell}: ${refused}`)
          assert.equal(what, expected[n], cell)
          if (asks.length && kind.startsWith('paid')) assert.match(asks[0], new RegExp(`\\b${now}\\b`), `${cell}: the question names the price`)
          if (asks.length && /, now /.test(confirm)) assert.match(asks[0], new RegExp(`above the ${extra.approvedCredits} approved`), `${cell}: and the ceiling it is over`)
          if (asks.length && label.endsWith('person says no')) assert.deepEqual(outcome, { declined: true }, cell)
          if (asks.length && (label === 'has no such method' || label.endsWith('first call'))) assert.match(outcome.text, /^Nothing was done: .*Ask the user in chat first/, cell)
        }
      }
    }
    // The same call after a no: it asks again, and again, until a yes. Only Codex's own policy, a decline in under 100 ms from
    // that client, makes the rest of the session one that cannot ask.
    const SEQUENCES = TABLE.filter(([, , , , , expected]) => expected === CLAIMED)
    for (const [kind, tools, now, confirm, extra] of SEQUENCES) {
      price = now
      for (const [name, call] of Object.entries(tools)) {
        for (const client of [undefined, CODEX.name]) {
          for (const action of ['decline', 'cancel']) {
            for (const ms of [0, 21, 99, 100, 700]) {
              let answer = says(action, ms)
              const person = personWith(() => answer(), { name: client })
              const cell = `${kind}, ${name}, confirm ${confirm}, ${client ?? 'another host'}, a ${action} in ${ms} ms`
              const next = async () => (await press(person, name, { ...call, ...extra }, cell)).what
              const policy = client === CODEX.name && action === 'decline' && ms < 100
              assert.equal(await next(), 'asked, nothing', `${cell}, first call`)
              if (policy) { assert.equal(await next(), 'runs', `${cell}, second call`); continue }
              for (const nth of ['second', 'third']) assert.equal(await next(), 'asked, nothing', `${cell}, ${nth} call`)
              answer = says('accept', ms)
              assert.equal(await next(), 'asked, runs', `${cell}, then a yes`)
            }
          }
        }
      }
    }
    performance.now = realNow
    const confirms = Object.values(operations).filter((op) => op?.id && op.input?.safeParse && confirmGate(toolDefinition(op).inputSchema) !== 'none').map((op) => op.id)
    assert.deepEqual([...new Set(confirms)].filter((opId) => !seen.has(opId)), [], 'every tool that takes a confirm is in the table')
    if (process.argv.includes('--table')) {
      console.log(['Call', 'confirm', ...Object.keys(HOSTS)].join(' | '))
      for (const [kind, , , confirm, , expected] of TABLE) console.log([kind, confirm, ...expected].join(' | '))
      for (const [kind, , , confirm] of SEQUENCES) console.log(`${kind} | ${confirm} | decline or cancel in 0, 21, 99, 100 and 700 ms, the same call twice more, then a yes: asked, nothing ×3; asked, runs. Codex declining in under 100 ms: asked, nothing; runs`)
    }
    console.log(`quote-ops: ${TABLE.length} kinds of call on ${Object.keys(HOSTS).length} kinds of host, ${seen.size} tools, and ${SEQUENCES.length} of them repeated after a no: what a model claims never stands in for a person who can be asked`)
  }

  // ── 2. the desktop is the one place a video is quoted, and the submission carries the ceiling ──
  {
    const made = { success: true, background: true, generationId: 'gen-1' }
    let quote = { costKey: 'seedance-2.5-vref-720p-20s', credits: 60 }
    let answer = made
    const d = await desktop({
      ...assetRoutes,
      'POST /agent/generation/video-quote': () => quote,
      'POST /agent/generation/video': () => answer,
    })
    const ctx = ctxFor(d, cloud({ 'seedance-2.5-vref-720p-20s': 60, 'seedance-2.5-vref-720p-21s': 63, 'minimax-h3-768p-5s-ref2': 44 }))
    // No clip length is passed: the desktop measures the clip (14.6s here), and its key is the price.
    const call = { projectId, model: 'seedance-2.5', prompt: 'The dancer crosses the roof.', aspectRatio: '16:9', duration: 5, videoResolution: '720p', videoReferenceAssetIds: ['VID-V1'] }
    const own = videoCostKey({ model: 'seedance-2.5', duration: 5, videoResolution: '720p' })
    assert.notEqual(own, quote.costKey, 'this case means something only where the op, unaided, would name another key')

    const preflight = await generateVideo.run({ ...call }, ctx)
    assert.equal(preflight.data.requires_confirm, true)
    assert.deepEqual([preflight.data.variant, preflight.data.estimated_credits], [quote.costKey, 60], 'the pre-flight names the desktop\'s key and its price')
    assert.match(preflight.text, /confirm=true, approvedCredits=60/, 'and the credits to send back as approved')
    assert.deepEqual(d.sent('POST /agent/generation/video'), [], 'a pre-flight sends nothing')
    const quoted = d.sent('POST /agent/generation/video-quote').at(-1).request
    assert.deepEqual(quoted.videoReferenceAssetIds, [id(2)], 'the quote is asked with the resolved ids, in the body')

    await generateVideo.run({ ...call, confirm: true, approvedCredits: 60, background: true }, ctx)
    const submitted = d.sent('POST /agent/generation/video').at(-1)
    assert.equal(submitted.maxCredits, 60, 'the submission carries the quoted credits as its ceiling')
    const { maxCredits: _ceiling, background: _background, ...sentRequest } = submitted
    assert.deepEqual(sentRequest, d.sent('POST /agent/generation/video-quote').at(-1).request, 'and is the request that was quoted, field for field')

    // The clip is re-measured a second longer between the pre-flight and the yes.
    quote = { costKey: 'seedance-2.5-vref-720p-21s', credits: 63 }
    const before = d.sent('POST /agent/generation/video').length
    const dearer = await generateVideo.run({ ...call, confirm: true, approvedCredits: 60, background: true }, ctx)
    assert.deepEqual([dearer.data.quote_exceeded, dearer.data.estimated_credits, dearer.data.variant], [true, 63, 'seedance-2.5-vref-720p-21s'], 'a price above the approved credits is asked about again')
    assert.equal(d.sent('POST /agent/generation/video').length, before, 'and nothing is sent')

    // The desktop composes a dearer request than it quoted (the route's own refusal), or inputs changed at the same price.
    answer = { success: false, quoteExceeded: { credits: 66, costKey: 'seedance-2.5-vref-720p-22s', fingerprint: 'fp-22s' } }
    const refused = await generateVideo.run({ ...call, confirm: true, approvedCredits: 63, background: true }, ctx)
    assert.deepEqual([refused.data.quote_exceeded, refused.data.estimated_credits, refused.data.approvedCredits, refused.data.quote_fingerprint], [true, 66, 66, 'fp-22s'], "the route's refusal comes back as a new price and fingerprint to approve, never an error")
    assert.match(refused.data.message, /^Nothing ran\./)
    // Equal-price fingerprint drift: never claims "63 credits above the 63 credits approved".
    answer = { success: false, quoteExceeded: { credits: 63, costKey: 'seedance-2.5-vref-720p-21s', fingerprint: 'fp-changed' } }
    const drifted = await generateVideo.run({ ...call, confirm: true, approvedCredits: 63, background: true }, ctx)
    assert.deepEqual([drifted.data.quote_exceeded, drifted.data.approvedCredits, drifted.data.quote_fingerprint], [true, 63, 'fp-changed'])
    assert.match(drifted.data.message, /inputs .* changed since it was quoted/i)
    assert.doesNotMatch(drifted.data.message, /above the 63 credits approved/)
    answer = made

    // The confirm approves the figure in the unit the desktop holds (list credits), and a run approved below the
    // current quote is asked about again, never sent with a ceiling above the approval.
    assert.equal(preflight.data.approvedCredits, 60, 'the pre-flight names the figure a confirm approves')
    const discounted = ctxFor(d, { get: async (path) => {
      const key = new URL(path, 'http://x').searchParams.get('costKey') ?? quote.costKey
      if (key === 'seedance-2.5-vref-720p-22s') return { models: [{ model: key, cost_credits: 48, list_credits: 66 }] }
      return { models: [{ model: key, cost_credits: 45, list_credits: 63 }] }
    } })
    const sentCount = d.sent('POST /agent/generation/video').length
    const underList = await generateVideo.run({ ...call, confirm: true, approvedCredits: 50, background: true }, discounted)
    assert.deepEqual([underList.data.quote_exceeded, underList.data.estimated_credits, underList.data.debit_credits], [true, 63, 45], 'an approval below the list quote asks again, even where the debit (45) fits under it, and names the tier debit')
    assert.match(underList.data.message, /list ceiling 63 credits \(your tier debits 45 credits\)/)
    assert.equal(d.sent('POST /agent/generation/video').length, sentCount, 'and nothing is sent')
    // Discounted desktop refusal on a changed key looks up the new key's tier debit and forwards the fingerprint.
    answer = { success: false, quoteExceeded: { credits: 66, costKey: 'seedance-2.5-vref-720p-22s', fingerprint: 'fp-disc-22s' } }
    const discountedRefused = await generateVideo.run({ ...call, confirm: true, approvedCredits: 63, background: true }, discounted)
    assert.deepEqual(
      [discountedRefused.data.quote_exceeded, discountedRefused.data.approvedCredits, discountedRefused.data.debit_credits, discountedRefused.data.quote_fingerprint],
      [true, 66, 48, 'fp-disc-22s'],
      'discounted desktop refusal resolves the new key debit and forwards quote_fingerprint'
    )
    assert.match(discountedRefused.data.message, /list ceiling 66 credits \(your tier debits 48 credits\)/)
    answer = made
    // slates_estimate_generation_cost on a discounted tier returns both the tier debit (total_credits) and the list
    // ceiling (approvedCredits / list_credits), so passing its approvedCredits into generate_video succeeds first try.
    const discountedEst = await estimateGenerationCost.run({ model: quote.costKey }, discounted)
    assert.deepEqual(
      [discountedEst.data.total_credits, discountedEst.data.list_credits, discountedEst.data.approvedCredits],
      [45, 63, 63],
      'estimate exposes tier debit as total_credits and list ceiling as approvedCredits/list_credits'
    )
    assert.match(discountedEst.text, /45 credits \(.*list 63 credits, approvedCredits=63\)/)
    const ranFromEst = await generateVideo.run({ ...call, confirm: true, approvedCredits: discountedEst.data.approvedCredits, background: true }, discounted)
    assert.equal(ranFromEst.data.cost_credits, 45, 'generate_video reports the tier debit')
    assert.equal(d.sent('POST /agent/generation/video').at(-1).maxCredits, 63, 'and holds the desktop to the list ceiling from the estimate')
    // Multi-video estimate: approvedCredits stays at the per-call ceiling (63), never the batch sum (126), so a
    // single recomposed 90-credit video cannot slip past approval.
    const multiVideoEst = await estimateGenerationCost.run({ model: quote.costKey, quantity: 2 }, discounted)
    assert.deepEqual(
      [multiVideoEst.data.total_credits, multiVideoEst.data.list_credits, multiVideoEst.data.list_credits_per_generation, multiVideoEst.data.approvedCredits, multiVideoEst.data.approved_credits_per_generation],
      [90, 126, 63, 63, 63],
      'multi-video estimate keeps approvedCredits at the per-call ceiling (63), never the batch sum (126)'
    )
    assert.match(multiVideoEst.text, /approvedCredits=63 per call/)
    quote = { costKey: 'seedance-2.5-vref-720p-30s', credits: 90 }
    const blockedReprice = await generateVideo.run({ ...call, confirm: true, approvedCredits: multiVideoEst.data.approvedCredits, background: true }, discounted)
    assert.equal(blockedReprice.data.quote_exceeded, true, 'a 90-credit reprice is still blocked by the 63 per-call approval from a quantity=2 estimate')
    quote = { costKey: 'seedance-2.5-vref-720p-21s', credits: 63 }
    const imagePrices = { get: async () => ({
      models: [
        { model: 'nano-banana-3-2k', cost_credits: 3, list_credits: 4 },
        { model: 'seedream-5-5-2k', cost_credits: 3, list_credits: 4 },
        { model: 'nano-banana-3-layers-2k-3l', cost_credits: 18, list_credits: 24 },
      ],
    }) }
    const discountedImage = ctxFor(d, imagePrices)
    // What the price has to say beside itself, so a reply says it too: its parts in any total, and one look at a shot list.
    const shots = (quantity) => estimateGenerationCost.run(estimateGenerationCost.input.parse({ model: 'seedance-2.5', duration: 5, quantity }), ctxFor(d, cloud({}, 75)))
    const fiveShots = await shots(5)
    assert.match(fiveShots.text, /shows its parts: "\d+ credits for the video \+ the rest/, 'a video price asks for its parts in every total')
    assert.match(fiveShots.text, /three in a row are the same size/, 'and several unwritten shots ask for a look at their sizes')
    assert.doesNotMatch((await shots(2)).text, /three in a row/, 'two shots do not')
    const multiImageEst = await estimateGenerationCost.run({ model: 'nano-banana-3', resolution: '2k', quantity: 4 }, discountedImage)
    assert.deepEqual(
      [multiImageEst.data.total_credits, multiImageEst.data.list_credits, multiImageEst.data.approvedCredits, multiImageEst.data.approved_credits_per_generation],
      [12, 16, 16, 4],
      'multi-image estimate exposes aggregate ceiling (16) for one batched count=4 call plus per-image ceiling (4)'
    )
    const exactImageKeyEst = await estimateGenerationCost.run({ model: 'seedream-5-5-2k', quantity: 4 }, discountedImage)
    assert.deepEqual(
      [exactImageKeyEst.data.total_credits, exactImageKeyEst.data.list_credits, exactImageKeyEst.data.approvedCredits, exactImageKeyEst.data.approved_credits_per_generation],
      [12, 16, 16, 4],
      'exact image cost-key batch estimate matches base-id batch estimate (aggregate approvedCredits=16, per-gen 4)'
    )
    const imgDesktop = await desktop({
      'POST /agent/generation/image': () => ({ success: true, background: true, generationIds: ['g1', 'g2', 'g3', 'g4'] }),
    })
    const seedreamBatch = await generateImage.run(
      { projectId, model: 'seedream-5-5', resolution: '2k', prompt: 'A ceramic mug on linen.', aspectRatio: '16:9', count: 4, confirm: true, approvedCredits: exactImageKeyEst.data.approvedCredits, background: true },
      ctxFor(imgDesktop, imagePrices),
    )
    assert.equal(seedreamBatch.data.quote_exceeded, undefined, 'passing exact-key batch approvedCredits into generate_image succeeds without quote_exceeded')
    assert.equal(imgDesktop.sent('POST /agent/generation/image').at(-1).maxCredits, 16)
    const multiStudioEst = await estimateGenerationCost.run({ model: 'nano-banana-3-layers-2k-3l', quantity: 2 }, discountedImage)
    assert.deepEqual(
      [multiStudioEst.data.total_credits, multiStudioEst.data.list_credits, multiStudioEst.data.approvedCredits],
      [36, 48, 24],
      'single-shot studio key keeps approvedCredits per call (24), never the batch sum (48)'
    )
    const listEst = await estimateGenerationCost.run({ model: quote.costKey }, ctx)
    assert.deepEqual([listEst.data.total_credits, listEst.data.approvedCredits, 'list_credits' in listEst.data], [63, 63, false], 'on a list tier, approvedCredits equals total_credits and list_credits is omitted')
    // A host's approval carries the quote it was approved for to the desktop.
    await generateVideo.run({ ...call, confirm: true, background: true }, { ...ctx, spend: { approvedCredits: 63, quoteFingerprint: 'fp-v', approved: () => true } })
    assert.deepEqual([d.sent('POST /agent/generation/video').at(-1).maxCredits, d.sent('POST /agent/generation/video').at(-1).quoteFingerprint], [63, 'fp-v'])

    // MiniMax H3: a character named in the prompt brings reference pictures only the desktop can count.
    quote = { costKey: 'minimax-h3-768p-5s-ref2', credits: 44 }
    const h3 = await generateVideo.run({ projectId, model: 'minimax-h3', prompt: '@Maya walks in.', aspectRatio: '16:9', duration: 5, confirm: true, approvedCredits: 44, background: true }, ctx)
    assert.deepEqual([h3.data.variant, h3.data.cost_credits], ['minimax-h3-768p-5s-ref2', 44], 'H3 bills the key the desktop composed, mentions included')
    assert.equal(d.sent('POST /agent/generation/video').at(-1).maxCredits, 44)

    quote = { costKey: 'magi-2-1080p-5s', credits: 22 }
    const magi = { projectId, model: 'magi2', duration: 5 }
    for (const shape of [{ firstFrameAssetId: 'IMG-A1' }, { aspectRatio: '16:9', prompt: '😀'.repeat(15000) }]) {
      const parsed = generateVideo.input.parse({ ...magi, ...shape })
      const result = await generateVideo.run(parsed, ctxFor(d, cloud({ [quote.costKey]: 22 })))
      assert.equal(result.data.requires_confirm, true, result.text)
      const sent = d.sent('POST /agent/generation/video-quote').at(-1).request
      assert.equal(sent.model, 'magi-2')
      assert.equal(sent.aspectRatio, shape.aspectRatio)
      assert.equal(sent.prompt, shape.prompt ?? '')
      assert.equal('batch' in sent, false, 'a live request carries no batch field')
    }
    // Batch: the quote and the send carry the flag, and no call waits 24 hours.
    quote = { costKey: videoCostKey({ model: 'magi-2', duration: 5, batch: true }), credits: 13 }
    const runBatch = () => generateVideo.run({ ...magi, aspectRatio: '16:9', prompt: 'A runner.', batch: true, confirm: true, approvedCredits: 13 }, ctxFor(d, cloud({ [quote.costKey]: 13 })))
    if (MODEL_CAPABILITIES['magi-2'].batchPaused) {
      const before = d.requests.length
      await assert.rejects(runBatch(), /temporarily paused/i)
      assert.equal(d.requests.length, before, 'a paused batch reaches neither desktop quote nor submission')
    } else {
      const batch = await runBatch()
      assert.deepEqual([batch.data.variant, batch.data.cost_credits], ['magi-2-batch-1080p-5s', 13])
      assert.match(batch.text, /up to 24 hours/)
      assert.equal(d.sent('POST /agent/generation/video-quote').at(-1).request.batch, true)
      const sentBatch = d.sent('POST /agent/generation/video').at(-1)
      assert.deepEqual([sentBatch.batch, sentBatch.background, sentBatch.maxCredits], [true, true, 13])
    }
    for (const shape of [{}, { prompt: '😀'.repeat(15001) }]) {
      assert.deepEqual((await generateVideo.run({ ...magi, ...shape }, ctx)).data.missing, ['prompt'])
    }
    // A desktop before 'video-quote': the op builds the key, so it needs each clip's length, and sends no ceiling.
    const older = await desktop({ ...assetRoutes, 'POST /agent/generation/video': () => made }, { without: ['video-quote', 'quote-post'] })
    const asked = await generateVideo.run({ ...call, confirm: true, background: true }, ctxFor(older))
    assert.deepEqual(asked.data.missing, ['videoReferenceSecondsEach'], 'an older desktop cannot measure for the quote, so the lengths are asked for')
    const legacy = await generateVideo.run({ ...call, videoReferenceSecondsEach: [14.6], confirm: true, approvedCredits: 63, background: true }, ctxFor(older))
    assert.equal(legacy.data.variant, videoCostKey({ model: 'seedance-2.5', duration: 5, videoResolution: '720p', videoReferenceSecondsEach: [14.6] }))
    assert.equal('maxCredits' in older.sent('POST /agent/generation/video').at(-1), false)
    console.log('quote-ops: slates_generate_video bills the key the desktop quotes, sends it back as maxCredits, and a dearer call after the yes runs nothing')
  }

  // ── 3. an edit's ratio is part of the price, and the desktop resolves it ──
  {
    const gpt = IMAGE_MODELS.find((m) => m.startsWith('gpt-image'))
    const square = imageCostKey(gpt, '2k', undefined, '1:1')
    const wide = imageCostKey(gpt, '2k', undefined, undefined)
    assert.notEqual(square, wide, 'the ratio moves the GPT Image key')
    const d = await desktop({
      ...assetRoutes,
      'GET /agent/assets/get': () => ({ asset: assets[0] }),
      'POST /agent/generation/edit-image-quote': ({ request }) => ({ model: request.editModel, aspectRatio: request.aspectRatio ?? '1:1', costKey: square, credits: 90 }),
      'POST /agent/generation/edit-image': () => ({ success: true, background: true, generationId: 'gen-2' }),
    })
    const ctx = ctxFor(d, cloud({ [square]: 90, [wide]: 60 }))
    const call = { projectId, sourceAssetId: id(1), prompt: 'Make the jacket red.', editModel: gpt, resolution: '2k' }
    const preflight = await editImage.run({ ...call }, ctx)
    assert.deepEqual([preflight.data.variant, preflight.data.estimated_credits], [square, 90], 'a square picture edited with no ratio named is confirmed at the square key')
    assert.match(preflight.data.message, /at 1:1, the ratio nearest the picture's shape/)
    const ran = await editImage.run({ ...call, confirm: true, approvedCredits: 90, background: true }, ctx)
    assert.equal(d.sent('POST /agent/generation/edit-image').at(-1).aspectRatio, '1:1', 'and runs at the ratio that was priced')
    assert.equal(ran.data.cost_credits, 90)
    assert.equal(editImage.input.safeParse({ ...call, aspectRatio: '7:5' }).success, false, 'a ratio no image model takes is refused by the schema')
    assert.equal(editImage.input.safeParse({ ...call, aspectRatio: '1:1' }).success, true)
    console.log(`quote-ops: slates_edit_image confirms ${square}, the key for the ratio the desktop read off the picture, not ${wide}`)
  }

  // ── 4. (dedicated lip-sync and motion-transfer tools retired 2026-12-21) ──

  {
    const d = await desktop({
      'POST /agent/generation/image': () => ({ success: false, generationIds: ['saved', 'late'], stillArriving: ['late'], assets: [{ id: id(20), code: 'IMG-C1' }] }),
      'GET /agent/assets/image': () => ({ data: 'abc', mimeType: 'image/png' }),
    })
    const got = await generateImage.run({ projectId, model: 'nano-banana-3', prompt: 'A lighthouse at dusk.', aspectRatio: '16:9', count: 2, confirm: true, approvedCredits: 8 }, ctxFor(d, cloud({}, 4)))
    assert.deepEqual([got.data.paid_count, got.data.pending_count, got.data.refunded_count, got.data.cost_credits], [2, 1, 0, 8])
    assert.doesNotMatch(got.text, /not the 8 credits/)
    d.routes['POST /agent/generation/image'] = () => ({ success: false, status: 'processing', generationIds: ['late'], stillArriving: ['late'], refunded_count: 1, assets: [] })
    const waiting = await generateImage.run({ projectId, model: 'nano-banana-3', prompt: 'A lighthouse at dusk.', aspectRatio: '16:9', count: 2, confirm: true, approvedCredits: 8 }, ctxFor(d, cloud({}, 4)))
    assert.deepEqual([waiting.data.paid_count, waiting.data.pending_count, waiting.data.refunded_count, waiting.data.cost_credits], [1, 1, 1, 4])
    assert.match(waiting.text, /1 refunded/)
  }
  // ── 5. a partial batch cost what was saved ──
  {
    const d = await desktop({
      'POST /agent/generation/image': () => ({ success: false, error: 'content policy', assets: [{ id: id(20), code: 'IMG-C1', type: 'image' }, { id: id(21), code: 'IMG-C2', type: 'image' }] }),
      'GET /agent/assets/image': () => ({ data: 'AAAA', mimeType: 'image/png', bytes: 3 }),
    })
    const partial = await generateImage.run({ projectId, model: 'nano-banana-3', prompt: 'A lighthouse at dusk.', aspectRatio: '16:9', count: 4, confirm: true, approvedCredits: 16 }, ctxFor(d, cloud({}, 4)))
    assert.deepEqual([partial.data.partial, partial.data.cost_credits, partial.data.quoted_credits], [true, 8, 16], 'two of four saved cost two images, not the four quoted')
    assert.match(partial.text, /2 of 4 image\(s\) saved .* for 8 credits, not the 16 credits quoted/)
    console.log('quote-ops: a partial image batch reports the saved images\' cost')
  }

  // ── 6. an id from another project is a miss ──
  {
    const d = await desktop({
      ...assetRoutes,
      'GET /agent/assets/get': () => ({ asset: { id: foreign, projectId: otherProject, prompt: 'private' } }),
      'GET /agent/timeline': () => ({ timeline: { id: id(60), projectId, frameRate: 24, tracks: [] } }),
      'GET /agent/timelines': () => ({ timelines: [] }),
      'POST /agent/timeline/cut': (body) => ({ replaced: body.assetId }),
    })
    await assert.rejects(getAsset.run({ projectId, assetId: foreign }, ctxFor(d)), /No asset matching "bbbbbbbb-.*" in this project/, "another project's asset id is refused by slates_get_asset")
    assert.deepEqual(d.sent('GET /agent/assets/get'), [], 'before the desktop is asked for it')
    await assert.rejects(generateVideo.run({ projectId, model: 'seedance-2.5', prompt: 'Go.', aspectRatio: '16:9', duration: 5, firstFrameAssetId: foreign, confirm: true }, ctxFor(d)), /No asset matching/, 'and as a start frame')
    await getAsset.run({ projectId, assetId: id(1) }, ctxFor(d))
    assert.deepEqual(d.sent('GET /agent/assets/get'), [{ id: id(1), projectId }], "the project's own asset is read, with its project named")
    // The one cross-project reference Slates allows: a clip on a timeline.
    await editCut.run({ action: 'replace', projectId, clipId: id(50), assetId: foreign }, ctxFor(d))
    assert.equal(d.sent('POST /agent/timeline/cut').at(-1).assetId, foreign, 'a timeline clip may show media from another project')
    console.log("quote-ops: an asset id from another project is refused before any route sees it; a timeline clip's media may cross projects")
  }

  // ── 7. over a cap is refused, and the caps are the rows' ──
  {
    const d = await desktop({ ...assetRoutes })
    const ctx = ctxFor(d)
    const refs = (n) => Array.from({ length: n }, (_, i) => `IMG-B${i}`)
    const maxLength = (schema) => { let node = schema; while (node?._def && node._def.maxLength === undefined) node = node._def.innerType; return node?._def.maxLength?.value }
    const imageCap = (m) => MODEL_CAPABILITIES[m].maxRefImages ?? 0
    assert.equal(maxLength(generateImage.input.shape.referenceAssetIds), Math.max(...IMAGE_MODELS.map(imageCap)), "generate_image's reference list is as long as the largest row's cap")
    assert.equal(maxLength(generateVideo.input.shape.ingredientAssetIds), Math.max(...VIDEO_MODELS.map((m) => maxIngredientImagesFor(m))), "generate_video's ingredient list is as long as the largest row's cap")
    for (const model of IMAGE_MODELS) {
      const cap = imageCap(model)
      if (cap >= Math.max(...IMAGE_MODELS.map(imageCap))) continue
      const over = await generateImage.run({ projectId, model, prompt: 'A room.', aspectRatio: '1:1', referenceAssetIds: refs(cap + 1), confirm: true }, ctx)
      assert.deepEqual([over.data.requires_clarification, over.data.missing], [true, ['referenceAssetIds']], `${model}: ${cap + 1} references are refused`)
      assert.match(over.data.message, new RegExp(`^Nothing ran\\. ${model.replace(/[.]/g, '\\.')} reads at most ${cap} reference images and this call names ${cap + 1}\\.`))
      // An edit carries the source as image 1, so one fewer beside it.
      const edit = await editImage.run({ projectId, sourceAssetId: id(1), prompt: 'Red jacket.', editModel: model, referenceAssetIds: refs(cap).map((_, i) => id(100 + i)), confirm: true }, ctx)
      assert.deepEqual([edit.data.requires_clarification, edit.data.missing], [true, ['referenceAssetIds']], `${model}: an edit with ${cap} references beside the source is refused`)
    }
    let videoCells = 0
    for (const model of VIDEO_MODELS) {
      const cap = maxIngredientImagesFor(model)
      if (!cap || cap + 1 > maxLength(generateVideo.input.shape.ingredientAssetIds)) continue
      const over = await generateVideo.run(generateVideo.input.parse({ projectId, model, prompt: 'A room.', aspectRatio: '16:9', duration: 5, ingredientAssetIds: refs(cap + 1), confirm: true }), ctx)
      assert.equal(over.data?.requires_clarification, true, `${model}: ${cap + 1} reference images are refused, not trimmed`)
      videoCells++
    }
    assert.ok(videoCells > 3, 'the video sweep covered the roster')
    assert.deepEqual(d.requests.filter((r) => r.key.startsWith('POST ')), [], 'nothing was quoted, sent or spent')
    console.log(`quote-ops: references past a model's cap are refused before any request, on every image seat and ${videoCells} video models; the schema maxima are the rows'`)
  }

  // ── 8. the asset list shows a clip's length ──
  {
    const d = await desktop({ ...assetRoutes, 'GET /agent/folders': () => ({ folders: [] }) })
    const listed = await listAssets.run({ projectId, type: 'video' }, ctxFor(d))
    const row = (listed.data.assets ?? []).find((a) => a.id === id(2))
    assert.equal(row?.duration, 14.6, 'slates_list_assets carries each clip\'s measured length')
    assert.equal('still_generating' in listed.data, false, 'nothing is being made, or the app cannot say: no note')
    // Six pictures are being made: the newest row there is must not read as one of them.
    const old = [['IMG-A1', '2026-12-20 09:00:00'], ['IMG-A2', '2026-12-24 22:10:05']].map(([code, createdAt], i) => ({ id: id(300 + i), code, label: code, type: 'image', createdAt }))
    const busy = await desktop({
      'GET /agent/assets': () => ({ assets: old }),
      'GET /agent/generation/list': () => ({ generations: [...Array(5).fill({ status: 'processing' }), { status: 'pending' }, { status: 'completed' }, { status: 'failed' }] }),
    })
    const { data } = await listAssets.run({ projectId }, ctxFor(busy))
    assert.deepEqual(data.assets.map((a) => [a.code, a.created_at]), [['IMG-A2', '2026-12-24 22:10:05'], ['IMG-A1', '2026-12-20 09:00:00']], 'newest first, each with its date')
    assert.equal(data.still_generating, 6)
    assert.match(data.note, /6 generations are still being made and not in this list/)
    console.log('quote-ops: slates_list_assets shows a clip\'s length and each row\'s date, and says what is still being made')
  }

  // Studio transport contracts are fixture-tested independently of the next desktop stage.
  {
    const studioRoute = 'POST /agent/generation/image-studio'
    const upscaleRoute = 'POST /agent/generation/upscale-image'
    const imageRoute = 'POST /agent/generation/image'
    const editRoute = 'POST /agent/generation/edit-image'
    const antigravityRoute = 'POST /agent/generation/antigravity-image'
    const asset = { id: id(50), code: 'IMG-C1' }
    const d = await desktop({
      ...assetRoutes,
      [studioRoute]: () => ({ success: true, assets: [asset] }),
      [upscaleRoute]: () => ({ asset }),
      [imageRoute]: () => ({ success: true, assets: [asset, { id: id(51), code: 'IMG-C2' }] }),
      [editRoute]: () => ({ success: true, asset }),
      'POST /agent/generation/edit-image-quote': ({ request }) => ({ aspectRatio: '16:9', costKey: 'nano-banana-3-2k', ...(request.resolution === '8k' ? { resolution: '1k' } : {}) }),
      [antigravityRoute]: () => ({ success: true, asset }),
      'POST /agent/app-settings': value => value,
    }, { withCaps: ['image-models-v7', 'nb3-studio-v1', 'antigravity-images-v1'] })
    const registry = cloud({}, 24)
    const ctx = ctxFor(d, registry)
    for (const [fields, key] of [
      [{ action: 'decompose_layers', sourceAssetId: 'IMG-A1', layers: ['front', 'middle', 'back'] }, 'nano-banana-3-layers-2k-3l'],
      [{ action: 'segment_cutouts', sourceAssetId: 'IMG-A1', markedImageAssetId: 'IMG-B0', objects: ['boat', 'dock'], placement: 'centered' }, 'nano-banana-3-segment-2k-2o'],
      [{ action: 'svg_layering', prompt: 'Stacked blue circles.' }, 'nano-banana-3-svg-1k'],
      [{ action: 'svg_layering', prompt: 'A logo in the style of reference 1 and 2.', sourceAssetId: 'IMG-A1', referenceAssetIds: ['IMG-B1', id(102)] }, 'nano-banana-3-svg-1k'],
      [{ action: 'dense_perception', sourceAssetId: 'IMG-A1', task: 'metric_depth', resolution: '8k' }, 'nano-banana-3-perception-8k'],
    ]) {
      const input = imageStudio.input.parse({ projectId, ...fields })
      const previous = d.sent(studioRoute).length
      const quote = (await imageStudio.run(input, ctx)).data
      assert.deepEqual([quote.requires_confirm, quote.variant, quote.estimated_credits, quote.approvedCredits], [true, key, 24, 24])
      assert.ok(quote.requestId)
      assert.equal(d.sent(studioRoute).length, previous, 'over-threshold calls quote before dispatch')
      const capped = { ...ctx, spend: { approved: () => true, approvedCredits: 23 } }
      assert.equal((await imageStudio.run({ ...input, confirm: true }, capped)).data.quote_exceeded, true)
      assert.equal(d.sent(studioRoute).length, previous, 'quotes that exceed the approval never send')
      await assert.rejects(imageStudio.run({ ...input, confirm: true }, { ...ctx, spend: { approved: () => false } }), /approval .* withdrawn/)
      await imageStudio.run(imageStudio.input.parse({ ...input, confirm: true, approvedCredits: 1, requestId: quote.requestId }), { ...ctx, spend: { approved: () => true, approvedCredits: 24, quoteFingerprint: 'approved-studio' } })
      const sent = d.sent(studioRoute).at(-1)
      assert.equal(sent.maxCredits, 24)
      assert.equal(sent.generationId, quote.requestId)
      assert.equal(sent.quoteFingerprint, 'approved-studio')
      assert.equal(sent.sourceAssetId, fields.sourceAssetId ? id(1) : undefined)
      assert.equal(sent.markedImageAssetId, fields.markedImageAssetId ? id(100) : undefined)
      assert.deepEqual(sent.referenceAssetIds, fields.referenceAssetIds ? [id(101), id(102)] : undefined, 'SVG references resolve badge codes and UUIDs')
    }
    // The SVG reads the source and its references as one list, capped by the Nano Banana 3 row: refused, never trimmed.
    const svgCap = MODEL_CAPABILITIES['nano-banana-3'].maxRefImages
    const svgSent = d.sent(studioRoute).length
    const overSvg = await imageStudio.run(imageStudio.input.parse({ projectId, action: 'svg_layering', prompt: 'Icons.', sourceAssetId: 'IMG-A1',
      referenceAssetIds: Array.from({ length: svgCap }, (_, i) => `IMG-B${i}`), confirm: true }), ctx)
    assert.deepEqual([overSvg.data.requires_clarification, overSvg.data.missing], [true, ['referenceAssetIds']], 'source plus a full set of references is over the cap')
    assert.equal(d.sent(studioRoute).length, svgSent, 'an SVG over the reference cap never sends')
    assert.throws(() => imageStudio.input.parse({ projectId, action: 'svg_layering', prompt: 'Icons.', referenceAssetIds: Array.from({ length: svgCap + 1 }, (_, i) => `IMG-B${i}`) }), 'the schema caps referenceAssetIds at the row')
    await assert.rejects(imageStudio.run({ projectId, action: 'dense_perception', sourceAssetId: 'IMG-A1', task: 'metric_depth', referenceAssetIds: ['IMG-B1'] }, ctx), /requires svg_layering/)
    await assert.rejects(imageStudio.run({ projectId, action: 'svg_layering', prompt: 'Icons.', referenceAssetIds: ['IMG-Z9'] }, ctx), /No asset matching/)
    await assert.rejects(imageStudio.run({ projectId, action: 'decompose_layers', sourceAssetId: 'IMG-A1', numLayers: 4, layers: ['a', 'b', 'c'] }, ctx), /must match/)
    await assert.rejects(imageStudio.run({ projectId, action: 'segment_cutouts', sourceAssetId: foreign, objects: ['boat'] }, ctx), /No asset matching/)
    const nb3 = { projectId, assetId: 'IMG-A1', engine: 'nano-banana-3', resolution: '8k' }
    const upscaleQuote = (await upscaleImage.run(nb3, ctx)).data
    assert.deepEqual([upscaleQuote.variant, upscaleQuote.approvedCredits], ['nano-banana-3-upsample-8k', 24])
    await upscaleImage.run({ ...nb3, confirm: true, approvedCredits: 24, requestId: upscaleQuote.requestId }, ctx)
    assert.deepEqual(d.sent(upscaleRoute).at(-1), { projectId, assetId: id(1), requestId: upscaleQuote.requestId, engine: 'nano-banana-3', resolution: '8k', maxCredits: 24 })
    // A retry under a used id: a failure throws its reason, one on its way says so, and a picture already paid for costs nothing again.
    const retried = async (route, answer) => ctxFor(await desktop({ ...assetRoutes, [route]: () => answer }, { withCaps: ['image-models-v7', 'nb3-studio-v1', 'antigravity-images-v1'] }), registry)
    const studio = imageStudio.input.parse({ projectId, action: 'svg_layering', prompt: 'Circles.', confirm: true, approvedCredits: 24 })
    await assert.rejects(imageStudio.run(studio, await retried(studioRoute, { success: false, error: 'The Studio result was not an SVG.' })), /not an SVG/)
    assert.equal((await imageStudio.run(studio, await retried(studioRoute, { success: false, recovering: true, generationId: id(5) }))).data.status, 'processing')
    const flash = { projectId, prompt: 'A lighthouse.' }
    await assert.rejects(generateAntigravityImage.run(flash, await retried(antigravityRoute, { success: false, status: 'failed', error: 'No picture came back.' })), /No picture came back/)
    const paidBefore = await upscaleImage.run({ ...nb3, confirm: true, approvedCredits: 24 }, await retried(upscaleRoute, { success: true, replayed: true, cost_credits: 24, asset: { id: id(7), code: 'IMG-A7' } }))
    assert.deepEqual([paidBefore.data.cost_credits, paidBefore.data.credits], [0, 0])
    const studioBefore = await imageStudio.run(studio, await retried(studioRoute, { success: true, replayed: true, credits: 24, cost_credits: 24, asset: { id: id(7), code: 'IMG-A7' } }))
    assert.deepEqual([studioBefore.data.cost_credits, studioBefore.data.credits], [0, 0])
    assert.match(paidBefore.text, /Nothing more was charged/)
    d.requests.length = 0
    const video = { projectId, prompt: 'Show the lighthouse from this video.', aspectRatio: '16:9', resolution: '4k', count: 2 }
    const videoQuote = (await generateImage.run({ ...video, videoReferenceAssetId: 'VID-V1' }, ctx)).data
    assert.deepEqual([videoQuote.variant, videoQuote.estimated_credits], ['nano-banana-3-v2i-4k', 48])
    await generateImage.run({ ...video, videoReferenceAssetId: 'VID-V1', confirm: true, approvedCredits: 48 }, ctx)
    assert.deepEqual(d.sent(imageRoute).map(send => [send.model, send.count, send.maxCredits, send.videoReferenceAssetId]),
      [['nano-banana-3', 2, 48, id(2)]])
    await assert.rejects(generateImage.run({ ...video, model: 'flux-3', videoReferenceAssetId: 'VID-V1' }, ctx), /requires Nano Banana 3/)
    await editImage.run({ projectId, sourceAssetId: id(1), maskImageAssetId: 'IMG-B0', prompt: 'Make it blue.', confirm: true, approvedCredits: 24 }, ctx)
    assert.equal(d.sent(editRoute).at(-1).maskImageAssetId, id(100))
    // A masked edit runs at the source's own size: the quote and the result name it when another was asked for.
    const masked8k = { projectId, sourceAssetId: id(1), maskImageAssetId: 'IMG-B0', prompt: 'Make it blue.', resolution: '8k' }
    const maskedSize = /keeps the picture's own size, so this runs at 1K, not 8K\./
    assert.match((await editImage.run(masked8k, ctx)).data.message, maskedSize)
    const maskedResult = await editImage.run({ ...masked8k, confirm: true, approvedCredits: 24 }, ctx)
    assert.match(maskedResult.text, maskedSize)
    assert.equal(maskedResult.data.resolution, '1k')
    await generateAntigravityImage.run({ projectId, prompt: 'A lighthouse.', referenceAssetIds: ['IMG-A1'], requestId: id(9) }, ctx)
    assert.deepEqual(d.sent(antigravityRoute).at(-1).referenceAssetIds, [id(1)])
    assert.equal(d.sent(antigravityRoute).at(-1).requestId, id(9))
    assert.equal((await setAppSettings.run({ antigravityImagesEnabled: false }, ctx)).data.antigravityImagesEnabled, false)
    // Slates Director on Antigravity: the desktop takes it since the release after 1.6.26, so an older one is refused with the way to do it by hand.
    const onAntigravity = { studioAgentHost: 'antigravity', studioAgentAntigravityModel: 'gemini-3-pro', studioAgentAntigravityEffort: 'high' }
    await setAppSettings.run(onAntigravity, ctx)
    assert.deepEqual(d.sent('POST /agent/app-settings').at(-1), onAntigravity)
    const before = await desktop({}, { without: ['agent-host-antigravity'] })
    await assert.rejects(setAppSettings.run({ studioAgentHost: 'antigravity' }, ctxFor(before)), /Antigravity.*Settings → AI tools/)
    await assert.rejects(setAppSettings.run({ studioAgentAntigravityModel: '' }, ctxFor(before)), /Antigravity/)
    const old = await desktop({}, { without: ['nb3-studio-v1', 'antigravity-images-v1'] })
    await assert.rejects(upscaleImage.run(nb3, ctxFor(old)), /update/i)
    await assert.rejects(generateAntigravityImage.run({ projectId, prompt: 'A lighthouse.' }, ctxFor(old)), /update/i)
    console.log('quote-ops: Studio quotes and held sends, NB3 upscale, video and mask inputs, Antigravity and its app setting passed')
  }

  // ── 9. a board batch asked for twice is paid once ─────────────────────────
  {
    const shotIds = [id(1), id(2)]
    const batch = 'POST /agent/shots/batch-generate'
    // Answers as `orderFromShots` in slate's agent/routes.ts. A Shot being made changes the quote, and a drafted one leaves it.
    const board = () => {
      const orders = new Map()
      const state = { charged: 0, price: 5 }
      const quote = (input) => {
        const items = input.shotIds.filter(() => !(input.draft && state.charged)).map((shotId) => ({ shotId, code: shotId.slice(-2), name: 'Shot', model: 'seedance-2.5', prompt: 'Rain.', credits: state.price, blocked: null }))
        return { fingerprint: `fp-${state.price}-${state.charged}-${items.length}`, items }
      }
      const run = (body) => {
        if (body.fingerprint !== quote(body).fingerprint) throw new Error('The recipes or quote changed. Review a fresh quote before generating.')
        state.charged += body.shotIds.length
        return { results: body.shotIds.map((shotId) => ({ shotId, status: 'completed', take: state.charged })) }
      }
      return { state, routes: {
        'GET /agent/shots/get': (q) => ({ shot: { id: q.id, projectId, model: 'seedance-2.5', name: 'Shot', rawPrompt: 'Rain on glass.', params: {}, referenceCount: 1, references: [{ kind: 'image' }], cuts: 1 } }),
        'POST /agent/shots/quote': ({ input }) => quote(input),
        [batch]: (body) => {
          if (body.requestId === undefined) return run(body)
          const asked = JSON.stringify([body.shotIds, body.draft ?? null])
          const first = orders.get(body.requestId)
          if (first && first.asked !== asked) throw new Error('This requestId already belongs to a different order. Send a new one for a new order.')
          if (first) return first.answer
          const answer = run(body)
          orders.set(body.requestId, { asked, answer })
          return answer
        },
      } }
    }
    /** The desktop gets the batch and works; the caller's first `times` waits end with this error. */
    const lose = async (times, code, work, onLost = () => {}) => {
      const real = globalThis.fetch
      globalThis.fetch = async (url, init) => {
        const res = await real(url, init)
        if (!String(url).endsWith('/agent/shots/batch-generate') || times-- <= 0) return res
        onLost()
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('lost'), { code }) })
      }
      try { return await work() } finally { globalThis.fetch = real }
    }
    const timedOut = 'UND_ERR_HEADERS_TIMEOUT'
    const ask = (d, input, extra = {}) => generateFromShots.run(generateFromShots.input.parse({ projectId, shotIds, ...input }), { ...ctxFor(d), ...extra })
    const current = async () => { const b = board(); return { ...b, d: await desktop(b.routes, { withCaps: ['shot-orders'] }) } }

    for (const draft of [undefined, {}]) {
      const { d, state } = await current()
      const quoted = (await ask(d, { draft })).data
      assert.match(quoted.requestId, /^[A-Za-z0-9_-]{8,64}$/, 'the quote names the id its batch is ordered under')
      assert.match((await ask(d, { draft })).text, new RegExp(`The takes land in project .*${projectId}`), 'and the project it is for')
      const order = { draft, confirm: true, fingerprint: quoted.fingerprint, requestId: quoted.requestId }
      const made = await lose(2, timedOut, () => ask(d, order))
      assert.equal(state.charged, 2, 'two waits that timed out and one that answered: each Shot is paid for once')
      assert.equal(made.data.results.length, 2, 'and the first run is the answer')
      const sends = d.sent(batch)
      assert.equal(sends.length, 3)
      for (const send of sends) assert.deepEqual(send, sends[0], 'every ask is the same order')
      assert.deepEqual([sends[0].requestId, sends[0].shotIds], [quoted.requestId, shotIds])
      // The host gave up first, so the agent asks by hand, and the quote has moved on since.
      const byHand = await ask(d, order)
      assert.deepEqual(byHand.data.results, made.data.results, 'asked again by hand: the first run, not a fresh quote')
      assert.equal(state.charged, 2)
    }
    {
      const { d, state } = await current()
      const { fingerprint } = (await ask(d, {})).data
      await lose(1, timedOut, () => ask(d, { confirm: true, fingerprint }))
      assert.equal(state.charged, 2, 'a confirmed call that names no id gets one of its own')
      assert.match(d.sent(batch)[0].requestId, /^[A-Za-z0-9_-]{8,64}$/)
    }
    {
      const { d, state } = await current()
      const { fingerprint } = (await ask(d, {})).data
      const lost = await lose(1, 'ECONNRESET', () => ask(d, { confirm: true, fingerprint }).catch((e) => e))
      const [{ requestId }] = d.sent(batch)
      assert.ok(lost.message.includes(requestId), 'a lost connection names the id to ask again with')
      await ask(d, { confirm: true, fingerprint, requestId })
      assert.equal(state.charged, 2)
    }
    {
      const { d } = await current()
      const { fingerprint } = (await ask(d, {})).data
      const stop = new AbortController()
      const stopped = await lose(9, timedOut, () => ask(d, { confirm: true, fingerprint }, { signal: stop.signal }).catch((e) => e), () => stop.abort())
      assert.equal(d.sent(batch).length, 1, 'a cancelled call stops asking')
      assert.ok(stopped.message.includes(d.sent(batch)[0].requestId))
    }
    {
      const { d, state } = await current()
      const quoted = (await ask(d, {})).data
      state.price = 50
      const refused = await ask(d, { confirm: true, fingerprint: quoted.fingerprint, requestId: quoted.requestId }).catch((e) => e)
      assert.match(refused.message, /quote changed/, 'a price that moved before the order was sent is refused')
      assert.doesNotMatch(refused.message, /requestId/)
      assert.equal(state.charged, 0)
      assert.equal((await ask(d, { confirm: true, fingerprint: quoted.fingerprint })).data.requires_confirm, true, 'and without an id it is quoted again')
    }
    {
      const b = board()
      const d = await desktop(b.routes, { without: ['shot-orders'] })
      const quoted = (await ask(d, {})).data
      assert.equal(quoted.requestId, undefined, 'an older desktop would ignore the id, so none is named')
      const lost = await lose(1, timedOut, () => ask(d, { confirm: true, fingerprint: quoted.fingerprint }).catch((e) => e))
      assert.match(lost.message, /slates_list_generations/)
      assert.deepEqual([d.sent(batch).length, d.sent(batch)[0].requestId, b.state.charged], [1, undefined, 2], 'and is never sent a second batch')
      await assert.rejects(ask(d, { confirm: true, fingerprint: quoted.fingerprint, requestId: 'order-0001' }), /Update Slates/)
      assert.equal(d.sent(batch).length, 1)
    }
    // In the background: a take that outlasts the limit. The stand-in's route holds a waiting call until its takes are made.
    {
      const b = board()
      const made = [], orders = new Set()
      let finish = () => {}
      const finished = new Promise((done) => { finish = done })
      const takeOf = (shotId) => `cccccccc-cccc-5ccc-accc-${shotId.slice(-12)}`
      const soFar = (ids) => ids.map((shotId, i) => ({ shotId, name: 'Shot', status: made.includes(shotId) ? 'completed' : i === made.length ? 'processing' : 'waiting', generationId: takeOf(shotId) }))
      const d = await desktop({ ...b.routes,
        [batch]: async (body) => {
          if (!orders.has(body.requestId)) { orders.add(body.requestId); b.state.charged += body.shotIds.length }
          if (!body.background) await finished
          const results = soFar(body.shotIds)
          return { results, ...(body.background && made.length < body.shotIds.length ? { background: true } : {}) }
        },
        'GET /agent/generation/status': ({ id: take }) => {
          const shotId = shotIds.find((one) => takeOf(one) === take)
          return made.includes(shotId) ? { found: true, generation: { id: take, status: 'completed', model: 'seedance-2.5' }, asset: { id: id(70), code: 'VID-C1', type: 'video' } }
            : { found: false, status: 'pending', note: 'This Shot is waiting for its turn.' }
        },
      }, { withCaps: ['shot-orders', 'shots-background'] })
      const quoted = await ask(d, {})
      assert.match(quoted.text, /with confirm: true and background: true \(video takes longer/, 'a video quote says how to send it')
      const order = { confirm: true, fingerprint: quoted.data.fingerprint, requestId: quoted.data.requestId }
      const LIMIT = 1_000 // Any host's wait: the take is not made until `finish`.
      const within = (call) => { let timer; return Promise.race([call, new Promise((done) => { timer = setTimeout(done, LIMIT, 'gave up') })]).finally(() => clearTimeout(timer)) }
      const waiting = ask(d, order)
      assert.equal(await within(waiting), 'gave up', 'setup: a call that waits outlasts the limit')
      const sent = await within(ask(d, { ...order, background: true }))
      assert.notEqual(sent, 'gave up')
      assert.deepEqual([sent.data.status, sent.data.generationIds, sent.data.requestId], ['processing', shotIds.map(takeOf), order.requestId], 'the ids come back at once, on the order that is already going')
      assert.match(sent.text, /STILL BEING MADE, one at a time; nothing has failed/)
      assert.match(sent.text, /slates_get_generation_status/)
      assert.ok(sent.text.includes(`requestId=${order.requestId}: nothing is charged twice`))
      assert.match(sent.text, /a Shot still waiting is not sent or charged if Slates closes first/, 'what a restart loses is not promised')
      assert.doesNotMatch(sent.text, /Generations survive app restarts/)
      const follow = (take) => getGenerationStatus.run({ generationId: take }, ctxFor(d))
      assert.equal((await follow(sent.data.generationIds[1])).data.status, 'pending')
      made.push(shotIds[0])
      const half = await within(ask(d, { ...order, background: true }))
      assert.deepEqual([half.data.generationIds, half.data.results.map((r) => r.status)], [[takeOf(shotIds[1])], ['completed', 'processing']], 'asked again: what is made, and what is left')
      made.push(shotIds[1]); finish()
      assert.equal((await follow(sent.data.generationIds[1])).data.status, 'completed')
      const over = await ask(d, { ...order, background: true })
      assert.deepEqual([over.data.background, over.data.results.map((r) => r.status)], [undefined, ['completed', 'completed']])
      await waiting
      assert.equal(b.state.charged, 2, 'five asks, each Shot paid for once')
      assert.ok(d.sent(batch).every((body) => body.requestId === order.requestId))
      // Without a price approved, background sends nothing; an app that has no such way says so before anything is sent.
      const count = d.sent(batch).length
      assert.equal((await ask(d, { background: true })).data.requires_confirm, true)
      assert.equal(d.sent(batch).length, count)
      const older = await desktop(board().routes, { withCaps: ['shot-orders'], without: ['shots-background'] })
      assert.doesNotMatch((await ask(older, {})).text, /background: true/, 'an app without it is never told to use it')
      await assert.rejects(ask(older, { ...order, background: true }), /leave it out to wait.*Update Slates/)
      assert.deepEqual(older.sent(batch), [])
    }
    // A Shot that failed is said as failed, with its reason, never "nothing has failed"; one of several pictures has an id for each.
    {
      const pictures = [id(81), id(82), id(83)]
      const d = await desktop({ ...board().routes, [batch]: () => ({ background: true, results: [
        { shotId: shotIds[0], name: 'Shot', status: 'failed', generationId: id(80), error: 'The provider refused the picture.' },
        { shotId: shotIds[1], name: 'Shot', status: 'processing', generationId: pictures[0], generationIds: pictures },
      ] }), 'GET /agent/generation/status': ({ id: take }) => ({ found: true, generation: { id: take, status: 'cancelled', error: 'Slates closed before this order was finished.' }, asset: null,
        order: { requestId: 'order-0001', shotIds } }) }, { withCaps: ['shot-orders', 'shots-background'] })
      const { fingerprint, requestId } = (await ask(d, {})).data
      const said = await ask(d, { confirm: true, fingerprint, requestId, background: true })
      assert.doesNotMatch(said.text, /nothing has failed/)
      assert.match(said.text, /failed \(The provider refused the picture\)/)
      assert.deepEqual(said.data.generationIds, pictures, 'every picture is followed')
      assert.match(said.text, /3 pictures: /)
      const { data } = await getGenerationStatus.run({ generationId: id(82) }, ctxFor(d))
      assert.deepEqual([data.status, data.error, data.order], ['cancelled', 'Slates closed before this order was finished.', { requestId: 'order-0001', shotIds }], 'an order Slates closed on says what finishes it')
      const inLine = await desktop({ 'GET /agent/generation/status': ({ id: take }) => ({ found: true, generation: { id: take, status: 'processing', waiting: 'Waiting in line, 3 ahead' }, asset: null }) })
      const held = (await getGenerationStatus.run({ generationId: id(82) }, ctxFor(inLine))).data
      assert.equal(held.status, 'processing')
      assert.match(held.waiting, /^Waiting in line, 3 ahead\. .*do not send it again/, 'a take in line says its place, and that a second send is not needed')
    }
    console.log('quote-ops: a board batch asked for again under its requestId is paid once; in the background it answers while a take is still being made')
  }

  // ── 10. an order already placed is fetched, and its price is not asked about twice ──
  {
    const lookup = (requestId) => `GET /agent/orders/${requestId}`
    const item = { shotId: id(1), code: 'SHOT-A1', name: 'Shot', model: 'seedance-2.5', prompt: 'Rain.', credits: 60, blocked: null }
    const made = { asset: { id: id(50), code: 'IMG-C1' }, credits: 24 }
    for (const [op, tool, send, args] of [
      [generateFromShots, 'shots', 'POST /agent/shots/batch-generate', { projectId, shotIds: [id(1)], fingerprint: 'fp-then' }],
      [upscaleImage, 'upscale', 'POST /agent/generation/upscale-image', { projectId, assetId: 'IMG-A1', engine: 'nano-banana-3', resolution: '8k', approvedCredits: 24 }],
      [imageStudio, 'studio', 'POST /agent/generation/image-studio', { projectId, action: 'svg_layering', prompt: 'Blue circles.', approvedCredits: 24 }],
    ]) {
      const requestId = id(60)
      const routes = {
        ...assetRoutes,
        'GET /agent/shots/get': (q) => ({ shot: { id: q.id, projectId, model: 'seedance-2.5', name: 'Shot', rawPrompt: 'Rain.', params: {}, referenceCount: 1, references: [{ kind: 'image' }], cuts: 1 } }),
        'POST /agent/shots/quote': () => ({ fingerprint: 'fp-now', items: [item] }),
        // Any doubt is a no in the app, and an unknown tool is an error there.
        [lookup(requestId)]: (q) => ({ ordered: q.for === tool }),
        [send]: () => (tool === 'shots' ? { results: [{ shotId: id(1), status: 'completed' }] } : { success: true, ...made }),
      }
      /** One call as the MCP server makes it, at a host that can show a form: how often a person was asked. */
      const call = async (d, patch = {}) => {
        const input = op.input.parse({ ...args, requestId, confirm: true, ...patch })
        let asked = 0
        const answer = await runWithConsent({
          opId: op.id, gate: confirmGate(toolDefinition(op).inputSchema), args: input, hostCanAsk: true,
          run: (over) => op.run({ ...input, ...over }, ctxFor(d, cloud({}, 24))),
          ask: async () => { asked++; return false },
        })
        return { asked, declined: 'declined' in answer, sent: d.sent(send).length }
      }
      const now = { withCaps: ['shot-orders', 'order-lookup', 'nb3-studio-v1'] }
      const d = await desktop(routes, now)
      assert.deepEqual(await call(d), { asked: 0, declined: false, sent: 1 }, `${tool}: a placed order is fetched with no form`)
      assert.deepEqual(d.sent(lookup(requestId)), [{ for: tool }])
      assert.deepEqual([d.sent(send)[0].requestId ?? d.sent(send)[0].generationId], [requestId], `${tool}: under the id it was ordered with`)
      const elsewhere = await desktop({ ...routes, [lookup(requestId)]: () => ({ ordered: false }) }, now)
      assert.deepEqual(await call(elsewhere), { asked: 1, declined: true, sent: 0 }, `${tool}: an id this tool never ordered is asked about, and a no sends nothing`)
      const older = await desktop(routes, { withCaps: ['shot-orders', 'nb3-studio-v1'], without: ['order-lookup'] })
      assert.deepEqual(await call(older), { asked: 1, declined: true, sent: 0 }, `${tool}: a desktop that cannot say is asked about as before`)
      assert.deepEqual(older.sent(lookup(requestId)), [])
      const failed = await desktop({ ...routes, [send]: () => { throw new Error('The provider refused this picture.') } }, now)
      await assert.rejects(call(failed), /The provider refused/, `${tool}: a take that failed answers with its error`)
    }
    console.log('quote-ops: an order already placed is fetched with no second price form; another tool, or an older desktop, is asked as before')
  }

  {
    const asset = { id: id(52), code: 'IMG-D2' }, cells = ['1A', '2B']
    const first = { cell: '1A', generationId: 'a', status: 'failed', reason: 'Rejected' }
    const second = { cell: '2B', generationId: 'b', status: 'completed', asset }
    let reply = { success: false, cells, generationIds: ['a', 'b'], assets: [asset], results: [first, second], refunded_count: 1 }
    const d = await desktop({ ...assetRoutes,
      'POST /agent/generation/extract-quote': () => ({ cells, credits: 40, creditsPerCell: 20, model: 'nano-banana-3', modelLabel: 'Nano Banana 3', resolution: '2k', aspectRatio: '1:1', notes: [], prompt: 'x' }),
      'POST /agent/generation/extract-cells': () => reply,
    }, { withCaps: ['image-models-v7'] })
    const op = operations.extractGridCells
    const run = () => op.run(op.input.parse({ projectId, assetId: 'IMG-A1', cells, confirm: true, approvedCredits: 40 }), ctxFor(d, cloud({}, 40)))
    const got = await run()
    assert.deepEqual(got.data.cells, ['2B'])
    assert.deepEqual(got.data.results, [first, second])
    reply = { ...reply, assets: [], status: 'processing', stillArriving: ['b'], results: [first, { cell: '2B', generationId: 'b', status: 'processing', reason: 'Downloading' }] }
    const late = await run()
    assert.deepEqual(late.data.results, reply.results)
    assert.deepEqual([late.data.pending_count, late.data.refunded_count, late.data.cost_credits], [1, 1, 20])
    assert.deepEqual(late.data.generationIds, ['b'])
    reply = { ...reply, status: 'failed', stillArriving: [], refunded_count: 2, results: [first, { ...first, cell: '2B', generationId: 'b' }] }
    const failed = await run()
    assert.deepEqual(failed.data.results, reply.results)
    assert.deepEqual([failed.data.paid_count, failed.data.refunded_count, failed.data.cost_credits], [0, 2, 0])
  }
  // ── 10b. a grid that came back in part is said at what it cost: a failed cell is refunded ──
  {
    const d = await desktop({
      ...assetRoutes,
      'POST /agent/generation/extract-quote': () => ({ cells: ['1A', '1B', '1C', '2A'], credits: 80, creditsPerCell: 20, model: 'nano-banana-3', modelLabel: 'Nano Banana 3', resolution: '2k', aspectRatio: '1:1', notes: [], prompt: 'x' }),
      'POST /agent/generation/extract-cells': () => ({ success: false, error: '1 cell failed', cells: ['1A', '1B', '1C', '2A'], assets: [{ id: id(51), code: 'IMG-D1' }, { id: id(52), code: 'IMG-D2' }], stillArriving: ['gen-late'], generationIds: ['a', 'b', 'gen-late', 'c'] }),
    }, { withCaps: ['image-models-v7'] })
    const op = operations.extractGridCells
    const got = await op.run(op.input.parse({ projectId, assetId: 'IMG-A1', cells: ['1A', '1B', '1C', '2A'], confirm: true, approvedCredits: 80 }), ctxFor(d, cloud({}, 80)))
    assert.equal(got.data.cost_credits, 60, 'two saved and one on its way are paid for, the failed one is not')
    assert.ok(!/80 credits/.test(got.text), got.text)
  }

  // ── 11. one sign-in for every agent on the computer ──
  {
    const paid = ['image', 'edit-image', 'extract-cells', 'video', 'audio', 'edit-video', 'image-studio', 'upscale-image'].map((r) => `POST /agent/generation/${r}`)
      .concat('POST /agent/characters/generate-identity')
    const app = async (options = {}) => {
      const d = await desktop({
        ...assetRoutes, ...Object.fromEntries(paid.map((r) => [r, () => ({ success: true, background: true, generationId: 'gen-11', asset: { id: id(50), code: 'IMG-C1' } })])),
        'GET /agent/library': () => ({ items: [] }),
        'POST /agent/generation/video-quote': () => ({ costKey: 'seedance-2.5-720p-5s', credits: 60 }),
        'POST /agent/generation/edit-image-quote': () => ({ costKey: 'nano-banana-3-2k', credits: 60, aspectRatio: '1:1' }),
        'POST /agent/generation/extract-quote': () => ({ cells: ['1A'], credits: 60, creditsPerCell: 60, model: 'nano-banana-3', modelLabel: 'Nano Banana 3', resolution: '2k', aspectRatio: '1:1', notes: [], prompt: 'x' }),
        'GET /agent/generation/upscale-quote': () => ({ credits: 60, factor: 2, width: 10, height: 10, outWidth: 20, outHeight: 20 }),
      }, { withCaps: ['image-models-v7', 'nb3-studio-v1'], ...options })
      return { ...d, spent: () => d.requests.filter((r) => paid.includes(r.key)).length }
    }
    /** One account on the server: every key at `credits`, its own balance and name. */
    const account = (name, credits) => ({
      get: async (path) => {
        const user = { id: name, email: `${name}@example.test`, tier: 'base', license_status: 'active', credit_balance: credits * 100 }
        if (path === '/api/agent/me') return { success: true, user, scopes: [] }
        if (path === '/api/agent/credits/balance') return { success: true, credit_balance: user.credit_balance }
        return cloud({ 'nano-banana-3-2k': credits, 'seedance-2.5-720p-5s': credits }, credits).get(path)
      },
    })
    const asked = []
    const watched = (key) => ({ get: async (path) => { asked.push(path); return key.get(path) }, post: async (path, body) => { asked.push(path); return key.post(path, body) } })
    const ended = { get: async () => { throw new SlatesCloudHttpError('slates-api rejected the auth token (401)', 401) } }
    const KEYS = { 'no key': null, 'an ended key': watched(ended), "another account's key": watched(account('key', 45)) }
    const quotedByApp = {
      generateVideo: { projectId, model: 'seedance-2.5', prompt: 'Rain on a dark window.', aspectRatio: '16:9', duration: 5, videoResolution: '720p', background: true },
      editImage: { projectId, sourceAssetId: id(1), prompt: 'Red jacket.', background: true },
      extractGridCells: { projectId, assetId: 'IMG-A1', cells: ['1A'], background: true },
      upscaleImage: { projectId, assetId: 'IMG-A1', factor: 2 },
    }
    const pricedByServer = {
      generateImage: { projectId, model: 'nano-banana-3', prompt: 'A lighthouse.', aspectRatio: '16:9', background: true },
      generateAudio: { projectId, model: 'seed-audio-1.5', prompt: 'Rain on a tin roof.', durationSeconds: 60, background: true },
      editVideo: { projectId, model: 'seedance-2.5-edit', prompt: 'Make it a rainy night.', videoResolution: '720p', sourceVideoAssetId: 'VID-V1', background: true },
      imageStudio: { projectId, action: 'svg_layering', prompt: 'Stacked blue circles.' },
      'upscaleImage, redrawn': { projectId, assetId: 'IMG-A1', engine: 'nano-banana-3', resolution: '8k' },
      generateCharacterIdentity: { characterId: id(7), projectId, baseAssetId: id(1) },
    }
    const run = async (name, call, ctx) => { const op = operations[name.split(',')[0]]; return op.run(op.input.parse(call), ctx) }
    const headless = { model: 'nano-banana-3', prompt: 'A lighthouse.', aspectRatio: '16:9' }
    const estimate = (model, ctx) => estimateGenerationCost.run(estimateGenerationCost.input.parse(model === 'nano-banana-3' ? { model } : { model, duration: 5, videoResolution: '720p' }), ctx)

    // The next app, signed in: the same price, question and send whatever key the agent has or lacks.
    for (const [which, key] of Object.entries(KEYS)) {
      const d = await app()
      const ctx = ctxFor(d, account('app', 60), key)
      asked.length = 0
      for (const [name, call] of Object.entries({ ...quotedByApp, ...pricedByServer })) {
        const label = `${name} with ${which}`
        const before = d.spent()
        const quote = (await run(name, call, ctx)).data
        assert.deepEqual([quote.requires_confirm, quote.approvedCredits, d.spent()], [true, 60, before], `${label}: asks first, at the app's account's price`)
        const under = (await run(name, { ...call, confirm: true, approvedCredits: 59 }, ctx)).data
        assert.deepEqual([under.quote_exceeded, under.approvedCredits, d.spent()], [true, 60, before], `${label}: a price above the approved one runs nothing`)
        await run(name, { ...call, confirm: true, approvedCredits: 60 }, ctx)
        assert.equal(d.spent(), before + 1, `${label}: the approved price runs once`)
      }
      assert.deepEqual(asked, [], `work in a project never asks ${which}`)
      assert.equal((await estimate('nano-banana-3', ctx)).data.total_credits, 60, `an image estimate with ${which}`)
      assert.equal((await estimate('seedance-2.5', ctx)).data.total_credits, 60, `a video estimate with ${which}`)
      assert.match((await listAvailableModels.run({}, ctx)).text, /nano-banana-3-2k 60/)
      const me = (await getMe.run({}, ctx)).data
      const balance = await getCreditBalance.run({}, ctx)
      assert.deepEqual([me.account_note, balance.data.account_note], [undefined, undefined])
      assert.deepEqual([me.user.id, balance.data.credit_balance], ['app', 6000], `the account and balance shown with ${which} are the app's`)
      const other = which.startsWith('another')
      assert.equal(me.headless_account?.email, other ? 'key@example.test' : undefined, `${which}: the key's account is named only when it is another one`)
      assert.equal(/key@example\.test: 4,500 credits/.test(balance.text), other)
      // With no project the key pays, so the key prices it; with none the call says what to do and nothing is sent.
      if (other) assert.equal((await run('generateImage', headless, ctx)).data.approvedCredits, 45, "a call with no project is priced for the key's account, which pays")
      else await assert.rejects(run('generateImage', headless, ctx), which === 'no key' ? /slates login/ : /401/, `headless with ${which}`)
      assert.ok(d.sent('GET /agent/account/read').every((q) => Object.keys(q).join() === 'path'), 'a read names a path and nothing else')
    }

    // Signed out of the app: work in a project says to sign in, whatever key is here, and sends nothing.
    for (const [which, key] of Object.entries(KEYS)) {
      const d = await app()
      const client = ctxFor(d, account('app', 60), key)
      const ctx = { ...client, desktop: () => { const c = client.desktop(); d.routes['GET /agent/account/read'] = () => ({ signedIn: false }); return c } }
      asked.length = 0
      for (const [name, call] of Object.entries(pricedByServer)) await assert.rejects(run(name, call, ctx), /signed out\. Sign in to the app/, `${name}, signed out, with ${which}`)
      assert.deepEqual([d.spent(), asked], [0, []], `signed out with ${which}: nothing sent, and the key never stands in for the app`)
      if (which.startsWith('another')) {
        assert.equal((await getMe.run({}, ctx)).data.user.id, 'key', 'a working key still answers for itself')
        for (const answer of [await getMe.run({}, ctx), await getCreditBalance.run({}, ctx)]) {
          assert.match(answer.data.account_note, /cloud key.*paid by the account signed in to the Slates app/, "and says it is the key's")
          assert.match(answer.text, /cloud key/)
        }
      }
      else await assert.rejects(getMe.run({}, ctx), /signed out\. Sign in to the app/)
    }

    // 1.6.26, which cannot be asked: what it quotes itself needs no key; the rest says to update, and a working key still serves.
    for (const [which, key] of Object.entries(KEYS)) {
      const d = await app({ without: ['account-read'] })
      const ctx = ctxFor(d, account('app', 60), key)
      for (const [name, call] of Object.entries(quotedByApp)) {
        const before = d.spent()
        assert.equal((await run(name, call, ctx)).data.approvedCredits, 60, `${name} on 1.6.26 with ${which}: the app's own quote`)
        assert.equal((await run(name, { ...call, confirm: true, approvedCredits: 59 }, ctx)).data.quote_exceeded, true)
        assert.equal(d.spent(), before)
        await run(name, { ...call, confirm: true, approvedCredits: 60 }, ctx)
        assert.equal(d.spent(), before + 1)
      }
      const working = which.startsWith('another')
      for (const [name, call] of Object.entries(pricedByServer)) {
        const before = d.spent()
        if (working) assert.equal((await run(name, call, ctx)).data.approvedCredits, 45, `${name} on 1.6.26 with a working key`)
        else await assert.rejects(run(name, call, ctx), /Update Slates .*Nothing was sent or charged/, `${name} on 1.6.26 with ${which}`)
        assert.equal(d.spent(), before)
      }
      assert.equal((await estimate('seedance-2.5', ctx)).data.total_credits, working ? 45 : 60, `a video estimate on 1.6.26 with ${which}`)
      if (!working) await assert.rejects(estimate('nano-banana-3', ctx), /Update Slates/)
      if (!working) await assert.rejects(getCreditBalance.run({}, ctx), /Update Slates/)
      else assert.match((await getCreditBalance.run({}, ctx)).text, /4,500 credits\. This is the account of this computer's cloud key/, 'on 1.6.26 the key is not said to be who pays')
      assert.deepEqual(d.sent('GET /agent/account/read'), [], '1.6.26 is never sent a route it lacks')
    }

    // The app closed: work in a project says so, and a key does not price it.
    const closed = new SlatesDesktopClient({ token: 'check', port: 1 })
    asked.length = 0
    await assert.rejects(run('generateImage', pricedByServer.generateImage, { desktop: () => closed, cloud: () => KEYS["another account's key"] }), (error) => !/Model not in registry|Sign in/.test(error.message))
    assert.deepEqual(asked, [])
    // An app that takes the call and never answers: the key answers for itself in seconds, and work in a project is never the key's.
    {
      const frozen = createServer(() => {})
      await new Promise((done) => frozen.listen(0, '127.0.0.1', done))
      servers.push(frozen)
      const ctx = { desktop: () => new SlatesDesktopClient({ token: 'check', port: frozen.address().port }), cloud: () => account('key', 45) }
      const inTime = (seconds, work) => {
        let timer
        return Promise.race([work, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`still waiting for the frozen app after ${seconds} s`)), seconds * 1000) })]).finally(() => clearTimeout(timer))
      }
      const answers = await inTime(7, Promise.all([getMe.run({}, ctx), getCreditBalance.run({}, ctx), estimate('nano-banana-3', ctx)]))
      assert.deepEqual([answers[0].data.user.id, answers[1].data.credit_balance, answers[2].data.total_credits], ['key', 4500, 45])
      asked.length = 0
      await assert.rejects(inTime(20, new SlatesAccount({ ...ctx, cloud: () => KEYS["another account's key"] }, true).get('/api/agent/models')), /open but not answering\. Nothing was sent or charged/)
      assert.deepEqual(asked, [], 'and no key prices work in a project')
      frozen.closeAllConnections()
    }
    // The server's own refusal, read through the app, is said as it is.
    const d = await app()
    const ctx = ctxFor(d)
    const refusing = { ...ctx, desktop: () => { const c = ctx.desktop(); d.routes['GET /agent/account/read'] = () => ({ signedIn: true, status: 503, body: { error: 'Slates is busy.' } }); return c } }
    await assert.rejects(run('generateImage', pricedByServer.generateImage, refusing), /503.*Slates is busy/)
    assert.equal(d.spent(), 0)
    console.log(`quote-ops: ${Object.keys({ ...quotedByApp, ...pricedByServer }).length} paid tools, the estimate, the balance and the account run on the app's sign-in with no key, an ended key and another account's; signed out nothing is sent; 1.6.26 quotes ${Object.keys(quotedByApp).length} of them itself`)

    // ── 12. a yes is good for the account it was given under ──
    // Through `prepareOperation`, the one door every host uses. A connection is its `guidesRead`.
    const world = { account: 'mark-a', credits: 4 }
    const server = { get account() { return world.account }, get: (path) => account(world.account, world.credits).get(path) }
    const through = (op, call, ctx) => {
      const named = typeof op === 'string' ? operationNamed(op) : undefined
      const { ok, call: ready, message } = prepareOperation(named?.op ?? op, named ? named.input(call) : call)
      assert.ok(ok, message)
      return ready.run(ctx)
    }
    const shotBatch = 'POST /agent/shots/batch-generate'
    paid.push(shotBatch, 'POST /agent/assets/finish-draft')
    const signedIn = async (options) => {
      const d = await app(options)
      Object.assign(d.routes, {
        'GET /agent/shots/get': (q) => ({ shot: { id: q.id, projectId, model: 'seedance-2.5', name: 'Shot', rawPrompt: 'Rain on glass.', params: {}, referenceCount: 1, references: [{ kind: 'image' }], cuts: 1 } }),
        'POST /agent/shots/quote': () => ({ fingerprint: 'fp', items: [{ shotId: id(1), code: 'SHOT-A1', name: 'Shot', model: 'seedance-2.5', prompt: 'Rain.', credits: 60, blocked: null }] }),
        [shotBatch]: () => ({ results: [{ shotId: id(1), status: 'completed' }] }),
        'POST /agent/assets/finish-draft': (b) => {
          if (b.maxCredits < 60) throw new Error('The draft exceeds the approved credit limit')
          return { status: 'processing', generationId: 'gen-12', cost_credits: 60 }
        },
        'GET /agent/assets/quote-draft-finish': () => ({ credits: 60 }),
        'POST /agent/timeline/cut': (b) => {
          if (b.action === 'quoteDrafts') return { quoteId: 'cut-fingerprint', totalCredits: 60 }
          assert.equal(b.action, 'finishDrafts')
          if (b.quoteId !== 'cut-fingerprint') throw new Error('Review a new draft finish quote')
          if (b.maxCredits < 60) throw new Error('The cut exceeds the approved credit limit')
          return { status: 'running', quoteId: b.quoteId }
        },
      })
      return d
    }
    const everyTool = Object.entries({ ...quotedByApp, ...pricedByServer, generateFromShots: { projectId, shotIds: [id(1)] } })
    const d12 = await signedIn()
    for (const [name, call] of everyTool) {
      const op = operations[name.split(',')[0]]
      const ctx = { ...ctxFor(d12, server), guidesRead: connection() }
      Object.assign(world, { account: 'mark-a', credits: 4 })
      const quote = await through(op, { ...call, ...(op === generateFromShots ? {} : { confirm: true }) }, ctx)
      const spent = d12.spent()
      assert.deepEqual([quote.data.requires_confirm, quote.data.approvedAccount], [true, 'mark-a'], `${name}: the quote names its account`)
      assert.match(quote.text, /approvedAccount/, `${name}: in its words too`)
      Object.assign(world, { account: 'mark-b', credits: 36 })
      const yes = { ...call, confirm: true, ...(quote.data.requestId ? { requestId: quote.data.requestId } : {}), ...(op === generateFromShots ? { fingerprint: quote.data.fingerprint } : { approvedCredits: 9999 }) }
      // Named by the yes, and left out of it on the connection that was quoted: both are A's yes.
      for (const [how, sent, on] of [['named', { ...yes, approvedAccount: 'mark-a' }, { ...ctx, guidesRead: undefined }], ['left out', yes, ctx]]) {
        const again = await through(op, sent, on)
        assert.equal(d12.spent(), spent, `${name}, ${how}: B never pays on A's yes`)
        assert.deepEqual([again.data.requires_confirm, again.data.account_changed, again.data.approvedAccount], [true, true, 'mark-b'], `${name}, ${how}: B's price is asked for`)
        assert.match(again.text, /not the one this price was approved on, so nothing was sent or charged/)
        if (name in pricedByServer) assert.equal(again.data.approvedCredits, 36, `${name}: and it is B's price`)
      }
      await through(op, { ...yes, approvedAccount: 'mark-b' }, ctx)
      assert.equal(d12.spent(), spent + 1, `${name}: B's own yes runs once`)
      assert.equal(d12.requests.filter((r) => paid.includes(r.key)).at(-1).account, 'mark-b', `${name}: and tells the app whose yes it is`)
      // Named by nobody and remembered by nothing: a new connection, or the CLI. Whose price it was cannot be told.
      for (const [how, guidesRead] of [['a new connection', connection()], ['the CLI', undefined]]) {
        const again = await through(op, yes, { ...ctx, guidesRead })
        assert.equal(d12.spent(), spent + 1, `${name}, ${how}: a yes to nobody knows whose price is not sent`)
        assert.deepEqual([again.data.requires_confirm, again.data.account_changed, again.data.approvedAccount], [true, undefined, 'mark-b'], `${name}, ${how}`)
        assert.match(again.text, /cannot tell.*nothing was sent or charged/, `${name}, ${how}`)
        if (yes.requestId) assert.equal(again.data.requestId, yes.requestId, `${name}, ${how}: the same order, so asking again still pays once`)
      }
    }
    {
      // Several yeses wait at once, and none of them names its account: each is still its own quote's, whatever is asked in between.
      const priced = async (ctx, account, call, op) => { Object.assign(world, { account, credits: 45 }); return through(op, { ...call, ...(op === generateFromShots ? {} : { confirm: true }) }, ctx) }
      const yesTo = (quote, call, op) => ({ ...call, confirm: true, ...(op === generateFromShots ? { fingerprint: quote.data.fingerprint } : { approvedCredits: 9999 }) })
      const finish = { projectId, assetId: 'VID-V1', resolution: '1080p', confirm: true, maxCredits: 60 }
      const estimate = (ctx) => through(estimateGenerationCost, { model: 'nano-banana-3' }, ctx)
      const between = {
        'nothing': () => {},
        'an estimate': estimate,
        "a finish's refusal": (ctx) => assert.rejects(through(operations.finishDrafts, finish, ctx), /nothing was sent or charged/),
        "a finish's refusal and an estimate": async (ctx) => { await assert.rejects(through(operations.finishDrafts, finish, ctx)); await estimate(ctx) },
        "B's own yes": async (ctx) => { const b = await priced(ctx, 'mark-b', pricedByServer.generateImage, generateImage); await through(generateImage, { ...yesTo(b, pricedByServer.generateImage, generateImage), approvedAccount: 'mark-b' }, ctx) },
      }
      for (const [name, call] of everyTool) {
        const op = operations[name.split(',')[0]]
        for (const [what, happens] of name === 'generateImage' ? Object.entries(between) : [['nothing', () => {}]]) {
          for (const restarted of [false, true]) {
            const ctx = { ...ctxFor(d12, server), guidesRead: connection() }
            const quotes = []
            for (const _ of [1, 2, 3]) quotes.push(await priced(ctx, 'mark-a', call, op))
            // The agent's server starts again: it remembers no quote, and the first yes is the first it hears of any.
            if (restarted) { ctx.guidesRead = connection(); await through(op, yesTo(quotes[0], call, op), ctx) }
            world.account = 'mark-b'
            await happens(ctx)
            const spent = d12.spent()
            for (const [n, quote] of quotes.entries()) {
              const again = await through(op, yesTo(quote, call, op), ctx)
              assert.deepEqual([d12.spent(), again.data.requires_confirm, again.data.approvedAccount], [spent, true, 'mark-b'], `${name}, ${what} in between${restarted ? ', after a restart' : ''}: A's yes ${n + 1} is not B's to pay`)
            }
            // Naming the account settles it, for whoever is signed in: A's yes still waits for A.
            assert.equal((await through(op, { ...yesTo(quotes[0], call, op), approvedAccount: 'mark-a' }, ctx)).data.account_changed, true, name)
            world.account = 'mark-a'
            assert.notEqual((await through(op, { ...yesTo(quotes[0], call, op), approvedAccount: 'mark-a' }, ctx)).data.requires_confirm, true, `${name}: A is back, and is not asked again`)
            assert.equal(d12.spent(), spent + 1, `${name}: and pays once`)
          }
        }
        // A yes that names an account the connection was not quoted on shows there are two: the next one has to say.
        {
          const ctx = { ...ctxFor(d12, server), guidesRead: connection() }
          const quote = await priced(ctx, 'mark-b', call, op)
          world.account = 'mark-a'
          await through(op, { ...yesTo(quote, call, op), approvedAccount: 'mark-a' }, ctx)
          world.account = 'mark-b'
          const spent = d12.spent()
          assert.deepEqual([(await through(op, yesTo(quote, call, op), ctx)).data.requires_confirm, d12.spent()], [true, spent], name)
        }
        // One person, one account: however much is asked in between, no yes is asked for twice, named or not.
        const ctx = { ...ctxFor(d12, server), guidesRead: connection() }
        const quotes = []
        for (const _ of [1, 2, 3]) quotes.push(await priced(ctx, 'mark-a', call, op))
        await estimate(ctx)
        const spent = d12.spent()
        for (const quote of quotes) await through(op, yesTo(quote, call, op), ctx)
        assert.equal(d12.spent(), spent + 3, `${name}: one account is asked once`)
      }
    }
    {
      // A cheap call needs no confirm, so one sent on another account's price is the only thing to ask about.
      const ctx = { ...ctxFor(d12, server), guidesRead: undefined }
      Object.assign(world, { account: 'mark-b', credits: 3 })
      const spent = d12.spent()
      const cheap = { ...pricedByServer.generateImage, approvedAccount: 'mark-a' }
      assert.equal((await through(generateImage, cheap, ctx)).data.account_changed, true)
      assert.equal(d12.spent(), spent)
      // A finish cannot quote itself: it says which tool does.
      const finish = { projectId, assetId: 'VID-V1', resolution: '1080p', confirm: true, maxCredits: 60 }
      const quote = await through(operations.quoteDrafts, { projectId, assetId: 'VID-V1', resolution: '1080p' }, ctx)
      assert.equal(quote.data.approvedAccount, 'mark-b')
      await assert.rejects(through(operations.finishDrafts, { ...finish, approvedAccount: 'mark-a' }, ctx), /nothing was sent or charged.*slates_quote_drafts/)
      assert.equal(d12.spent(), spent)
      await through(operations.finishDrafts, { ...finish, approvedAccount: 'mark-b' }, ctx)
      assert.equal(d12.spent(), spent + 1)
      const finishCtx = { ...ctx, guidesRead: connection() }
      for (const [quoteName, finishName, target] of [
        ['slates_quote_drafts', 'slates_finish_drafts', { projectId, assetId: 'VID-V1', resolution: '1080p' }],
        ['slates_quote_draft_finish', 'slates_finish_draft', { projectId, assetId: 'VID-V1', resolution: '1080p' }],
        ['slates_quote_drafts', 'slates_finish_drafts', { projectId, timelineId: id(9) }],
        ['slates_quote_cut_drafts', 'slates_finish_cut_drafts', { projectId, timelineId: id(9) }],
      ]) {
        const { data } = await through(quoteName, target, finishCtx)
        assert.equal(data.approvedAccount, 'mark-b')
        const args = { ...target, ...(target.timelineId ? { quoteId: data.quoteId } : {}),
          confirm: true, maxCredits: data.totalCredits ?? data.credits, approvedAccount: data.approvedAccount }
        const path = target.timelineId ? 'POST /agent/timeline/cut' : 'POST /agent/assets/finish-draft'
        const sent = d12.sent(path).length
        await assert.rejects(through(finishName, { ...args, approvedAccount: 'mark-a' }, finishCtx), /nothing was sent or charged.*slates_quote_drafts/)
        assert.equal(d12.sent(path).length, sent)
        await assert.rejects(through(finishName, { ...args, maxCredits: 59 }, finishCtx), /exceeds the approved credit limit/)
        if (target.timelineId) await assert.rejects(through(finishName, { ...args, quoteId: 'old' }, finishCtx), /Review a new draft finish quote/)
        const ready = await through(finishName, args, finishCtx)
        assert.equal(ready.data.status, target.timelineId ? 'running' : 'processing')
        const expected = target.timelineId ? { ...target, quoteId: 'cut-fingerprint', action: 'finishDrafts' }
          : { ...target, assetId: id(2) }
        assert.deepEqual(d12.sent(path).at(-1), { ...expected, confirm: true, maxCredits: 60, background: true })
      }
      const finishedDrafts = d12.spent()
      // The person's own yes, through the consent gate: another account signs in while the form is open.
      const ready = prepareOperation(generateImage, pricedByServer.generateImage).call
      Object.assign(world, { account: 'mark-a', credits: 60 })
      const outcome = await runWithConsent({ opId: generateImage.id, gate: 'price-asks', args: ready.input, hostCanAsk: true, run: (patch) => ready.run(ctx, patch), ask: async () => { world.account = 'mark-b'; return true } })
      assert.deepEqual([outcome.data.account_changed, d12.spent()], [true, finishedDrafts], "the form's yes is A's as well")
      // With no project the key pays, so the mark of the key's account goes with the price: the one the app gives it.
      const appsMark = desktopSource('src/main/agent/approvedAccount.ts')
      if (existsSync(appsMark)) assert.ok(readFileSync(appsMark, 'utf8').includes("createHash('sha256').update(`approved-account:${account}`).digest('hex').slice(0, 12)"), 'the app makes its mark the same way')
      const headed = { ...ctx, cloud: () => ({ credentialKey: 'k1', ...account('key', 45) }) }
      assert.equal((await through(generateImage, headless, headed)).data.approvedAccount, markOf('key'))
      const yes = { ...headless, confirm: true, approvedCredits: 9999 }
      assert.equal((await through(generateImage, { ...yes, approvedAccount: markOf('somebody') }, headed)).data.account_changed, true)
      // The person's app and key are one account: the price they approved from an estimate is not asked for again.
      const bought = []
      const same = { ...headed, cloud: () => ({ ...headed.cloud(), post: async (path) => { bought.push(path); throw new SlatesCloudHttpError('sent', 402) } }) }
      Object.assign(world, { account: markOf('key'), credits: 45 })
      const estimated = await through(estimateGenerationCost, { model: 'nano-banana-3' }, same)
      assert.equal(estimated.data.approvedAccount, markOf('key'))
      await through(generateImage, { ...yes, approvedAccount: estimated.data.approvedAccount }, same).then((said) => assert.equal(said.data.account_changed, undefined, 'one person, asked once'), () => {})
      assert.ok(bought.length, 'one person, asked once: the yes is sent')
      // The app's account and the key's are two, at one price: a yes to the first is not spent on the second, either way round.
      for (const order of ['app first', 'key first']) {
        bought.length = 0
        const both = { ...same, guidesRead: connection() }
        Object.assign(world, { account: 'mark-a', credits: 45 })
        const inProject = pricedByServer.generateImage
        const spentBefore = d12.spent()
        const priced = order === 'app first' ? await through(estimateGenerationCost, { model: 'nano-banana-3' }, both) : await through(generateImage, headless, both)
        assert.equal(priced.data.approvedAccount, order === 'app first' ? 'mark-a' : markOf('key'))
        const said = await through(generateImage, order === 'app first' ? yes : { ...inProject, confirm: true, approvedCredits: 9999 }, both)
        assert.deepEqual([bought, d12.spent() - spentBefore, said.data.account_changed, said.data.approvedAccount], [[], 0, true, order === 'app first' ? markOf('key') : 'mark-a'], order)
        const next = order === 'app first' ? yes : { ...inProject, confirm: true, approvedCredits: 9999 }
        assert.match((await through(generateImage, next, both)).text, /cannot tell.*nothing was sent or charged.*send that yes again/, `${order}: a yes that names neither could be to either`)
        assert.deepEqual([bought, d12.spent() - spentBefore], [[], 0], order)
        await through(generateImage, { ...next, approvedAccount: said.data.approvedAccount }, both).catch(() => {})
        assert.equal(bought.length + d12.spent() - spentBefore, 1, `${order}: the yes to that one runs`)
      }
      // With no app the key answers the estimate, and names itself: its yes is not asked for again.
      for (const [how, desktop] of [['closed', () => closed], ['too old', ctxFor(await app({ without: ['account-read', 'approved-account'] })).desktop]]) {
        bought.length = 0
        const alone = { ...same, desktop, guidesRead: connection() }
        assert.equal((await through(estimateGenerationCost, { model: 'nano-banana-3' }, alone)).data.approvedAccount, markOf('key'), how)
        await through(generateImage, yes, alone).catch(() => {})
        assert.ok(bought.length, `${how}: asked once`)
      }
      // A key the server will not name: a yes that names an account is not sent on it.
      bought.length = 0
      const unnamed = { ...same, cloud: () => ({ ...same.cloud(), credentialKey: 'k2', get: async (path) => { if (path === '/api/agent/me') throw new Error('slates-api /api/agent/me timed out'); return account('key', 45).get(path) } }) }
      await assert.rejects(through(generateImage, { ...yes, approvedAccount: markOf('key') }, unnamed), /timed out/)
      assert.deepEqual(bought, [])
    }
    {
      // The app is there and cannot say who is signed in: a yes given to somebody's price is not sent, by name or by memory.
      const unsaid = await signedIn()
      const ctx = { ...ctxFor(unsaid, server), guidesRead: connection() }
      for (const [name, call] of everyTool) {
        const op = operations[name.split(',')[0]]
        Object.assign(world, { account: 'mark-a', credits: 60 })
        const quote = await through(op, { ...call, ...(op === generateFromShots ? {} : { confirm: true }) }, ctx)
        const yes = { ...call, confirm: true, ...(quote.data.requestId ? { requestId: quote.data.requestId } : {}), ...(op === generateFromShots ? { fingerprint: quote.data.fingerprint } : { approvedCredits: 9999 }) }
        world.account = null
        for (const [how, sent, on] of [['named', { ...yes, approvedAccount: 'mark-a' }, { ...ctx, guidesRead: undefined }], ['remembered', yes, ctx]]) {
          await assert.rejects(through(op, sent, on), /could not check which account pays.*Nothing was sent or charged/, `${name}, ${how}`)
        }
        assert.equal(unsaid.spent(), 0, `${name}: nothing sent`)
      }
      await assert.rejects(through(operations.finishDrafts, { projectId, assetId: 'VID-V1', resolution: '1080p', confirm: true, maxCredits: 60, approvedAccount: 'mark-a' }, ctx), /could not check which account pays/)
      // A call small enough to need no yes is priced and asked about, not sent.
      world.credits = 3
      assert.equal((await through(generateImage, { ...pricedByServer.generateImage, approvedAccount: 'mark-a' }, { ...ctx, guidesRead: undefined })).data.requires_confirm, true)
      world.credits = 60
      assert.equal(unsaid.spent(), 0)
      await assert.rejects(through(generateImage, { ...pricedByServer.generateImage, confirm: true, approvedCredits: 60 }, { ...ctx, guidesRead: undefined }), /could not check which account pays/, 'nor one that names nobody')
      assert.equal(unsaid.spent(), 0)
      // Another account's order is not B's: B's price comes with an id of its own, and B's yes to it runs.
      for (const [name, op, call] of [['Shots', generateFromShots, { projectId, shotIds: [id(1)] }], ['an upscale', upscaleImage, quotedByApp.upscaleImage], ['Image Studio', imageStudio, Object.entries({ ...quotedByApp, ...pricedByServer }).find(([key]) => key.startsWith('imageStudio'))[1]]]) {
        Object.assign(world, { account: 'mark-a', credits: 60 })
        const first = await through(op, { ...call, ...(op === generateFromShots ? {} : { confirm: true }) }, ctx)
        assert.ok(first.data.requestId, name)
        world.account = 'mark-b'
        const again = await through(op, { ...call, confirm: true, requestId: first.data.requestId, approvedAccount: 'mark-a', ...(op === generateFromShots ? { fingerprint: first.data.fingerprint } : { approvedCredits: 9999 }) }, ctx)
        assert.equal(again.data.account_changed, true)
        assert.ok(again.data.requestId && again.data.requestId !== first.data.requestId, `${name}: a new account, a new requestId`)
        assert.ok(!again.text.includes(first.data.requestId), `${name}: and no word of the old one`)
      }
    }
    {
      // An app that cannot say who is signed in: nothing is named, and a yes runs as it did.
      const older = await signedIn({ without: ['approved-account'] })
      const ctx = { ...ctxFor(older, server), guidesRead: connection() }
      Object.assign(world, { account: 'mark-a', credits: 60 })
      assert.equal((await through(generateImage, pricedByServer.generateImage, ctx)).data.approvedAccount, undefined)
      world.account = 'mark-b'
      await through(generateImage, { ...pricedByServer.generateImage, confirm: true, approvedCredits: 60 }, ctx)
      assert.deepEqual([older.spent(), older.requests.at(-1).account], [1, undefined])
    }
    for (const op of operations.ALL_OPERATIONS.filter((one) => one.billable)) {
      assert.ok('approvedAccount' in toolDefinition(op).inputSchema.properties, `${op.id} takes the account its yes was for`)
    }
    console.log(`quote-ops: on ${everyTool.length} kinds of paid call and the draft finish, a yes given under another account is quoted again and nothing is sent; one that names nobody is asked for again; an older app carries on`)
  }
} finally {
  for (const server of servers) server.close()
}

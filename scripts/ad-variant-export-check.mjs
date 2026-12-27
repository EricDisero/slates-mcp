import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ALL_OPERATIONS, toolDefinitions } from '../packages/shared/dist/index.js'
import { DesktopTimeoutError } from '../packages/shared/dist/clients/desktop.js'
import { desktopSource } from './desktop-source.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const serverPath = join(root, 'packages/mcp/dist/server.js')
const projectId = '11111111-1111-4111-8111-111111111111'
const timelineId = '22222222-2222-4222-8222-222222222222'
const clipId = '33333333-3333-4333-8333-333333333333'
const byId = new Map(ALL_OPERATIONS.map(op => [op.id, op]))
const featureIds = ['slates_export_cuts', 'slates_get_export_batch', 'slates_cancel_export_batch',
  'slates_get_variant_grid', 'slates_reframe_clip', 'slates_get_reframe_report']
const textOf = result => result.content?.map(item => item.text ?? '').join('\n') ?? ''

// Junctioned workspace packages can point at the main checkout. Exercise this
// worktree's build, with all external requests refused before opening a socket.
export async function mcpFixture(connection) {
  const home = await mkdtemp(join(tmpdir(), 'slates-ad-mcp-'))
  await mkdir(join(home, '.slates'))
  if (connection) await writeFile(join(home, '.slates/agent-connection.json'), JSON.stringify(connection))
  const loader = join(home, 'shared-loader.mjs')
  const sharedUrl = pathToFileURL(join(root, 'packages/shared/dist/index.js')).href
  await writeFile(loader, `export async function resolve(specifier, context, next) {
    if (specifier === '@slatesvideo/shared') return { url: ${JSON.stringify(sharedUrl)}, shortCircuit: true };
    return next(specifier, context);
  }`)
  const preload = join(home, 'offline.mjs')
  const allowedPaths = ['/agent/healthz', '/agent/timeline/export-cuts', '/agent/timeline/export-cuts/status',
    '/agent/timeline/export-cuts/cancel', '/agent/timeline/export-batches', '/agent/timeline/variant-grid',
    '/agent/timeline/reframe', '/agent/timeline/reframe-report', '/agent/google-ads-editor/export']
  await writeFile(preload, `import { register } from 'node:module';
    register(${JSON.stringify(pathToFileURL(loader).href)});
    const original = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url ?? input.href);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('External network disabled by export check');
      if (${!!connection} && !${JSON.stringify(allowedPaths)}.includes(url.pathname)) throw new Error('Non-export HTTP request forbidden');
      return original(input, init);
    };`)
  return {
    home,
    args: ['--import', pathToFileURL(preload).href, serverPath],
    env: { ...process.env, HOME: home, USERPROFILE: home },
    close: () => rm(home, { recursive: true, force: true }),
  }
}

async function withClient(connection, work) {
  const fixture = await mcpFixture(connection)
  const transport = new StdioClientTransport({ command: process.execPath, args: fixture.args, env: fixture.env, stderr: 'pipe' })
  let stderr = ''
  transport.stderr?.on('data', chunk => { stderr += chunk.toString() })
  const client = new Client({ name: 'ad-variant-export-check', version: '1.0.0' })
  try {
    await client.connect(transport)
    // As an agent starts: the router first, so no later result carries it (compact-mcp-check proves the attachment).
    await client.callTool({ name: 'slates_get_prompting_guide', arguments: { topic: 'slates-start-here' } })
    return await work(client, fixture)
  }
  catch (error) { throw new Error(`${error.message}\nMCP stderr: ${stderr}`, { cause: error }) }
  finally { await client.close(); await fixture.close() }
}

async function promptCall(client, name, args) {
  const start = performance.now()
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 5000 })
  assert(performance.now() - start < 5000, `${name} did not finish promptly`)
  return result
}

async function fastCheck() {
  // Honor the shared checkout override so CI and local checks can exercise the
  // absent-desktop case without moving a folder. A partial checkout still fails.
  const desktopCheckout = resolve(root, process.env.SLATES_DESKTOP_DIR || '../slate')
  let editorRoutes
  if (existsSync(desktopCheckout)) {
    editorRoutes = await readFile(desktopSource('src/main/agent/routes-editor.ts'), 'utf8')
    const caps = await readFile(desktopSource('src/main/agent/server.ts'), 'utf8')
    assert(caps.includes("'ad-variant-export'"), 'desktop capability must land first')
    assert(caps.includes("'recipe-lookup'"), 'the recipe-lookup capability must land first')
    assert(caps.includes("'export-background'"), 'the export-background capability must land first')
    assert(caps.includes("'export-stop'"), 'the export-stop capability must land first')
  } else {
    console.log(`SKIP: desktop capability declaration and editor-route presence assertions; desktop checkout absent: ${desktopCheckout}`)
  }
  const calls = [], gates = []
  const receipt = { version: 2, batchId: 'check-batch', manifestPath: 'frozen/slates-manifest.json', running: true,
    outputs: [{ key: `${timelineId}:catalog-aspect:mp4`, adName: 'angle-A', fileName: 'desktop-owned.mp4' }] }
  const desktop = {
    requireCapability: async cap => { gates.push(cap) },
    hasCapability: async () => false,
    get: async (path, input) => { calls.push(['GET', path, input]); return receipt },
    post: async (path, input) => { calls.push(['POST', path, input]); return receipt },
  }
  const ctx = { desktop: () => desktop, cloud: () => { throw new Error('Billable/cloud call forbidden') } }
  const invoke = async (name, input) => byId.get(name).run(byId.get(name).input.parse(input), ctx)
  const batch = { version: 2, projectId, batchId: 'check-batch', exportRoot: 'fixture-root',
    items: [{ timelineId, aspects: ['catalog-aspect'], formats: ['mp4'], taxonomy: { concept: 'angle', variant: 'A', lp: 'landing-key' } }],
    copy: { headline: 'User supplied' }, outputCopy: { output: { cta: 'User supplied' } } }
  assert.deepEqual((await invoke('slates_export_cuts', batch)).data, receipt)
  assert.deepEqual(calls.at(-1)[2], batch, 'do not rewrite names, aspects or copy')
  for (const action of ['start', 'status', 'cancel']) {
    const legacy = { projectId, directory: 'C:/fixture/legacy', manifestId: 'v1', action, items: [{ timelineId, format: 'xml' }] }
    gates.length = 0
    await invoke('slates_export_cuts', legacy)
    assert.deepEqual(gates, ['named-cuts'])
    assert.deepEqual(calls.at(-1)[2], legacy)
  }
  for (const [name, input, method, path] of [
    ['slates_export_cuts', batch, 'POST', '/agent/timeline/export-cuts'],
    ['slates_get_export_batch', { projectId, batchId: 'check-batch' }, 'GET', '/agent/timeline/export-cuts/status'],
    ['slates_get_export_batch', { projectId }, 'GET', '/agent/timeline/export-batches'],
    ...['now', 'after-current'].map(mode => ['slates_cancel_export_batch', { projectId, batchId: 'check-batch', mode }, 'POST', '/agent/timeline/export-cuts/cancel']),
    ['slates_get_variant_grid', { projectId }, 'GET', '/agent/timeline/variant-grid'],
    ['slates_get_reframe_report', { projectId, timelineId, clipId, aspect: 'catalog-aspect' }, 'GET', '/agent/timeline/reframe-report'],
    ['slates_reframe_clip', { projectId, timelineId, clipId, aspect: 'catalog-aspect', framing: null }, 'POST', '/agent/timeline/reframe'],
    ['slates_reframe_clip', { projectId, timelineId, clipId, aspect: 'catalog-aspect', framing: { mode: 'fit', focusX: 0.7, zoom: 2 } }, 'POST', '/agent/timeline/reframe'],
    // Every follow form stands alone, as the description and the framing param promise.
    ...['face', 'off', { maskId: 'mask-1' }].map(follow => ['slates_reframe_clip', { projectId, timelineId, clipId, aspect: 'catalog-aspect', follow }, 'POST', '/agent/timeline/reframe']),
    ['slates_update_timeline_settings', { projectId, timelineId, delivery: null }, 'POST', '/agent/timeline/delivery'],
    ['slates_update_timeline_settings', { projectId, timelineId, delivery: { formats: ['catalog-aspect'] }, masterVolume: 1 }, 'POST', '/agent/timeline/update-settings'],
    ['slates_save_timeline', { projectId, timelineId, name: 'Cut', taxonomy: null, gridBinding: { familyId: 'family', slots: { hook: { key: 'choice', choicePosition: 0 } } } }, 'POST', '/agent/timelines'],
    ['slates_set_view', { cut: { format: 'catalog-aspect', gridSelection: { rowKeys: ['row'], aspects: ['catalog-aspect'] } } }, 'POST', '/agent/view'],
    ['slates_export_video', { timelineId, outputPath: '/fixture/output.mp4', aspect: 'catalog-aspect' }, 'POST', '/agent/timeline/export-video'],
  ]) {
    gates.length = 0
    await invoke(name, input)
    assert(gates.includes('ad-variant-export'), `${name} needs capability gate`)
    assert.equal(calls.at(-1)[0], method)
    assert.equal(calls.at(-1)[1], path)
    assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1)[2])), input)
    if (editorRoutes !== undefined) {
      assert(editorRoutes.includes(`r.add('${method}', '${path}'`) || path === '/agent/view', `${path} must exist before op`)
    }
    assert.equal(byId.get(name).annotations.readOnlyHint, method === 'GET')
    const before = calls.length
    const refusing = { ...desktop, requireCapability: async cap => { if (cap === 'ad-variant-export') throw new Error('Update Slates: ad-variant-export required') } }
    await assert.rejects(() => byId.get(name).run(byId.get(name).input.parse(input), { ...ctx, desktop: () => refusing }), /Update Slates/)
    assert.equal(calls.length, before, 'refusal must precede transport')
  }
  // What the check found is said once: the count in the words, the findings in the data.
  {
    const findings = { ok: false, errors: [{ code: 'bad-font', message: 'The font is missing.' }], warnings: [{ code: 'slow', message: 'Nothing moves for a second.' }] }
    const layer = { ...desktop, hasCapability: async () => true, requireCapability: async () => {}, post: async () => ({ clipId: 'c1', trackId: 't1', createdTrack: true, findings }) }
    const op = byId.get('slates_add_html_clip')
    const r = await op.run(op.input.parse({ projectId, timelineId, startFrame: 0, html: '<html><body>Hi</body></html>' }), { ...ctx, desktop: () => layer })
    assert.match(r.text, /Check found 1 error and 1 warning, listed in the data: fix the error before moving on/)
    assert.equal(r.text.split('The font is missing.').length, 2, 'a finding is said once')
  }
  // An id names its asset in any project; a badge code needs the project it belongs to.
  for (const name of ['slates_copy_assets_to_project', 'slates_move_assets_to_project']) {
    const op = byId.get(name), sent = [], id = '44444444-4444-4444-8444-444444444444'
    const app = { ...desktop, post: async (path, body) => { sent.push(body); return {} } }
    const run = (assetIds) => op.run(op.input.parse({ assetIds, targetProjectId: projectId }), { ...ctx, desktop: () => app })
    await run([id])
    assert.deepEqual(sent[0].assetIds, [id])
    await assert.rejects(run([id, 'IMG-A8']), /IMG-A8: a badge code belongs to one project/)
    assert.equal(sent.length, 1)
  }
  // One video's export answers as it starts, and its id says how it stands: a 22-minute one told its agent the app had not answered.
  {
    const exportId = '33333333-3333-4333-8333-333333333333', outputPath = '/fixture/long.mp4'
    const run = { exportId, projectId, timelineId, outputPath, percent: 0, startedAt: '2026-12-24T12:35:00Z' }
    const stands = [{ ...run, status: 'running', percent: 40 }, { ...run, status: 'completed', percent: 100, result: { outputPath, durationSec: 396, fileSizeBytes: 462 * 1024 * 1024 } }]
    const sent = []
    const background = { ...desktop, hasCapability: async cap => cap === 'export-background',
      post: async (path, body) => { sent.push([path, body]); return { ...run, status: 'waiting' } },
      get: async path => (path === '/agent/timeline/export-cuts/status' ? stands.length > 1 ? stands.shift() : stands[0] : {}) }
    const ask = async (name, input, app = background) => byId.get(name).run(byId.get(name).input.parse(input), { ...ctx, desktop: () => app })
    const started = await ask('slates_export_video', { timelineId, outputPath })
    assert.equal(sent[0][1].background, true)
    assert.match(started.text, new RegExp(`has started, exportId ${exportId}.*slates_get_export_batch.*waitSeconds 45`, 's'))
    assert.match((await ask('slates_get_export_batch', { projectId, exportId })).text, /40% done/)
    assert.match((await ask('slates_get_export_batch', { projectId, exportId, waitSeconds: 45 })).text, /Exported 396s MP4 \(462\.0 MB\) to \/fixture\/long\.mp4/)
    const failed = { ...background, get: async () => ({ ...run, status: 'failed', error: 'The disk is full' }) }
    for (const [ended, status] of [[{ outputPath: '/fixture/long.wav', durationSec: 396 }, 'completed'], [{ outputPath, durationSec: 396 }, 'completed'], [{ canceled: true }, 'cancelled']]) {
      const { data } = await ask('slates_get_export_batch', { projectId, exportId }, { ...background, get: async (path) => path === '/agent/timeline/export-cuts/status' ? { ...run, status: 'completed', result: ended } : {} })
      assert.deepEqual([data.status, data.exportId, data.outputPath], [status, exportId, ended.outputPath], 'an agent told to wait for completed is told it')
    }
    assert.match((await ask('slates_get_export_batch', { projectId, exportId, waitSeconds: 45 }, failed)).text, /The export failed: The disk is full/)
    assert.throws(() => byId.get('slates_get_export_batch').input.parse({ projectId, exportId, batchId: 'check-batch' }), /not both/)
    // The same id stops it, and the first answer says so where the app can.
    {
      const said = [], stops = (end) => ({ ...background, hasCapability: async () => true, requireCapability: async cap => { said.push(cap) },
        post: async (path, body) => { said.push(path, body); return { ...run, status: 'waiting', ...end } } })
      assert.doesNotMatch(started.text, /To stop it/)
      assert.match((await ask('slates_export_video', { timelineId, outputPath }, stops({}))).text, /To stop it, call slates_cancel_export_batch with the same projectId and exportId/)
      said.length = 0
      assert.match((await ask('slates_cancel_export_batch', { projectId, exportId }, stops({ status: 'cancelled' }))).text, /^The export is stopped\. No file was written/)
      assert.deepEqual(said, ['export-stop', '/agent/timeline/export-cuts/cancel', { projectId, exportId }])
      assert.match((await ask('slates_cancel_export_batch', { projectId, exportId }, stops({ status: 'completed', result: { outputPath } }))).text, /already finished: \/fixture\/long\.mp4/)
      const parse = input => () => byId.get('slates_cancel_export_batch').input.parse({ projectId, ...input })
      assert.throws(parse({}), /exactly one/); assert.throws(parse({ exportId, batchId: 'check-batch', mode: 'now' }), /exactly one/)
      assert.throws(parse({ batchId: 'check-batch' }), /needs mode/); assert.throws(parse({ exportId, mode: 'after-current' }), /nothing after it/)
    }
    // It ends late in the wait (review 11, Y-5): the answer is "finished", with no check begun, and the next call checks.
    {
      const done = { ...run, status: 'completed', percent: 100, result: { outputPath, durationSec: 396, fileSizeBytes: 1 } }, reads = [], clock = Date.now, wait = globalThis.setTimeout
      let now = 0
      const late = { ...background, hasCapability: async () => true, get: async path => { reads.push(path); return path !== '/agent/timeline/export-cuts/status' ? {} : now < 44_000 ? { ...run, status: 'running', percent: 90 } : done } }
      Date.now = () => now; globalThis.setTimeout = (go, ms) => { now += ms; return wait(go, 0) }
      try {
        const answer = await ask('slates_get_export_batch', { projectId, exportId, waitSeconds: 45 }, late)
        assert.match(answer.text, /^The export is finished: \/fixture\/long\.mp4\. Its checks[\s\S]*ask once more/); assert.equal(answer.data.checksLeft, true)
        assert(reads.every(path => path === '/agent/timeline/export-cuts/status'), 'the checks begin with the wait nearly used up')
        assert.match((await ask('slates_get_export_batch', { projectId, exportId }, late)).text, /^Exported 396s MP4/); assert(reads.at(-1) !== '/agent/timeline/export-cuts/status', 'the next call does not check')
        for (const ext of ['wav', 'mp3']) {
          now = 0
          done.result.outputPath = '/fixture/long.' + ext
          for (const waitSeconds of [45, 0]) {
            const sound = await ask('slates_get_export_batch', { projectId, exportId, waitSeconds }, late)
            assert.equal(sound.data.checksLeft, false)
            assert.equal(sound.data.speechChecked, false)
            assert.equal(sound.data.fileSizeBytes, 1)
            assert.match(sound.text, /slates_get_timeline/)
            assert.doesNotMatch(sound.text, /pictures|ask once more/)
          }
        }
      } finally { Date.now = clock; globalThis.setTimeout = wait }
    }
    // An app from before it answers when the file is done, as it always has.
    const old = { ...desktop, post: async (_path, body) => { assert.equal(body.background, undefined); return { outputPath, durationSec: 4 } }, get: async () => ({}) }
    assert.match((await ask('slates_export_video', { timelineId, outputPath }, old)).text, /Exported 4s MP4/)
    // A taken name keeps its file: the answer names where the export went and the file it left.
    const beside = { ...old, post: async () => ({ outputPath: '/fixture/long 2.mp4', outputKept: outputPath, durationSec: 4 }) }
    assert.match((await ask('slates_export_video', { timelineId, outputPath }, beside)).text, /to \/fixture\/long 2\.mp4\. \/fixture\/long\.mp4 was left as it was\./)
    // One that outlasts the wait on such an app (review 11, Y-3): where the file will be, and never to export again.
    const stalled = { ...old, post: async () => { throw new DesktopTimeoutError('no answer in time') } }
    await assert.rejects(() => ask('slates_export_video', { timelineId, outputPath }, stalled), /still running, not failed[\s\S]*appears at \/fixture\/long\.mp4 when it is finished[\s\S]*Do not export again/)
  }
  assert.throws(() => byId.get('slates_reframe_clip').input.parse({ projectId, timelineId, clipId, aspect: 'catalog-aspect' }),
    /Send framing \(null resets it\) or follow/, 'reframe needs framing or follow, refused by the schema every host parses')
  for (const id of featureIds) {
    const op = byId.get(id)
    assert.equal(op.billable, false, `${id} must be non-billable`)
    assert.equal(op.annotations.openWorldHint, false)
    assert(op.description.length <= 2048)
  }
  // What made an ad: one read-only GET on its own capability, refused before any transport on an older desktop.
  {
    const op = byId.get('slates_get_recipe'), input = { recipe: 'angle-A__r-5a799d1ef9__9x16.mp4', projectId }
    gates.length = 0
    await invoke('slates_get_recipe', input)
    assert.deepEqual(gates, ['recipe-lookup'])
    assert.deepEqual(calls.at(-1), ['GET', '/agent/timeline/recipe', input], 'the ad name passes through untouched; the desktop extracts the ID')
    if (editorRoutes !== undefined) assert(editorRoutes.includes("r.add('GET', '/agent/timeline/recipe'"), '/agent/timeline/recipe must exist before op')
    assert.deepEqual([op.billable, op.annotations.readOnlyHint, op.annotations.destructiveHint, op.annotations.openWorldHint], [false, true, false, false])
    assert(op.description.length <= 2048)
    assert.equal(op.input.safeParse({ recipe: '' }).success, false)
    assert.equal(op.input.safeParse({ recipe: 'abcdef1234', projectId: 'not-a-uuid' }).success, false)
    const before = calls.length
    const refusing = { ...desktop, requireCapability: async cap => { throw new Error(`Update Slates: ${cap} required`) } }
    await assert.rejects(() => op.run(op.input.parse(input), { ...ctx, desktop: () => refusing }), /Update Slates: recipe-lookup/)
    assert.equal(calls.length, before, 'refusal must precede transport')
  }
  assert.equal(byId.get('slates_export_cuts').input.safeParse({ ...batch, directory: 'mixed-v1' }).success, false)
  assert.equal(byId.get('slates_export_cuts').input.safeParse({ ...batch, items: [] }).success, false)
  assert.equal(byId.get('slates_cancel_export_batch').input.safeParse({ projectId, batchId: 'b', mode: 'invalid' }).success, false)

  // The variant grid (desktop engine plan E3b): its read rides slates_get_variants (a GET) and its export
  // slates_export_cuts (a POST), each gated on variant-grid before any transport.
  {
    if (editorRoutes !== undefined) {
      assert((await readFile(desktopSource('src/main/agent/server.ts'), 'utf8')).includes("'variant-grid'"), 'the variant-grid capability must land first')
      assert((await readFile(desktopSource('src/main/agent/routes-variants.ts'), 'utf8')).includes("params.get('grid')"), 'the grid read must exist before the op')
    }
    const slotId = '44444444-4444-4444-8444-444444444444', altId = '55555555-5555-4555-8555-555555555555'
    const pick = { picks: { [slotId]: [altId] }, aspects: ['master', '1x1'] }
    gates.length = 0
    await invoke('slates_get_variants', { projectId, timelineId })
    assert.deepEqual([gates, calls.at(-1)], [['ad-variants'], ['GET', '/agent/timeline/variants', { projectId, timelineId }]], 'without grid, the read is as before')
    gates.length = 0
    await invoke('slates_get_variants', { projectId, timelineId, grid: pick })
    assert.deepEqual(gates, ['ad-variants', 'variant-grid'])
    assert.deepEqual(calls.at(-1), ['GET', '/agent/timeline/variants', { projectId, timelineId, grid: true, picks: JSON.stringify(pick.picks), aspects: 'master,1x1' }])
    await invoke('slates_get_variants', { projectId, timelineId, grid: {} })
    assert.deepEqual(calls.at(-1)[2], { projectId, timelineId, grid: true, picks: undefined, aspects: undefined }, 'an empty pick reads every alternative in the cut\'s formats')
    const gridExport = { version: 2, projectId, batchId: 'grid-batch', items: [], variants: { timelineId, ...pick } }
    gates.length = 0
    await invoke('slates_export_cuts', gridExport)
    assert.deepEqual(gates, ['named-cuts', 'ad-variant-export', 'variant-grid'])
    assert.deepEqual(calls.at(-1), ['POST', '/agent/timeline/export-cuts', gridExport], 'the pick passes through; the desktop builds the rows and names the files')
    assert.equal(byId.get('slates_export_cuts').input.safeParse({ ...gridExport, variants: { timelineId, picks: { [slotId]: ['not-a-uuid'] } } }).success, false)
    assert.equal(byId.get('slates_export_cuts').input.safeParse({ ...gridExport, variants: { timelineId, aspects: [] } }).success, false)
    for (const [name, input] of [['slates_get_variants', { projectId, timelineId, grid: pick }], ['slates_export_cuts', gridExport]]) {
      const before = calls.length
      const refusing = { ...desktop, requireCapability: async cap => { if (cap === 'variant-grid') throw new Error('Update Slates: variant-grid required') } }
      await assert.rejects(() => byId.get(name).run(byId.get(name).input.parse(input), { ...ctx, desktop: () => refusing }), /variant-grid/)
      assert.equal(calls.length, before, `${name}: refusal must precede transport`)
      assert(byId.get(name).description.length <= 2048, `${name}: description ${byId.get(name).description.length} > 2048`)
    }
    // Missing takes are quoted in credits: the desktop's own count passes through; an older desktop's
    // dollar costs become credits, each request rounded alone (14 + 3), and an unpriceable grid stays null.
    const gridRead = async (missingTakes) => {
      const answering = { ...desktop, get: async () => ({ slots: [], grid: { files: 2, missingTakes } }) }
      return (await byId.get('slates_get_variants').run(byId.get('slates_get_variants').input.parse({ projectId, timelineId, grid: {} }), { ...ctx, desktop: () => answering })).data.grid.missingTakes
    }
    assert.deepEqual(await gridRead({ shotIds: ['s'], costs: [0.42, 0.07], credits: 99 }), { shotIds: ['s'], costs: [0.42, 0.07], credits: 99 }, 'the desktop\'s credits pass through')
    assert.deepEqual(await gridRead({ shotIds: ['s'], costs: [0.42, 0.07] }), { shotIds: ['s'], costs: [0.42, 0.07], credits: 17 }, 'an older desktop\'s dollar costs read as credits')
    assert.deepEqual(await gridRead({ shotIds: ['s'], costs: null }), { shotIds: ['s'], costs: null, credits: null })
    assert.deepEqual(await gridRead({ shotIds: [], costs: [] }), { shotIds: [], costs: [], credits: 0 })
    assert.match(byId.get('slates_get_variants').description, /credits, what making them bills in all/)
    assert.doesNotMatch(byId.get('slates_get_variants').description, /costs: the credits/)
    assert.equal(byId.get('slates_get_variants').annotations.readOnlyHint, true)
    assert.equal(byId.get('slates_export_cuts').annotations.readOnlyHint, false)
  }

  // Real stdio MCP -> desktop client -> authenticated loopback HTTP. The fast
  // fixture proves routing only; it is not evidence of long-render safety.
  const editorCsv = 'slates_export_google_ads_editor_csv'
  const csvInput = { outputPath: 'C:/fixture/search.csv', campaigns: [{ name: 'Sale', dailyBudget: 10, bidStrategy: 'Maximize clicks' }] }
  const csvReceipt = { outputPath: csvInput.outputPath, rowCounts: { campaigns: 1, adGroups: 0, keywords: 0, ads: 0 },
    editorSteps: ['Account > Import > From file…', 'Review imported changes', 'Keep proposed changes', 'Post'] }
  for (const capable of [false, true]) {
    const requests = []
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      requests.push([req.method, url.pathname])
      let payload
      if (url.pathname === '/agent/healthz') payload = { agentApiVersion: 2, capabilities: capable ? ['named-cuts', 'ad-variant-export', 'google-ads-editor-export'] : ['named-cuts'] }
      else {
        assert.equal(req.headers.authorization, 'Bearer fixture-token')
        if (url.pathname === '/agent/google-ads-editor/export') {
          let body = ''
          for await (const chunk of req) body += chunk
          assert.equal(req.method, 'POST')
          assert.deepEqual(JSON.parse(body), csvInput)
          payload = csvReceipt
        } else {
          assert(['/agent/timeline/export-cuts', '/agent/timeline/export-cuts/status', '/agent/timeline/export-batches'].includes(url.pathname), 'unexpected generation/billing request')
          if (url.searchParams.get('batchId') === 'probe-missing') {
            res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Export batch not found' })); return
          }
          payload = url.pathname.endsWith('export-batches') ? { batches: [receipt] } : receipt
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(payload))
    })
    await new Promise(done => server.listen(0, '127.0.0.1', done))
    try {
      await withClient({ cloud: { token: null }, desktop: { enabled: true, port: server.address().port, token: 'fixture-token' } }, async (client, fixture) => {
        const listed = (await client.listTools()).tools
        assert.deepEqual(listed.map(tool => tool.name), ALL_OPERATIONS.map(op => op.id))
        for (const id of featureIds) assert.deepEqual(listed.find(tool => tool.name === id).annotations, byId.get(id).annotations)
        const status = await promptCall(client, 'slates_get_export_batch', { projectId, batchId: 'check-batch' })
        if (!capable) {
          assert.equal(status.isError, true)
          assert.match(textOf(status), /Update Slates/)
          assert.deepEqual(requests, [['GET', '/agent/healthz']])
        } else {
          assert.deepEqual(status.structuredContent, receipt)
          const started = await promptCall(client, 'slates_export_cuts', batch)
          assert.deepEqual(started.structuredContent, receipt)
          const listedBatches = await promptCall(client, 'slates_get_export_batch', { projectId })
          assert.deepEqual(listedBatches.structuredContent, { batches: [receipt] })
          const missing = await promptCall(client, 'slates_get_export_batch', { projectId, batchId: 'probe-missing' })
          assert.equal(missing.isError, true)
          assert.match(textOf(missing), /Export batch not found/)
          const inputFile = join(fixture.home, 'batch-input.json')
          await writeFile(inputFile, JSON.stringify(batch))
          const cli = await promisify(execFile)(process.execPath, ['--import', fixture.args[1], join(root, 'packages/cli/dist/index.js'),
            'run', 'slates_export_cuts', '--input-file', inputFile, '--json'], { env: fixture.env, timeout: 5000 })
          assert.deepEqual(JSON.parse(cli.stdout).data, receipt, 'CLI must return the same receipt')
        }
        const exported = await promptCall(client, editorCsv, csvInput)
        const csvPosts = requests.filter(([, path]) => path === '/agent/google-ads-editor/export')
        assert.deepEqual(csvPosts, capable ? [['POST', '/agent/google-ads-editor/export']] : [])
        if (capable) {
          const { tool_note: said, ...receiptSent } = exported.structuredContent
          assert.deepEqual(receiptSent, csvReceipt)
          assert.match(said, /^Exported a paused Google Ads Editor CSV/, 'the line only the text has rides the structured content')
          assert.match(textOf(exported), /Review imported changes[\s\S]+Keep proposed changes[\s\S]+Post/)
        } else {
          assert.equal(exported.isError, true)
          assert.match(textOf(exported), /Update Slates/)
        }
        await client.callTool({ name: 'slates_load_tools', arguments: { names: featureIds } })
        assert.deepEqual((await client.listTools()).tools, listed, 'MCP list must stay fixed')
      })
    } finally { await new Promise(done => server.close(done)) }
  }
  assert.equal(toolDefinitions(ALL_OPERATIONS, { surface: 'mcp' }).length, ALL_OPERATIONS.length)
  console.log('ad-variant and Google Ads Editor exports: schemas, forwarding, receipts, verbs, capability refusal, annotations, fixed real MCP listing; zero billable calls passed')
}

async function longBatch() {
  // Use a running verification desktop with its own connection file and real
  // existing media. Never borrow the user's production profile or generation.
  const valueOf = flag => {
    const index = process.argv.indexOf(flag)
    return index < 0 || process.argv[index + 1]?.startsWith('--') ? undefined : process.argv[index + 1]
  }
  const home = valueOf('--home')
  const selectedProject = valueOf('--project-id')
  const exportRoot = valueOf('--export-root')
  if (!home || !selectedProject || !exportRoot) {
    console.error('NOT RUN: --long-batch needs a running isolated desktop. Pass --home (isolated HOME containing .slates/agent-connection.json), --project-id and --export-root. Optional --timeline-ids is a comma-separated selection. Prepare existing cuts whose render stays active for at least ten minutes; no media is generated by this test.')
    process.exitCode = 2
    return
  }
  assert.notEqual((await realpath(home)).toLowerCase(), (await realpath(homedir())).toLowerCase(), 'isolated HOME required')
  const connection = JSON.parse(await readFile(join(home, '.slates/agent-connection.json'), 'utf8'))
  assert(connection.desktop?.enabled && connection.desktop.port && connection.desktop.token, 'running isolated desktop connection required')
  try {
    const production = JSON.parse(await readFile(join(homedir(), '.slates/agent-connection.json'), 'utf8'))
    // Every desktop listens on the same default port, so the port cannot tell them apart. The token can: the
    // isolated desktop's token is rejected by a production desktop, so a call can never act on the real app.
    assert.notEqual(connection.desktop.token, production.desktop?.token, 'refusing the production desktop token')
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  const selectedIds = valueOf('--timeline-ids')?.split(',')
  await withClient({ ...connection, cloud: { token: null } }, async client => {
    const grid = await promptCall(client, 'slates_get_variant_grid', { projectId: selectedProject })
    assert(!grid.isError, textOf(grid))
    const data = grid.structuredContent
    const rows = data.rows.filter(row => row.timelineId && (!selectedIds || selectedIds.includes(row.timelineId)))
    assert(rows.length > 0, 'existing named cuts required')
    const aspects = data.formats.map(format => format.id)
    const batchId = `mcp-long-${Date.now()}`
    const input = { version: 2, projectId: selectedProject, batchId, exportRoot,
      items: [...new Set(rows.map(row => row.timelineId))].map(id => ({ timelineId: id, aspects, formats: ['mp4'] })) }
    console.log(`long-batch request: ${input.items.length} cuts, aspects ${JSON.stringify(aspects)}, first item ${JSON.stringify(input.items[0])}`)
    const listed = (await client.listTools()).tools
    const started = await promptCall(client, 'slates_export_cuts', input)
    assert(!started.isError, textOf(started))
    assert.equal(started.structuredContent.batchId, batchId)
    assert(started.structuredContent.manifestPath && started.structuredContent.outputs.length)
    const began = Date.now(), duration = 10 * 60 * 1000
    let polls = 0
    try {
      while (Date.now() - began < duration) {
        const status = await promptCall(client, 'slates_get_export_batch', { projectId: selectedProject, batchId })
        assert(!status.isError, textOf(status))
        assert.equal(status.structuredContent.running, true, 'fixture ended before ten minutes; long-batch acceptance is unproved')
        polls++
        console.log(`long-batch: ${Math.floor((Date.now() - began) / 1000)}s, poll ${polls}, batch ${batchId}, prompt status response`)
        await new Promise(done => setTimeout(done, 15_000))
      }
      assert(Date.now() - began >= duration)
      const status = await promptCall(client, 'slates_get_export_batch', { projectId: selectedProject, batchId })
      assert(!status.isError, textOf(status))
      assert.equal(status.structuredContent.running, true)
      assert.deepEqual((await client.listTools()).tools, listed)
      assert(featureIds.every(id => byId.get(id).billable === false))
      console.log(`long-batch passed: ${polls + 1} prompt polls over at least ten minutes; real isolated desktop existing-media job, no generation tools called`)
    } finally {
      const stopped = await promptCall(client, 'slates_cancel_export_batch', { projectId: selectedProject, batchId, mode: 'now' })
      assert(!stopped.isError, textOf(stopped))
    }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--long-batch')) await longBatch()
  else await fastCheck()
}

// The image ops refuse what they cannot deliver, before anything is spent, and a
// paid headless result is never lost. Each block is one behaviour that cost money
// or a misleading answer before 2026-11-24:
//   1. every image seat x every ratio and rung the schemas accept: generate,
//      estimate, edit and a saved Shot refuse exactly what MODEL_CAPABILITIES
//      refuses (GPT Image rendered a 4:5 ask as 16:9 and billed it);
//   2. a param a call would drop is refused (reference URLs beside a projectId,
//      a transparent background or a quality tier on a seat without one, a folder with no project);
//   3. the headless poller names the job and stops on a status that cannot change;
//   4. a headless result URL that does not answer with an image keeps its link, and a headless
//      submit carries an id the server keeps the job under, so a lost answer is asked for by it, and one
//      still uncertain comes back pending with that id to repeat (an unreadable 200 included), never a fresh one;
//   5. a blank asset ref gets the teaching error, and no op reaches a bare
//      `.get(ref)!.id` again (static);
//   7. a picture, edit, grid cell or sound that outlives the call's time names what is being made, never sends for another;
//   6. the upscale quote hands back the requestId the confirmed call and its
//      retries reuse.
// Reads the built package: run after `npm run build -w packages/shared`.
// `--self-test` proves the static half goes red.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { clientCalls } from './desktop-double.mjs'
import { readOperationsFiles } from './ops-source.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// ── 5 (static): one resolver accessor, never a non-null assertion on a lookup ──
const BANG_LOOKUP = /\.get\([^()]*\)!\.id\b/
const bangLines = (text) => text.split('\n').flatMap((line, i) => (BANG_LOOKUP.test(line) ? [i + 1] : []))
if (process.argv.includes('--self-test')) {
  assert.equal(bangLines('const id = (await resolveAssetRefs(ctx, p, [a])).get(a)!.id').length, 1, 'self-test: missed .get(a)!.id')
  assert.equal(bangLines('assetIds.map((r) => resolved.get(r)!.id)').length, 1, 'self-test: missed resolved.get(r)!.id')
  assert.equal(bangLines('const id = refs.id(input.assetId)').length, 0, 'self-test: flagged refs.id()')
}
for (const { rel, content } of readOperationsFiles(root)) {
  const bang = bangLines(content)
  if (bang.length) {
    console.error(`${rel}:${bang.join(',')}: \`.get(ref)!.id\` throws a bare TypeError when the ref is not in the map. Use the resolver's \`.id(ref)\` or \`.row(ref)\`, which throw the teaching error.`)
    process.exit(1)
  }
}

const shared = await import(new URL('../packages/shared/dist/index.js', import.meta.url))
const { ALL_OPERATIONS, IMAGE_MODELS, MODEL_CAPABILITIES, AGENT_ROUTE_PROVIDER, aspectRatiosFor, aspectRatioUnion, CONFIRM_CREDITS } = shared
const op = (id) => ALL_OPERATIONS.find((o) => o.id === id)
// The schema must preserve authored text before the operation sees the chosen/stored model.
for (const name of ['create_shot', 'update_shot', 'duplicate_shot']) {
  const input = { projectId: '00000000-0000-4000-8000-000000000000', shotId: 'SHOT-A', model: 'magi-2' }
  for (const prompt of ['a'.repeat(4900), '🎬'.repeat(2001)]) {
    const result = op('slates_' + name).input.safeParse({ ...input, prompt })
    assert.ok(result.success, name + ' refused a valid MAGI-2 prompt')
    assert.equal(result.data.prompt, prompt)
  }
}
const { promptLengthError, KLING_V4_5_PROMPT_LIMITS } = await import('../packages/shared/dist/prompts/model-capabilities.js')
for (const [model, cap] of Object.entries(MODEL_CAPABILITIES)) {
  if (!cap.maxPromptLength) continue
  if (model === 'kling-v4.5') {
    assert.equal(promptLengthError(model, 'a'.repeat(KLING_V4_5_PROMPT_LIMITS.english)), undefined, 'kling-v4.5 accepts English up to 52000')
    assert.equal(promptLengthError(model, '🎬'.repeat(KLING_V4_5_PROMPT_LIMITS.other)), undefined, 'kling-v4.5 accepts non-ASCII up to 22000 code points')
    assert.ok(promptLengthError(model, '🎬'.repeat(KLING_V4_5_PROMPT_LIMITS.other + 1)), 'kling-v4.5 refuses non-ASCII over 22000')
  } else {
    assert.equal(promptLengthError(model, '🎬'.repeat(cap.maxPromptLength)), undefined, model + ' counts UTF-16 units')
  }
  assert.ok(promptLengthError(model, 'a'.repeat(cap.maxPromptLength + 1)), model + ' exceeds its declared limit')
}
const largest = Math.max(...Object.values(MODEL_CAPABILITIES).map(cap => cap.maxPromptLength || 0))
assert.equal(promptLengthError(undefined, 'a'.repeat(largest)), undefined)
assert.ok(promptLengthError(undefined, 'a'.repeat(largest + 1)))
const call = (id, input, ctx) => op(id).run(op(id).input.parse(input), ctx)
const projectId = '11111111-1111-4111-8111-111111111111'
const assetId = '22222222-2222-4222-8222-222222222222'
const RUNGS = ['1k', '2k', '3k', '4k', '8k']

// A price list that knows every key, priced above the confirm gate so nothing runs.
const pricedCloud = (credits) => ({
  get: async (path) => {
    const key = new URL(path, 'http://x').searchParams.get('costKey')
    return { models: key ? [{ model: key, cost_credits: credits }] : [] }
  },
  post: async (path) => assert.fail(`unexpected cloud write ${path}`),
})
const desktop = {
  ...clientCalls, requireCapability: async () => {},
  // A desktop before 'edit-image-quote': the op prices an edit by its own key and asks the desktop nothing.
  hasCapability: async () => false,
  get: async (path) => assert.fail(`unexpected desktop read ${path}`),
  post: async (path) => assert.fail(`unexpected desktop write ${path}`),
}
const ctx = { cloud: () => pricedCloud(CONFIRM_CREDITS * 1000), desktop: () => desktop }
const refused = (r, field) => r.data?.requires_clarification === true && r.data.missing.includes(field)

// ── 1: the capability sweep, against MODEL_CAPABILITIES read directly ──
let cells = 0
for (const model of IMAGE_MODELS) {
  const ratios = aspectRatiosFor(model, AGENT_ROUTE_PROVIDER)
  const rungs = MODEL_CAPABILITIES[model].imageResolutions
  const rung = MODEL_CAPABILITIES[model].defaultImageResolution
  for (const aspectRatio of aspectRatioUnion(IMAGE_MODELS)) {
    const legal = ratios.includes(aspectRatio)
    const gen = await call('slates_generate_image', { prompt: 'a lighthouse', model, projectId, aspectRatio, resolution: rung }, ctx)
    assert.equal(refused(gen, 'aspectRatio'), !legal, `generate ${model} ${aspectRatio}: ${JSON.stringify(gen.data)}`)
    if (legal) assert.equal(gen.data.requires_confirm, true, `generate ${model} ${aspectRatio} should reach the confirm gate`)
    const est = await call('slates_estimate_generation_cost', { model, aspectRatio, resolution: rung }, ctx)
    assert.equal(refused(est, 'aspectRatio'), !legal, `estimate ${model} ${aspectRatio}`)
    const edit = await call('slates_edit_image', { projectId, sourceAssetId: assetId, prompt: 'red jacket', editModel: model, aspectRatio, resolution: rung }, ctx)
    assert.equal(refused(edit, 'aspectRatio'), !legal, `edit ${model} ${aspectRatio}`)
    const shot = await call('slates_create_shot', { projectId, model, prompt: 'a lighthouse', params: { aspectRatio } }, {
      cloud: ctx.cloud, desktop: () => ({ ...desktop, ...clientCalls, requireCapability: async () => { throw new Error('reached the desktop') } }),
    }).catch((e) => ({ error: e.message }))
    assert.equal(refused(shot, 'aspectRatio'), !legal, `shot ${model} ${aspectRatio}: ${JSON.stringify(shot)}`)
    cells += 4
  }
  for (const resolution of RUNGS) {
    const legal = rungs.includes(resolution)
    const gen = await call('slates_generate_image', { prompt: 'a lighthouse', model, projectId, aspectRatio: '16:9', resolution }, ctx)
    assert.equal(refused(gen, 'resolution'), !legal, `generate ${model} ${resolution}`)
    const est = await call('slates_estimate_generation_cost', { model, resolution }, ctx)
    assert.equal(refused(est, 'resolution'), !legal, `estimate ${model} ${resolution}: ${JSON.stringify(est.data)}`)
    const edit = await call('slates_edit_image', { projectId, sourceAssetId: assetId, prompt: 'red jacket', editModel: model, resolution }, ctx)
    assert.equal(refused(edit, 'resolution'), !legal, `edit ${model} ${resolution}`)
    cells += 3
  }
}
// A video estimate refuses the frame shapes generation refuses, from the same check: it used to quote any shape.
for (const model of shared.VIDEO_MODELS) {
  const ratios = aspectRatiosFor(model, AGENT_ROUTE_PROVIDER)
  const duration = MODEL_CAPABILITIES[model].duration?.min ?? 5
  for (const aspectRatio of aspectRatioUnion(shared.VIDEO_MODELS)) {
    const est = await call('slates_estimate_generation_cost', { model, aspectRatio, duration }, ctx)
    assert.equal(refused(est, 'aspectRatio'), !ratios.includes(aspectRatio), `estimate ${model} ${aspectRatio}: ${JSON.stringify(est.data)}`)
    cells += 1
  }
}
// slates_get_asset names its project, so the desktop refuses an asset id from another one.
{
  const seen = []
  const d = { ...clientCalls, requireCapability: async () => {}, get: async (path, query) => {
    seen.push([path, query])
    return path === '/agent/assets' ? { assets: [{ id: assetId, code: 'IMG-A1' }] } : { asset: { id: assetId } }
  } }
  await call('slates_get_asset', { projectId, assetId: 'IMG-A1' }, { cloud: ctx.cloud, desktop: () => d })
  assert.deepEqual(seen.find(([path]) => path === '/agent/assets/get')?.[1], { id: assetId, projectId }, 'slates_get_asset sends its projectId')
}
// The Omni Flash 1.2 edit window, and a known model whose parameters miss the price list.
assert.ok(refused(await call('slates_estimate_generation_cost', { model: 'omni-flash-1-2-edit', duration: 40 }, ctx), 'duration'))
await assert.rejects(
  call('slates_estimate_generation_cost', { model: 'nano-banana-3', resolution: '2k' }, { cloud: () => ({ get: async () => ({ models: [] }) }) }),
  /No price for nano-banana-3-2k/
)

// ── 2: a dropped param is refused, before any desktop write ──
const gen = (input) => call('slates_generate_image', { prompt: 'a lighthouse', aspectRatio: '1:1', ...input }, ctx)
assert.ok(refused(await gen({ model: 'nano-banana-3', projectId, referenceImageUrls: ['https://example.com/face.jpg'] }), 'referenceImageUrls'))
for (const model of IMAGE_MODELS.filter((m) => !shared.operations.takesBackgroundMode(m))) {
  assert.ok(refused(await gen({ model, projectId, backgroundMode: 'transparent' }), 'backgroundMode'), `${model} transparent`)
  assert.ok(refused(await call('slates_edit_image', { projectId, sourceAssetId: assetId, prompt: 'x', editModel: model, backgroundMode: 'transparent' }, ctx), 'backgroundMode'))
}
for (const model of IMAGE_MODELS) {
  const takes = shared.operations.isGptImageModel(model)
  const edit = (quality) => call('slates_edit_image', { projectId, sourceAssetId: assetId, prompt: 'x', editModel: model, aspectRatio: '1:1', quality }, ctx)
  assert.equal(refused(await gen({ model, projectId, quality: 'high' }), 'quality'), !takes, `${model} quality on generate`)
  assert.equal(refused(await edit('high'), 'quality'), !takes, `${model} quality on edit`)
}
assert.ok(refused(await gen({ folderId: assetId }), 'folderId'))

// ── 3: the poller names the job, and stops on a status that cannot change ──
const { pollProxyJob } = shared.operations
const gone = Object.assign(new Error('slates-api /proxy/jobs/job-9 failed (404): Job not found'), { status: 404 })
let polls = 0
await assert.rejects(pollProxyJob({ get: async () => { polls++; throw gone } }, 'job-9', 'press-9', { intervalMs: 1, timeoutMs: 60_000 }), /job-9.*call slates_generate_image again with the same arguments and requestId=press-9: that never pays for it twice/s)
assert.equal(polls, 1, 'a 404 is final: one poll, not five minutes of them')
await assert.rejects(pollProxyJob({ get: async () => ({ status: 'processing' }) }, 'job-7', 'press-7', { intervalMs: 1, timeoutMs: 20 }), /Still running after .*requestId=press-7/s)
await assert.rejects(pollProxyJob({ get: async () => ({ status: 'processing', waiting: { ahead: 3 } }) }, 'job-8', 'press-8', { intervalMs: 1, timeoutMs: 20 }),
  /Still waiting in line after .*, 3 ahead: it has not started yet\. .*requestId=press-8/s)

// ── 7: a paid call in a project that runs out of time names what it ordered ──
{
  const { DesktopTimeoutError } = await import(new URL('../packages/shared/dist/clients/desktop.js', import.meta.url))
  // As the desktop writes it: SQLite's datetime('now','localtime').
  const local = (ago) => { const t = new Date(Date.now() - ago); return new Date(t - t.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace('T', ' ') }
  const row = (id, outputType, status = 'processing', ago = 0) => ({ id, outputType, status, model: 'nano-banana-3', prompt: `prompt of ${id}`, error: status === 'failed' ? 'The model refused it' : null, createdAt: local(ago) })
  const running = [row('pic-1', 'image'), row('pic-2', 'image', 'completed'), row('pic-bad', 'image', 'failed'), row('pic-old', 'image', 'processing', 60_000), row('voice-1', 'audio'), row('clip-1', 'video')]
  const slow = (generations) => ({
    cloud: () => pricedCloud(1),
    desktop: () => ({
      ...desktop,
      get: async (path) => path === '/agent/generation/list' ? { generations }
        : path === '/agent/generation/extract-quote' ? { gridCode: 'IMG-A1', cells: ['1A', '1B'], model: 'nano-banana-3', modelLabel: 'Nano Banana 3', resolution: '1k', aspectRatio: '1:1', credits: 2, creditsPerCell: 1, referencesSent: 0, prompt: 'x', notes: [] }
        : path === '/agent/assets' ? { assets: [{ id: assetId, code: 'IMG-A1', type: 'image' }] } : {},
      post: async () => { throw new DesktopTimeoutError('The Slates desktop app did not respond in time') },
    }),
  })
  const orders = {
    slates_generate_image: { projectId, prompt: 'a lighthouse', model: 'nano-banana-3', aspectRatio: '1:1', resolution: '1k', count: 2 },
    slates_edit_image: { projectId, sourceAssetId: assetId, prompt: 'red jacket', aspectRatio: '1:1' },
    slates_extract_grid_cells: { projectId, assetId, cells: ['1A', '1B'] },
    slates_generate_audio: { projectId, model: 'seed-audio-1.5', prompt: 'rain on a tin roof', durationSeconds: 5 },
  }
  for (const [id, input] of Object.entries(orders)) {
    const said = await call(id, { ...input, confirm: true, approvedCredits: 9999 }, slow(running)).then((r) => JSON.stringify(r.data), (e) => e.message)
    // Each with its own state: a finished one is there to use, a failed one is not called running, and none is claimed for this call.
    const listed = id === 'slates_generate_audio' ? /voice-1 processing/ : /pic-1 processing, nano-banana-3, "prompt of pic-1"; pic-2 completed.*; pic-bad failed \(The model refused it\)/
    assert.match(said, listed, `${id} lists what began since: ${said}`)
    assert.match(said, /cannot say which are this call's.*Order nothing again while.*processing.*slates_get_generation_status.*completed, it is paid for/, id)
    assert.ok(!/pic-old|clip-1/.test(said), `${id} lists nothing older or of another kind: ${said}`)
    assert.equal(/came from elsewhere/.test(said), id !== 'slates_generate_audio', `${id} says when there are more than it ordered: ${said}`)
    await assert.rejects(call(id, { ...input, confirm: true, approvedCredits: 9999 }, slow([])), /did not respond in time/, `${id}: nothing listed keeps the plain words`)
  }
  const few = await call('slates_generate_image', { ...orders.slates_generate_image, confirm: true, approvedCredits: 9999 }, slow([row('pic-2', 'image', 'completed')])).then(() => '', (e) => e.message)
  assert.match(few, /Only 1 of 2 show so far: read slates_list_generations again before you order the rest/)
  const passes = { ...slow([]), guidesRead: { has: () => true }, desktop: () => ({ ...slow([]).desktop(), get: async () => ({ passes: [{ id: 'pass-1', model: 'seedance-2.5-edit' }] }) }) }
  await assert.rejects(call('slates_run_v2v_passes', { projectId, timelineId: 'cut-1', passIds: ['pass-1'], maxCredits: 10, quoteFingerprint: 'q' }, passes),
    /already paid for, not failed.*requestId=[0-9a-f-]{36}: it answers with this run's result and never pays twice/, 'stacked edits hand back the id they were bought under')
  const { requires_clarification, message } = (await call('slates_generate_image', { ...orders.slates_generate_image, requestId: assetId }, ctx)).data
  assert.ok(requires_clarification && /look at slates_list_generations first/.test(message), 'a requestId in a project never sends straight for a second picture')
}

// ── 4: a result URL answering with an error page keeps its link, and inlines nothing ──
const realFetch = globalThis.fetch
globalThis.fetch = async () => new Response('<html>expired</html>', { status: 403, headers: { 'content-type': 'text/html' } })
try {
  const url = 'https://cdn.example.com/out.png'
  let headlessRequest
  const headless = await call('slates_generate_image', {
    prompt: 'a lighthouse', aspectRatio: '1:1', resolution: '8k', backgroundMode: 'transparent',
    referenceImageUrls: ['https://cdn.example.com/source.png'], count: 4, confirm: true, approvedCredits: 9999,
  }, {
    desktop,
    cloud: () => ({ ...pricedCloud(21), post: async (_path, body) => {
      headlessRequest = body
      return { success: true, data: { images: [{ url }] } }
    } }),
  })
  assert.equal(headlessRequest.model, 'nano-banana-3-8k')
  assert.equal(headlessRequest.endpoint, 'google/nano-banana-3/edit')
  assert.deepEqual(headlessRequest.params, {
    prompt: 'a lighthouse', aspect_ratio: '1:1', resolution: '8K', thinking_level: 'medium', num_images: 4,
    safety_tolerance: '5', output_format: 'png', background: 'transparent', image_urls: ['https://cdn.example.com/source.png'],
  })
  assert.equal(headless.images.length, 0, 'an error page is never inlined as an image')
  assert.deepEqual(headless.data.urls, [url])
  assert.match(headless.text, /could not be attached/)

  // The submit's answer is lost after the server took the job: the op asks for the job by the id it sent.
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 0, ...args)
  let sent
  const asked = []
  const lost = await call('slates_generate_image', { prompt: 'a lighthouse', aspectRatio: '1:1' }, {
    desktop,
    cloud: () => ({
      get: async (path) => {
        if (path.startsWith('/proxy/generations/')) return (asked.push(path), { success: true, jobId: 'job-kept' })
        if (path === '/proxy/jobs/job-kept') return { status: 'completed', data: { images: [{ url }] } }
        return pricedCloud(1).get(path)
      },
      post: async (_path, body) => {
        sent = body
        throw new Error('slates-api /proxy/generate timed out.')
      },
    }),
  }).finally(() => { globalThis.setTimeout = realSetTimeout })
  assert.match(sent.generationId ?? '', /^[0-9a-f-]{36}$/, 'the headless submit carries a generationId')
  assert.deepEqual(asked, [`/proxy/generations/${sent.generationId}`])
  assert.deepEqual(lost.data.urls, [url], 'the job the server kept is delivered')

  // The answer is lost AND the lookup cannot find the job yet (or fails): the call hands back the id it bought
  // under, and repeating it with that id sends the same id, which the server answers with the first job.
  const submits = []
  const uncertain = (post, lookup = async () => { throw new Error('slates-api /proxy/generations/x failed (404): No job') }) => ({
    desktop,
    cloud: () => ({ get: async (path) => (path.startsWith('/proxy/generations/') ? lookup(path) : pricedCloud(1).get(path)), post: async (path, body) => (submits.push(body.generationId), post(path, body)) }),
  })
  // A lost answer is asked for again while the server may be away, so the waits between the tries pass at once here.
  let waited = 0
  globalThis.setTimeout = (fn, ms = 0, ...args) => { waited += ms; return realSetTimeout(fn, 0, ...args) }
  const pending = await call('slates_generate_image', { prompt: 'a lighthouse', aspectRatio: '1:1' }, uncertain(async () => { throw new Error('slates-api /proxy/generate timed out.') }))
  assert.deepEqual([pending.data.pending, pending.data.requestId], [true, submits[0]], 'an uncertain purchase is a pending result naming its id, not an error')
  assert.match(pending.data.message, new RegExp(`requestId=${submits[0]}`))
  await call('slates_generate_image', { prompt: 'a lighthouse', aspectRatio: '1:1', requestId: pending.data.requestId }, uncertain(async () => ({ success: true, data: { images: [{ url }] } })))
  assert.equal(new Set(submits).size, 1, 'the repeat is sent under the same id, so the server can return what it bought')
  // A success whose body could not be read is the same uncertainty: a null result goes to the lookup.
  const unreadable = await call('slates_generate_image', { prompt: 'a lighthouse', aspectRatio: '1:1' }, uncertain(async () => null))
  assert.equal(unreadable.data.pending, true, 'an unreadable success is never read as nothing bought')
  // The server is away for a minute, as it is while it is updated: the same purchase is sent until it answers.
  const { SlatesCloudHttpError: HttpError } = await import(new URL('../packages/shared/dist/clients/cloud.js', import.meta.url))
  const away = async (none, forMs, signal, spend) => {
    const from = submits.length
    waited = 0
    const got = await call('slates_generate_image', { prompt: 'a lighthouse', aspectRatio: '1:1' }, { signal, ...(spend && { spend }), ...uncertain(async () => {
      if (waited < forMs) throw none()
      return { success: true, data: { images: [{ url }] } }
    }) })
    return { got, waited, tries: submits.length - from, ids: new Set(submits.slice(from)).size }
  }
  for (const none of [() => new Error('slates-api /proxy/generate could not be reached: fetch failed'), () => new HttpError('slates-api /proxy/generate failed (502): Bad Gateway', 502, true)]) {
    const back = await away(none, 60_000)
    assert.deepEqual([back.got.data.urls, back.ids], [[url], 1], 'the image is bought once, under one id, when the server is back')
    assert.ok(back.tries < 20, 'and it does not hammer')
    const gone = await away(none, Infinity)
    assert.ok(gone.got.data.pending && gone.waited > 80_000 && gone.waited <= 90_000, `one that stays away hands the id back after ninety seconds (${gone.waited})`)
  }
  const refusedThere = await away(() => new HttpError('slates-api /proxy/generate failed (502): Generation failed', 502), Infinity)
  assert.equal(refusedThere.tries, 1, 'a failure the server itself answered is never sent again')
  const stop = new AbortController()
  const stopped = await away(() => { stop.abort(); return new Error('could not be reached') }, Infinity, stop.signal)
  assert.deepEqual([stopped.tries, stopped.got.data.pending], [1, true], 'a call that is taken back sends nothing more, and still names the id')

  // The first try bought the image and its answer was lost; the repeat is refused. The refusal is not the answer.
  const refusals = [new HttpError('slates-api /proxy/generate failed (429): Rate limit exceeded', 429), new HttpError('slates-api rejected the auth token (401)', 401)]
  const once = { prompt: 'a lighthouse', aspectRatio: '1:1' }
  for (const refusal of refusals) {
    const jobs = new Map()
    let tries = 0, reads = 0
    const found = { ...uncertain(null), cloud: () => ({
      get: async (path) => {
        if (path.startsWith('/proxy/jobs/')) return { success: true, status: 'completed', data: { images: [{ url }] } }
        if (path.startsWith('/proxy/generations/')) return reads++, { jobId: jobs.get(path.split('/').at(-1)) }
        return pricedCloud(1).get(path)
      },
      post: async (_path, body) => {
        if (tries++ > 0) throw refusal
        jobs.set(body.generationId, 'job-1')
        throw new Error('slates-api /proxy/generate timed out.')
      },
    }) }
    const got = await call('slates_generate_image', once, found)
    assert.deepEqual([got.data.urls, jobs.size, tries], [[url], 1, 2], `${refusal.status}: the image the lost try bought is found, and bought once`)
    // Asked again under its id and refused at the first try: the same image.
    const again = await call('slates_generate_image', { ...once, requestId: [...jobs.keys()][0] }, found)
    assert.deepEqual([again.data.urls, jobs.size, tries], [[url], 1, 3], `${refusal.status}: asked again by its id, it is found`)
    // Not found either: the id is named, and the refusal said.
    let first = true
    const lost = await call('slates_generate_image', once, uncertain(async () => { if (first) { first = false; throw new Error('timed out') } throw refusal }))
    assert.deepEqual([lost.data.pending, lost.data.requestId], [true, submits.at(-1)], `${refusal.status}: the id is handed back`)
    assert.ok(lost.data.message.includes(refusal.message))
    // An id with nothing bought under it: the refusal is the answer.
    const none = await call('slates_generate_image', { ...once, requestId: '11111111-1111-4111-8111-111111111111' }, uncertain(async () => { throw refusal }))
      .then((r) => JSON.stringify(r), (e) => e.message)
    assert.ok(none.includes(refusal.message) && !none.includes('cannot tell yet'), none)
  }

  let approved = true
  const withdrawn = await away(() => { approved = false; return new Error('could not be reached') }, Infinity, undefined, { approvedCredits: 1000, approved: () => approved })
  assert.deepEqual([withdrawn.tries, withdrawn.got.data.pending], [1, true], 'an approval withdrawn during the wait sends nothing more')

  // A refusal the server answered bought nothing: it is the error, with no lookup.
  const { SlatesCloudHttpError } = await import(new URL('../packages/shared/dist/clients/cloud.js', import.meta.url))
  const refusal = new SlatesCloudHttpError('slates-api /proxy/generate failed (402): Insufficient credits', 402)
  let looked = 0
  await assert.rejects(call('slates_generate_image', { prompt: 'a lighthouse', aspectRatio: '1:1' }, uncertain(async () => { throw refusal }, async () => { looked++ })), /402/)
  assert.equal(looked, 0)
  // An above-threshold headless quote names the id its confirmed call buys under.
  const quoted = await call('slates_generate_image', { prompt: 'a lighthouse', aspectRatio: '1:1' }, ctx)
  assert.match(quoted.data.requestId ?? '', /^[0-9a-f-]{36}$/, 'the headless confirm hands back a requestId')
  assert.ok(refused(await call('slates_generate_image', { prompt: 'a lighthouse', aspectRatio: '1:1', projectId, requestId: quoted.data.requestId }, ctx), 'requestId'), 'a requestId beside a projectId would be dropped, so it is refused')
  globalThis.setTimeout = realSetTimeout
} finally {
  globalThis.fetch = realFetch
}
// The real cloud client: a 200 whose body is not JSON is an unknown result, thrown, never a silent null.
{
  const { createServer } = await import('node:http')
  const { SlatesCloudClient } = await import(new URL('../packages/shared/dist/clients/cloud.js', import.meta.url))
  const server = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>proxy hiccup</html>') })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  try {
    const client = new SlatesCloudClient('slates_sk_check', `http://127.0.0.1:${server.address().port}`)
    await assert.rejects(client.post('/proxy/generate', {}), /not JSON, so its result is unknown/)
    // A 502 from in front of the server is told from one of the server's own.
    globalThis.fetch = async () => new Response('<html>bad gateway</html>', { status: 502 })
    await assert.rejects(client.post('/proxy/generate', {}), { status: 502, byGateway: true })
    globalThis.fetch = async () => Response.json({ success: false, error: 'Generation failed' }, { status: 502 })
    await assert.rejects(client.post('/proxy/generate', {}), { status: 502, byGateway: false })
  } finally {
    globalThis.fetch = realFetch
    server.close()
  }
}

// ── 5 (runtime): a blank ref is the teaching error, not a TypeError ──
await assert.rejects(call('slates_get_asset', { projectId, assetId: ' ' }, ctx), /asset reference is blank/)

// ── 6: the upscale quote carries the requestId the confirmed call reuses ──
let sentId
const upscaleDesktop = {
  ...desktop,
  get: async (path) => path === '/agent/assets'
    ? { assets: [{ id: assetId, code: 'IMG-A1' }] }
    : { assetId, code: 'IMG-A1', factor: 2, width: 1000, height: 1000, outWidth: 2000, outHeight: 2000, credits: CONFIRM_CREDITS + 1 },
  post: async (_path, body) => { sentId = body.requestId; return { asset: { id: 'new', code: 'IMG-A2', filePath: 'x', width: 2000, height: 2000 } } },
}
const quote = await call('slates_upscale_image', { projectId, assetId, factor: 2 }, { cloud: ctx.cloud, desktop: () => upscaleDesktop })
assert.match(quote.data.requestId ?? '', /^[0-9a-f-]{36}$/, 'the confirm gate hands back a requestId')
await call('slates_upscale_image', { projectId, assetId, factor: 2, confirm: true, approvedCredits: quote.data.approvedCredits, requestId: quote.data.requestId }, { cloud: ctx.cloud, desktop: () => upscaleDesktop })
assert.equal(sentId, quote.data.requestId)

console.log(`image-op-guards: ${cells} seat x ratio/rung cells agree with MODEL_CAPABILITIES; dropped params, the poller, headless downloads, blank refs and the upscale id hold`)

// The video ops refuse a malformed call before any desktop or cloud request.
// Runs against the built package (npm run build -w packages/shared first).
import assert from 'node:assert/strict'
import { throughApp } from './desktop-double.mjs'
import { generateVideo, generateFromShots, editVideo, createShot, generateAudio, estimateGenerationCost, videoCostKey, VIDEO_MODELS, ELEVEN_SFX_MIN_SECONDS, hasRawAnchoredImageMention, isStandaloneHexColorTag } from '../packages/shared/dist/operations/index.js'
import {
  MODEL_CAPABILITIES, billedReferenceSeconds, checkReferenceSeconds, checkVideoParams, maxReferenceVideosFor, previsModelIssue, referenceSecondsBounds,
  aspectRatioApplies, audioCopyLineError, capabilityRowErrors, mediaTagError, checkFramesWithReferenceMedia, frameReferenceSlots,
} from '../packages/shared/dist/prompts/model-capabilities.js'
import { defaultModelFor } from '../packages/shared/dist/prompts/model-facts.js'
import { DesktopTimeoutError } from '../packages/shared/dist/clients/desktop.js'
import { parseMuseVideo2CostKey } from '../packages/shared/dist/operations/index.js'

const projectId = '11111111-1111-4111-8111-111111111111'
const noTransport = { desktop: () => { throw new Error('no desktop call expected') }, cloud: () => { throw new Error('no cloud call expected') } }

// audioReferenceSpokenText pairs by position on EVERY model: one line for two clips
// would send clip A with clip B's words. It was enforced only inside the MiniMax block.
for (const model of ['seedance-2.5', 'happywan', 'magi-2', 'minimax-h3']) {
  const r = await generateVideo.run(generateVideo.input.parse({
    model, projectId, prompt: 'Two people talk.', aspectRatio: '16:9', duration: 5,
    ingredientAssetIds: ['IMG-A1'], audioReferenceAssetIds: ['AUD-S1', 'AUD-S2'], audioReferenceSpokenText: ['the words in clip two'],
  }), noTransport)
  assert.equal(r.data?.requires_clarification, true, `${model}: a misaligned spoken-text array is refused`)
  assert.match(r.data.message, /pairs by position/)
}
// MAGI-2: frames and references never travel together, an end frame needs a start
// frame, the caps come from the row, and the key is the length alone.
{
  const magi = (extra) => generateVideo.run(generateVideo.input.parse({ model: 'magi-2', projectId, prompt: 'A runner crosses the bridge.', aspectRatio: '16:9', duration: 8, ...extra }), noTransport)
  assert.match((await magi({ firstFrameAssetId: 'IMG-F1', ingredientAssetIds: ['IMG-A1'] })).data?.message ?? '', /frames OR references/, 'magi-2: a start frame with references is refused')
  assert.match((await magi({ lastFrameAssetId: 'IMG-F2' })).data?.message ?? '', /needs a start frame/, 'magi-2: an end frame alone is refused')
  assert.match((await magi({ ingredientAssetIds: Array.from({ length: 11 }, (_, i) => `IMG-A${i}`) })).data?.message ?? '', /at most 10 reference images/, 'magi-2: the eleventh image is refused')
  assert.equal(videoCostKey({ model: 'magi-2', duration: 8 }), 'magi-2-1080p-8s')
  assert.equal(videoCostKey({ model: 'magi-2', duration: 8, videoReferenceSecondsEach: [10, 12] }), 'magi-2-1080p-8s', 'magi-2: reference video adds nothing to the key')
  // Batch: its own key, magi-2 only, no frames, and never sent to a desktop that would drop the flag.
  assert.equal(videoCostKey({ model: 'magi-2', duration: 8, batch: true }), 'magi-2-batch-1080p-8s')
  for (const frame of [{ firstFrameAssetId: 'IMG-F1' }, { lastFrameAssetId: 'IMG-F2' }]) {
    await assert.rejects(magi({ batch: true, ...frame }), /cannot use a start or end frame/, `magi-2: batch with ${Object.keys(frame)[0]} is refused`)
    await assert.rejects(createShot.run(createShot.input.parse({ projectId, prompt: 'A runner.', model: 'magi-2', params: { batch: true }, ...frame }), noTransport), /cannot use a start or end frame/)
  }
  const oldDesktop = { ...noTransport, desktop: () => ({ requireCapability: async (cap) => { throw new Error(`no ${cap}`) } }) }
  await assert.rejects(generateVideo.run(generateVideo.input.parse({ model: 'magi-2', projectId, prompt: 'A runner.', aspectRatio: '16:9', duration: 8, batch: true }), oldDesktop), MODEL_CAPABILITIES['magi-2'].batchPaused ? /temporarily paused/i : /no video-batch/)
  for (const model of VIDEO_MODELS.filter((m) => m !== 'magi-2')) {
    const call = { model, prompt: 'A runner.', duration: 5, batch: true }
    await assert.rejects(generateVideo.run(generateVideo.input.parse({ ...call, projectId }), noTransport), /magi-2 only/, `${model}: batch is refused by generate`)
    await assert.rejects(estimateGenerationCost.run(estimateGenerationCost.input.parse(call), noTransport), /magi-2 only/, `${model}: batch is refused by the estimate`)
    await assert.rejects(createShot.run(createShot.input.parse({ projectId, prompt: 'A runner.', model, params: { batch: true } }), noTransport), /magi-2 only/, `${model}: batch is refused on a Shot`)
  }
}

// Kling 4.5 Preview: frames or up to nine reference images, never both, and no reference video or audio. The
// references need a desktop that sends them: an older one leaves them out and bills the clip.
{
  const call = (extra) => generateVideo.input.parse({ model: 'kling-v4.5', projectId, prompt: 'The courier from @Image1 crosses the bridge.', aspectRatio: '16:9', duration: 8, ...extra })
  const says = async (extra) => {
    try { return (await generateVideo.run(call(extra), noTransport)).data?.message ?? 'answered' } catch (e) {
      if (/no desktop call expected/.test(e.message)) return 'passed'
      throw e
    }
  }
  const pictures = (n) => Array.from({ length: n }, (_, i) => `IMG-A${i + 1}`)
  const cap = MODEL_CAPABILITIES['kling-v4.5'].maxIngredientImages
  assert.equal(cap, 9)
  for (const aspectRatio of MODEL_CAPABILITIES['kling-v4.5'].aspectRatios) assert.equal(await says({ aspectRatio, ingredientAssetIds: pictures(1) }), 'passed', `kling-v4.5: one reference at ${aspectRatio}`)
  assert.equal(await says({ ingredientAssetIds: pictures(cap), videoResolution: '480p' }), 'passed', 'kling-v4.5: nine references on a draft')
  assert.match(await says({ ingredientAssetIds: pictures(cap + 1) }), /at most 9 reference images/, 'kling-v4.5: the tenth image is refused')
  assert.match(await says({ ingredientAssetIds: pictures(8), characterAssetIds: ['IMG-B1'], styleAssetIds: ['IMG-B2'] }), /at most 9 reference images/, 'kling-v4.5: every kind of picture counts')
  assert.match(await says({ aspectRatio: undefined, ingredientAssetIds: pictures(1) }), /aspectRatio/, 'kling-v4.5: references take a ratio')
  for (const frame of [{ firstFrameAssetId: 'IMG-F1' }, { lastFrameAssetId: 'IMG-F2' }]) {
    assert.match(await says({ ...frame, ingredientAssetIds: pictures(1) }), /frames OR references/, `kling-v4.5: ${Object.keys(frame)[0]} beside references is refused`)
    assert.equal(await says({ ...frame, aspectRatio: undefined }), 'passed', `kling-v4.5: ${Object.keys(frame)[0]} alone still passes`)
  }
  assert.match(await says({ audioReferenceAssetIds: ['AUD-S1'] }), /reads no reference audio/)
  assert.match(await says({ videoReferenceAssetIds: ['VID-V1'], videoReferenceSecondsEach: [5] }), /reference video/)
  for (const videoResolution of ['480p', '1080p']) {
    assert.equal(videoCostKey({ model: 'kling-v4.5', duration: 8, videoResolution, referenceImages: cap }), videoCostKey({ model: 'kling-v4.5', duration: 8, videoResolution }), 'kling-v4.5: references add nothing to the key')
  }

  const shotId = '22222222-2222-4222-8222-222222222222'
  const saved = (extra) => ({ id: shotId, projectId, code: 'SHOT-A', name: 'Bridge', model: 'kling-v4.5', rawPrompt: 'A courier crosses.', referenceCount: 1, references: [], cuts: 1, ...extra })
  const old = (shot) => ({
    desktop: () => ({
      requireCapability: async (token) => { if (token === 'kling-4-5-references') throw new Error('UPDATE SLATES') },
      get: async (path) => {
        if (path === '/agent/shots/get') return { shot }
        if (path === '/agent/library') return { items: [{ name: 'Maya', mention: '@maya', canonicalAssetId: 'a' }, { name: 'Rain', mention: '#rain' }] }
        throw new Error('went ahead')
      },
      hasCapability: async () => { throw new Error('went ahead') }, post: async () => { throw new Error('went ahead') }, quote: async () => { throw new Error('went ahead') },
    }),
    cloud: noTransport.cloud,
  })
  await assert.rejects(generateVideo.run(call({ ingredientAssetIds: pictures(1) }), old()), /UPDATE SLATES/)
  await assert.rejects(generateVideo.run(call({ firstFrameAssetId: 'IMG-F1' }), old()), /went ahead/, 'a start frame still runs on an older desktop')
  const fire = (shot) => generateFromShots.run(generateFromShots.input.parse({ projectId, shotIds: [shotId] }), old(shot))
  await assert.rejects(fire(saved()), /UPDATE SLATES/, 'a saved Shot with a reference asks for the update')
  await assert.rejects(fire(saved({ firstFrameAssetId: 'f' })), /went ahead/, 'a saved Shot with a start frame alone does not')
  // A Library item the prompt mentions is a picture too.
  const say = (prompt, extra) => generateVideo.run(call({ prompt, ...extra }), old())
  await assert.rejects(say('@Maya crosses the bridge.'), /UPDATE SLATES/, 'a mention in the prompt asks for the update')
  await assert.rejects(say('She crosses in #rain.'), /went ahead/, 'an item with no picture does not')
  await assert.rejects(say('@Maya crosses the bridge.', { firstFrameAssetId: 'IMG-F1' }), /went ahead/, 'nor a mention beside a start frame')
  const named = { referenceCount: 0, mentions: { characterIds: [], environmentIds: ['e'], styleIds: [] } }
  await assert.rejects(fire(saved(named)), /UPDATE SLATES/, 'a saved Shot that only mentions an item asks for it')
  await assert.rejects(fire(saved({ ...named, mentions: { characterIds: [], environmentIds: [], styleIds: [] } })), /went ahead/)
}

// An option a model never reads is refused before the price, on generate, edit and a saved Shot: a silent take on a
// model that always makes sound came back with sound and was billed in full.
{
  // The edit asks the desktop what it can do before it reads its input; it still reads and sends nothing here.
  const capable = { ...noTransport, desktop: () => ({ requireCapability: async () => {}, get: async () => { throw new Error('no desktop call expected') } }) }
  const refusedFor = async (op, input) => {
    try { return (await op.run(op.input.parse(input), op === editVideo ? capable : noTransport)).data?.missing ?? [] } catch (e) {
      if (/no (desktop|cloud) call expected/.test(e.message)) return []
      throw e
    }
  }
  for (const model of VIDEO_MODELS) {
    const base = { projectId, model, prompt: 'A runner crosses the bridge.' }
    const cases = [
      ['sound', { sound: false }, !!MODEL_CAPABILITIES[model].soundCanBeDisabled],
      ['sound', { sound: true }, true],
      ['seedanceFace', { seedanceFace: true }, model.startsWith('seedance')],
      ['seedanceFace', { seedanceFace: false }, true],
    ]
    for (const [field, option, reads] of cases) {
      const says = `${model} ${JSON.stringify(option)}`
      assert.equal((await refusedFor(generateVideo, { ...base, aspectRatio: '16:9', duration: 5, ...option })).includes(field), !reads, `generate: ${says}`)
      assert.equal((await refusedFor(createShot, { ...base, params: option })).includes(field), !reads, `a Shot: ${says}`)
    }
    assert.equal((await refusedFor(generateVideo, { ...base, aspectRatio: '16:9', duration: 5, seedanceRealFace: true, realFaceConsent: true })).includes('seedanceRealFace'), !model.startsWith('seedance'), `${model} real face`)
  }
  assert.ok((await refusedFor(editVideo, { projectId, sourceVideoAssetId: 'VID-V1', prompt: 'Make it night.', model: 'omni-flash-1-2-edit', seedanceFace: true })).includes('seedanceFace'))
  assert.deepEqual(await refusedFor(editVideo, { projectId, sourceVideoAssetId: 'VID-V1', prompt: 'Make it night.', model: 'seedance-2.5-edit', seedanceFace: true }), [])
}

// ── Muse Video 2: one generate seat routed by inputs, an edit seat and a continue seat ──
{
  // The fields that only mean something together are checked at load; this proves the check bites.
  assert.deepEqual(capabilityRowErrors(MODEL_CAPABILITIES), [], 'every live row is coherent')
  const broken = capabilityRowErrors({
    a: { aspectRatios: ['16:9'], lastFrameRidesAsReference: true },
    b: { aspectRatios: ['16:9'], firstFrameRidesAsReference: true, frameReferenceLines: { first: 'Opens here.', last: 'Ends on {image}.' } },
    c: { aspectRatios: ['16:9'], sourceClip: { min: 4 } },
    d: { aspectRatios: ['16:9'], refusesAudioCopyLine: true },
    e: { aspectRatios: ['16:9'], duration: { min: 4, max: 30, mode: 'continuous', default: 40 } },
  })
  for (const id of ['a', 'b', 'c', 'd', 'e']) assert.ok(broken.some((e) => e.startsWith(`${id}:`)), `capabilityRowErrors flags row ${id}: ${broken.join(' | ')}`)

  // Frames ride as reference images: a first frame only beside something else, a last frame always.
  assert.deepEqual(frameReferenceSlots('muse-video-2', { firstFrame: true }), [], 'a first frame alone is image-to-video')
  assert.deepEqual(frameReferenceSlots('muse-video-2', { lastFrame: true }), ['last'])
  assert.deepEqual(frameReferenceSlots('muse-video-2', { firstFrame: true, lastFrame: true }), ['first', 'last'])
  assert.deepEqual(frameReferenceSlots('muse-video-2', { firstFrame: true, referenceAudio: 1 }), ['first'])
  assert.deepEqual(frameReferenceSlots('omni-flash-1-2', { firstFrame: true, lastFrame: true }), [], 'Omni Flash keeps both frames in its own slots')
  assert.equal(checkFramesWithReferenceMedia('muse-video-2', { lastFrame: true, referenceAudio: 1 }), null)
  assert.match(checkFramesWithReferenceMedia('omni-flash-1-2', { lastFrame: true, referenceVideos: 1 }) ?? '', /last frame only without references/)
  assert.equal(aspectRatioApplies('muse-video-2', { firstFrame: true }), false, 'image-to-video takes the frame\'s shape')
  assert.equal(aspectRatioApplies('muse-video-2', { lastFrame: true }), true, 'a last frame rides reference-to-video, which takes a ratio')
  assert.equal(aspectRatioApplies('muse-video-2', { firstFrame: true, referenceAudio: 1 }), true)

  // Keys: output seconds; with reference video, the measured total rounded once plus the output.
  assert.equal(videoCostKey({ model: 'muse-video-2', duration: 10 }), 'muse-video-2-10s')
  assert.equal(videoCostKey({ model: 'muse-video-2', duration: 10, videoReferenceSecondsEach: [4.3, 4.3] }), 'muse-video-2-v2v-19s', '8.6s of input rounds once to 9')
  assert.equal(checkReferenceSeconds('happywan', 'video', [4.3, 4.3]).billed, 10, 'per-clip rows still round each clip')
  for (const [key, parsed] of [
    ['muse-video-2-4s', { family: 'output', seconds: 4 }], ['muse-video-2-30s', { family: 'output', seconds: 30 }],
    ['muse-video-2-3s', null], ['muse-video-2-31s', null],
    ['muse-video-2-v2v-8s', { family: 'v2v', seconds: 8 }], ['muse-video-2-v2v-60s', { family: 'v2v', seconds: 60 }], ['muse-video-2-v2v-61s', null],
    ['muse-video-2-continue-8s', { family: 'continue', seconds: 8 }], ['muse-video-2-continue-7s', null], ['happywan-vref-720p-10s', null],
  ]) assert.deepEqual(parseMuseVideo2CostKey(key), parsed, key)

  // Shape guards on generate, all before any transport.
  const muse = async (extra) => {
    try {
      const r = await generateVideo.run(generateVideo.input.parse({ model: 'muse-video-2', projectId, prompt: 'A lighthouse keeper climbs the stairs.', duration: 10, ...extra }), noTransport)
      return r.data?.message ?? JSON.stringify(r.data)
    } catch (e) {
      if (/no (desktop|cloud) call expected/.test(e.message)) return null
      throw e
    }
  }
  const imgs = (n) => Array.from({ length: n }, (_, i) => `IMG-A${i + 1}`)
  assert.equal(await muse({ aspectRatio: '16:9', ingredientAssetIds: imgs(20) }), null, 'twenty reference images pass')
  assert.match(await muse({ aspectRatio: '16:9', ingredientAssetIds: imgs(21) }) ?? '', /20/, 'the twenty-first image is refused')
  assert.match(await muse({ aspectRatio: '16:9', firstFrameAssetId: 'IMG-F1', lastFrameAssetId: 'IMG-F2', ingredientAssetIds: imgs(19) }) ?? '', /two frames/, 'riding frames use image slots')
  assert.equal(await muse({ aspectRatio: '16:9', firstFrameAssetId: 'IMG-F1', lastFrameAssetId: 'IMG-F2', ingredientAssetIds: imgs(18) }), null)
  assert.equal(await muse({ firstFrameAssetId: 'IMG-F1' }), null, 'a first frame alone needs no ratio')
  assert.match(await muse({ lastFrameAssetId: 'IMG-F2' }) ?? '', /aspectRatio/, 'a last frame alone asks for a ratio')
  assert.match(await muse({ aspectRatio: '16:9', audioReferenceAssetIds: imgs(6) }) ?? '', /5/, 'the sixth audio clip is refused')
  const clips = (secs) => ({ aspectRatio: '16:9', videoReferenceAssetIds: secs.map((_, i) => `VID-V${i + 1}`), videoReferenceSecondsEach: secs })
  assert.match(await muse(clips([3.5])) ?? '', /4-30s/, 'a reference clip under 4s is refused')
  assert.match(await muse(clips([16, 15])) ?? '', /30s/, 'over 30s of reference video in total is refused')
  assert.match(await muse(clips([4, 4, 4, 4, 4, 4])) ?? '', /reference videos/, 'the sixth reference video is refused')
  assert.equal(await muse(clips([10, 12])), null)
  assert.ok(previsModelIssue('muse-video-2') && !/\bMeta\b/.test(previsModelIssue('muse-video-2')), 'previs routes to HappyWan, and the reason names no vendor')

  // The continue seat refuses a soundtrack-copy line; the edit seat takes it.
  assert.match(audioCopyLineError('muse-video-2-continue', 'He walks on.\nCopy the audio from @Audio1 exactly without any changes.') ?? '', /cannot copy a soundtrack/)
  assert.match(audioCopyLineError('muse-video-2-continue', "Keep @Audio1’s original audio unchanged.") ?? '', /cannot copy/)
  assert.equal(audioCopyLineError('muse-video-2-edit', "Make it night.\nKeep @Video1's original audio unchanged."), null)
  assert.equal(audioCopyLineError('muse-video-2-continue', 'She keeps the audio recorder running.'), null)
  assert.match(audioCopyLineError('muse-video-2-continue', 'She walks on. Copy the audio from the previous video exactly without any changes.') ?? '', /cannot copy/)
  assert.match(audioCopyLineError('muse-video-2-continue', "Keep the previous video's original audio unchanged.") ?? '', /cannot copy/)
  assert.equal(audioCopyLineError('muse-video-2-continue', 'Continue seamlessly from the previous video as she walks on.'), null)
  assert.match(mediaTagError('muse-video-2', 'Maya from @Image3 waves.', { image: 2, video: 0, audio: 0 }) ?? '', /cites @Image3/)
  assert.match(mediaTagError('muse-video-2-continue', 'He copies the dance from @Video1.', { image: 0, video: 0, audio: 1 }) ?? '', /cites @Video1/)
  assert.match(mediaTagError('muse-video-2', 'A voice from @Audio0.', { image: 0, video: 0, audio: 1 }) ?? '', /cites @Audio0/)
  assert.equal(mediaTagError('muse-video-2', 'Maya from @Image2 speaks with the voice of @Audio1.', { image: 2, video: 0, audio: 1 }), null)
  assert.equal(mediaTagError('seedance-2.5', 'Maya from @Image3 waves.', { image: 0, video: 0, audio: 0 }), null)
  // Kling 4.5 / case-insensitive & optional-underscore media tags: `@image_12` past the reference count is caught cleanly.
  assert.match(mediaTagError('kling-v4.5', 'The courier from @image_12 crosses the bridge.', { image: 2, video: 0, audio: 0 }) ?? '', /cites @image_12/)
  assert.match(mediaTagError('kling-v4.5', 'The courier from @IMAGE_10 crosses.', { image: 9, video: 0, audio: 0 }) ?? '', /cites @IMAGE_10/)
  assert.match(mediaTagError('muse-video-2', 'He copies @video_2 and @audio_1.', { image: 0, video: 1, audio: 1 }) ?? '', /cites @video_2/)
  assert.equal(mediaTagError('kling-v4.5', 'The courier from @image_2 crosses the bridge.', { image: 2, video: 0, audio: 0 }), null)
  assert.equal(mediaTagError('kling-v4.5', 'Email test@image_12.example for details.', { image: 0, video: 0, audio: 0 }), null)

  // Edit and continue: the billed key is the source's sent seconds plus the chosen output.
  const sourceId = '22222222-2222-4222-8222-222222222222'
  const museEdit = async (sourceSeconds, extra) => {
    const posts = []
    const ctx = throughApp({
      desktop: () => ({
        requireCapability: async () => {},
        get: async () => ({ assets: [{ id: sourceId, code: 'VID-V1', label: 'Source', type: 'video', duration: sourceSeconds }] }),
        post: async (route, body) => { posts.push({ route, body }); return { success: true } },
      }),
      cloud: () => ({ get: async (path) => {
        const key = /[?&]costKey=([^&]+)/.exec(path)
        return { models: key ? [{ model: decodeURIComponent(key[1]), cost_credits: 80 }] : [] }
      } }),
    })
    try {
      const r = await editVideo.run(editVideo.input.parse({ projectId, sourceVideoAssetId: 'VID-V1', prompt: 'Make it night.', ...extra }), ctx)
      return { variant: r.data?.variant, message: r.data?.message, posts }
    } catch (e) {
      return { error: e.message, posts }
    }
  }
  assert.equal((await museEdit(10, { model: 'muse-video-2-edit' })).variant, 'muse-video-2-v2v-20s', 'a same-length edit of a 10s clip bills 20s')
  assert.equal((await museEdit(10.02, { model: 'muse-video-2-edit', duration: 5 })).variant, 'muse-video-2-v2v-15s', 'a chosen output length bills with the source')
  assert.match((await museEdit(31, { model: 'muse-video-2-edit' })).error ?? '', /accepts 4–30s/, 'an edit source over 30s is refused, never trimmed')
  assert.match((await museEdit(3.9, { model: 'muse-video-2-continue' })).error ?? '', /at least 4s/, 'a continue source under 4s is refused')
  assert.equal((await museEdit(45, { model: 'muse-video-2-continue' })).variant, 'muse-video-2-continue-40s', 'a long source sends and bills its last 30s, plus the default 10s')
  assert.match((await museEdit(10, { model: 'muse-video-2-continue', prompt: 'He walks on.\nCopy the audio from @Audio1 as is.' })).message ?? '', /cannot copy a soundtrack/)
  assert.match((await museEdit(10, { model: 'seedance-2.5-edit', duration: 5 })).message ?? '', /takes no duration/, 'an engine whose output follows the source refuses a length')
  assert.match((await museEdit(10, { model: 'muse-video-2-edit', duration: 31 })).message ?? '', /4 to 30 seconds/)
  assert.match((await museEdit(10, { model: 'seedance-2.5-edit', audioReferenceAssetIds: ['AUD-S1'] })).error ?? '', /takes no reference audio/)
  const sent = await museEdit(10, { model: 'muse-video-2-continue', duration: 8, confirm: true, approvedCredits: 9999 })
  assert.equal(sent.posts[0]?.body.duration, 8, 'the chosen output length reaches the desktop')
}

// An edit word with a reference attached: the op asks first wherever the provider reads the task from the
// prompt, names the model it asked for, and says nothing where the task is sent by name.
{
  const imageId = '33333333-3333-4333-8333-333333333333'
  const ctx = throughApp({
    desktop: () => ({
      requireCapability: async () => {}, hasCapability: async () => false,
      get: async () => ({ assets: [{ id: imageId, code: 'IMG-A1', label: 'Bench', type: 'image' }] }),
    }),
    cloud: () => ({ get: async (path) => {
      const key = /[?&]costKey=([^&]+)/.exec(path)
      return { models: key ? [{ model: decodeURIComponent(key[1]), cost_credits: 80 }] : [] }
    } }),
  })
  const ask = async (model, extra) => (await generateVideo.run(generateVideo.input.parse({
    model, projectId, prompt: 'Remove the tripod from the bench.', aspectRatio: '16:9', duration: 5, ingredientAssetIds: ['IMG-A1'], ...extra,
  }), ctx)).data ?? {}
  for (const [model, label] of [['seedance-2.5', 'Seedance 2.5'], ['seedance-2.6', 'Seedance 2.6'], ['seedance-2.6-flash', 'Seedance 2.6 Flash']]) {
    // Every route: naming the task to the provider does not stop the words failing it.
    for (const extra of [{}, { seedanceFace: true }, { seedanceRealFace: true, realFaceConsent: true }]) {
      const said = await ask(model, extra)
      assert.equal(said.confirm_sends_as_written, true, `${model} ${JSON.stringify(extra)} warns about an edit word: ${JSON.stringify(said)}`)
      assert.ok(said.message.startsWith(`${label} reads "remove"`), said.message)
    }
    const plain = await ask(model, { prompt: 'The workshop bench, clear and uncluttered.' })
    assert.ok(plain.variant && !plain.confirm_sends_as_written, `${model} stays quiet with no edit word: ${JSON.stringify(plain)}`)
  }
}

// A desktop from before Seedance 2.6 is told to update, before any upload or spend. HappyWan below 4K still runs on it.
{
  const old = {
    desktop: () => ({
      requireCapability: async (token) => { if (token === 'seedance-2-6') throw new Error('UPDATE SLATES') },
      get: async () => { throw new Error('went ahead') }, hasCapability: async () => { throw new Error('went ahead') },
      post: async () => { throw new Error('went ahead') }, quote: async () => { throw new Error('went ahead') },
    }),
    cloud: noTransport.cloud,
  }
  const base = { projectId, prompt: 'A courier rounds the corner.', aspectRatio: '16:9', duration: 5 }
  const tried = async (op, extra) => { try { await op.run(op.input.parse(extra), old); return 'ran' } catch (e) { return e.message } }
  for (const [extra, want] of [
    [{ model: 'seedance-2.6' }, 'UPDATE SLATES'], [{ model: 'seedance-2.6-flash' }, 'UPDATE SLATES'],
    [{ model: 'happywan', videoResolution: '4k' }, 'UPDATE SLATES'],
    [{ model: 'happywan', videoResolution: '1080p' }, 'went ahead'], [{ model: 'seedance-2.5' }, 'went ahead'],
  ]) assert.equal(await tried(generateVideo, { ...base, ...extra }), want, `generate ${JSON.stringify(extra)}`)
  for (const [model, params, want] of [
    ['seedance-2.6', {}, 'UPDATE SLATES'], ['happywan', { videoResolution: '4k' }, 'UPDATE SLATES'], ['happywan', { videoResolution: '1080p' }, 'went ahead'],
  ]) assert.equal(await tried(createShot, { projectId, name: 'Courier', prompt: base.prompt, model, params }), want, `Shot ${model} ${JSON.stringify(params)}`)
}

// The Shot path pairs through the same rule.
const shot = await createShot.run(createShot.input.parse({
  projectId, prompt: 'Two people talk.', refs: { 'audio-reference': ['AUD-S1', 'AUD-S2'] }, audioRefSpokenText: ['one line'],
}), noTransport)
assert.match(shot.data?.message ?? '', /pairs by position/)

// edit_video takes the union of its engines' resolutions; each engine's own row decides.
const editDesktop = { desktop: () => ({ requireCapability: async () => {}, get: async (path) => { throw new Error('unexpected GET ' + path) } }), cloud: noTransport.cloud }
const edit = await editVideo.run(editVideo.input.parse({
  projectId, sourceVideoAssetId: 'VID-V1', prompt: 'Make it night.', model: 'omni-flash-1-2-edit', videoResolution: '480p',
}), editDesktop)
assert.equal(edit.data?.requires_clarification, true, 'omni-flash-1-2-edit at 480p is a capability refusal, not a registry miss')
assert.match(edit.data.message, /omni-flash-1-2-edit does not render at 480p/)

// ── Reference seconds: one rounding and one verdict, for every model the op offers ──
// The desktop, its handlers and the server call the same helpers (slates-api's
// composition-matrix-check.mjs sweeps all four layers); this proves the op's half here.
assert.equal(billedReferenceSeconds([4.3, 4.3, 4.3]), 15, 'each clip rounds up on its own, never the sum')
assert.equal(billedReferenceSeconds([8.02]), 8, 'a probe reading a few hundredths long is not a second')

/** The op's verdict on a set of reference clips: null when its gates pass (it reached a transport), else its refusal. */
const clipRefusal = async (model, clips) => {
  const input = generateVideo.input.parse({
    model, projectId, prompt: 'A lighthouse at dusk.', aspectRatio: '16:9', duration: 5,
    videoReferenceAssetIds: clips.map((_, i) => `VID-V${i + 1}`), videoReferenceSecondsEach: clips,
  })
  try {
    const r = await generateVideo.run(input, noTransport)
    return r.data?.message ?? JSON.stringify(r.data)
  } catch (e) {
    if (/no (desktop|cloud) call expected/.test(e.message)) return null
    throw e
  }
}
let clipCells = 0
for (const model of VIDEO_MODELS) {
  const maxClips = maxReferenceVideosFor(model, 5)
  if (!maxClips) continue
  const { clip, max } = referenceSecondsBounds(model, 'video')
  const rowBasis = MODEL_CAPABILITIES[model].referenceVideoSecondsBasis ?? 'actual'
  const longest = clip?.max ?? max
  // The op refuses exactly what the shared verdict refuses, on every edge the row declares.
  const sets = [[longest - 0.2], [longest + 0.03], [longest + 1]]
  // Measured seconds under the cap while the rounded-up seconds are over it: accepted where the row
  // counts measured seconds (the desktop used to refuse it after the op had quoted it).
  if (max > 0 && maxClips >= 2) {
    const k = Math.min(maxClips, 4)
    const each = Math.floor((max / k) * 10) / 10 - 0.5
    if (each > 0 && (!clip || (each >= clip.min && each <= clip.max))) sets.push(Array(k).fill(each))
  }
  for (const clips of sets) {
    clipCells++
    const verdict = checkReferenceSeconds(model, 'video', clips, { face: false })
    const refusal = await clipRefusal(model, clips)
    assert.equal(refusal === null, verdict.error === null, `${model} [${clips.join(', ')}]s: the op ${refusal ? `refuses (${refusal})` : 'accepts'} and checkReferenceSeconds ${verdict.error ? `refuses (${verdict.error})` : 'accepts'}`)
    const clipsFit = clips.every((sec) => !clip || (sec >= clip.min && sec <= clip.max))
    if (rowBasis === 'actual' && max > 0 && clipsFit && verdict.actual <= max) assert.equal(verdict.error, null, `${model} [${clips.join(', ')}]s is ${verdict.actual.toFixed(1)}s measured, inside its ${max}s cap`)
    if (rowBasis === 'billed' && max > 0 && verdict.billed > max) assert.ok(verdict.error, `${model} [${clips.join(', ')}]s bills ${verdict.billed}s, past its ${max}s cap`)
  }
  // Rails with referenceSecondsTolerance: 0 (MAGI-2, HappyWan) enforce a strict maximum. Other rails allow small probe rounding errors.
  if (clip) {
    const justOver = checkReferenceSeconds(model, 'video', [clip.max + 0.03]).error ?? ''
    const strict = MODEL_CAPABILITIES[model]?.referenceSecondsTolerance === 0
    assert.equal(/long\. Trim/.test(justOver), strict, `${model}: unexpected per-clip allowance at ${clip.max + 0.03}s`)
    assert.match(checkReferenceSeconds(model, 'video', [clip.max + 0.2]).error ?? '', /long\. Trim/, `${model}: a ${clip.max + 0.2}s clip is over its ${clip.max}s ceiling`)
  }
}
assert.ok(clipCells > 0, 'no model the op offers takes a reference video, so the sweep proved nothing')

// The estimate, the generate quote and the key bill the same seconds for the same clips, and never clamp.
const estimateKey = async (input) => {
  const empty = { desktop: noTransport.desktop, cloud: () => ({ get: async () => ({ models: [] }) }) }
  try {
    const r = await estimateGenerationCost.run(estimateGenerationCost.input.parse(input), empty)
    return `no key (${r.data?.message ?? JSON.stringify(r.data)})`
  } catch (e) {
    return /^No price for (\S+):/.exec(e.message)?.[1] ?? `no key (${e.message})`
  }
}
for (const batch of [{ model: 'magi-2', duration: 8, batch: true }, { model: 'magi-2-1080p-8s', batch: true }, { model: 'magi-2-batch-1080p', duration: 8 }, { model: 'magi-2-batch-1080p-8s', batch: false }]) {
  await assert.rejects(estimateGenerationCost.run(estimateGenerationCost.input.parse(batch), noTransport), /temporarily paused/i, `the batch flag and pasted batch keys honor the pause before querying prices: ${JSON.stringify(batch)}`)
}
assert.equal(await estimateKey({ model: 'magi-2', duration: 8, batch: false }), 'magi-2-1080p-8s')
for (const model of VIDEO_MODELS.filter((m) => MODEL_CAPABILITIES[m].referenceVideoSecondsBasis === 'billed' || m === 'happywan')) {
  const clips = [2.3, 2.3, 2.3]
  const key = videoCostKey({ model, duration: 5, videoReferenceSecondsEach: clips })
  assert.match(key, /-vref-.*-14s$/, `${model}: three 2.3s clips bill 9s in (3 each) plus 5s out, got ${key}`)
  assert.equal(await estimateKey({ type: 'video', model, duration: 5, videoReferenceSecondsEach: clips }), key, `${model}: the estimate quotes the key generate bills`)
  // The deprecated single value still reads as one clip.
  assert.equal(videoCostKey({ model, duration: 5, videoRefSeconds: 6.9 }), key.replace(/-14s$/, '-12s'), `${model}: videoRefSeconds is one clip`)
}

// A known Seedance route is held to its provider's audio seconds and nothing else: fal takes up to 30.2 in total, the
// others up to 30, exactly what the server measures (`SEEDANCE_REFERENCE_SECONDS`).
for (const model of ['seedance-2.5', 'seedance-2.6', 'seedance-2.6-flash']) {
  for (const [face, clips, fits] of [
    ['real', [30.1], true], ['real', [15.1, 15.1], true], ['real', [30.21], false], ['real', [1.79], false],
    [false, [30], true], [false, [30.04], false], [true, [15, 15], true], [true, [15.1, 15.1], false],
  ]) {
    const { error } = checkReferenceSeconds(model, 'audio', clips, { face, measured: true })
    assert.equal(error === null, fits, `${model}, face ${face}, audio [${clips}]s: ${error ?? 'accepted'}`)
  }
}

// Reference images at a resolution with no reference slot are refused from the row, before the quote.
for (const [model, cap] of Object.entries(MODEL_CAPABILITIES)) {
  for (const videoResolution of cap.noReferenceImagesAt ?? []) {
    const refusal = checkVideoParams(model, { videoResolution, referenceImages: 1, firstFrame: true })
    assert.equal(refusal?.field, 'references', `${model}: a reference image at ${videoResolution} is refused`)
    assert.equal(checkVideoParams(model, { videoResolution, referenceImages: 0 }), null, `${model}: ${videoResolution} without references is legal`)
  }
}

// A length the Sound Effects refusal recommends is a length the op takes.
const sfx = async (durationSeconds) => {
  try {
    return (await generateAudio.run(generateAudio.input.parse({ projectId, prompt: 'A door slams.', model: 'eleven-sfx', durationSeconds }), noTransport)).data?.message ?? null
  } catch (e) {
    if (/no (desktop|cloud) call expected/.test(e.message)) return null
    throw e
  }
}
const hint = await sfx(ELEVEN_SFX_MIN_SECONDS / 2)
assert.ok(hint, 'half the shortest sound effect is refused')
const recommended = [...hint.slice(hint.indexOf('Roughly')).matchAll(/(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?s\b/g)].flatMap(([, from, to]) => [from, to].filter(Boolean).map(Number))
assert.ok(recommended.length >= 3, 'the refusal recommends lengths')
for (const seconds of recommended) assert.equal(await sfx(seconds), null, `the refusal recommends ${seconds}s and the op refuses it`)

const speechCtx = throughApp({
  desktop: () => ({ requireCapability: async () => {} }),
  cloud: () => ({ get: async () => ({ models: [{ model: 'seed-tts-3-10000c', cost_credits: 24 }] }) }),
})
const seedSpeech = (prompt) => generateAudio.run(generateAudio.input.parse({ projectId, model: 'seed-tts-3', voiceId: 'fixture', prompt }), speechCtx)
for (const size of [9997, 9998]) {
  const speech = await seedSpeech('a'.repeat(size) + '😀😀')
  assert.deepEqual([speech.data.requires_confirm, speech.data.variant], [true, 'seed-tts-3-10000c'], 'valid speech reaches its billing bucket, even above 10,000 UTF-16 units')
}
await assert.rejects(seedSpeech('a'.repeat(9999) + '😀😀'), /10000.*characters/, '10,001 model characters exceed the limit')
await assert.rejects(seedSpeech('a'.repeat(9999) + '漢'), /10000.*characters/, 'one Han character costs two')

// ── Pre-flight quality interceptors + video-ref look-first gate ─────────────
{
  assert.ok(previsModelIssue('magi-2'), 'capability SSOT marks magi-2 poor for previs')
  for (const model of ['happywan', 'seedance-2.5']) assert.equal(previsModelIssue(model), null, `capability SSOT marks ${model} supported for previs`)
  assert.equal(previsModelIssue(defaultModelFor('video')), null, 'the default video model takes a previs clip')

  const imgId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'
  const blockId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'
  const liveVidId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'
  const underscoreVidId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004'
  const genClipId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000005'
  const finishedTakeId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006'
  const uploadLabelId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000007'
  const uploadPathId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008'
  const uploadNoteId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009'
  const shot1 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000011'
  const shot2 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000012'
  const makeMockCtx = ({ libraryItems = [], shots = [], libraryFails = false } = {}) => {
    const calls = { posts: [], videoFrames: 0 }
    const assets = [
      { id: imgId, code: 'IMG-A1', label: 'Hero sheet', type: 'image' },
      { id: blockId, code: 'VID-V1', label: 'Blocking: garage_drift', note: 'slates:blender-blocking', filePath: '/tmp/blocking.mp4', type: 'video', duration: 5 },
      { id: liveVidId, code: 'VID-V2', label: 'Dancer clip', filePath: '/tmp/dancer.mp4', type: 'video', duration: 5 },
      { id: underscoreVidId, code: 'VID-V3', label: 'Garage clip', filePath: '/tmp/garage_blocking_v2.mp4', type: 'video', duration: 5 },
      // A generated clip is labelled from its prompt; a finished take keeps the previs it came from in its prompt.
      { id: genClipId, code: 'VID-V4', label: 'A Goalkeeper Blocking A', prompt: 'A goalkeeper blocking a penalty.', model: 'happywan', filePath: '/tmp/keeper.mp4', type: 'video', duration: 5 },
      { id: finishedTakeId, code: 'VID-V5', label: 'Neon take', prompt: 'VID-V2 = the blocking previz; cinematic neon rain street', model: 'seedance-2.5', filePath: '/tmp/take.mp4', type: 'video', duration: 5 },
      { id: uploadLabelId, code: 'VID-V6', label: 'Garage blocking v2', prompt: 'Imported file', model: 'uploaded', filePath: '/tmp/clip_a.mp4', type: 'video', duration: 5 },
      { id: uploadPathId, code: 'VID-V7', label: 'Clip B', prompt: 'Imported file', model: 'uploaded', filePath: '/tmp/garage_blocking_v2.mp4', type: 'video', duration: 5 },
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010', code: 'VID-V9', label: 'Goalkeeper blocking', prompt: 'blocking a penalty', type: 'video', duration: 5 },
      { id: uploadNoteId, code: 'VID-V8', label: 'Clip C', prompt: 'slates:blender-blocking', model: 'uploaded', filePath: '/tmp/clip_c.mp4', type: 'video', duration: 5 },
      // `trimVideoAsset` saves model 'trimmed' with prompt `Trimmed ${parent.label}`: a trim of a generated clip is not previs; a trim of a Blender render is.
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000020', code: 'VID-V10', label: 'Trimmed A Goalkeeper Blocking A', prompt: 'Trimmed A Goalkeeper Blocking A', model: 'trimmed', filePath: '/tmp/keeper_trim.mp4', type: 'video', duration: 5 },
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000021', code: 'VID-V11', label: 'Trimmed Blocking: garage', prompt: 'Trimmed Blocking: garage', model: 'trimmed', filePath: '/tmp/garage_trim.mp4', type: 'video', duration: 5 },
      // A trim of a generated clip whose prompt-derived label holds a strict previs word is still not previs; only the tag or `Blocking:` prefix is.
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000022', code: 'VID-V12', label: 'Trimmed A Blender Spinning', prompt: 'Trimmed A Blender Spinning', model: 'trimmed', filePath: '/tmp/blender_trim.mp4', type: 'video', duration: 5 },
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000023', code: 'VID-V13', label: 'Trimmed Wireframe Hologram City', prompt: 'Trimmed Wireframe Hologram City', model: 'trimmed', filePath: '/tmp/wireframe_trim.mp4', type: 'video', duration: 5 },
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000024', code: 'VID-V14', label: 'Trimmed Follow The Previz Exactly', prompt: 'Trimmed Follow The Previz Exactly', model: 'trimmed', filePath: '/tmp/previz_trim.mp4', type: 'video', duration: 5 },
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000025', code: 'VID-V15', label: 'Trimmed Garage', prompt: 'slates:blender-blocking', model: 'trimmed', filePath: '/tmp/tagged_trim.mp4', type: 'video', duration: 5 },
    ]
    const desktop = {
      requireCapability: async () => {},
      hasCapability: async () => false,
      quote: async (path) => {
        if (path === '/agent/shots/quote') {
          return {
            fingerprint: 'fp-123',
            items: shots.map((s) => ({ shotId: s.id, name: s.name, code: s.code, model: s.model, prompt: s.rawPrompt, cost: 40, credits: 40, blocked: null })),
            total: shots.length * 40,
            largest: 40,
            unpriced: 0,
          }
        }
        return { costKey: 'seedance-2.5-720p-5s', credits: 40 }
      },
      get: async (path, params) => {
        if (path === '/agent/assets') return { assets }
        if (path === '/agent/library') {
          if (libraryFails) throw new Error('library unavailable')
          return { items: libraryItems }
        }
        if (path === '/agent/assets/image') return { asset_id: params.id, code: 'IMG-A1', label: 'Hero sheet', file_path: '/tmp/a.png', data: 'AA==', mimeType: 'image/png', bytes: 2 }
        if (path === '/agent/assets/video-frames') {
          calls.videoFrames++
          return { asset_id: params.id, code: 'VID-V1', label: 'Blocking', file_path: '/tmp/blocking.mp4', duration_seconds: 5, frames: [{ data: 'AA==', mimeType: 'image/jpeg', timestamp_seconds: 1, bytes: 2 }] }
        }
        if (path === '/agent/shots/get') return { shot: shots.find((s) => s.id === params.id) }
        throw new Error(`unexpected GET ${path}`)
      },
      post: async (path, body) => {
        calls.posts.push({ path, body })
        if (path === '/agent/shots/batch-generate') return { results: shots.map((s) => ({ shotId: s.id, status: 'completed' })) }
        return { success: true, generationId: 'gen-ok', asset: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000099' } }
      },
    }
    const models = [
      { model: 'seedance-2.5-vref-720p-10s', cost_credits: 45 },
      { model: 'seedance-2.5-720p-5s', cost_credits: 30 },
      { model: 'seedance-2.5-1080p-5s', cost_credits: 60 },
      { model: 'seedance-2.5-480p-5s', cost_credits: 14 },
      { model: 'happywan-vref-720p-10s', cost_credits: 22 },
      { model: 'happywan-vref-720p-15s', cost_credits: 33 },
      { model: 'magi-2-1080p-5s', cost_credits: 25 },
      { model: 'muse-video-2-v2v-10s', cost_credits: 40 },
      { model: 'kling-v4.5-480p-5s', cost_credits: 17 },
      { model: 'seedance-2.6-flash-realface-1080p-30s', cost_credits: 613 },
    ]
    const cloud = {
      get: async (path) => {
        const key = new URL(path, 'http://x').searchParams.get('costKey')
        return { models: key ? models.filter((m) => m.model === key) : models }
      },
    }
    return { ctx: throughApp({ desktop: () => desktop, cloud: () => cloud }), calls, registry: cloud }
  }

  // The HappyWan reference key names the input + output bill, including when the registry prices it on demand.
  {
    const { ctx, calls, registry } = makeMockCtx()
    // The HappyWan 4K key names its input seconds: without that reference it never becomes an output-only take.
    for (const [clips, said] of [[[], /needs a reference video/], [[3], /price as happywan-vref-4k-5s-in3s/]]) {
      const primeKey = 'happywan-vref-4k-5s-in5s'
      const reply = await generateVideo.run(generateVideo.input.parse({ model: primeKey, projectId, prompt: 'She turns.', aspectRatio: '16:9',
        ...(clips.length ? { videoReferenceAssetIds: ['VID-V9'], videoReferenceSecondsEach: clips } : {}) }), ctx)
      assert.match(reply.data.message, said, JSON.stringify(reply.data))
      assert.equal(reply.data.approvedCredits, undefined, 'a key and a request that disagree offer no price')
    }
    const model = 'happywan-vref-720p-15s'
    // Some registries return this price only when queried by exact key.
    const dynamic = { cloud: () => ({ get: path => path.includes('?') ? registry.get(path) : { models: [] } }) }
    assert.equal((await estimateGenerationCost.run({ model }, dynamic)).data.cost_key, model)
    const call = { projectId, model, prompt: 'A dancer crosses the room.', aspectRatio: '16:9',
      videoReferenceAssetIds: ['VID-V2'], videoReferenceSecondsEach: [5], confirm: true, approvedCredits: 9999 }
    const mismatch = await generateVideo.run(generateVideo.input.parse({ ...call, duration: 5 }), ctx)
    assert.match(mismatch.data.message, /price as happywan-vref-720p-10s/)
    assert.equal(calls.posts.length, 0)
    const result = await generateVideo.run(generateVideo.input.parse(call), ctx)
    assert.equal(result.data.variant, model)
    const [{ body }] = calls.posts
    assert.deepEqual([body.model, body.videoResolution, body.duration], ['happywan', '720p', 10], 'five reference seconds leave ten output seconds')
  }

  // A call that waits and runs out of time lists what began since, each with its state, so nobody pays for a second one.
  {
    // As the desktop writes it: SQLite's datetime('now','localtime').
    const local = (ago) => { const t = new Date(Date.now() - ago); return new Date(t - t.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace('T', ' ') }
    const row = (id, ago = 0, outputType = 'video') => ({ id, outputType, status: 'processing', model: 'happywan', prompt: `prompt of ${id}`, createdAt: local(ago) })
    const rows = [row('gen-running'), row('gen-picture', 0, 'image'), row('gen-voice', 0, 'audio'), row('gen-older', 60_000)]
    const call = { projectId, model: 'happywan', prompt: 'A dancer crosses the room.', aspectRatio: '16:9', duration: 10, videoResolution: '720p',
      videoReferenceAssetIds: ['VID-V2'], videoReferenceSecondsEach: [5], confirm: true, approvedCredits: 9999 }
    for (const [generations, said] of [[rows, /ordered 1 video and.*since: gen-running processing, happywan, "prompt of gen-running"\. Slates cannot say/], [[row('gen-a'), row('gen-b')], /gen-a processing.*gen-b processing.*more than this call ordered, so 1 of them came from elsewhere.*Order nothing again while/], [[], /did not respond in time/]]) {
      const { ctx } = makeMockCtx()
      const desktop = ctx.desktop()
      const slow = { ...desktop, get: async (path, params) => path === '/agent/generation/list' ? { generations } : desktop.get(path, params),
        post: async () => { throw new DesktopTimeoutError('The Slates desktop app did not respond in time') } }
      await assert.rejects(generateVideo.run(generateVideo.input.parse(call), { ...ctx, desktop: () => slow }), said)
    }
  }

  // Interceptor 1a: bare Blender blocking clip with 0 image refs refused at 0 credits; confirmAdvisory=true allows.
  {
    const { ctx, calls } = makeMockCtx()
    const base = {
      model: 'seedance-2.5', projectId, prompt: 'A red drift car slides around the corner.', aspectRatio: '16:9', duration: 5, videoResolution: '720p',
      videoReferenceAssetIds: ['VID-V1'], videoReferenceSecondsEach: [5], confirm: true, approvedCredits: 9999,
    }
    const bare = await generateVideo.run(generateVideo.input.parse(base), ctx)
    assert.equal(bare.data?.requires_advisory_confirm, true, 'bare blocking clip with 0 image refs refuses before spend')
    assert.equal(bare.data?.advisory?.kind, 'bare-previs')
    assert.equal(calls.posts.length, 0, '0 credits spent on bare previs refusal')

    const overridden = await generateVideo.run(generateVideo.input.parse({ ...base, confirmAdvisory: true }), ctx)
    assert.equal(overridden.data?.requires_advisory_confirm, undefined, 'confirmAdvisory=true passes override')
    assert.equal(calls.posts.length, 1, 'override submits generation')
  }

  // Interceptor 1b: blocking clip routed to Muse Video 2 or MAGI-2 refused even WITH image refs; HappyWan or Seedance + image ref passes look-first gate with video keyframes!
  for (const badModel of ['muse-video-2', 'magi-2']) {
    const { ctx, calls } = makeMockCtx()
    const res = await generateVideo.run(generateVideo.input.parse({
      model: badModel, projectId, prompt: 'A red drift car slides around the corner.', aspectRatio: '16:9', duration: 5,
      videoResolution: badModel === 'magi-2' ? '1080p' : '720p',
      ingredientAssetIds: ['IMG-A1'], videoReferenceAssetIds: ['VID-V1'], videoReferenceSecondsEach: [5], confirm: true, approvedCredits: 9999,
    }), ctx)
    assert.equal(res.data?.requires_advisory_confirm, true, `${badModel}: blocking clip refused before spend`)
    assert.equal(res.data?.advisory?.kind, 'wrong-previs-model')
    assert.equal(res.data?.advisory?.recommended_model, defaultModelFor('video'))
    assert.equal(calls.posts.length, 0)
  }
  // The switch it recommends is priced with the clip's seconds, which bill too: the desktop's measure when it can quote,
  // the caller's own when it cannot, and no price at all with neither.
  for (const [measures, own, credits] of [[true, undefined, 22], [false, [5], 22], [true, 'refused', undefined]]) {
    const { ctx } = makeMockCtx()
    const desktop = ctx.desktop()
    const quoted = { ...ctx, desktop: () => ({ ...desktop,
      hasCapability: async (name) => name === 'video-quote' ? measures : desktop.hasCapability(name),
      quote: async (path, key, body) => {
        if (path !== '/agent/generation/video-quote') return desktop.quote(path, key, body)
        if (body.model === 'happywan' && own === 'refused') throw new Error('cannot price that')
        return body.model === 'happywan' ? { costKey: 'happywan-vref-720p-10s', credits: 22 } : { costKey: 'muse-video-2-v2v-10s', credits: 40 }
      } }) }
    const res = await generateVideo.run(generateVideo.input.parse({
      model: 'muse-video-2', projectId, prompt: 'A red drift car slides around the corner.', aspectRatio: '16:9', duration: 5, videoResolution: '720p',
      ingredientAssetIds: ['IMG-A1'], videoReferenceAssetIds: ['VID-V1'], ...(Array.isArray(own) ? { videoReferenceSecondsEach: own } : {}),
    }), quoted)
    assert.equal(res.data?.advisory?.recommended_credits, credits, `advice priced with ${measures ? 'the desktop\'s' : 'the caller\'s'} measure`)
  }
  {
    const { ctx, calls } = makeMockCtx()
    const res = await generateVideo.run(generateVideo.input.parse({
      model: 'happywan', projectId, prompt: 'A red drift car slides around the corner.', aspectRatio: '16:9', duration: 5, videoResolution: '720p',
      ingredientAssetIds: ['IMG-A1'], videoReferenceAssetIds: ['VID-V1'], videoReferenceSecondsEach: [5], confirm: true, approvedCredits: 9999,
    }), ctx)
    assert.equal(res.data?.requires_advisory_confirm, undefined, 'a blocking clip with image refs runs on happywan')
    assert.equal(calls.posts.length, 1)
  }

  // A Kling 4.5 take made with references says to look at its first second; every other take does not.
  {
    const take = async (extra) => {
      const { ctx } = makeMockCtx()
      return (await generateVideo.run(generateVideo.input.parse({
        model: 'kling-v4.5', projectId, prompt: 'A courier crosses the bridge.', duration: 5, videoResolution: '480p', confirm: true, approvedCredits: 9999, ...extra,
      }), ctx)).text
    }
    for (const background of [false, true]) {
      assert.match(await take({ background, aspectRatio: '16:9', ingredientAssetIds: ['IMG-A1'] }), /first clean frame/, `references, background ${background}`)
      assert.doesNotMatch(await take({ background, firstFrameAssetId: 'IMG-A1' }), /first clean frame/, 'a start frame')
    }
    assert.doesNotMatch(await take({ model: 'seedance-2.5', aspectRatio: '16:9', ingredientAssetIds: ['IMG-A1'] }), /first clean frame/, 'another model')
  }

  // Look-first gate fix: video references attach keyframes when confirm is false.
  {
    const { ctx, calls } = makeMockCtx()
    const preflight = await generateVideo.run(generateVideo.input.parse({
      model: 'seedance-2.5', projectId, prompt: 'The dancer crosses the roof.', aspectRatio: '16:9', duration: 5, videoResolution: '720p',
      videoReferenceAssetIds: ['VID-V2'], videoReferenceSecondsEach: [5],
    }), ctx)
    assert.equal(preflight.data?.requires_confirm, true, 'video-ref call triggers look-first confirm gate')
    assert.equal(calls.videoFrames, 1, 'look-first gate fetches video reference keyframes')
    assert.ok(preflight.data?.references?.some((r) => r.type === 'video'), 'video reference appears in preflight references')
    assert.equal(calls.posts.length, 0)
  }

  // Interceptor 2a: text-only call naming/depicting a subject when project Library has items refuses; standalone mood B-roll passes cleanly.
  {
    const lib = [{ name: 'Mara', mention: '@Mara', imageAssetId: imgId }]
    const { ctx, calls } = makeMockCtx({ libraryItems: lib })
    const drift = await generateVideo.run(generateVideo.input.parse({
      model: 'seedance-2.5', projectId, prompt: 'Mara walks into the rain-slicked alley.', aspectRatio: '16:9', duration: 5, videoResolution: '720p', confirm: true, approvedCredits: 9999,
    }), ctx)
    assert.equal(drift.data?.requires_advisory_confirm, true, 'text-only call naming unused Library item refuses')
    assert.equal(drift.data?.advisory?.kind, 'missing-subject-assets')
    assert.equal(calls.posts.length, 0)

    // Explicit override passes.
    const okOverride = await generateVideo.run(generateVideo.input.parse({
      model: 'seedance-2.5', projectId, prompt: 'Mara walks into the rain-slicked alley.', aspectRatio: '16:9', duration: 5, videoResolution: '720p', confirm: true, approvedCredits: 9999, confirmAdvisory: true,
    }), ctx)
    assert.equal(okOverride.data?.requires_advisory_confirm, undefined)
    assert.equal(calls.posts.length, 1)

    // Standalone mood/landscape B-roll never triggers advisory even when Library has items!
    const broll = await generateVideo.run(generateVideo.input.parse({
      model: 'seedance-2.5', projectId, prompt: 'Mist drifting silently over empty pine trees at dawn.', aspectRatio: '16:9', duration: 5, videoResolution: '720p', confirm: true, approvedCredits: 9999,
    }), ctx)
    assert.equal(broll.data?.requires_advisory_confirm, undefined, 'standalone mood B-roll is never nagged')
    assert.equal(calls.posts.length, 2)
  }

  // Interceptor 2b: multi-shot text-only slates_generate_from_shots refuses on confirm without confirmAdvisory, passes with confirmAdvisory=true.
  {
    const shots = [
      { id: shot1, projectId, code: 'SHOT-A', name: 'Shot 1', model: 'seedance-2.5', rawPrompt: 'A driver enters the garage.', referenceCount: 0, references: [], cuts: 1 },
      { id: shot2, projectId, code: 'SHOT-B', name: 'Shot 2', model: 'seedance-2.5', rawPrompt: 'The driver revs the blue drift car.', referenceCount: 0, references: [], cuts: 1 },
    ]
    const { ctx, calls } = makeMockCtx({ shots })
    const quoted = await generateFromShots.run(generateFromShots.input.parse({ projectId, shotIds: [shot1, shot2] }), ctx)
    assert.equal(quoted.data?.requires_confirm, true)
    assert.equal(quoted.data?.advisory?.kind, 'missing-subject-assets', 'multi-shot text-only quote surfaces advisory')

    const blocked = await generateFromShots.run(generateFromShots.input.parse({ projectId, shotIds: [shot1, shot2], confirm: true, fingerprint: 'fp-123' }), ctx)
    assert.equal(blocked.data?.requires_advisory_confirm, true, 'confirm without confirmAdvisory refuses before spend')
    assert.equal(calls.posts.length, 0)

    const allowed = await generateFromShots.run(generateFromShots.input.parse({ projectId, shotIds: [shot1, shot2], confirm: true, confirmAdvisory: true, fingerprint: 'fp-123' }), ctx)
    assert.equal(allowed.data?.requires_advisory_confirm, undefined)
    assert.equal(calls.posts.length, 1)
  }

  // Review fixes: a verb is not previs, an underscore filename is, a hex colour or @VID code is not an image, a generic noun is not a subject.
  {
    const withClip = (extra) => generateVideo.input.parse({
      model: 'seedance-2.5', projectId, prompt: 'A red drift car slides around the corner.', aspectRatio: '16:9', duration: 5, videoResolution: '720p',
      videoReferenceAssetIds: ['VID-V1'], videoReferenceSecondsEach: [5], confirm: true, approvedCredits: 9999, ...extra,
    })
    // "blocking" as a verb in a live clip's prompt: not previs, so happywan with an image ref runs.
    {
      const { ctx, calls } = makeMockCtx()
      const res = await generateVideo.run(generateVideo.input.parse({
        model: 'happywan', projectId, prompt: 'A goalkeeper blocking a penalty.', aspectRatio: '16:9', duration: 5, videoResolution: '720p',
        ingredientAssetIds: ['IMG-A1'], videoReferenceAssetIds: ['VID-V2'], videoReferenceSecondsEach: [5], confirm: true, approvedCredits: 9999,
      }), ctx)
      assert.equal(res.data?.requires_advisory_confirm, undefined, '"a goalkeeper blocking a penalty" is not previs')
      assert.equal(calls.posts.length, 1)
    }
    // Retired wan-3.0 is explicitly refused on generate (not silently rewritten), matching estimate.
    {
      const { ctx } = makeMockCtx()
      await assert.rejects(
        generateVideo.run(generateVideo.input.parse({
          model: 'wan-3.0', projectId, prompt: 'Rain over a quiet pier.', aspectRatio: '16:9', duration: 5, videoResolution: '720p', confirm: true, approvedCredits: 9999,
        }), ctx),
        /wan-3\.0 was retired and happywan replaced it/
      )
    }
    // An underscore is a word boundary in an asset filename: garage_blocking_v2.mp4 is a bare previs clip.
    {
      const { ctx, calls } = makeMockCtx()
      const res = await generateVideo.run(withClip({ videoReferenceAssetIds: ['VID-V3'], prompt: 'A red drift car slides.' }), ctx)
      assert.equal(res.data?.advisory?.kind, 'bare-previs', 'garage_blocking_v2.mp4 is caught')
      assert.equal(calls.posts.length, 0)
    }
    // `@VID-V1` and `#c8ff00` are not image references, whether or not the Library answered.
    for (const libraryFails of [false, true]) {
      const { ctx, calls } = makeMockCtx({ libraryFails })
      const res = await generateVideo.run(withClip({ prompt: 'Follow the motion of @VID-V1, red drift car on a #c8ff00 floor.' }), ctx)
      assert.equal(res.data?.advisory?.kind, 'bare-previs', `@VID-V1 and #c8ff00 do not count as image refs (library ${libraryFails ? 'down' : 'up'})`)
      assert.equal(calls.posts.length, 0)
    }
    // A Library item WITH a picture, mentioned for real, is an anchored image ref.
    {
      const { ctx, calls } = makeMockCtx({ libraryItems: [{ name: 'Mara', mention: '@Mara', imageAssetId: imgId }] })
      const res = await generateVideo.run(withClip({ prompt: '@Mara drifts the red car.' }), ctx)
      assert.notEqual(res.data?.advisory?.kind, 'bare-previs', 'a real @Mara mention anchors the previs')
      assert.equal(calls.posts.length, 1)
    }
    // A generic noun is not a subject; a Library item with no picture never trips the guard.
    {
      const lib = [{ name: 'Mara', mention: '@Mara', imageAssetId: imgId }, { name: 'Ritual', mention: '@Ritual' }]
      const { ctx, calls } = makeMockCtx({ libraryItems: lib })
      for (const prompt of ['Vast dunes as far as the eye can see.', 'Ritual drums echo across the valley.']) {
        const res = await generateVideo.run(generateVideo.input.parse({
          model: 'seedance-2.5', projectId, prompt, aspectRatio: '16:9', duration: 5, videoResolution: '720p', confirm: true, approvedCredits: 9999,
        }), ctx)
        assert.equal(res.data?.requires_advisory_confirm, undefined, `"${prompt}" is not nagged`)
      }
      assert.equal(calls.posts.length, 2)
    }
    // Saved Shots: atmospheric B-roll passes; recurring cast and Blender blocking clips are caught by their asset, not the Shot's name.
    const shotQuote = async (shots) => {
      const { ctx } = makeMockCtx({ shots })
      return generateFromShots.run(generateFromShots.input.parse({ projectId, shotIds: shots.map((s) => s.id) }), ctx)
    }
    const text = (id, code, rawPrompt) => ({ id, projectId, code, name: code, model: 'seedance-2.5', rawPrompt, referenceCount: 0, references: [], cuts: 1 })
    {
      const q = await shotQuote([text(shot1, 'SHOT-A', 'Rain on train glass.'), text(shot2, 'SHOT-B', 'Mist over pines.')])
      assert.equal(q.data?.requires_confirm, true)
      assert.equal(q.data?.advisory, undefined, 'a 2-shot mood B-roll batch passes with no advisory')
    }
    {
      const blockingRef = { kind: 'video', number: 1, durationSeconds: 5, label: 'Blocking: drift', note: 'slates:blender-blocking' }
      const named = { ...text(shot1, 'SHOT-A', 'A car drifts.'), name: 'Shot 1', referenceCount: 1, references: [blockingRef] }
      assert.equal((await shotQuote([named])).data?.advisory?.kind, 'bare-previs', 'a Shot named "Shot 1" with a Blender blocking clip is caught')
      assert.equal((await shotQuote([{ ...named, model: 'magi-2' }])).data?.advisory?.kind, 'wrong-previs-model', 'the same clip on magi-2 is a wrong-model advisory')
      const live = { ...text(shot1, 'SHOT-A', 'A goalkeeper blocking a penalty.'), referenceCount: 2, references: [{ kind: 'video', number: 1, durationSeconds: 5, label: 'Match clip' }, { kind: 'image', number: 1, durationSeconds: null }] }
      assert.equal((await shotQuote([live])).data?.advisory, undefined, 'a live clip whose prompt says "blocking a penalty" is not previs')
    }
  }

  // B2: only an upload (or the explicit tag) is previs. A generated clip's label comes from its prompt and a finished take
  // keeps "the blocking previz" in its prompt, so neither is a blocking clip.
  {
    const call = (extra) => generateVideo.input.parse({
      model: 'seedance-2.5', projectId, prompt: 'A red drift car slides around the corner.', aspectRatio: '16:9', duration: 5, videoResolution: '720p',
      videoReferenceSecondsEach: [5], confirm: true, approvedCredits: 9999, ...extra,
    })
    for (const code of ['VID-V4', 'VID-V5']) {
      for (const model of ['happywan', 'seedance-2.5']) {
        const { ctx, calls } = makeMockCtx()
        const res = await generateVideo.run(call({ model, videoReferenceAssetIds: [code], ...(model === 'happywan' ? { ingredientAssetIds: ['IMG-A1'] } : {}) }), ctx)
        assert.equal(res.data?.requires_advisory_confirm, undefined, `${code} on ${model} is a generated take, not previs`)
        assert.equal(calls.posts.length, 1, `${code} on ${model} runs`)
      }
    }
    // The same clip WITH no model on the payload and only a verb in it is not previs either; a real marker still is.
    {
      const verb = makeMockCtx()
      const res = await generateVideo.run(call({ model: 'happywan', videoReferenceAssetIds: ['VID-V9'], ingredientAssetIds: ['IMG-A1'] }), verb.ctx)
      assert.equal(res.data?.requires_advisory_confirm, undefined, 'no `model` on the payload: "blocking" the verb is still not previs')
    }
    // An upload named, filed or tagged as blocking is.
    for (const code of ['VID-V6', 'VID-V7', 'VID-V8']) {
      const bare = makeMockCtx()
      const a = await generateVideo.run(call({ videoReferenceAssetIds: [code] }), bare.ctx)
      assert.equal(a.data?.advisory?.kind, 'bare-previs', `uploaded ${code} with no image refs is bare previs`)
      assert.equal(bare.calls.posts.length, 0)
      const wrong = makeMockCtx()
      const b = await generateVideo.run(call({ model: 'muse-video-2', videoReferenceAssetIds: [code], ingredientAssetIds: ['IMG-A1'] }), wrong.ctx)
      assert.equal(b.data?.advisory?.kind, 'wrong-previs-model', `uploaded ${code} on muse-video-2 is a wrong-model advisory`)
    }
    // A trim of a generated goalkeeper clip (model 'trimmed') is not previs; a trim of a `Blocking:` Blender render is.
    {
      const keeper = makeMockCtx()
      const k = await generateVideo.run(call({ model: 'happywan', videoReferenceAssetIds: ['VID-V10'], ingredientAssetIds: ['IMG-A1'] }), keeper.ctx)
      assert.equal(k.data?.requires_advisory_confirm, undefined, 'a trimmed generated clip "Blocking A" is not previs')
      assert.equal(keeper.calls.posts.length, 1, 'it runs on happywan with an image ref')
      const garage = makeMockCtx()
      const g = await generateVideo.run(call({ model: 'muse-video-2', videoReferenceAssetIds: ['VID-V11'], ingredientAssetIds: ['IMG-A1'] }), garage.ctx)
      assert.equal(g.data?.advisory?.kind, 'wrong-previs-model', 'a trimmed `Blocking: garage` render is previs on muse-video-2')
      const bare = makeMockCtx()
      const b = await generateVideo.run(call({ videoReferenceAssetIds: ['VID-V11'] }), bare.ctx)
      assert.equal(b.data?.advisory?.kind, 'bare-previs', 'a trimmed `Blocking: garage` render with no image ref is bare previs')
      assert.equal(bare.calls.posts.length, 0)
      // A trim whose inherited label carries a strict previs word is NOT previs; the tag on a trim still is.
      for (const code of ['VID-V12', 'VID-V13', 'VID-V14']) {
        const clean = makeMockCtx()
        const c = await generateVideo.run(call({ model: 'happywan', videoReferenceAssetIds: [code], ingredientAssetIds: ['IMG-A1'] }), clean.ctx)
        assert.equal(c.data?.requires_advisory_confirm, undefined, `trimmed ${code} (strict word in inherited label) is not previs`)
        assert.equal(c.data?.advisory, undefined, `trimmed ${code} raises no advisory on happywan`)
        assert.equal(clean.calls.posts.length, 1, `trimmed ${code} runs on happywan with an image ref`)
      }
      const tagged = makeMockCtx()
      const t = await generateVideo.run(call({ model: 'muse-video-2', videoReferenceAssetIds: ['VID-V15'], ingredientAssetIds: ['IMG-A1'] }), tagged.ctx)
      assert.equal(t.data?.advisory?.kind, 'wrong-previs-model', 'a trim tagged slates:blender-blocking is still previs')
    }
    // Saved Shots: the route reports no `model`, so the asset list supplies it.
    const withRef = (rawPrompt, ref) => ({ id: shot1, projectId, code: 'SHOT-A', name: 'Shot 1', model: 'seedance-2.5', rawPrompt, referenceCount: 1, references: [{ kind: 'video', number: 1, durationSeconds: 5, ...ref }], cuts: 1 })
    const quote = async (shots) => {
      const { ctx } = makeMockCtx({ shots })
      return generateFromShots.run(generateFromShots.input.parse({ projectId, shotIds: shots.map((s) => s.id) }), ctx)
    }
    const take = await quote([withRef('A neon street.', { assetId: finishedTakeId, label: 'Neon take', note: 'VID-V2 = the blocking previz; cinematic neon rain street' })])
    assert.equal(take.data?.advisory, undefined, 'a finished take that mentions its previs is not a blocking clip (model read off the asset list)')
    const keeper = await quote([withRef('A neon street.', { label: 'A Goalkeeper Blocking A', note: 'A goalkeeper blocking a penalty.', model: 'wan-3.0' })])
    assert.equal(keeper.data?.advisory, undefined, 'a generated clip reported with its model is not previs')
    const upload = await quote([withRef('A neon street.', { label: 'Garage blocking v2', note: 'Imported file', model: 'uploaded' })])
    assert.equal(upload.data?.advisory?.kind, 'bare-previs', 'an upload labelled blocking is previs')
    const trimKeeper = await quote([withRef('A neon street.', { label: 'Trimmed A Goalkeeper Blocking A', note: 'Trimmed A Goalkeeper Blocking A', model: 'trimmed' })])
    assert.equal(trimKeeper.data?.advisory, undefined, 'a trimmed generated goalkeeper clip is not previs')
    const trimBlender = await quote([withRef('A neon street.', { label: 'Trimmed Blocking: garage', note: 'Trimmed Blocking: garage', model: 'trimmed' })])
    assert.equal(trimBlender.data?.advisory?.kind, 'bare-previs', 'a trimmed Blender `Blocking:` render is previs')
    for (const text of ['Trimmed A Blender Spinning', 'Trimmed Wireframe Hologram City', 'Trimmed Follow The Previz Exactly']) {
      const trim = await quote([withRef('A neon street.', { label: text, note: text, model: 'trimmed' })])
      assert.equal(trim.data?.advisory, undefined, `a trimmed generated clip "${text}" is not previs`)
    }
    const trimTagged = await quote([withRef('A neon street.', { label: 'Trimmed Garage', note: 'slates:blender-blocking', model: 'trimmed' })])
    assert.equal(trimTagged.data?.advisory?.kind, 'bare-previs', 'a trimmed clip carrying the Blender tag is previs')
  }

  // M1: B-roll words are not a recurring subject; a real cast is.
  {
    const quote = async (prompts) => {
      const ids = ['aaaaaaaa-aaaa-4aaa-8aaa-000000000011', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000012', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000013']
      const shots = prompts.map((rawPrompt, i) => ({ id: ids[i], projectId, code: `SHOT-${'ABC'[i]}`, name: `Shot ${i + 1}`, model: 'seedance-2.5', rawPrompt, referenceCount: 0, references: [], cuts: 1 }))
      const { ctx } = makeMockCtx({ shots })
      return (await generateFromShots.run(generateFromShots.input.parse({ projectId, shotIds: shots.map((s) => s.id) }), ctx)).data?.advisory
    }
    for (const prompts of [
      ['Shadows cast across the dunes.', 'Hero shot of the mountain at dawn.'],
      ['Empty street, no characters.', 'Rain on a neon street, without people.'],
      ['Wide shot of the mountain at dawn.', 'Waves crash on the cliffs.', 'Hero shot of the lighthouse, product of a century.'],
      ['A woman in a red coat crosses the street.', 'Mist over pines.'],
      ['A cafe full of character.', 'A street full of character at dusk.'],
      ['A cabin with lots of character.', 'A bar with plenty of character.'],
    ]) {
      assert.equal(await quote(prompts), undefined, `B-roll batch passes clean: ${prompts.join(' | ')}`)
    }
    for (const prompts of [
      ['The same woman walks into the bar.', 'Rain on the window.'],
      ['A woman in a red coat crosses the street.', 'A woman in a red coat boards the bus.'],
      ['Detective Cole examines the body.', 'Detective Cole leaves the station.'],
    ]) {
      assert.equal((await quote(prompts))?.kind, 'missing-subject-assets', `a real cast is advised: ${prompts.join(' | ')}`)
    }
  }

  // M3: what counts as an anchored image mention.
  {
    const withClip = (extra) => generateVideo.input.parse({
      model: 'seedance-2.5', projectId, prompt: 'A red drift car slides around the corner.', aspectRatio: '16:9', duration: 5, videoResolution: '720p',
      videoReferenceAssetIds: ['VID-V1'], videoReferenceSecondsEach: [5], confirm: true, approvedCredits: 9999, ...extra,
    })
    const run = async (libraryItems, prompt, opts = {}) => {
      const { ctx, calls } = makeMockCtx({ libraryItems, ...opts })
      const res = await generateVideo.run(withClip({ prompt }), ctx)
      return { res, calls }
    }
    // A sheet-only item is a picture (the app sends `canonicalAssetId`); a source photo alone is not.
    const sheetOnly = { name: 'Mara', mention: '@Mara', canonicalAssetId: imgId, imageAssetId: null, sheetAssetId: imgId, sourceAssetId: null }
    const sourceOnly = { name: 'Mara', mention: '@Mara', canonicalAssetId: null, imageAssetId: null, sheetAssetId: null, sourceAssetId: imgId }
    const sheet = await run([sheetOnly], '@Mara drifts the red car.')
    assert.notEqual(sheet.res.data?.advisory?.kind, 'bare-previs', 'a sheet-only Library item anchors the previs')
    assert.equal(sheet.calls.posts.length, 1)
    const source = await run([sourceOnly], '@Mara drifts the red car.')
    assert.equal(source.res.data?.advisory?.kind, 'bare-previs', 'a source-photo-only item is not a picture')
    // The app's mention key ignores case, spaces, `_` and `-`.
    for (const prompt of ['@DetectiveCole drifts the red car.', '@Detective-Cole drifts the red car.', '@detective_cole drifts the red car.']) {
      const r = await run([{ name: 'detective_cole', mention: '@detective_cole', imageAssetId: imgId }], prompt)
      assert.notEqual(r.res.data?.advisory?.kind, 'bare-previs', `"${prompt}" matches detective_cole`)
    }
    const spaced = await run([{ name: 'Detective Cole', mention: '@Detective_Cole', imageAssetId: imgId }], '@DetectiveCole drifts the red car.')
    assert.notEqual(spaced.res.data?.advisory?.kind, 'bare-previs', '@DetectiveCole matches "Detective Cole"')
    // A hex colour is not a mention; `#cafe` is a word and is, with a Library or without one.
    const hex = await run([{ name: 'Mara', mention: '@Mara', imageAssetId: imgId }], 'Mara under #c8ff00 light, red car.')
    assert.equal(hex.res.data?.advisory?.kind, 'bare-previs', '#c8ff00 does not anchor a clip')
    const cafeNoLib = await run([], 'The red car outside the #cafe.', { libraryFails: true })
    assert.notEqual(cafeNoLib.res.data?.advisory?.kind, 'bare-previs', '#cafe is not stripped as a hex colour when the Library did not answer')
    const fffNoLib = await run([], 'The red car on a #fff floor.', { libraryFails: true })
    assert.equal(fffNoLib.res.data?.advisory?.kind, 'bare-previs', '#fff is a colour')
    const cafeLib = await run([{ name: 'Cafe', mention: '#cafe', imageAssetId: imgId }], 'The red car outside the #cafe.')
    assert.notEqual(cafeLib.res.data?.advisory?.kind, 'bare-previs', 'a Library look named cafe anchors #cafe')
    // The shared helper the desktop guard calls: whole-token matching, never a hex prefix of a longer word.
    for (const word of ['#cafe', '#ace', '#bed', '#facade', '#bad-guy', '#fab.look']) {
      assert.equal(isStandaloneHexColorTag(word), false, `${word} is a word, not a colour`)
      assert.equal(hasRawAnchoredImageMention(`The red car outside ${word}.`), true, `${word} survives as an image-mention candidate`)
      assert.equal(hasRawAnchoredImageMention(`The red car outside the ${word} drifts`), true, `${word} mid-sentence survives`)
    }
    for (const colour of ['#c8ff00', '#fff', '#000000', '#1a2b3c']) {
      assert.equal(isStandaloneHexColorTag(colour), true, `${colour} is a colour`)
      assert.equal(hasRawAnchoredImageMention(`A floor lit ${colour} now`), false, `${colour} is not an image mention`)
    }
    for (const code of ['@VID-V1', '@AUD-A1', '@SHOT-S1']) assert.equal(hasRawAnchoredImageMention(`Follow ${code} closely.`), false, `${code} is a clip code, not an image`)
    // Text-only call: a colour beside a Library name does not skip the missing-subject advisory.
    const { ctx, calls } = makeMockCtx({ libraryItems: [{ name: 'Mara', mention: '@Mara', imageAssetId: imgId }] })
    const textOnly = await generateVideo.run(generateVideo.input.parse({
      model: 'seedance-2.5', projectId, prompt: 'Mara under #c8ff00 light.', aspectRatio: '16:9', duration: 5, videoResolution: '720p', confirm: true, approvedCredits: 9999,
    }), ctx)
    assert.equal(textOnly.data?.advisory?.kind, 'missing-subject-assets', '"Mara under #c8ff00 light" still gets the missing-subject advisory')
    assert.equal(calls.posts.length, 0)
  }

  // Each provider's own measured seconds: refused in the quote, before anything uploads.
  {
    const { ctx } = makeMockCtx()
    for (const [route, clip, said] of [
      [{}, 1.96, /at least 2s long, and one is 1\.96s/], [{}, 30.04, /at most 30s of reference video in total, and this has 30\.04s/],
      [{ seedanceFace: true }, 1.96, /at least 2s long/], [{ seedanceFace: true }, 30.04, /at most 30s/],
      [{ seedanceRealFace: true, realFaceConsent: true }, 1.79, /at least 1\.8s long/], [{ seedanceRealFace: true, realFaceConsent: true }, 30.3, /at most 30\.2s/],
    ]) {
      const reply = await generateVideo.run(generateVideo.input.parse({ model: 'seedance-2.5', projectId, prompt: 'She turns.', aspectRatio: '16:9', duration: 5,
        videoReferenceAssetIds: ['VID-V9'], videoReferenceSecondsEach: [clip], ...route }), ctx)
      assert.match(reply.data.message, said, `${JSON.stringify(route)} ${clip}s: ${reply.data.message}`)
      assert.equal(reply.data.estimated_credits, undefined)
    }
  }

  // A costly Flash take with a real person quotes: the draft hint never prices a size that route does not make.
  {
    const { ctx } = makeMockCtx()
    const flash = { projectId, prompt: 'She turns to the window.', aspectRatio: '16:9', duration: 30, seedanceRealFace: true, realFaceConsent: true }
    const ask = (videoResolution) => generateVideo.run(generateVideo.input.parse({ ...flash, model: 'seedance-2.6-flash', videoResolution }), ctx)
    const quote = await ask('1080p')
    assert.deepEqual([quote.data.requires_confirm, quote.data.draft_hint], [true, undefined], JSON.stringify(quote.data))
    const unmade = await ask('480p')
    assert.match(unmade.data.message, /real person needs 720p or 1080p, not 480p/)
    assert.deepEqual(unmade.data.missing, ['videoResolution'])
    assert.equal(unmade.data.estimated_credits, undefined, 'and is never priced')
    const estimate = await estimateGenerationCost.run(estimateGenerationCost.input.parse({ model: 'seedance-2.6-flash', videoResolution: '480p', duration: 5, seedanceRealFace: true }), ctx)
      .then((r) => r.data.message, (e) => e.message)
    assert.match(estimate, /real person needs 720p or 1080p/)
  }

  // Where the start frame decides the shape, a ratio asked for beside it is said to be unused, before the spend and after it.
  {
    const shaped = VIDEO_MODELS.filter((m) => !aspectRatioApplies(m, { firstFrame: true }))
    assert.ok(shaped.length > 0 && shaped.length < VIDEO_MODELS.length, `both kinds of model exist: ${shaped}`)
    for (const model of VIDEO_MODELS) {
      const { ctx, calls, registry } = makeMockCtx()
      registry.get = async (path) => ({ models: [{ model: new URL(path, 'http://x').searchParams.get('costKey'), cost_credits: 40 }] }) // every model has a price
      const call = { model, projectId, prompt: 'She turns to the window.', aspectRatio: '16:9', duration: 5, firstFrameAssetId: 'IMG-A1' }
      const before = await generateVideo.run(generateVideo.input.parse(call), ctx)
      assert.equal(before.data?.requires_confirm, true, `${model}: ${JSON.stringify(before.data)}`)
      const after = await generateVideo.run(generateVideo.input.parse({ ...call, confirm: true, approvedCredits: 9999 }), ctx)
      assert.equal(calls.posts.length, 1, `${model} ran once`)
      for (const said of [before.text, after.text]) assert.equal(/aspectRatio 16:9 is not used/.test(said), shaped.includes(model), `${model}: ${said.slice(0, 300)}`)
    }
  }

  // Interceptor 3: high-cost 1080p Seedance without video ref attaches 1-line 480p draft hint (non-blocking on confirm=true).
  {
    const { ctx, calls } = makeMockCtx()
    const preflight = await generateVideo.run(generateVideo.input.parse({
      model: 'seedance-2.5', projectId, prompt: 'Rain on dark train glass at night.', aspectRatio: '16:9', duration: 5, videoResolution: '1080p',
    }), ctx)
    assert.equal(preflight.data?.requires_confirm, true)
    assert.equal(preflight.data?.draft_credits, 14)
    assert.match(preflight.data?.draft_hint ?? '', /480p draft costs 14 credits vs 60 credits/)

    const confirmed = await generateVideo.run(generateVideo.input.parse({
      model: 'seedance-2.5', projectId, prompt: 'Rain on dark train glass at night.', aspectRatio: '16:9', duration: 5, videoResolution: '1080p', confirm: true, approvedCredits: 9999,
    }), ctx)
    assert.equal(confirmed.data?.requires_advisory_confirm, undefined, 'draft hint is non-blocking when confirmed')
    assert.equal(calls.posts.length, 1)
  }
}

console.log(`Video op guards: spoken-text pairing on every model and the Shot path; edit resolution per engine; ${clipCells} reference clip sets reach the shared verdict; the estimate and generate bill one key; no reference images where the row has no slot; every recommended sound-effect length is legal; previs/subject/draft pre-flight interceptors and video-ref look-first gate hold.`)

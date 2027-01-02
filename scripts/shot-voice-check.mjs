// Exercise the published operation functions against a fake desktop transport.
import assert from 'node:assert/strict'
import { createShot, updateShot, duplicateShot, generateAudio, getShot, splitShot, mergeShots, generateFromShots, listVoices, TTS_MODEL } from '../packages/shared/dist/operations/index.js'
import { audioCostKey, AUDIO_MODELS, IMAGE_MODELS, TTS_MODELS, VIDEO_MODELS, isGptImageModel } from '../packages/shared/dist/operations/index.js'
import { MODEL_CAPABILITIES } from '../packages/shared/dist/prompts/model-capabilities.js'
import { mergeShotParams } from '../packages/shared/dist/prompts/shot-spec.js'
import { clientCalls } from './desktop-double.mjs'

const projectId = '11111111-1111-4111-8111-111111111111'
const assetId = '22222222-2222-4222-8222-222222222222'
const requests = []
const desktop = {
  requireCapability: async () => {},
  ...clientCalls,
  get: async (path, query) => {
    if (path === '/agent/shots/get') return { shot: { id: 'shot-a1', projectId } }
    assert.equal(path, '/agent/assets')
    assert.equal(query.projectId, projectId)
    return { assets: [{ id: assetId, projectId, code: 'AUD-S1', type: 'audio', label: 'Voice' }] }
  },
  post: async (path, body) => { requests.push({ path, body }); return { shot: { code: 'SHOT-A1' } } },
}
const ctx = { desktop: () => desktop }
const params = { voiceReferenceAssetId: 'AUD-S1' }
const gated = await generateAudio.run({
  model: 'seed-tts-3', projectId, prompt: 'Hello.', ...params, voiceConsentAccepted: true,
}, {})
assert.equal(gated.data.requires_clarification, true)
assert.match(gated.data.message, /inworld-tts-2.*voiceReferenceAssetId/)
await createShot.run({ projectId, prompt: 'Hello', params }, ctx)
assert.equal(requests.at(-1).body.spec.params.voiceReferenceAssetId, assetId)
await updateShot.run({ projectId, shotId: 'SHOT-A1', params }, ctx)
const patch = requests.at(-1).body.data.spec.params
assert.deepEqual(mergeShotParams({ voiceId: 'old-preset', audioLoop: true }, patch),
  { voiceReferenceAssetId: assetId, audioLoop: true })
await duplicateShot.run({ shotId: 'SHOT-A1', params }, ctx)
assert.equal(requests.at(-1).body.spec.params.voiceReferenceAssetId, assetId)
await assert.rejects(createShot.run({ projectId, prompt: 'Hello', params: { voiceReferenceAssetId: 'AUD-S9' } }, ctx),
  /No asset matching/)
console.log('Shot voice ops: asset codes resolve for create/update/duplicate; source changes replace previous choices.')

const line = 'Only the words to speak.'
const key = audioCostKey({ model: TTS_MODEL, characters: line.length })
desktop.get = async (path) => path === '/agent/shots/quote'
  ? { fingerprint: 'voice-quote', items: [{ shotId: 'shot', name: 'Speech', model: TTS_MODEL, credits: 1, blocked: null }], total: 0.03, largest: 0.03, unpriced: 0 }
  : { shot: { id: 'shot', projectId, name: 'Speech', model: TTS_MODEL,
  rawPrompt: line, composedPrompt: line, line, params: { voiceId: 'preset' }, firesWith: {}, blocked: null } }
ctx.cloud = () => ({ get: async () => ({ models: [{ model: key, cost_credits: 1 }] }) })
const detail = await getShot.run({ shotId: 'shot' }, ctx)
assert.equal(detail.data.credits, 1, 'TTS Shots must be priceable without a duration')
const quote = await generateFromShots.run({ shotIds: ['shot'] }, ctx)
assert.equal(quote.data.items[0].credits, 1)
assert.equal(quote.data.fingerprint, 'voice-quote')
assert.equal(quote.data.total_credits, 1)
assert.equal(quote.data.items[0].blocked, null)
desktop.post = async (path, body) => {
  assert.equal(path, '/agent/shots/batch-generate')
  assert.deepEqual(body.shotIds, ['shot'])
  return { results: [{ id: 'shot', status: 'completed' }], total: 1, succeeded: 1, failed: 0 }
}
const batch = await generateFromShots.run({ shotIds: ['shot'], confirm: true, fingerprint: 'voice-quote' }, ctx)
assert.equal(batch.data.succeeded, 1, 'a priced TTS batch reaches the shared generation route')
const stale = await generateFromShots.run({ shotIds: ['shot'], confirm: true, fingerprint: 'stale' }, ctx)
assert.equal(stale.data.requires_confirm, true, 'changed quote never reaches generation')
console.log('TTS Shot quotes: get and batch use the text bucket without requiring duration.')

{
  const shelfReads = []
  const shelfDesktop = {
    requireCapability: async (capability) => {
      if (capability === 'audio-models-v2') throw new Error('Desktop update required')
    },
    get: async (path, query) => {
      assert.equal(path, '/agent/voices')
      shelfReads.push(query.model)
      return { available: true, line: 'Audition', voices: [] }
    },
  }
  const shelfCtx = { desktop: () => shelfDesktop }
  await assert.rejects(listVoices.run({}, shelfCtx), /Desktop update required/)
  await assert.rejects(listVoices.run({ model: 'seed-tts-3' }, shelfCtx), /Desktop update required/)
  assert.deepEqual(shelfReads, [])
  await listVoices.run({ model: 'inworld-tts-2' }, shelfCtx)
  assert.deepEqual(shelfReads, ['inworld-tts-2'])
  console.log('Voice shelf capability: old desktops can serve the Inworld shelf and refuse both Seed requests.')
}

// Shot refs: a SHOT-A code is unique per project only. Project B's SHOT-A1 is the
// newest, so a lookup without a project lands there; every op must scope to A.
const otherProject = '33333333-3333-4333-8333-333333333333'
const shotsByProject = {
  [projectId]: { id: 'a-shot', code: 'SHOT-A1', projectId, model: 'seedance-2.5', params: {} },
  [otherProject]: { id: 'b-shot', code: 'SHOT-A1', projectId: otherProject, model: 'seedance-2.5', params: {} },
}
const sent = []
const twoProjects = {
  requireCapability: async () => {},
  ...clientCalls,
  get: async (path, query) => {
    if (path === '/agent/shots/get') return { shot: shotsByProject[query.projectId ?? otherProject] }
    if (path === '/agent/shots/quote') return { fingerprint: 'f', items: JSON.parse(query.input).shotIds.map((shotId) => ({ shotId, credits: 1 })) }
    if (path === '/agent/assets') return { assets: [{ id: assetId, projectId, code: 'IMG-A8', type: 'image', label: 'Poster' }] }
    if (path === '/agent/shots') return { shots: [] }
    throw new Error('unexpected GET ' + path)
  },
  post: async (path, body) => { sent.push({ path, body }); return { shot: { id: 'a-shot' }, first: {}, second: {} } },
}
const scoped = { desktop: () => twoProjects }
await updateShot.run({ projectId, shotId: 'SHOT-A1', name: 'Renamed', posterAssetId: 'IMG-A8' }, scoped)
assert.equal(sent.at(-1).body.id, 'a-shot', 'update_shot resolves a code inside its own project')
assert.equal(sent.at(-1).body.data.posterAssetId, assetId, 'a poster badge code resolves to its asset id')
await duplicateShot.run({ projectId, shotId: 'SHOT-A1' }, scoped)
assert.equal(sent.at(-1).body.id, 'a-shot')
await splitShot.run({ projectId, shotId: 'SHOT-A1' }, scoped)
assert.equal(sent.at(-1).body.id, 'a-shot')
await mergeShots.run({ projectId, firstId: 'SHOT-A1', secondId: 'SHOT-A1' }, scoped)
assert.deepEqual([sent.at(-1).body.firstId, sent.at(-1).body.secondId], ['a-shot', 'a-shot'])
assert.equal((await getShot.run({ projectId, shotId: 'SHOT-A1' }, scoped)).data.id, 'a-shot')
assert.equal((await generateFromShots.run({ projectId, shotIds: ['SHOT-A1'] }, scoped)).data.items[0].shotId, 'a-shot')
// A Shot the desktop finds in another project is refused, never written or billed.
const leaky = { desktop: () => ({ ...twoProjects, get: async (path, query) => path === '/agent/shots/get' ? { shot: shotsByProject[otherProject] } : twoProjects.get(path, query) }) }
await assert.rejects(updateShot.run({ projectId, shotId: 'SHOT-A1', name: 'x' }, leaky), /another project/)
// Reading a Shot by its own id needs no project; a code that lands in another project is still refused.
assert.equal((await getShot.run({ projectId, shotId: 'bbbbbbbb-1111-4222-8333-444444444444' }, scoped)).data.id, 'b-shot')
await assert.rejects(getShot.run({ projectId, shotId: 'SHOT-A1' }, leaky), /another project/)
await assert.rejects(generateFromShots.run({ shotIds: ['a-shot', 'SHOT-A1'] }, {
  desktop: () => ({ ...twoProjects, get: async (path, query) => path === '/agent/shots/get'
    ? { shot: query.id === 'a-shot' ? shotsByProject[projectId] : shotsByProject[otherProject] } : twoProjects.get(path, query) }),
}), /2 projects/)
console.log('Shot refs: codes resolve in their own project for update, duplicate, split, merge, get and generate; a mixed batch is refused.')

// An edit that names no model is gated against the stored Shot's model, as create is.
sent.length = 0
for (const run of [
  () => createShot.run({ projectId, prompt: 'Hello', model: 'seedance-2.5', params: { aspectRatio: '4:5' } }, scoped),
  () => updateShot.run({ projectId, shotId: 'SHOT-A1', params: { aspectRatio: '4:5' } }, scoped),
  () => duplicateShot.run({ projectId, shotId: 'SHOT-A1', params: { aspectRatio: '4:5' } }, scoped),
]) assert.equal((await run()).data.requires_clarification, true, 'seedance-2.5 refuses 4:5 on create, update and duplicate')
assert.equal(sent.length, 0, 'a refused recipe is never saved')

// One Shot record holds every kind of model's settings, and one audio tool every audio model's options. One this model
// never reads is refused, by the name sent, before anything is saved or made; one it reads goes through.
{
  const reads = {
    aspectRatio: ['16:9', (m) => !AUDIO_MODELS.includes(m)],
    duration: [5, (m) => VIDEO_MODELS.includes(m)],
    imageQuantity: [2, (m) => IMAGE_MODELS.includes(m)],
    gridMode: ['2x2', (m) => IMAGE_MODELS.includes(m)],
    gptQuality: ['high', isGptImageModel],
    negativePrompt: ['rain', isGptImageModel],
    sound: [false, (m) => !VIDEO_MODELS.includes(m) || !!MODEL_CAPABILITIES[m].soundCanBeDisabled],
    audioDurationSeconds: [8, (m) => ['seed-audio-1.5', 'eleven-sfx'].includes(m)],
    voiceId: ['preset', (m) => TTS_MODELS.includes(m)],
    voiceDescription: ['A warm, low voice with a slow, even pace and a slight rasp.', (m) => TTS_MODELS.includes(m)],
    audioLoop: [true, (m) => m === 'eleven-sfx'],
    audioPromptInfluence: [0.6, (m) => m === 'eleven-sfx'],
  }
  let cells = 0
  for (const model of [...IMAGE_MODELS, ...VIDEO_MODELS, ...AUDIO_MODELS]) {
    const store = { desktop: () => ({ ...twoProjects, get: async (path, query) => (path === '/agent/shots/get' ? { shot: { ...shotsByProject[projectId], model } } : twoProjects.get(path, query)) }) }
    for (const [param, [value, takes]] of Object.entries(reads)) {
      const params = { [param]: value }
      for (const [how, run] of [['create', () => createShot.run({ projectId, prompt: 'Hello', model, params }, scoped)], ['update', () => updateShot.run({ projectId, shotId: 'SHOT-A1', params }, store)]]) {
        const saved = sent.length
        const { data } = await run()
        assert.equal(data.missing?.includes(param) === true, !takes(model), `${how} ${model} ${param}: ${JSON.stringify(data)}`)
        if (!takes(model)) assert.equal(sent.length, saved, `${how} ${model} ${param} was saved anyway`)
        cells++
      }
    }
    // Neutral values ask for nothing, so they are never the reason for a refusal.
    const neutral = await createShot.run({ projectId, prompt: 'Hello', model, params: { imageQuantity: 1, gridMode: 'off', audioLoop: false, sound: true, seedanceFace: false } }, scoped)
    assert.equal(neutral.data.requires_clarification, undefined, `${model}: ${JSON.stringify(neutral.data)}`)
    const attached = await createShot.run({ projectId, prompt: 'Hello', model, refs: { reference: ['IMG-A8'] } }, scoped)
    assert.equal(attached.data.missing?.includes('refs') === true, AUDIO_MODELS.includes(model), `${model}: an attachment on the Shot`)
  }

  const clip = { audioReferenceAssetIds: ['AUD-S1'] }
  const options = {
    voiceId: ['preset', TTS_MODELS], voiceInstruction: ['Whispering.', ['seed-tts-3']],
    volume: [0.5, ['seed-audio-1.5', 'seed-tts-3']], pitch: [3, ['seed-audio-1.5', 'seed-tts-3']],
    loop: [true, ['eleven-sfx']], promptInfluence: [0.8, ['eleven-sfx']],
    audioReferenceAssetIds: [clip.audioReferenceAssetIds, ['seed-audio-1.5']], imageReferenceAssetId: ['IMG-A1', ['seed-audio-1.5']],
  }
  const closed = { desktop: () => { throw new Error('went on to the desktop') } }
  for (const model of AUDIO_MODELS) {
    for (const [option, [value, takes]] of Object.entries(options)) {
      const voice = TTS_MODELS.includes(model) && option !== 'voiceId' ? { voiceId: 'preset' } : {}
      const answer = await generateAudio.run({ projectId, model, prompt: 'Rain on a tin roof. No voices.', ...voice, [option]: value }, closed).then((r) => r.data, (e) => ({ message: e.message }))
      assert.equal(answer.missing?.includes(option) === true, !takes.includes(model), `${model} ${option}: ${JSON.stringify(answer)}`)
      if (takes.includes(model)) assert.match(answer.message, /went on to the desktop/, `${model} ${option} goes on`)
      cells++
    }
    const plain = await generateAudio.run({ projectId, model, prompt: 'Rain. No voices.', ...(TTS_MODELS.includes(model) ? { voiceId: 'preset' } : {}), volume: 1, pitch: 0, speed: 1, loop: false }, closed).catch((e) => e)
    assert.match(plain.message, /went on to the desktop/, `${model} takes neutral values`)
  }
  assert.match((await generateAudio.run({ projectId, model: 'eleven-sfx', prompt: 'A door shuts.', speed: 1.5 }, closed)).data.message, /speed: eleven-sfx does not read it/)
  console.log(`Settings a model never reads: ${cells} model and setting pairs are refused or taken as the request builder reads them, on a Shot and on audio.`)
}

// Switching a Seedance draft off returns the Shot to its model's default resolution.
const drafted = mergeShotParams({}, { seedanceDraft: true })
assert.equal(drafted.videoResolution, '480p')
assert.equal(mergeShotParams(drafted, { seedanceDraft: false }).videoResolution, undefined, 'draft off drops the implied 480p')
assert.equal(mergeShotParams(drafted, { seedanceDraft: false, videoResolution: '480p' }).videoResolution, '480p', 'a named 480p stays')
// Switching a draft on over a stored resolution renders at 480p, as the capability gate assumed.
const sharp = mergeShotParams({ videoResolution: '1080p' }, { seedanceDraft: true })
assert.equal(sharp.videoResolution, '480p', 'draft on replaces a stored resolution with 480p')
assert.equal(mergeShotParams(sharp, { seedanceDraft: false }).videoResolution, undefined, 'and draft off returns to the model default')
assert.equal(mergeShotParams({ videoResolution: '1080p' }, { seedanceDraft: true, videoResolution: '720p' }).videoResolution, '720p', 'a resolution named with the draft stays for the capability gate to judge')
console.log('Shot capability gate on stored models, and draft off restores the resolution.')

// #160: slates_update_shot preserves stored audio-reference refs when updating audioRefSpokenText alone,
// and still refuses misaligned counts or missing audio refs.
{
  const audId = '44444444-4444-4444-8444-444444444444'
  const updated = []
  const withStoredAudio = {
    desktop: () => ({
      ...twoProjects,
      get: async (path, query) => {
        if (path === '/agent/shots/get') {
          return {
            shot: {
              ...shotsByProject[projectId],
              references: [
                { kind: 'audio', number: 1, groupKind: 'character', assetId, durationSeconds: 2 },
                { kind: 'audio', number: 2, groupKind: 'audio-ref', assetId: audId, durationSeconds: 4 },
              ],
            },
          }
        }
        return twoProjects.get(path, query)
      },
      post: async (path, body) => { updated.push({ path, body }); return { shot: { id: 'a-shot' } } },
    }),
  }
  const okUpdate = await updateShot.run(
    { projectId, shotId: 'SHOT-A1', refs: { reference: ['IMG-A8'] }, audioRefSpokenText: ['Spoken line'] },
    withStoredAudio,
  )
  assert.equal(okUpdate.data.requires_clarification, undefined, 'update_shot aligns audioRefSpokenText against stored audio-reference')
  const specPatch = updated.at(-1).body.data.spec
  assert.deepEqual(specPatch.audioRefSpokenText, { [audId]: 'Spoken line' }, 'spoken text keys by stored audio asset id')
  assert.deepEqual(specPatch.refs, { reference: [assetId] }, 'stored audio-reference is not overwritten in patch.refs')

  const badCount = await updateShot.run(
    { projectId, shotId: 'SHOT-A1', audioRefSpokenText: ['One', 'Two'] },
    withStoredAudio,
  )
  assert.equal(badCount.data.requires_clarification, true, 'misaligned audioRefSpokenText count against stored refs still refuses')

  const noStoredAudio = await updateShot.run(
    { projectId, shotId: 'SHOT-A1', audioRefSpokenText: ['Orphan line'] },
    scoped,
  )
  assert.equal(noStoredAudio.data.requires_clarification, true, 'audioRefSpokenText with zero stored audio refs still refuses')
  console.log('Shot partial audioRefSpokenText update: aligns against stored audio-reference without wiping untouched ref roles.')
}

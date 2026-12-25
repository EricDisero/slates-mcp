import assert from 'node:assert/strict'
import { ALL_OPERATIONS } from '../packages/shared/dist/index.js'

// The estimate op is driven offline: the mock registry prices whatever key it
// is asked for, so the check sees exactly which key a request would be quoted on.
const estimate = ALL_OPERATIONS.find(op => op.id === 'slates_estimate_generation_cost')
const ctx = {
  desktop: () => { throw new Error('the estimate must not reach the desktop') },
  cloud: () => ({ get: async path => {
    const key = /[?&]costKey=([^&]+)/.exec(path)
    return { models: key ? [{ model: decodeURIComponent(key[1]), cost_credits: 1 }] : [] }
  } }),
}
const quotedKey = async input => (await estimate.run(estimate.input.parse(input), ctx)).data.cost_key

// Kling 4.5 Preview quotes 480p Draft Mode or 1080p direct across 3-45s (default 1080p, 5s).
assert.equal(await quotedKey({ model: 'kling-v4.5', duration: 5 }), 'kling-v4.5-1080p-5s')
assert.equal(await quotedKey({ model: 'kling-v4.5', duration: 10, videoResolution: '480p' }), 'kling-v4.5-480p-10s')
assert.equal(await quotedKey({ model: 'kling-v4.5', duration: 45, videoResolution: '1080p' }), 'kling-v4.5-1080p-45s')
assert.equal(await quotedKey({ model: 'kling-v4.5-480p-12s' }), 'kling-v4.5-480p-12s')
assert.equal(await quotedKey({ model: 'kling-v4.5', duration: 10, videoResolution: '1080p', referenceImages: 9 }), 'kling-v4.5-1080p-10s', 'reference images are free')

// Dashes for the point name the same Seedance, never Seedance 2.0, and Flash stays Flash.
for (const [asked, key] of [
  ['seedance-2-5', 'seedance-2.5-720p-10s'], ['seedance-2-6', 'seedance-2.6-720p-10s'], ['seedance2.6', 'seedance-2.6-720p-10s'], ['seedance-26', 'seedance-2.6-720p-10s'],
  ['seedance-2-6-flash', 'seedance-2.6-flash-720p-10s'], ['seedance2.6-flash', 'seedance-2.6-flash-720p-10s'], ['seedance-26-flash', 'seedance-2.6-flash-720p-10s'],
]) assert.equal(await quotedKey({ model: asked, duration: 10, videoResolution: '720p' }), key)

// A pasted MiniMax key carries K paid references past the row's own free
// allowance: H3 has five free, H3 Max four. The total must follow the row.
const h3 = await quotedKey({ model: 'minimax-h3-768p-10s-ref2' })
const h3Max = await quotedKey({ model: 'minimax-h3-max-768p-10s-ref2' })
assert.match(h3, /-ref2$/, `base H3 keeps its two paid references: ${h3}`)
const h3MaxSix = await quotedKey({ model: 'minimax-h3-max', duration: 10, videoResolution: '768p', referenceImages: 6 })
assert.equal(h3Max, h3MaxSix, 'a pasted H3 Max key with two paid references prices four free plus two')

// Muse Video 2: output seconds, a reference video adds its total once, and the edit and continue keys quote as pasted.
assert.equal(await quotedKey({ model: 'muse-video-2', duration: 10 }), 'muse-video-2-10s')
assert.equal(await quotedKey({ model: 'muse', duration: 10 }), 'muse-video-2-10s')
assert.equal(await quotedKey({ model: 'muse-video-2', duration: 10, videoReferenceSecondsEach: [6.2, 5.1] }), 'muse-video-2-v2v-22s')
assert.equal(await quotedKey({ model: 'muse-video-2-v2v-20s' }), 'muse-video-2-v2v-20s')
assert.equal(await quotedKey({ model: 'muse-video-2-continue-40s' }), 'muse-video-2-continue-40s')

console.log(`cost-key: Kling 4.5 quotes 480p/1080p 3-45s; MiniMax paid references follow each row's free allowance (${h3}, ${h3Max})`)

// Retired seats (2026-10-23 swap, GPT Image 2, and GPT Image 2.5 and Omni Flash 1.1 on 2026-11-10). The server keeps their keys so older desktops bill;
// the ops never offer or quote them. `nano-banana-2-1k` is the retired Nano Banana 2 at 1K (4 credits),
// `nano-banana-2-1-1k` is Nano Banana 2.1 at 1K (3): an agent meaning the second must never get the first.
const REGISTRY = {
  'nano-banana-2-1k': 4, 'nano-banana-2-2k': 4, 'nano-banana-2-lite': 2, 'nano-banana-pro-4k': 15,
  'flux-2-max-4k-edit': 8, 'gpt-image-2-med-4k': 9, 'gpt-image-2-5-flare-high-2k': 2, 'gpt-image-2-5-sunburst-high-3k-sq': 5,
  'omni-flash-8s': 40, 'omni-flash-720p-8s': 40, 'omni-flash-edit-720p-8s': 40,
  'nano-banana-2-1-1k': 3, 'nano-banana-2-1-2k': 4, 'flux-3-1k': 3, 'gpt-image-2-6-flare-high-2k': 2, 'gpt-image-2-6-sunburst-high-3k-sq': 5,
  'nano-banana-3-1k': 3, 'nano-banana-3-2k': 4, 'nano-banana-3-8k': 21,
  'omni-flash-1-2-720p-8s': 40, 'omni-flash-1-2-720p-15s': 75, 'omni-flash-1-2-edit-720p-8s': 40,
  'kling-v3-standard-5s-audio': 32, 'kling-v3-omni-edit-5s': 32, 'kling-v4-1080p-5s': 59,
  'kling-v4.5-480p-5s': 17, 'kling-v4.5-1080p-5s': 62,
}
const RETIRED_KEYS = ['nano-banana-2-1k', 'nano-banana-2-2k', 'nano-banana-2-1-1k', 'nano-banana-2-1-2k', 'nano-banana-2-lite', 'nano-banana-pro-4k', 'flux-2-max-4k-edit', 'gpt-image-2-med-4k', 'gpt-image-2-5-flare-high-2k', 'gpt-image-2-5-sunburst-high-3k-sq', 'omni-flash-8s', 'omni-flash-720p-8s', 'omni-flash-edit-720p-8s', 'kling-v3-standard-5s-audio', 'kling-v3-omni-edit-5s', 'kling-v4-1080p-5s']
const full = {
  desktop: ctx.desktop,
  cloud: () => ({ get: async path => {
    const key = /[?&]costKey=([^&]+)/.exec(path)
    const rows = Object.entries(REGISTRY).map(([model, cost_credits]) => ({ model, cost_credits }))
    return { models: key ? rows.filter(r => r.model === decodeURIComponent(key[1])) : rows }
  } }),
}
const quote = async input => (await estimate.run(estimate.input.parse(input), full)).data
const banana8k = await quote({ model: 'nano-banana-3', resolution: '8k' })
assert.deepEqual([banana8k.cost_key, banana8k.total_credits], ['nano-banana-3-8k', 21])
assert.equal((await quote({ model: 'nano-banana-3-8k' })).cost_key, 'nano-banana-3-8k')
const REPLACED = { 'nano-banana-2': 'nano-banana-3', 'nano-banana-2-1': 'nano-banana-3', 'nano-banana-2-lite': 'nano-banana-3', 'nano-banana-pro': 'nano-banana-3', 'flux-2-max': 'flux-3', 'gpt-image-2': 'gpt-image-2-6-sunburst', 'gpt-image-2-5-flare': 'gpt-image-2-6-flare', 'gpt-image-2-5-sunburst': 'gpt-image-2-6-sunburst', 'omni-flash': 'omni-flash-1-2', 'omni-flash-edit': 'omni-flash-1-2-edit', 'kling-v3.0-std': 'kling-v4.5', 'kling-v3.0-pro': 'kling-v4.5', 'kling-v3.0-omni': 'happywan', 'kling-v3.0-omni-pro': 'happywan', 'kling-v3.0-omni-edit': 'seedance-2.5-edit', 'kling-v3.0-omni-pro-edit': 'seedance-2.5-edit', 'kling-v4.0': 'kling-v4.5' }
for (const [id, replacement] of Object.entries({ ...REPLACED, 'nano-banana-2-1k': 'nano-banana-3', 'nano-banana-2-1-1k': 'nano-banana-3', 'nano-banana-pro-4k': 'nano-banana-3', 'flux-2-max-4k-edit': 'flux-3', 'gpt-image-2-med-4k': 'gpt-image-2-6-sunburst', 'gpt-image-2-5-flare-high-2k': 'gpt-image-2-6-flare', 'gpt-image-2-5-sunburst-high-3k-sq': 'gpt-image-2-6-sunburst', 'omni-flash-720p-8s': 'omni-flash-1-2', 'omni-flash-edit-720p-8s': 'omni-flash-1-2-edit', 'omni-flash-8s': 'omni-flash-1-2', 'kling-v3-standard-5s-audio': 'kling-v4.5', 'kling-v4-1080p-5s': 'kling-v4.5' })) {
  await assert.rejects(quote({ model: id, resolution: '2k' }), new RegExp(`was retired and ${replacement} replaced it`), `${id} is refused and names ${replacement}`)
}
const list = ALL_OPERATIONS.find(op => op.id === 'slates_list_available_models')
const listed = async filter => (await list.run(list.input.parse(filter ? { filter } : {}), full)).text.split('\n').slice(1).map(line => line.split(' ')[0])
const all = await listed()
for (const key of RETIRED_KEYS) assert.ok(!all.includes(key), `${key} is not listed`)
assert.deepEqual(all, Object.keys(REGISTRY).filter(k => !RETIRED_KEYS.includes(k)), 'every current key is listed')
assert.deepEqual(await listed('nano-banana'), ['nano-banana-3-1k', 'nano-banana-3-2k', 'nano-banana-3-8k'], 'the Nano Banana filter lists version 3 alone')
assert.deepEqual(await listed('gpt-image'), ['gpt-image-2-6-flare-high-2k', 'gpt-image-2-6-sunburst-high-3k-sq'], 'the GPT Image filter lists 2.6 alone')
assert.deepEqual(await listed('omni-flash'), ['omni-flash-1-2-720p-8s', 'omni-flash-1-2-720p-15s', 'omni-flash-1-2-edit-720p-8s'], 'the Omni Flash filter lists 1.2 alone')
// Omni Flash 1.2 quotes its own keys, to 15s.
for (const [duration, key, credits] of [[8, 'omni-flash-1-2-720p-8s', 40], [15, 'omni-flash-1-2-720p-15s', 75]]) {
  const q = await quote({ model: 'omni-flash-1-2', duration })
  assert.deepEqual([q.cost_key, q.total_credits], [key, credits])
}
console.log(`cost-key: ${RETIRED_KEYS.length} retired keys hidden; retired quotes redirect; Nano Banana 3 8K quotes 21 credits`)

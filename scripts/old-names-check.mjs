// The names tools had before a merge (packages/shared/src/operations/old-names.ts), and the tools they became:
//   1  every old name hands back the very tool that replaced it, and none is listed, searched, grouped or completed
//   2  a call in the old shape reaches the app as it did before the merge, and a refusal it had still refuses
//   3  what the merged tools add: Shots by code, words for a category, a winning ad by its adId
//   4  the two real hosts, the MCP server and the CLI, run an old name; after the lookup neither reads the name it was called by
//   5  a guide that names an old tool is served with the name on the tool list
// Runs against the built packages. An app older than the tool's routes is agent-surface-lockstep-check's subject.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// A home of its own, set before the shared package reads it.
const home = mkdtempSync(join(tmpdir(), 'slates-old-names-'))
process.on('exit', () => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming') })

const shared = await import('../packages/shared/dist/index.js')
const { searchTools } = await import('../packages/shared/dist/operations/surface.js')
const { BlenderBridgeClient } = await import('../packages/shared/dist/clients/blender.js')
const { prepareOpCall } = await import('../packages/cli/dist/commands/op.js')
const { ALL_OPERATIONS, OLD_NAMES, operationNamed } = shared

const id = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`
const [projectId, itemId, frameId, shotId, other] = [1, 2, 3, 4, 5].map(id)
const elsewhere = id(99) // nothing of this project
const picture = { id: id(11), code: 'IMG-A1', type: 'image', label: 'Bench', projectId }
const second = { id: id(12), code: 'IMG-A2', type: 'image', label: 'Door', projectId }
const clip = { id: id(13), code: 'VID-V1', type: 'video', label: 'Walk', projectId }
const sound = { id: id(14), code: 'AUD-S1', type: 'audio', label: 'Rain', projectId }
const assets = [picture, second, clip, sound]
const library = {
  character: { id: itemId, identityAssetId: picture.id },
  environment: { id: id(20), referenceAssetId: second.id },
  style: { id: id(21), imageAssetId: picture.id },
}

// ── 1. One tool, two names ──
const listed = new Set(ALL_OPERATIONS.map((op) => op.id))
for (const { id: old, to } of OLD_NAMES) {
  assert.ok(operationNamed(old).op === ALL_OPERATIONS.find((op) => op.id === to), `${old} is ${to} itself, so it costs, asks and is gated as it`)
  assert.ok(!listed.has(old), `${old} is not on the tool list`)
  assert.ok(!Object.values(shared.operations.OPERATION_GROUPS).flat().includes(old), `${old} is in no group`)
  assert.ok(!searchTools(ALL_OPERATIONS, old.replace(/^slates_/, '').replaceAll('_', ' ')).some(({ op }) => op.id === old))
  const loaded = await operationNamed('slates_load_tools').op.run({ names: [old] }, {})
  assert.deepEqual(loaded.data.tools.map((tool) => tool.name), [to], `loading ${old} gives the tool that replaced it`)
  assert.ok(shared.toolDefinitions(ALL_OPERATIONS, { surface: 'desktop', names: [old] }).some((tool) => tool.name === to), `the Director keeps ${to} loaded under ${old}`)
}
assert.equal(operationNamed('slates_missing'), undefined)
// A host asks before a delete by this flag, so a merge must not lose it.
for (const [tool, readOnly, destructive] of [['slates_look_at_assets', true, false], ['slates_delete_shot', false, true], ['slates_delete_library_item', false, true], ['slates_cancel_export_batch', false, true], ['slates_blender_docs', true, false]]) {
  const { annotations } = shared.toolDefinition(operationNamed(tool).op)
  assert.deepEqual([!!annotations.readOnlyHint, !!annotations.destructiveHint], [readOnly, destructive], tool)
}

/** Calls a tool by any name, as a host does, against an app that notes what it is sent. */
async function call(name, given, { flags, without, shots = {}, usual = null, spend } = {}) {
  const sent = []
  const look = (asset) => ({ asset_id: asset.id, code: asset.code, label: asset.label, file_path: `/tmp/${asset.code}`, data: asset.code, mimeType: 'image/png', bytes: 3 })
  const byId = (wanted) => {
    const asset = assets.find((a) => a.id === wanted)
    if (!asset) throw new Error(`Asset not found: ${wanted}`)
    return asset
  }
  const answers = {
    'GET /agent/account/read': () => ({ signedIn: true, account: 'fixture-account' }),
    'GET /agent/assets': () => ({ assets }),
    'GET /agent/assets/path': (q) => ({ type: byId(q.id).type }),
    'POST /agent/folders/reorder': (b) => ({ order: [...b.folderIds, elsewhere] }),
    'POST /agent/pins/reorder': (b) => ({ order: [...b.assetIds, elsewhere] }),
    'GET /agent/script': (q) => ({ sceneId: q.sceneId, script: 'Words.', rev: 'read', revision: 1, shots: [{ code: 'SHOT-A1', start: 0, end: 6 }] }),
    'GET /agent/script/document': () => ({ revision: 1, scenes: [{ id: other, script: 'Words.' }], shots: [] }),
    'POST /agent/script/document': (b) => {
      if (b.expectedRevision !== 1) throw new Error('SCRIPT_CONFLICT: the script is at revision 1')
      return { ok: true }
    },
    'POST /agent/script/edit': (b) => {
      if (b.rev === 'stale') throw new Error('the script changed since you read it')
      return { sceneId: b.sceneId, script: b.text, rev: 'edited', revision: 2 }
    },
    'GET /agent/assets/image': (q) => look(byId(q.id)),
    'POST /agent/assets/batch-images': (b) => ({ images: b.ids.map((one) => look(byId(one))), errors: [] }),
    'GET /agent/assets/video-frames': (q) => {
      const { data, mimeType, bytes, ...row } = look(byId(q.id))
      return { ...row, duration_seconds: 8, frames: Array.from({ length: q.count }, (_, i) => ({ data: `${data}-${i}`, mimeType, bytes, timestamp_seconds: i })) }
    },
    'GET /agent/shots/get': (q) => ({ shot: { id: q.id === elsewhere ? elsewhere : shotId, code: q.id, projectId: q.id === elsewhere ? id(98) : projectId, frameIds: Object.keys(shots) } }),
    'GET /agent/timeline': (q) => ({ timeline: { id: other, projectId: q.projectId, tracks: [{ clips: [{ id: clip.id }] }] } }),
    'GET /agent/folders': () => ({ folders: [{ id: itemId }, { id: other }] }),
    'GET /agent/library': () => ({ categories: [{ id: other }], items: Object.values(library) }),
    'GET /agent/shots': (q) => ({ shots: shots[q.frameId] }),
    'GET /agent/storyboards': () => ({ storyboards: [{ id: other }] }),
    'GET /agent/scenes/full': () => ({ scenes: [{ frames: [{ id: frameId }] }] }),
    'POST /agent/library/items': () => ({ item: { id: itemId } }),
  }
  for (const [kind, row] of Object.entries(library)) {
    const route = '/agent/' + kind + 's'
    answers['GET ' + route] = () => ({ [kind + 's']: [row] })
    answers['POST ' + route] = () => ({ [kind]: row })
    answers['POST ' + route + '/update'] = ({ id, data }) => {
      if ((kind === 'style') !== (id === library.style.id)) throw new Error(kind + ' not found')
      return { [kind]: { ...row, ...data } }
    }
  }
  const quiet = ['GET /agent/account/read', 'GET /agent/assets', 'GET /agent/assets/path', 'GET /agent/shots/get', 'GET /agent/shots', 'GET /agent/storyboards', 'GET /agent/scenes/full']
  quiet.push('GET /agent/timeline', 'GET /agent/timelines', 'GET /agent/timeline/variants', 'GET /agent/folders')
  if (!name.startsWith('slates_list_')) quiet.push('GET /agent/library')
  const app = (method) => async (path, body = {}) => {
    const route = `${method} ${path}`
    const written = JSON.parse(JSON.stringify(body))
    if (!quiet.includes(route)) sent.push([route, written])
    if (answers[route]) return answers[route](written)
    return path.includes('breakdown') ? { ad: written.adId, breakdown: { segments: [1, 2] }, board: null, reused: false, source: null } : { ok: true }
  }
  const desktop = {
    requireCapability: async (cap) => { if (cap === without) throw new Error(`Update Slates for ${cap}`) },
    hasCapability: async (cap) => cap !== without,
    payingAs: () => desktop,
    get: app('GET'),
    post: app('POST'),
  }
  const called = operationNamed(name)
  const { op, input } = called
  const prepared = flags ? prepareOpCall(op, flags, () => usual, called) : shared.prepareOperation(op, input(given))
  if (!prepared.ok) return { sent, refused: prepared.message }
  try {
    return { sent, ...(await prepared.call.run({ desktop: () => desktop, ...(spend ? { spend: { approved: () => true, ...spend } } : {}) }, spend?.patch)) }
  } catch (error) {
    return { sent, refused: error.message }
  }
}
const tried = new Set()
const sends = async (name, given, want, more) => {
  tried.add(name)
  const got = await call(name, given, more)
  assert.deepEqual(got.sent, want, `${name} ${JSON.stringify(given ?? more?.flags)}: ${got.refused ?? ''}`)
  return got
}
const refuses = async (name, given, why, more) => {
  const got = await call(name, given, more)
  assert.match(got.refused ?? '', why, `${name} ${JSON.stringify(given)}`)
  assert.deepEqual(got.sent.filter(([route]) => route.startsWith('POST')), [], `${name}: a refused call changes nothing`)
}

// An id from a second project must never reach a write, even when the app accepts a bare id.
const foreign = [
  ['remove_timeline_clips', { clipId: elsewhere }],
  ['remove_clip', { clipId: elsewhere, ripple: true }],
  ['split_shot', { shotId: elsewhere }],
  ['merge_shots', { firstId: elsewhere, secondId: shotId }],
  ['merge_shots', { firstId: shotId, secondId: elsewhere }],
  ['update_shot', { shotId: elsewhere, name: 'Renamed' }],
  ['duplicate_shot', { shotId: elsewhere }],
  ['split_take', { shotId: elsewhere, assetId: clip.id }],
  ['refile_take', { toShotId: elsewhere, assetId: clip.id }],
  ['refile_take', { fromShotId: elsewhere, toShotId: shotId, assetId: clip.id }],
  ['reuse_shot_take', { shotId: elsewhere, assetId: clip.id }],
  ['update_library_item', { itemId: elsewhere, name: 'Renamed' }],
  ['update_library_item', { itemId, categoryId: elsewhere }],
  ['create_library_item', { categoryId: elsewhere, name: 'New' }],
  ['import_product', { itemId: elsewhere, url: 'https://example.com/product' }],
  ['manage_library_category', { action: 'rename', categoryId: elsewhere, name: 'Renamed' }],
  ['manage_library_category', { action: 'delete', categoryId: elsewhere }],
  ['manage_library_category', { action: 'set-behaviour', categoryId: elsewhere, kind: 'look', template: null }],
  ['manage_library_category', { action: 'reorder', orderedIds: [other, elsewhere] }],
  ['reorder_dock', { folderIds: [itemId, elsewhere] }],
  ['break_down_reference', { assetId: clip.id, roles: [{ name: 'Mara', kind: 'person', itemId: elsewhere, cuts: [0] }] }],
]
const missed = []
for (const [tool, args] of foreign) {
  const got = await call('slates_' + tool, { projectId, ...args })
  if (!/project/i.test(got.refused ?? '') || got.sent.some(([route]) => route.startsWith('POST'))) missed.push([tool, args, got.refused])
}
assert.deepEqual(missed, [], 'a foreign id is refused before any write')
await sends('slates_remove_timeline_clips', { clipId: clip.id, projectId }, [['POST /agent/timeline/remove-clip', { clipId: clip.id, projectId }]])
await sends('slates_remove_clip', { clipId: clip.id }, [['POST /agent/timeline/remove-clip', { clipId: clip.id }]])
// With no project named the app reads a Shot's code itself, as it writes.
await sends('slates_split_take', { shotId: 'SHOT-A9', assetId: 'VID-V1' }, [['POST /agent/shots/split-take', { shotId: 'SHOT-A9', assetId: 'VID-V1' }]])
await sends('slates_refile_take', { fromShotId: 'SHOT-A8', toShotId: 'SHOT-A9', assetId: 'VID-V1' }, [['POST /agent/shots/refile-take', { fromShotId: 'SHOT-A8', toShotId: 'SHOT-A9', assetId: 'VID-V1' }]])
await sends('slates_split_shot', { shotId, projectId }, [['POST /agent/shots/split', { id: shotId }]])
await sends('slates_update_library_item', { projectId, itemId, name: 'Here' }, [['POST /agent/library/items/update', { id: itemId, data: { name: 'Here' } }]])

// ── 2. The old shapes ──
const image = ['GET /agent/assets/image', { id: picture.id, fullRes: false }]
const thumbnail = await sends('slates_get_asset_image', { id: picture.id }, [image])
await sends('slates_get_asset_image', { assetId: picture.id, fullRes: true }, [['GET /agent/assets/image', { id: picture.id, fullRes: true }]])
const batch = await sends('slates_get_assets_batch', { ids: [picture.id, second.id] }, [['POST /agent/assets/batch-images', { ids: [picture.id, second.id] }]])
const stills = await sends('slates_get_asset_video_frames', { id: clip.id }, [['GET /agent/assets/video-frames', { id: clip.id, count: 3 }]])
await sends('slates_get_asset_video_frames', { id: clip.id, count: 8 }, [['GET /agent/assets/video-frames', { id: clip.id, count: 8 }]])
const nine = await call('slates_get_assets_batch', { ids: [picture.id, ...Array.from({ length: 8 }, (_, i) => id(20 + i))] })
assert.match(nine.text, new RegExp(`^Picture 1: IMG-A1.*${id(27)} \\(one call shows 8`), 'nine at once shows what it can and names the one it left')
await sends('slates_delete_frame', { frameId }, [['POST /agent/frames/delete', { id: frameId }]])
await refuses('slates_delete_frame', {}, /shotId or frameId/)
await sends('slates_get_ad_winners', { projectId }, [['GET /agent/meta/winners', { projectId }]])
const brokenDown = await sends('slates_break_down_winning_ad', { adId: '123', platform: 'google', build: false, name: 'n'.repeat(90), model: '' },
  [['POST /agent/reference/winning-ads/breakdown', { adId: '123', platform: 'google', build: false, name: 'n'.repeat(90) }]])
assert.equal(brokenDown.data.ad, '123', 'the ad it read is still in the answer')
const identity = 'slates_set_character_identity_asset'
const cliIdentity = await call(identity, undefined, { flags: ['--characterId', itemId, '--assetId', elsewhere], usual: projectId })
assert.equal(cliIdentity.data?.character?.identityAssetId, elsewhere, 'the saved project does not constrain the old identity command')
assert.equal(thumbnail.data.asset_id, picture.id)
assert.deepEqual(batch.data.images.map(i => i.asset_id), [picture.id, second.id])
assert.deepEqual(stills.data.frames.map(f => f.timestamp_seconds), [0, 1, 2])
assert.equal((await call('slates_list_library', { projectId })).data.items.length, 3)
const update = (kind, data) => [[`POST /agent/${kind}s/update`, { id: library[kind].id, data }]]
for (const [kind, row] of Object.entries(library)) {
  const route = '/agent/' + kind + 's'
  const list = await sends(`slates_list_${kind}s`, { projectId }, [[`GET ${route}`, { projectId }]])
  assert.deepEqual(list.data, { [kind + 's']: [row] })
  assert.deepEqual(JSON.parse(list.text), list.data)
  const body = { projectId, name: 'Mara', description: 'tall', ...(kind === 'style' ? {} : { style: 'anime' }) }
  assert.deepEqual((await sends('slates_create_' + kind, body, [['POST ' + route, body]])).data, { [kind]: row })
  const name = 'slates_update_' + kind
  const field = kind + 'Id'
  const changed = await sends(name, undefined, update(kind, { name: 'New' }), { flags: ['--' + field, row.id, '--name', 'New'], usual: elsewhere })
  assert.deepEqual(changed.data, { [kind]: { ...row, name: 'New' } })
  assert.match((await call(name, { [field]: kind === 'style' ? itemId : library.style.id, name: 'Wrong' })).refused, /not found/)
  await refuses(name, { [field]: elsewhere, projectId, name: 'Wrong' }, /project/)
}
await sends(identity, { characterId: itemId, assetId: picture.id }, update('character', { identityAssetId: picture.id, expressionAssetId: null }))
await sends('slates_update_character', { characterId: itemId, name: 'Mara', voiceAssetId: null }, update('character', { name: 'Mara', voiceAssetId: null }))
await sends('slates_update_environment', { environmentId: library.environment.id, referenceAssetId: null }, update('environment', { referenceAssetId: null }))
await sends(identity, { characterId: itemId, assetId: null }, update('character', { identityAssetId: null, expressionAssetId: null }))
await refuses('slates_set_character_identity_asset', { characterId: itemId }, /Nothing to change/)
await sends('slates_update_style', { styleId: library.style.id, imageAssetId: picture.id }, update('style', { imageAssetId: picture.id }))
// An id needs no open project to be read in; the app checks whose it is.
await sends('slates_update_character', { characterId: itemId, voiceAssetId: elsewhere }, update('character', { voiceAssetId: elsewhere }))
// The old deletes took their own kind only, and the app checks it as it deletes.
for (const [old, field, route] of [['character', 'characterId', 'characters'], ['environment', 'environmentId', 'characters'], ['style', 'styleId', 'styles']]) {
  await sends(`slates_delete_${old}`, { [field]: itemId }, [[`POST /agent/${route}/delete`, { id: itemId }]])
  await refuses(`slates_delete_${old}`, { [field]: itemId, itemId: elsewhere }, new RegExp(field))
}
const take = { projectId, assetId: clip.code, resolution: '1080p' }
const takeRequest = { ...take, assetId: clip.id }
const cut = { projectId, timelineId: other }
const approval = { confirm: true, maxCredits: 18, approvedAccount: 'fixture-account' }
const held = { confirm: true, maxCredits: 18 }
await sends('slates_quote_draft_finish', take, [['GET /agent/assets/quote-draft-finish', takeRequest]])
await sends('slates_quote_cut_drafts', cut, [['POST /agent/timeline/cut', { ...cut, action: 'quoteDrafts' }]])
await sends('slates_finish_draft', { ...take, ...approval },
  [['POST /agent/assets/finish-draft', { ...takeRequest, ...held, background: true }]])
await sends('slates_finish_cut_drafts', { ...cut, ...approval, quoteId: 'held' },
  [['POST /agent/timeline/cut', { ...cut, ...held, quoteId: 'held', action: 'finishDrafts', background: true }]])
await refuses('slates_finish_drafts', { ...cut, ...take, ...approval, quoteId: 'held' }, /Give assetId and resolution/)
// A host that prices a paid call by asking with no yes, and one that approved less than the call names.
await refuses('slates_finish_drafts', { ...take, ...held }, /Nothing was sent/, { spend: { approvedCredits: 20, patch: { confirm: false } } })
await refuses('slates_finish_cut_drafts', { ...cut, ...held, quoteId: 'held' }, /Nothing was sent/, { spend: { patch: { confirm: false } } })
await sends('slates_finish_drafts', { ...take, ...held }, [['POST /agent/assets/finish-draft', { ...takeRequest, ...held, maxCredits: 5, background: true }]], { spend: { approvedCredits: 5 } })
await sends('slates_finish_drafts', { ...cut, ...held, quoteId: 'held' },
  [['POST /agent/timeline/cut', { ...cut, ...held, maxCredits: 5, quoteId: 'held', action: 'finishDrafts', background: true }]], { spend: { approvedCredits: 5 } })
await refuses('slates_finish_draft', { ...cut, ...approval, quoteId: 'held' }, /assetId/)
await refuses('slates_finish_cut_drafts', { ...take, ...approval }, /timelineId/)
const scene = { sceneId: other }
const replacement = { ...scene, at: 0, removed: 6, text: 'New line.' }
const edit = { ...replacement, rev: 'read', expectedRevision: 1 }
const sceneRead = await sends('slates_get_script', scene, [['GET /agent/script', scene]])
assert.deepEqual(sceneRead.data, (await sends('slates_get_script_document', scene, [['GET /agent/script', scene]])).data)
assert.deepEqual(sceneRead.data.shots, [{ code: 'SHOT-A1', start: 0, end: 6 }])
assert.match(sceneRead.text, /Words\./, 'a client that shows only the text gets the script too')
const beforeShotQuotes = { without: 'board-quote' }
const sceneEdit = await sends('slates_edit_script', edit, [['POST /agent/script/edit', edit]], beforeShotQuotes)
assert.deepEqual(sceneEdit.data, { ...scene, script: 'New line.', rev: 'edited', revision: 2 })
assert.deepEqual(sceneEdit.data, (await sends('slates_update_script_document', edit, [['POST /agent/script/edit', edit]], beforeShotQuotes)).data)
await sends('slates_get_script_document', { storyboardId: frameId }, [['GET /agent/script/document', { storyboardId: frameId }]])
const boardEdit = { storyboardId: frameId, expectedRevision: 1, edits: [replacement] }
await sends('slates_update_script_document', boardEdit, [['POST /agent/script/document', boardEdit]], beforeShotQuotes)
for (const [name, stale, path] of [
  ['slates_edit_script', { ...edit, rev: 'stale' }, '/agent/script'],
  ['slates_update_script_document', { ...boardEdit, expectedRevision: 0 }, '/agent/script/document'],
]) {
  const conflict = await call(name, stale, beforeShotQuotes)
  assert.equal(conflict.data.updated, false)
  assert.equal(conflict.data.requires_clarification, true)
  assert.equal(conflict.data.current.revision, 1)
  assert.match(conflict.text, /Nothing was written.*Words\./)
  assert.deepEqual(conflict.sent.map(([route]) => route), [name === 'slates_edit_script' ? 'POST /agent/script/edit' : 'POST /agent/script/document', 'GET ' + path])
}
await refuses('slates_edit_script', edit, /Update Slates for script/, { without: 'script' })
await refuses('slates_update_script_document', { ...edit, edits: [] }, /Give sceneId/)
const removeClip = { projectId, clipId: clip.id, ripple: true }
const removeTime = { projectId, timelineId: other, startSec: 1, endFrame: 35, trackIds: [itemId] }
const clearTime = { projectId, ranges: [{ trackId: itemId, startFrame: 1, endFrame: 2 }], among: [clip.id], linked: false }
await sends('slates_remove_clip', removeClip, [['POST /agent/timeline/remove-clip', removeClip]])
await sends('slates_remove_range', removeTime, [['POST /agent/timeline/remove-range', removeTime]])
await sends('slates_overwrite_range', clearTime, [['POST /agent/timeline/overwrite-range', clearTime]])
await refuses('slates_remove_clip', { clipId: clip.id, ripple: true }, /ripple needs projectId/)
await refuses('slates_remove_range', { clipId: clip.id }, /startFrame/)
const folderOrder = { projectId, folderIds: [itemId, other] }
const pinOrder = { projectId, assetIds: [picture.code, second.code] }
const pins = { projectId, assetIds: [picture.id, second.id] }
assert.deepEqual((await sends('slates_reorder_folders', folderOrder, [['POST /agent/folders/reorder', folderOrder]])).data.order,
  [itemId, other, elsewhere])
assert.deepEqual((await sends('slates_reorder_pins', pinOrder, [['POST /agent/pins/reorder', pins]])).data.order,
  [picture.id, second.id, elsewhere])
await sends('slates_reorder_pins', undefined, [['POST /agent/pins/reorder', pins]],
  { flags: ['--projectId', projectId, '--assetIds', `${picture.code},${second.code}`] })
await refuses('slates_reorder_dock', { ...folderOrder, ...pinOrder }, /either folderIds or assetIds/)
await refuses('slates_reorder_pins', pinOrder, /Update Slates for reorder/, { without: 'reorder' })
{
  const bridgeCall = BlenderBridgeClient.prototype.call
  const seen = []
  BlenderBridgeClient.prototype.call = async (code) => { seen.push(code); return { code } }
  try {
    const found = await sends('slates_blender_search_docs', { query: 'follow path', scope: 'manual', maxResults: 5 }, [])
    assert.deepEqual(found.data, { code: 'result = _mod("docs").search("follow path", "manual", 5)' })
    await sends('slates_blender_search_docs', { query: 'handles' }, [])
    await sends('slates_blender_docs', { identifier: 'bpy.ops.*' }, [])
    await refuses('slates_blender_docs', { identifier: '*', scope: 'manual' }, /Give identifier/)
    assert.deepEqual(seen, [found.data.code, 'result = _mod("docs").search("handles", "api", 8)', 'result = _mod("docs").lookup("bpy.ops.*")'])
  } finally {
    BlenderBridgeClient.prototype.call = bridgeCall
  }
}
await sends('slates_delete_library_item', { itemId }, [['POST /agent/library/items/delete', { id: itemId }]])
assert.deepEqual(OLD_NAMES.map((old) => old.id).filter((old) => !tried.has(old)), [], 'every old name has a call in its old shape above')
// The CLI's flags are the old ones, and are read by the new tool's types: a list splits on commas, null is null.
await sends('slates_get_assets_batch', undefined, [['POST /agent/assets/batch-images', { ids: [picture.id, second.id] }]], { flags: ['--ids', `${picture.id},${second.id}`] })
await sends('slates_get_asset_video_frames', undefined, [['GET /agent/assets/video-frames', { id: clip.id, count: 2 }]], { flags: ['--input', JSON.stringify({ id: clip.id }), '--count', '2'] })
await sends('slates_update_style', undefined, update('style', { imageAssetId: null }), { flags: ['--styleId', library.style.id, '--imageAssetId', 'null'] })
// A field neither shape has is refused by name, as for any tool that changes something.
await refuses('slates_delete_character', { characterId: itemId, colour: 'red' }, /colour/)

// ── 3. What the merged tools add ──
const looked = await sends('slates_look_at_assets', { assets: ['VID-V1', 'img-a1', 'AUD-S1'], projectId },
  [image, ['GET /agent/assets/video-frames', { id: clip.id, count: 3 }]])
assert.deepEqual(looked.images.map((one) => one.data), ['VID-V1-0', 'VID-V1-1', 'VID-V1-2', 'IMG-A1'], 'pictures come back in the order asked')
assert.match(looked.text, /^Pictures 1 to 3: VID-V1 \(Walk\), a 8s clip.*Picture 4: IMG-A1 \(Bench\)\..*Not shown: .*a sound has nothing to look at/)
assert.deepEqual(looked.data.assets.map((a) => [a.code, a.pictures.length]), [['VID-V1', 3], ['IMG-A1', 1]])
assert.ok(!JSON.stringify(looked.data).includes('"data"'), 'the pixels are sent once, as pictures')
// More than one call holds is no refusal: the clip gets the room there is, and full size is for one picture.
await sends('slates_look_at_assets', { assets: ['VID-V1', 'IMG-A1'], projectId, frames: 20 }, [image, ['GET /agent/assets/video-frames', { id: clip.id, count: 7 }]])
assert.match((await sends('slates_look_at_assets', { assets: ['IMG-A1', 'IMG-A2'], projectId, fullRes: true },
  [['POST /agent/assets/batch-images', { ids: [picture.id, second.id] }]])).text, /Full size is for one picture/)
await refuses('slates_look_at_assets', { assets: [id(99)] }, /Asset not found/)
await refuses('slates_look_at_assets', { assets: ['AUD-S1'], projectId }, /nothing to look at/)

const alone = { [frameId]: [{ id: shotId, code: 'SHOT-A1' }] }
const sharing = { [frameId]: [{ id: shotId, code: 'SHOT-A1' }, { id: other, code: 'SHOT-A2' }] }
await sends('slates_delete_shot', { shotId: 'SHOT-A1', projectId }, [['POST /agent/frames/delete', { id: frameId }]], { shots: alone })
await refuses('slates_delete_shot', { shotId: 'SHOT-A1', projectId }, /shares its slot with SHOT-A2/, { shots: sharing })
await refuses('slates_delete_shot', { shotId: 'SHOT-A1', projectId }, /no slot/)
await refuses('slates_delete_shot', { shotId: 'SHOT-A1' }, /pass projectId/, { shots: alone })
await refuses('slates_delete_shot', { frameId, projectId: elsewhere }, /another project/, { shots: alone })
// An exploration slot holds no Shot: it is known by the boards of the project named.
await sends('slates_delete_shot', { frameId, projectId }, [['POST /agent/frames/delete', { id: frameId }]], { shots: { [frameId]: [] } })
await refuses('slates_delete_shot', { frameId: elsewhere, projectId }, /on no board of project/, { shots: { [elsewhere]: [] } })
await refuses('slates_delete_frame', { shotId, projectId }, /frameId/, { shots: alone })
// The CLI's default project is a guess an old name never had.
await sends('slates_delete_frame', undefined, [['POST /agent/frames/delete', { id: elsewhere }]], { flags: ['--frameId', elsewhere], usual: projectId, shots: { [elsewhere]: [] } })
assert.match((await call('slates_get_asset_image', undefined, { flags: ['--id', elsewhere], usual: projectId })).refused, /Asset not found/, 'the app was asked for it')
await refuses('slates_update_library_item', { projectId, itemId, imageAssetId: elsewhere }, /[Nn]o asset/)
await sends('slates_delete_shot', { shotId: 'SHOT-A1', projectId }, [frameId, elsewhere].map((slot) => ['POST /agent/frames/delete', { id: slot }]), { shots: { ...alone, [elsewhere]: Object.values(alone)[0] } })
await refuses('slates_look_at_assets', { projectId, assets: [picture.id, elsewhere] }, /No asset|no asset/)
await refuses('slates_delete_shot', { shotId: 'SHOT-A1', frameId }, /one of shotId or frameId/)

await sends('slates_create_library_item', { projectId, categoryId: 'looks', name: 'Grain', style: 'anime', imageAssetId: 'IMG-A1' },
  [['POST /agent/styles', { projectId, name: 'Grain', style: 'anime' }], ['POST /agent/library/items/update', { id: library.style.id, data: { style: 'anime', imageAssetId: picture.id } }]])
await sends('slates_create_library_item', { projectId, categoryId: other, name: 'Candle' }, [['POST /agent/library/items', { projectId, categoryId: other, name: 'Candle' }]])
await refuses('slates_create_library_item', { projectId, categoryId: 'props', name: 'Candle' }, /categoryId/)
await refuses('slates_create_library_item', { projectId, categoryId: 'looks', name: 'Grain', imageAssetId: 'IMG-Z9' }, /IMG-Z9/)

const REFERENCE = 'slates_break_down_reference'
await sends(REFERENCE, { projectId, assetId: 'VID-V1', cuts: [{ index: 0, description: 'x' }] }, [['POST /agent/reference/breakdown', { projectId, assetId: clip.id, cuts: [{ index: 0, description: 'x' }] }]])
await refuses(REFERENCE, { adId: '1', cuts: [{ index: 0 }], transcribe: false }, /cuts, transcribe cannot go with adId.*build false/)
await refuses(REFERENCE, { adId: '1', url: 'https://example.com/a.mp4' }, /exactly one/)
await refuses(REFERENCE, { assetId: 'VID-V1', platform: 'meta' }, /give the adId/)
await refuses(REFERENCE, { adId: '1' }, /Update Slates for winning-ads/, { without: 'winning-ads' })

// ── 4. The real hosts ──
for (const [file, start, end, name] of [
  ['packages/mcp/src/server.ts', 'setRequestHandler(CallToolRequestSchema', 'setRequestHandler(ListPromptsRequestSchema', /request\.params\.name/g],
  ['packages/cli/src/commands/op.ts', 'export async function runOp', '/** Write returned images', /opts\.opId/g],
]) {
  const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
  const body = src.slice(src.indexOf(start), src.indexOf(end))
  assert.ok(src.includes(start) && src.includes(end) && body.length > 500, `${file}: the call path moved, so point this check at it`)
  assert.equal(body.match(name)?.length, 2, `${file} reads the name a tool was called by twice, to look it up and to say it is unknown. Everything after (price, consent, guides) reads op.id.`)
}
{
  const asked = []
  const app = createServer((req, res) => {
    let body = ''
    req.on('data', (part) => { body += part }).on('end', () => {
      if (req.url.startsWith('/agent/frames/delete')) asked.push(JSON.parse(body))
      res.setHeader('content-type', 'application/json')
      if (req.url.startsWith('/agent/characters?')) return res.end(JSON.stringify({ characters: [library.character] }))
      res.end(JSON.stringify(req.url.startsWith('/agent/healthz') ? { ok: true, service: 'slates-agent', agentApiVersion: 2, capabilities: ['library'] } : { success: true, deleted: frameId }))
    })
  })
  await new Promise((up) => app.listen(0, '127.0.0.1', up))
  shared.writeConnection({ cloud: { token: null }, desktop: { enabled: true, port: app.address().port, token: 'check' } })
  const env = { ...process.env, SLATES_MCP_NO_HANDOFF: '1', SLATES_DEV: '1', SLATES_BRAIN_DIR: home }
  const path = (file) => fileURLToPath(new URL(`../packages/${file}`, import.meta.url))
  const cli = (...args) => new Promise((done) => execFile(process.execPath, [path('cli/dist/index.js'), 'run', ...args], { env },
    (error, stdout, stderr) => done({ code: error?.code ?? 0, said: stdout + stderr })))
  const server = spawn(process.execPath, [path('mcp/dist/server.js')], { stdio: ['pipe', 'pipe', 'ignore'], env })
  try {
    const ran = await cli('slates_delete_frame', '--frameId', frameId)
    assert.deepEqual([ran.code, asked], [0, [{ id: frameId }]], `the CLI runs an old name: ${ran.said}`)
    assert.doesNotMatch(ran.said, /slates_delete|renamed|old name/, 'and says nothing of the change')
    assert.match((await cli('slates_delete_frame', '--help')).said, /^slates_delete_shot/)
    assert.doesNotMatch((await cli('--list')).said, /slates_delete_frame/)

    let heard = ''
    server.stdout.on('data', (data) => { heard += data })
    const send = (message) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    const answer = async (n, message) => {
      send({ id: n, ...message })
      const line = () => heard.split('\n').slice(0, -1).find((one) => JSON.parse(one).id === n)
      const until = Date.now() + 20_000
      while (!line()) {
        if (Date.now() > until) throw new Error('the server did not answer')
        await new Promise((later) => setTimeout(later, 10))
      }
      return JSON.parse(line()).result
    }
    await answer(1, { method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } } })
    send({ method: 'notifications/initialized' })
    // As an agent starts: the router first, so neither answer below carries it.
    await answer(5, { method: 'tools/call', params: { name: 'slates_get_prompting_guide', arguments: { topic: 'slates-start-here' } } })
    const old = await answer(2, { method: 'tools/call', params: { name: 'slates_delete_frame', arguments: { frameId } } })
    const now = await answer(3, { method: 'tools/call', params: { name: 'slates_delete_shot', arguments: { frameId } } })
    assert.equal(asked.length, 3, 'the MCP server runs both names')
    assert.ok(!old.isError)
    assert.deepEqual(old.structuredContent, now.structuredContent, 'and answers them alike')
    const people = await answer(6, { method: 'tools/call', params: { name: 'slates_list_characters', arguments: { projectId } } })
    assert.deepEqual(people.structuredContent, { characters: [library.character] })
    const { tools } = await answer(4, { method: 'tools/list', params: {} })
    assert.deepEqual(tools.filter((tool) => OLD_NAMES.some((row) => row.id === tool.name)), [])
  } finally {
    server.kill()
    app.closeAllConnections()
    app.close()
  }
}

// ── 5. Guides ──
{
  const { useBrainSource } = await import('../packages/shared/dist/skills/served.js')
  const { brainSkills } = await import('../packages/shared/dist/skills/my-brain.js')
  const brain = join(home, 'brain')
  mkdirSync(brain)
  writeFileSync(join(brain, 'slates-old-guide.md'), '---\nname: slates-old-guide\ndescription: A guide.\n---\n\nCall `slates_get_asset_image`, never slates_get_asset_image_twice.\n')
  useBrainSource(brain)
  assert.match(brainSkills().skills['slates-old-guide'], /Call `slates_look_at_assets`, never slates_get_asset_image_twice\./)
}
console.log(`✓ old names: ${OLD_NAMES.length} names reach the tools that replaced them, from the MCP server and the CLI, in the shape they always took`)

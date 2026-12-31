// No tool drops a field it does not have without a word, at any depth of its input. One that spends, changes, uploads or
// deletes refuses the call. A free read (`readOnlyHint`, the marking every tool already carries) runs without the field
// and names it in its answer, so an older app or a saved agent call keeps working.
//
// It walks every op's own schema, so a tool added tomorrow is covered: for each object it calls closed, it builds the
// call that reaches it, adds a field nobody has, and asks for an answer that names it. A tool closed on paper and open
// at the parse (the bug of 2026-12-24) goes red here. Then every tool is sent a call that is right but for one extra
// field: a read must take it, and no other tool may.
//
// The list an agent loads leaves out two lines the parse holds without them, `additionalProperties: false` and
// `minLength: 1` (`toolDefinition`). So this reads both from the schema itself, sends an empty text to every place that
// wants one, proves the list lacks those lines and nothing else (two long fields are listed by their own fields' names,
// and slates_get_timeline's `lists` sends each whole), and makes the misspelt call for real through the MCP
// server and the CLI. Slate's agent-loop-guards-check makes it through the Director's own loop.
//
// `--self-test` proves it: the same walk over the ops parsed the old way must fail.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { zodToJsonSchema } from 'zod-to-json-schema'
import { mcpFixture } from './ad-variant-export-check.mjs'

const shared = await import(new URL('../packages/shared/dist/index.js', import.meta.url))
const { ALL_OPERATIONS, parseOperationInput, runOperation, toolDefinition } = shared

const STRANGER = 'fieldNobodyHas'
const freeRead = (op) => op.annotations.readOnlyHint && !op.billable

/** An op's own schema written out whole, before `toolDefinition` leaves anything out. */
const wholeSchema = (op) => zodToJsonSchema(op.input, { $refStrategy: 'none' })

/** The fields of an object schema that can hold one value only: what tells a union's shapes apart. */
const fixedFields = (schema) => Object.fromEntries(Object.entries(schema.properties ?? {}).flatMap(([key, field]) => (field.const !== undefined ? [[key, field.const]] : [])))

/** Every object the schema calls closed and every text that may not be empty, as its place and the smallest input that is wrong there. */
function* wrongCalls(schema, place = [], wrap = (inner) => inner) {
  if (!schema || typeof schema !== 'object') return
  if (schema.type === 'object') {
    const fixed = fixedFields(schema)
    if (schema.additionalProperties === false) yield { place: place.join('.'), input: wrap({ ...fixed, [STRANGER]: 1 }) }
    for (const [key, child] of Object.entries(schema.properties ?? {})) yield* wrongCalls(child, [...place, key], (inner) => wrap({ ...fixed, [key]: inner }))
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      // A record's own key may be checked, so a legal one is used where the schema names them.
      const key = schema.propertyNames?.enum?.[0] ?? 'k'
      yield* wrongCalls(schema.additionalProperties, [...place, key], (inner) => wrap({ [key]: inner }))
    }
  }
  if (schema.type === 'string' && schema.minLength === 1) yield { place: place.join('.'), input: wrap(''), empty: true }
  if (schema.items && !Array.isArray(schema.items)) yield* wrongCalls(schema.items, [...place, 0], (inner) => wrap([inner]))
  for (const [i, child] of (Array.isArray(schema.items) ? schema.items : []).entries()) yield* wrongCalls(child, [...place, i], (inner) => wrap([...Array(i).fill(null), inner]))
  for (const shape of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) yield* wrongCalls(shape, place, wrap)
}

/** Tools and places that take the stranger without a word. */
function takenSilently(parse) {
  const open = []
  let places = 0, texts = 0
  for (const op of ALL_OPERATIONS) {
    const calls = [...wrongCalls(wholeSchema(op))]
    assert.ok(calls.some(({ place, empty }) => place === '' && !empty), `${op.id}: its schema takes any field at the top. Make it a plain z.object.`)
    for (const { place, input, empty } of calls) {
      const answer = parse(op, input)
      if (empty) {
        texts++
        if (answer.ok || !answer.message.split('\n').some((line) => line.startsWith(`${place}: `))) open.push(`${op.id} at ${place}, an empty text: ${answer.message ?? 'taken'}`)
        continue
      }
      places++
      const named = answer.ok ? (freeRead(op) ? answer.ignored : undefined) : answer.message
      if (!named?.includes(STRANGER)) open.push(`${op.id}${place && ` at ${place}`}`)
    }
  }
  return { open, places, texts }
}

if (process.argv.includes('--self-test')) {
  const before = takenSilently((op, raw) => {
    const parsed = op.input.safeParse(raw)
    return parsed.success ? { ok: true } : { ok: false, message: JSON.stringify(parsed.error.issues) }
  })
  assert.ok(before.open.length > 100, `self-test: the plain parse must be caught dropping fields, found ${before.open.length}`)
}

const { open, places, texts } = takenSilently(parseOperationInput)
assert.deepEqual(open, [], `These take an unknown field or an empty text without a word:\n  ${open.join('\n  ')}`)

/** The smallest value a schema takes. */
function sample(schema) {
  if (schema.const !== undefined) return schema.const
  if (schema.enum) return schema.enum[0]
  const shapes = schema.anyOf ?? schema.oneOf
  if (shapes) return sample(shapes[0])
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type
  if (type === 'object') return Object.fromEntries((schema.required ?? []).map((key) => [key, sample(schema.properties[key])]))
  if (type === 'array') return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items ?? {}))
  if (type === 'number' || type === 'integer') return schema.minimum ?? (schema.exclusiveMinimum !== undefined ? schema.exclusiveMinimum + 1 : 1)
  if (type === 'boolean') return true
  return schema.format === 'uuid' ? '8652884a-16ac-4531-b1f0-3d5ec5ea2b52' : 'x'.repeat(Math.max(1, schema.minLength ?? 1))
}

/** What a tool with a rule of its own needs beside its required fields. */
const RULED = {
  slates_blender_docs: { identifier: 'bpy.types.Camera' },
  slates_reorder_dock: { folderIds: ['8652884a-16ac-4531-b1f0-3d5ec5ea2b52'] },
  slates_get_script_document: { storyboardId: '8652884a-16ac-4531-b1f0-3d5ec5ea2b52' },
  slates_update_script_document: { storyboardId: '8652884a-16ac-4531-b1f0-3d5ec5ea2b52', expectedRevision: 0, edits: [] },
  slates_quote_drafts: { assetId: 'VID-V1', resolution: '1080p' },
  slates_finish_drafts: { assetId: 'VID-V1', resolution: '1080p' },
  slates_remove_timeline_clips: { clipId: '8652884a-16ac-4531-b1f0-3d5ec5ea2b52' },
  slates_read_colour: { sec: 1 },
  slates_get_auto_duck: { clipId: '8652884a-16ac-4531-b1f0-3d5ec5ea2b52' },
  slates_search_spoken: { query: 'boat' },
  slates_get_product_page: { url: 'https://example.com/lamp' },
}
const reads = [], rest = [], unproven = []
for (const op of ALL_OPERATIONS) {
  const right = { ...sample(wholeSchema(op)), ...RULED[op.id] }
  const plain = parseOperationInput(op, right)
  if (!plain.ok) { unproven.push(op.id); continue }
  assert.equal(plain.ignored, undefined, `${op.id} says it ignored a field nobody sent`)
  const extra = parseOperationInput(op, { ...right, [STRANGER]: 1 })
  if (!freeRead(op)) {
    assert.ok(!extra.ok && extra.message.includes(STRANGER), `${op.id} can spend or change something and took an unknown field`)
    rest.push(op.id)
    continue
  }
  assert.ok(extra.ok && extra.ignored.includes(STRANGER), `${op.id} only reads, and refused a harmless extra field: ${extra.message}`)
  assert.deepEqual(extra.input, plain.input, `${op.id} runs on what is left`)
  reads.push(op.id)
}
const readsUnproven = unproven.filter((id) => freeRead(ALL_OPERATIONS.find((op) => op.id === id)))
assert.deepEqual(readsUnproven, [], `No valid call could be built for these reads. Add what each needs to RULED: ${readsUnproven.join(', ')}`)

// Through the one path every host takes: the read answers and names the field, inside its JSON where the answer is JSON.
{
  const op = { id: 'slates_get_thing', annotations: { readOnlyHint: true }, input: ALL_OPERATIONS.find((o) => o.id === 'slates_get_project').input }
  const id = '8652884a-16ac-4531-b1f0-3d5ec5ea2b52'
  const read = (answer) => runOperation({ ...op, run: async () => answer }, { id, projectName: 'Beach' }, {})
  const json = await read({ text: '{"name":"Beach"}', data: { name: 'Beach' } })
  assert.match(JSON.parse(json.text).ignored_fields, /no `projectName` field/)
  assert.deepEqual(json.data, JSON.parse(json.text), 'a client that reads only the data is told too')
  assert.match((await read({ text: 'Beach, 3 pictures.', data: { name: 'Beach' } })).text, /^Beach, 3 pictures\.\n.*no `projectName` field/)
  assert.match((await read({ text: '[]', data: [] })).text, /no `projectName` field/)
  const changing = await runOperation({ ...op, id: 'slates_update_thing', annotations: { readOnlyHint: false }, run: async () => assert.fail('it ran') }, { id, projectName: 'Beach' }, {})
  assert.ok(changing.invalid && /no `projectName` field/.test(changing.text))
  const paid = await runOperation({ ...op, billable: true, run: async () => assert.fail('it ran') }, { id, projectName: 'Beach' }, {})
  assert.ok(paid.invalid, 'a read marked billable is refused: it can spend')
}

// The night it was found: a picture call with the video tool's field name, and the answer that sends it right.
const opOf = (id) => ALL_OPERATIONS.find((op) => op.id === id)
const PROJECT = '8652884a-16ac-4531-b1f0-3d5ec5ea2b52'
const image = { projectId: PROJECT, prompt: 'a lamp', aspectRatio: '16:9' }
const refused = (id, input) => {
  const parsed = parseOperationInput(opOf(id), input)
  assert.equal(parsed.ok, false, `${id} took ${JSON.stringify(input)}`)
  return parsed.message
}
assert.match(refused('slates_generate_image', { ...image, ingredientAssetIds: ['IMG-A1'] }), /slates_generate_image[^]*no `ingredientAssetIds` field\. Did you mean `referenceAssetIds` \(Project assets as references/)
assert.match(refused('slates_generate_video', { projectId: PROJECT, prompt: 'x', resolution: '720p' }), /Did you mean `videoResolution`/)
assert.match(refused('slates_generate_image', { ...image, seed: 4 }), /no `seed` field\. It takes: prompt, /, 'with nothing like it, the fields it does take')
assert.doesNotMatch(refused('slates_get_project_directory', { id: 'my-film', projectId: PROJECT }), /Did you mean/, 'a read that is wrong in another way is refused, naming both')
// The names a model reaches for first, and the field each one means: a start picture sent to the ending field makes the wrong clip.
const video = { projectId: PROJECT, prompt: 'x', model: 'seedance-2.5' }
for (const [id, input, wrong, right] of [
  ...['startFrameAssetId', 'startImageAssetId', 'openingFrameAssetId'].map((name) => ['slates_generate_video', video, name, ['firstFrameAssetId']]),
  ['slates_generate_video', video, 'endFrameAssetId', ['lastFrameAssetId']],
  ...['referenceAssetIds', 'referenceImageAssetIds', 'imageAssetIds', 'subjectAssetIds', 'images'].map((name) => ['slates_generate_video', video, name, ['ingredientAssetIds']]),
  ['slates_generate_image', image, 'images', ['referenceAssetIds']],
  ['slates_edit_video', { projectId: PROJECT, prompt: 'x' }, 'referenceAssetIds', ['characterAssetIds', 'styleAssetIds']],
]) {
  const said = refused(id, { ...input, [wrong]: wrong.endsWith('Id') ? 'IMG-A1' : ['IMG-A1'] })
  const hinted = right.filter((name) => said.includes(`\`${name}\``))
  assert.ok(said.includes(`Did you mean \`${right[0]}\``) && hinted.length === right.length, `${id}: \`${wrong}\` points at ${right.join(' or ')}: ${said}`)
}
assert.match(refused('slates_create_shot', { projectId: PROJECT, duration: 5 }), /`duration` field here: it goes inside `params`, as `params\.duration`/)
assert.match(refused('slates_previs_patch', { previsId: 'PRV-1', name: 'x', upsertShots: [] }), /`upsertShots` field here: it goes inside `patch`, as `patch\.upsertShots`/)
const readOne = parseOperationInput(opOf('slates_get_project_directory'), { id: PROJECT, projectId: PROJECT })
assert.ok(readOne.ok && /no `projectId` field/.test(readOne.ignored) && !/Did you mean `id`/.test(readOne.ignored), 'a field already given is never the hint')
assert.match(parseOperationInput(opOf('slates_estimate_generation_cost'), { model: 'seedance-2.5', duration: 5, projectId: PROJECT }).ignored, /no `projectId` field/)
assert.deepEqual(parseOperationInput(opOf('slates_update_frame'), { frameId: PROJECT, notes: 'x', projectId: PROJECT }), { ok: true, input: { frameId: PROJECT, notes: 'x' } }, 'a project beside the id of the thing itself is spare')
assert.match(refused('slates_merge_scene', { sceneId: PROJECT, projectId: PROJECT }), /projectId/, 'joining scenes takes one away, so a project beside it is a sign to stop')
for (const id of ['slates_delete_storyboard', 'slates_delete_scene']) assert.match(refused(id, { [id === 'slates_delete_scene' ? 'sceneId' : 'storyboardId']: PROJECT, projectId: PROJECT }), /no `projectId` field/, 'but never where the thing is deleted')
assert.match(refused('slates_create_project', { name: 'x', projectId: PROJECT }), /no `projectId` field/, 'alone, it is a call that meant something else')
assert.match(refused('slates_move_assets_to_project', { assetIds: ['IMG-A1'], targetProjectId: PROJECT, projectId: PROJECT }), /no `projectId` field/, 'and beside another project it is a question')
assert.ok(parseOperationInput(opOf('slates_generate_image'), { ...image, referenceAssetIds: ['IMG-A1'] }).ok, 'the right name still goes through')
// A refused call says so for every wrong field at once, and a stringified number beside one is not a second complaint.
const two = refused('slates_generate_video', { projectId: PROJECT, prompt: 'x', duration: '5', images: [], seed: 1 })
assert.ok(/`images`/.test(two) && /`seed`/.test(two) && !/duration:/.test(two), two)

// What an agent is sent: each schema whole but for the two lines the parse holds alone. `true` stays: it says a row may have any field.
// `effects` and `grade` have one home, which must send every word and every range of them; a tool lists their fields by name and type.
const HOMED = { 'slates_update_clip.properties.grade': 'grade', 'slates_update_clip.properties.effects': 'effects', 'slates_update_timeline_track.properties.effects': 'effects',
  'slates_update_timeline_settings.properties.effects': 'effects', 'slates_update_timeline_settings.properties.returns.anyOf.0.items.properties.effects': 'effects' }
const homes = await opOf('slates_get_timeline').run({ projectId: PROJECT, lists: ['effects', 'grade'] }, { desktop: () => assert.fail('how to write a field needs no app') }).then(({ data }) => data)
const homed = new Set()
/** A nullable field as it is without the null: the home sends the field, not that it may be cleared. */
const present = (field) => { const { description: _, ...shape } = field.anyOf?.length === 2 && field.anyOf[1].type === 'null' ? field.anyOf[0] : field; return shape.type?.includes?.('null') ? { ...shape, type: shape.type[0] } : shape }
/** A list whose things are written as the field beside it, which sends every word of them. */
const AS_BESIDE = { also: 'cover' }
const UNSENT = [['additionalProperties', false], ['minLength', 1]]
const missing = []
/** Notes every line of `whole` that `listed` lacks, or has otherwise. */
function compare(whole, listed, id, place = '') {
  const home = HOMED[id + place]
  if (home) {
    homed.add(id + place)
    compare(present(whole), present(homes[home]), `the ${home} list`)
    const [all, some] = [present(whole), present(listed)].map((field) => field.items ?? field)
    assert.deepEqual([Object.keys(some.properties), some.required], [Object.keys(all.properties), all.required], `${id}${place} lists every field by name`)
    assert.match(listed.description, place.includes('returns') ? /same list as effects above/ : new RegExp(`lists: \\['${home}'\\]`), `${id}${place} says where to read it`)
    for (const [name, field] of Object.entries(some.properties)) {
      const own = present(all.properties[name])
      if (own.enum) assert.deepEqual(field.enum?.filter((choice) => choice !== null), own.enum.filter((choice) => choice !== null), `${id}${place}.${name} lists every choice`)
      if (own.type === 'array') assert.ok(field.items?.type, `${id}${place}.${name} says what it holds: an API refuses a list that does not`)
    }
    return
  }
  if (!whole || typeof whole !== 'object') return void (whole !== listed && missing.push(`${id}${place}`))
  const twin = AS_BESIDE[place.split('.').at(-1)]
  if (twin && /\.hide\./.test(place)) {
    assert.deepEqual(present(listed).items, { type: 'object' }, `${id}${place} is a plain list`)
    assert.match(listed.description, new RegExp(`each like ${twin}\\b`), `${id}${place} says where its things are described`)
    return
  }
  for (const key of new Set([...Object.keys(whole), ...Object.keys(listed ?? {})])) {
    if (!UNSENT.some(([name, value]) => name === key && whole[key] === value)) compare(whole[key], listed?.[key], id, `${place}.${key}`)
    else if (listed && key in listed) missing.push(`${id}${place}.${key} is sent, and the parse holds it alone`)
  }
}
for (const op of ALL_OPERATIONS) {
  const { $schema: _, ...whole } = wholeSchema(op)
  // A tuple is written `items: [...]` here and `prefixItems` in the list, which hosts need.
  compare(JSON.parse(JSON.stringify(whole), (key, value) => {
    if (!Array.isArray(value?.items)) return value
    const { items, additionalItems, ...rest } = value
    return { ...rest, prefixItems: items, ...(additionalItems === undefined ? {} : { items: additionalItems }) }
  }), toolDefinition(op).inputSchema, op.id)
}
assert.deepEqual([...homed].sort(), Object.keys(HOMED).sort(), 'every field with a home was found')
assert.deepEqual(missing.slice(0, 10), [], 'the listed schema is the tool’s own, less the two lines')

// A list or an object sent as text is read as what it says, one inside the other too; what could mean several things is refused.
{
  const op = ALL_OPERATIONS.find(({ id }) => id === 'slates_update_shot'), call = (refs) => parseOperationInput(op, { shotId: 'SHOT-A', projectId: PROJECT, refs })
  for (const refs of [{ reference: 'IMG-A8' }, '{"reference":["IMG-A8"]}', '{"reference":"IMG-A8"}', { reference: '["IMG-A8"]' }]) {
    assert.deepEqual(call(refs).input?.refs, { reference: ['IMG-A8'] }, JSON.stringify(refs))
  }
  for (const refs of [{ reference: 'IMG-A8, IMG-A9' }, { reference: 'the car; the man' }, { reference: 'the car and the man' }, { reference: '' }, { reference: '["IMG-A8"' }, 'IMG-A8', '{"image":["IMG-A8"]}']) assert.equal(call(refs).ok, false, JSON.stringify(refs))
  assert.match(call(['IMG-A8']).message, /refs: Expected object, received array\. It is an object of: reference, subject, /)
}

// The same misspelt calls, made for real by the MCP server and the CLI: at the top, deep inside, and on a free read.
const wrong = [
  ['slates_generate_image', { ...image, ingredientAssetIds: ['IMG-A1'] }, /no `ingredientAssetIds` field\. Did you mean `referenceAssetIds`/],
  ['slates_mask_subject', { projectId: PROJECT, action: 'refine', maskId: 'm', addStrokes: [{ frame: 1, mode: 'paint', path: [[0, 0]] }] }, /addStrokes\.0\.mode: .*add.*remove/s],
  ['slates_update_clip', { projectId: PROJECT, clipId: PROJECT, panel: { hide: { also: ['m'] } } }, /panel\.hide\.also\.0/s],
  ['slates_update_clip', { projectId: PROJECT, clipId: PROJECT, panel: { hide: { also: [{ maskId: 'm', feathered: 0.5 }] } } }, /panel\.hide\.also\.0: .*`feathered`.*`feather`/s],
  ['slates_update_clip', { projectId: PROJECT, timelineId: PROJECT, clipId: PROJECT, panel: { hide: { pixelated: 0.5 } } }, /panel\.hide: there is no `pixelated` field\. Did you mean `pixelate`/],
  ['slates_generate_image', { ...image, prompt: '' }, /prompt: /],
  ['slates_update_clip', { projectId: PROJECT, clipId: PROJECT, grade: { wheels: { gian: [1, 1, 1] } } }, /grade\.wheels: there is no `gian` field\. Did you mean `gain`/],
  ['slates_update_clip', { projectId: PROJECT, clipId: PROJECT, effects: [{ type: 'echo' }] }, /effects\.0\.type: "echo" is not allowed\. Legal values: volume, eq, /],
  ['slates_get_prompting_guide', { topic: 'slates-start-here', subject: 'x' }, /no `subject` field/],
]
const fixture = await mcpFixture()
try {
  const client = new Client({ name: 'unknown-fields-check', version: '1.0.0' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: fixture.args, env: fixture.env, stderr: 'ignore' }))
  for (const [name, args, says] of wrong) {
    const answer = await client.callTool({ name, arguments: args })
    const read = name === 'slates_get_prompting_guide'
    assert.equal(!!answer.isError, !read, `MCP: ${name} ${read ? 'runs' : 'is refused'}`)
    assert.match(answer.content.map((part) => part.text ?? '').join('\n'), says, `MCP: ${name} names the field`)
  }
  await client.close()
  const cli = fileURLToPath(new URL('../packages/cli/dist/index.js', import.meta.url))
  for (const [name, args, says] of wrong) {
    const ran = spawnSync(process.execPath, [...fixture.args.slice(0, -1), cli, 'run', name, '--input', JSON.stringify(args)], { env: fixture.env, encoding: 'utf8' })
    const read = name === 'slates_get_prompting_guide'
    assert.equal(ran.status === 0, read, `CLI: ${name} ${read ? 'runs' : 'is refused'}: ${ran.stderr}`)
    assert.match(ran.stdout + ran.stderr, says, `CLI: ${name} names the field`)
  }
} finally {
  await fixture.close()
}

console.log(
  `unknown-fields: ${ALL_OPERATIONS.length} tools name a field they do not have, at all ${places} objects they take, and refuse an empty text at all ${texts} that need one. ` +
    `On a call that is otherwise right, all ${reads.length} free reads run and say so, and ${rest.length} tools that spend or change something refuse` +
    (unproven.length ? ` (${unproven.length} more need a real file or a pair of fields, and are covered by the walk alone)` : '')
)

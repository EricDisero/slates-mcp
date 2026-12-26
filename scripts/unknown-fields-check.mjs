// No tool drops a field it does not have without a word, at any depth of its input. One that spends, changes, uploads or
// deletes refuses the call. A free read (`readOnlyHint`, the marking every tool already carries) runs without the field
// and names it in its answer, so an older app or a saved agent call keeps working.
//
// It walks the published JSON Schema of the whole registry, so a tool added tomorrow is covered: for each object the
// schema calls closed, it builds the call that reaches it, adds a field nobody has, and asks for an answer that names
// it. A tool whose schema is closed on paper and open at the parse (the bug of 2026-12-24) goes red here. Then every
// tool is sent a call that is right but for one extra field: a read must take it, and no other tool may.
//
// `--self-test` proves it: the same walk over the ops parsed the old way must fail.
import assert from 'node:assert/strict'

const shared = await import(new URL('../packages/shared/dist/index.js', import.meta.url))
const { ALL_OPERATIONS, parseOperationInput, runOperation, toolDefinition } = shared

const STRANGER = 'fieldNobodyHas'
const freeRead = (op) => op.annotations.readOnlyHint && !op.billable

/** The fields of an object schema that can hold one value only: what tells a union's shapes apart. */
const fixedFields = (schema) => Object.fromEntries(Object.entries(schema.properties ?? {}).flatMap(([key, field]) => (field.const !== undefined ? [[key, field.const]] : [])))

/** Every object the schema calls closed, as its place and the smallest input that puts the stranger inside it. */
function* strangerCalls(schema, place = [], wrap = (inner) => inner) {
  if (!schema || typeof schema !== 'object') return
  if (schema.type === 'object') {
    const fixed = fixedFields(schema)
    if (schema.additionalProperties === false) yield { place: place.join('.'), input: wrap({ ...fixed, [STRANGER]: 1 }) }
    for (const [key, child] of Object.entries(schema.properties ?? {})) yield* strangerCalls(child, [...place, key], (inner) => wrap({ ...fixed, [key]: inner }))
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      // A record's own key may be checked, so a legal one is used where the schema names them.
      const key = schema.propertyNames?.enum?.[0] ?? 'k'
      yield* strangerCalls(schema.additionalProperties, [...place, key], (inner) => wrap({ [key]: inner }))
    }
  }
  if (schema.items) yield* strangerCalls(schema.items, [...place, 0], (inner) => wrap([inner]))
  for (const [i, child] of (schema.prefixItems ?? []).entries()) yield* strangerCalls(child, [...place, i], (inner) => wrap([...Array(i).fill(null), inner]))
  for (const shape of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) yield* strangerCalls(shape, place, wrap)
}

/** Tools and places that take the stranger without a word. */
function takenSilently(parse) {
  const open = []
  let places = 0
  for (const op of ALL_OPERATIONS) {
    const calls = [...strangerCalls(toolDefinition(op).inputSchema)]
    assert.ok(calls.some(({ place }) => place === ''), `${op.id}: its published schema takes any field at the top. Make it a plain z.object.`)
    for (const { place, input } of calls) {
      places++
      const answer = parse(op, input)
      const named = answer.ok ? (freeRead(op) ? answer.ignored : undefined) : answer.message
      if (!named?.includes(STRANGER)) open.push(`${op.id}${place && ` at ${place}`}`)
    }
  }
  return { open, places }
}

if (process.argv.includes('--self-test')) {
  const before = takenSilently((op, raw) => {
    const parsed = op.input.safeParse(raw)
    return parsed.success ? { ok: true } : { ok: false, message: JSON.stringify(parsed.error.issues) }
  })
  assert.ok(before.open.length > 100, `self-test: the plain parse must be caught dropping fields, found ${before.open.length}`)
}

const { open, places } = takenSilently(parseOperationInput)
assert.deepEqual(open, [], `These drop an unknown field without a word:\n  ${open.join('\n  ')}`)

/** The smallest value a published schema takes. */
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
  const right = { ...sample(toolDefinition(op).inputSchema), ...RULED[op.id] }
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
const readOne = parseOperationInput(opOf('slates_get_project_directory'), { id: PROJECT, projectId: PROJECT })
assert.ok(readOne.ok && /no `projectId` field/.test(readOne.ignored) && !/Did you mean `id`/.test(readOne.ignored), 'a field already given is never the hint')
assert.match(parseOperationInput(opOf('slates_estimate_generation_cost'), { model: 'seedance-2.5', duration: 5, projectId: PROJECT }).ignored, /no `projectId` field/)
assert.ok(parseOperationInput(opOf('slates_generate_image'), { ...image, referenceAssetIds: ['IMG-A1'] }).ok, 'the right name still goes through')
// A refused call says so for every wrong field at once, and a stringified number beside one is not a second complaint.
const two = refused('slates_generate_video', { projectId: PROJECT, prompt: 'x', duration: '5', images: [], seed: 1 })
assert.ok(/`images`/.test(two) && /`seed`/.test(two) && !/duration:/.test(two), two)

console.log(
  `unknown-fields: ${ALL_OPERATIONS.length} tools name a field they do not have, at all ${places} objects they take. ` +
    `On a call that is otherwise right, all ${reads.length} free reads run and say so, and ${rest.length} tools that spend or change something refuse` +
    (unproven.length ? ` (${unproven.length} more need a real file or a pair of fields, and are covered by the walk alone)` : '')
)

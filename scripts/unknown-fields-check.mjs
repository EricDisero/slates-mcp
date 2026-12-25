// Every tool refuses a field it does not have, at every depth of its input, before it runs.
//
// It walks the published JSON Schema of the whole registry, so a tool added tomorrow is covered: for each object the
// schema calls closed, it builds the call that reaches it, adds a field nobody has, and asks for a refusal that names
// it. A tool whose schema is closed on paper and open at the parse (the bug of 2026-12-24) goes red here.
//
// `--self-test` proves it: the same walk over the ops parsed the old way must fail.
import assert from 'node:assert/strict'

const shared = await import(new URL('../packages/shared/dist/index.js', import.meta.url))
const { ALL_OPERATIONS, parseOperationInput, toolDefinition } = shared

const STRANGER = 'fieldNobodyHas'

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
      if (answer.ok || !answer.message.includes(STRANGER)) open.push(`${op.id}${place && ` at ${place}`}`)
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
assert.doesNotMatch(refused('slates_get_asset_image', { id: 'IMG-A1', projectId: PROJECT }), /Did you mean `id`/, 'a field already given is never the hint')
assert.ok(parseOperationInput(opOf('slates_generate_image'), { ...image, referenceAssetIds: ['IMG-A1'] }).ok, 'the right name still goes through')
// A refused call says so for every wrong field at once, and a stringified number beside one is not a second complaint.
const two = refused('slates_generate_video', { projectId: PROJECT, prompt: 'x', duration: '5', images: [], seed: 1 })
assert.ok(/`images`/.test(two) && /`seed`/.test(two) && !/duration:/.test(two), two)

console.log(`unknown-fields: ${ALL_OPERATIONS.length} tools refuse a field they do not have, at all ${places} objects they take`)

import type { z } from 'zod/v3'
import { truncateText } from '../truncate-text.js'
import { lettersApart } from './surface.js'

/**
 * A FIELD THE TOOL DOES NOT HAVE IS NEVER DROPPED WITHOUT A WORD.
 *
 * Zod drops a field a plain `z.object` does not name, without a word. On 2026-12-24 an image call sent its pictures
 * as `ingredientAssetIds`, the video tool's name for them: the field was dropped, six pictures were made with no
 * references, all six were charged, and the price question that references raise was never asked. Half the tools were
 * written that way, while every published tool schema already said `additionalProperties: false`.
 *
 * So the one parse reads each op's own schema through `refusingUnknown`, which makes every object in it strict, at any
 * depth. `.passthrough()` stays open: it is how a schema says it takes rows of a shape it does not own. A free read
 * runs without the field and names it in its answer (`parseOperationInput`).
 * `scripts/unknown-fields-check.mjs` sends an unknown field to every object of every tool.
 */

const strictCopies = new WeakMap<z.ZodTypeAny, z.ZodTypeAny>()

/** By shape, not `instanceof`: a host may load its own copy of zod. */
const isSchema = (value: unknown): value is z.ZodTypeAny =>
  typeof value === 'object' && value !== null && '_def' in value && typeof (value as z.ZodTypeAny).safeParse === 'function'

export function refusingUnknown<T>(schema: z.ZodType<T>): z.ZodType<T> {
  const made = strictCopies.get(schema)
  if (made) return made
  const copy = (value: unknown): unknown => (isSchema(value) ? refusingUnknown(value) : Array.isArray(value) ? value.map(copy) : value)
  const def: Record<string, unknown> = Object.fromEntries(Object.entries(schema._def).map(([key, value]) => [key, copy(value)]))
  if (def.typeName === 'ZodObject') {
    const fields = Object.fromEntries(
      Object.entries((schema as unknown as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>).map(([name, field]) => [name, refusingUnknown(field)])
    )
    def.shape = () => fields
    if (def.unknownKeys !== 'passthrough') {
      const own = def.errorMap as z.ZodErrorMap | undefined
      const errorMap: z.ZodErrorMap = (issue, ctx) =>
        issue.code === 'unrecognized_keys'
          ? { message: noSuchFields(issue.keys, fields, Object.keys(ctx.data ?? {})) }
          : own?.(issue, ctx) ?? { message: ctx.defaultError }
      Object.assign(def, { unknownKeys: 'strict', errorMap })
    }
  }
  // A discriminated union finds its option through a map of the same schemas.
  if (def.optionsMap instanceof Map) def.optionsMap = new Map([...def.optionsMap].map(([value, option]) => [value, copy(option)]))
  const strict = new (schema.constructor as new (def: unknown) => z.ZodType<T>)(def)
  strictCopies.set(schema, strict)
  return strict
}

/** Two words for one thing: by letters alone "start" is nearer "last" than "first", and that clip ends on the picture it should open on. */
const SAME_WORD: Record<string, string> = { start: 'first', opening: 'first', end: 'last', ending: 'last', closing: 'last' }

/** `referenceAssetIds` as its words, each in the singular: reference, asset, id. */
const wordsOf = (name: string): string[] =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((word) => word.replace(/s$/, '')).map((word) => SAME_WORD[word] ?? word)

/** Pictures to work from, under any name, and what each tool calls them: the first of these it has. */
const PICTURES = /^(?:reference|image|picture|subject)s?(?:images?|pictures?)?(?:assets?)?(?:ids?)?$/i
const PICTURE_FIELDS = [['ingredientAssetIds'], ['referenceAssetIds'], ['characterAssetIds', 'styleAssetIds']]

/** The fields of a tool's `params`, where most of a Shot's settings sit. */
function paramsOf(fields: Record<string, z.ZodTypeAny>): Record<string, z.ZodTypeAny> {
  let field: z.ZodTypeAny | undefined = fields.params
  while (field?._def.innerType) field = field._def.innerType as z.ZodTypeAny
  return field?._def.typeName === 'ZodObject' ? (field as z.AnyZodObject).shape as Record<string, z.ZodTypeAny> : {}
}

/** How alike two field names are, 0 to 1: by the words they share, or by their letters. */
function alike(a: string, b: string): number {
  const [x, y] = [wordsOf(a), wordsOf(b)]
  const shared = (2 * x.filter((word) => y.includes(word)).length) / Math.max(1, x.length + y.length)
  const [p, q] = [x.join(''), y.join('')]
  return Math.max(shared, 1 - lettersApart(p, q) / Math.max(1, p.length, q.length))
}

const MOST_LETTERS_OF_A_HINT = 200

/** Names each field that is not there and the one it was reaching for, read off the tool's own schema. One already `given` is not it. */
function noSuchFields(unknown: string[], fields: Record<string, z.ZodTypeAny>, given: string[]): string {
  const names = Object.keys(fields)
  const open = names.filter((field) => !given.includes(field))
  let unlike = false
  const inParams = paramsOf(fields)
  const each = unknown.map((name) => {
    if (name in inParams) return `there is no \`${name}\` field here: it goes inside \`params\`, as \`params.${name}\`.`
    const pictures = PICTURES.test(name) ? PICTURE_FIELDS.find((names) => names.some((field) => open.includes(field)))?.filter((field) => open.includes(field)) : undefined
    const best = Math.max(0, ...open.map((field) => alike(name, field)))
    if (!pictures && best < 0.5) {
      unlike = true
      return `there is no \`${name}\` field.`
    }
    const near = (pictures ?? open.filter((field) => alike(name, field) === best)).map((field) => {
      const says = fields[field].description?.split(/[.:](?:\s|$)/, 1)[0] ?? ''
      return `\`${field}\`${says ? ` (${says.length > MOST_LETTERS_OF_A_HINT ? `${truncateText(says, MOST_LETTERS_OF_A_HINT)}…` : says})` : ''}`
    })
    return `there is no \`${name}\` field. Did you mean ${near.join(' or ')}?`
  })
  return [...each, ...(unlike ? [names.length ? `It takes: ${names.join(', ')}.` : 'It takes no fields.'] : [])].join(' ')
}

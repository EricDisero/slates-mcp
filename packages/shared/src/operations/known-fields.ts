import type { z } from 'zod/v3'
import { truncateText } from '../truncate-text.js'
import { copySchema } from './copy-schema.js'
import { lettersApart } from './surface.js'

/**
 * A FIELD THE TOOL DOES NOT HAVE IS NEVER DROPPED WITHOUT A WORD.
 *
 * Zod drops a field a plain `z.object` does not name, without a word. On 2026-12-24 an image call sent its pictures
 * as `ingredientAssetIds`, the video tool's name for them: the field was dropped, six pictures were made with no
 * references, all six were charged, and the price question that references raise was never asked. Half the tools were
 * written that way, while every published tool schema said `additionalProperties: false`: a line in the list stopped nothing,
 * so `toolDefinition` no longer sends it.
 *
 * So the one parse reads each op's own schema through `refusingUnknown`, which makes every object in it strict, at any
 * depth. `.passthrough()` stays open: it is how a schema says it takes rows of a shape it does not own. A free read
 * runs without the field and names it in its answer (`parseOperationInput`).
 * `scripts/unknown-fields-check.mjs` sends an unknown field to every object of every tool.
 */

const strictCopies = new WeakMap<z.ZodTypeAny, z.ZodTypeAny>()

export function refusingUnknown<T>(schema: z.ZodType<T>): z.ZodType<T> {
  return copySchema(schema, (def) => {
    if (def.typeName !== 'ZodObject' || def.unknownKeys === 'passthrough') return
    const fields = (def.shape as () => Record<string, z.ZodTypeAny>)()
    const own = def.errorMap as z.ZodErrorMap | undefined
    const errorMap: z.ZodErrorMap = (issue, ctx) =>
      issue.code === 'unrecognized_keys'
        ? { message: noSuchFields(issue.keys, fields, Object.keys(ctx.data ?? {})) }
        // "Expected object, received array" left an agent guessing what goes in it.
        : issue.code === 'invalid_type' && issue.expected === 'object' && issue.received !== 'undefined' && !own
        ? { message: `${ctx.defaultError}. It is an object of: ${Object.keys(fields).join(', ')}` }
        : own?.(issue, ctx) ?? { message: ctx.defaultError }
    Object.assign(def, { unknownKeys: 'strict', errorMap })
  }, strictCopies)
}

/** Two words for one thing: by letters alone "start" is nearer "last" than "first", and that clip ends on the picture it should open on. */
const SAME_WORD: Record<string, string> = { start: 'first', opening: 'first', end: 'last', ending: 'last', closing: 'last' }

/** `referenceAssetIds` as its words, each in the singular: reference, asset, id. */
const wordsOf = (name: string): string[] =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((word) => word.replace(/s$/, '')).map((word) => SAME_WORD[word] ?? word)

/** Pictures to work from, under any name, and what each tool calls them: the first of these it has. */
const PICTURES = /^(?:reference|image|picture|subject)s?(?:images?|pictures?)?(?:assets?)?(?:ids?)?$/i
const PICTURE_FIELDS = [['ingredientAssetIds'], ['referenceAssetIds'], ['characterAssetIds', 'styleAssetIds']]

/** The fields that hold others: a Shot's settings sit in `params`, an edit's changes in `patch`. */
const HOLDERS = ['params', 'patch']

/** The fields inside one of those, none when the tool has no such field. */
function fieldsIn(holder: string, fields: Record<string, z.ZodTypeAny>): Record<string, z.ZodTypeAny> {
  let field: z.ZodTypeAny | undefined = fields[holder]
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
  const each = unknown.map((name) => {
    const holder = HOLDERS.find((h) => Object.hasOwn(fieldsIn(h, fields), name))
    if (holder) return `there is no \`${name}\` field here: it goes inside \`${holder}\`, as \`${holder}.${name}\`.`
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

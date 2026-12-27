import type { z } from 'zod/v3'

/** By shape, not `instanceof`: a host may load its own copy of zod. */
const isSchema = (value: unknown): value is z.ZodTypeAny =>
  typeof value === 'object' && value !== null && '_def' in value && typeof (value as z.ZodTypeAny).safeParse === 'function'

/** The same schema built again, `change` having had each part's own definition: its shape, rules and words. The schema given is left as it was. */
export function copySchema<S extends z.ZodTypeAny>(schema: S, change: (def: Record<string, unknown>) => void, made = new WeakMap<z.ZodTypeAny, z.ZodTypeAny>()): S {
  const done = made.get(schema)
  if (done) return done as S
  const copy = (value: unknown): unknown => (isSchema(value) ? copySchema(value, change, made) : Array.isArray(value) ? value.map(copy) : value)
  const def: Record<string, unknown> = Object.fromEntries(Object.entries(schema._def).map(([key, value]) => [key, copy(value)]))
  if (def.typeName === 'ZodObject') {
    const fields = Object.fromEntries(Object.entries((schema as unknown as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>).map(([name, field]) => [name, copy(field)]))
    def.shape = () => fields
  }
  // A discriminated union finds its option through a map of the same schemas.
  if (def.optionsMap instanceof Map) def.optionsMap = new Map([...def.optionsMap].map(([value, option]) => [value, copy(option)]))
  change(def)
  const copied = new (schema.constructor as new (def: unknown) => S)(def)
  made.set(schema, copied)
  return copied
}

/** The same schema without its descriptions, for a field whose twin beside it already gives them. */
export const withoutWords = <S extends z.ZodTypeAny>(schema: S): S => copySchema(schema, (def) => { delete def.description })

/**
 * A field whose words live in one read (slates_get_timeline's `lists`), not in every tool that takes it: checked as
 * ever, and listed as its own fields by name and type, with nothing said of them and nothing inside them (`toolDefinition`).
 */
export const outlined = <S extends z.ZodTypeAny>(schema: S): S => new (schema.constructor as new (def: unknown) => S)({ ...schema._def, outlined: true })

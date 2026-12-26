import { z } from 'zod/v3'
import { placesOf, type Desktop } from './speech.js'

/**
 * A clip's grouped settings as a change: a field left out keeps its value, null clears it (slate's
 * `src/shared/clipMerge.ts`). A desktop before `clip-merge` replaces a whole group with what it is sent.
 */
const GROUPS = ['look', 'grade', 'space', 'panel', 'blur'] as const
/** One choice between shapes, sent whole. */
const WHOLE = new Set(['cover'])

export type Clearable<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: Clearable<NonNullable<T[K]>> | null } : T

/** The schema with every field, at every depth, able to be left out or null. */
export function clearable<T extends z.AnyZodObject>(schema: T): z.ZodType<Clearable<z.infer<T>>> {
  const fields = Object.entries(schema.shape as z.ZodRawShape).map(([name, field]) => {
    const inner = field instanceof z.ZodOptional ? (field.unwrap() as z.ZodTypeAny) : field
    const next = (inner instanceof z.ZodObject && !WHOLE.has(name) ? clearable(inner) : inner).nullable().optional()
    return [name, field.description ? next.describe(field.description) : next]
  })
  return new z.ZodObject({ ...schema._def, shape: () => Object.fromEntries(fields) }) as unknown as z.ZodType<Clearable<z.infer<T>>>
}

const isGroup = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const leftOut = (has: unknown, sent: unknown, path: string): string[] =>
  !isGroup(has) || !isGroup(sent) ? [] : Object.keys(has).flatMap((field) => {
    if (has[field] === null || has[field] === undefined) return []
    return field in sent ? (WHOLE.has(field) ? [] : leftOut(has[field], sent[field], `${path}.${field}`)) : [`${path}.${field}`]
  })

/** On a desktop that replaces a group whole, refuses a call that would take off what it does not name. */
export async function refuseLosing(desktop: Desktop, input: { projectId: string; clipId: string } & Partial<Record<(typeof GROUPS)[number], unknown>>): Promise<void> {
  const sent = GROUPS.filter((group) => isGroup(input[group]))
  if (!sent.length || (await desktop.hasCapability('clip-merge'))) return
  const [place] = await placesOf(desktop, input.projectId, [input.clipId])
  const update = 'Update Slates, where a field left out keeps its value'
  if (!place) throw new Error(`Nothing was changed: this version of Slates replaces all of ${sent.join(', ')} at once, and the clip was not found to see what that would take off. ${update}.`)
  const clip = place.clip as unknown as Record<string, unknown>, lost = sent.flatMap((group) => leftOut(clip[group], input[group], group))
  if (lost.length) throw new Error(`Nothing was changed: this version of Slates replaces a whole setting at once, and this call would take off ${lost.join(', ')}. ${update}. Or send those too, as slates_get_timeline shows them; null for one the person wants gone.`)
}

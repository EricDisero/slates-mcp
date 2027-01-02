import { z } from 'zod/v3'
import type { Operation, OperationContext, OperationResult } from './op-contract.js'
import { onItsAccount } from './approved-account.js'
import { refusingUnknown } from './known-fields.js'
import { oldView } from './old-names.js'

/**
 * THE ONE PATH FROM A CALLER'S RAW ARGUMENTS TO `op.run`.
 *
 * Every host (the MCP server, the CLI, the desktop Director) goes through
 * `prepareOperation`, so the op's Zod schema (defaults, integer checks, enums,
 * refinements) applies the same way everywhere. Until 2026-11-24 each host wrote
 * its own path and the Director skipped the parse: a model that sent
 * `duration: "5"` reached `checkDuration` with a string, and a customer saw
 * "wan-3.0 accepts 2-30s — 5s is not legal" for a legal 5-second clip.
 * `slate/scripts/op-entry-check.mjs` and `slates-mcp/scripts/op-entry-check.mjs`
 * fail any direct `.run(` on an operation outside this file.
 */

/** `ignored` names the fields a read ran without (`parseOperationInput`). */
export type ParsedInput<I> = { ok: true; input: I; ignored?: string } | { ok: false; message: string }

/** A field the schema does not have is this issue, or sits inside a union that failed on one. */
const hasStranger = (issue: z.ZodIssue): boolean =>
  issue.code === 'unrecognized_keys' || (issue.code === 'invalid_union' && issue.unionErrors.some((branch) => branch.issues.some((i) => i.code === 'unrecognized_keys')))

/** One readable line per Zod issue, for an agent that pays a turn for every unclear error. */
export function flattenZodError(err: z.ZodError, indent = ''): string {
  return err.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)'
      if (issue.code === 'invalid_enum_value' && issue.message.startsWith('Invalid enum value.')) {
        return `${indent}${path}: ${JSON.stringify(issue.received)} is not allowed. Legal values: ${issue.options.join(', ')}`
      }
      if (issue.code === 'unrecognized_keys') return `${indent}${issue.path.length > 0 ? `${path}: ` : ''}${issue.message}`
      // A union says only "Invalid input". Where a field it lacks is the trouble, the shape the caller was writing says so.
      if (issue.code === 'invalid_union' && hasStranger(issue)) {
        return flattenZodError(shapeMeant(issue.unionErrors, issue.path.length), indent)
      }
      return `${indent}${path}: ${issue.message}`
    })
    .join('\n')
}

/** Of a union's shapes, the one the value was written as: never one of another type, then the one whose first field it lacks is deepest. */
function shapeMeant(branches: z.ZodError[], depth: number): z.ZodError {
  const fit = ({ issues }: z.ZodError): number =>
    issues.some((i) => i.path.length === depth && i.code !== 'unrecognized_keys')
      ? -1
      : Math.min(...issues.map((i) => (i.code === 'unrecognized_keys' ? i.path.length : Infinity)))
  return branches.reduce((a, b) => (fit(b) > fit(a) || (fit(b) === fit(a) && b.issues.length < a.issues.length) ? b : a))
}

/** A decimal number as a model or a shell types it: '5', '.5', '-.5', '5.', '+5', '1e3'. Never '', 'Infinity' or '0x10'. */
const NUMERIC = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/

/** Every issue that names a wrong type, with the type the schema wanted; a union's branches included. */
function* scalarIssues(err: z.ZodError): Generator<{ path: (string | number)[]; expected: string }> {
  for (const issue of err.issues) {
    if (issue.code === 'invalid_union') for (const branch of issue.unionErrors) yield* scalarIssues(branch)
    else if (issue.code === 'invalid_type') yield { path: issue.path, expected: issue.expected }
    // `fps: 24 | 30 | 60` reports each literal it is not, never "expected number".
    else if (issue.code === 'invalid_literal') yield { path: issue.path, expected: typeof issue.expected }
  }
}

/**
 * A model or a shell sends `"5"` or `"true"` where the schema wants a number or
 * a boolean. The intent is unambiguous, so it is repaired at the exact path Zod
 * named and nowhere else. Only `"true"` and `"false"` are booleans: `"on"` or
 * `"yes"` stays a string and fails the schema by name. A list or an object sent
 * as its JSON text is read as what it says, and one word where a list goes is a
 * list of one (`refs: { reference: "IMG-A8" }`, refused over and over, December
 * 2026); several words may be several things, so they are refused. Returns a repaired copy,
 * or null when nothing was repairable.
 *
 * This is the only scalar coercion any host has. The CLI once ran its own
 * first, which turned `--sound on` into `false` without a word (2026-11-24).
 */
function repairScalars(value: unknown, err: z.ZodError): unknown | null {
  if (typeof value !== 'object' || value === null) return null
  const copy = structuredClone(value) as Record<string | number, unknown>
  let changed = false
  for (const issue of scalarIssues(err)) {
    if (issue.path.length === 0) continue
    let parent: unknown = copy
    for (const p of issue.path.slice(0, -1)) {
      parent = typeof parent === 'object' && parent !== null ? (parent as Record<PropertyKey, unknown>)[p] : undefined
    }
    if (typeof parent !== 'object' || parent === null) continue
    const holder = parent as Record<PropertyKey, unknown>
    const key = issue.path[issue.path.length - 1]
    const current = holder[key]
    if (typeof current !== 'string') continue
    if (issue.expected === 'number' && NUMERIC.test(current)) {
      holder[key] = Number(current)
      changed = true
    } else if (issue.expected === 'boolean' && (current === 'true' || current === 'false')) {
      holder[key] = current === 'true'
      changed = true
    } else if (issue.expected === 'array' || issue.expected === 'object') {
      const meant = fromJsonText(current, issue.expected) ?? (issue.expected === 'array' && /^[^\s,;[\]{}]+$/.test(current) ? [current] : null)
      if (meant === null) continue
      holder[key] = meant
      changed = true
    }
  }
  return changed ? copy : null
}

/** A list or an object written out as JSON text, or null when the text is not one. */
function fromJsonText(text: string, expected: 'array' | 'object'): unknown {
  if (!text.trim().startsWith(expected === 'array' ? '[' : '{')) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The fields a schema names at its top, under any refinement. */
function fieldsOf(schema: z.ZodTypeAny): Record<string, unknown> {
  if (schema instanceof z.ZodEffects) return fieldsOf(schema.innerType())
  return schema instanceof z.ZodObject ? (schema.shape as Record<string, unknown>) : {}
}

/** A project or asset tool that calls its own thing `id` takes `projectId` or `assetId` too, the name nearly every other tool uses. */
function withOwnId(opId: string, schema: z.ZodTypeAny, raw: unknown): unknown {
  const named = `${/_(project|asset)(?:_|$)/.exec(opId)?.[1]}Id`
  if (typeof raw !== 'object' || raw === null || 'id' in raw || !(named in raw)) return raw
  const fields = fieldsOf(schema)
  if (!('id' in fields) || named in fields) return raw
  const { [named]: id, ...rest } = raw as Record<string, unknown>
  return { ...rest, id }
}

/**
 * Most tools take `projectId`, so agents send it to the few that find their thing by its own id (`slates_update_frame`
 * with a frameId). That id already says which project, so the spare one is left out. A tool that names a project by any
 * other field, or a call that names no id of its own, keeps it and is refused by name. So does one that deletes: with a
 * stale id, the project beside it is the only sign that the thing is not the one meant.
 */
function withoutSpareProject(op: Operation<unknown>, raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || !('projectId' in raw) || op.annotations?.destructiveHint) return raw
  const fields = fieldsOf(op.input)
  if (Object.keys(fields).some((field) => /project/i.test(field))) return raw
  if (!Object.keys(raw).some((key) => key in fields && /Ids?$/.test(key))) return raw
  const { projectId: _spare, ...rest } = raw as Record<string, unknown>
  return rest
}

/** The value without the fields a strict parse did not know. */
function withoutStrangers(value: unknown, err: z.ZodError): unknown {
  const copy = structuredClone(value)
  const drop = ({ issues }: z.ZodError): void => {
    for (const issue of issues) {
      if (issue.code === 'invalid_union' && hasStranger(issue)) drop(shapeMeant(issue.unionErrors, issue.path.length))
      if (issue.code !== 'unrecognized_keys') continue
      const holder = issue.path.reduce<unknown>((at, key) => (at as Record<PropertyKey, unknown> | undefined)?.[key], copy)
      for (const key of issue.keys) delete (holder as Record<string, unknown> | undefined)?.[key]
    }
  }
  drop(err)
  return copy
}

/**
 * Parse raw arguments against the op's schema, repairing values sent as text. A field the op does not have is
 * refused where the call spends, changes, uploads or deletes. A free read (`readOnlyHint`, off the op's own
 * annotations) runs without it and names it: an older app or a saved agent call may carry one that never did harm.
 */
export function parseOperationInput<I>(op: Operation<I>, raw: unknown): ParsedInput<I> {
  const asked = withoutSpareProject(op as Operation<unknown>, withOwnId(op.id, op.input, raw ?? {}))
  const schema = refusingUnknown(op.input)
  const first = schema.safeParse(asked)
  if (first.success) return { ok: true, input: first.data }
  let repaired: unknown = null
  let second: ReturnType<typeof schema.safeParse> = first
  // Again for what a repair uncovers: an object sent as text can hold a word where a list goes.
  for (let round = 0; round < 3 && !second.success; round++) {
    const next = repairScalars(repaired ?? asked, second.error)
    if (!next) break
    repaired = next
    second = schema.safeParse(repaired)
  }
  if (second.success) return { ok: true, input: second.data }
  const { issues } = second.error
  // A descriptive sound name in the category slot is still useful as a free stock search.
  if (op.id === 'slates_list_stock_sfx' && issues.length === 1 && issues[0].code === 'invalid_enum_value' &&
      issues[0].path.join('.') === 'category') {
    const { category, ...filters } = (repaired ?? asked) as Record<string, unknown>
    if (typeof category === 'string' && category.trim() && filters.q === undefined) {
      const search = schema.safeParse({ ...filters, q: category.trim() })
      if (search.success) return {
        ok: true, input: search.data,
        ignored: `Searched for those words. If nothing matched, try a free sound category before generating one. Available categories are ${issues[0].options.join(', ')}.`,
      }
    }
  }
  if (op.annotations?.readOnlyHint && !op.billable && issues.every(hasStranger)) {
    const rest = schema.safeParse(withoutStrangers(repaired ?? asked, second.error))
    if (rest.success) return { ok: true, input: rest.data, ignored: `This ran without a field it does not have: ${flattenZodError(second.error)}` }
  }
  const onlyProject = issues.length === 1 && issues[0].path.join('.') === 'projectId' && issues[0].message === 'Required'
  return { ok: false, message: `Invalid arguments for ${op.id}:\n${flattenZodError(second.error)}${onlyProject ? ". slates_get_workspace_state gives the open project's id." : ''}` }
}

/** The answer with the fields it ran without: in its data where it has some, and in its words. An answer that is JSON stays JSON. */
function namingIgnored(result: OperationResult, ignored: string | undefined): OperationResult {
  if (!ignored) return result
  const { data, text } = result
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ...result, text: `${text}\n${ignored}` }
  const named = { ignored_fields: ignored, ...data }
  return { ...result, data: named, text: text === JSON.stringify(data) ? JSON.stringify(named) : `${text}\n${ignored}` }
}

/**
 * A parsed call, ready to run. A host may adjust `input` before `run` (a consent
 * gate setting `confirm`, a session filling `projectId`); `patch` overrides
 * fields for one run without touching `input`.
 */
export interface PreparedOperation<I> {
  op: Operation<I>
  input: I
  run(ctx: OperationContext, patch?: Partial<I>): Promise<OperationResult>
}

export function prepareOperation<I>(
  op: Operation<I>,
  raw: unknown
): { ok: true; call: PreparedOperation<I> } | { ok: false; message: string } {
  const parsed = parseOperationInput(op, raw)
  if (!parsed.ok) return parsed
  // Zod copies the declared fields. Keep the old name's reply shape on this call alone.
  if (raw && typeof raw === 'object' && oldView in raw && parsed.input && typeof parsed.input === 'object') {
    Object.assign(parsed.input, { [oldView]: raw[oldView] })
  }
  const call: PreparedOperation<I> = {
    op,
    input: parsed.input,
    run: async (ctx, patch) =>
      namingIgnored(await onItsAccount(op, patch ? { ...call.input, ...patch } : call.input, ctx, (input, on) => op.run(input, on)), parsed.ignored),
  }
  return { ok: true, call }
}

/** Parse, then run; a parse failure comes back as the op's own error text. */
export async function runOperation<I>(op: Operation<I>, raw: unknown, ctx: OperationContext): Promise<OperationResult & { invalid?: true }> {
  const prepared = prepareOperation(op, raw)
  if (!prepared.ok) return { text: prepared.message, invalid: true }
  return prepared.call.run(ctx)
}

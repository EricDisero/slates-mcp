import { SlatesDesktopClient } from '../clients/desktop.js'
import { assetCaption } from '../prompts/asset-label.js'
import { SHEET_TOOL_ASPECT_RATIO, SHEET_TOOL_GPT_QUALITY } from '../prompts/generation-policy.js'
import { defaultImageResolutionFor } from '../prompts/model-capabilities.js'
import { toolModelFor } from '../prompts/model-facts.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { billsEachInputImage, imageCostKey, type ImageModelId } from './image-keys.js'
import { asksFirst, fmtCredits, type OperationContext, type OperationResult, requestedCredits, toolPriceChanged, UUID_RE } from './op-contract.js'
import { priceOf } from './price.js'
import { extractDraftExpiresAt } from './video-keys.js'

/** Compact projection of a raw asset row — the full row (prompt, settings,
 * paths, thumbnails) is 20-50x heavier and was the single biggest context
 * leak in early agent sessions (494 assets ≈ 130KB ≈ 33k tokens in ONE
 * tool result). Every op that embeds asset lists uses this. */
export function compactAsset(a: unknown): Record<string, unknown> {
  const r = a as Record<string, unknown>
  const draftExpiresAt = extractDraftExpiresAt(a)
  return {
    id: r.id,
    code: r.code ?? null,
    // ONE captioning rule, shared with the desktop gallery — see
    // prompts/asset-label.ts for why the first 40 characters of a prompt is not
    // a label on reference-driven work.
    label: assetCaption({
      label: typeof r.label === 'string' ? r.label : null,
      shotName: typeof r.shotName === 'string' ? r.shotName : null,
      prompt: typeof r.prompt === 'string' ? r.prompt : null,
    }),
    type: r.type,
    // A clip's measured length in seconds: what reference seconds are billed and capped on.
    ...(typeof r.duration === 'number' && r.duration > 0 ? { duration: Math.round(r.duration * 100) / 100 } : {}),
    // Only when it IS one. A compact row pays for every key on every asset,
    // and "not a favorite" is the default the app writes — absent says it.
    ...(r.isFavorite === true ? { isFavorite: true } : {}),
    ...(draftExpiresAt ? { draftExpiresAt } : {}),
    created_at: r.createdAt ?? r.created_at ?? undefined,
  }
}

interface ResolvedAssetRef {
  id: string
  code: string | null
  label: string | null
  note?: string | null
  filePath?: string | null
  /** The asset row's `model`: `'uploaded'` for a user/Blender import, a generation model id for a take, absent on a bare payload. */
  model?: string | null
}

/** Explicit tag written by `slates_blender_render_blocking` into the upload note (stored on `asset.prompt`). */
const BLENDER_BLOCKING_TAG_RE = /slates:blender-blocking/i

/** Asset label / file basename of an UPLOAD: `_` and `.` count as boundaries, so `garage_blocking_v2.mp4` matches. */
const BLOCKING_ASSET_META_RE =
  /slates:blender-blocking|(?:^|[^a-z0-9])(?:blocking|previs|previz|grey[- _]?box|gray[- _]?box)(?:[^a-z0-9]|$)/i

/**
 * Explicit previs markers only, for an asset whose `model` the payload did not say. Never the bare word "blocking":
 * an unnamed generated clip is labelled from its prompt ("A Goalkeeper Blocking A") and a finished take keeps
 * "VID-V2 = the blocking previz" in its prompt, so only an upload is trusted with the loose word.
 */
const BLOCKING_STRICT_MARKER_RE =
  /slates:blender-blocking|previs|previz|grey[- _]?box|gray[- _]?box|playblast|blender|blocking[_-]|blocking\.(?:mp4|mov|webm|m4v)|blocking[\s_-]*v\d|block[- _]?out|wireframe|clay[- _]?render/i

/** `Blocking: garage`, the label Blender renders carry (a trim of one reads `Trimmed Blocking: garage`): a colon after the word, never a verb. */
const BLOCKING_LABEL_PREFIX_RE = /\bblocking:/i

/** Free prompt or stored asset prompt/note text: "blocking" alone is a verb ("a goalkeeper blocking a penalty"), so only unambiguous previs phrasing counts. */
const BLOCKING_PROMPT_RE =
  /\b(?:previs|previz|grey[- ]?box|gray[- ]?box|blender\s+blocking|blocking\s+(?:clip|render|pass|video|reference|footage|previz|previs))\b/i

/**
 * Asset `model` values that are NOT a generation: the user's own file (`uploaded`, `imported`), a trim of one
 * (`trimmed`). Their label, note and filename are the user's words, so they are previs evidence; a generation model's are not.
 */
const NON_GENERATED_ASSET_MODELS: ReadonlySet<string> = new Set(['uploaded', 'imported', 'trimmed'])

function assetNoteOf(raw: Record<string, unknown> | undefined): string | null {
  if (typeof raw?.note === 'string' && raw.note.trim()) return raw.note
  // `/agent/assets/upload` persists `note` into the asset row's `prompt` column.
  if (typeof raw?.prompt === 'string' && raw.prompt.trim()) return raw.prompt
  return null
}

function assetPathOf(raw: Record<string, unknown> | undefined): string | null {
  if (typeof raw?.filePath === 'string' && raw.filePath.trim()) return raw.filePath
  if (typeof raw?.file_path === 'string' && raw.file_path.trim()) return raw.file_path
  return null
}

export function assetModelOf(raw: Record<string, unknown> | undefined): string | null {
  return typeof raw?.model === 'string' && raw.model.trim() ? raw.model.trim().toLowerCase() : null
}

/**
 * True when a resolved video asset (or its prompt) looks like a Blender grey-box previs/blocking clip.
 * The upload tag always wins; a GENERATED asset (any `model` but an import) is never previs, whatever its label or
 * prompt says; an upload is judged on its label, note and filename; a payload without `model` only on explicit markers.
 */
export function isBlockingVideoRef(ref: Pick<ResolvedAssetRef, 'label' | 'note' | 'filePath' | 'model'> | undefined, prompt = ''): boolean {
  if (ref?.note && BLENDER_BLOCKING_TAG_RE.test(ref.note)) return true
  const model = ref?.model ? ref.model.trim().toLowerCase() : ''
  if (model && !NON_GENERATED_ASSET_MODELS.has(model)) return false
  // A trim inherits its parent's prompt-derived label ("Trimmed A Blender Spinning", "Trimmed Wireframe Hologram City"), so the
  // strict previs words are no evidence on it. Only the Blender tag (checked above) or the `Blocking:` prefix a Blender render carries.
  if (model === 'trimmed') {
    return (ref?.note ? BLOCKING_LABEL_PREFIX_RE.test(ref.note) : false) || (ref?.label ? BLOCKING_LABEL_PREFIX_RE.test(ref.label) : false)
  }
  const pathBase = ref?.filePath ? ref.filePath.split(/[/\\]/).pop() ?? '' : ''
  // Only a user's own file (`uploaded` / `imported`) is trusted with the bare word "blocking". A trim of a GENERATED clip
  // (`trimmed`, label "Trimmed A Goalkeeper Blocking A") inherits its parent's prompt-derived label, so it, like a payload
  // with no `model`, needs an explicit marker: the tag, a strict previs word, or the `Blocking:` prefix Blender renders carry.
  const looseUpload = model === 'uploaded' || model === 'imported'
  const metaRe = looseUpload ? BLOCKING_ASSET_META_RE : BLOCKING_STRICT_MARKER_RE
  const prefixed = (text: string): boolean => !looseUpload && BLOCKING_LABEL_PREFIX_RE.test(text)
  return (
    (ref?.note ? prefixed(ref.note) : false) ||
    (ref?.label ? prefixed(ref.label) : false) ||
    (pathBase ? prefixed(pathBase) : false) ||
    (ref?.note ? BLOCKING_PROMPT_RE.test(ref.note) || metaRe.test(ref.note) : false) ||
    (ref?.label ? metaRe.test(ref.label) : false) ||
    (pathBase ? metaRe.test(pathBase) : false) ||
    BLOCKING_PROMPT_RE.test(prompt)
  )
}

/** Singular person/figure nouns that recur as one subject. Plural crowds ("people") and the words "cast", "hero", "product" are NOT here: "shadows cast", "hero shot" and "no people" are ordinary B-roll. */
const SHOT_SUBJECT_NOUNS =
  String.raw`man|woman|girl|boy|guy|lady|kid|child|person|driver|detective|protagonist|villain|fighter|mascot|character|heroine|astronaut|chef|dancer|runner|rider|pilot|soldier|bride|groom|host|narrator|drift\s+car|my\s+car|our\s+car`

/** An explicit "keep this the same" cue. A single mention of one is enough; it states the recurrence itself. */
const SHOT_CONTINUITY_CUE_RE = new RegExp(
  String.raw`\b(?:(?:same|consistent|recurring|identical)\s+(?:[\w'-]+\s+){0,1}(?:${SHOT_SUBJECT_NOUNS}|characters?|people|face|faces|look|identity|wardrobe|outfit|costume|bottle|product|car)` +
    String.raw`|character\s+consistency|consistent\s+characters?|across\s+(?:all\s+)?(?:the\s+)?shots)\b`,
  'i'
)

const SHOT_SUBJECT_NOUN_RE = new RegExp(String.raw`\b(${SHOT_SUBJECT_NOUNS})\b`, 'gi')

/** "Detective Cole", "Dr. Reyes": a titled name, case-sensitive, so it is a name and not a sentence. */
const SHOT_TITLED_NAME_RE = /\b(?:Detective|Officer|Captain|Dr|Doctor|Mr|Mrs|Ms|Miss|Agent|Sergeant|Professor|Inspector|Lieutenant|Commander|Sir|Lady|Mayor|Coach|Chef)\.?\s+[A-Z][a-z]+\b/g

/** "named Mara" / "called Mara". */
const SHOT_NAMED_RE = /\b(?:named|called)\s+([A-Z][a-z]+)\b/g

/** Drops what a shot says is ABSENT, so "Empty street, no characters" and "without people" name nothing. */
function withoutNegatedSubjects(text: string): string {
  return text
    .replace(/\b(?:no|without|nobody|zero|not\s+(?:a|one|any))\b[^.,;!?\n]*/gi, ' ')
    .replace(/\b(?:empty|deserted|abandoned|unpeopled)\s+[\w-]+/gi, ' ')
    // The idiom "full of character" describes a place or object, not a recurring `character`.
    .replace(/\b(?:full|lots?|plenty)\s+of\s+character\b/gi, ' ')
}

/**
 * True when a text-only Shot batch really repeats a subject: an explicit continuity cue anywhere in it, or one concrete
 * subject (a person noun, a titled name) present in at least two DISTINCT shots. A single word like "cast", "hero",
 * "people" or "character" in one shot is never recurrence.
 */
export function describesRecurringShotSubject(shotTexts: readonly string[]): boolean {
  const texts = shotTexts.map(withoutNegatedSubjects)
  if (texts.some((t) => SHOT_CONTINUITY_CUE_RE.test(t))) return true
  const seen = new Map<string, number>()
  for (const t of texts) {
    const keys = new Set<string>()
    for (const m of t.matchAll(SHOT_SUBJECT_NOUN_RE)) keys.add(m[1].toLowerCase().replace(/\s+/g, ' '))
    for (const m of t.matchAll(SHOT_TITLED_NAME_RE)) keys.add(m[0].toLowerCase().replace(/[.\s]+/g, ' ').trim())
    for (const m of t.matchAll(SHOT_NAMED_RE)) keys.add(m[1].toLowerCase())
    for (const k of keys) seen.set(k, (seen.get(k) ?? 0) + 1)
  }
  return [...seen.values()].some((n) => n >= 2)
}

interface ProjectLibraryRef {
  name: string
  mention: string
  hasImage: boolean
}

/** `checked` is false when `/agent/library` did not answer, so callers can tell "no items" from "unknown". */
export async function fetchProjectLibraryRefs(
  ctx: OperationContext,
  projectId: string
): Promise<{ refs: ProjectLibraryRef[]; checked: boolean }> {
  try {
    const res = await ctx.desktop().get<{ items?: Array<Record<string, unknown>> }>('/agent/library', { projectId })
    if (!Array.isArray(res?.items)) return { refs: [], checked: false }
    const out: ProjectLibraryRef[] = []
    for (const item of res.items) {
      const name = typeof item?.name === 'string' ? item.name.trim() : ''
      const mention = typeof item?.mention === 'string' ? item.mention.trim() : ''
      if (!name || !/^[@#]/.test(mention)) continue
      // The picture the app sends for a mention is `canonicalAssetId` (the image, else the sheet). `sourceAssetId` is the photo a
      // sheet was made from: it is never sent, so it alone is not a picture.
      const hasImage = Boolean(
        item.canonicalAssetId || item.canonical_asset_id || item.imageAssetId || item.image_asset_id || item.sheetAssetId || item.sheet_asset_id
      )
      out.push({ name, mention, hasImage })
    }
    return { refs: out, checked: true }
  } catch {
    return { refs: [], checked: false }
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Library items WITH a picture that the prompt names as a whole word but never @mentions. Standalone mood/landscape B-roll returns []. */
export function findUnusedLibraryRefs(prompt: string, items: readonly ProjectLibraryRef[]): ProjectLibraryRef[] {
  if (!items.length || !prompt.trim()) return []
  return items
    .filter((item) => {
      if (!item.hasImage || item.name.length < 2) return false
      // "detective_cole" and "Detective Cole" are one name, exactly as the app matches a mention.
      const words = item.name.split(/[\s_-]+/).filter(Boolean).map(escapeRegExp)
      if (words.length === 0) return false
      return new RegExp(`(?<![@\\w])${words.join('[\\s_-]*')}(?!\\w)`, 'i').test(prompt)
    })
    .slice(0, 5)
}

/** The app's mention key (`reference-composer.ts` `normToken`): lowercase, `_` `-` and spaces dropped, the sigil kept. */
function normMention(s: string): string {
  return s.toLowerCase().replace(/[\s_-]+/g, '')
}

/** The app's token grammar (`reference-composer.ts` `TOKEN_RE`): a sigil opens a token only at a boundary, interior dots belong to it. */
const MENTION_TOKEN_RE = /(?<![\w.@#])([@#])([\w-]+(?:\.[\w-]+)*)/g

/**
 * A colour, not a tag: CSS length (3, 4, 6, 8) AND a digit or one repeated letter (`#c8ff00`, `#fff`, `#000000`).
 * `#cafe`, `#ace`, `#dad`, `#bed`, `#fade` are hex-shaped words with no digit: with no Library to say otherwise they stay
 * mentions, as `reference-composer.ts` resolves before it ever calls a token a colour.
 */
export function isStandaloneHexColorTag(token: string): boolean {
  // The WHOLE token must be the colour: `bad-guy`, `fab.look` and `facade` are words, never sliced down to a hex prefix.
  const body = token.startsWith('#') ? token.slice(1) : token
  return /^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(body) && (/\d/.test(body) || /^(.)\1+$/i.test(body))
}

/**
 * The Library-less answer to "does this text point at an image": any `@`/`#` token that is not a `#` colour or an
 * `@VID-…` / `@AUD-…` / `@SHOT-…` clip code. The ONE copy: the desktop Studio Agent guard calls this, so the two cannot drift.
 */
export function hasRawAnchoredImageMention(text: string): boolean {
  for (const m of text.matchAll(MENTION_TOKEN_RE)) {
    const [, sigil, token] = m
    if (sigil === '#' && isStandaloneHexColorTag(token)) continue
    if (sigil === '@' && /^(?:VID|AUD|SHOT)-[A-Z0-9]+$/i.test(token)) continue
    return true
  }
  return false
}

/**
 * True when the prompt really points at an image. With a checked Library, only a Library item that has a picture and
 * whose mention the prompt writes (matched by the app's key, so `@DetectiveCole` is `detective_cole`) counts: a hex
 * colour, a clip code or an item with no picture never does. Without one, `@VID-V1` / `@AUD-…` / `@SHOT-…` codes and
 * colours are stripped and any remaining sigil token counts.
 */
export function hasAnchoredImageMention(
  prompt: string,
  libraryRefs?: readonly ProjectLibraryRef[],
  libraryChecked = false
): boolean {
  if (libraryChecked) {
    const wanted = new Set((libraryRefs ?? []).filter((item) => item.hasImage && item.mention).map((item) => normMention(item.mention)))
    if (wanted.size === 0) return false
    for (const m of prompt.matchAll(MENTION_TOKEN_RE)) {
      if (wanted.has(normMention(`${m[1]}${m[2]}`))) return true
    }
    return false
  }
  return hasRawAnchoredImageMention(prompt)
}

const noAssetMatching = (ref: string): string =>
  `No asset matching "${ref}" in this project. Codes resolve at call time — ` +
  `call slates_list_assets (search: "${ref}") to see what actually exists, then pass the exact code or id. Never guess.`

/**
 * What `resolveAssetRefs` returns. `id(ref)` and `row(ref)` throw the teaching
 * error instead of handing back undefined, so a caller cannot reach a bare
 * TypeError the way `.id(ref)` did on a blank ref (2026-11-24).
 * `scripts/image-op-guards-check.mjs` refuses `.id(…)` in the ops.
 */
export class AssetRefs extends Map<string, ResolvedAssetRef> {
  row(ref: string): ResolvedAssetRef {
    const row = this.get(ref)
    if (!row) throw new Error(noAssetMatching(ref))
    return row
  }
  id(ref: string): string {
    return this.row(ref).id
  }
}

/**
 * Resolve asset references that may be UUIDs OR badge codes ("IMG-A8",
 * "vid-v3", bare "A8"). Codes resolve against the project's asset list AT
 * CALL TIME — never a stale mapping from earlier in a conversation. The
 * user creates assets in the Slates UI mid-chat; an agent that guesses or
 * reuses a nearby UUID for a code it never looked up burns real dollars on
 * the wrong start frame (observed live: "use A8" generated from A5).
 * Unknown codes and blank refs throw a teaching error, and so does a UUID that
 * is not in the named project: an id copied from another project never reaches
 * a route as this project's asset. Two cases let a UUID through for the route
 * to validate: no project was named (the route falls back to the open one), or
 * the caller says the reference may cross projects (`anyProject`, a timeline
 * clip, the one cross-project reference Slates allows).
 */
export async function resolveAssetRefs(
  ctx: OperationContext,
  projectId: string | undefined,
  refs: string[],
  scope: { anyProject?: boolean } = {}
): Promise<AssetRefs> {
  const out = new AssetRefs()
  if (refs.some((r) => typeof r === 'string' && r.trim().length === 0)) {
    throw new Error('An asset reference is blank. Pass an asset code (IMG-A8) or id: call slates_list_assets to see what exists.')
  }
  const pending = [...new Set(refs.filter((r) => typeof r === 'string'))]
  if (pending.length === 0) return out
  const { assets } = await ctx.desktop().get<{ assets: unknown[] }>('/agent/assets', { projectId })
  const rawList = (assets ?? []) as Array<Record<string, unknown>>
  const rawById = new Map(rawList.map((a) => [String(a.id).toLowerCase(), a]))
  const rows = rawList.map(compactAsset)
  const byId = new Map(rows.map((a) => [String(a.id).toLowerCase(), a]))
  const byCode = new Map(
    rows.filter((a) => a.code).map((a) => [String(a.code).toUpperCase(), a])
  )
  for (const ref of pending) {
    const raw = ref.trim()
    if (UUID_RE.test(raw)) {
      const row = byId.get(raw.toLowerCase())
      const rawRow = rawById.get(raw.toLowerCase())
      if (!row && projectId && !scope.anyProject) throw new Error(noAssetMatching(ref))
      out.set(ref, {
        id: raw,
        code: row ? ((row.code as string | null) ?? null) : null,
        label: row ? ((row.label as string | null) ?? null) : null,
        note: assetNoteOf(rawRow),
        filePath: assetPathOf(rawRow),
        model: assetModelOf(rawRow),
      })
      continue
    }
    let row = byCode.get(raw.toUpperCase())
    if (!row && /^[AVS]\d+$/i.test(raw)) {
      // Bare "A8" / "V3" / "S1" — expand to the full badge family.
      const norm = raw.toUpperCase()
      const prefixed = norm.startsWith('A') ? `IMG-${norm}` : norm.startsWith('V') ? `VID-${norm}` : `AUD-${norm}`
      row = byCode.get(prefixed)
    }
    if (!row) throw new Error(noAssetMatching(ref))
    const rawRow = rawById.get(String(row.id).toLowerCase())
    out.set(ref, {
      id: String(row.id),
      code: (row.code as string | null) ?? null,
      label: (row.label as string | null) ?? null,
      note: assetNoteOf(rawRow),
      filePath: assetPathOf(rawRow),
      model: assetModelOf(rawRow),
    })
  }
  return out
}

/** "first frame: IMG-A8 — Untitled" echo lines for generation results. */
export function describeResolvedRefs(
  refInputs: Array<{ ref: string; role: string }>,
  resolved: Map<string, ResolvedAssetRef>
): string {
  if (refInputs.length === 0) return ''
  const lines = refInputs.map(({ ref, role }) => {
    const r = resolved.get(ref)
    if (!r) return `${role}: ${ref}`
    const name = r.code ?? r.id
    return `${role}: ${name}${r.label ? ` — ${r.label}` : ''}`
  })
  return `References used: ${lines.join('; ')}.`
}

// ── Reference preview helper ────────────────────────────────────
// When a generation accepts asset ids as references (first/last frame,
// ingredients, source video), the confirm gate inlines those assets so the
// calling LLM literally sees what it's working with before committing
// spend. Images come back as one base64 each; videos come back as N
// evenly-spaced keyframes (default 3). Each preview carries the asset's
// short code + label so the LLM can name them in chat using the same
// vocabulary the user sees on the gallery badge.

interface ReferencePreview {
  // Human-readable reference for chat ("IMG-A12 — Beach Sunset").
  ref: string
  role: string
  images: Array<{ data: string; mimeType: string }>
  meta: {
    asset_id: string
    code: string | null
    label: string | null
    type: 'image' | 'video'
    file_path: string
    frame_count?: number
  }
}

export function formatRef(asset: { asset_id: string; code: string | null; label: string | null }): string {
  if (!asset.code) return asset.asset_id
  return asset.label ? `${asset.code} — ${asset.label}` : asset.code
}

async function previewAsset(
  ctx: OperationContext,
  id: string,
  type: 'image' | 'video',
  role: string,
  videoFrameCount = 3
): Promise<ReferencePreview> {
  const desktop = ctx.desktop()
  if (type === 'image') {
    const r = await desktop.get<{
      asset_id: string
      code: string | null
      label: string | null
      file_path: string
      data: string
      mimeType: string
      bytes: number
    }>('/agent/assets/image', { id })
    return {
      ref: formatRef(r),
      role,
      images: [{ data: r.data, mimeType: r.mimeType }],
      meta: {
        asset_id: r.asset_id,
        code: r.code,
        label: r.label,
        type: 'image',
        file_path: r.file_path,
      },
    }
  }
  const r = await desktop.get<{
    asset_id: string
    code: string | null
    label: string | null
    file_path: string
    duration_seconds: number
    frames: Array<{ data: string; mimeType: string; timestamp_seconds: number; bytes: number }>
  }>('/agent/assets/video-frames', { id, count: videoFrameCount })
  return {
    ref: formatRef(r),
    role,
    images: r.frames.map((f) => ({ data: f.data, mimeType: f.mimeType })),
    meta: {
      asset_id: r.asset_id,
      code: r.code,
      label: r.label,
      type: 'video',
      file_path: r.file_path,
      frame_count: r.frames.length,
    },
  }
}

/** The sheet tools' seat before they followed the default image model (2026-12-06). */
const PREVIOUS_SHEET_MODEL = 'gpt-image-2-6-sunburst' satisfies ImageModelId

/**
 * The seat a sheet call runs on, on this desktop. Only a desktop advertising
 * `sheet-tool-seedream` renders a sheet on Seedream 5.5. An older one picks its
 * own previous seat for an unnamed call, so that is what gets quoted; a call
 * that names Seedream 5.5 is refused with the update message.
 */
export async function sheetSeatFor(
  desktop: Pick<SlatesDesktopClient, 'requireCapability' | 'hasCapability'>,
  tool: 'character-sheet' | 'environment-plate',
  named: ImageModelId | undefined
): Promise<{ model: ImageModelId; note: string }> {
  const model = named ?? (toolModelFor(tool) as ImageModelId)
  if (model !== 'seedream-5-5') return { model, note: '' }
  if (named) {
    await desktop.requireCapability('sheet-tool-seedream', 'Seedream 5.5 sheets')
    return { model, note: '' }
  }
  if (await desktop.hasCapability('sheet-tool-seedream')) return { model, note: '' }
  return {
    model: PREVIOUS_SHEET_MODEL,
    note: `${PREVIOUS_SHEET_MODEL} renders this sheet: this Slates desktop predates Seedream 5.5 sheets. Update Slates to run them.`,
  }
}

/** The Library item a character sheet is for, as the app holds it. What it is, a character, a place or a prop, is its category's to say. */
export async function sheetItem(ctx: OperationContext, input: { characterId: string; projectId: string }) {
  const { items, categories } = await ctx.desktop().get<{
    items?: Array<{ id: string; categoryId?: string; name?: string; description?: string; canonicalAssetId?: string | null; sourceAssetId?: string | null }>
    categories?: Array<{ id: string; template?: string | null }>
  }>('/agent/library', { projectId: input.projectId })
  const item = items?.find((i) => i.id === input.characterId)
  return item && { ...item, isCharacter: categories?.find((c) => c.id === item.categoryId)?.template === 'person' }
}

/**
 * How many input images a character sheet sends, as slate's character-sheets.ts
 * assembles them: the item's current picture, the base image and the source it
 * was first made from, each once.
 */
export async function characterSheetInputCount(
  ctx: OperationContext,
  input: { characterId: string; projectId: string; baseAssetId: string }
): Promise<number> {
  const item = await sheetItem(ctx, input)
  return new Set([item?.canonicalAssetId, input.baseAssetId, item?.sourceAssetId].filter(Boolean)).size
}

/**
 * The confirm gate both sheet ops share, the same two triggers as `slates_generate_image`. It quotes the key
 * slate's sheet-render.ts bills, input images included on a seat that bills each one. Returns the quote to
 * send back, or null when the op may run.
 */
export async function sheetConfirmGate(
  ctx: OperationContext,
  input: { baseAssetId?: string; confirm?: boolean; approvedCredits?: number },
  { model, note }: { model: ImageModelId; note: string },
  inputImageCount: () => Promise<number>
): Promise<OperationResult | null> {
  const inputImages = billsEachInputImage(model) ? await inputImageCount() : 0
  const costKey = imageCostKey(model, defaultImageResolutionFor(model), SHEET_TOOL_GPT_QUALITY, SHEET_TOOL_ASPECT_RATIO, inputImages)
  const { credits, list } = await priceOf(ctx, costKey, { inProject: true })
  const requested = requestedCredits(ctx, input)
  if (requested != null && list > requested) return toolPriceChanged(`${model} sheet`, requested, { credits: list, costKey })
  if (!asksFirst(ctx, input, credits > CONFIRM_CREDITS || !!input.baseAssetId)) return null
  const previews = input.baseAssetId ? await previewAssets(ctx, [{ id: input.baseAssetId, type: 'image', role: 'base image' }]) : []
  return {
    text:
      `Pre-flight for ${model} (${costKey}): ${fmtCredits(credits)}.` +
      (previews.length ? ` Base image attached above: ${previews[0].ref}.` : '') +
      (inputImages > 1 ? ` The price counts ${inputImages} input images: this item's own pictures are sent with the base image.` : '') +
      (note ? ` ${note}` : '') +
      ` Re-call with confirm=true, approvedCredits=${list} once the user has OK'd this spend.`,
    images: previews.flatMap((p) => p.images),
    data: {
      requires_confirm: true,
      model,
      variant: costKey,
      estimated_cents: credits,
      estimated_credits: credits,
      approvedCredits: list,
      references: previews.map((p) => ({ role: p.role, ref: p.ref, asset_id: p.meta.asset_id, code: p.meta.code, label: p.meta.label, type: p.meta.type })),
    },
  }
}

export async function previewAssets(
  ctx: OperationContext,
  refs: Array<{ id: string; type: 'image' | 'video'; role: string }>
): Promise<ReferencePreview[]> {
  // Sequential — desktop is local, parallel buys nothing and the order
  // matters for the confirm-gate text (first frame, last frame, ingredients...).
  const out: ReferencePreview[] = []
  for (const r of refs) {
    try {
      out.push(await previewAsset(ctx, r.id, r.type, r.role))
    } catch (err) {
      // Best-effort previews — a missing frame shouldn't block the gen,
      // but flag it so the agent sees the gap.
      out.push({
        ref: `[unavailable] ${r.id}`,
        role: r.role,
        images: [],
        meta: {
          asset_id: r.id,
          code: null,
          label: null,
          type: r.type,
          file_path: '',
        },
      })
      void err
    }
  }
  return out
}

import { SlatesDesktopClient } from '../clients/desktop.js'
import { type AspectRatio, GPT_BACKGROUNDS, GPT_QUALITY_TIERS, IMAGE_RESOLUTIONS, type ImageResolution, promptLengthError, type VideoResolution } from '../prompts/model-capabilities.js'
import { CAMERA_MOVE_BUCKETS, SHOT_SIZE_BUCKETS, SPEECH_RATE } from '../prompts/shot-grammar.js'
import { ATTACHMENT_ROLE_DESCRIPTION, ORDERED_ATTACHMENT_ROLES, type OrderedAttachmentRole, SCRIPT_FIELD_DESCRIPTION, SCRIPT_TEXT_FIELDS, type ScriptTextField, type ShotParams } from '../prompts/shot-spec.js'
import { describeResolvedRefs, resolveAssetRefs } from './asset-refs.js'
import { AUDIO_MODELS, isTtsModel, TTS_MODELS } from './audio-keys.js'
import { uncountedShots } from './film-craft.js'
import { assertImageCapabilities, type Clarification, desktopModelId, gptQualityWhy, IMAGE_ASPECT_RATIOS, IMAGE_MODELS, imageBackgroundWhy, isGptImageModel, needsSeedance26Desktop, type ParamUse, refuseDropped, takesBackgroundMode } from './image-keys.js'
import { ok, type OperationContext, type OperationResult, requireProjectIds, zEnum } from './op-contract.js'
import { assertBatch, assertVideoCapabilities, BATCH_DESCRIBE, draftResolution, droppedVideoParams, SHOT_SPOKEN_FIELDS, silentVideoModels, spokenTextByAssetId, spokenTextMisalignment, VIDEO_ASPECT_RATIOS, VIDEO_MODELS, VIDEO_RESOLUTIONS } from './video-keys.js'
import { z } from 'zod/v3'

/**
 * The Shot a ref names, read at most once per call. A SHOT-A code is unique only
 * within its project, so it resolves against `projectId` whenever the caller has
 * one, and a Shot that lives in another project is refused rather than edited,
 * priced or billed.
 */
export function shotReader(desktop: SlatesDesktopClient, ref: string, projectId?: string): () => Promise<ShotDetail> {
  let read: Promise<ShotDetail> | undefined
  return () =>
    (read ??= desktop
      .get<{ shot: ShotDetail }>('/agent/shots/get', projectId ? { id: ref, projectId } : { id: ref })
      .then(({ shot }) => {
        // The desktop resolves UUIDs globally. Only the returned row can prove ownership.
        if (projectId) requireProjectIds(projectId, 'Shot', [shot.id], shot.projectId ? [shot] : [])
        return shot
      }))
}

/** What `/agent/shots` returns per row. Cheap on purpose: no composition, so no
 *  reference list — which is exactly why a listing quote is a floor. */
export interface ShotSummary {
  id: string
  /** `SHOT-A1` — the address the user sees on the row. */
  code: string | null
  name: string
  model: string | null
  authoredFor: string | null
  rawPrompt: string
  params: Record<string, unknown>
  referenceCount: number
  // The script layer. Read, edited and counted; NEVER sent to a model.
  speaker: string | null
  line: string | null
  delivery: string | null
  action: string | null
  prop: string | null
  shotSize: string | null
  camera: string | null
  continues: boolean
  /** Cuts inside this ONE generation. Rhythm is counted in cuts, money in
   *  generations, and Seedance 2.5 deliberately decouples them. */
  cuts: number
  runtimeSeconds: number | null
  /** Where it sits on the board, so a listing is ARRANGED rather than flat. */
  sceneId: string | null
  sceneName: string | null
  position: number | null
  /** Where the window puts it on the board ("2C": scene number, slot letter). Absent from a desktop older than 1.6.1. */
  place?: string | null
  /** Its slots on the board. */
  frameIds?: string[]
}

/**
 * The variety report the desktop computes across a set of Shots.
 *
 * 🔑 IT ARRIVES IN THE RESULT, NOT BEHIND A GUIDE FETCH. Measured on the
 * 2026-08-30 eval harness: a rule inlined into an op moved compliance from 0/8
 * to 30/32, while the same guidance behind `slates_get_prompting_guide` sat at
 * 13% before and after. A variety skill alone would not be read.
 */
export interface VarietyReport {
  cuts: number
  generations: number
  runtimeSeconds: number | null
  cutsWithoutDuration: number
  shotSizes: Array<{ bucket: string; count: number }>
  cameraMoves: Array<{ bucket: string; count: number }>
  runs: Array<{ dimension: string; bucket: string; length: number; from: number }>
  overLongLines: Array<{
    shotId: string
    words: number
    requiredWpm: number
    durationSeconds: number
  }>
  words: number
  wordBudget: number | null
}

/** What `/agent/shots/get` returns: the summary PLUS the composition. */
export interface ShotDetail extends ShotSummary {
  projectId: string
  composedPrompt: string
  references: Array<{
    kind: string
    number: number
    groupKind?: string | null
    durationSeconds: number | null
    assetId?: string | null
    code?: string | null
    label?: string | null
    note?: string | null
    filePath?: string | null
    model?: string | null
  }>
  firstFrameAssetId?: string | null
  lastFrameAssetId?: string | null
  /** The Library items its prompt names: characterIds, environmentIds, styleIds. */
  mentions?: Record<string, string[]>
  missing: unknown
  unresolvedTokens: string[]
  generationIds: string[]
  /** The bill-deciding params AFTER the per-model clamp — quote from these, not
   *  from `params`, or the quote can differ from what the request sends. */
  firesWith: {
    videoResolution: string | null
    imageResolution: string | null
    duration: number | null
    audioDurationSeconds: number | null
  }
  /** Why this Shot cannot be quoted or fired yet. Null when it can. */
  blocked: string | null
}

/**
 * The variety strip, in words. GENERATED from the report — never hand-typed,
 * and never a judgement: it states what is there and stops.
 *
 * 🔑 IT RIDES THE OP RESULT, NOT A SKILL. Measured on the 2026-08-30 eval
 * harness: a rule inlined into an op description moved compliance from 0/8 to
 * 30/32, while the same guidance behind `slates_get_prompting_guide` sat at 13%
 * before and 13% after. Guidance the agent must CHOOSE to fetch does not reach
 * it — so the counts arrive in the result it is already reading.
 *
 * Slates counts; the agent judges. No suggested shot size, no auto-varied
 * camera, no "we changed this for you".
 */
export function describeVarietyReport(v: VarietyReport | null | undefined): string {
  if (!v || v.cuts === 0) return ''
  const parts: string[] = []
  const topSize = v.shotSizes.find((b) => b.bucket !== 'other')
  if (topSize && topSize.count >= 2) parts.push(`${topSize.count}/${v.cuts} ${topSize.bucket}`)
  const topMove = v.cameraMoves.find((b) => b.bucket !== 'other')
  if (topMove && topMove.count >= 2) parts.push(`${topMove.count} ${topMove.bucket}`)
  for (const run of v.runs) parts.push(`${run.length} ${run.bucket} in a row`)
  // 🚨 TWO DENOMINATORS, NAMED. Rhythm is counted in CUTS and money in
  // GENERATIONS; several cuts routinely live inside one generation.
  const head =
    `${v.generations} generation(s) · ${v.cuts} cut(s) · ` +
    `${v.runtimeSeconds == null ? 'no runtime yet' : `${v.runtimeSeconds}s`}` +
    (v.cutsWithoutDuration > 0 ? ` (${v.cutsWithoutDuration} cut(s) have no duration)` : '')
  const variety = parts.length > 0 ? `\nVARIETY: ${parts.join(' · ')}` : ''
  const words =
    v.words > 0
      ? `\nWORDS: ${v.words} written` +
        (v.wordBudget != null
          ? `, ~${v.wordBudget} fit the runtime at ${SPEECH_RATE.conversational.wpm} wpm` +
            ` (measured across ${SPEECH_RATE.conversational.n} real ads)`
          : '')
      : ''
  const overLong =
    v.overLongLines.length > 0
      ? `\n⚠ ${v.overLongLines.length} line(s) cannot fit their cut at ANY plausible delivery` +
        ` (over ${SPEECH_RATE.ceiling.wpm} wpm, the fastest read in the corpus).` +
        ` Split the line or merge the cut — slates_split_shot / slates_merge_shots.`
      : ''
  return `${head}${variety}${uncountedShots(v)}${words}${overLong}`
}

/** A Shot sent to a route that reads its own code. Named with a project, its row must belong there; without one the app reads the
 *  code as it writes, so a code another project also uses is never settled here first. */
export const namedShot = async (desktop: SlatesDesktopClient, ref: string, projectId?: string): Promise<string> =>
  projectId ? (await shotReader(desktop, ref, projectId)()).id : ref

export interface DesktopShotQuote {
  /** Where the takes will land. Absent from an older desktop. */
  project?: { id: string; name: string }
  fingerprint: string
  items: Array<{ shotId: string; name: string; code: string | null; model: string | null; prompt: string; cost: number | null; credits: number | null; blocked: string | null }>
  total: number
  largest: number
  unpriced: number
}

/** A write has already landed. A missing or failed quote never changes its result. */
export async function shotWritePrice(
  desktop: ReturnType<OperationContext['desktop']>,
  shots: ReadonlyArray<Record<string, unknown> | null | undefined>,
  projectId?: string,
): Promise<string> {
  const shotIds = [...new Set(shots.flatMap(shot => typeof shot?.id === 'string' ? [shot.id] : []))]
  if (!shotIds.length) return ''
  try {
    if (!await desktop.hasCapability('board-quote')) return ''
    projectId ??= shots.find(shot => typeof shot?.projectId === 'string')?.projectId as string | undefined
    projectId ??= (await desktop.get<{ shot: ShotDetail }>('/agent/shots/get', { id: shotIds[0] })).shot.projectId
    const quote = await desktop.quote<DesktopShotQuote>('/agent/shots/quote', 'input', { projectId, shotIds })
    const items = quote.items.filter(item => item.model && shotIds.includes(item.shotId))
    const many = items.length > 5
    const lines = items.flatMap(item => {
      const name = item.code ?? item.name ?? item.shotId
      const credits = !many && item.credits != null ? `${item.credits} credits` : null
      const what = [credits, item.blocked].filter(Boolean).join('. ')
      return what ? [`${name}: ${what}`] : []
    })
    // The desktop's total is in cost units. Only the item credits are in the user's units.
    if (many) {
      const credits = items.reduce((sum, item) => sum + (item.credits ?? 0), 0)
      if (credits > 0) lines.unshift(`${credits} credits for the set (priced Shots)`)
    }
    return lines.length ? `\nShot price: ${lines.join('; ')}` : ''
  } catch {
    return ''
  }
}

// ── Prompting guides (local lookup — no transport) ──────────────

// Model-id → guide-name aliasing. Order matters: kling-mc-* (motion
// transfer) must match before the generic kling-v3* check.
// ── Shots — the prompt bar, serialized ──────────────────────────
//
// A Shot is a NAMED generation recipe: what to make, with what, on which model,
// at what settings. It exists to remove one pipeline constraint from this
// surface — `slates_add_frame` requires a non-null `assetId`, so an agent could
// not plan a shot before its image existed. A Shot takes no asset at all.
//
// 🚨 IT STORES A RAW PROMPT AND REFERENCES, NEVER A COMPOSED PROMPT. The
// composer is the only thing that numbers anything; a stored "image 3" is a lie
// the moment a reference moves. `slates_get_shot` returns the composed prompt so
// the agent can audit its own work through the exact resolver the request uses.

/** Role → its `string[]` param, GENERATED from the role list. Never hand-typed:
 *  `attachmentRoles`/`shot-spec` is the ONE role list, and a sixth role has to
 *  appear here without anyone remembering to add it. */
function shotRefShape(described: boolean): {
  [K in OrderedAttachmentRole]: z.ZodOptional<z.ZodArray<z.ZodString>>
} {
  return Object.fromEntries(
    ORDERED_ATTACHMENT_ROLES.map((role) => [
      role,
      described
        ? z
            .array(z.string())
            .optional()
            .describe(`${ATTACHMENT_ROLE_DESCRIPTION[role]} UUIDs or badge codes ("IMG-A8").`)
        : z.array(z.string()).optional(),
    ])
  ) as { [K in OrderedAttachmentRole]: z.ZodOptional<z.ZodArray<z.ZodString>> }
}

const SHOT_REFS_LEAD =
  'Attachments by ROLE, ordered within each role. The role decides the sentence the model is told, so a subject reference and a plain one are not interchangeable.'

export const shotRefsSchema = z.object(shotRefShape(true)).optional().describe(SHOT_REFS_LEAD)

/**
 * 🚨 THE SAME SHAPE, DESCRIBED ONCE.
 *
 * `params`, `refs` and the script fields are identical across create / update /
 * duplicate, and `zodToJsonSchema` inlines every description into all three —
 * 2.7 KB of the same prose, three times, in the desktop's prompt-cached prefix
 * on every turn. `slates_create_shot` is the op that documents the shape and it
 * is always in context beside these; repeating the table here bought nothing
 * but bytes. The Zod ENUMS stay on both, so enforcement is unchanged — only the
 * prose is deduplicated.
 */
const SEE_CREATE_SHOT = 'Same shape as slates_create_shot — see it for what each field means. '

export const shotRefsSchemaTerse = z
  .object(shotRefShape(false))
  .optional()
  .describe(SEE_CREATE_SHOT + SHOT_REFS_LEAD)

// The full ratio vocabulary a Shot can hold — image OR video, because a Shot is
// any generation. Per-model narrowing happens at save time through
// `assertShotCapabilities`, the same gates the generate ops run.
const SHOT_ASPECT_RATIOS = [...new Set([...VIDEO_ASPECT_RATIOS, ...IMAGE_ASPECT_RATIOS])]

// 🚨 THE PER-MODEL CAPABILITY TABLES ARE DELIBERATELY NOT REPEATED HERE.
// `slates_generate_video`'s param descriptions already carry them and are always
// in context on both surfaces; embedding them again — in three shot ops, each
// taking these same params — would put FOUR more copies of a table that grows on
// every model addition into the desktop's cached prefix. Measured: it was 15.3%
// of the whole tool surface, almost all of it those three strings.
// The vocabulary is still ENFORCED (a Zod enum built from MODEL_CAPABILITIES),
// and the per-model narrowing is enforced by `assertShotCapabilities` at save
// time — which is stronger than prose, not weaker.
//
/** Settings old Shots still hold that no model reads, so a caller is refused them by name like any other unknown field. */
type UnreadShotParam = 'quality' | 'audioLanguage' | 'audioAccent' | 'generateMusic' | 'audioMultilingual' | 'cameraControls'

// 🚨 EVERY `ShotParams` FIELD A MODEL READS, OR A COMPILE ERROR: `satisfies`
// makes the next new param fail to build until it is declared here.
function shotParamsShape(described: boolean): z.ZodRawShape {
  const d = <T extends z.ZodTypeAny>(node: T, text: string): T =>
    (described ? node.describe(text) : node) as T
  return {
    aspectRatio: d(
      zEnum(SHOT_ASPECT_RATIOS).optional(),
      'Validated against the model; see slates_generate_video.'
    ),
    duration: d(
      z.number().int().min(1).max(360).optional(),
      'Seconds, video models only. Audio takes audioDurationSeconds; TTS uses text length.'
    ),
    videoResolution: d(
      zEnum(VIDEO_RESOLUTIONS).optional(),
      'Validated against the model when the Shot is saved.'
    ),
    imageResolution: d(z.enum(IMAGE_RESOLUTIONS).optional(), 'Image models only.'),
    gptQuality: d(z.enum(GPT_QUALITY_TIERS).optional(), `${IMAGE_MODELS.filter(isGptImageModel).join(', ')} only.`),
    gptBackground: d(z.enum(GPT_BACKGROUNDS).optional(), 'GPT Image, Nano Banana 3, Seedream 5.5.'),
    detachedVoiceCharacterIds: z.array(z.string()).optional().describe('Character voices removed from this recipe.'),
    imageQuantity: d(z.number().int().min(1).max(10).optional(), 'Image models only.'),
    negativePrompt: d(z.string().optional(), 'GPT Image only.'),
    sound: d(z.boolean().optional(), `false = a silent take, on ${silentVideoModels()}.`),
    seedanceDraft: d(z.boolean().optional(), 'Make a finishable 480p preview on Seedance 2.5 or Kling 4.5 Preview.'),
    batch: d(z.boolean().optional(), BATCH_DESCRIBE),
    seedanceFace: d(
      z.boolean().optional(),
      "Seedance only — a reference shows an AI character's face; without it faces are blocked. The estimate prices it."
    ),
    audioDurationSeconds: d(
      z.number().int().min(1).max(120).optional(),
      'Audio Shots only. On seed-audio-1.5 the requested duration IS the bill.'
    ),
    // The TTS voice — the same three fields slates_generate_audio takes, so a
    // Shot is the audio call, serialized. Exactly one of them, enforced at fire.
    voiceId: d(z.string().optional(), `${TTS_MODELS.join(' / ')}: preset voiceId (slates_list_voices).`),
    voiceReferenceAssetId: d(z.string().optional(), 'inworld-tts-2: audio asset to clone.'),
    voiceDescription: d(z.string().optional(), 'inworld-tts-2: the voice in words.'),
    gridMode: d(z.enum(['off', '2x2', '3x3']).optional(), 'Image models: a grid of takes in one picture.'),
    multiShot: d(z.boolean().optional(), 'Legacy multi-shot flag.'),
    multiShotSegments: z
      .array(z.object({ prompt: z.string(), duration: z.number(), camera: z.string(), shotSize: z.string() }))
      .nullable()
      .optional(),
    audioLoop: d(z.boolean().optional(), 'eleven-sfx: seamless loop.'),
    audioPromptInfluence: d(z.number().min(0).max(1).optional(), 'eleven-sfx: how literally the prompt is followed.'),
  } satisfies Record<Exclude<keyof ShotParams, UnreadShotParam>, z.ZodTypeAny>
}

export const shotParamsSchema = z.object(shotParamsShape(true)).optional()

export const shotParamsSchemaTerse = z
  .object(shotParamsShape(false))
  .optional()
  .describe(SEE_CREATE_SHOT + 'Generation settings for the Shot.')

/**
 * The script layer, as op params — GENERATED from `SCRIPT_FIELD_DESCRIPTION`.
 *
 * 🚨 THE PROSE IS NEVER HAND-TYPED HERE. `shot-spec.ts` owns what each field
 * MEANS, with `satisfies Record<ScriptField, string>` making a ninth field a
 * compile error in the descriptions too. An op that spelled these out would
 * ship a field with no explanation — the same failure as a column nothing
 * renders.
 *
 * Script fields supply prompt prose when no authored prompt exists (shot-spec.ts).
 */
function shotScriptShape(described: boolean): z.ZodRawShape {
  const text = Object.fromEntries(
    SCRIPT_TEXT_FIELDS.map((field) => [
      field,
      described
        ? z.string().max(2000).nullable().optional().describe(SCRIPT_FIELD_DESCRIPTION[field])
        : z.string().max(2000).nullable().optional(),
    ])
  ) as { [K in ScriptTextField]: z.ZodOptional<z.ZodNullable<z.ZodString>> }
  return {
    ...text,
    recipeMode: z.enum(['script', 'custom']).optional().describe('Script mode compiles active words with production fields. Custom keeps the authored prompt exactly.'),
    promptScriptLine: z.string().nullable().optional().describe('The exact script line reviewed when authoring this custom prompt.'),
    continues: described
      ? z.boolean().optional().describe(SCRIPT_FIELD_DESCRIPTION.continues)
      : z.boolean().optional(),
  }
}

export const shotScriptSchema = shotScriptShape(true)

/** Same fields, described on `slates_create_shot` only — see SEE_CREATE_SHOT. */
export const shotScriptSchemaTerse = shotScriptShape(false)

/** The framing vocabulary an agent should know about — generated from the
 *  bucket lists so a seventh bucket cannot ship undescribed, and worded so it
 *  is unmistakably a COUNTING aid rather than a closed set. */
export const FRAMING_NOTE =
  `shotSize and camera are FREE TEXT and are never rejected or rewritten. ` +
  `They are bucketed only for the variety count — shot size into ` +
  `${SHOT_SIZE_BUCKETS.join(' / ')}, camera into ${CAMERA_MOVE_BUCKETS.join(' / ')} — ` +
  `and anything unrecognised counts as "other", which is a fine answer.`

export interface ShotOpScript {
  recipeMode?: 'script' | 'custom'
  promptScriptLine?: string | null
  speaker?: string | null
  line?: string | null
  delivery?: string | null
  action?: string | null
  prop?: string | null
  shotSize?: string | null
  camera?: string | null
  continues?: boolean
}

/** What the caller actually sent for the script half, by omission. Same rule
 *  as `shotParamsPatch`: an `undefined` value is not an absent key, and a
 *  spread of undefineds is silent data loss on a merging route. */
export function shotScriptPatch(input: ShotOpScript): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const raw = input as Record<string, unknown>
  if (input.recipeMode === 'script' || input.recipeMode === 'custom') out.recipeMode = input.recipeMode
  if (typeof input.promptScriptLine === 'string' || input.promptScriptLine === null) out.promptScriptLine = input.promptScriptLine
  for (const field of SCRIPT_TEXT_FIELDS) {
    if (raw[field] !== undefined) out[field] = raw[field]
  }
  if (input.continues !== undefined) out.continues = input.continues
  return out
}

export interface ShotOpRefs {
  refs?: Partial<Record<OrderedAttachmentRole, string[]>>
  firstFrameAssetId?: string
  lastFrameAssetId?: string
  audioRefSpokenText?: string[]
  characterIds?: string[]
  environmentIds?: string[]
  styleIds?: string[]
}

export type ShotOpParams = Omit<ShotParams, 'aspectRatio' | 'videoResolution' | 'imageResolution' | UnreadShotParam>
  & { aspectRatio?: AspectRatio; videoResolution?: VideoResolution; imageResolution?: ImageResolution }

/**
 * The `params` half of a spec patch — ONLY the keys the caller actually named.
 *
 * 🚨 AN `undefined` VALUE IS NOT AN ABSENT KEY, AND THE DIFFERENCE IS SILENT
 * DATA LOSS. `/agent/shots/update` merges `params` one level deep so that
 * "anything you omit is left exactly as it was" — but a spread copies keys
 * whose value is `undefined` too, so a hand-built object listing all ten fields
 * overwrote the nine the caller never mentioned with `undefined`, and the
 * tolerant reader on the far side then dropped them. `params: { duration: 9 }`
 * silently cleared the aspect ratio, the resolution, the negative prompt and
 * the face route. Building the object by omission is what keeps that promise.
 *
 * ONE builder, three callers (create / update / duplicate) — the ten field
 * names were hand-listed twice before this, which is the same near-miss in
 * waiting.
 */
export function shotParamsPatch(p: ShotOpParams | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!p) return out
  for (const [k, v] of Object.entries(p)) if (v !== undefined) out[k] = v
  return out
}

/** `audioRefSpokenText` pairs by position with the audio references: the
 *  `slates_generate_video` rule, as a clarification before anything is written. */
export function checkSpokenTextAlignment(input: ShotOpRefs): OperationResult | null {
  const message = spokenTextMisalignment(input.refs?.['audio-reference'], input.audioRefSpokenText, SHOT_SPOKEN_FIELDS)
  return message ? ok({ requires_clarification: true, missing: [SHOT_SPOKEN_FIELDS.clips], message }) : null
}

/** Attached `audio-reference` asset ids already stored on a Shot (excluding character voices). */
export function storedAudioRefIds(shot: ShotDetail): string[] {
  const refs = (shot.references ?? []).filter(r => r.kind === 'audio' && r.groupKind === 'audio-ref')
  if (shot.missing || refs.some(r => !r.assetId)) throw new Error('Resolve missing Shot references before editing their spoken words.')
  return refs.map(r => r.assetId!)
}

/** Every asset reference a Shot input carries, flat, for one `resolveAssetRefs`
 *  pass. Derived from the role list so a new role resolves badge codes too. */
function shotRefInputs(input: ShotOpRefs & { params?: ShotOpParams; posterAssetId?: string | null }): Array<{ ref: string; role: string }> {
  const out: Array<{ ref: string; role: string }> = []
  for (const role of ORDERED_ATTACHMENT_ROLES) {
    for (const r of input.refs?.[role] ?? []) out.push({ ref: r, role })
  }
  if (input.firstFrameAssetId) out.push({ ref: input.firstFrameAssetId, role: 'first frame' })
  if (input.lastFrameAssetId) out.push({ ref: input.lastFrameAssetId, role: 'last frame' })
  if (input.params?.voiceReferenceAssetId) out.push({ ref: input.params.voiceReferenceAssetId, role: 'voice reference' })
  if (input.posterAssetId) out.push({ ref: input.posterAssetId, role: 'poster' })
  return out
}

/**
 * Op input → the `ShotSpec` shape the desktop stores.
 *
 * Badge codes resolve to ids HERE, at call time, against the project as it
 * stands — never a mapping remembered from earlier in the conversation. A Shot
 * that recorded a guessed id would look fine in a listing and compose to
 * something else entirely.
 */
export async function buildShotSpecInput(
  ctx: OperationContext,
  projectId: string,
  input: ShotOpRefs & { prompt?: string; model?: string; params?: ShotOpParams; posterAssetId?: string | null }
): Promise<{ spec: Record<string, unknown>; refEcho: string; seatNote: string; posterAssetId: string | null | undefined }> {
  // The Shot is stored and drafted on the desktop under this id (`desktopModelId`).
  const seat = await desktopModelId(ctx.desktop(), input.model, `a Shot on ${input.model}`, input.params?.duration, {
    resolution: input.params?.imageResolution, backgroundMode: input.params?.gptBackground,
  })
  const refInputs = shotRefInputs(input)
  const resolvedRefs = await resolveAssetRefs(ctx, projectId, refInputs.map((r) => r.ref))
  const rid = (v: string | undefined): string | null => (v ? (resolvedRefs.get(v)?.id ?? v) : null)
  const refs: Record<string, string[]> = {}
  for (const role of ORDERED_ATTACHMENT_ROLES) {
    refs[role] = (input.refs?.[role] ?? []).map((v) => resolvedRefs.get(v)?.id ?? v)
  }
  // Positional in, KEYED out — the same re-keying `slates_generate_video` does,
  // and for the same reason: an index means different clips depending on how the
  // list was assembled, while an asset id cannot drift.
  const spoken = spokenTextByAssetId(refs['audio-reference'], input.audioRefSpokenText, SHOT_SPOKEN_FIELDS) ?? {}
  return {
    spec: {
      prompt: input.prompt,
      model: seat.model ?? null,
      // The prompt is recorded as written FOR this model. Swapping the model
      // later diverges from it and the desktop card says so — the prompt is
      // never rewritten (that is prompt enhancement, deleted 2026-08-01).
      authoredFor: seat.model ?? null,
      params: {
        ...shotParamsPatch(input.params),
        ...(input.params?.voiceReferenceAssetId ? { voiceReferenceAssetId: rid(input.params.voiceReferenceAssetId) } : {}),
      },
      mentions: {
        characterIds: input.characterIds ?? [],
        environmentIds: input.environmentIds ?? [],
        styleIds: input.styleIds ?? [],
      },
      refs,
      firstFrameAssetId: rid(input.firstFrameAssetId),
      lastFrameAssetId: rid(input.lastFrameAssetId),
      audioRefSpokenText: spoken,
    },
    refEcho: describeResolvedRefs(refInputs, resolvedRefs),
    seatNote: seat.note,
    // null resets the poster to its default; undefined leaves it alone.
    posterAssetId: input.posterAssetId === undefined ? undefined : rid(input.posterAssetId ?? undefined),
  }
}

/**
 * The spec fields the caller NAMED, read out of the COMPLETE spec `buildShotSpecInput` built from the whole
 * input. Only those go to a route that merges a partial spec over a stored one (`slates_update_shot`, and
 * `slates_create_shot` from a result), so anything the caller omitted is left exactly as it was.
 */
export function namedSpecPatch(
  input: ShotOpRefs & ShotOpScript & { prompt?: string; model?: string; params?: ShotOpParams },
  spec: Record<string, unknown>
): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  if (input.prompt !== undefined) patch.prompt = input.prompt
  if (input.model !== undefined) {
    // The built id: the one this desktop knows (`desktopModelId`).
    patch.model = spec.model
    // 🚨 `authoredFor` is NOT re-stamped on a model swap. The whole point of
    // recording it is that the prompt stays written for the model it was
    // written for — the grammars genuinely differ — so the card can say so.
  }
  if (input.params !== undefined) patch.params = spec.params
  // 🚨 ONLY THE ROLES THE CALLER NAMED. `buildShotSpecInput` always returns a
  // COMPLETE refs record, and the route merges one level deep — so sending all
  // five would clear every role the caller never mentioned. Clearing a role is
  // explicit: send `[]`.
  if (input.refs !== undefined) {
    const built = spec.refs as Record<string, string[]>
    const named: Record<string, string[]> = {}
    for (const role of ORDERED_ATTACHMENT_ROLES) {
      if (input.refs[role] !== undefined) named[role] = built[role]
    }
    if (Object.keys(named).length > 0) patch.refs = named
  }
  if (input.firstFrameAssetId !== undefined) patch.firstFrameAssetId = spec.firstFrameAssetId
  if (input.lastFrameAssetId !== undefined) patch.lastFrameAssetId = spec.lastFrameAssetId
  if (input.audioRefSpokenText !== undefined) patch.audioRefSpokenText = spec.audioRefSpokenText
  Object.assign(patch, shotScriptPatch(input))
  // Same rule for the three mention lists — naming one must not clear the
  // other two.
  {
    const built = spec.mentions as Record<string, string[]>
    const named: Record<string, string[]> = {}
    if (input.characterIds !== undefined) named.characterIds = built.characterIds
    if (input.environmentIds !== undefined) named.environmentIds = built.environmentIds
    if (input.styleIds !== undefined) named.styleIds = built.styleIds
    if (Object.keys(named).length > 0) patch.mentions = named
  }
  return patch
}

/**
 * A Shot's settings only some models read. One record holds every model's settings, so a setting of another kind of
 * model was saved, shown on the Shot and left out when it fired. `scripts/shot-voice-check.mjs` proves every row refuses.
 */
function droppedShotParams(model: string, p: ShotOpParams, attachments: number): Clarification | null {
  const image = (IMAGE_MODELS as readonly string[]).includes(model)
  const video = (VIDEO_MODELS as readonly string[]).includes(model)
  const audio = (AUDIO_MODELS as readonly string[]).includes(model)
  if (!image && !video && !audio) return null
  const voices = isTtsModel(model)
  const only = (param: string, set: boolean, consumed: boolean, readers: string): ParamUse =>
    ({ param, set, consumed, why: `${model} does not read it: it is for ${readers}.` })
  const seconds = audio && !voices ? ' On this model, pass audioDurationSeconds.' : ''
  return refuseDropped([
    only('aspectRatio', p.aspectRatio !== undefined, !audio, 'image and video models'),
    only('duration', p.duration !== undefined, video, `video models.${seconds}`),
    only('videoResolution', p.videoResolution !== undefined, video, 'video models'),
    only('imageResolution', p.imageResolution !== undefined, image, 'image models'),
    only('imageQuantity', (p.imageQuantity ?? 1) > 1, image, 'image models'),
    only('gridMode', p.gridMode !== undefined && p.gridMode !== 'off', image, 'image models'),
    { param: 'gptQuality', set: p.gptQuality !== undefined, consumed: isGptImageModel(model), why: gptQualityWhy(model) },
    { param: 'gptBackground', set: p.gptBackground !== undefined && p.gptBackground !== 'auto', consumed: takesBackgroundMode(model), why: imageBackgroundWhy(model) },
    {
      param: 'negativePrompt', set: !!p.negativePrompt?.trim(), consumed: isGptImageModel(model),
      why: `${model} has no field for it. Say in the prompt what you do want, or what to leave out.`,
    },
    only('audioDurationSeconds', p.audioDurationSeconds !== undefined, audio && !voices, 'seed-audio-1.5 and eleven-sfx'),
    only('voiceId', !!p.voiceId, voices, TTS_MODELS.join(' and ')),
    only('voiceReferenceAssetId', !!p.voiceReferenceAssetId, voices, TTS_MODELS.join(' and ')),
    only('voiceDescription', !!p.voiceDescription, voices, TTS_MODELS.join(' and ')),
    only('audioLoop', p.audioLoop === true, model === 'eleven-sfx', 'eleven-sfx'),
    only('audioPromptInfluence', p.audioPromptInfluence !== undefined, model === 'eleven-sfx', 'eleven-sfx'),
    {
      param: 'refs', set: attachments > 0, consumed: !audio,
      why: 'An audio Shot sends its words and settings, never attached files. To use a reference, make it with slates_generate_audio (audioReferenceAssetIds, imageReferenceAssetId).',
    },
  ]) ?? (video ? droppedVideoParams(model, p) : null)
}

/**
 * The capability gate, applied to a SAVED recipe.
 *
 * It enforces exactly what the matching generate op enforces and no more, from
 * the same functions: `assertVideoCapabilities` for a video seat,
 * `assertImageCapabilities` for an image seat. A Shot that refused what the
 * generate op accepts, or saved what it refuses, would be a third opinion
 * about the same model.
 */
export function assertShotCapabilities(
  model: string | undefined,
  params: ShotOpParams | undefined,
  hasFrame = false,
  attachments = 0
): OperationResult | null {
  const dropped = model ? droppedShotParams(model, params ?? {}, attachments) : null
  if (dropped) return ok(dropped)
  if (params?.seedanceDraft && model) draftResolution(model, params.videoResolution)
  if (params?.batch && model) assertBatch(model, hasFrame)
  if (model && (IMAGE_MODELS as readonly string[]).includes(model)) {
    const err = assertImageCapabilities(
      { model, aspectRatio: params?.aspectRatio, resolution: params?.imageResolution },
      { resolution: 'imageResolution' }
    )
    return err ? ok(err) : null
  }
  if (!model || !(VIDEO_MODELS as readonly string[]).includes(model)) return null
  const err = assertVideoCapabilities({
    model,
    aspectRatio: params?.aspectRatio,
    videoResolution: params?.videoResolution,
    duration: params?.duration,
  })
  return err ? ok(err) : null
}

/** An edit that names no model is checked against the stored Shot's, the gate create runs. */
export async function assertStoredShotCapabilities(
  model: string | undefined,
  params: ShotOpParams | undefined,
  read: () => Promise<ShotDetail>,
  prompt: string | undefined,
  attachments = 0
): Promise<OperationResult | null> {
  if (prompt !== undefined || model !== undefined) {
    const error = promptLengthError(model ?? (await read()).model, prompt ?? (await read()).rawPrompt)
    if (error) throw new Error(error)
  }
  if (model !== undefined || (Object.keys(shotParamsPatch(params)).length === 0 && attachments === 0)) return null
  return assertShotCapabilities((await read()).model ?? undefined, params, false, attachments)
}

/** How many files this call puts on the Shot. */
export const shotAttachments = (input: ShotOpRefs): number =>
  Object.values(input.refs ?? {}).reduce((n, ids) => n + (ids?.length ?? 0), 0) + (input.firstFrameAssetId ? 1 : 0) + (input.lastFrameAssetId ? 1 : 0)

export async function requireDraftShotDesktop(desktop: SlatesDesktopClient, model: string | undefined, params: ShotOpParams | undefined, read?: () => Promise<ShotDetail>) {
  if (params?.batch) await desktop.requireCapability('video-batch', 'saving a Batch Shot')
  if (params?.seedanceDraft) {
    await desktop.requireCapability('seedance-drafts', 'saving a finishable draft Shot')
    const target = model ?? (read ? (await read()).model : undefined)
    if (target === 'kling-v4.5') await desktop.requireCapability('kling-4-5', 'saving a Kling 4.5 Preview draft Shot')
  } else if (params?.videoResolution === '4k') {
    const target = model ?? (read ? (await read()).model : undefined)
    if (target === 'seedance-2.5') await desktop.requireCapability('seedance-drafts', 'saving a native 4K Seedance Shot')
    if (needsSeedance26Desktop(target, '4k')) await desktop.requireCapability('seedance-2-6', 'saving a 4K Shot on this model')
  }
}

/**
 * The board's running counts after a Shot write, as the "Board so far" line, or ''.
 * Scoped to the Shot's OWN board: the listing falls back to every board in the
 * project when none is named, so an unscoped read would report other boards' cuts
 * as this one's. `storyboardId` is used only when it alone placed the Shot;
 * otherwise the board whose listing holds the Shot is found. No board found means
 * no counts, never project-wide ones. A failed read never fails the write.
 */
export async function boardSoFar(
  desktop: ReturnType<OperationContext['desktop']>,
  where: { projectId: string; shotId?: string; storyboardId?: string }
): Promise<string> {
  try {
    let board: { variety: VarietyReport | null } | null = null
    if (where.storyboardId) {
      board = await desktop.get<{ variety: VarietyReport | null }>('/agent/shots', { storyboardId: where.storyboardId })
    } else if (where.shotId) {
      const { storyboards } = await desktop.get<{ storyboards: Array<{ id: string }> }>('/agent/storyboards', { projectId: where.projectId })
      for (const sb of (storyboards ?? []).slice(0, 10)) {
        const listed = await desktop.get<{ shots: Array<{ id: string }>; variety: VarietyReport | null }>('/agent/shots', { storyboardId: sb.id })
        if ((listed.shots ?? []).some((s) => s.id === where.shotId)) { board = listed; break }
      }
    }
    const described = describeVarietyReport(board?.variety)
    return described ? `\nBoard so far: ${described}` : ''
  } catch {
    return '' // counts are a courtesy here; slates_list_shots is the full read
  }
}

/** Room for Shot rows in the slates_list_shots text: about 65 rows, well inside the
 *  desktop's 12,000-character result cap with the totals and the variety report. */
export const SHOT_ROWS_CHARS = 8000

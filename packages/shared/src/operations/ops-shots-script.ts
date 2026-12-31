import { DesktopUnreachableError } from '../auth.js'
import { DesktopTimeoutError, SlatesDesktopClient } from '../clients/desktop.js'
import { describeCraftCard } from '../prompts/craft-cards.js'
import { type AspectRatio, GPT_BACKGROUNDS, GPT_QUALITY_TIERS, IMAGE_RESOLUTIONS, type ImageResolution, type VideoResolution, draftFinishResolutionsFor, previsModelIssue, promptLengthError } from '../prompts/model-capabilities.js'
import { CAMERA_MOVE_BUCKETS, SHOT_SIZE_BUCKETS } from '../prompts/shot-grammar.js'
import { ATTACHMENT_ROLE_DESCRIPTION, ORDERED_ATTACHMENT_ROLES, type OrderedAttachmentRole, SCRIPT_FIELD_DESCRIPTION, SCRIPT_TEXT_FIELDS, type ScriptTextField, type ShotParams } from '../prompts/shot-spec.js'
import { brainSkills } from '../skills/my-brain.js'
import { SHEET_ADVISORY_PARAM, type SheetAdvisory, sheetAdvisory, sheetAdvisoryAnswer } from './film-craft.js'
import { refuseVoiceInSlowedPlace } from './voice-speed.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v3'
import { AUDIO_MODELS, AssetRefs, BACKGROUND_DESCRIBE, BATCH_DESCRIBE, CONFIRM_PARAM, type Clarification, DEFAULT_VIDEO_MODEL, GenerationFailedError, IMAGE_ASPECT_RATIOS, IMAGE_MODELS, type ImageModelId, type Operation, OperationCancelledError, type OperationContext, type OperationResult, type ParamUse, SHOT_PROJECT_DESCRIBE, SHOT_SPOKEN_FIELDS, type ShotDetail, type ShotSummary, TTS_MODELS, UUID_RE, VIDEO_ASPECT_RATIOS, VIDEO_MODELS, VIDEO_RESOLUTIONS, type VarietyReport, approvedSpend, assertBatch, assertImageCapabilities, assertVideoCapabilities, assetModelOf, backgroundSubmitted, describeResolvedRefs, describeVarietyReport, describesRecurringShotSubject, desktopDraft, desktopModelId, draftResolution, droppedVideoParams, fetchProjectLibraryRefs, findUnusedLibraryRefs, fmtCredits, gptQualityWhy, hasAnchoredImageMention, hasGuide, imageBackgroundWhy, isBlockingVideoRef, isGptImageModel, isTtsModel, needsSeedance26Desktop, ok, okWith, orderPlaced, recordGenerationRejection, refuseDropped, requireGuideRead, resolveAssetRefs, resolveGuideTopic, shotReader, silentVideoModels, spokenTextByAssetId, spokenTextMisalignment, takesBackgroundMode, zEnum } from './ops-core.js'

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


const shotRefsSchema = z.object(shotRefShape(true)).optional().describe(SHOT_REFS_LEAD)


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


const shotRefsSchemaTerse = z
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


const shotParamsSchema = z.object(shotParamsShape(true)).optional()


const shotParamsSchemaTerse = z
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


const shotScriptSchema = shotScriptShape(true)

/** Same fields, described on `slates_create_shot` only — see SEE_CREATE_SHOT. */
const shotScriptSchemaTerse = shotScriptShape(false)


/** The framing vocabulary an agent should know about — generated from the
 *  bucket lists so a seventh bucket cannot ship undescribed, and worded so it
 *  is unmistakably a COUNTING aid rather than a closed set. */
const FRAMING_NOTE =
  `shotSize and camera are FREE TEXT and are never rejected or rewritten. ` +
  `They are bucketed only for the variety count — shot size into ` +
  `${SHOT_SIZE_BUCKETS.join(' / ')}, camera into ${CAMERA_MOVE_BUCKETS.join(' / ')} — ` +
  `and anything unrecognised counts as "other", which is a fine answer.`


interface ShotOpScript {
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
function shotScriptPatch(input: ShotOpScript): Record<string, unknown> {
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


interface ShotOpRefs {
  refs?: Partial<Record<OrderedAttachmentRole, string[]>>
  firstFrameAssetId?: string
  lastFrameAssetId?: string
  audioRefSpokenText?: string[]
  characterIds?: string[]
  environmentIds?: string[]
  styleIds?: string[]
}


type ShotOpParams = Omit<ShotParams, 'aspectRatio' | 'videoResolution' | 'imageResolution' | UnreadShotParam>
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
function shotParamsPatch(p: ShotOpParams | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!p) return out
  for (const [k, v] of Object.entries(p)) if (v !== undefined) out[k] = v
  return out
}


/** `audioRefSpokenText` pairs by position with the audio references: the
 *  `slates_generate_video` rule, as a clarification before anything is written. */
function checkSpokenTextAlignment(input: ShotOpRefs): OperationResult | null {
  const message = spokenTextMisalignment(input.refs?.['audio-reference'], input.audioRefSpokenText, SHOT_SPOKEN_FIELDS)
  return message ? ok({ requires_clarification: true, missing: [SHOT_SPOKEN_FIELDS.clips], message }) : null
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
async function buildShotSpecInput(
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
function namedSpecPatch(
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
function assertShotCapabilities(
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


/** A Shot sent to a route that reads its own code. Named with a project, its row must belong there; without one the app reads the
 *  code as it writes, so a code another project also uses is never settled here first. */
const namedShot = async (desktop: SlatesDesktopClient, ref: string, projectId?: string): Promise<string> =>
  projectId ? (await shotReader(desktop, ref, projectId)()).id : ref


/** An edit that names no model is checked against the stored Shot's, the gate create runs. */
async function assertStoredShotCapabilities(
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
const shotAttachments = (input: ShotOpRefs): number =>
  Object.values(input.refs ?? {}).reduce((n, ids) => n + (ids?.length ?? 0), 0) + (input.firstFrameAssetId ? 1 : 0) + (input.lastFrameAssetId ? 1 : 0)


async function requireDraftShotDesktop(desktop: SlatesDesktopClient, model: string | undefined, params: ShotOpParams | undefined, read?: () => Promise<ShotDetail>) {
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


interface DesktopShotQuote {
  /** Where the takes will land. Absent from an older desktop. */
  project?: { id: string; name: string }
  fingerprint: string
  items: Array<{ shotId: string; name: string; code: string | null; model: string | null; prompt: string; cost: number | null; credits: number | null; blocked: string | null }>
  total: number
  largest: number
  unpriced: number
}


export const createShot: Operation<
  ShotOpRefs &
    ShotOpScript & {
      projectId: string
      name?: string
      prompt?: string
      fromAssetId?: string
      model?: string
      params?: ShotOpParams
      frameId?: string
      sceneId?: string
      storyboardId?: string
      position?: number
      confirmAdvisory?: boolean
    }
> = {
  id: 'slates_create_shot',
  description:
    'Write one beat of the piece — a Shot: its script line, its references with their roles, its model and params, and the prompt that fires. It needs NO image to exist, so a whole film can be written, arranged and priced before anything is generated. It lands in the board automatically (the open scene, else the most recent board) — never unfiled. Saves only: it generates and spends nothing; price with slates_get_board_quote and fire with slates_generate_from_shots after the user approves. ' +
    FRAMING_NOTE,
  input: z.object({
    projectId: z.string().uuid(),
    name: z.string().max(120).optional().describe('What to call it. Shown on the card; the prompt supplies one if you omit it.'),
    prompt: z.string().min(1).optional().describe('The RAW prompt, @mentions intact. Never write "image 1" yourself — the composer numbers references, and a hand-written number is wrong the moment one moves. Required unless fromAssetId supplies the recipe.'),
    fromAssetId: z.string().optional().describe("Save as shot: start from this asset's RECORDED recipe (UUID or badge code) — its prompt, model, settings and references — as Media's Save as shot does. That result becomes the Shot's first take unless another Shot already holds it. Anything else you pass overrides the recipe."),
    model: z.string().optional().describe('Model id — the same ids slates_generate_image / slates_generate_video / slates_generate_audio take, and their descriptions carry the routing. Optional: a Shot can be planned before the model is decided.'),
    params: shotParamsSchema,
    refs: shotRefsSchema,
    firstFrameAssetId: z.string().optional().describe('Starting frame for image-to-video (UUID or badge code).'),
    lastFrameAssetId: z.string().optional().describe('Ending frame (UUID or badge code).'),
    audioRefSpokenText: z.array(z.string()).optional().describe('Same order and length as refs["audio-reference"]; use "" for a clip with no words. The model RE-TRANSCRIBES a supplied take, so only text decides the words.'),
    characterIds: z.array(z.string().uuid()).optional().describe('Characters the prompt @mentions — stored as ENTITY ids, so updating the character updates every Shot that names it.'),
    environmentIds: z.array(z.string().uuid()).optional(),
    styleIds: z.array(z.string().uuid()).optional(),
    frameId: z.string().uuid().optional().describe('Put it in this exact frame. Optional — omit it and the Shot files itself into a scene, creating a board if there is none.'),
    sceneId: z.string().uuid().optional().describe('File it into this scene. Optional; ignored when frameId is given.'),
    storyboardId: z.string().uuid().optional().describe('File it into this board (its last scene, or a new one). Optional; ignored when frameId or sceneId is given.'),
    position: z.number().int().min(0).optional().describe('Slot in the scene it files into, 0 = first. Omit to file it last.'),
    confirmAdvisory: z.boolean().optional().describe(SHEET_ADVISORY_PARAM),
    ...shotScriptSchema,
  }),
  async run(input, ctx) {
    if (!input.prompt && !input.fromAssetId) throw new Error('Pass a prompt, or fromAssetId to save a result\'s recorded recipe as the Shot.')
    const lengthError = promptLengthError(input.model, input.prompt)
    if (lengthError) throw new Error(lengthError)
    const sheet = input.confirmAdvisory ? null : sheetAdvisory([{ name: 'This Shot', prompt: input.prompt }], 'save it as written')
    if (sheet) return ok(sheetAdvisoryAnswer(sheet))
    const capErr = assertShotCapabilities(input.model, input.params, !!(input.firstFrameAssetId || input.lastFrameAssetId), shotAttachments(input))
    if (capErr) return capErr
    const alignErr = checkSpokenTextAlignment(input)
    if (alignErr) return alignErr
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    await requireDraftShotDesktop(desktop, input.model, input.params)
    // 1.6.0 ignores fromAssetId, and would then refuse the missing prompt.
    if (input.fromAssetId) await desktop.requireCapability('shot-from-asset', 'saving a result as a Shot')
    // 1.5.8 ignores `position` and files the Shot last.
    if (input.position !== undefined) await desktop.requireCapability('shot-position', 'placing a new Shot at a slot')
    const { spec, refEcho, seatNote } = await buildShotSpecInput(ctx, input.projectId, input)
    const r = await desktop.post<{ shot: Record<string, unknown>; unsavedPaths?: string[] }>('/agent/shots', {
      projectId: input.projectId,
      name: input.name,
      // From a result, only what the caller NAMED goes over its recorded recipe: the route merges it.
      spec: input.fromAssetId ? namedSpecPatch(input, spec) : { ...spec, ...shotScriptPatch(input) },
      fromAssetId: input.fromAssetId,
      frameId: input.frameId ?? null,
      sceneId: input.sceneId ?? null,
      storyboardId: input.storyboardId ?? null,
      position: input.position,
    })
    const fromNote = input.fromAssetId
      ? ` Saved from ${input.fromAssetId}: its recorded recipe is the Shot's, and that result is its first take (unless another Shot already holds it).` +
        (r.unsavedPaths?.length ? ` ${r.unsavedPaths.length} recorded attachment(s) are not project assets and are not on the Shot.` : '')
      : ''
    // 🔑 THE COUNTS RIDE THIS RESULT TOO (2026-10-07). Writing a shot list is
    // when sameness is cheapest to fix, and the eval showed the agent wrote
    // three Shots and never called slates_list_shots in 3 of 4 trials. Same
    // reasoning as describeVarietyReport: what it must choose to fetch does not
    // reach it, so the board's running counts arrive with each new Shot. A
    // storyboardId placed the Shot only when no frameId or sceneId came with it
    // (the schema ignores it then), so only then does it name the board.
    const varietyNote = await boardSoFar(desktop, {
      projectId: input.projectId,
      shotId: r.shot?.id as string | undefined,
      storyboardId: input.storyboardId && !input.frameId && !input.sceneId ? input.storyboardId : undefined,
    })
    const price = await shotWritePrice(desktop, [r.shot], input.projectId)
    // The CODE is the address the user sees on the row — say it back so the
    // next call, and the next sentence to the user, can point at it.
    return ok(
      r.shot,
      `${(r.shot?.code as string) || 'Shot'} — "${(r.shot?.name as string) || 'Untitled'}". ${refEcho}${fromNote}${seatNote ? ` ${seatNote}` : ''}`.trim() + varietyNote + price
    )
  },
}


/**
 * The board's running counts after a Shot write, as the "Board so far" line, or ''.
 * Scoped to the Shot's OWN board: the listing falls back to every board in the
 * project when none is named, so an unscoped read would report other boards' cuts
 * as this one's. `storyboardId` is used only when it alone placed the Shot;
 * otherwise the board whose listing holds the Shot is found. No board found means
 * no counts, never project-wide ones. A failed read never fails the write.
 */
async function boardSoFar(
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


/** A write has already landed. A missing or failed quote never changes its result. */
async function shotWritePrice(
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


export const updateShot: Operation<
  ShotOpRefs &
    ShotOpScript & {
      shotId: string
      projectId: string
      name?: string
      prompt?: string
      model?: string
      params?: ShotOpParams
      attachFrameId?: string
      detachFrameId?: string
      posterAssetId?: string | null
    }
> = {
  id: 'slates_update_shot',
  description:
    'Change part of a Shot, or attach/detach it from a board frame — anything you omit is left exactly as it was. Saves only: it generates and spends nothing. ' +
    FRAMING_NOTE,
  input: z.object({
    shotId: z.string().describe('The Shot id, or its SHOT-A code as shown on the row.'),
    projectId: z.string().uuid().describe('The Shot\'s project — badge codes and entity ids resolve against it.'),
    name: z.string().max(120).optional(),
    prompt: z.string().optional(),
    model: z.string().optional(),
    params: shotParamsSchemaTerse,
    refs: shotRefsSchemaTerse,
    firstFrameAssetId: z.string().optional(),
    lastFrameAssetId: z.string().optional(),
    audioRefSpokenText: z.array(z.string()).optional(),
    characterIds: z.array(z.string().uuid()).optional(),
    environmentIds: z.array(z.string().uuid()).optional(),
    styleIds: z.array(z.string().uuid()).optional(),
    attachFrameId: z.string().uuid().optional().describe('Attach this Shot to a board frame.'),
    detachFrameId: z.string().uuid().optional().describe('Detach it from a frame. Not its last one: pass attachFrameId too, or delete the Shot.'),
    posterAssetId: z.string().nullable().optional().describe('Which reference represents this Shot as a thumbnail. Defaulted automatically (first frame, else the first image reference, else the newest take) — only set it to OVERRIDE, and pass null to go back to the default.'),
    ...shotScriptSchemaTerse,
  }),
  async run(input, ctx) {
    const capErr = assertShotCapabilities(input.model, input.params, !!(input.firstFrameAssetId || input.lastFrameAssetId), shotAttachments(input))
    if (capErr) return capErr
    const alignErr = checkSpokenTextAlignment(input)
    if (alignErr) return alignErr
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    const read = shotReader(desktop, input.shotId, input.projectId)
    const storedErr = await assertStoredShotCapabilities(input.model, input.params, read, input.prompt, shotAttachments(input))
    if (storedErr) return storedErr
    await requireDraftShotDesktop(desktop, input.model, input.params, read)
    const { spec, seatNote, posterAssetId } = await buildShotSpecInput(ctx, input.projectId, input)
    // Only send the halves the caller actually named; the route merges a PARTIAL
    // spec over the stored one, so an omitted field is never silently cleared.
    const patch = namedSpecPatch(input, spec)
    const r = await desktop.post<{ shot: Record<string, unknown> }>('/agent/shots/update', {
      id: (await read()).id,
      data: {
        name: input.name,
        ...(Object.keys(patch).length > 0 ? { spec: patch } : {}),
        attachFrameId: input.attachFrameId,
        detachFrameId: input.detachFrameId,
        posterAssetId,
      },
    })
    // An edit to framing changes the counts, and the agent read them BEFORE it
    // (agent eval round 11: two runs fixed a repeat and never saw the new counts).
    const varietyNote = await boardSoFar(desktop, { projectId: input.projectId, shotId: r.shot?.id as string | undefined })
    const price = Object.keys(patch).length ? await shotWritePrice(desktop, [r.shot], input.projectId) : ''
    return ok(r.shot, JSON.stringify(r.shot) + (seatNote ? `\n${seatNote}` : '') + varietyNote + price)
  },
}


export const duplicateShot: Operation<{
  shotId: string
  projectId?: string
  name?: string
  prompt?: string
  model?: string
  params?: ShotOpParams
  frameId?: string | null
}> = {
  id: 'slates_duplicate_shot',
  description:
    'Fork a saved Shot, changing the prompt, the model or any param on the COPY in the same call — make one, fork it five times, change one thing on each. The original is never touched.',
  input: z.object({
    shotId: z.string().describe('The Shot id, or its SHOT-A code.'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
    name: z.string().max(120).optional().describe('Name for the copy (default: the original plus "copy").'),
    prompt: z.string().optional().describe('Replace the prompt on the copy. Omit to keep the original\'s.'),
    model: z.string().optional().describe('Point the copy at a different model — the A/B lever. The prompt is NOT rewritten, and the copy records which model it was written for.'),
    params: shotParamsSchemaTerse,
    frameId: z.string().uuid().nullable().optional().describe('Attach the copy to this frame. Omit to keep the original\'s frame; pass null to leave it unattached.'),
  }),
  async run(input, ctx) {
    const capErr = assertShotCapabilities(input.model, input.params)
    if (capErr) return capErr
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    const read = shotReader(desktop, input.shotId, input.projectId)
    const storedErr = await assertStoredShotCapabilities(input.model, input.params, read, input.prompt)
    if (storedErr) return storedErr
    await requireDraftShotDesktop(desktop, input.model, input.params, read)
    // Only the halves actually named. The route merges two levels deep, so an
    // omitted param on the copy keeps the original's value rather than clearing it.
    const spec: Record<string, unknown> = {}
    if (input.prompt !== undefined) spec.prompt = input.prompt
    const seat = await desktopModelId(desktop, input.model, `a Shot on ${input.model}`, input.params?.duration, {
      resolution: input.params?.imageResolution, backgroundMode: input.params?.gptBackground,
    })
    if (input.model !== undefined) spec.model = seat.model
    if (input.params !== undefined) {
      const voiceRef = input.params.voiceReferenceAssetId
      if (voiceRef && !UUID_RE.test(voiceRef)) {
        const built = await buildShotSpecInput(ctx, (await read()).projectId, { params: input.params })
        spec.params = built.spec.params
      } else {
        spec.params = shotParamsPatch(input.params)
      }
    }
    const r = await desktop.post<{ shot: Record<string, unknown> }>('/agent/shots/duplicate', {
      id: (await read()).id,
      name: input.name,
      ...(Object.keys(spec).length > 0 ? { spec } : {}),
      frameId: input.frameId,
    })
    const price = await shotWritePrice(desktop, [r.shot], input.projectId)
    return ok(r.shot, `Forked into "${(r.shot?.name as string) || 'Untitled'}".${seat.note ? ` ${seat.note}` : ''}${price}`)
  },
}


export const listShots: Operation<{ projectId: string; storyboardId?: string; frameId?: string }> = {
  id: 'slates_list_shots',
  description:
    "Read the shot list — every Shot as a compact row in board order (scene, then position), with its place on the board (2C: scene number and slot letter, as the window shows it and the user says it), the piece's cut count, runtime, saved-recipe price and its variety distribution. Read this before firing a set: when one shot size dominates, or three cuts in a row share a camera move, ask whether the film wants it, and fix it while it is still free.",
  input: z.object({
    projectId: z.string().uuid(),
    storyboardId: z.string().uuid().optional().describe('Only Shots attached to a frame in this board.'),
    frameId: z.string().uuid().optional().describe('Only Shots attached to this frame.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    // Prices come only from the desktop's quote; a 1.5.8 desktop has none.
    await desktop.requireCapability('board-quote', 'Shot prices')
    const r = await desktop.get<{
      shots: ShotSummary[]
      variety: VarietyReport | null
      varietySummary: string
    }>('/agent/shots', {
      projectId: input.projectId,
      storyboardId: input.storyboardId,
      frameId: input.frameId,
    })
    const rows = r.shots ?? []
    const projectId = input.projectId
    const quote = projectId && rows.length
      ? await desktop.quote<DesktopShotQuote>('/agent/shots/quote', 'input', { projectId, shotIds: rows.map((r) => r.id) })
      : null
    let total = 0
    let unpriced = 0
    const shots = rows.map((s) => {
      const q = quote?.items.find(i => i.shotId === s.id)
      if (q?.credits == null) unpriced += 1
      total += q?.credits ?? 0
      return {
        id: s.id,
        code: s.code,
        name: s.name,
        scene: s.sceneName,
        position: s.position,
        ...(s.place !== undefined ? { place: s.place } : {}),
        model: s.model,
        references: s.referenceCount,
        cuts: s.cuts,
        runtime_seconds: s.runtimeSeconds,
        speaker: s.speaker,
        line: s.line,
        delivery: s.delivery,
        action: s.action,
        prop: s.prop,
        shot_size: s.shotSize,
        camera: s.camera,
        continues: s.continues,
        credits: q?.credits ?? null,
      }
    })
    // 🚨 THE ROWS ARE IN THE TEXT. The desktop Studio Agent reads only `text`
    // (`opResultToContent` in slate's studio-agent/ops.ts); `data` reaches MCP
    // clients as structured content and nobody else. This text used to be the
    // totals alone, so the in-app agent could see "3 shot(s), 444 credits" and
    // no Shot it could name: on 2026-10-07 it listed the same board six times,
    // tried `slates_get_shot("SHOT-1")`, and the eval trial timed out.
    // The variety report comes first and the rows stop at SHOT_ROWS_CHARS, so a
    // long board can never push the report past the desktop's 12,000-character
    // result cap (TOOL_RESULT_CHAR_CAP in slate's studio-agent/ops.ts).
    const rowText: string[] = []
    let rowChars = 0
    for (const s of shots) {
      const line = [
        [s.place, s.code].filter(Boolean).join(' ') || '—',
        JSON.stringify(s.name),
        s.model ?? 'no model',
        s.credits == null ? 'unpriced' : fmtCredits(s.credits),
        `id ${s.id}`,
      ].join(' · ')
      if (rowChars + line.length + 1 > SHOT_ROWS_CHARS) break
      rowText.push(line)
      rowChars += line.length + 1
    }
    const omitted = shots.length - rowText.length
    const report = describeVarietyReport(r.variety)
    return ok(
      { shots, total_credits: total, unpriced, variety: r.variety },
      `${shots.length} shot(s), at least ${fmtCredits(total)} to fire them all` +
        (unpriced > 0 ? ` (${unpriced} could not be priced — no model or no duration set).` : '.') +
        (report ? `\n\n${report}` : '') +
        (rowText.length ? `\n\n${rowText.join('\n')}` : '') +
        (omitted > 0
          ? `\n…and ${omitted} more Shot(s) not listed here: pass storyboardId or frameId to list part of the board, or read one with slates_get_shot.`
          : '')
    )
  },
}


/** Room for Shot rows in the slates_list_shots text: about 65 rows, well inside the
 *  desktop's 12,000-character result cap with the totals and the variety report. */
const SHOT_ROWS_CHARS = 8000


export const getShot: Operation<{ shotId: string; projectId?: string }> = {
  id: 'slates_get_shot',
  description:
    'Read one Shot in full — the COMPOSED prompt the request will actually carry, its numbered references, anything it points at that no longer exists, its exact credit quote, and its place on the board (2C, as the window shows it). Audit your own work here before firing.',
  input: z.object({
    shotId: z.string().describe('The Shot id, or its SHOT-A code as shown on the row.'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    // Prices come only from the desktop's quote; a 1.5.8 desktop has none.
    await desktop.requireCapability('board-quote', 'Shot prices')
    // A read by the Shot's own id needs no project: the project only says where a code is looked up, and a
    // default one (the CLI's `slates use`) must not refuse a Shot that lives elsewhere.
    const scope = UUID_RE.test(input.shotId.trim()) ? undefined : input.projectId
    const r = { shot: await shotReader(desktop, input.shotId, scope)() }
    const quote = await desktop.quote<DesktopShotQuote>('/agent/shots/quote', 'input', { projectId: r.shot.projectId, shotIds: [r.shot.id] })
    const q = quote.items[0]

    return ok(
      { ...r.shot, credits: q.credits, quoteFingerprint: quote.fingerprint },
      `${r.shot.place ? `${r.shot.place} ` : ''}"${r.shot.name || 'Untitled'}" — ${r.shot.model ?? 'no model set'}, ` +
        (q.credits != null && !r.shot.blocked
          ? `${fmtCredits(q.credits ?? 0)}.`
          : `CANNOT FIRE YET: ${r.shot.blocked ?? 'not priceable — set a model and a duration.'}`) +
        (r.shot.blocked ? '' : ` Fires with ${JSON.stringify(r.shot.firesWith)}.`) +
        `\nCOMPOSED PROMPT (what the model is told): ${r.shot.composedPrompt}\n${JSON.stringify({ ...r.shot, composedPrompt: undefined })}`
    )
  },
}


/**
 * The Board's "Use pictures as first frames": each video Shot with a picture and no first frame starts its
 * video from that picture. The desktop runs the command's own pick and write (`firstFrameCandidate`,
 * `withFirstFrame`), so the recipe changes exactly as a click changes it. Free: nothing is generated.
 */
export const usePicturesAsFirstFrames: Operation<{ projectId: string; shotIds?: string[] }> = {
  id: 'slates_use_pictures_as_first_frames',
  description:
    "The Board's 'Use pictures as first frames': each video Shot that has a picture and no first frame starts its video from that picture (its tile picture, else its newest picture take; a picture that was its only plain Reference moves into the frame slot). Nothing is generated and nothing is charged. Pass shotIds (ids or SHOT-A codes) to act on those Shots; omit them to act on every Shot of the board open in the window, as the command does (open one with slates_set_view first). Returns, per Shot, the picture it set or why it had none.",
  input: z
    .object({
      projectId: z.string().uuid(),
      shotIds: z.array(z.string().min(1)).min(1).max(200).optional().describe('Only these Shots. Omit for every Shot of the board open in the window.'),
    })
    .strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('first-frames', 'using pictures as first frames')
    const r = await desktop.post<{
      set: number
      results: Array<{ shotId: string; code: string | null; place: string | null; set: boolean; firstFrameAssetId?: string; reason?: string | null }>
    }>('/agent/shots/first-frames', input)
    const name = (row: { code: string | null; place: string | null; shotId: string }): string => row.place ?? row.code ?? row.shotId
    const lines = r.results.map((row) => `${name(row)}: ${row.set ? 'first frame set' : (row.reason ?? 'nothing to set')}`)
    const price = await shotWritePrice(desktop, r.results.filter(row => row.set).map(row => ({ id: row.shotId })), input.projectId)
    return {
      text: `${r.set} of ${r.results.length} Shot${r.results.length === 1 ? '' : 's'} now start from their picture.${lines.length ? `\n${lines.join('\n')}` : ''}${price}`,
      data: r,
    }
  },
}


/**
 * SPLIT and MERGE — the chop decision, and the only two cross-row operations on
 * this surface.
 *
 * 🔑 THIS IS THE EXECUTIVE CALL, AND IT IS WHY THEY ARE OPS. *"Sometimes you
 * might be using more dialogue in one single 30-second generation. Sometimes it
 * might just be a 4-second generation of one line."* Merging five lines into
 * one long take or splitting them into five short ones changes the rhythm AND
 * the price, and the agent has to be able to re-chop what it wrote.
 *
 * 🚨 NEITHER EDITS TEXT AS A SIDE EFFECT. Split moves the text after a caret
 * the caller placed; merge joins two texts at their boundary. Nothing else in
 * either row is rewritten. That property is what keeps a finished script
 * finished, and it is the acceptance test for anything added here later.
 */
export const splitShot: Operation<{ shotId: string; projectId?: string; caret?: number }> = {
  id: 'slates_split_shot',
  description:
    'Split one Shot into two at a caret in its line. The text after the caret moves to the new Shot, which INHERITS the model, params and references and lands directly after it in the scene. A mid-sentence split marks the second row as continuing the first — one sentence, two cuts, which is the signature voiceover move. Takes stay with the first row. Omit the caret to add a sibling cut with the same visuals and no words moved.',
  input: z.object({
    shotId: z.string().describe('The Shot id, or its SHOT-A code.'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
    caret: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Character offset into the Shot's `line` to cut at. Omitted = the end of the line."),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    const r = await desktop.post<{
      first: Record<string, unknown>
      second: Record<string, unknown>
    }>('/agent/shots/split', { id: (await shotReader(desktop, input.shotId, input.projectId)()).id, caret: input.caret })
    const price = await shotWritePrice(desktop, [r.first, r.second], input.projectId)
    return ok(
      r,
      `Split into ${(r.first?.code as string) || 'the first Shot'} and ` +
        `${(r.second?.code as string) || 'a new Shot'}. Duration was INHERITED, not divided — ` +
        `set it on each if the chop changed how long they run.${price}`
    )
  },
}


export const splitTake: Operation<{
  shotId: string
  projectId?: string
  assetId: string
  sceneId?: string
  position?: number
  name?: string
}> = {
  id: 'slates_split_take',
  description:
    "Move a take to a NEW Shot made from its recorded recipe (to move it to an existing Shot, use slates_refile_take). The result (a take under `shotId`) moves to a new Shot whose recipe is the take's RECORDED one — the prompt, model, params and references it was actually made from, which may differ from what the source Shot says now. The new Shot lands directly after the source by default; the source keeps its other takes and its recipe untouched, and is never deleted when emptied. Script fields (line, speaker) start empty on the new row.",
  input: z.object({
    shotId: z.string().describe('The source Shot id, or its SHOT-A code.'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
    assetId: z.string().describe('The take to move — an asset id or its IMG-A / VID-A code. Must be a take of `shotId`.'),
    sceneId: z.string().uuid().optional().describe("Scene for the new Shot. Omitted = the source's scene."),
    position: z.number().int().min(0).optional().describe('Frame position in that scene. Omitted = directly after the source.'),
    name: z.string().optional().describe("The new Shot's name. Omitted = the take's label or the first 60 characters of its prompt."),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('takes', 'moving takes between Shots')
    const r = await desktop.post<{
      shot: Record<string, unknown>
      source: Record<string, unknown>
      moved: number
      unsavedPaths: string[]
    }>('/agent/shots/split-take', { ...input, shotId: await namedShot(desktop, input.shotId, input.projectId) })
    const unsaved = r.unsavedPaths?.length
      ? ` ${r.unsavedPaths.length} recorded attachment(s) are not project assets and were not carried.`
      : ''
    const price = await shotWritePrice(desktop, [r.shot], input.projectId)
    return ok(
      r,
      `${(r.shot?.code as string) || 'A new Shot'} founded from that take, after ${(r.source?.code as string) || 'the source'}, with the take's recorded recipe.${unsaved}${price}`
    )
  },
}


export const refileTake: Operation<{ assetId: string; fromShotId?: string | null; toShotId: string; projectId?: string }> = {
  id: 'slates_refile_take',
  description:
    'Move a take (a result) from one Shot to another in the same project. Only the attribution moves: neither Shot\'s recipe changes, the asset stays where it is in Media, and a clip that a frame prefers keeps that role. `fromShotId` is a guard — the take moves only if it still hangs under that Shot (omit it to claim an unattributed result). An emptied Shot is kept, never deleted. To start a new Shot from the take, use slates_split_take.',
  input: z.object({
    assetId: z.string().describe('The take — an asset id or its IMG-A / VID-A code.'),
    fromShotId: z.string().nullable().optional().describe('The Shot it hangs under now (id or SHOT-A code). Omitted or null = an unattributed result.'),
    toShotId: z.string().describe('The Shot to move it to (id or SHOT-A code).'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('takes', 'moving takes between Shots')
    const toShotId = await namedShot(desktop, input.toShotId, input.projectId)
    const fromShotId = input.fromShotId == null ? input.fromShotId : await namedShot(desktop, input.fromShotId, input.projectId)
    const r = await desktop.post<{ moved: number; shot: Record<string, unknown> }>('/agent/shots/refile-take', { ...input, toShotId, fromShotId })
    return ok(
      r,
      r.moved > 0
        ? `Moved to ${(r.shot?.code as string) || 'that Shot'}.`
        : `Nothing moved — that result is not under the Shot you named (or is already under ${(r.shot?.code as string) || 'the target'}).`
    )
  },
}


export const mergeShots: Operation<{ firstId: string; secondId: string; projectId?: string }> = {
  id: 'slates_merge_shots',
  description:
    "Merge two adjacent Shots into one. Texts join, references union, the FIRST Shot's model and params win, and the durations SUM — which may exceed the model's window, in which case it is shown and never blocked. Lossy in one direction: the second Shot's model and params are discarded. A merge you make cannot be undone (Ctrl+Z in the app covers only the user's own), so confirm with the user first; the takes stay as the history.",
  input: z.object({
    firstId: z.string().describe('The Shot that survives — its model and params win. Id or SHOT-A code.'),
    secondId: z.string().describe('The Shot folded into it. Id or SHOT-A code.'),
    projectId: z.string().uuid().optional().describe("The Shots' project. A SHOT-A code is unique only within its project, so pass this with codes."),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    const first = await shotReader(desktop, input.firstId, input.projectId)()
    const second = await shotReader(desktop, input.secondId, first.projectId)()
    const r = await desktop.post<{ shot: Record<string, unknown> }>('/agent/shots/merge', { firstId: first.id, secondId: second.id })
    const price = await shotWritePrice(desktop, [r.shot], input.projectId)
    return ok(
      r.shot,
      `Merged into ${(r.shot?.code as string) || 'one Shot'} — ` +
        `${r.shot?.cuts ?? 1} cut(s), ${r.shot?.runtimeSeconds ?? 'no'} second(s).${price}`
    )
  },
}



// ── The script (overhaul §4.9 "The script IS the shots", P2.4a) ───────
// A scene owns ONE continuous text and a Shot with words is a RANGE of it;
// the Shot's `line` mirrors the range. The agent edits the same document
// through the same operations the Script page uses (rule 8). Offsets are
// character positions into the scene's script as `slates_get_script_document` returns
// it; read before you write, because every edit moves what follows it.

const variationSchema = z.object({
  storyboardId: z.string().uuid(),
  expectedRevision: z.number().int().nonnegative().describe('The revision from slates_get_script_document; a stale one is refused.'),
  name: z.string().min(1),
  choices: z.array(z.object({ sectionId: z.string().uuid(), alternativeId: z.string().uuid() })).describe('One saved version per section, ids from slates_get_script_sections.'),
  arrangement: z.array(z.object({ sectionId: z.string().uuid(), alternativeId: z.string().uuid() })).optional(),
  itemOverrides: z.array(z.object({ from: z.string().uuid(), to: z.string().uuid(), voice: z.enum(['keep','replace']) })).optional()
    .describe("Swap one Library item for another of the same kind and role, a person for a person, a location for a location (item ids). voice keep: the replaced item's voice stays on the Shots it speaks in; replace: it does not carry over."),
  assetOverrides: z.array(z.object({ from: z.string().min(1), to: z.string().min(1) })).optional()
    .describe('Swap one asset for another of the same type (ids or badge codes).'),
  idempotencyKey: z.string().min(1).optional().describe('Required to create: a retry with the same key and choices returns the same Board.'),
})

export const previewScriptVariation: Operation<z.infer<typeof variationSchema>> = {
  id: 'slates_preview_script_variation', description: 'Preview explicit version choices (one saved version per section) and independent ID-based reference replacements without writes or generation. An optional ordered arrangement supports repetition and omission. Returns composed requests, custom-prompt/reference warnings, a quote, and a plan marking each shot reuse (a finished take with matching inputs exists) or new. Inspect only the combinations you need.',
  input: variationSchema,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents and variations')
    return ok(await ctx.desktop().post('/agent/script/variation-preview', await resolveVariationRefs(input, ctx)))
  },
}

export const createScriptVariation: Operation<z.infer<typeof variationSchema>> = {
  id: 'slates_create_script_variation', description: 'Materialize one reviewed variation as an independent Board with local shot IDs and lineage. Pass idempotencyKey: a retry with the same key returns the same Board. Returns a quote through the normal request service. No media generation or implicit take reuse.',
  input: variationSchema,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents and variations')
    return ok(await ctx.desktop().post('/agent/script/variation-create', await resolveVariationRefs(input, ctx)))
  },
}


async function resolveVariationRefs(input: z.infer<typeof variationSchema>, ctx: OperationContext): Promise<z.infer<typeof variationSchema>> {
  if (!input.assetOverrides?.length) return input
  const { storyboard } = await ctx.desktop().get<{ storyboard: { projectId: string } }>('/agent/storyboards/get', { id: input.storyboardId })
  const assets = await resolveAssetRefs(ctx, storyboard.projectId, input.assetOverrides.flatMap(o => [o.from, o.to]))
  return { ...input, assetOverrides: input.assetOverrides.map(o => ({ from: assets.id(o.from), to: assets.id(o.to) })) }
}


export const getScriptUses: Operation<{ sectionId: string }> = {
  id: 'slates_get_script_uses',
  description: 'Review each reused passage before updating it: current and proposed words, destination revision, and local-edit conflicts. Pass only explicitly selected non-conflicting uses to slates_update_script_section (updateUses). sectionId comes from slates_get_script_sections.',
  input: z.object({ sectionId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')
 return ok(await ctx.desktop().get('/agent/script/uses', input)) },
}

export const getShotInputs: Operation<{ projectId: string; shotId: string }> = {
  id: 'slates_get_shot_inputs',
  description: 'Read this Shot\'s take input history and the finished takes elsewhere in the project made from its exact inputs; add one free with slates_reuse_shot_take. Earlier and unknown inputs remain playable but never count as a match. No generation.',
  input: z.object({ projectId: z.string().uuid(), shotId: z.string() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')
 return ok(await ctx.desktop().get('/agent/shots/inputs', input)) },
}

export const reuseShotTake: Operation<{ projectId: string; shotId: string; assetId: string }> = {
  id: 'slates_reuse_shot_take',
  description: 'Explicitly link a take with matching saved request and recipe inputs to this shot. Keeps the original generation and independent shot recipe. Input changes are rechecked before reuse; costs no credits. Find candidates with slates_get_shot_inputs; slates_refile_take moves a take instead.',
  input: z.object({ projectId: z.string().uuid(), shotId: z.string(), assetId: z.string().describe('Asset UUID or badge code from compatibleTakes.') }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')

    const assets = await resolveAssetRefs(ctx, input.projectId, [input.assetId])
    const shotId = await namedShot(ctx.desktop(), input.shotId, input.projectId)
    return ok(await ctx.desktop().post('/agent/shots/reuse-take', { ...input, shotId, assetId: assets.id(input.assetId) }))
  },
}


export const getScriptSections: Operation<{ storyboardId: string }> = {
  id: 'slates_get_script_sections', description: 'Read free-named script sections, anchored fragments, saved versions and local-change state.',
  input: z.object({ storyboardId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')
 const data = await ctx.desktop().get('/agent/script/sections', input); return ok(data, 'Script sections read.') },
}

const sectionInput = z.object({
  storyboardId: z.string().uuid(),
  expectedRevision: z.number().int().min(0).describe('The revision from slates_get_script_document; a stale one is refused.'),
  action: z.enum(['create', 'alternative', 'choose', 'save', 'reuse', 'updateUses', 'rename', 'archive', 'tags']),
  sectionId: z.string().uuid().optional().describe('Every action except create.'),
  alternativeId: z.string().uuid().optional(),
  parentId: z.string().uuid().optional().describe('create: a section that contains this passage.'),
  label: z.string().optional().describe('The name: required for create and alternative, and for rename.'),
  tags: z.array(z.string()).max(20).optional().describe('Free tags for action tags; replaces the list.'),
  target: z.object({ sceneId: z.string().uuid(), at: z.number().int().min(0), expectedRevision: z.number().int().min(0) }).optional()
    .describe("reuse: the scene the copy goes into, the place in its text, and that board's document revision."),
  uses: z.array(z.object({ sectionId: z.string().uuid(), expectedRevision: z.number().int().min(0) })).optional()
    .describe('updateUses: the copies to update, with the revisions slates_get_script_uses returns.'),
  fragments: z.array(z.object({ sceneId: z.string().uuid(), start: z.number().int().min(0), end: z.number().int().min(0) })).optional()
    .describe('create: the passage, as ranges of scene text.'),
})

export const changeScriptSection: Operation<z.infer<typeof sectionInput>> = {
  id: 'slates_update_script_section', description: 'Create a free-named section from a selected passage, save the words now on the page as a new version (action alternative), save changes to the shown version (save) or choose another (choose), insert an editable copy (reuse), update unedited copies (updateUses), rename or archive a section or one version (alternativeId), or set its free tags (action tags). Choosing, archiving a section, reuse and updateUses first save the page\'s words and shot bindings into the version that was showing (the page is never unsaved; save remains for an explicit save), and only alternative starts a new version; archiving a section keeps its words, shots and media on the page. Uses the current document revision and never generates media. Partial crossing sections are refused.',
  input: sectionInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script-documents', 'script documents')
    const scope = input.target ? { sceneId: input.target.sceneId } : { storyboardId: input.storyboardId }
    const before = ['choose', 'reuse', 'archive'].includes(input.action) ? await scriptShotSnapshot(desktop, scope) : null
    const data = await desktop.post('/agent/script/sections', input)
    const price = await scriptWritePrice(desktop, scope, before)
    return ok(data, `Script section updated.${price}`)
  },
}


export const getScriptSuggestions: Operation<{ storyboardId: string }> = {
  id: 'slates_get_script_suggestions', description: 'Read suggested replacements on a script: pending ones first (stale when their words changed since), then recent accepted or dismissed ones.',
  input: z.object({ storyboardId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')
    return ok(await ctx.desktop().get('/agent/script/suggestions', input), 'Script suggestions read.') },
}

const suggestionInput = z.object({
  storyboardId: z.string().uuid(), expectedRevision: z.number().int().min(0), action: z.enum(['create', 'accept', 'dismiss']),
  suggestions: z.array(z.object({ sceneId: z.string().uuid(), start: z.number().int().min(0), end: z.number().int().min(0),
    original: z.string().describe('The exact words now at start to end.'), replacement: z.string(), note: z.string().max(500).optional().describe('One line on why.') })).min(1).max(20).optional(),
  suggestionId: z.string().uuid().optional(),
})

export const changeScriptSuggestions: Operation<z.infer<typeof suggestionInput>> = {
  id: 'slates_update_script_suggestions', description: 'Suggest better words for a passage without changing it; the person accepts or dismisses each one. Use create when asked to suggest or improve an exact passage; it can also accept or dismiss one for them. Each quotes the words it replaces; one whose words change later is stale and will not apply. Accepting is one undoable write. Never generates media.',
  input: suggestionInput,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'script documents')
    const desktop = ctx.desktop()
    const scope = { storyboardId: input.storyboardId }
    const before = input.action === 'accept' ? await scriptShotSnapshot(desktop, scope) : null
    const data = await desktop.post('/agent/script/suggestions', input)
    const price = await scriptWritePrice(desktop, scope, before)
    return ok(data, `Script suggestions updated.${price}`)
  },
}


const documentBlocks = z.array(z.object({
  id: z.string().min(1), kind: z.enum(['paragraph', 'heading', 'direction']),
  start: z.number().int().min(0).optional().describe('Leave start and end out: Slates places each block.'), end: z.number().int().min(0).optional(),
  label: z.string().optional(), level: z.union([z.literal(2), z.literal(3)]).optional().describe('For a heading; default 2.'),
  marks: z.array(z.object({ start: z.number().int().min(0), end: z.number().int().min(0), type: z.enum(['strong', 'em']) })).optional(),
}))


type ScriptScope = { sceneId: string } | { storyboardId: string }

type ScriptQuoteDocument = {
  scenes: Array<{ id: string; script: string }>
  shots: Array<{ id: string; sceneId: string; range: [number, number] | null; prompt: string; speaker: string }>
}


/** Compare words and recipe hints, so shifting unchanged text doesn't quote unrelated Shots. */
async function scriptShotSnapshot(
  desktop: ReturnType<OperationContext['desktop']>, scope: ScriptScope, document?: ScriptQuoteDocument,
): Promise<Map<string, string> | null> {
  try {
    if (!await desktop.hasCapability('board-quote')) return null
    if ('sceneId' in scope) {
      const { shots } = await desktop.get<{ shots: Array<{ id: string; line: string }> }>('/agent/script', scope)
      return new Map(shots.map(shot => [shot.id, shot.line]))
    }
    const { scenes, shots } = document ?? await desktop.get<ScriptQuoteDocument>('/agent/script/document', scope)
    const textByScene = new Map(scenes.map(scene => [scene.id, scene.script]))
    return new Map(shots.map(({ id, sceneId, range, prompt, speaker }) =>
      [id, JSON.stringify([range && textByScene.get(sceneId)?.slice(...range), prompt, speaker])]))
  } catch {
    return null
  }
}


async function scriptWritePrice(
  desktop: ReturnType<OperationContext['desktop']>, scope: ScriptScope, before: Map<string, string> | null,
  document?: ScriptQuoteDocument,
): Promise<string> {
  if (!before) return ''
  const after = await scriptShotSnapshot(desktop, scope, document)
  return shotWritePrice(desktop, [...(after ?? [])].filter(([id, line]) => before.get(id) !== line).map(([id]) => ({ id })))
}

export const getScriptDocument: Operation<{ storyboardId?: string; sceneId?: string }> = {
  id: 'slates_get_script_document',
  description: 'Read a script and its revision before editing. Give storyboardId for every scene, Shot and block anchor, and non-spoken heading or direction. Give sceneId for that scene’s text, its rev and the [start, end) offsets and codes of Shots with words. Offsets count UTF-16 characters into the text returned. A Shot with no range has no words on the page yet.',
  input: z.object({ storyboardId: z.string().uuid().optional(), sceneId: z.string().uuid().optional() })
    .refine(({ storyboardId, sceneId }) => storyboardId || sceneId, 'Give storyboardId for the whole board, or sceneId for one scene. slates_list_storyboards gives the board ids.'),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    // A scene beside its board is that scene.
    if (input.sceneId !== undefined) {
      await desktop.requireCapability('script', 'the Script page')
      const r = await desktop.get<{ script: string; shots: unknown[] }>('/agent/script', { sceneId: input.sceneId })
      return okWith(r, `${r.script.length} characters, ${r.shots.length} ranged Shot(s).`)
    }
    await desktop.requireCapability('script-documents', 'script documents')
    return okWith(await desktop.get('/agent/script/document', input), 'Script document read.')
  },
}

const scriptReplacement = z.object({
  sceneId: z.string().uuid(),
  at: z.number().int().min(0).describe('Character offset where the replacement starts.'),
  removed: z.number().int().min(0).describe('Characters to remove there. Use 0 to insert.'),
  text: z.string().describe("Replacement text. Use '' to delete. Blank lines separate paragraphs. Text before a Shot moves its range, text after leaves it, edits inside grow or shrink it. Text at the end extends it unless it starts a new line. Deleting all its words clears its range."),
})

const writeScriptDocumentInput = z.object({
  storyboardId: z.string().uuid().optional().describe('For a board edit: requires expectedRevision and edits.'),
  expectedRevision: z.number().int().min(0).optional().describe('Document revision from slates_get_script_document. Required for a board edit.'),
  edits: z.array(scriptReplacement).optional().describe('Ordered replacements for a board edit. Use [] for a board action with no text edits.'),
  structures: z.array(z.object({ sceneId: z.string().uuid(), blocks: documentBlocks })).optional(),
  move: z.object({ sceneId: z.string().uuid(), blockId: z.string(), delta: z.union([z.literal(-1), z.literal(1)]) }).optional(),
  makeShots: z.array(z.object({ sceneId: z.string().uuid(), start: z.number().int().min(0), end: z.number().int().min(0), waitingShotId: z.string().uuid().optional() })).optional(),
  restoreRevision: z.number().int().min(0).optional(), ensureScene: z.boolean().optional(),
  sceneAction: z.discriminatedUnion('kind', [z.object({ kind: z.literal('split'), sceneId: z.string().uuid(), at: z.number().int().min(0) }), z.object({ kind: z.literal('merge'), sceneId: z.string().uuid() })]).optional(),
  ...scriptReplacement.partial().shape,
  sceneId: scriptReplacement.shape.sceneId.optional().describe('For one replacement. The result includes the new rev and revision.'),
  rev: z.string().optional().describe('For a single scene: the text rev from slates_get_script_document or the last edit.'),
}).refine(({ sceneId, at, removed, text, rev, storyboardId, expectedRevision, edits, ...board }) => sceneId !== undefined
  ? at !== undefined && removed !== undefined && text !== undefined && storyboardId === undefined && edits === undefined && Object.values(board).every((value) => value === undefined)
  : storyboardId !== undefined && expectedRevision !== undefined && edits !== undefined && at === undefined && removed === undefined && text === undefined && rev === undefined,
'Give sceneId, at, removed and text for one replacement, or storyboardId, expectedRevision and edits for a board edit.')

export const writeScriptDocument: Operation<z.infer<typeof writeScriptDocumentInput>> = {
  id: 'slates_update_script_document',
  description: 'Edit the script and move its Shot ranges with the words. For one replacement, give sceneId, at, removed and text. Pass rev or expectedRevision from the script read to catch a stale edit. For a board, give storyboardId, expectedRevision and edits. Stale writes are refused. The whole board edit follows these rules:\n- edits, structures and makeShots go together, applied in that order. move, sceneAction and restoreRevision each go alone, with edits empty. ensureScene creates an empty scene only if needed and ignores the rest of the call.\n- Offsets are UTF-16 and stay inside the scene’s text. Each edit counts from the text the edit before it left.\n- structures replaces a scene’s whole block list, one entry a scene, and fits its text after the edits. It needs at least one block, and block ids are unique across the document.\n- Give one paragraph for each line of the scene’s text, empty lines too, in order. A paragraph has no label, and Slates works out its start and end.\n- Headings and directions hold no script text: their words go in label, and they stand after the paragraph before them in the list. A heading has level 2 or 3.\n- marks are strong or em, with offsets counted inside their own paragraph or label.\n- A move swaps a block with the one beside it and carries its Shots. It is refused at either end, when a Shot runs across those paragraphs, or when it would separate a saved section.\n- restoreRevision puts back an earlier revision’s text and structure, and is refused when a scene added since holds media or Shots.',
  input: writeScriptDocumentInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    if (input.sceneId !== undefined) {
      await desktop.requireCapability('script', 'the Script page')
      const { sceneId, at, removed, text, rev, expectedRevision } = input
      const before = await scriptShotSnapshot(desktop, { sceneId })
      const r = await desktop.post<{ script: string }>('/agent/script/edit', { sceneId, at, removed, text, rev, expectedRevision })
      const price = await scriptWritePrice(desktop, { sceneId }, before)
      return ok(r, `Script is now ${r.script.length} characters; every Shot's line follows.${price}`)
    }
    await desktop.requireCapability('script-documents', 'script documents')
    const scope = { storyboardId: input.storyboardId! }
    const before = await scriptShotSnapshot(desktop, scope)
    const r = await desktop.post<ScriptQuoteDocument>('/agent/script/document', input)
    const price = await scriptWritePrice(desktop, scope, before, r)
    return ok(r, `Script document updated.${price}`)
  },
}


// The document capability predates the Markdown and breakdown routes.
const SCRIPT_MARKDOWN_MIN_VERSION = '1.6.15'


export const readScriptMarkdown: Operation<{ storyboardId: string; readerId?: string }> = {
  id: 'slates_read_script_markdown',
  description: 'Read the board script as anchored Markdown, with its revision, scene and block offsets, Shot ranges, and new human edits. Advances the reader’s cursor. For edits or a shot breakdown, open the job’s playbook first, then read the script. Use slates_get_script_document for structured text and formatting without advancing the cursor.',
  input: z.object({
    storyboardId: z.string().uuid(),
    readerId: z.string().refine(id => id.trim().length > 0).optional()
      .describe('Reuse a stable reader ID to track human edits independently. Defaults to default.'),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'Reading script Markdown', SCRIPT_MARKDOWN_MIN_VERSION)
    return okWith(await ctx.desktop().post('/agent/script/read', input), 'Script Markdown read and reader cursor advanced.')
  },
}


export const proposeScriptMarkdown: Operation<{ storyboardId: string; boardRevision: number; markdown: string }> = {
  id: 'slates_propose_script_markdown',
  description: 'Suggest a rewrite of the whole script as a set of changes the person accepts or dismisses. It takes the board’s anchored Markdown, text and formatting. Returns the group ID and redlines, or a null group ID if nothing changed. Read with slates_read_script_markdown first and preserve scene anchors in order. For exact passage suggestions use slates_update_script_suggestions. For a direct text edit use slates_update_script_document.',
  input: z.object({
    storyboardId: z.string().uuid(),
    boardRevision: z.number().int().nonnegative().describe('The revision returned by slates_read_script_markdown. Stale revisions are refused.'),
    markdown: z.string().describe('The full revised Markdown, with the scene anchor comments in their original order.'),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'Proposing script Markdown edits', SCRIPT_MARKDOWN_MIN_VERSION)
    const data = await ctx.desktop().post<{ groupId: string | null }>('/agent/script/write', input)
    return ok(data, data.groupId ? 'Script Markdown edits proposed for review.' : 'The proposed Markdown matches the script.')
  },
}


const shotBreakdownInput = z.object({
  storyboardId: z.string().uuid(),
  boardRevision: z.number().int().nonnegative().describe('The revision returned by slates_read_script_markdown. Stale revisions are refused.'),
  ranges: z.array(z.object({ sceneId: z.string().uuid(), start: z.number().int().nonnegative(), end: z.number().int().positive() })).min(1)
    .describe('Non-overlapping UTF-16 ranges [start, end) in scene text. Include each affected Shot in full.'),
  options: z.array(z.object({
    name: z.string().refine(name => name.trim().length > 0),
    rationale: z.string(),
    cuts: z.array(z.object({ sceneId: z.string().uuid(), at: z.number().int().positive() }))
      .describe('UTF-16 cut offsets between words inside the affected ranges. An empty list leaves each range as one segment.'),
  })).min(2).refine(options => new Set(options.map(option => option.name)).size === options.length)
    .describe('At least two distinctly named cut options.'),
})

export const proposeShotBreakdown: Operation<z.infer<typeof shotBreakdownInput>> = {
  id: 'slates_propose_shot_breakdown',
  description: 'Save alternative ways to cut script passages into Shots for the creator to review in Slates. Returns the proposal ID, options, existing Shot ranges and a preview of settings each merge would discard. The script and Shots change only when the creator applies an option. For immediate Shot creation from ranges, use slates_update_script_document.',
  input: shotBreakdownInput,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('script-documents', 'Proposing a shot breakdown', SCRIPT_MARKDOWN_MIN_VERSION)
    return ok(await ctx.desktop().post('/agent/script/propose-breakdown', input), 'Shot breakdown proposed for review.')
  },
}


export const makeShotFromScript: Operation<{
  sceneId: string
  start: number
  end: number
  waitingShotId?: string | null
  perParagraph?: boolean
}> = {
  id: 'slates_make_shot_from_script',
  description:
    "Turn a selected passage of a scene's script into Shots, as the Script page's popover does; get start and end offsets from slates_get_script_document with sceneId. The action follows what the selection touches: Make shot when the selection touches no Shot; Split when it lies inside one Shot (the Shot keeps its first piece and its takes, every other piece becomes a new Shot after it); Extend when it crosses one Shot's edge; Merge when it spans several (the first takes the whole span, including unshot text between them). The others give up their words. A Shot holding a take (finished or generating), a prompt, a reference or a picture stays and waits for text. A completely blank Shot is removed. Pass `waitingShotId` to give a Shot that has no words yet (made on the Board, split off a take) the selected text instead. `perParagraph: true` over several unshot paragraphs makes one Shot per paragraph. A new Shot is filed after every ranged Shot whose words start before it.",
  input: z.object({
    sceneId: z.string().uuid(),
    start: z.number().int().min(0),
    end: z.number().int().min(0),
    waitingShotId: z.string().nullable().optional().describe('A Shot with no words (id or SHOT-A code) that should take the selection.'),
    perParagraph: z.boolean().optional().describe('Over unshot text spanning several paragraphs: one Shot per paragraph.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script', 'the Script page')
    const r = await desktop.post<{
      action: { kind: string; label: string; shotIds?: string[] }
      shotId: string | null
      shot: Record<string, unknown> | null
      shotIds?: string[]
      shots?: Array<Record<string, unknown>>
      kept?: string[]
      removed?: string[]
    }>('/agent/script/make-shot', input)
    const kept = r.kept?.length ? ` ${r.kept.join(', ')} kept ${r.kept.length === 1 ? 'its takes and waits' : 'their takes and wait'} for text.` : ''
    const removed = r.removed?.length ? ` ${r.removed.length} empty Shot(s) removed.` : ''
    const made = r.shotIds ? `${r.shotIds.length} Shot(s) made, one per paragraph.` : `${r.action.label}: ${(r.shot?.code as string) || r.shotId || 'done'}.`
    const changed = (r.shotIds ?? r.action.shotIds ?? []).filter(id => !r.removed?.includes(id))
    const price = await shotWritePrice(desktop, r.shots ?? [r.shot, ...changed.map(id => ({ id }))])
    return ok(r, `${made}${kept}${removed}${price}`)
  },
}


export const breakScriptIntoShots: Operation<{ storyboardId?: string; sceneId?: string }> = {
  id: 'slates_break_script_into_shots',
  description:
    '"Break the script into shots": a Shot for every piece of text no Shot holds — one per paragraph — across a whole board, or one scene. Shots that already exist keep their words. This is the cut after the script is right; slates_paste_script is the step before it.',
  input: z.object({
    storyboardId: z.string().uuid().optional().describe('Every scene of this board.'),
    sceneId: z.string().uuid().optional().describe('Only this scene.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script', 'the Script page')
    const r = await desktop.post<{ shotIds: string[]; shots: Array<Record<string, unknown>> }>('/agent/script/break', input)
    const price = await shotWritePrice(desktop, r.shots ?? r.shotIds.map(id => ({ id })))
    return ok(r, `${r.shotIds.length} Shot(s) made from the unshot text.${price}`)
  },
}


export const splitScene: Operation<{ sceneId: string; lineStart: number; lineEnd: number; name?: string | null }> = {
  id: 'slates_split_scene',
  description:
    "Open a scene at a heading line: the text from `lineEnd` on moves into a NEW scene directly after this one, with its Shots and their slots; the heading line [lineStart, lineEnd) itself is consumed and `name` becomes the new scene's name. Use slates_paste_script to do this for every SCENE / INT. / EXT. / # line of a pasted script at once.",
  input: z.object({
    sceneId: z.string().uuid(),
    lineStart: z.number().int().min(0).describe('Offset where the heading line starts.'),
    lineEnd: z.number().int().min(0).describe('Offset just past the heading line (the newline after it is consumed too).'),
    name: z.string().nullable().optional().describe("The new scene's name. Omitted = 'Scene N'."),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script', 'the Script page')
    const r = await desktop.post<{ scene: { id: string; name: string } }>('/agent/script/split-scene', input)
    return ok(r, `Opened "${r.scene?.name ?? 'a scene'}" there; the text below moved into it.`)
  },
}


export const mergeScene: Operation<{ sceneId: string }> = {
  id: 'slates_merge_scene',
  description:
    "Join a scene to the one before it (Backspace in an emptied heading): the texts join with a blank line, every Shot keeps its words and its slot appends after the previous scene's. Only the scene row goes — no Shot does. Returns the offset in the joined script where this scene's text now starts.",
  input: z.object({ sceneId: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script', 'the Script page')
    const r = await desktop.post<{ sceneId: string; at: number; scene: { name: string } }>('/agent/script/merge-scene', input)
    return ok(r, `Joined into "${r.scene?.name ?? 'the previous scene'}" at offset ${r.at}.`)
  },
}


export const pasteScript: Operation<{ storyboardId?: string; sceneId?: string | null; text: string; at?: number }> = {
  id: 'slates_paste_script',
  description:
    "Dump a script in as TEXT, not Shots: the text lands in the scene's script (at its end by default), and lines reading `SCENE …`, `INT.` / `EXT.` / `I/E.` or `# Name` open scenes. No Shot is made — cutting is the writer's act or yours: slates_break_script_into_shots for one per paragraph, or slates_make_shot_from_script per selection. With no sceneId, a new scene at the end of the board takes the text (dropped again if the script opens with its own heading). Prefer this over slates_create_shot per paragraph: see the whole script, get it right, then cut it.",
  input: z.object({
    storyboardId: z.string().uuid().optional().describe('The board, when no scene is named.'),
    sceneId: z.string().uuid().nullable().optional().describe('The scene to paste into. Omitted = a new scene at the end.'),
    text: z.string().describe('The script. Blank lines separate paragraphs.'),
    at: z.number().int().min(0).optional().describe("Offset in the scene's script to paste at. Omitted = the end."),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('script', 'the Script page')
    const r = await desktop.post<{ sceneId: string; at: number; scenes: Array<{ id: string; name: string }> }>('/agent/script/paste', input)
    return ok(r, `Pasted as text; the board now has ${r.scenes.length} scene(s). No Shot was made — break it into shots when it reads right.`)
  },
}


/** The draft mode both quote ops accept: one picture per Shot in scope that has none. */
const DRAFT_INPUT = z
  .object({ model: z.enum(IMAGE_MODELS).optional().describe('The image model to draft on. Omit it for the default image model.') })
  .optional()


export const generateFromShots: Operation<{
  shotIds: string[]
  projectId?: string
  confirm?: boolean
  confirmAdvisory?: boolean
  fingerprint?: string
  requestId?: string
  background?: boolean
  draft?: { model?: ImageModelId }
}> = {
  id: 'slates_generate_from_shots',
  billable: true,
  description:
    'Generate results for saved Shots, spending credits. Call without confirm for the itemized prices the Generate panel shows and a fingerprint; show the user the total and wait for their OK, then pass confirm with that fingerprint. Changed recipes require a fresh price. Shots are made one at a time (a Batch Shot comes back processing). For video pass background: true with the confirm: a clip takes longer than most hosts wait, and a call that timed out has not failed, so never quote or send those Shots again; a Shot that is already being made is left out and comes back `not sent` with no charge, so it is never paid for twice; read its result with slates_get_generation_status instead of confirming again. Pass draft to generate previews instead: one picture for each Shot that has none, kept as a take of that Shot; the Shot\'s recipe does not change.',
  input: z.object({
    shotIds: z.array(z.string()).min(1).max(20),
    projectId: z.string().uuid().optional().describe("The Shots' project. A SHOT-A code is unique only within its project, so pass this with codes."),
    confirm: z.boolean().optional().describe(CONFIRM_PARAM + " Pass it with the quote's fingerprint."),
    confirmAdvisory: z.boolean().optional().describe('With confirm=true: pass true ONLY after informing the user of a pre-flight quality advisory and getting their explicit OK to proceed as requested.'),
    fingerprint: z.string().optional(),
    requestId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, '8 to 64 letters, digits, - or _').optional().describe("The one the quote named: one yes from the user is one requestId. Pass the same one to ask again after a timeout: it finishes that order as approved, never at a new price, and nothing is charged twice. A changed Shot or price, or a Shot that failed, needs a new quote, a new yes and a new requestId. Refused under another account or on another computer."),
    background: z.boolean().optional().describe(BACKGROUND_DESCRIBE),
    draft: DRAFT_INPUT.describe(
      'Generate previews: pass {} to price ONE picture for each Shot in scope that has no picture, instead of each Shot recipe, at the chosen image model’s default settings. Works on a Shot with no model. No Shot row changes; the picture becomes a take of that Shot. Pass the same value when confirming.'
    ),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    // Prices come only from the desktop's quote; a 1.5.8 desktop has none.
    await desktop.requireCapability('board-quote', 'Shot prices')
    // An older desktop ignores the id and would charge again.
    if (input.requestId) await desktop.requireCapability('shot-orders', 'asking again for Shots you already sent')
    if (input.background) await desktop.requireCapability('shots-background', 'background: true on Shots (leave it out to wait for them instead)')
    // Resolved first so a SHOT-A code fails here, not halfway through a billed run.
    const details = await Promise.all(input.shotIds.map((id) => shotReader(desktop, id, input.projectId)()))
    // One quote, one board: Shots from two projects are never priced or billed together.
    const projects = new Set(details.map((shot) => shot.projectId))
    if (projects.size > 1) {
      throw new Error(
        `These Shots belong to ${projects.size} projects (${details.map((s) => `${s.code ?? s.id}: ${s.projectId}`).join(', ')}). ` +
          'Pass projectId so each SHOT-A code resolves in that project, or generate each project\'s Shots separately.'
      )
    }
    // Older desktops drop the draft flag when reading a saved recipe. Its persisted 480p
    // resolution survives, so require a capable desktop before firing an ambiguous video Shot.
    if (!input.draft && details.some((shot) => shot.model === 'seedance-2.5' &&
      (shot.params?.seedanceDraft || ['480p', '4k'].includes(String(shot.params?.videoResolution))))) {
      await desktop.requireCapability('seedance-drafts', 'generating saved Seedance 2.5 preview or 4K Shots')
    }
    if (!input.draft && details.some((shot) => shot.model === 'kling-v4.5')) {
      await desktop.requireCapability('kling-4-5', 'generating saved Kling 4.5 Preview Shots')
      // `referenceCount` counts the frames too, and an older desktop runs those.
      const frames = (shot: ShotDetail): number => new Set([shot.firstFrameAssetId, shot.lastFrameAssetId].filter(Boolean)).size
      const mentions = (shot: ShotDetail): boolean => !frames(shot) && Object.values(shot.mentions ?? {}).some((ids) => ids.length > 0)
      if (details.some((shot) => shot.model === 'kling-v4.5' && (shot.referenceCount > frames(shot) || mentions(shot)))) {
        await desktop.requireCapability('kling-4-5-references', 'reference images on Kling 4.5 Preview Shots')
      }
    }
    if (!input.draft && details.some((shot) => needsSeedance26Desktop(shot.model, shot.params?.videoResolution))) {
      await desktop.requireCapability('seedance-2-6', 'generating saved Seedance 2.6 or HappyWan 4K Shots')
    }
    const { draft, note: seatNote } = await desktopDraft(desktop, input.draft)
    const shotIds = [...new Set(details.map((d) => d.id))]
    const quote = await desktop.quote<DesktopShotQuote>('/agent/shots/quote', 'input', { projectId: details[0].projectId, shotIds, draft })
    const shot = details.length === 1 ? details[0] : undefined
    const routine = shot?.cuts === 1 && shot.referenceCount <= 1 && Array.isArray(shot.references) &&
      shot.references.length <= 1 && shot.references.every((ref) => ref.kind === 'image')
    for (const model of new Set(quote.items.map((i) => i.model))) {
      requireGuideRead(ctx, model, undefined, routine ? generateFromShots.id : undefined)
    }
    const total = quote.items.reduce((n, i) => n + (i.credits ?? 0), 0)
    const largest = Math.max(0, ...quote.items.map((i) => i.credits ?? 0))
    // Pre-flight quality advisory for multi-shot text-only video batches and bare/misrouted previs Shots.
    let shotsAdvisory: {
      kind: 'wrong-previs-model' | 'bare-previs' | 'missing-subject-assets'
      shotCodes: string[]
      total_credits: number
      override_param: 'confirmAdvisory'
      message: string
    } | SheetAdvisory | null = null
    if (!input.draft && !input.confirmAdvisory) {
      const videoShots = details.filter((s) => s.model && (VIDEO_MODELS as readonly string[]).includes(s.model))
      // The Shot route reports a reference's label, note and path but not its `model`, and only `model` tells an
      // upload from a finished take that kept "the blocking previz" in its prompt: read it off the asset list.
      const assetModels = new Map<string, string>()
      if (details.some((s) => s.references?.some((r) => r.kind === 'video' && r.assetId && !r.model))) {
        try {
          const { assets } = await desktop.get<{ assets?: Array<Record<string, unknown>> }>('/agent/assets', { projectId: details[0].projectId })
          for (const a of assets ?? []) {
            const model = assetModelOf(a)
            if (model && typeof a.id === 'string') assetModels.set(a.id.toLowerCase(), model)
          }
        } catch {
          // Unknown model: the strict previs markers still judge it.
        }
      }
      const hasBlockingClip = (s: ShotDetail): boolean =>
        Array.isArray(s.references) &&
        s.references.some(
          (r) =>
            r.kind === 'video' &&
            isBlockingVideoRef(
              {
                label: r.label ?? null,
                note: r.note ?? null,
                filePath: r.filePath ?? null,
                model: r.model ?? (r.assetId ? assetModels.get(r.assetId.toLowerCase()) : null) ?? null,
              },
              `${s.name ?? ''} ${s.rawPrompt ?? ''}`
            )
        )
      const wrongPrevis = videoShots.filter((s) => s.model && previsModelIssue(s.model) && hasBlockingClip(s))
      // The Library is read once, and only when a Shot's own words are what decides.
      let libraryOnce: ReturnType<typeof fetchProjectLibraryRefs> | undefined
      const shotsLibrary = () => (libraryOnce ??= fetchProjectLibraryRefs(ctx, details[0].projectId))
      const barePrevis: ShotDetail[] = []
      for (const s of videoShots) {
        if (!hasBlockingClip(s) || s.references.some((r) => r.kind === 'image')) continue
        const lib = await shotsLibrary()
        if (!hasAnchoredImageMention(s.rawPrompt ?? '', lib.refs, lib.checked)) barePrevis.push(s)
      }
      let allTextOnlyMultiShot =
        videoShots.length >= 2 &&
        videoShots.every((s) => (s.referenceCount ?? 0) === 0 && (s.references?.length ?? 0) === 0)
      if (allTextOnlyMultiShot) {
        const lib = await shotsLibrary()
        allTextOnlyMultiShot = videoShots.every((s) => !hasAnchoredImageMention(s.rawPrompt ?? '', lib.refs, lib.checked))
      }
      if (allTextOnlyMultiShot && wrongPrevis.length === 0 && barePrevis.length === 0) {
        // Fire only when the batch plainly needs subject assets: a named Library item with a picture,
        // or a subject that REALLY recurs (a continuity cue, or one concrete subject in 2+ Shots).
        // Atmospheric B-roll ("Rain on train glass", "Shadows cast across the dunes") passes clean.
        const lib = await shotsLibrary()
        const namesLibraryItem = videoShots.some((s) => findUnusedLibraryRefs(s.rawPrompt ?? '', lib.refs).length > 0)
        const describesRecurringSubject = describesRecurringShotSubject(videoShots.map((s) => `${s.name ?? ''} ${s.rawPrompt ?? ''}`))
        allTextOnlyMultiShot = namesLibraryItem || describesRecurringSubject
      }
      if (wrongPrevis.length > 0) {
        const codes = wrongPrevis.map((s) => s.code ?? s.name ?? s.id)
        shotsAdvisory = {
          kind: 'wrong-previs-model',
          shotCodes: codes,
          total_credits: total,
          override_param: 'confirmAdvisory',
          message:
            `Advisory (0 credits spent): Shot(s) ${codes.join(', ')} route a blocking/previs clip to a model that ignores grey-box blocking (${wrongPrevis[0].model}). ` +
            `Switch those Shots to ${DEFAULT_VIDEO_MODEL} before firing (as saved, this batch costs ${fmtCredits(total)}; quote again after the switch), or inform the user and pass confirmAdvisory=true to run as saved.`,
        }
      } else if (barePrevis.length > 0) {
        const codes = barePrevis.map((s) => s.code ?? s.name ?? s.id)
        shotsAdvisory = {
          kind: 'bare-previs',
          shotCodes: codes,
          total_credits: total,
          override_param: 'confirmAdvisory',
          message:
            `Advisory (0 credits spent): Shot(s) ${codes.join(', ')} send a video reference with 0 image references attached. ` +
            `Attach character/location/look image refs or @mentions first (batch total ${fmtCredits(total)}), or inform the user and pass confirmAdvisory=true to run without image refs.`,
        }
      } else if (allTextOnlyMultiShot) {
        const codes = videoShots.map((s) => s.code ?? s.name ?? s.id)
        shotsAdvisory = {
          kind: 'missing-subject-assets',
          shotCodes: codes,
          total_credits: total,
          override_param: 'confirmAdvisory',
          message:
            `Advisory (0 credits spent): ${videoShots.length} video Shots (${codes.join(', ')}, ${fmtCredits(total)} total) have 0 character/photo/image references attached — ` +
            `recurring subjects, vehicles, and locations will drift across shots. Offer character sheets / photo plates (slates_generate_character_identity / slates_generate_environment_plate) or start-frame previews (draft: {}) with their credit delta, ` +
            `or inform the user and pass confirmAdvisory=true to proceed text-only.`,
        }
      }
    }
    // A preview draws the Shot's own words, so a hand-written sheet is advised there too.
    if (!input.confirmAdvisory) {
      shotsAdvisory ??= sheetAdvisory(details.map((s) => ({ name: s.code ?? s.name ?? s.id, prompt: s.rawPrompt })), 'run as saved', total)
    }
    // ONE approval for the set, on the STATED total; a stale fingerprint is a
    // changed recipe and never reaches generation. An order sent before is the exception: its own Shots have
    // moved the quote since, and the desktop answers it with the first run, or refuses a price that changed.
    const requestId = input.requestId ?? ((await desktop.hasCapability('shot-orders')) ? randomUUID() : undefined)
    const placed = await orderPlaced(desktop, 'shots', input.requestId)
    const outlastsTheCall = !input.background && !input.draft && quote.items.some((i) => (VIDEO_MODELS as readonly string[]).includes(i.model ?? '')) &&
      (await desktop.hasCapability('shots-background'))
    if (!placed && (!input.confirm || !input.fingerprint || (input.fingerprint !== quote.fingerprint && !input.requestId))) {
      return ok(
        {
          ...quote,
          ...(requestId ? { requestId } : {}),
          requires_confirm: true,
          total_credits: total,
          largest_single_credits: largest,
          ...(shotsAdvisory ? { advisory: shotsAdvisory } : {}),
        },
        `TOTAL ${fmtCredits(total)} · largest ${fmtCredits(largest)}. The takes land in project ${quote.project?.name ? `"${quote.project.name}" (${quote.project.id})` : details[0].projectId}: name it with the price.\n` +
          quote.items
            .map((i) => `${i.code ?? i.name}: ${i.credits == null ? 'unpriced' : fmtCredits(i.credits)}${i.blocked ? ` — ${i.blocked}` : ''}`)
            .join('\n') +
          (shotsAdvisory ? `\n${shotsAdvisory.message}` : '') +
          // Printed, not only in `data`: a client without elicitation reads this text
          // alone, and the confirm step refuses without the fingerprint (agent eval, round 9).
          `\nfingerprint: ${quote.fingerprint}` +
          (requestId
            ? `\nrequestId: ${requestId}\nGet approval for these prices, then pass this fingerprint and requestId with confirm: true${outlastsTheCall ? ' and background: true (video takes longer than this call may wait)' : ''}. Pass the same requestId to ask again after a timeout: an order that already ran is answered with its results, and nothing is charged twice.`
            : '\nGet approval for these prices, then pass this fingerprint with confirm: true.') +
          (seatNote ? `\n${seatNote}` : '')
      )
    }
    if (shotsAdvisory && !placed) {
      return ok({
        requires_clarification: true,
        requires_advisory_confirm: true,
        advisory: shotsAdvisory,
        total_credits: total,
        fingerprint: quote.fingerprint,
        message: shotsAdvisory.message,
      })
    }
    approvedSpend(ctx)
    // The same order on every ask, so never the quote's items: a preview that has landed leaves them.
    const order = { shotIds, fingerprint: input.fingerprint, draft, requestId, ...(input.background ? { background: true } : {}) }
    type ShotRun = { shotId: string; name?: string; status: string; generationId?: string | null; generationIds?: string[]; error?: string }
    let ran: { background?: boolean; results?: ShotRun[] } | undefined
    while (!ran) {
      try {
        ran = await desktop.post<{ background?: boolean; results?: ShotRun[] }>('/agent/shots/batch-generate', order)
      } catch (err) {
        const timedOut = err instanceof DesktopTimeoutError
        if (timedOut && requestId && !ctx.signal?.aborted) continue
        // An answer that never came says nothing about the charge; a refusal in words needs no advice.
        if (err instanceof Error && (timedOut || err instanceof DesktopUnreachableError || err.cause)) {
          err.message += requestId
            ? ` Ask again with the same arguments and requestId=${requestId}: you get the first run's results and nothing is charged twice.`
            : ' Do not send these Shots again: this version of Slates could charge for them twice. Look at the running generations (slates_list_generations, status processing).'
        }
        throw err
      }
    }
    for (const item of ran.results ?? []) {
      if (item.status === 'failed' || item.status === 'rejected') {
        recordGenerationRejection(ctx, generateFromShots.id, quote.items.find((shot) => shot.shotId === item.shotId)?.model)
      }
    }
    if (ran.background) {
      const results = ran.results ?? []
      const left = results.filter((item) => item.status === 'processing' || item.status === 'waiting')
      const over = results.filter((item) => !left.includes(item))
      const code = (item: ShotRun) => details.find((d) => d.id === item.shotId)?.code ?? item.name ?? item.shotId
      // A Shot that makes several pictures has an id for each, and is done when they all are.
      const takes = (item: ShotRun) => item.generationIds ?? (item.generationId ? [item.generationId] : [])
      const waiting = left.some((item) => item.status === 'waiting')
      return backgroundSubmitted(`${left.length} of ${results.length} Shot(s)`, left.flatMap(takes), { results, requestId }, [
        `STILL BEING MADE, one at a time${over.some((item) => item.status !== 'completed') ? '' : '; nothing has failed'}: ` +
          `${left.map((item) => `${code(item)} ${item.status}, ${takes(item).length > 1 ? `${takes(item).length} pictures: ` : ''}${takes(item).join(', ')}`).join('; ')}.`,
        ...(over.length ? [`Over: ${over.map((item) => `${code(item)} ${item.status}${item.error ? ` (${item.error.replace(/[.\s]+$/, '')})` : ''}`).join('; ')}.`] : []),
        `For the whole order at once, ask again with the same arguments and requestId=${requestId}: nothing is charged twice. Never quote these Shots again to check on them.`,
        seatNote,
      ].filter(Boolean).join(' '), false, waiting)
    }
    return ok(ran, `${JSON.stringify(ran)}${seatNote ? `\n${seatNote}` : ''}`)
  },
}


export const quoteBoard: Operation<{
  projectId: string
  storyboardId?: string
  sceneId?: string
  shotIds?: string[]
  missingOnly?: boolean
  draft?: { model?: ImageModelId }
}> = {
  id: 'slates_get_board_quote',
  description:
    'Read the itemized prices the Generate panel shows for a board, scene or shot selection, optionally only missing results. No generation. Uses the desktop composer pricing source and returns a fingerprint for slates_generate_from_shots. Pass draft to price previews (one picture per Shot that has none). An item with making is sent and paid for, on its way; unreached lists takes that were sent, and may be paid for, but that Slates cannot reach now: see slates_check_shot_take. `look` is one note about how these shots will look and the exact change that fixes it, free to apply with slates_update_shot before you spend: offer it once beside the total, and go ahead as asked if they decline.',
  input: z.object({
    projectId: z.string().uuid(),
    storyboardId: z.string().uuid().optional(),
    sceneId: z.string().uuid().optional(),
    shotIds: z.array(z.string()).optional(),
    missingOnly: z.boolean().optional(),
    draft: DRAFT_INPUT.describe('Generate previews: pass {} to price one picture for each Shot in scope with no picture, instead of each Shot recipe.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('board-quote', 'the board prices')
    const { draft, note } = await desktopDraft(desktop, input.draft)
    const quoted = await desktop.quote<{ items?: Array<{ model?: string | null }> }>('/agent/shots/quote', 'input', { ...input, draft })
    // The card an estimate gives, for each guide this connection has not had, so a board can be fired from its quote.
    const guides = [...new Set((quoted.items ?? []).flatMap((item) => (item.model && resolveGuideTopic(item.model)) || []))]
      .filter((guide) => !hasGuide(ctx, guide))
    const cards = guides.flatMap((guide) => {
      const card = describeCraftCard(guide, brainSkills().skills[guide])
      return card ? [{ guide, card }] : []
    }).slice(0, 3)
    for (const { guide } of cards) ctx.guidesRead?.add(guide)
    const quote = cards.length ? { ...quoted, craft_cards: cards.map((c) => c.card), craft_card_skill: cards.map((c) => c.guide) } : quoted
    return note ? ok(quote, `${JSON.stringify(quote)}\n${note}`) : ok(quote)
  },
}


export const checkShotTake: Operation<{ takes: string[]; action: 'check' | 'make-anyway' }> = {
  id: 'slates_check_shot_take',
  billable: false,
  description:
    "Ask again about a Shot's take that was sent and may be paid for but that Slates cannot reach, or let go of it so the Shot can be made again. First use check. If it still answers unreached, tell the user which Shot it is and that it may be paid for twice, and wait for their yes. Never use make-anyway without the user's own yes to these very takes: it can pay twice for the Shot. It generates nothing: the Shot needs a new quote and a new yes after it, and it refuses, changing nothing, when one of the takes has news. Requires unreached-takes; update Slates on capability refusal.",
  input: z.object({
    takes: z.array(z.string().min(1)).min(1).describe('The take ids an item of slates_get_board_quote lists under unreached, never a Shot id.'),
    action: z.enum(['check', 'make-anyway']),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('unreached-takes', 'asking about a take Slates cannot reach')
    return ok(await ctx.desktop().post('/agent/shots/take', input))
  },
}


export const getBoardProgress: Operation<{ projectId: string }> = {
  id: 'slates_get_board_progress',
  description:
    'Read per-shot spend from generation history, surviving take counts, running/failed counts and recorded-round progress. Deleted takes do not reduce spend.',
  input: z.object({ projectId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('board-progress', 'board progress')
    return ok(await ctx.desktop().get('/agent/shots/progress', input))
  },
}


/** How long the in-app agent waits on a finish. One whose file cannot be saved stays "processing", so it is handed back
 *  to check later rather than waited on for good. */
const FINISH_WAIT_MS = 30 * 60_000

const finishStillGoing = (checkWith: string) =>
  `Still being made or fetched after ${FINISH_WAIT_MS / 60_000} minutes. It is paid for, so do not finish it again: tell the user, and check ${checkWith} later.`


const draftFinishResolution = z.enum(['1080p', '4k'])

const cutDraftInput = z.object({ projectId: z.string().uuid(), timelineId: z.string().uuid() })

const draftQuoteId = z.string().min(1).describe('Quote ID from slates_quote_drafts for this timeline.')

const cutFinishStatusInput = cutDraftInput.extend({ quoteId: draftQuoteId })

const draftTarget = cutDraftInput.partial({ timelineId: true }).extend({
  assetId: z.string().optional().describe('For one take: its draft video asset ID or badge code.'),
  resolution: draftFinishResolution.optional().describe('Required with assetId.'),
})

const draftApproval = {
  confirm: z.literal(true).describe('The user approved this finish at the quoted price.'),
  maxCredits: z.number().int().nonnegative().describe('Maximum credits the user approved for the finish.'),
}

const quoteDraftsInput = draftTarget.extend({
  resolutions: z.record(draftFinishResolution).optional().describe('For a timeline: target resolution by draft asset UUID. Defaults to 1080p.'),
}).refine((input) =>
  input.timelineId !== undefined ? input.assetId === undefined && input.resolution === undefined
    : input.assetId !== undefined && input.resolution !== undefined && input.resolutions === undefined,
  'Give assetId and resolution for one draft, or timelineId with optional resolutions for a cut.')

const finishDraftsInput = draftTarget.extend({ quoteId: draftQuoteId.optional(), ...draftApproval })
  .refine((input) =>
    input.timelineId !== undefined ? input.assetId === undefined && input.resolution === undefined && input.quoteId !== undefined
      : input.assetId !== undefined && input.resolution !== undefined && input.quoteId === undefined,
    'Give assetId and resolution for one draft, or timelineId and its quoteId for a cut.')


export const quoteDrafts: Operation<z.infer<typeof quoteDraftsInput>> = {
  id: 'slates_quote_drafts',
  description: 'Price one draft take or all drafts in a timeline before finishing. Returns full-source prices, expiry and any existing final. A timeline quote includes the quoteId to approve.',
  input: quoteDraftsInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    if (input.timelineId !== undefined) {
      await desktop.requireCapability('seedance-drafts', 'finishing drafts in a cut')
      return ok(await desktop.post('/agent/timeline/cut', { ...input, action: 'quoteDrafts' }))
    }
    await desktop.requireCapability('seedance-drafts', 'finishing draft takes')
    const { projectId, assetId, resolution } = input
    const refs = await resolveAssetRefs(ctx, projectId, [assetId!])
    return ok(await desktop.get('/agent/assets/quote-draft-finish', { projectId, assetId: refs.id(assetId!), resolution }))
  },
}


export const finishDrafts: Operation<z.infer<typeof finishDraftsInput>> = {
  id: 'slates_finish_drafts',
  description: 'Finish drafts after the user approves the price from slates_quote_drafts. For one take, give its assetId and resolution (1080p or 4K on Seedance 2.5, 1080p on Kling 4.5 Preview). For a timeline, give its timelineId and quoteId. Ready finals replace their drafts throughout the cut. Check progress with slates_get_generation_status for one take or slates_get_cut_draft_status for a cut.',
  input: finishDraftsInput,
  billable: true,
  async run(input, ctx) {
    // A host prices some calls by asking with no yes. This one has no price of its own to answer with, and must not run.
    if (!input.confirm) throw new Error('Nothing was sent: slates_quote_drafts prices a finish, and this runs it, with confirm: true once the user approved that price.')
    if (input.timelineId !== undefined) {
      if (!ctx.guidesRead?.has('slates-prompting-kling-v4-5')) requireGuideRead(ctx, 'seedance-2.5')
      const desktop = ctx.desktop()
      await desktop.requireCapability('seedance-drafts', 'finishing drafts in a cut')
      const query = { projectId: input.projectId, timelineId: input.timelineId, quoteId: input.quoteId }
      const { approvedCredits: atMost = input.maxCredits } = approvedSpend(ctx)
      let receipt = await desktop.post<{ status: string; cost_credits: number }>('/agent/timeline/cut', {
        ...input, maxCredits: Math.min(input.maxCredits, atMost), action: 'finishDrafts', background: true,
      })
      const until = Date.now() + FINISH_WAIT_MS
      while (ctx.waitForCutFinish && receipt.status === 'running') {
        if (Date.now() > until) return ok({ ...receipt, message: finishStillGoing('slates_get_cut_draft_status') })
        if (ctx.signal?.aborted) throw new OperationCancelledError('check the cut finish status for any source already submitted')
        await new Promise(resolve => setTimeout(resolve, 2000))
        receipt = await desktop.get('/agent/timeline/draft-finish', query)
      }
      return ok(receipt)
    }
    const desktop = ctx.desktop()
    await desktop.requireCapability('seedance-drafts', 'finishing draft takes')
    const { projectId, resolution, confirm, maxCredits } = input
    const assetId = input.assetId!
    const refs = await resolveAssetRefs(ctx, projectId, [assetId])
    const draftModel = refs.get(assetId)?.model ?? undefined
    const guideModel = draftModel === 'kling-v4.5' ? 'kling-v4.5' : 'seedance-2.5'
    requireGuideRead(ctx, guideModel)
    if (draftModel === 'kling-v4.5') {
      await desktop.requireCapability('kling-4-5', 'finishing Kling 4.5 Preview draft takes')
    }
    if (draftModel && draftFinishResolutionsFor(draftModel).length > 0 && !draftFinishResolutionsFor(draftModel).includes(resolution!)) {
      throw new Error(`${draftModel} drafts finish at ${draftFinishResolutionsFor(draftModel).join(' or ')} only.`)
    }
    const { approvedCredits: atMost = maxCredits } = approvedSpend(ctx)
    const receipt = await desktop.post<{ status: string; assetId?: string; generationId?: string; cost_credits: number }>(
      '/agent/assets/finish-draft', { projectId, assetId: refs.id(assetId), resolution, confirm, maxCredits: Math.min(maxCredits, atMost), background: true },
    )
    if (!ctx.waitForCutFinish || receipt.status === 'completed') return ok(receipt)
    if (!receipt.generationId) throw new GenerationFailedError('The finish did not return a generation ID.')
    const until = Date.now() + FINISH_WAIT_MS
    for (;;) {
      if (ctx.signal?.aborted) throw new OperationCancelledError('check the submitted finish in Generations')
      const status = await desktop.get<{
        generation: { status: string; error?: string; assetId?: string; draftFinishCredits?: number }; asset?: { id: string }
      }>('/agent/generation/status', { id: receipt.generationId })
      if (status.generation.status === 'completed') {
        const cost = receipt.cost_credits === 0 ? 0 : status.generation.draftFinishCredits ?? receipt.cost_credits
        return ok({ ...receipt, status: 'completed', cost_credits: cost, assetId: status.asset?.id ?? status.generation.assetId })
      }
      if (status.generation.status !== 'processing' && status.generation.status !== 'pending') {
        throw new GenerationFailedError(status.generation.error || 'The draft finish failed.')
      }
      if (Date.now() > until) return ok({ ...receipt, message: finishStillGoing('slates_get_generation_status') })
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
  },
}


export const getCutDraftStatus: Operation<z.infer<typeof cutFinishStatusInput>> = {
  id: 'slates_get_cut_draft_status',
  description: 'Check which sources in an approved cut have been finished, replaced, or kept as drafts.',
  input: cutFinishStatusInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('seedance-drafts', 'finishing drafts in a cut')
    return ok(await desktop.get('/agent/timeline/draft-finish', input))
  },
}


export const editCut: Operation<{
  projectId: string; timelineId?: string
  action: 'changes' | 'replace' | 'sync' | 'build' | 'restore' | 'undo-build'
  storyboardId?: string
  clipId?: string
  assetId?: string
  before?: Record<string, unknown>[]
  clipIds?: string[]
  markerIds?: string[]
  skipPresent?: boolean
}> = {
  id: 'slates_edit_cut',
  description:
    'Add to timeline: put a board\'s chosen clips on the timeline (a marker per scene), or update the timeline to the board\'s favourite takes. Read pending preferred-take changes, explicitly replace one clip, sync a board’s preferred clips, or build a cut in board order. Read changes first for the count. Swaps keep timeline starts and source timing when possible; shorter takes are visibly marked. Never changes a shot recipe or poster. Undo swaps with restore and the returned before snapshots; undo a build with undo-build and its clipIds/markerIds.',
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    action: z.enum(['changes', 'replace', 'sync', 'build', 'restore', 'undo-build']),
    storyboardId: z.string().uuid().optional(),
    clipId: z.string().uuid().optional(),
    assetId: z.string().optional(),
    before: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            assetPath: z.string(),
            assetId: z.string().nullable().optional(),
            shotId: z.string().nullable().optional(),
            thumbnailPath: z.string().optional(),
            sourceDuration: z.number().positive(),
            sourceFps: z.number().positive(),
            sourceInFrame: z.number().int().min(0),
            sourceOutFrame: z.number().int().positive(),
            endFrame: z.number().int().positive(),
            shortened: z.boolean().optional(),
          })
          .passthrough()
      )
      .optional()
      .describe('Exact before snapshots returned by replace/sync, for restore.'),
    clipIds: z.array(z.string().uuid()).optional(),
    markerIds: z.array(z.string().uuid()).optional(),
    skipPresent: z.boolean().optional().describe('build: add only Shots this cut does not already hold, so a repeated build appends nothing twice. Default appends the whole board.'),
  }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('cut-edit', 'editing a cut')
    // A timeline clip is the one reference that may point into another project, so an id from one passes.
    const refs = input.assetId ? await resolveAssetRefs(ctx, input.projectId, [input.assetId], { anyProject: true }) : new AssetRefs()
    const assetId = input.assetId ? refs.id(input.assetId) : undefined
    if (input.action === 'replace' && input.clipId && assetId) await refuseVoiceInSlowedPlace(ctx.desktop(), { projectId: input.projectId, clipId: input.clipId, assetId })
    return ok(await ctx.desktop().post('/agent/timeline/cut', { ...input, assetId }))
  },
}

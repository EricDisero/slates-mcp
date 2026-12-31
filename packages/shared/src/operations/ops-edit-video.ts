import { audioCopyLineError, checkDuration, checkVideoResolution, defaultVideoResolutionFor, describeDurations, describeVideoResolutions, EDIT_SECONDS_TOLERANCE, editOutputSeconds, editSourceBilledSeconds, editSourceBounds, getModelCapability, promptLengthError, type VideoResolution } from '../prompts/model-capabilities.js'
import { describeRouting, getModelFact } from '../prompts/model-facts.js'
import { truncateText } from '../truncate-text.js'
import { compactAsset, describeResolvedRefs, previewAssets, resolveAssetRefs } from './asset-refs.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { desktopModelId } from './image-keys.js'
import { approvedCreditsField, approvedSpend, asksFirst, BACKGROUND_DESCRIBE, backgroundSubmitted, CONFIRM_PARAM, confirmGateSentence, creditsFromDollars, fmtCredits, folderBody, folderIdField, GenerationFailedError, heldBody, nameRunning, ok, type Operation, paidUnits, recordGenerationRejection, requestedCredits, requireGuideRead, stillArriving, toolPriceChanged, zEnum } from './op-contract.js'
import { priceOf } from './price.js'
import { droppedVideoParams, EDIT_VIDEO_AUDIO_MODELS, EDIT_VIDEO_CHOSEN_LENGTH, EDIT_VIDEO_DEFAULT, EDIT_VIDEO_ELEMENT_CAP, EDIT_VIDEO_ELEMENT_MODELS, EDIT_VIDEO_ELEMENTS_ONLY, EDIT_VIDEO_MODELS, EDIT_VIDEO_RESOLUTIONS, EDIT_VIDEO_SOURCE_WINDOWS, type EditVideoModel, extractDraftExpiresAt, museVideo2EditCostKey, omniFlashEditCostKey, SEEDANCE_25_EDIT_MAX_SECONDS, seedanceEditCostKey } from './video-keys.js'
import { z } from 'zod/v3'

/** The desktop's answer to a tool run sent with `maxCredits`: the run, or the measured price it refused to run above. */
interface ToolRunAnswer {
  success: boolean
  background?: boolean
  asset?: Record<string, unknown>
  generationId?: string
  generationIds?: string[]
  error?: string
  quoteExceeded?: { credits: number; costKey: string; fingerprint?: string }
}

// ── Edit video (video-to-video) ─────────────────────────────────

export const editVideo: Operation<{
  projectId: string
  sourceVideoAssetId: string
  prompt: string
  model?: EditVideoModel
  characterAssetIds?: string[]
  styleAssetIds?: string[]
  audioReferenceAssetIds?: string[]
  duration?: number
  // Widened to the full VideoResolution union because the Zod enum is GENERATED
  // from MODEL_CAPABILITIES and TypeScript can only see its element type, not
  // the values it actually holds at runtime. The runtime schema is the
  // narrowing authority — never re-state the list here, it moved once already
  // (1080p landed on the 2.5 edit row 2026-08-24).
  videoResolution?: VideoResolution
  seedanceFace?: boolean
  background?: boolean
  confirm?: boolean
  approvedCredits?: number
  folderId?: string | null
}> = {
  id: 'slates_edit_video',
  billable: true,
  description:
    // 🚨 NO PRICES, NO HAND-TYPED WINDOWS. This description carried five dollar
    // figures and three duration/resolution claims. The prices contradicted the
    // agent's own REAL NUMBERS ONLY rule (it may not repeat a figure it cannot
    // point to in a tool result) and go stale on the next rate change; the
    // windows are owned by MODEL_CAPABILITIES and are generated below into the
    // params that enforce them.
    'Swap the person, outfit or place in a video, or change its style from one instruction without masking. The edited clip is saved as a new asset. For an edit stacked on part of a timeline clip, use slates_edit_v2v_pass. Motion, camera and sound stay as they were and only what the prompt names changes (Muse Video 2 makes new sound unless the prompt says to keep it). Use when a clip is ~90% right (fix it, don\'t re-roll it) or to AI-edit the user\'s own footage. Engine routing, clip-length and resolution windows are on the `model` param (subject and style refs: ' + EDIT_VIDEO_ELEMENT_MODELS.join(', ') + ' only); seedanceFace:true for AI-character faces on seedance-2.5-edit. Cost is per second: output seconds on Omni Flash, input + output on Seedance and Muse Video 2; quote it with slates_estimate_generation_cost. muse-video-2-continue CONTINUES the clip instead: the prompt says only what happens next, and the result is the new footage alone. Subjects to swap IN go as characterAssetIds; style refs as styleAssetIds (up to the model\'s reference cap combined). The edited clip saves as a NEW asset linked to its parent (chain edits freely). Routing: the `model` param and slates-model-selection. Prompting: slates-prompting-seedance-2-5 / slates-prompting-omni-flash / slates-prompting-muse-video-2. ' +
    confirmGateSentence('any character or style reference'),
  input: z.object({
    projectId: z.string().uuid().describe('Project the source clip lives in.'),
    sourceVideoAssetId: z.string().describe('The VIDEO asset to edit — UUID or badge code ("VID-V3", bare "V3"); codes resolve against the project at call time. Clip-length windows per engine are on `model`.'),
    prompt: z.string().min(1).describe('The change, not the whole scene — e.g. "replace the man with @marcus", "change the weather to a rainy night", "turn the street into a neon Tokyo alley". For omni-flash-1-2-edit keep it simple and add "Keep everything else the same."'),
    // Clip windows and resolutions GENERATED from MODEL_CAPABILITIES.
    model: zEnum(EDIT_VIDEO_MODELS).optional().describe(
      // Routing GENERATED from MODEL_FACTS; the paragraph that stood here was
      // hand-written and carried per-second prices, which drift and which the
      // agent's own REAL NUMBERS ONLY rule forbids it repeating.
      `Default ${EDIT_VIDEO_DEFAULT}. Character and style references: ${EDIT_VIDEO_ELEMENTS_ONLY}\n` +
        `${describeRouting('video', 'edit')}\n` +
        `Source-clip length per engine: ${EDIT_VIDEO_SOURCE_WINDOWS}. Output resolution: ${describeVideoResolutions(EDIT_VIDEO_MODELS)}`
    ),
    characterAssetIds: z.array(z.string()).max(EDIT_VIDEO_ELEMENT_CAP).optional().describe('Subject/element image assets to swap IN (UUIDs or badge codes). ' + EDIT_VIDEO_ELEMENTS_ONLY),
    styleAssetIds: z.array(z.string()).max(EDIT_VIDEO_ELEMENT_CAP).optional().describe(`Style/appearance reference images. Max ${EDIT_VIDEO_ELEMENT_CAP} combined with characterAssetIds. ` + EDIT_VIDEO_ELEMENTS_ONLY),
    audioReferenceAssetIds: z.array(z.string()).max(Math.max(...EDIT_VIDEO_AUDIO_MODELS.map((m) => getModelCapability(m)?.maxReferenceAudio ?? 0))).optional().describe(`Voice or music clips, cited @Audio1, @Audio2… in the order given. ${EDIT_VIDEO_AUDIO_MODELS.join(', ')} only. A clip past the engine's cap or length window is refused, never trimmed.`),
    duration: z.number().int().optional().describe(`Output seconds on ${EDIT_VIDEO_CHOSEN_LENGTH.join(', ')}: ${describeDurations(EDIT_VIDEO_CHOSEN_LENGTH)}. Default: ${EDIT_VIDEO_CHOSEN_LENGTH.map((m) => `${m} ${getModelCapability(m)?.sourceClip?.outputDefaultsToSource ? 'the source length' : `${getModelCapability(m)?.duration?.default}s`}`).join(', ')}. Every other engine follows the source and refuses it.`),
    videoResolution: zEnum(EDIT_VIDEO_RESOLUTIONS).optional().describe(
      `seedance-2.5-edit (default ${defaultVideoResolutionFor('seedance-2.5-edit')}) and omni-flash-1-2-edit (default ${defaultVideoResolutionFor('omni-flash-1-2-edit')}; its 1080p and 4K are upscales).`
    ),
    seedanceFace: z.boolean().optional().describe(`seedance-2.5-edit ONLY: set true when a CHARACTER FACE is visible in the clip. Without it a face is blocked outright; with it the edit is priced higher: quote it with slates_estimate_generation_cost and the same flag. A face edit submitted without this flag is rejected, not silently downgraded.`),
    background: z.boolean().optional().describe(BACKGROUND_DESCRIBE),
    confirm: z.boolean().optional().describe(CONFIRM_PARAM),
    approvedCredits: approvedCreditsField,
    folderId: folderIdField,
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    // A desktop before the folder rule ignores folderId and files at the root.
    if (input.folderId !== undefined) await desktop.requireCapability('media-folder', 'choosing the folder a result lands in')
    await desktop.requireCapability('edit-video', 'video editing')
    if (input.background) {
      await desktop.requireCapability('background-generation', 'background generation')
    }
    const model = input.model ?? EDIT_VIDEO_DEFAULT
    const lengthError = promptLengthError(model, input.prompt)
    if (lengthError) throw new Error(lengthError)
    requireGuideRead(ctx, model)
    const isOmniFlashEdit = model === 'omni-flash-1-2-edit'
    const isSeedanceEdit = model === 'seedance-2.5-edit'
    const isContinue = model === 'muse-video-2-continue'
    const isMuseEdit = model === 'muse-video-2-edit' || isContinue
    // A continuation holds only the new footage (fal continue-video: "The output contains only the new clip").
    const continueNote = isContinue ? 'It holds only the new footage: place it after the source clip on the timeline.' : ''
    const cap = getModelCapability(model)
    // Source-clip window, read from the capability SSOT per engine — never a
    // model-id ternary. `max` undefined = any length (a continue sends its tail).
    const { min: minClipSeconds, max: maxClipSeconds } = editSourceBounds(model)
    // The enum is the union of the engines' rows, so each engine's own row decides.
    const resErr = checkVideoResolution(model, input.videoResolution)
    if (resErr) return ok({ requires_clarification: true, missing: ['videoResolution'], message: resErr })
    const dropped = droppedVideoParams(model, input)
    if (dropped) return ok(dropped)
    const label = getModelFact(model)?.label ?? model
    // An output length is a choice only where the row says so; elsewhere it follows the source.
    if (input.duration != null) {
      const durErr = cap?.sourceClip
        ? checkDuration(model, input.duration, { label })
        : `${model} follows the source clip's length and takes no duration. Drop duration, or pick ${EDIT_VIDEO_CHOSEN_LENGTH.join(' or ')}.`
      if (durErr) return ok({ requires_clarification: true, missing: ['duration'], message: durErr })
    }
    const copyErr = audioCopyLineError(model, input.prompt, label)
    if (copyErr) return ok({ requires_clarification: true, missing: ['prompt'], message: copyErr })
    const audioRefCount = input.audioReferenceAssetIds?.length ?? 0
    if (audioRefCount > (cap?.maxReferenceAudio ?? 0)) {
      throw new Error(
        (cap?.maxReferenceAudio ?? 0) === 0
          ? `${model} takes no reference audio. Drop audioReferenceAssetIds, or switch to ${EDIT_VIDEO_AUDIO_MODELS.join(' or ')}.`
          : `${model} takes at most ${cap?.maxReferenceAudio} reference audio clips (you passed ${audioRefCount}).`
      )
    }

    if (!EDIT_VIDEO_ELEMENT_MODELS.includes(model) && ((input.characterAssetIds?.length ?? 0) > 0 || (input.styleAssetIds?.length ?? 0) > 0)) {
      throw new Error(
        `${model} takes the prompt and the source clip only on this op — no character/style reference images. Drop the refs, or switch to ${EDIT_VIDEO_ELEMENT_MODELS.join(' or ')}, which take them.`
      )
    }

    // Resolve refs (UUIDs or badge codes) against the project AT CALL TIME.
    const refInputs = [
      { ref: input.sourceVideoAssetId, role: 'source clip' },
      ...(input.characterAssetIds ?? []).map((ref) => ({ ref, role: 'subject element' })),
      ...(input.styleAssetIds ?? []).map((ref) => ({ ref, role: 'style' })),
      ...(input.audioReferenceAssetIds ?? []).map((ref) => ({ ref, role: 'audio reference' })),
    ]
    const resolved = await resolveAssetRefs(ctx, input.projectId, refInputs.map((r) => r.ref))
    const rid = (ref: string): string => resolved.get(ref)?.id ?? ref
    const sourceId = rid(input.sourceVideoAssetId)
    const characterAssetIds = (input.characterAssetIds ?? []).map(rid)
    const styleAssetIds = (input.styleAssetIds ?? []).map(rid)
    const audioReferenceAssetIds = (input.audioReferenceAssetIds ?? []).map(rid)
    const refEcho = describeResolvedRefs(refInputs, resolved)

    const modelElementCap = getModelCapability(model)?.maxIngredientImages ?? 0
    if (characterAssetIds.length + styleAssetIds.length > modelElementCap) {
      throw new Error(`${model} takes at most ${modelElementCap} subject and style references combined.`)
    }

    // The billed key needs the clip's duration (ceiled). Read it from the
    // project's asset records — the desktop route independently re-validates.
    const { assets } = await desktop.get<{ assets: Array<{ id?: string; type?: string; duration?: number }> }>(
      '/agent/assets',
      { projectId: input.projectId }
    )
    const sourceRow = (assets ?? []).find((a) => String(a.id).toLowerCase() === sourceId.toLowerCase())
    if (!sourceRow) throw new Error(`Source asset not found in project: ${input.sourceVideoAssetId}`)
    if (sourceRow.type !== 'video') throw new Error('sourceVideoAssetId must reference a VIDEO asset.')
    const clipSeconds = Number(sourceRow.duration)
    if (!Number.isFinite(clipSeconds) || clipSeconds <= 0) {
      throw new Error('Source clip has no recorded duration — cannot quote the edit. Re-import the clip or pick another.')
    }
    // A row with a hard provider limit sets its own slack (`referenceSecondsTolerance`), else the probe slack.
    const slack = cap?.referenceSecondsTolerance ?? EDIT_SECONDS_TOLERANCE
    if (clipSeconds < minClipSeconds - slack) {
      throw new Error(`Source clip is ${clipSeconds.toFixed(1)}s, and ${model} needs at least ${minClipSeconds}s. Pick a longer clip.`)
    }
    if (maxClipSeconds != null && clipSeconds > maxClipSeconds + slack) {
      throw new Error(
        `Source clip is ${clipSeconds.toFixed(1)}s — ${model} accepts ${minClipSeconds}–${maxClipSeconds}s. ` +
          // With no slack a trim to exactly the cap can measure a few hundredths over it again.
          `Trim it first with slates_trim_video (e.g. inSec 0, outSec ${slack === 0 ? maxClipSeconds - 0.1 : maxClipSeconds}), then edit the trimmed clip` +
          (maxClipSeconds < SEEDANCE_25_EDIT_MAX_SECONDS ? ', or switch to seedance-2.5-edit which accepts up to 30s' : '') +
          '.'
      )
    }
    // A desktop without Omni Flash 1.2 gets the 1.1 edit seat at the same price, on a clip 1.1 takes
    // (`desktopModelId`), resolved before the quote so a job it cannot run is refused before the agent confirms it.
    const seat = await desktopModelId(desktop, model as string, `${model} editing`, clipSeconds)
    const billedSeconds = editOutputSeconds(model, clipSeconds, input.duration)
    // Muse Video 2 bills the source's sent seconds on top of the output.
    const inputSeconds = isMuseEdit ? editSourceBilledSeconds(model, clipSeconds) : 0
    // Three key shapes — Seedance carries a resolution and face route, Omni Flash
    // carries a resolution, and Muse Video 2 bills input + output seconds.
    const costKey = isMuseEdit
      ? museVideo2EditCostKey(model as 'muse-video-2-edit' | 'muse-video-2-continue', inputSeconds, billedSeconds)
      : isSeedanceEdit
      ? seedanceEditCostKey({
          duration: billedSeconds,
          // Cast to the full union, never to the row's current two-or-three
          // values: MODEL_CAPABILITIES is the narrowing authority and that list
          // moves (1080p landed on the 2.5 edit row 2026-08-24).
          videoResolution: (input.videoResolution ?? defaultVideoResolutionFor('seedance-2.5-edit')) as VideoResolution,
          seedanceFace: input.seedanceFace === true,
        })
      : omniFlashEditCostKey(billedSeconds, (input.videoResolution ?? defaultVideoResolutionFor('omni-flash-1-2-edit')) as VideoResolution)

    // `list` is what the edit is approved at and sent held to, in the desktop's unit.
    const { credits: totalCents, list: quotedCredits } = await priceOf(ctx, costKey, { inProject: true })
    const requested = requestedCredits(ctx, input)
    if (requested != null && quotedCredits > requested) return toolPriceChanged(`${model} edit`, requested, { credits: quotedCredits, costKey })

    // Confirm gate — look-first: preview the source clip + refs so the LLM
    // sees what it's editing before committing spend (mirrors generateVideo).
    if (asksFirst(ctx, input, totalCents > CONFIRM_CREDITS || refInputs.length > 1)) {
      const previews = await previewAssets(ctx, [
        { id: sourceId, type: 'video' as const, role: 'source clip' },
        ...characterAssetIds.map((id) => ({ id, type: 'image' as const, role: 'subject element' })),
        ...styleAssetIds.map((id) => ({ id, type: 'image' as const, role: 'style' })),
      ])
      return {
        text:
          `Cost: ${fmtCredits(totalCents)} to ${model === 'muse-video-2-continue' ? `continue a ${clipSeconds.toFixed(1)}s clip with ${billedSeconds}s of new footage` : `edit a ${billedSeconds}s clip`} with ${model} (${costKey}). ` +
          `${refEcho} Re-call with confirm=true, approvedCredits=${quotedCredits} after the user explicitly OKs the spend.`,
        images: previews.flatMap((p) => p.images),
        data: {
          requires_confirm: true,
          approvedCredits: quotedCredits,
          model,
          variant: costKey,
          billed_seconds: billedSeconds,
          ...(inputSeconds ? { billed_input_seconds: inputSeconds } : {}),
          clip_seconds: clipSeconds,
          estimated_cents: totalCents,
          estimated_credits: totalCents,
          references: previews.map((p) => ({ ref: p.ref, role: p.role, ...p.meta })),
        },
      }
    }

    const approved = approvedSpend(ctx, input)
    const startedAt = Date.now()
    const result = await desktop.post<ToolRunAnswer>('/agent/generation/edit-video', {
      projectId: input.projectId,
      model: seat.model,
      prompt: input.prompt,
      sourceVideoAssetId: sourceId,
      characterAssetIds,
      styleAssetIds,
      ...(audioReferenceAssetIds.length ? { audioReferenceAssetIds } : {}),
      // The output length on a `sourceClip` engine, resolved here so the desktop bills the quoted key.
      ...(cap?.sourceClip ? { duration: billedSeconds } : {}),
      videoResolution: input.videoResolution,
      seedanceFace: input.seedanceFace,
      ...folderBody(input.folderId),
      background: input.background,
      ...heldBody(quotedCredits, approved.quoteFingerprint),
    }).catch((error: unknown) => nameRunning(desktop, 'video', 1, input.projectId, startedAt, error))
    if (result.quoteExceeded) return toolPriceChanged(`${model} edit`, quotedCredits, result.quoteExceeded)
    const arriving = stillArriving('video edit', result, totalCents)
    if (arriving) return arriving
    if (!result.success) throw new GenerationFailedError(result.error ?? 'Video edit failed')
    if (result.background) {
      const ids = result.generationId ? [result.generationId] : []
      return backgroundSubmitted(`${billedSeconds}s video ${isContinue ? 'continuation' : 'edit'} (${model})`, ids, {
        model,
        ...(seat.note ? { ranOn: seat.model } : {}),
        variant: costKey,
        projectId: input.projectId,
        sourceVideoAssetId: sourceId,
        cost_cents: totalCents,
        cost_credits: totalCents,
      }, [refEcho, seat.note, continueNote].filter(Boolean).join(' '))
    }

    return {
      text:
        `${isContinue ? `${billedSeconds}s of new footage continuing the clip` : `Edited ${billedSeconds}s clip`} saved as a new asset in project ${input.projectId} ` +
        `for ${fmtCredits(totalCents)} via ${model}. ` +
        `Edit: "${truncateText(input.prompt, 60)}${input.prompt.length > 60 ? '...' : ''}"` +
        (refEcho ? ` ${refEcho}` : '') +
        (seat.note ? ` ${seat.note}` : '') +
        (continueNote ? ` ${continueNote}` : ''),
      data: {
        model,
        ...(seat.note ? { ranOn: seat.model } : {}),
        variant: costKey,
        projectId: input.projectId,
        sourceVideoAssetId: sourceId,
        billed_seconds: billedSeconds,
        cost_cents: totalCents,
        cost_credits: totalCents,
        ...paidUnits(1),
        asset: result.asset,
        generationId: result.generationId,
      },
    }
  },
}

// ── Trim a video to an exact window (fit-to-model primitive) ────

export const trimVideo: Operation<{
  projectId: string
  assetId: string
  inSec?: number
  outSec: number
  pieces?: { splitsAtSec?: number[]; longestSec?: number; shareSec?: number }
}> = {
  id: 'slates_trim_video',
  description:
    'Save a shorter copy of a video file into Media; the timeline does not change. To shorten a clip on the timeline, use slates_edit_timeline_clips. The copy is an exact [inSec, outSec] window, linked to the original, which is untouched. This is the fit-to-model primitive: when a clip is longer than the edit or reference window the chosen model accepts (its `model` param and estimate state the window), trim it first, then edit the trimmed clip. Exact re-encode (not a keyframe-snapped cut) so the result honors hard duration caps to the frame; any phone rotation flag is baked into the pixels in the same pass. The new clip lands with correct duration/width/height immediately. inSec defaults to 0. Pass pieces to cut the window into SEVERAL clips in one call, as the Trim & split dialog does (split points, or Auto-split by longest piece, with seconds shared between neighbours); every new clip comes back.',
  input: z.object({
    projectId: z.string().uuid().describe('Project the clip lives in.'),
    assetId: z
      .string()
      .describe('The VIDEO asset to trim — UUID or badge code ("VID-V3", bare "V3"); resolves against the project at call time.'),
    inSec: z.number().min(0).optional().describe('Trim start in seconds (default 0).'),
    outSec: z.number().positive().describe('Trim end in seconds. Must be greater than inSec.'),
    pieces: z
      .object({
        splitsAtSec: z.array(z.number().positive()).max(60).optional().describe('Cut the window at these seconds of the clip (Split here): each at least 0.15 s inside inSec and outSec and 0.2 s from the next.'),
        longestSec: z.number().min(1).max(60).optional().describe('Auto-split: even pieces, none longer than this (Longest piece). Use instead of splitsAtSec.'),
        shareSec: z.number().min(0).max(5).optional().describe('Pieces share: each piece also holds this many seconds of the next (default 0), so an edit can carry on into the next clip.'),
      })
      .strict()
      .optional()
      .describe('Cut the window into several clips instead of one. Needs splitsAtSec or longestSec.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    const resolved = await resolveAssetRefs(ctx, input.projectId, [input.assetId])
    const assetId = resolved.get(input.assetId)?.id ?? input.assetId
    const inSec = input.inSec ?? 0
    if (input.outSec - inSec < 0.05) {
      throw new Error('outSec must be at least ~0.1s after inSec.')
    }
    if (input.pieces) {
      // 1.6.0 would cut the one window and ignore pieces without a word.
      await desktop.requireCapability('trim-pieces', 'cutting a clip into pieces')
      if (input.pieces.splitsAtSec === undefined && input.pieces.longestSec === undefined) {
        throw new Error('pieces needs splitsAtSec (where to cut) or longestSec (Auto-split by longest piece).')
      }
      const cut = await desktop.post<{ assets: Array<Record<string, unknown>>; pieces: Array<{ start: number; end: number }> }>('/agent/assets/trim-video', {
        assetId,
        inSec,
        outSec: input.outSec,
        pieces: input.pieces,
      })
      const named = cut.assets.map((a, i) => `${(a.code as string | undefined) ?? (a.id as string)} (${cut.pieces[i].start.toFixed(1)}–${cut.pieces[i].end.toFixed(1)}s)`)
      return {
        text: `Cut ${cut.assets.length} clip${cut.assets.length === 1 ? '' : 's'} from the ${inSec.toFixed(1)}–${input.outSec.toFixed(1)}s window: ${named.join(', ')}. Edit or generate from them by id/code.`,
        data: { assets: cut.assets, pieces: cut.pieces },
      }
    }
    const r = await desktop.post<{ asset?: Record<string, unknown> }>('/agent/assets/trim-video', {
      assetId,
      inSec,
      outSec: input.outSec,
    })
    const a = r.asset as { id?: string; code?: string | null; label?: string | null } | undefined
    const name = a?.code ?? a?.id ?? 'new clip'
    return {
      text:
        `Trimmed clip saved as ${name}${a?.label ? ` — ${a.label}` : ''} ` +
        `(${(input.outSec - inSec).toFixed(1)}s, ${inSec.toFixed(1)}–${input.outSec.toFixed(1)}s). ` +
        `Edit or generate from it by its new id/code.`,
      data: { asset: r.asset },
    }
  },
}

// ── Generation status (background mode) ─────────────────────────

export const getGenerationStatus: Operation<{ generationId: string; waitSeconds?: number }> = {
  id: 'slates_get_generation_status',
  description:
    'Poll one generation by id after a background=true submit. Returns status (pending/processing/completed/failed/cancelled), the error on failure, and the finished asset (id, code, filePath). Pass waitSeconds 45: the call returns the moment the generation ends, so one call replaces many quick polls, each of which re-reads your whole context. A video commonly takes a few calls. Generations survive app restarts.',
  input: z.object({
    generationId: z.string().uuid(),
    waitSeconds: z
      .number()
      .int()
      .min(0)
      .max(50)
      .optional()
      .describe('Wait up to this many seconds, returning early when it ends. Use 45.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('background-generation', 'background generation')
    const deadline = Date.now() + Math.min(Math.max(input.waitSeconds ?? 0, 0), 50) * 1000
    for (;;) {
      const r = await desktop.get<{
        found?: boolean
        status?: string
        note?: string
        generation?: Record<string, unknown>
        asset?: Record<string, unknown> | null
        draftExpiresAt?: string
        /** The take belongs to an order of Shots that Slates closed on, with some never sent. */
        order?: { requestId: string; shotIds: string[]; draft?: unknown; note?: string }
      }>('/agent/generation/status', { id: input.generationId })
      const g = r.generation
      const status = (g?.status as string | undefined) ?? r.status
      const failed = status === 'failed' || status === 'rejected'
      if (failed) recordGenerationRejection(ctx, getGenerationStatus.id, g?.model)
      const terminal = status === 'completed' || failed || status === 'cancelled'
      if (terminal || Date.now() >= deadline) {
        if (!g) return ok(r)
        const draftExpiresAt = r.draftExpiresAt ?? extractDraftExpiresAt(r.asset)
        // Slim the payload: the raw generation row (full prompt/settings)
        // and full asset row are context bloat — return the fields the
        // agent acts on, with the EXACT billed cost front and center.
        const answer = {
          status,
          // The app's own words, "Waiting in line, 3 ahead". What to do about it is said here, not in the description every turn pays for.
          ...(g.waiting ? { waiting: `${g.waiting}. It is paid for and starts by itself: tell the user its place and do not send it again.` } : {}),
          cost_credits: typeof g.draftFinishCredits === 'number'
            ? g.draftFinishCredits
            : g.cost != null ? creditsFromDollars(g.cost as number) : null,
          error: g.error ?? null,
          model: g.model,
          completed_at: g.completedAt ?? null,
          ...(draftExpiresAt ? { draftExpiresAt } : {}),
          ...(r.order ? { order: r.order } : {}),
          asset: r.asset
            ? { ...compactAsset(r.asset), file_path: (r.asset as { filePath?: string }).filePath }
            : null,
        }
        return ok(answer)
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(3000, deadline - Date.now())))
    }
  },
}

export const listGenerations: Operation<{
  projectId?: string
  status?: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled'
  limit?: number
}> = {
  id: 'slates_list_generations',
  description:
    "List recent and in-flight generations (newest first), optionally filtered by project and/or status. Use status='processing' to see everything still running, or no filter to review the recent history with costs and errors.",
  input: z.object({
    projectId: z.string().uuid().optional(),
    status: z.enum(['pending', 'processing', 'completed', 'failed', 'cancelled']).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('background-generation', 'background generation')
    return ok(
      await desktop.get('/agent/generation/list', {
        projectId: input.projectId,
        status: input.status,
        // Default cap — an unbounded history dump is a context leak.
        limit: input.limit ?? 20,
      })
    )
  },
}

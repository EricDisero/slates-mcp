import {
  type AspectRatio,
  type VideoResolution,
  checkFramesWithReferenceMedia,
  checkReferenceShape,
  frameReferenceSlots,
  getModelCapability,
  maxIngredientImagesFor,
  maxReferenceVideosFor,
  previsModelIssue,
  supportsFinishableDraft,
  videoResolutionsFor,
} from '../prompts/model-capabilities.js'
import { getModelFact } from '../prompts/model-facts.js'
import {
  type AssetRefs,
  fetchProjectLibraryRefs,
  findUnusedLibraryRefs,
  hasAnchoredImageMention,
  isBlockingVideoRef,
} from './asset-refs.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { referenceCapRefusal } from './image-keys.js'
import { fmtCredits, ok, type OperationContext, type OperationResult } from './op-contract.js'
import {
  DEFAULT_VIDEO_MODEL,
  MINIMAX_FREE_REF_IMAGES,
  MINIMAX_FREE_REF_IMAGES_BY_MODEL,
  MINIMAX_MODELS,
  type VideoModel,
  minimaxRefImageCount,
  omniFlashRefCap,
  referenceSecondsRefusal,
  seedanceFaceRoute,
  videoCostKey,
} from './video-keys.js'

export interface GenerateVideoInput {
  prompt?: string
  model: string
  projectId?: string
  aspectRatio?: AspectRatio
  duration?: number
  videoResolution?: VideoResolution
  firstFrameAssetId?: string
  lastFrameAssetId?: string
  ingredientAssetIds?: string[]
  characterAssetIds?: string[]
  environmentAssetIds?: string[]
  styleAssetIds?: string[]
  videoReferenceAssetId?: string
  videoReferenceSeconds?: number
  audioReferenceAssetId?: string
  videoReferenceAssetIds?: string[]
  videoReferenceSecondsEach?: number[]
  audioReferenceAssetIds?: string[]
  audioReferenceSpokenText?: string[]
  sound?: boolean
  seedanceDraft?: boolean
  batch?: boolean
  seedanceFace?: boolean
  seedanceRealFace?: boolean
  realFaceConsent?: boolean
  background?: boolean
  confirm?: boolean
  confirmAdvisory?: boolean
  approvedCredits?: number
  folderId?: string | null
}

/** The reply when a video prices above what was approved, or its resolved inputs changed since approval: nothing ran, and the returned ceiling/fingerprint are what to confirm. */
export function videoPriceChanged(
  model: string,
  costKey: string,
  credits: number,
  approved: number,
  opts?: { debit?: number; fingerprint?: string; listOnly?: boolean },
) {
  const debit = opts?.debit
  const discounted = debit != null && debit !== credits
  const inputsChanged = credits <= approved
  const debitNote = discounted ? ` (your tier debits ${fmtCredits(debit)})` : ''
  const message = inputsChanged
    ? `Nothing ran. The inputs for this ${model} call (${costKey}) changed since it was quoted ` +
      `(list ceiling ${fmtCredits(credits)}${debitNote}). Review the updated composition and re-call with confirm=true and approvedCredits=${credits}.`
    : discounted || opts?.listOnly
      ? `Nothing ran. This ${model} call (${costKey}) has list ceiling ${fmtCredits(credits)}${debitNote}, ` +
        `above the ${fmtCredits(approved)} approved. Confirm the desktop ceiling with confirm=true and approvedCredits=${credits}.`
      : `Nothing ran. This ${model} call now prices at ${fmtCredits(credits)} (${costKey}), above the ${fmtCredits(approved)} approved: ` +
        `a reference measured longer, or the prompt names a character or look that brings a billed input. ` +
        `Tell the user, and once they approve, re-call with confirm=true and approvedCredits=${credits}.`
  return {
    requires_confirm: true,
    quote_exceeded: true,
    model,
    variant: costKey,
    estimated_cents: credits,
    estimated_credits: credits,
    approvedCredits: credits,
    ...(discounted ? { debit_credits: debit } : {}),
    ...(opts?.fingerprint ? { quote_fingerprint: opts.fingerprint } : {}),
    message,
  }
}

/**
 * Offline per-model reference-shape and cap validation for `slates_generate_video`.
 * Returns a clarification result to return immediately, or `null` when all shape constraints pass.
 */
export function validateVideoReferenceShape(
  input: GenerateVideoInput,
  referenceClips: number[],
): OperationResult | null {
  // Omni Flash 1.2's SHAPE constraints.
  if (input.model === 'omni-flash-1-2') {
    const videoRefs = (input.videoReferenceAssetIds?.length ?? 0) + (input.videoReferenceAssetId ? 1 : 0)
    const audioRefs = (input.audioReferenceAssetIds?.length ?? 0) + (input.audioReferenceAssetId ? 1 : 0)
    const imageRefs =
      (input.ingredientAssetIds?.length ?? 0) +
      (input.characterAssetIds?.length ?? 0) +
      (input.environmentAssetIds?.length ?? 0) +
      (input.styleAssetIds?.length ?? 0)
    const hasRefs = imageRefs + videoRefs > 0
    const refCount = imageRefs + (hasRefs && input.firstFrameAssetId && getModelCapability(input.model)?.firstFrameRidesAsReference ? 1 : 0)
    const refSeconds = [
      ...(input.videoReferenceAssetId && input.videoReferenceSeconds != null ? [input.videoReferenceSeconds] : []),
      ...(input.videoReferenceSecondsEach ?? []),
    ]
    const shapeError =
      audioRefs > 0
        ? 'Omni Flash takes no audio references. Drop them, or switch to seedance-2.5 or happywan, which read reference audio.'
        : hasRefs && input.lastFrameAssetId
          ? 'Omni Flash takes a last frame only without references: references ride a different endpoint, with no end-frame slot. Drop the last frame or the references.'
          : input.lastFrameAssetId && !input.firstFrameAssetId
            ? 'Omni Flash needs a start frame (firstFrameAssetId) with a last frame.'
            : refCount > omniFlashRefCap
              ? `Omni Flash takes at most ${omniFlashRefCap} reference images combined (at most 3 of one character, 2 characters), a start frame included (you passed ${refCount}). Trim the list.`
              : checkReferenceShape(input.model, {
                  duration: input.duration,
                  lastFrame: !!input.lastFrameAssetId,
                  referenceVideoCount: videoRefs,
                  referenceVideoSeconds: refSeconds,
                  label: 'Omni Flash',
                })?.replace('Trim it first.', 'Trim it first with slates_trim_video.') ?? null
    if (shapeError) {
      return ok({ requires_clarification: true, missing: [], message: shapeError })
    }
  }

  // HappyWan's, MAGI-2's and Kling 4.5 Preview's SHAPE constraints.
  if (input.model === 'happywan' || input.model === 'magi-2' || input.model === 'kling-v4.5') {
    const label = getModelFact(input.model)?.label ?? input.model
    const cap = getModelCapability(input.model)
    const imageRefs =
      (input.ingredientAssetIds?.length ?? 0) +
      (input.characterAssetIds?.length ?? 0) +
      (input.environmentAssetIds?.length ?? 0) +
      (input.styleAssetIds?.length ?? 0)
    const videoRefs = (input.videoReferenceAssetIds?.length ?? 0) + (input.videoReferenceAssetId ? 1 : 0)
    const audioRefs = (input.audioReferenceAssetIds?.length ?? 0) + (input.audioReferenceAssetId ? 1 : 0)
    const refImages = imageRefs
    const refAll = refImages + videoRefs + audioRefs
    const overCap = (
      [
        [refImages, cap?.maxIngredientImages, 'reference images'],
        [videoRefs, cap?.maxReferenceVideos, 'reference videos'],
        [audioRefs, cap?.maxReferenceAudio, 'reference audio clips'],
        [refAll, cap?.maxReferenceFilesTotal, 'reference files across all types'],
      ] as Array<[number, number | undefined, string]>
    ).find(([n, max]) => max !== undefined && n > max)
    const shapeError =
      refAll > 0 && (input.firstFrameAssetId || input.lastFrameAssetId)
        ? `${label} takes first/last frames OR references, not both: its reference endpoint has no frame slots. Drop one side.`
        : input.model === 'magi-2' && input.lastFrameAssetId && !input.firstFrameAssetId
          ? `${label} needs a start frame (firstFrameAssetId) with a last frame.`
          : overCap
            ? `${label} takes at most ${overCap[1]} ${overCap[2]} (you passed ${overCap[0]}).`
            : null
    if (shapeError) {
      return ok({ requires_clarification: true, missing: [], message: shapeError })
    }
  }

  // Reference-video seconds, every model.
  const refSecondsErr = referenceSecondsRefusal(input.model, referenceClips, seedanceFaceRoute(input))
  if (refSecondsErr) return ok(refSecondsErr)
  // Frames beside reference video or audio, every model.
  const framesErr = checkFramesWithReferenceMedia(input.model, {
    firstFrame: !!input.firstFrameAssetId,
    lastFrame: !!input.lastFrameAssetId,
    referenceVideos: (input.videoReferenceAssetIds?.length ?? 0) + (input.videoReferenceAssetId ? 1 : 0),
    referenceAudio: (input.audioReferenceAssetIds?.length ?? 0) + (input.audioReferenceAssetId ? 1 : 0),
  })
  if (framesErr) return ok({ requires_clarification: true, missing: [], message: framesErr })

  // MiniMax H3's SHAPE constraints.
  if (MINIMAX_MODELS.has(input.model)) {
    const cap = getModelCapability(input.model)
    const refImages = minimaxRefImageCount(input)
    const refMedia =
      (input.videoReferenceAssetIds?.length ?? 0) +
      (input.audioReferenceAssetIds?.length ?? 0) +
      (input.videoReferenceAssetId ? 1 : 0) +
      (input.audioReferenceAssetId ? 1 : 0)
    const maxImages = cap?.maxIngredientImages ?? 0
    const maxVideos = cap?.maxReferenceVideos ?? 0
    const maxAudio = cap?.maxReferenceAudio ?? 0
    const maxTotal = cap?.maxReferenceFilesTotal ?? 0
    if (maxImages === 0 && (refImages > 0 || refMedia > 0)) {
      return ok({
        requires_clarification: true,
        missing: [],
        message:
          `${input.model} takes a prompt with, if you like, a start frame, or a start and an end frame. It has no reference endpoint at all, so reference images, video and audio cannot be sent. Drop them, or switch to minimax-h3, which reads ${getModelCapability('minimax-h3')?.maxIngredientImages ?? 9} images plus reference video and audio.`,
      })
    }
    if ((refImages > 0 || refMedia > 0) && (input.firstFrameAssetId || input.lastFrameAssetId)) {
      return ok({
        requires_clarification: true,
        missing: [],
        message:
          `${input.model} can use first/last frames OR references, not both — they are different endpoints and the reference one has no frame slots. Drop one side.`,
      })
    }
    if (refImages > maxImages) {
      return ok({
        requires_clarification: true,
        missing: [],
        message: `${input.model} takes at most ${maxImages} reference images combined (you passed ${refImages}). Trim the list — and note the first ${MINIMAX_FREE_REF_IMAGES_BY_MODEL[input.model as string] ?? MINIMAX_FREE_REF_IMAGES} are free while each one after that adds a paid dimension to the cost key.`,
      })
    }
    if ((input.videoReferenceAssetIds?.length ?? 0) + (input.videoReferenceAssetId ? 1 : 0) > maxVideos) {
      return ok({
        requires_clarification: true,
        missing: [],
        message: `${input.model} takes at most ${maxVideos} reference videos.`,
      })
    }
    if ((input.audioReferenceAssetIds?.length ?? 0) + (input.audioReferenceAssetId ? 1 : 0) > maxAudio) {
      return ok({
        requires_clarification: true,
        missing: [],
        message: `${input.model} takes at most ${maxAudio} reference audio clips.`,
      })
    }
    if (maxTotal > 0 && refImages + refMedia > maxTotal) {
      return ok({
        requires_clarification: true,
        missing: [],
        message: `${input.model} takes at most ${maxTotal} reference files across all modalities (you passed ${refImages + refMedia}).`,
      })
    }
    const audioRefs = (input.audioReferenceAssetIds?.length ?? 0) + (input.audioReferenceAssetId ? 1 : 0)
    const videoRefs = (input.videoReferenceAssetIds?.length ?? 0) + (input.videoReferenceAssetId ? 1 : 0)
    if (audioRefs > 0 && refImages === 0 && videoRefs === 0) {
      return ok({
        requires_clarification: true,
        missing: [],
        message: `${input.model} rejects an audio-only reference set — add at least one reference image or video alongside it.`,
      })
    }
  }

  // Generic per-model reference counts from capability SSOT.
  {
    const cap = getModelCapability(input.model)
    const images =
      (input.ingredientAssetIds?.length ?? 0) + (input.characterAssetIds?.length ?? 0) +
      (input.environmentAssetIds?.length ?? 0) + (input.styleAssetIds?.length ?? 0)
    const videos = (input.videoReferenceAssetIds?.length ?? 0) + (input.videoReferenceAssetId ? 1 : 0)
    const audio = (input.audioReferenceAssetIds?.length ?? 0) + (input.audioReferenceAssetId ? 1 : 0)
    const frameSlot = frameReferenceSlots(input.model, {
      firstFrame: !!input.firstFrameAssetId, lastFrame: !!input.lastFrameAssetId,
      referenceImages: images, referenceVideos: videos, referenceAudio: audio,
    }).length
    const overCap =
      referenceCapRefusal(input.model, images, Math.max(0, maxIngredientImagesFor(input.model, input.videoResolution) - frameSlot), 'ingredientAssetIds',
        frameSlot ? `reference images beside ${frameSlot === 1 ? 'a frame, which uses one slot' : 'two frames, which use two slots'}` : 'reference images') ??
      referenceCapRefusal(input.model, videos, maxReferenceVideosFor(input.model, input.duration), 'videoReferenceAssetIds', 'reference videos on a clip this long') ??
      referenceCapRefusal(input.model, audio, cap?.maxReferenceAudio ?? 0, 'audioReferenceAssetIds', 'reference audio clips') ??
      (cap?.maxReferenceFilesTotal
        ? referenceCapRefusal(input.model, images + frameSlot + videos + audio, cap.maxReferenceFilesTotal, 'ingredientAssetIds', 'reference files across images, video and audio')
        : null)
    if (overCap) return ok(overCap)
  }

  return null
}

export interface VideoQualityAdviceResult {
  advisory?: OperationResult
  bareNonBlockingVideoHint?: string
  draftHint?: string
  draftCredits?: number
}

/**
 * Deterministic Pre-Flight Quality Interceptors (0 credits spent):
 * blocking-previs model/image check, unused Library reference check, and 480p draft hint.
 */
export async function runVideoQualityAdvisories(params: {
  ctx: OperationContext
  input: GenerateVideoInput & { projectId: string; prompt: string; duration: number }
  imageRefs: number
  videoRefIds: string[]
  refInputs: Array<{ ref: string; role: string }>
  resolvedRefs: AssetRefs
  libraryLookup?: Awaited<ReturnType<typeof fetchProjectLibraryRefs>>
  desktopQuotes: boolean
  request: Record<string, unknown>
  referenceClips: number[]
  costKey: string
  quoteCostKey?: string
  totalCents: number
  quotedCredits: number
  besides: (key: string) => Promise<number | undefined>
}): Promise<VideoQualityAdviceResult> {
  const {
    ctx, input, imageRefs, videoRefIds, refInputs, resolvedRefs, desktopQuotes,
    request, referenceClips, costKey, quoteCostKey, totalCents, quotedCredits, besides,
  } = params
  let libraryLookup = params.libraryLookup
  const desktop = ctx.desktop()
  let bareNonBlockingVideoHint: string | undefined
  const promptAnchorsImage = (): boolean =>
    hasAnchoredImageMention(input.prompt ?? '', libraryLookup?.refs, libraryLookup?.checked ?? false)

  if (videoRefIds.length > 0) {
    const resolvedVideoRefs = refInputs
      .filter((r) => r.role === 'video reference')
      .map((r) => resolvedRefs.get(r.ref))
    const isBlocking = resolvedVideoRefs.some((r) => isBlockingVideoRef(r, input.prompt))
    const modelIssue = isBlocking ? previsModelIssue(input.model) : null
    if (isBlocking && imageRefs === 0 && !input.confirmAdvisory && !libraryLookup) {
      libraryLookup = await fetchProjectLibraryRefs(ctx, input.projectId)
    }
    const bareBlocking =
      isBlocking &&
      imageRefs === 0 &&
      !hasAnchoredImageMention(input.prompt, libraryLookup?.refs, libraryLookup?.checked ?? false)
    if (!input.confirmAdvisory && (modelIssue || bareBlocking)) {
      let recommendedCredits: number | undefined
      if (modelIssue) {
        const previsRes = input.videoResolution && ['480p', '720p', '1080p', '4k'].includes(input.videoResolution)
          ? input.videoResolution
          : '720p'
        const previsKey = desktopQuotes
          ? await desktop.quote<{ costKey: string }>('/agent/generation/video-quote', 'request', {
              ...request, model: DEFAULT_VIDEO_MODEL, videoResolution: previsRes,
              seedanceFace: undefined, seedanceRealFace: undefined, seedanceDraft: undefined, batch: undefined,
            }).then((q) => q.costKey, () => null)
          : referenceClips.length === videoRefIds.length
            ? videoCostKey({
                model: DEFAULT_VIDEO_MODEL,
                duration: input.duration,
                videoResolution: previsRes,
                sound: input.sound,
                videoReferenceSecondsEach: referenceClips,
              })
            : null
        if (previsKey) recommendedCredits = await besides(previsKey)
      }
      const codes = resolvedVideoRefs
        .map((r) => r?.code ?? r?.label ?? r?.id)
        .filter(Boolean)
        .join(', ')
      const parts: string[] = []
      if (modelIssue) {
        parts.push(
          `${modelIssue}` +
            (recommendedCredits != null
              ? ` Current call (${input.model}): ${fmtCredits(totalCents)}; ${DEFAULT_VIDEO_MODEL}: ${fmtCredits(recommendedCredits)}.`
              : ` Current call (${input.model}): ${fmtCredits(totalCents)}.`)
        )
      }
      if (bareBlocking) {
        parts.push(
          `Blocking video reference (${codes || 'video ref'}) has 0 image references attached: grey-box previs supplies motion/camera only, so without character/location/look image refs or @mentions the model invents appearances and drifts.`
        )
      }
      const action = modelIssue && bareBlocking
        ? `Switch to ${DEFAULT_VIDEO_MODEL} and attach character/location/look image refs (quote setup costs with slates_estimate_generation_cost), or inform the user and pass confirmAdvisory=true to run as requested.`
        : modelIssue
          ? `Switch model to ${DEFAULT_VIDEO_MODEL} (quote with slates_estimate_generation_cost), or inform the user and pass confirmAdvisory=true to run as requested.`
          : `Generate or attach character/location/look image refs (quote with slates_estimate_generation_cost; this video call alone is ${fmtCredits(totalCents)}), or inform the user and pass confirmAdvisory=true to run without image refs.`
      return {
        advisory: ok({
          requires_clarification: true,
          requires_advisory_confirm: true,
          advisory: {
            kind: modelIssue ? 'wrong-previs-model' : 'bare-previs',
            model: input.model,
            recommended_model: modelIssue ? DEFAULT_VIDEO_MODEL : input.model,
            estimated_credits: totalCents,
            ...(recommendedCredits != null ? { recommended_credits: recommendedCredits } : {}),
            missing_image_refs: bareBlocking,
            is_blocking: true,
            override_param: 'confirmAdvisory',
          },
          missing: modelIssue ? ['model'] : ['ingredientAssetIds'],
          variant: costKey,
          estimated_credits: totalCents,
          approvedCredits: quotedCredits,
          message: `Advisory (0 credits spent): ${parts.join(' ')} ${action}`,
        }),
      }
    }
    if (!isBlocking && imageRefs === 0 && !promptAnchorsImage() && input.model !== 'omni-flash-1-2') {
      bareNonBlockingVideoHint =
        'Reference check: 0 image references attached alongside the video reference — if the clip is an untextured previs/blocking render, attach character/location/look image refs first.'
    }
  }

  if (!input.confirmAdvisory && imageRefs === 0 && videoRefIds.length === 0) {
    libraryLookup ??= await fetchProjectLibraryRefs(ctx, input.projectId)
    const unused = promptAnchorsImage() ? [] : findUnusedLibraryRefs(input.prompt, libraryLookup.refs)
    if (unused.length > 0) {
      const mentions = unused.map((u) => u.mention).join(', ')
      return {
        advisory: ok({
          requires_clarification: true,
          requires_advisory_confirm: true,
          advisory: {
            kind: 'missing-subject-assets',
            unused_library_mentions: unused.map((u) => u.mention),
            estimated_credits: totalCents,
            override_param: 'confirmAdvisory',
          },
          missing: ['characterAssetIds'],
          variant: costKey,
          estimated_credits: totalCents,
          approvedCredits: quotedCredits,
          message:
            `Advisory (0 credits spent): This ${input.duration}s ${input.model} call (${fmtCredits(totalCents)}) is text-only with 0 image references, ` +
            `while this project already has Library references (${mentions}). ` +
            `Attach them via @mentions or reference arrays (0 extra credits for existing Library items), or create character sheets / photo plates first (quote with slates_estimate_generation_cost). ` +
            `To proceed text-only anyway, inform the user and retry with confirmAdvisory=true.`,
        }),
      }
    }
  }

  let draftHint: string | undefined
  let draftCredits: number | undefined
  if (
    (input.videoResolution === '1080p' || input.videoResolution === '4k') &&
    !input.seedanceDraft &&
    videoRefIds.length === 0 &&
    totalCents > CONFIRM_CREDITS &&
    supportsFinishableDraft(input.model) &&
    videoResolutionsFor(input.model, seedanceFaceRoute(input)).includes('480p')
  ) {
    const draftKey = videoCostKey({
      model: input.model as VideoModel,
      duration: input.duration,
      videoResolution: '480p',
      sound: input.sound,
      seedanceFace: quoteCostKey ? quoteCostKey.includes('-face-') : input.seedanceFace,
      seedanceRealFace: quoteCostKey ? quoteCostKey.includes('-realface-') : input.seedanceRealFace,
      referenceImages: minimaxRefImageCount(input),
    })
    const candidate = await besides(draftKey)
    if (candidate !== undefined && candidate < totalCents) {
      draftCredits = candidate
      draftHint =
        `Draft hint: a 480p draft costs ${fmtCredits(candidate)} vs ${fmtCredits(totalCents)} at ${input.videoResolution} (no blocking/motion ref locks motion yet)` +
        ' — test motion on a draft (seedanceDraft=true) and finish keepers with slates_finish_drafts.'
    }
  }

  return { bareNonBlockingVideoHint, draftHint, draftCredits }
}

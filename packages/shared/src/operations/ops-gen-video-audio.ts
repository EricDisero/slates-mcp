import { bannedTokenWarning, describeBannedTokens } from '../prompts/banned-tokens.js'
import { AGENT_ROUTE_PROVIDER, type AspectRatio, EDIT_SECONDS_TOLERANCE, RETIRED_MODELS, type VideoResolution, aspectRatioApplies, aspectRatiosFor, audioCopyLineError, checkDuration, checkFramesWithReferenceMedia, checkReferenceSeconds, checkReferenceShape, checkVideoResolution, defaultVideoResolutionFor, describeAspectRatios, describeDurations, describeReferenceImageCaps, describeVideoResolutions, editOutputSeconds, editSourceBilledSeconds, editSourceBounds, frameReferenceSlots, getModelCapability, maxIngredientImagesFor, maxReferenceVideosFor, previsModelIssue, promptLengthError, promptLengthFor, retiredModelOfKey, seedanceReadsTaskFromPrompt, supportsFinishableDraft, videoPromptError, videoResolutionsFor } from '../prompts/model-capabilities.js'
import { describeRouting, getModelFact, multimodalRefModels, multimodalRefSummary, seedanceTaskIntentWords } from '../prompts/model-facts.js'
import { hasReferenceMention } from '../prompts/reference-composer.js'
import { truncateText } from '../truncate-text.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { priceOf } from './price.js'
import { refuseVoiceSpeed } from './voice-speed.js'
import { z } from 'zod/v3'
import { AUDIO_MODELS, type AudioModel, BACKGROUND_DESCRIBE, BATCH_DESCRIBE, CONFIRM_GATE_SENTENCE, CONFIRM_PARAM, DEFAULT_VIDEO_MODEL, EDIT_VIDEO_AUDIO_MODELS, EDIT_VIDEO_CHOSEN_LENGTH, EDIT_VIDEO_DEFAULT, EDIT_VIDEO_ELEMENTS_ONLY, EDIT_VIDEO_ELEMENT_CAP, EDIT_VIDEO_ELEMENT_MODELS, EDIT_VIDEO_MODELS, EDIT_VIDEO_RESOLUTIONS, EDIT_VIDEO_SOURCE_WINDOWS, ELEVEN_SFX_DEFAULT_SECONDS, ELEVEN_SFX_MAX_SECONDS, ELEVEN_SFX_MIN_SECONDS, type EditVideoModel, GENERATE_VIDEO_SPOKEN_FIELDS, GenerationFailedError, INWORLD_VOICE_CLONE, MINIMAX_FREE_REF_IMAGES, MINIMAX_FREE_REF_IMAGES_BY_MODEL, MINIMAX_MODELS, type Operation, SEED_AUDIO_DEFAULT_SECONDS, SEED_AUDIO_MAX_SECONDS, SEED_AUDIO_MIN_SECONDS, TTS_MODEL, TTS_MODELS, type TtsModel, VIDEO_ASPECT_RATIOS, VIDEO_DURATION_BOUNDS, VIDEO_MODELS, VIDEO_RESOLUTIONS, type VideoModel, approvedCreditsField, approvedSpend, asksFirst, assertBatch, assertVideoCapabilities, audioCostKey, backgroundSubmitted, clampAudioSeconds, compactAsset, confirmGateSentence, creditsFromDollars, describeResolvedRefs, desktopModelId, draftResolution, droppedAudioParams, droppedVideoParams, editClipBounds, extractDraftExpiresAt, fetchProjectLibraryRefs, findUnusedLibraryRefs, fmtCredits, folderBody, folderIdField, hasAnchoredImageMention, hasRawAnchoredImageMention, heldBody, isBlockingVideoRef, isTtsModel, minimaxRefImageCount, museVideo2CostKey, nameRunning, needsSeedance26Desktop, ok, omniFlashEditCostKey, omniFlashRefCap, omniFlashRefClipMax, paidUnits, previewAssets, promptingSkillFor, recordGenerationRejection, referenceCapRefusal, referenceSecondsRefusal, referenceVideoClips, requestedCredits, requireGuideRead, resolveAssetRefs, resolveVideoModel, seedanceEditCostKey, seedanceFaceRoute, spokenTextByAssetId, spokenTextMisalignment, stillArriving, toolPriceChanged, ttsMaxCharactersFor, videoCostKey, zEnum } from './ops-core.js'

/** The reply when a video prices above what was approved, or its resolved inputs changed since approval: nothing ran, and the returned ceiling/fingerprint are what to confirm. */
function videoPriceChanged(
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


/** The key a Muse Video 2 edit or continue bills: the source's billed input
 *  seconds (`editSourceBilledSeconds`) plus the output seconds. */
export function museVideo2EditCostKey(model: 'muse-video-2-edit' | 'muse-video-2-continue', inputSeconds: number, outputSeconds: number): string {
  return museVideo2CostKey(model === 'muse-video-2-continue' ? 'continue' : 'v2v', inputSeconds + outputSeconds)
}


/** Seedance 2.5 source-clip bounds for the edit task type — READ from the
 *  capability SSOT, not typed. Kept as named exports because published builds
 *  import them. */
export const SEEDANCE_25_EDIT_MAX_SECONDS = editClipBounds('seedance-2.5-edit').max


function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.ceil(value)))
}


/**
 * The per-model prompting guides for the whole video roster, DERIVED.
 *
 * `slates_generate_video`'s description hand-typed five of them and omitted
 * one seat's guide for as long as that seat shipped — an agent reading the
 * description could not learn the guide existed. A hand-typed index of a
 * generated corpus is a stale index; it is only a matter of when.
 */
const VIDEO_MODEL_GUIDES = [
  ...new Set(VIDEO_MODELS.map((m) => promptingSkillFor(m))),
].join(' / ')


export const generateVideo: Operation<{
  prompt?: string
  // Accepts base ids AND registry cost-key spellings — normalized by
  // resolveVideoModel() at the top of run() before any use.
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
}> = {
  id: 'slates_generate_video',
  billable: true,
  description:
    'Turn a picture into a video, animate a scene or make a video from words using Slates credits. Choose the model with slates-model-selection. Video models prompt very differently: the estimate returns the chosen model\'s prompting card, and its full guide (' +
    VIDEO_MODEL_GUIDES +
    ') covers modes the card leaves out, via slates_get_prompting_guide. Read slates-content-policy when the scene involves conflict, creatures, crowds, destruction, weapons, or young characters. projectId and duration are required, plus aspectRatio when the endpoint takes it (requires_clarification otherwise). ' +
    confirmGateSentence('any reference (frame, ingredient, character, environment, style or video)') +
    ' Image-to-video via firstFrameAssetId; a last frame via lastFrameAssetId and ingredients via ingredientAssetIds, each param stating which models take it. Asset params take UUIDs or badge codes ("IMG-A8"). ' +
    // GENERATED from the skill's own slop-token list. Always in context on both
    // surfaces, so it survives an agent that skips slates_get_prompting_guide.
    describeBannedTokens('video'),
  input: z.object({
    prompt: z.string().optional().describe("Optional when the selected model can animate a start frame on its own."),
    // ROUTING doctrine only. Every capability number was stripped on 2026-08-16
    // and now lives in the aspectRatio / duration / videoResolution descriptions
    // below, generated from MODEL_CAPABILITIES. "16:9 only" for a model and
    // "seedance-2.5 480p/720p" were both stated here AND there, and the two
    // copies disagreed — and the second of those went stale on 2026-08-24 when
    // 2.5 gained 1080p, which is exactly the failure mode generating it fixes.
    model: z.string().describe(
      `One of: ${VIDEO_MODELS.join(' | ')}. Pass the BASE id — duration and videoResolution are separate ` +
        `params (registry cost keys like "kling-v4.5-1080p-5s" auto-resolve). All are VIDEO-only.\n` +
        // GENERATED from MODEL_FACTS. The paragraph that stood here restated it by
        // hand and had already drifted a phrase at a time.
        `${describeRouting('video', 'generate')}\n` +
        `Full table: the slates-model-selection skill. Each model's legal aspect ratios, durations and ` +
        `resolutions are in those params' own descriptions — read them there, not from memory. ` +
        `For per-call cost, call slates_estimate_generation_cost.`
    ),
    projectId: z.string().uuid().optional().describe('Save into this Slates project. Required — the desktop UI shows a progress card live and the asset appears when complete.'),
    // 🚨 THESE THREE DESCRIPTIONS ARE GENERATED FROM `MODEL_CAPABILITIES`.
    // Never hand-write a ratio, resolution or duration into them again — every
    // one of the hand-written claims that stood here had drifted, and an
    // out-of-set value is accepted by the client and rejected by the provider
    // ASYNCHRONOUSLY, after the job queues and credits reserve.
    aspectRatio: zEnum(VIDEO_ASPECT_RATIOS).optional().describe(
      `NOT every model takes every value — an out-of-set ratio is REFUSED before submit, not silently ignored. Per model: ${describeAspectRatios(VIDEO_MODELS, AGENT_ROUTE_PROVIDER)}`
    ),
    duration: z.number().int().min(VIDEO_DURATION_BOUNDS.min).max(VIDEO_DURATION_BOUNDS.max).optional().describe(
      `Seconds. Cost scales linearly — a 30s seedance-2.5 take is several hundred credits, so be explicit rather than defaulting. Per model: ${describeDurations(VIDEO_MODELS)}`
    ),
    videoResolution: zEnum(VIDEO_RESOLUTIONS).optional().describe(
      `An unsupported resolution is REJECTED, never downgraded. Per model: ${describeVideoResolutions(VIDEO_MODELS)}. 4K video is Pro-only (the server returns PRO_REQUIRED for a base-tier account).`
    ),
    // 🚨 EVERY DESCRIPTION BELOW IS A CONSTRAINT OR A GENERATED TABLE — never
    // craft, never rationale, never a worked example. This op is the single
    // largest thing in the desktop's prompt-cached prefix (measured 15,357 of
    // 112,114 bytes on 2026-09-02, 13.7%), and almost all of the excess was
    // reasoning that belongs in slates-prompting-* where it is read once, on
    // demand, by the one session that needs it. If you are about to explain
    // WHY here, you are writing the skill in the wrong file.
    firstFrameAssetId: z.string().optional().describe('Starting frame for image-to-video (UUID or badge code, resolved at call time).'),
    lastFrameAssetId: z.string().optional().describe('Ending frame. Pairs with firstFrameAssetId.'),
    ingredientAssetIds: z.array(z.string()).max(Math.max(...VIDEO_MODELS.map((m) => maxIngredientImagesFor(m)))).optional().describe(
      // Caps DERIVED from MODEL_CAPABILITIES — the hand-typed list omitted
      // kling-v3.0-omni-pro entirely and read as if 7 were an Omni Flash-only rule.
      `Visual reference / ingredient assets. Cap per model, combined across the ingredient/character/environment/style params: ${describeReferenceImageCaps(VIDEO_MODELS)}. Over the cap is REFUSED, never trimmed. 2-4 strong references beat both extremes.`
    ),
    characterAssetIds: z.array(z.string()).optional().describe('Character sheet assets — keeps a character consistent.'),
    environmentAssetIds: z.array(z.string()).optional().describe('Location references — keeps a location consistent.'),
    styleAssetIds: z.array(z.string()).optional().describe('Style references — locks the look.'),
    videoReferenceAssetId: z.string().optional().describe('DEPRECATED — use videoReferenceAssetIds. Kept working: shipped CLI/MCP builds send this shape.'),
    videoReferenceSeconds: z.number().optional().describe('DEPRECATED — the singular partner of videoReferenceSecondsEach.'),
    audioReferenceAssetId: z.string().optional().describe('DEPRECATED — use audioReferenceAssetIds. Carries no spoken text.'),
    // ── Multimodal references, the plural surface ──
    // The capacity sentences are DERIVED from MODEL_FACTS (see
    // multimodalRefSummary) rather than hand-typed, so a cap change in one
    // place cannot leave a stale number in a description an LLM reads.
    videoReferenceAssetIds: z.array(z.string()).optional().describe(
      `Reference VIDEOS, cited in the prompt as "video 1", "video 2"… in the order given. ${multimodalRefModels().join(' / ')} only; per-model caps are on audioReferenceAssetIds. On Seedance, HappyWan and Muse Video 2, billing switches to the reference-video key (input+output seconds); Omni Flash caps each clip at ${omniFlashRefClipMax}s. Pass videoReferenceSecondsEach. Over the cap is REFUSED, never trimmed.`
    ),
    videoReferenceSecondsEach: z.array(z.number()).optional().describe(
      "Each clip's duration in seconds (slates_list_assets shows it), same order and length as videoReferenceAssetIds. The desktop measures every clip for the quote; a desktop before that needs these."
    ),
    audioReferenceAssetIds: z.array(z.string()).optional().describe(
      `Reference AUDIO, cited as "audio 1", "audio 2"… in the order given. ${multimodalRefModels().join(' / ')} only. No surcharge on Seedance; on H3 Max, audio counts toward the reference-token pool. ${multimodalRefModels().map(multimodalRefSummary).join(' ')}`
    ),
    audioReferenceSpokenText: z.array(z.string()).optional().describe(
      'The exact words in each reference clip — same order and length as audioReferenceAssetIds, "" for a clip with no speech. The model RE-TRANSCRIBES a take rather than using it verbatim, so audio decides voice/accent/timing and only this decides the WORDS. Omit it and the words are a guess.'
    ),
    sound: z.boolean().optional().describe(`Sound on by default. Pass false for a silent take on ${VIDEO_MODELS.filter(id => getModelCapability(id)?.soundCanBeDisabled).join(', ')}.`),
    seedanceDraft: z.boolean().optional().describe('Create a finishable 480p draft preview on Seedance 2.5 or Kling 4.5 Preview.'),
    batch: z.boolean().optional().describe(BATCH_DESCRIBE),
    seedanceFace: z.boolean().optional().describe('Seedance only: a reference shows an AI character\'s face. Without it, faces are blocked; the estimate prices it. A real person fails here with [REAL_FACE_DETECTED]; see seedanceRealFace.'),
    seedanceRealFace: z.boolean().optional().describe('Seedance ONLY: a reference shows a REAL person. The real-person tier, priced above Face: estimate it with the flag set first. REQUIRES realFaceConsent=true.'),
    realFaceConsent: z.boolean().optional().describe('MANDATORY with seedanceRealFace: true ONLY after the user has explicitly confirmed they hold rights/consent to this likeness and it does not impersonate or misrepresent them. Refused without it; public figures fail on every tier.'),
    background: z.boolean().optional().describe(BACKGROUND_DESCRIBE),
    confirm: z.boolean().optional().describe(CONFIRM_PARAM),
    confirmAdvisory: z.boolean().optional().describe('With confirm=true: pass true ONLY after informing the user of a pre-flight quality advisory and getting their explicit OK to proceed as requested.'),
    approvedCredits: approvedCreditsField,
    folderId: folderIdField,
  }),
  async run(input, ctx) {
    // A desktop before the folder rule ignores folderId and files at the root.
    if (input.folderId !== undefined) await ctx.desktop().requireCapability('media-folder', 'choosing the folder a result lands in')
    // Resolve the model FIRST — forgiving normalization (cost keys, alias
    // spellings) with a teaching error, so a wrong id never costs the agent
    // a retry spiral. Anything the key encoded (duration/res/audio) fills
    // params the caller left blank; explicit params always win.
    // Resolve live models and documented bare aliases (like `omni-flash` → `omni-flash-1-2`)
    // first; retired ids removed from aliases (like `wan-3.0`) fail with an explicit replacement message.
    const resolved = resolveVideoModel(input.model)
    if (!resolved) {
      const retired = retiredModelOfKey(input.model)
      if (retired) {
        throw new Error(`${retired} was retired and ${RETIRED_MODELS[retired]} replaced it. Use ${RETIRED_MODELS[retired]} (check its supported resolutions and reference options with slates_estimate_generation_cost).`)
      }
      throw new Error(
        `Unknown video model "${input.model}". Valid model ids: ${VIDEO_MODELS.join(' | ')}. ` +
          `Registry entries like "kling-v4.5-1080p-5s" or "seedance-2-1080p-8s" are COST keys, not model ids — ` +
          `pass the base id and set duration / videoResolution as separate params.`
      )
    }
    // A host can confirm by replaying the parsed input. Preserve the pasted cost key for that second quote.
    input = { ...input }
    const requestedRefKey = resolved.billedSeconds !== undefined ? input.model.trim().toLowerCase() : undefined
    if (resolved.billedSeconds !== undefined && resolved.duration === undefined && input.duration === undefined) {
      const clips = referenceVideoClips(input)
      if (clips.length) input.duration = resolved.billedSeconds - checkReferenceSeconds(resolved.model, 'video', clips).billed
    }
    input.model = resolved.model
    if (input.seedanceDraft || (input.model === 'seedance-2.5' && (input.videoResolution ?? resolved.videoResolution) === '4k')) {
      await ctx.desktop().requireCapability('seedance-drafts', 'draft previews and 4K output')
    }
    if (input.seedanceDraft) input.videoResolution = draftResolution(input.model, input.videoResolution ?? resolved.videoResolution)
    input.batch ||= resolved.batch
    if (input.batch) {
      assertBatch(input.model, !!(input.firstFrameAssetId || input.lastFrameAssetId))
      await ctx.desktop().requireCapability('video-batch', 'Batch video')
    }
    const imageRefs = (input.firstFrameAssetId ? 1 : 0) + (input.lastFrameAssetId ? 1 : 0) +
      (input.ingredientAssetIds?.length ?? 0) + (input.characterAssetIds?.length ?? 0) +
      (input.environmentAssetIds?.length ?? 0) + (input.styleAssetIds?.length ?? 0)
    const sceneReference = input.videoReferenceAssetId || input.videoReferenceAssetIds?.length ||
      input.audioReferenceAssetId || input.audioReferenceAssetIds?.length
    requireGuideRead(ctx, input.model, undefined, imageRefs <= 1 && !input.lastFrameAssetId && !sceneReference && !hasReferenceMention(input.prompt ?? '') ? generateVideo.id : undefined)
    if (input.duration == null && resolved.duration != null) input.duration = resolved.duration
    if (input.videoResolution == null && resolved.videoResolution != null)
      input.videoResolution = resolved.videoResolution
    if (input.sound == null && resolved.sound != null) input.sound = resolved.sound
    if (input.seedanceFace == null && resolved.seedanceFace != null)
      input.seedanceFace = resolved.seedanceFace
    if (input.seedanceRealFace == null && resolved.seedanceRealFace != null)
      input.seedanceRealFace = resolved.seedanceRealFace
    // projectId is required for video — without it there's no UI feedback,
    // no asset to reference later, and a failed gen leaves the user with
    // nothing. The MCP-only headless path that exists for image gen is
    // not reasonable for video given the cost.
    // Non-blocking prompt hygiene, computed once. Reported on the gates that
    // fire BEFORE any spend, where a rewrite is still free.
    const promptError = videoPromptError(input.model, input.prompt, !!input.firstFrameAssetId, false, !!input.lastFrameAssetId)
    if (promptError) return ok({ requires_clarification: true, missing: ['prompt'], message: promptError })
    input.prompt ??= ''
    const needsRatio = aspectRatioApplies(input.model, {
      firstFrame: !!input.firstFrameAssetId,
      lastFrame: !!input.lastFrameAssetId,
      referenceImages: [input.ingredientAssetIds, input.characterAssetIds, input.environmentAssetIds, input.styleAssetIds]
        .reduce((n, ids) => n + (ids?.length ?? 0), 0),
      referenceVideos: (input.videoReferenceAssetIds?.length ?? 0) + (input.videoReferenceAssetId ? 1 : 0),
      referenceAudio: (input.audioReferenceAssetIds?.length ?? 0) + (input.audioReferenceAssetId ? 1 : 0),
    })
    const promptWarning = bannedTokenWarning(input.prompt, 'video', promptingSkillFor(resolved.model))
    if (!input.projectId) {
      return ok({
        requires_clarification: true,
        missing: ['projectId'],
        ...(promptWarning ? { prompt_warning: promptWarning } : {}),
        message:
          (promptWarning ? `${promptWarning}\n\n` : '') +
          'projectId is required for video generation. Use slates_list_projects to find one or slates_create_project to make a new one. Video gens cost tens to a few hundred credits per call — they need to land in a project so the user sees the progress card and the result.',
      })
    }
    if ((needsRatio && !input.aspectRatio) || !input.duration) {
      const missing: string[] = []
      if (needsRatio && !input.aspectRatio) missing.push('aspectRatio')
      if (!input.duration) missing.push('duration')
      return ok({
        requires_clarification: true,
        missing,
        ...(promptWarning ? { prompt_warning: promptWarning } : {}),
        message:
          (promptWarning ? `${promptWarning}\n\n` : '') +
          `Missing required field(s): ${missing.join(', ')}. ` +
          `Read the slates-cost-discipline + ${promptingSkillFor(input.model)} skills, ` +
          // Generated from MODEL_CAPABILITIES. The prose that stood here claimed
          // a model locked to 16:9, "Kling/Seedance support 1:1 16:9 9:16 4:3 3:4
          // 21:9" and "Kling 5-15s" — three wrong claims in one sentence.
          `or ask the user. ` +
          (needsRatio ? `Aspect ratio for ${input.model}: ${aspectRatiosFor(input.model, AGENT_ROUTE_PROVIDER).join(', ')}. ` : '') +
          `Duration: ${describeDurations([input.model])}. ` +
          `Cost scales linearly with duration.`,
      })
    }

    // 🚨 CAPABILITY GATE — the one that stops a client-side accept of a
    // server-side reject. Registry-driven and model-keyed: an aspect ratio,
    // resolution or duration the chosen model does not take is refused HERE,
    // before the job queues and credits reserve. Runs after normalisation so it
    // sees the resolved model and any params a cost key back-filled.
    const capErr = assertVideoCapabilities(input) ?? droppedVideoParams(input.model, input)
    if (capErr) return ok(capErr)
    // A frame decides the clip's shape on these calls, so the ratio is not sent. Said before the spend and after it.
    const ratioNote = input.aspectRatio && !needsRatio
      ? `aspectRatio ${input.aspectRatio} is not used: ${input.model} takes the clip's shape from the frame. For another shape, use a frame of that shape.`
      : ''
    // Every model reads the spoken text, so its pairing is checked before any model's shape block.
    const spokenErr = spokenTextMisalignment(input.audioReferenceAssetIds, input.audioReferenceSpokenText, GENERATE_VIDEO_SPOKEN_FIELDS)
    if (spokenErr) return ok({ requires_clarification: true, missing: [], message: spokenErr })

    // Omni Flash 1.2's SHAPE constraints. Frames ride image-to-video (a start
    // frame and an optional end frame, 10s or less with the end frame);
    // references ride reference-to-video (Google's limits: 6 images, reference
    // videos of 3s or less, three on a clip of 10s or less and one above). With
    // references, the desktop sends a start frame as reference image 1, so it
    // counts toward the image cap; a last frame has no slot there and is
    // refused. No audio reference at all (Google: "Uploading audio inputs or
    // audio references is unsupported"). Counts come from the capability SSOT
    // through `checkReferenceShape`, the function the desktop's composer runs;
    // duration and resolution are covered by the capability gate above.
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
      // Only the lengths given; a missing one is asked for below, before the quote.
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

    // HappyWan's, MAGI-2's and Kling 4.5 Preview's SHAPE constraints. The same
    // split as Omni Flash: image-to-video takes frames (first, last, or both;
    // MAGI-2 requires a start frame with a last frame), reference-to-video takes
    // references, and the two never mix (Alibaba: "mutually exclusive"; MAGI-2:
    // references "cannot be added to a frame request"; Kling's reference endpoint
    // has no frame fields). Caps are read from the SSOT.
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

    // Reference-video seconds, every model: each clip's window and the combined
    // total, before the quote. A missing length is asked for further down.
    const referenceClips = referenceVideoClips({
      videoReferenceSecondsEach: input.videoReferenceSecondsEach,
      videoReferenceSeconds: input.videoReferenceAssetId ? input.videoReferenceSeconds : undefined,
    })
    const refSecondsErr = referenceSecondsRefusal(input.model, referenceClips, seedanceFaceRoute(input))
    if (refSecondsErr) return ok(refSecondsErr)
    // Frames beside reference video or audio, every model: the verdict the desktop's composer reaches.
    const framesErr = checkFramesWithReferenceMedia(input.model, {
      firstFrame: !!input.firstFrameAssetId,
      lastFrame: !!input.lastFrameAssetId,
      referenceVideos: (input.videoReferenceAssetIds?.length ?? 0) + (input.videoReferenceAssetId ? 1 : 0),
      referenceAudio: (input.audioReferenceAssetIds?.length ?? 0) + (input.audioReferenceAssetId ? 1 : 0),
    })
    if (framesErr) return ok({ requires_clarification: true, missing: [], message: framesErr })

    // MiniMax H3's SHAPE constraints. Counts and caps are read from the
    // capability SSOT; only the endpoint SHAPE is stated here, because it is
    // not a number the registry models: fal publishes text-to-video,
    // image-to-video and reference-to-video for `minimax/h3`, and only the
    // all three for `minimax/h3-max` as well (corrected 2026-09-09 — its
    // reference-to-video was wrongly believed to 404). `minimax/h3-max-turbo`
    // has text-to-video and image-to-video only; its caps declare no references,
    // so the first branch below refuses them. The
    // reference endpoint has no frame parameters at all, so frames and
    // references are mutually exclusive — a shape mismatch, not a preference.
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
      // fal: "Audio cannot be the only reference input; provide at least one
      // reference image or video with it."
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

    // Reference counts, every model, from its capability row. The desktop sends the first `cap`
    // pictures and leaves the rest out, so a call over a cap would run, and bill, without references
    // the caller named: refused here, before the quote. The blocks above word their own model's caps.
    {
      const cap = getModelCapability(input.model)
      const images =
        (input.ingredientAssetIds?.length ?? 0) + (input.characterAssetIds?.length ?? 0) +
        (input.environmentAssetIds?.length ?? 0) + (input.styleAssetIds?.length ?? 0)
      const videos = (input.videoReferenceAssetIds?.length ?? 0) + (input.videoReferenceAssetId ? 1 : 0)
      const audio = (input.audioReferenceAssetIds?.length ?? 0) + (input.audioReferenceAssetId ? 1 : 0)
      // Frames that ride as reference images (`frameReferenceSlots`) use image slots.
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

    let libraryLookup: Awaited<ReturnType<typeof fetchProjectLibraryRefs>> | undefined
    let klingReferences = input.model === 'kling-v4.5' &&
      [input.ingredientAssetIds, input.characterAssetIds, input.environmentAssetIds, input.styleAssetIds].some((ids) => ids?.length)
    // Seen 2026-12-25: a collage of the references over frames 0 to 13 of one draft, and up to 1.3 s on a film.
    const openingNote = () => klingReferences
      ? 'Look at the first two seconds: the clip can open on a collage of the reference images, so start it on the first clean frame (a trim is free).'
      : ''

    // Seats a desktop runs only from their own release, checked after all offline
    // param/shape guards and before any desktop transport call.
    if (input.model === 'happywan') {
      await ctx.desktop().requireCapability('happywan', 'HappyWan video generation')
    }
    if (needsSeedance26Desktop(input.model, input.videoResolution)) {
      await ctx.desktop().requireCapability('seedance-2-6', input.model === 'happywan' ? 'HappyWan at 4K' : `${getModelFact(input.model)?.label} video generation`)
    }
    if (input.model === 'muse-video-2') {
      await ctx.desktop().requireCapability('muse-video-2', 'Muse Video 2 video generation')
    }
    if (input.model === 'kling-v4.5') {
      await ctx.desktop().requireCapability('kling-4-5', 'Kling 4.5 Preview video generation')
      // A Library item the prompt mentions is a picture too, unless a frame opens the clip.
      if (!klingReferences && !input.firstFrameAssetId && !input.lastFrameAssetId && hasRawAnchoredImageMention(input.prompt ?? '')) {
        libraryLookup = await fetchProjectLibraryRefs(ctx, input.projectId)
        klingReferences = hasAnchoredImageMention(input.prompt ?? '', libraryLookup.refs, libraryLookup.checked)
      }
      // An older desktop leaves the pictures out and bills the clip.
      if (klingReferences) {
        await ctx.desktop().requireCapability('kling-4-5-references', 'reference images on Kling 4.5 Preview')
      }
    }

    // Resolve every asset reference (UUID or badge code) against the
    // project AT CALL TIME. Codes the user just spoke ("a8 is the one")
    // resolve to whatever exists NOW — including assets created in the UI
    // after the agent's last list call. Unknown codes throw before any
    // spend. The resolved code+label is echoed in every result so a wrong
    // start frame is visible immediately, not after $4 of render.
    const refInputs: Array<{ ref: string; role: string }> = []
    if (input.firstFrameAssetId) refInputs.push({ ref: input.firstFrameAssetId, role: 'first frame' })
    if (input.lastFrameAssetId) refInputs.push({ ref: input.lastFrameAssetId, role: 'last frame' })
    for (const r of input.ingredientAssetIds ?? []) refInputs.push({ ref: r, role: 'ingredient' })
    for (const r of input.characterAssetIds ?? []) refInputs.push({ ref: r, role: 'character' })
    for (const r of input.environmentAssetIds ?? []) refInputs.push({ ref: r, role: 'environment' })
    for (const r of input.styleAssetIds ?? []) refInputs.push({ ref: r, role: 'style' })
    if (input.videoReferenceAssetId) refInputs.push({ ref: input.videoReferenceAssetId, role: 'video reference' })
    if (input.audioReferenceAssetId) refInputs.push({ ref: input.audioReferenceAssetId, role: 'audio reference' })
    for (const r of input.videoReferenceAssetIds ?? []) refInputs.push({ ref: r, role: 'video reference' })
    for (const r of input.audioReferenceAssetIds ?? []) refInputs.push({ ref: r, role: 'audio reference' })
    const resolvedRefs = await resolveAssetRefs(
      ctx,
      input.projectId,
      refInputs.map((r) => r.ref)
    )
    const rid = (v: string | undefined): string | undefined =>
      v ? (resolvedRefs.get(v)?.id ?? v) : v
    const rids = (a: string[] | undefined): string[] | undefined =>
      a?.map((v) => resolvedRefs.get(v)?.id ?? v)
    input.firstFrameAssetId = rid(input.firstFrameAssetId)
    input.lastFrameAssetId = rid(input.lastFrameAssetId)
    input.videoReferenceAssetId = rid(input.videoReferenceAssetId)
    input.audioReferenceAssetId = rid(input.audioReferenceAssetId)
    input.videoReferenceAssetIds = rids(input.videoReferenceAssetIds)
    input.audioReferenceAssetIds = rids(input.audioReferenceAssetIds)
    input.ingredientAssetIds = rids(input.ingredientAssetIds)
    input.characterAssetIds = rids(input.characterAssetIds)
    input.environmentAssetIds = rids(input.environmentAssetIds)
    input.styleAssetIds = rids(input.styleAssetIds)
    const refEcho = describeResolvedRefs(refInputs, resolvedRefs)

    // A video reference bills combined input+output seconds (the vref key) —
    // the quote needs the clip's length. The server probes the uploaded ref
    // and corrects the key anyway, so this only gates quote accuracy.
    // 🚨 Seedance PROMPT-INTENT PRE-FLIGHT. With references attached, the
    // provider sorts a request into one of five task types from the roles PLUS
    // the prompt's intent, then fails a mismatch ASYNCHRONOUSLY — after the task
    // queues and credits are reserved. Catch it before the spend, NAME the words,
    // and never rewrite the prompt (the prompt-transparency invariant). The
    // refusal waits for the quote below, because a yes to it sends the job and spends.
    let intentHits: string[] = []
    if (seedanceReadsTaskFromPrompt(input.model)) {
      // 🚨 EVERY reference shape counts, singular AND plural. The classifier
      // engages on the presence of reference ROLES, and the plural arrays are
      // the surface new callers use — listing only the deprecated singular ones
      // meant the modern call path got no warning at all, which is precisely
      // backwards.
      const hasRefs =
        !!input.firstFrameAssetId || !!input.lastFrameAssetId ||
        (input.ingredientAssetIds?.length ?? 0) > 0 ||
        (input.characterAssetIds?.length ?? 0) > 0 ||
        (input.environmentAssetIds?.length ?? 0) > 0 ||
        (input.styleAssetIds?.length ?? 0) > 0 ||
        !!input.videoReferenceAssetId || !!input.audioReferenceAssetId ||
        (input.videoReferenceAssetIds?.length ?? 0) > 0 ||
        (input.audioReferenceAssetIds?.length ?? 0) > 0
      // Trigger words are DERIVED from the model-facts SSOT, not retyped here —
      // a local literal had already lost 'continue the story'.
      intentHits = hasRefs ? seedanceTaskIntentWords(input.prompt) : []
    }
    // A desktop with 'video-quote' prices the composition it will send: it resolves every reference,
    // prompt @mentions included, and measures each clip itself, so the caller's seconds are not needed.
    const desktop = ctx.desktop()
    const desktopQuotes = await desktop.hasCapability('video-quote')
    if (requestedRefKey && !desktopQuotes && !input.videoReferenceAssetId && !input.videoReferenceAssetIds?.length) {
      return ok({ requires_clarification: true, missing: ['videoReferenceAssetIds'], message: `${requestedRefKey} needs a reference video. Pass its asset ID.` })
    }
    // An older desktop quotes H3 Max only, so this op builds the key and needs a length for EVERY
    // reference clip, in both shapes. A missing one does not fail the generation (the server probes
    // and corrects upward): it under-quotes, which is worse than asking. Wan 3.0 bills reference video
    // seconds on top of output seconds too, and Omni Flash's per-clip cap needs every length to check.
    const isSeedance = input.model.startsWith('seedance')
    const needsRefSeconds = !desktopQuotes && (isSeedance || input.model === 'happywan' || input.model === 'muse-video-2' || input.model === 'omni-flash-1-2')
    if (input.videoReferenceAssetId && needsRefSeconds && !input.videoReferenceSeconds) {
      return ok({
        requires_clarification: true,
        missing: ['videoReferenceSeconds'],
        message:
          `A Seedance, HappyWan or Muse Video 2 video reference bills on combined input+output seconds (on a Seedance 2.5 Face row, max(input, output) + output), and Omni Flash caps each clip at ${omniFlashRefClipMax}s. Pass videoReferenceSeconds (the reference clip's duration, shown in slates_list_assets) so the pre-flight quote matches the bill.`,
      })
    }
    const pluralRefCount = input.videoReferenceAssetIds?.length ?? 0
    if (
      pluralRefCount > 0 && needsRefSeconds &&
      (input.videoReferenceSecondsEach?.length ?? 0) !== pluralRefCount
    ) {
      return ok({
        requires_clarification: true,
        missing: ['videoReferenceSecondsEach'],
        message:
          `A Seedance, HappyWan or Muse Video 2 video reference bills on combined input+output seconds (on a Seedance 2.5 Face row, max(input, output) + output), and Omni Flash caps each clip at ${omniFlashRefClipMax}s. Pass videoReferenceSecondsEach with exactly ${pluralRefCount} duration${pluralRefCount === 1 ? '' : 's'}, in the same order as videoReferenceAssetIds (durations are shown in slates_list_assets), so the pre-flight quote matches the bill.`,
      })
    }
    // A desktop without Omni Flash 1.2 gets the 1.1 seat at the same price (`desktopModelId`), resolved before the
    // quote so a job it cannot run is refused before the agent is asked to confirm it.
    const seat = await desktopModelId(desktop, input.model as string, `${input.model} generation`, input.duration)
    // One body for the quote and the submission, so the desktop prices exactly what it will be sent.
    const request = {
      projectId: input.projectId,
      model: seat.model,
      prompt: input.prompt,
      aspectRatio: input.aspectRatio,
      duration: input.duration,
      videoResolution: input.videoResolution,
      firstFrameAssetId: input.firstFrameAssetId,
      lastFrameAssetId: input.lastFrameAssetId,
      ingredientAssetIds: input.ingredientAssetIds ?? [],
      characterAssetIds: input.characterAssetIds ?? [],
      environmentAssetIds: input.environmentAssetIds ?? [],
      styleAssetIds: input.styleAssetIds ?? [],
      // Both shapes on the wire. The route merges and dedupes them, so an old
      // client sending only the singular and a new one sending only the plural
      // reach the identical handler params.
      videoReferenceAssetId: input.videoReferenceAssetId,
      audioReferenceAssetId: input.audioReferenceAssetId,
      videoReferenceAssetIds: input.videoReferenceAssetIds,
      audioReferenceAssetIds: input.audioReferenceAssetIds,
      // The route keys this by ASSET ID, not by position, because its own
      // singular/plural merge appends to the END of the list — an index would
      // mean different clips depending on which shape the caller used. The op
      // takes the friendlier positional array and re-keys it here, AFTER
      // `rids()` has resolved badge codes, so the keys are the ids the route
      // will resolve. A blank entry is dropped rather than sent as "".
      audioReferenceSpokenText: spokenTextByAssetId(
        input.audioReferenceAssetIds,
        input.audioReferenceSpokenText
      ),
      sound: input.sound,
      seedanceFace: input.seedanceFace,
      seedanceRealFace: input.seedanceRealFace,
      seedanceDraft: input.seedanceDraft,
      ...(input.batch ? { batch: true } : {}),
      realFaceConsent: input.realFaceConsent,
      ...folderBody(input.folderId),
    }
    // The desktop's quote: the key its handler bills and its credits, which the submission below is
    // held to (`maxCredits`). Null on a desktop before 'video-quote'.
    const quote = desktopQuotes
      ? await desktop.quote<{ costKey: string; credits: number; warnings?: string[] }>('/agent/generation/video-quote', 'request', request)
      : null
    const costKey = quote?.costKey ?? (input.model === 'minimax-h3-max'
      // The older desktop's one quote: H3 Max, whose reference tokens only it can count.
      ? (await desktop.quote<{ costKey: string }>('/agent/generation/video-quote', 'request', request)).costKey
      : videoCostKey({
          model: input.model as VideoModel,
          duration: input.duration,
          videoResolution: input.videoResolution,
          sound: input.sound,
          seedanceFace: input.seedanceFace,
          seedanceRealFace: input.seedanceRealFace,
          // MiniMax H3 base: reference images past the fifth are a PAID key
          // dimension. Counted from the same four arrays the request sends, so the
          // quote and the server's own re-derivation see the same number.
          referenceImages: minimaxRefImageCount(input),
          // Every reference clip, both shapes: quoting only the singular would
          // understate a multi-clip call.
          videoReferenceSecondsEach: referenceClips,
          batch: input.batch,
        }))
    if (requestedRefKey && costKey !== requestedRefKey) {
      return ok({ requires_clarification: true, missing: [], message: `The requested key is ${requestedRefKey}, but this output and its references price as ${costKey}. Check the output duration, resolution and reference videos.` })
    }
    // Hard consent gate, checked before any spend: the real-face route is
    // consent-attested by design (the desktop enforces it too).
    if (input.seedanceRealFace && !input.realFaceConsent) {
      return ok({
        requires_clarification: true,
        missing: ['realFaceConsent'],
        message:
          'Real-person generation needs consent: confirm with the user that they hold the rights/consent to this likeness, then retry with realFaceConsent=true.',
      })
    }
    const price = await priceOf(ctx, costKey, { inProject: true, quoted: quote?.credits })
    const totalCents = price.credits
    // What the send is held to, in the desktop's unit (list credits): its own quote, else the registry's list price.
    const quotedCredits = quote?.credits ?? price.list
    // A second size or model named beside this one, for a hint: left out where its price cannot be read.
    const besides = (key: string): Promise<number | undefined> => priceOf(ctx, key, { inProject: true }).then((p) => p.credits, () => undefined)
    // The price the user approved binds the call that spends: a reference re-measured longer or a
    // character that gained a billed picture since the pre-flight is asked about again, never run.
    const approvedCredits = requestedCredits(ctx, input)
    if (approvedCredits != null && quotedCredits > approvedCredits) {
      return ok(videoPriceChanged(input.model, costKey, quotedCredits, approvedCredits, { debit: totalCents }))
    }
    if (intentHits.length > 0 && asksFirst(ctx, input, true)) {
      return ok({
        requires_clarification: true,
        confirm_sends_as_written: true,
        missing: ['prompt'],
        variant: costKey,
        estimated_credits: totalCents,
        approvedCredits: quotedCredits,
        message:
          `${getModelFact(input.model)?.label ?? input.model} reads ${intentHits.map((w) => `"${w}"`).join(', ')} in this prompt as an EDIT or EXTEND instruction and may refuse it or run it as a video edit, ` +
          `which fails after the job has queued. If you mean to edit an existing clip, call slates_edit_video with model "seedance-2.5-edit". ` +
          `If you mean a fresh shot, describe the finished frame instead of an instruction to change one ("the workshop bench, clear and uncluttered" rather than "remove the tripod"). ` +
          `Sending it as written costs ${fmtCredits(totalCents)}. Pass confirm=true, approvedCredits=${quotedCredits} to send it as written.`,
      })
    }

    // ── Deterministic Pre-Flight Quality Interceptors (0 credits spent) ──
    const videoRefIds = [...new Set([
      ...(input.videoReferenceAssetId ? [input.videoReferenceAssetId] : []),
      ...(input.videoReferenceAssetIds ?? []),
    ])]
    let bareNonBlockingVideoHint: string | undefined
    // A real mention of a Library item that has a picture: not a hex colour, not an `@VID-V1` clip code.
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
          // The desktop measures the clip, whose seconds bill too and which the caller may leave out. Without that
          // measure and without the caller's own, no price is named: it would leave the clip out.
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
        return ok({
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
        })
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
        return ok({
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
        })
      }
    }

    // Interceptor 3: non-blocking 1-line 480p draft hint on high-cost 1080p/4K shots
    // where the model invents motion (no video reference locks motion).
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
        seedanceFace: quote?.costKey ? quote.costKey.includes('-face-') : input.seedanceFace,
        seedanceRealFace: quote?.costKey ? quote.costKey.includes('-realface-') : input.seedanceRealFace,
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

    // Pre-flight confirm gate. Fires when:
    //   (a) cost above CONFIRM_CREDITS (the cost gate), OR
    //   (b) any reference assets are involved (the look-first gate), OR
    //   (c) the desktop quote has warnings to review
    // When references are present, the response inlines them as image
    // content blocks (and video keyframes for video refs) so the LLM
    // literally sees what it's about to use before committing spend.
    // The text steers the LLM to discuss the refs with the user by their
    // code+label so the conversation maps onto the gallery badges.
    const referenceRefs: Array<{ id: string; type: 'image' | 'video'; role: string }> = []
    if (input.firstFrameAssetId) {
      referenceRefs.push({ id: input.firstFrameAssetId, type: 'image', role: 'first frame' })
    }
    if (input.lastFrameAssetId) {
      referenceRefs.push({ id: input.lastFrameAssetId, type: 'image', role: 'last frame' })
    }
    for (const id of input.ingredientAssetIds ?? []) {
      referenceRefs.push({ id, type: 'image', role: 'ingredient' })
    }
    for (const id of input.characterAssetIds ?? []) {
      referenceRefs.push({ id, type: 'image', role: 'character' })
    }
    for (const id of input.environmentAssetIds ?? []) {
      referenceRefs.push({ id, type: 'image', role: 'environment' })
    }
    for (const id of input.styleAssetIds ?? []) {
      referenceRefs.push({ id, type: 'image', role: 'style' })
    }
    for (const id of videoRefIds) {
      referenceRefs.push({ id, type: 'video', role: 'video reference' })
    }
    const hasReferences = referenceRefs.length > 0
    const quoteWarnings = quote?.warnings

    if (asksFirst(ctx, input, totalCents > CONFIRM_CREDITS || hasReferences || !!quoteWarnings?.length)) {
      const previews = hasReferences ? await previewAssets(ctx, referenceRefs) : []
      const refLines = previews.map((p) => `  - ${p.role}: ${p.ref}`).join('\n')
      const refSummary = hasReferences
        ? `\n\nReferences attached above (in order — first frame, last frame, ingredients, video references):\n${refLines}\n\nReview them against your prompt. If the references suggest a different motion / framing / ` +
          `style than the current prompt captures, REVISE the prompt before confirming. When you talk to the user about this gen, refer to each reference by its code (e.g. "${previews[0]?.ref ?? 'IMG-A?'}") — they'll see the matching badge in the Slates gallery.`
        : ''
      const refImages = previews.flatMap((p) => p.images)
      return {
        text:
          `Pre-flight for ${input.duration}s ${input.model} (${costKey}): ` +
          `${fmtCredits(totalCents)}.` +
          (quoteWarnings?.length ? `\n${quoteWarnings.join('\n')}` : '') +
          (ratioNote ? `\n${ratioNote}` : '') +
          (draftHint ? `\n${draftHint}` : '') +
          (bareNonBlockingVideoHint ? `\n${bareNonBlockingVideoHint}` : '') +
          refSummary +
          (promptWarning ? `\n\n${promptWarning}` : '') +
          `\n\nWhen ready, re-call slates_generate_video with confirm=true, approvedCredits=${quotedCredits} and the (possibly revised) prompt.`,
        images: refImages,
        data: {
          requires_confirm: true,
          model: input.model,
          variant: costKey,
          estimated_cents: totalCents,
          estimated_credits: totalCents,
          approvedCredits: quotedCredits,
          ...(quoteWarnings?.length ? { warnings: quoteWarnings } : {}),
          ...(draftHint ? { draft_hint: draftHint, draft_credits: draftCredits } : {}),
          ...(bareNonBlockingVideoHint ? { video_ref_hint: bareNonBlockingVideoHint } : {}),
          references: previews.map((p) => ({
            role: p.role,
            ref: p.ref,
            asset_id: p.meta.asset_id,
            code: p.meta.code,
            label: p.meta.label,
            type: p.meta.type,
            frame_count: p.meta.frame_count,
          })),
        },
      }
    }

    // Batch can take 24 hours, so no call waits for one.
    const background = input.background || input.batch
    if (background) {
      await desktop.requireCapability('background-generation', 'background generation')
    }
    const approved = approvedSpend(ctx, input)
    const startedAt = Date.now()
    const result = await desktop.post<{
      success: boolean
      background?: boolean
      asset?: Record<string, unknown>
      generationId?: string
      generationIds?: string[]
      error?: string
      quoteExceeded?: { credits: number; costKey: string; fingerprint?: string }
      warnings?: string[]
      draftExpiresAt?: string
    }>('/agent/generation/video', {
      ...request,
      // The desktop composes the request again and sends nothing that prices above its own quote, which the
      // check above holds at or below the approved credits, for the quote they were approved for.
      ...(quote ? heldBody(quote.credits, approved.quoteFingerprint) : {}),
      background,
    }).catch((error: unknown) => nameRunning(desktop, 'video', 1, input.projectId, startedAt, error))
    if (result.quoteExceeded) {
      const exceeded = result.quoteExceeded
      const isDiscountedTier = price.list !== totalCents
      const exceededDebit = !isDiscountedTier ? undefined
        : exceeded.costKey === costKey ? totalCents
        : await priceOf(ctx, exceeded.costKey, { inProject: true }).then((p) => p.list !== p.credits ? p.credits : undefined, () => undefined)
      return ok(videoPriceChanged(input.model, exceeded.costKey, exceeded.credits, quotedCredits, {
        debit: exceededDebit,
        fingerprint: exceeded.fingerprint,
        listOnly: isDiscountedTier && exceededDebit == null,
      }))
    }
    const arriving = stillArriving('video', result, totalCents)
    if (arriving) return arriving
    if (!result.success) {
      throw new GenerationFailedError(result.error ?? 'Generation failed')
    }
    const warnings = result.warnings ?? []
    const warningFields = warnings.length ? { warnings } : {}
    if (result.background) {
      const ids = result.generationIds ?? (result.generationId ? [result.generationId] : [])
      return backgroundSubmitted(
        `${input.duration}s ${input.model} video generation`,
        ids,
        {
          model: input.model,
          ...(seat.note ? { ranOn: seat.model } : {}),
          variant: costKey,
          projectId: input.projectId,
          cost_cents: totalCents,
          cost_credits: totalCents,
          ...warningFields,
          references: refInputs.map(({ ref, role }) => ({
            role,
            ...(resolvedRefs.get(ref) ?? { id: ref, code: null, label: null }),
          })),
        },
        [refEcho, seat.note, ratioNote, openingNote(), ...warnings].filter(Boolean).join(' '),
        input.batch
      )
    }
    const draftExpiresAt = result.draftExpiresAt ?? extractDraftExpiresAt(result.asset)
    return {
      text:
        (promptWarning ? `${promptWarning} ` : '') +
        `Generated ${input.duration}s ${input.model} video into project ${input.projectId} ` +
        `for ${fmtCredits(totalCents)}. ` +
        `Prompt: "${truncateText(input.prompt, 60)}${input.prompt.length > 60 ? '...' : ''}"` +
        (refEcho ? ` ${refEcho}` : '') +
        (seat.note ? ` ${seat.note}` : '') +
        (ratioNote ? ` ${ratioNote}` : '') +
        (openingNote() ? ` ${openingNote()}` : '') +
        (warnings.length ? ` ${warnings.join(' ')}` : '') +
        (draftExpiresAt ? ` Draft expires ${draftExpiresAt}.` : ''),
      data: {
        model: input.model,
        ...(seat.note ? { ranOn: seat.model } : {}),
        variant: costKey,
        projectId: input.projectId,
        aspectRatio: input.aspectRatio,
        duration: input.duration,
        cost_cents: totalCents,
        cost_credits: totalCents,
        asset: result.asset,
        generationId: result.generationId,
        ...paidUnits(1),
        ...warningFields,
        ...(draftExpiresAt ? { draftExpiresAt } : {}),
      },
    }
  },
}


// ── The preset voice shelf ──────────────────────────────────────

/**
 * AGENT PARITY for the voice picker. The desktop browses stock voices by
 * gender, accent and age and plays each one; until this op the agent could
 * only pass a `voiceId` it had no way to discover. Disk reads on the desktop,
 * never a vendor call — browsing is free on every surface.
 */
export const listVoices: Operation<{ model?: TtsModel; gender?: string; accent?: string; age?: string; query?: string }> = {
  id: 'slates_list_voices',
  description: `Browse preset voices (default ${TTS_MODEL}, or inworld-tts-2); browsing spends nothing. Pass a returned voiceId to slates_generate_audio with the same model. Filters AND together. For the sound settings the person saved for their own voice, use slates_list_saved_voices.`,
  input: z.object({
    model: z.enum(TTS_MODELS).optional().describe(`Which TTS model's shelf to list (default ${TTS_MODEL}).`),
    gender: z.string().optional().describe('male | female'),
    accent: z.string().optional().describe('Region ("GB") or languageCode ("en-GB"); available accents come from the shelf.'),
    age: z.string().optional().describe('young | middle_aged | elderly'),
    query: z.string().optional().describe('Free text over name, description, tags.'),
  }),
  async run(input, ctx) {
    const model = input.model ?? TTS_MODEL
    const desktop = ctx.desktop()
    await desktop.requireCapability('voices', 'the preset voice shelf')
    if (model === 'seed-tts-3') await desktop.requireCapability('audio-models-v2', 'the Seed TTS 3.0 preset voice shelf')
    const shelf = await desktop.get<{
      available: boolean
      line: string
      voices: Array<{
        voiceId: string
        displayName: string
        description: string
        tags: string[]
        gender: string
        ageGroup: string
        languageCode: string
        featured?: boolean
      }>
    }>('/agent/voices', { model })
    if (!shelf.available) {
      return ok({ available: false, model, voices: [], message: 'This desktop build shipped without the preset shelf.' })
    }
    const terms = (input.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const region = input.accent?.includes('-') ? input.accent.split('-')[1] : input.accent
    const voices = shelf.voices
      .filter((v) => !input.gender || v.gender === input.gender)
      .filter((v) => !region || v.languageCode.split('-')[1]?.toUpperCase() === region.toUpperCase())
      .filter((v) => !input.age || v.ageGroup === input.age)
      .filter((v) => {
        if (terms.length === 0) return true
        const hay = [v.displayName, v.description, v.gender, v.ageGroup, v.languageCode, ...(v.tags ?? [])]
          .join(' ')
          .toLowerCase()
        return terms.every((t) => hay.includes(t))
      })
      .map(({ voiceId, displayName, description, tags, gender, ageGroup, languageCode, featured }) => ({
        voiceId,
        displayName,
        description,
        tags,
        gender,
        ageGroup,
        languageCode,
        ...(featured ? { featured: true } : {}),
      }))
    return ok({
      available: true,
      model,
      line: shelf.line,
      count: voices.length,
      voices,
      next: `Pass a voiceId to slates_generate_audio (model ${model}) as voiceId. To keep one for reuse, generate a clip with it and set it as a Library item's voice (slates_update_library_item voiceAssetId).`,
    })
  },
}


// ── Generate audio ──────────────────────────────────────────────

export const generateAudio: Operation<{
  projectId: string
  model: AudioModel
  prompt: string
  durationSeconds?: number
  // TTS (`seed-tts-3` | `inworld-tts-2`) — EXACTLY ONE voice source:
  // a vendor preset id, a clip to clone, or (inworld-tts-2 only) a description.
  // A CHARACTER's voice is a clip (`voiceAssetId` on the character row), so
  // "speak as Sarah" is `voiceReferenceAssetId: sarah.voiceAssetId` — never
  // `voiceId`, which the vendor would look up as one of its own voices.
  voiceId?: string
  voiceReferenceAssetId?: string
  voiceDescription?: string
  voiceInstruction?: string
  voiceConsentAccepted?: boolean
  voiceReferenceSha256?: string
  speed?: number
  volume?: number
  pitch?: number
  loop?: boolean
  promptInfluence?: number
  audioReferenceAssetIds?: string[]
  imageReferenceAssetId?: string
  background?: boolean
  confirm?: boolean
  approvedCredits?: number
  folderId?: string | null
}> = {
  id: 'slates_generate_audio',
  billable: true,
  description:
    `Read text aloud as a voiceover, make background music or create a sound effect using credits. The model param lists the surfaces and their routing. ` +
    'The estimate returns the chosen surface\'s prompting card; its full guide (slates-prompting-seed-tts-3 | slates-prompting-seed-audio | slates-prompting-elevenlabs | slates-prompting-inworld-tts) covers what the card leaves out. ' +
    'Seed Audio 1.5 bills the requested duration, which is appended to the prompt regardless of output length. ' +
    CONFIRM_GATE_SENTENCE,
  input: z.object({
    projectId: z.string().uuid().describe('Slates project the audio asset lands in. Required — the renderer refreshes live.'),
    model: z
      .enum(AUDIO_MODELS)
      .describe(
        // GENERATED from MODEL_FACTS — the audio lane's routing lived only in the
        // system prompt and in a one-line paraphrase here.
        `Audio surface.\n${describeRouting('audio')}\nFull table: the slates-model-selection skill.`
      ),
    prompt: z
      .string()
      .min(1)
      .describe(
        `seed-audio-1.5: plain scene description (no "SFX:" prefixes; name crowd/room size), max 10000 chars. eleven-sfx: physical CAUSE ("heavy oak door slams shut in a stone hallway"), max 450 chars. seed-tts-3 / inworld-tts-2: THE WORDS TO SPEAK verbatim (max ${ttsMaxCharactersFor('seed-tts-3')} on seed-tts-3, ${ttsMaxCharactersFor('inworld-tts-2')} on inworld-tts-2) — its length is the bill.`
      ),
    durationSeconds: z
      .number()
      .optional()
      .describe(
        `seed-audio-1.5 ${SEED_AUDIO_MIN_SECONDS}-${SEED_AUDIO_MAX_SECONDS} (default ${SEED_AUDIO_DEFAULT_SECONDS}) — ⚠️ THIS IS THE BILL: appended to the prompt and charged whatever comes back. eleven-sfx ${ELEVEN_SFX_MIN_SECONDS}-${ELEVEN_SFX_MAX_SECONDS} (default ${ELEVEN_SFX_DEFAULT_SECONDS}) — always sent explicitly so the per-second charge is deterministic. Not for ${TTS_MODELS.join(' / ')}.`
      ),
    voiceId: z
      .string()
      .optional()
      .describe(`${TTS_MODELS.join(' / ')} — a preset voiceId from slates_list_voices (for that model), not a character or asset id. Exactly one voice source is required.`),
    voiceReferenceAssetId: z
      .string()
      .optional()
      .describe(`inworld-tts-2 — clone this audio clip (${INWORLD_VOICE_CLONE.minSeconds}-${INWORLD_VOICE_CLONE.maxSeconds}s). Pass voiceConsentAccepted: true once the user confirms rights.`),
    voiceDescription: z
      .string()
      .min(INWORLD_VOICE_CLONE.designPromptChars!.min)
      .max(INWORLD_VOICE_CLONE.designPromptChars!.max)
      .optional()
      .describe(`inworld-tts-2 only — design a voice from words (${INWORLD_VOICE_CLONE.designPromptChars!.min}-${INWORLD_VOICE_CLONE.designPromptChars!.max} chars) when no recording exists; seed-tts-3 has no voice-design API.`),
    voiceInstruction: z
      .string()
      .max(500)
      .optional()
      .describe('seed-tts-3 only — natural-language delivery/style direction (e.g. "warm documentary narrator, measured pace").'),
    voiceConsentAccepted: z
      .boolean()
      .optional()
      .describe('Required (true) with voiceReferenceAssetId: confirms the user holds rights/permission to clone the voice in that clip.'),
    voiceReferenceSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/i)
      .optional()
      .describe('Internal digest binding voice-cloning consent to the exact clip bytes approved by the user.'),
    speed: z.number().min(0.5).max(2).optional().describe('seed-audio-1.5 sound beds and effects only, 0.5-2.0. A voice is always made at its natural speed: any other is refused.'),
    volume: z.number().min(0.5).max(2).optional().describe('seed-audio-1.5 / seed-tts-3 — output gain 0.5-2.0 (1 = normal).'),
    pitch: z.number().int().min(-12).max(12).optional().describe('seed-audio-1.5 / seed-tts-3 — semitones (-12 to +12). Small moves; ±3 is already a lot.'),
    loop: z.boolean().optional().describe('eleven-sfx only — produce a seamless loop (rain, engine hum, crowd murmur).'),
    promptInfluence: z.number().min(0).max(1).optional().describe('eleven-sfx only — 0-1, default 0.3. Higher hugs your wording with less variation between takes.'),
    audioReferenceAssetIds: z
      .array(z.string())
      .max(6)
      .optional()
      .describe(
        'seed-audio-1.5 only — up to 6 AUDIO assets (UUIDs or badge codes like "AUD-S1"), 2-30s each (wav/mp3), referenced as @Audio 1-@Audio 6. MUTUALLY EXCLUSIVE with imageReferenceAssetId.'
      ),
    imageReferenceAssetId: z
      .string()
      .optional()
      .describe('seed-audio-1.5 only — ONE image asset to score what is in frame. MUTUALLY EXCLUSIVE with audioReferenceAssetIds.'),
    background: z.boolean().optional().describe(BACKGROUND_DESCRIBE),
    confirm: z.boolean().optional().describe(CONFIRM_PARAM),
    approvedCredits: approvedCreditsField,
    folderId: folderIdField,
  }),
  run: async (input, ctx) => {
    refuseVoiceSpeed(input)
    const dropped = droppedAudioParams(input.model, input)
    if (dropped) return ok(dropped)
    if (input.model === 'seed-tts-3' && input.voiceReferenceAssetId) {
      return ok({
        requires_clarification: true,
        missing: ['model'],
        message: 'Seed TTS 3.0 voice cloning is temporarily unavailable while provider verification completes. Use model "inworld-tts-2" with voiceReferenceAssetId for cloning at no setup charge.',
      })
    }
    const multiReference = (input.audioReferenceAssetIds?.length ?? 0) + (input.imageReferenceAssetId ? 1 : 0) > 1
    requireGuideRead(ctx, input.model, undefined, multiReference ? undefined : generateAudio.id)
    const lengthError = promptLengthError(input.model, input.prompt)
    if (lengthError) throw new Error(lengthError)
    // A desktop before the folder rule ignores folderId and files at the root.
    if (input.folderId !== undefined) await ctx.desktop().requireCapability('media-folder', 'choosing the folder a result lands in')
    // ── Per-surface clarification + constraint gates ──
    const cfgDefaults: Record<AudioModel, number | null> = {
      'seed-audio-1.5': SEED_AUDIO_DEFAULT_SECONDS,
      'eleven-sfx': ELEVEN_SFX_DEFAULT_SECONDS,
      'seed-tts-3': null,
      'inworld-tts-2': null,
    }
    const seconds = input.durationSeconds ?? cfgDefaults[input.model] ?? undefined

    if (isTtsModel(input.model)) {
      const maxChars = ttsMaxCharactersFor(input.model)
      const characters = promptLengthFor(input.model, input.prompt)
      if (characters > maxChars) {
        throw new Error(
          `${input.model} accepts up to ${maxChars} characters in one take — this text is ${characters}. Split it into separate lines and generate each one.`
        )
      }
      if (input.durationSeconds != null) {
        throw new Error(
          `${input.model} has no duration parameter — speech length falls out of the text, and it bills per character. Drop durationSeconds.`
        )
      }
      if (input.model === 'seed-tts-3' && input.voiceDescription) {
        throw new Error(
          'Use model "inworld-tts-2" with voiceDescription to design a voice, or pass a preset voiceId on seed-tts-3.'
        )
      }
      const voiceSources = [input.voiceId, input.voiceReferenceAssetId, input.voiceDescription]
        .filter((v) => typeof v === 'string' && v.length > 0)
      if (voiceSources.length === 0) {
        return ok({
          requires_clarification: true,
          missing: ['voiceId'],
          message:
            input.model === 'seed-tts-3'
              ? 'Pass a preset voiceId from slates_list_voices. For cloning or voice design, use model "inworld-tts-2".'
              : `inworld-tts-2 needs a voice — pass voiceId (slates_list_voices with model "inworld-tts-2"), voiceReferenceAssetId (5-15s clip), or voiceDescription (words).`,
        })
      }
      if (voiceSources.length > 1) {
        throw new Error(
          'Pass exactly one voice source: voiceId, voiceReferenceAssetId, or voiceDescription.'
        )
      }
      if (input.voiceReferenceAssetId && !input.voiceConsentAccepted) {
        return ok({
          requires_clarification: true,
          missing: ['voiceConsentAccepted'],
          message: 'Ask the user to confirm they own the voice or hold documented permission to clone it, then call again with voiceConsentAccepted: true.',
        })
      }
    }

    if (input.model === 'seed-audio-1.5') {
      if (seconds == null || seconds < SEED_AUDIO_MIN_SECONDS || seconds > SEED_AUDIO_MAX_SECONDS) {
        return ok({
          requires_clarification: true,
          missing: ['durationSeconds'],
          message: `Seed Audio 1.5 needs a durationSeconds of ${SEED_AUDIO_MIN_SECONDS}-${SEED_AUDIO_MAX_SECONDS}. It has NO duration parameter — the number is written into the prompt AND is what the user is billed, so it must be a deliberate choice. Ask the user how long the bed should be (a few seconds longer than the clip it sits under, so the edit has handles).`,
        })
      }
      if ((input.audioReferenceAssetIds?.length ?? 0) > 0 && input.imageReferenceAssetId) {
        throw new Error(
          'Seed Audio 1.5 takes audio references OR one image reference, never both — the provider rejects the combination.'
        )
      }
    }

    if (input.model === 'eleven-sfx') {
      if (seconds == null || seconds < ELEVEN_SFX_MIN_SECONDS || seconds > ELEVEN_SFX_MAX_SECONDS) {
        return ok({
          requires_clarification: true,
          missing: ['durationSeconds'],
          message: `Sound Effects needs a durationSeconds of ${ELEVEN_SFX_MIN_SECONDS}-${ELEVEN_SFX_MAX_SECONDS}. It is billed per second and is never left for the model to pick (that would make the charge non-deterministic). Roughly: ${ELEVEN_SFX_MIN_SECONDS}s for an impact, 2-4s for a whoosh, 8-${ELEVEN_SFX_MAX_SECONDS}s for a loopable bed.`,
        })
      }
      const characters = promptLengthFor(input.model, input.prompt)
      if (characters > 450) {
        throw new Error(`Sound Effects accepts up to 450 characters — this prompt is ${characters}.`)
      }
    }

    await ctx.desktop().requireCapability('audio-generation', 'audio generation')
    let wireModel: string = input.model
    let legacyAudioNote = ''
    if (input.model === 'seed-tts-3') {
      await ctx.desktop().requireCapability('audio-models-v2', input.model)
    } else if (input.model === 'seed-audio-1.5') {
      try {
        await ctx.desktop().requireCapability('audio-models-v2', input.model)
      } catch (error) {
        if ((input.audioReferenceAssetIds?.length ?? 0) > 0 || input.imageReferenceAssetId) throw error
        wireModel = 'seed-audio'
        legacyAudioNote = ' Ran as seed-audio (1.0) on this desktop; update Slates for Seed Audio 1.5.'
      }
    }

    // ── Resolve asset refs at CALL time (UUIDs or badge codes) ──
    const refInputs: Array<{ ref: string; role: string }> = []
    for (const ref of input.audioReferenceAssetIds ?? []) refInputs.push({ ref, role: 'audio reference' })
    // Resolved through the SAME resolver as every other asset ref, so a badge
    // code ("AUD-S1") works here exactly as it does everywhere else.
    if (input.voiceReferenceAssetId) refInputs.push({ ref: input.voiceReferenceAssetId, role: 'voice reference' })
    if (input.imageReferenceAssetId) refInputs.push({ ref: input.imageReferenceAssetId, role: 'image reference' })
    const resolvedRefs =
      refInputs.length > 0
        ? await resolveAssetRefs(ctx, input.projectId, refInputs.map((r) => r.ref))
        : new Map()
    const rid = (v?: string): string | undefined => (v ? (resolvedRefs.get(v)?.id ?? v) : v)
    const refEcho = refInputs.length > 0 ? describeResolvedRefs(refInputs, resolvedRefs) : ''

    // Determine seed-tts-3 clone billing mode (first-time activation +100 cr vs speech-only reuse).
    let cloneMode: 'activate' | 'reuse' | undefined
    let voiceReferenceSha256: string | undefined = input.voiceReferenceSha256
    const resolvedVoiceRefId = rid(input.voiceReferenceAssetId)
    if (input.model === 'seed-tts-3' && resolvedVoiceRefId) {
      cloneMode = 'activate'
      try {
        const status = await ctx.desktop().get<{ activated?: boolean; sha256?: string }>('/agent/voices/clone-status', {
          assetId: resolvedVoiceRefId,
        })
        if (status?.activated === true) cloneMode = 'reuse'
        if (!voiceReferenceSha256 && status?.sha256) voiceReferenceSha256 = status.sha256
      } catch {
        // Conservative fallback: quote with activation fee if desktop cannot check status.
      }
    }

    // ── Cost — from the paying account's registry, keyed by the SAME builder the desktop
    //    and the proxy use. Never quote a price from memory. ──
    const costKey =
      wireModel === 'seed-audio'
        ? `seed-audio-${clampAudioSeconds(seconds ?? SEED_AUDIO_DEFAULT_SECONDS, SEED_AUDIO_MIN_SECONDS, SEED_AUDIO_MAX_SECONDS, SEED_AUDIO_DEFAULT_SECONDS)}s`
        : audioCostKey({
            model: input.model,
            durationSeconds: seconds,
            characters: isTtsModel(input.model) ? promptLengthFor(input.model, input.prompt) : undefined,
            cloneMode,
          })
    const { credits: totalCents, list: listQuote } = await priceOf(ctx, costKey, { inProject: true })
    const requested = requestedCredits(ctx, input)
    if (requested != null && listQuote > requested) return toolPriceChanged(`${input.model} audio`, requested, { credits: listQuote, costKey })

    if (asksFirst(ctx, input, totalCents > CONFIRM_CREDITS)) {
      return ok({
        requires_confirm: true,
        model: input.model,
        variant: costKey,
        cost_credits: totalCents,
        cost_display: fmtCredits(totalCents),
        approvedCredits: listQuote,
        message:
          `${input.model} audio will cost ${fmtCredits(totalCents)}. ` +
          (input.model === 'seed-audio-1.5'
            ? `You are billed for the ${seconds}s you requested regardless of the returned length. `
            : cloneMode === 'activate'
              ? 'This includes the one-time voice clone setup charge for this clip (future takes with the same clip bill speech only). '
              : '') +
          `Confirm with the user, then call again with confirm=true, approvedCredits=${listQuote}.`,
      })
    }

    // ── Submit through the DESKTOP so the progress card, the project save,
    //    and recovery all behave exactly like a UI-triggered run. ──
    const desktop = ctx.desktop()
    if (input.background) {
      await desktop.requireCapability('background-generation', 'background generation')
    }

    const approved = approvedSpend(ctx, input)
    const maxCredits =
      approved.approvedCredits !== undefined ? Math.min(totalCents, approved.approvedCredits) : totalCents
    const startedAt = Date.now()
    const result = await desktop.post<{
      success: boolean
      background?: boolean
      asset?: Record<string, unknown>
      generationId?: string
      error?: string
    }>('/agent/generation/audio', {
      projectId: input.projectId,
      model: wireModel,
      prompt: input.prompt,
      durationSeconds: seconds,
      voiceId: input.voiceId,
      voiceReferenceAssetId: resolvedVoiceRefId,
      ...(resolvedVoiceRefId && voiceReferenceSha256 ? { voiceReferenceSha256 } : {}),
      ...(input.model === 'seed-tts-3' ? { maxCredits } : {}),
      voiceDescription: input.voiceDescription,
      voiceInstruction: input.voiceInstruction,
      voiceConsentAccepted: input.voiceConsentAccepted,
      speed: isTtsModel(input.model) ? undefined : input.speed,
      volume: input.volume,
      pitch: input.pitch,
      loop: input.loop,
      promptInfluence: input.promptInfluence,
      audioReferenceAssetIds: (input.audioReferenceAssetIds ?? []).map((r) => rid(r)),
      imageReferenceAssetId: rid(input.imageReferenceAssetId),
      ...folderBody(input.folderId),
      background: input.background,
    }).catch((error: unknown) => nameRunning(desktop, 'audio', 1, input.projectId, startedAt, error))

    const arriving = stillArriving('audio', result, totalCents)
    if (arriving) return arriving
    if (!result.success) throw new GenerationFailedError(result.error ?? 'Audio generation failed')

    if (result.background) {
      return backgroundSubmitted(
        `${input.model} audio generation`,
        [result.generationId as string].filter(Boolean),
        { model: input.model, variant: costKey, projectId: input.projectId, cost_credits: totalCents },
        refEcho
      )
    }

    return {
      text:
        `Generated ${wireModel} audio into project ${input.projectId} for ${fmtCredits(totalCents)}` +
        `. Prompt: "${truncateText(input.prompt, 60)}${input.prompt.length > 60 ? '...' : ''}"` +
        (refEcho ? ` ${refEcho}` : '') +
        legacyAudioNote,
      data: {
        model: wireModel,
        variant: costKey,
        projectId: input.projectId,
        durationSeconds: seconds,
        cost_cents: totalCents,
        cost_credits: totalCents,
        ...paidUnits(1),
        asset: result.asset,
        generationId: result.generationId,
      },
    }
  },
}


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

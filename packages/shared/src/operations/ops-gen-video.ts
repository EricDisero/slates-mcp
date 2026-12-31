import { bannedTokenWarning, describeBannedTokens } from '../prompts/banned-tokens.js'
import { AGENT_ROUTE_PROVIDER, aspectRatioApplies, aspectRatiosFor, checkReferenceSeconds, describeAspectRatios, describeDurations, describeReferenceImageCaps, describeVideoResolutions, getModelCapability, maxIngredientImagesFor, RETIRED_MODELS, retiredModelOfKey, seedanceReadsTaskFromPrompt, videoPromptError } from '../prompts/model-capabilities.js'
import { describeRouting, getModelFact, multimodalRefSummary, seedanceTaskIntentWords } from '../prompts/model-facts.js'
import { hasReferenceMention } from '../prompts/reference-composer.js'
import { truncateText } from '../truncate-text.js'
import { describeResolvedRefs, fetchProjectLibraryRefs, hasAnchoredImageMention, hasRawAnchoredImageMention, previewAssets, resolveAssetRefs } from './asset-refs.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { promptingSkillFor } from './guide-topics.js'
import { desktopModelId, needsSeedance26Desktop } from './image-keys.js'
import { approvedCreditsField, approvedSpend, asksFirst, BACKGROUND_DESCRIBE, backgroundSubmitted, CONFIRM_PARAM, confirmGateSentence, fmtCredits, folderBody, folderIdField, GenerationFailedError, heldBody, nameRunning, ok, type Operation, paidUnits, requestedCredits, requireGuideRead, stillArriving, zEnum } from './op-contract.js'
import { priceOf } from './price.js'
import { assertBatch, assertVideoCapabilities, BATCH_DESCRIBE, draftResolution, droppedVideoParams, extractDraftExpiresAt, GENERATE_VIDEO_SPOKEN_FIELDS, minimaxRefImageCount, omniFlashRefClipMax, referenceVideoClips, resolveVideoModel, spokenTextByAssetId, spokenTextMisalignment, VIDEO_ASPECT_RATIOS, VIDEO_DURATION_BOUNDS, VIDEO_MODELS, VIDEO_RESOLUTIONS, videoCostKey, type VideoModel } from './video-keys.js'
import { type GenerateVideoInput, runVideoQualityAdvisories, validateVideoReferenceShape, videoPriceChanged } from './video-preflight.js'
import { z } from 'zod/v3'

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

const VIDEO_REF_VIDEO_MODELS = VIDEO_MODELS.filter((id) => (getModelCapability(id)?.maxReferenceVideos ?? 0) > 0)

const VIDEO_REF_AUDIO_MODELS = VIDEO_MODELS.filter((id) => (getModelCapability(id)?.maxReferenceAudio ?? 0) > 0)

const VIDEO_MULTIMODAL_MODELS = VIDEO_MODELS.filter(
  (id) => (getModelCapability(id)?.maxReferenceVideos ?? 0) > 0 || (getModelCapability(id)?.maxReferenceAudio ?? 0) > 0,
)

export const generateVideo: Operation<GenerateVideoInput> = {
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
      `Reference VIDEOS, cited in the prompt as "video 1", "video 2"… in the order given. ${VIDEO_REF_VIDEO_MODELS.join(' / ')} only; per-model caps are on audioReferenceAssetIds. On Seedance, HappyWan and Muse Video 2, billing switches to the reference-video key (input+output seconds); Omni Flash caps each clip at ${omniFlashRefClipMax}s. Pass videoReferenceSecondsEach. Over the cap is REFUSED, never trimmed.`
    ),
    videoReferenceSecondsEach: z.array(z.number()).optional().describe(
      "Each clip's duration in seconds (slates_list_assets shows it), same order and length as videoReferenceAssetIds. The desktop measures every clip for the quote; a desktop before that needs these."
    ),
    audioReferenceAssetIds: z.array(z.string()).optional().describe(
      `Reference AUDIO, cited as "audio 1", "audio 2"… in the order given. ${VIDEO_REF_AUDIO_MODELS.join(' / ')} only. No surcharge on Seedance; on H3 Max, audio counts toward the reference-token pool. ${VIDEO_MULTIMODAL_MODELS.map(multimodalRefSummary).join(' ')}`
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

    // Reference-video seconds + per-model reference-shape and cap checks (offline, before any transport).
    const referenceClips = referenceVideoClips({
      videoReferenceSecondsEach: input.videoReferenceSecondsEach,
      videoReferenceSeconds: input.videoReferenceAssetId ? input.videoReferenceSeconds : undefined,
    })
    const shapeRefusal = validateVideoReferenceShape(input, referenceClips)
    if (shapeRefusal) return shapeRefusal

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
    const { advisory, bareNonBlockingVideoHint, draftHint, draftCredits } = await runVideoQualityAdvisories({
      ctx,
      input: input as GenerateVideoInput & { projectId: string; prompt: string; duration: number },
      imageRefs,
      videoRefIds,
      refInputs,
      resolvedRefs,
      libraryLookup,
      desktopQuotes,
      request,
      referenceClips,
      costKey,
      quoteCostKey: quote?.costKey,
      totalCents,
      quotedCredits,
      besides,
    })
    if (advisory) return advisory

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

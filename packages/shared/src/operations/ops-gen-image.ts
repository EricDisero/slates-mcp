import { SlatesCloudHttpError } from '../clients/cloud.js'
import { bannedTokenWarning, describeBannedTokens } from '../prompts/banned-tokens.js'
import { MAX_IMAGE_VARIATIONS } from '../prompts/generation-policy.js'
import { type AspectRatio, DEFAULT_GPT_QUALITY, defaultImageResolutionFor, describeAspectRatios, describeReferenceImageCaps, GPT_BACKGROUNDS, GPT_QUALITY_TIERS, IMAGE_RESOLUTIONS, type ImageResolution, MODEL_CAPABILITIES, NB3_RESOLUTIONS, nb3VideoToImageCostKey, promptLengthError } from '../prompts/model-capabilities.js'
import { describeRouting } from '../prompts/model-facts.js'
import { hasReferenceMention } from '../prompts/reference-composer.js'
import { truncateText } from '../truncate-text.js'
import { compactAsset, describeResolvedRefs, previewAssets, resolveAssetRefs } from './asset-refs.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { SHEET_ADVISORY_PARAM, sheetAdvisory, sheetAdvisoryAnswer } from './film-craft.js'
import { promptingSkillFor } from './guide-topics.js'
import { assertImageCapabilities, billsEachInputImage, DEFAULT_IMAGE_MODEL, defaultImageSeatFor, desktopModelId, droppedImageParams, type GptBackgroundId, type GptQualityId, HEADLESS_IMAGE_MODEL, IMAGE_ASPECT_RATIOS, IMAGE_MODELS, imageCostKey, type ImageModelId, imageReferenceCap, isGptImageModel, isImageModelV4, pollProxyJob, referenceCapRefusal, takesBackgroundMode } from './image-keys.js'
import { approvedSpend, asksFirst, BACKGROUND_DESCRIBE, backgroundSubmitted, CONFIRM_PARAM, confirmGateSentence, fmtCredits, FOLDER_DESCRIBE, folderBody, GenerationFailedError, heldBody, IMAGE_ATTACHED, nameRunning, ok, type Operation, paidUnits, replyIdField, requestedCredits, requireGuideRead, stillArriving, toolCeiling, toolPriceChanged, zEnum } from './op-contract.js'
import { priceOf } from './price.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v3'

/** The headless path sends one provider request, bounded by the model's batch cap. */
const HEADLESS_BATCH_CAP = MODEL_CAPABILITIES[HEADLESS_IMAGE_MODEL]?.maxBatchImages ?? 1

/** A 1.5.8 desktop's own clamp on a project batch, frozen with that build. */
const LEGACY_DESKTOP_IMAGE_BATCH = 4

export const generateImage: Operation<{
  prompt: string
  model?: ImageModelId
  projectId?: string
  resolution?: ImageResolution
  aspectRatio?: AspectRatio
  quality?: GptQualityId
  backgroundMode?: GptBackgroundId
  count?: number
  referenceImageUrls?: string[]
  referenceAssetIds?: string[]
  videoReferenceAssetId?: string
  background?: boolean
  confirm?: boolean
  confirmAdvisory?: boolean
  approvedCredits?: number
  requestId?: string
  folderId?: string | null
}> = {
  id: 'slates_generate_image',
  billable: true,
  description:
    // Rules only: Claude Code keeps the first 2,048 characters of a tool
    // description, so the generated roster lives on the model param, as on the
    // video and audio ops (it pushed the default seat's line past the cut).
    `Generate an image via Slates credits. Pass projectId to save into a Slates project (asset appears live in the desktop UI). All models except ${HEADLESS_IMAGE_MODEL} require projectId (no headless path). ` + 'Pass aspectRatio (the server returns requires_clarification when missing); resolution defaults to the model\'s own. ' +
    confirmGateSentence('any referenceAssetIds') +
    ' MCP/CLI generation always charges credits. The estimate returns the model\'s prompting card; load its slates-prompting-* guide with slates_get_prompting_guide for anything the card leaves out. ' +
    // GENERATED from the skill file's own never-use list -- the one piece of
    // prompting doctrine that is ALWAYS in context, because the agent has
    // demonstrably skipped the call that would have taught it.
    describeBannedTokens('image'),
  input: z.object({
    prompt: z.string().min(1),
    // Routing GENERATED from MODEL_FACTS.
    model: zEnum(IMAGE_MODELS).optional().describe(
      `Image model. Omitted: ${DEFAULT_IMAGE_MODEL} with projectId, ${HEADLESS_IMAGE_MODEL} (the only headless seat) without.\n` +
        `${describeRouting('image')}\n` +
        'Full table: the slates-model-selection skill.'
    ),
    projectId: z.string().uuid().optional().describe(`Save into this Slates project. Renderer refreshes live. Required for every model except ${HEADLESS_IMAGE_MODEL}.`),
    resolution: z.enum(IMAGE_RESOLUTIONS).optional().describe('Omit for the model default. Use the same size when estimating.'),
    quality: z.enum(GPT_QUALITY_TIERS).optional().describe(`GPT Image only. Default ${DEFAULT_GPT_QUALITY}; estimate the chosen tier before generation.`),
    backgroundMode: z.enum(GPT_BACKGROUNDS).optional().describe('Nano Banana 3, GPT Image, Seedream 5.5. transparent = PNG with alpha.'),
    aspectRatio: zEnum(IMAGE_ASPECT_RATIOS).optional().describe(
      `Pick from the use case: cinematic 16:9 · TikTok/Reels 9:16 · IG square 1:1 · ultra-wide 21:9. 1:1 costs most on GPT Image. Per model: ${describeAspectRatios(IMAGE_MODELS)}`
    ),
    count: z.number().int().min(1).max(MAX_IMAGE_VARIATIONS).optional().describe(`Variations of this one prompt: every image gets the same prompt, so different subjects are separate calls. Up to ${MAX_IMAGE_VARIATIONS} with projectId; headless caps at ${HEADLESS_BATCH_CAP}. A 2x2 or 3x3 grid in one picture is a Shot's or the prompt box's Grid (params.gridMode), not count.`),
    referenceImageUrls: z.array(z.string().url()).max(imageReferenceCap(HEADLESS_IMAGE_MODEL)).optional().describe(`Headless (no projectId) ${HEADLESS_IMAGE_MODEL} only. With a projectId, upload via slates_upload_reference_image. Label every image role in the prompt.`),
    referenceAssetIds: z.array(z.string()).max(Math.max(...IMAGE_MODELS.map(imageReferenceCap))).optional().describe(`Project assets as references — UUIDs or badge codes ("IMG-A8"), resolved at call time. Requires projectId. Caps: ${describeReferenceImageCaps(IMAGE_MODELS)}; over a model's cap is refused, never trimmed. Label every reference role in the prompt.`),
    videoReferenceAssetId: z.string().min(1).optional().describe('Nano Banana 3 project video clip (up to 15 MB and 30s).'),
    background: z.boolean().optional().describe(BACKGROUND_DESCRIBE),
    confirm: z.boolean().optional().describe(CONFIRM_PARAM),
    confirmAdvisory: z.boolean().optional().describe(SHEET_ADVISORY_PARAM),
    approvedCredits: z.number().int().positive().optional().describe('With confirm=true: the approvedCredits a reply named (its quote, or a quote_exceeded price), once the user has approved it. The desktop counts @mention pictures as paid inputs on seedream-5-5 and runs nothing above it.'),
    requestId: replyIdField.optional().describe('Headless only, never with a projectId: the requestId a reply named. The same call sent with it again returns the image that request bought, never a second one.'),
    folderId: z.string().uuid().nullable().optional().describe(`${FOLDER_DESCRIBE} Needs projectId.`),
  }),
  async run(input, ctx) {
    // Clarification gate: aspectRatio + resolution must be deliberate.
    // Mirrors the cost confirm gate — defaults silently wasted credits
    // (1:1 when user wanted 16:9, 4k when 1k would have done). The LLM
    // is forced to ask the user or read the skill instead of guessing.
    // Non-blocking prompt hygiene. Computed once, reported on every exit path
    // that echoes a prompt -- the clarification and confirm gates are PRE-spend,
    // which is where a rewrite is still free.
    // Omitted model: the default seat when there is a project to route through,
    // HEADLESS_IMAGE_MODEL without one, because it is the only headless seat. The
    // desktop resolves the same seat for its cost and plan-model guards
    // (`imageModelFor`, slate src/main/studio-agent/guards.ts): change both together.
    const videoReference = input.videoReferenceAssetId !== undefined
    if (videoReference) {
      if (!input.projectId) return ok({ requires_clarification: true, missing: ['projectId'], message: 'Video to Image requires a project.' })
      if (input.model && input.model !== 'nano-banana-3') throw new Error('Video to Image requires Nano Banana 3.')
      if (input.backgroundMode && input.backgroundMode !== 'auto') throw new Error('Video to Image has no background mode.')
      await ctx.desktop().requireCapability('nb3-studio-v1', 'Nano Banana 3 Video to Image')
    }
    const seat = input.projectId
      ? await defaultImageSeatFor(() => ctx.desktop(), videoReference ? 'nano-banana-3' : input.model, `${input.model ?? DEFAULT_IMAGE_MODEL} generation`)
      : { model: input.model ?? HEADLESS_IMAGE_MODEL, note: '' }
    const imageModel: ImageModelId = seat.model
    const lengthError = promptLengthError(imageModel, input.prompt)
    if (lengthError) throw new Error(lengthError)
    const dropped = droppedImageParams(imageModel, input)
    if (dropped) return ok(dropped)
    const sheet = input.confirmAdvisory ? null : sheetAdvisory([{ name: 'This prompt', prompt: input.prompt }], 'generate it as written')
    if (sheet) return ok(sheetAdvisoryAnswer(sheet))
    // A desktop before the folder rule ignores folderId and files at the root.
    if (input.folderId !== undefined) await ctx.desktop().requireCapability('media-folder', 'choosing the folder a result lands in')
    const multiReference = (input.referenceAssetIds?.length ?? 0) + (input.referenceImageUrls?.length ?? 0) > 1
    requireGuideRead(ctx, imageModel, undefined, !videoReference && !multiReference && !hasReferenceMention(input.prompt) && (input.count ?? 1) === 1 ? generateImage.id : undefined)
    const promptWarning = bannedTokenWarning(input.prompt, 'image', promptingSkillFor(imageModel))
    input = { ...input, resolution: input.resolution ?? defaultImageResolutionFor(imageModel) }
    if (!input.aspectRatio || !input.resolution) {
      const missing: string[] = []
      if (!input.aspectRatio) missing.push('aspectRatio')
      if (!input.resolution) missing.push('resolution')
      return ok({
        requires_clarification: true,
        missing,
        ...(promptWarning ? { prompt_warning: promptWarning } : {}),
        message:
          (promptWarning ? `${promptWarning}\n\n` : '') +
          `Missing required field(s): ${missing.join(', ')}. ` +
          `Read the ${promptingSkillFor(imageModel)} + slates-cost-discipline skills, ` +
          // Generated from MODEL_CAPABILITIES — never retype a ratio or resolution list.
          `or ask the user. Aspect ratio by model: ${describeAspectRatios(IMAGE_MODELS)}. ` +
          `Resolution options for ${imageModel}: ${(MODEL_CAPABILITIES[imageModel]?.imageResolutions ?? []).join(' ')}.`,
      })
    }
    const resolution = input.resolution
    const capErr = assertImageCapabilities({ model: imageModel, aspectRatio: input.aspectRatio, resolution })
    if (capErr) return ok(capErr)
    // Only HEADLESS_IMAGE_MODEL has a headless path — everything else routes
    // through the desktop generation pipeline, which needs a project.
    if (imageModel !== HEADLESS_IMAGE_MODEL && !input.projectId) {
      return ok({
        requires_clarification: true,
        missing: ['projectId'],
        message: `${imageModel} requires projectId (no headless path). Use slates_list_projects / slates_create_project, then re-call with projectId.`,
      })
    }
    // referenceAssetIds are PROJECT assets — the desktop resolves them off
    // disk, so a headless run has nowhere to look them up. Same for
    // background mode: the poller (slates_get_generation_status) reads the
    // desktop's generation records.
    let referenceAssetIds = input.referenceAssetIds ?? []
    if (referenceAssetIds.length > 0 && !input.projectId) {
      return ok({
        requires_clarification: true,
        missing: ['projectId'],
        message:
          'referenceAssetIds are project assets resolved on the desktop — pass the projectId they live in (slates_list_projects to find it).',
      })
    }
    if (input.background && !input.projectId) {
      return ok({
        requires_clarification: true,
        missing: ['projectId'],
        message:
          'background=true routes through the desktop generation pipeline (so slates_get_generation_status can poll it) — pass a projectId, or drop background for a blocking headless run.',
      })
    }
    // Project batches fan out on the desktop. The headless request has one batch cap.
    if (!input.projectId && (input.count ?? 1) > HEADLESS_BATCH_CAP) {
      return ok({
        requires_clarification: true,
        missing: ['projectId'],
        message:
          `count above ${HEADLESS_BATCH_CAP} needs a projectId. The headless path is one request and ${HEADLESS_IMAGE_MODEL} caps it at ${HEADLESS_BATCH_CAP}; with a projectId the desktop fires them as separate generations and the limit is ${MAX_IMAGE_VARIATIONS}.`,
      })
    }
    // Past the model's cap the desktop sends the first ones and leaves the rest out, so the picture
    // would be made without references the caller named: refused here, before any spend.
    const overCap = referenceCapRefusal(imageModel, referenceAssetIds.length + (input.referenceImageUrls?.length ?? 0), imageReferenceCap(imageModel), input.referenceImageUrls?.length ? 'referenceImageUrls' : 'referenceAssetIds')
    if (overCap) return ok(overCap)
    let refEcho = ''
    if (referenceAssetIds.length > 0) {
      await ctx.desktop().requireCapability('image-references', 'reference images on image generation')
    }
    let videoReferenceAssetId = input.videoReferenceAssetId
    if (referenceAssetIds.length > 0 || videoReferenceAssetId !== undefined) {
      const refInputs = referenceAssetIds.map(ref => ({ ref, role: 'reference' }))
      if (videoReferenceAssetId !== undefined) refInputs.push({ ref: videoReferenceAssetId, role: 'video reference' })
      const resolved = await resolveAssetRefs(ctx, input.projectId, refInputs.map(({ ref }) => ref))
      referenceAssetIds = referenceAssetIds.map(ref => resolved.id(ref))
      if (videoReferenceAssetId !== undefined) videoReferenceAssetId = resolved.id(videoReferenceAssetId)
      refEcho = describeResolvedRefs(refInputs, resolved)
    }
    if (input.background) {
      await ctx.desktop().requireCapability('background-generation', 'background generation')
    }
    // New-roster models need a desktop that knows them — an older desktop's
    // allowlist would silently fall back to its Nano Banana path while we quote
    // the new model's price.
    const desktopSeat = input.projectId
      ? await desktopModelId(ctx.desktop(), imageModel, `${imageModel} generation`, undefined, input)
      : { model: imageModel, note: '' }
    const sentModel: string = desktopSeat.model
    if (videoReference && sentModel !== 'nano-banana-3') throw new Error('Video to Image requires Nano Banana 3 on this desktop.')
    if (input.projectId && isImageModelV4(imageModel)) {
      await ctx.desktop().requireCapability('image-models-v4', `${imageModel} generation`)
    }
    // 1.5.8 clamps a project batch to its own 4 and bills 4 against this op's quote for all of them.
    if (input.projectId && (input.count ?? 1) > LEGACY_DESKTOP_IMAGE_BATCH) {
      await ctx.desktop().requireCapability('image-variations', 'more than 4 images per call')
    }
    const videoRung = videoReference ? NB3_RESOLUTIONS.find(rung => rung === resolution) : undefined
    if (videoReference && !videoRung) throw new Error('Invalid Nano Banana 3 resolution.')
    const costKey = videoRung
      ? nb3VideoToImageCostKey(videoRung)
      : imageCostKey(imageModel, resolution, input.quality, input.aspectRatio ?? '1:1', referenceAssetIds.length)
    const price = await priceOf(ctx, costKey, { inProject: !!input.projectId })
    const totalCents = price.credits * (input.count ?? 1)
    // A seat that bills each input picture is held to a ceiling in the desktop's unit (list credits): the quote, or a
    // higher approved figure, which a confirm shows the user first (`toolCeiling`).
    const holdQuote = !!input.projectId && (videoReference || billsEachInputImage(sentModel))
    const listQuote = price.list * (input.count ?? 1)
    const ceiling = toolCeiling(listQuote, holdQuote ? requestedCredits(ctx, input) : undefined)
    // A headless purchase is made under an id minted here and named in every reply, so a call whose answer is lost
    // is repeated with it and returns what it bought (`/proxy/generate` keeps one live job per id).
    const pressId = input.projectId ? undefined : (input.requestId ?? randomUUID())
    const press = pressId ? { requestId: pressId } : {}
    const pressText = pressId ? ` Pass requestId=${pressId} with it.` : ''
    // Confirm gate. Fires above CONFIRM_CREDITS, AND (look-first, mirroring
    // slates_generate_video) whenever reference assets are involved
    // regardless of cost — the LLM must see what it's referencing before
    // committing spend.
    if (asksFirst(ctx, input, totalCents > CONFIRM_CREDITS || referenceAssetIds.length > 0 || !!videoReferenceAssetId || ceiling.raised)) {
      if (referenceAssetIds.length === 0 && !videoReferenceAssetId) {
        return ok({
          requires_confirm: true,
          model: costKey,
          estimated_cents: totalCents,
          estimated_credits: totalCents,
          approvedCredits: ceiling.credits,
          ...press,
          ...(promptWarning ? { prompt_warning: promptWarning } : {}),
          message:
            (promptWarning ? `${promptWarning}\n\n` : '') +
            `Cost: ${fmtCredits(totalCents)}. ${ceiling.sentence}Re-call with confirm=true, approvedCredits=${ceiling.credits} to proceed, or pick a smaller resolution / count.${pressText}`,
        })
      }
      const previews = await previewAssets(
        ctx,
        [
          ...referenceAssetIds.map(id => ({ id, type: 'image' as const, role: 'reference' })),
          ...(videoReferenceAssetId ? [{ id: videoReferenceAssetId, type: 'video' as const, role: 'video reference' }] : []),
        ]
      )
      const refLines = previews.map((p) => `  - ${p.role}: ${p.ref}`).join('\n')
      return {
        text:
          `Pre-flight for ${imageModel} (${costKey}): ` +
          `${fmtCredits(totalCents)}.` +
          `\n\nReference previews attached above:\n${refLines}\n\n` +
          `Review them against your prompt — every reference's role must be labeled in the prompt text. ` +
          `If the references suggest a different composition / style than the current prompt captures, REVISE the prompt before confirming. ` +
          `When you talk to the user about this gen, refer to each reference by its code (e.g. "${previews[0]?.ref ?? 'IMG-A?'}") — they'll see the matching badge in the Slates gallery.` +
          `\n\n${ceiling.sentence}When ready, re-call slates_generate_image with confirm=true, approvedCredits=${ceiling.credits} and the (possibly revised) prompt.${pressText}` +
          (promptWarning ? `\n\n${promptWarning}` : ''),
        images: previews.flatMap((p) => p.images),
        data: {
          requires_confirm: true,
          model: imageModel,
          variant: costKey,
          estimated_cents: totalCents,
          estimated_credits: totalCents,
          approvedCredits: ceiling.credits,
          ...press,
          references: previews.map((p) => ({
            role: p.role,
            ref: p.ref,
            asset_id: p.meta.asset_id,
            code: p.meta.code,
            label: p.meta.label,
            type: p.meta.type,
          })),
        },
      }
    }

    const requested = requestedCredits(ctx, input)
    if (requested != null && listQuote > requested) {
      return toolPriceChanged(`${imageModel} image`, requested, { credits: listQuote, costKey }, pressId)
    }

    // Two paths:
    //   1. projectId given → route through the desktop's normal generation
    //      pipeline. Eric sees the progress card light up, the asset save
    //      lands in the project, the gallery refreshes, and every
    //      renderer-side hook fires identically to a UI-triggered run.
    //   2. no projectId → run headless via the cloud proxy and return
    //      bytes inline only (useful for headless agents that don't have
    //      a desktop attached).
    if (input.projectId) {
      const desktop = ctx.desktop()
      const approved = approvedSpend(ctx, input)
      const startedAt = Date.now()
      const result = await desktop.post<{
        success: boolean
        background?: boolean
        asset?: Record<string, unknown>
        assets?: Array<Record<string, unknown>>
        generationId?: string
        generationIds?: string[]
        /** Of these, the ones paid for and still being fetched. */
        stillArriving?: string[]
        refunded_count?: number
        error?: string
        quoteExceeded?: { credits: number; costKey: string; fingerprint?: string }
      }>('/agent/generation/image', {
        projectId: input.projectId,
        prompt: input.prompt,
        model: sentModel,
        resolution,
        aspectRatio: input.aspectRatio ?? '1:1',
        count: input.count ?? 1,
        ...(isGptImageModel(imageModel) ? { gptQuality: input.quality ?? DEFAULT_GPT_QUALITY } : {}),
        ...(!videoReference && takesBackgroundMode(sentModel) ? { gptBackground: input.backgroundMode } : {}),
        ...(referenceAssetIds.length > 0 ? { referenceAssetIds } : {}),
        ...(videoReferenceAssetId ? { videoReferenceAssetId } : {}),
        // The desktop adds @mention pictures this op cannot see; on a seat that bills
        // each input it runs nothing above what the user was quoted or approved.
        ...(holdQuote ? heldBody(approved.approvedCredits ?? listQuote, approved.quoteFingerprint) : {}),
        ...folderBody(input.folderId),
        background: input.background,
      }).catch((error: unknown) => nameRunning(desktop, 'image', input.count ?? 1, input.projectId, startedAt, error))
      if (result.quoteExceeded) {
        const { credits, costKey: billedKey, fingerprint } = result.quoteExceeded
        return ok({
          requires_confirm: true,
          quote_exceeded: true,
          model: billedKey,
          estimated_cents: credits,
          estimated_credits: credits,
          approvedCredits: credits,
          ...(fingerprint ? { quote_fingerprint: fingerprint } : {}),
          message:
            `Nothing ran. This call bills ${fmtCredits(credits)} (${billedKey}), ` +
            `not the ${fmtCredits(totalCents)} quoted. Tell the user, and once they approve, re-call with confirm=true and approvedCredits=${credits}.`,
        })
      }
      // Partial multi-image failure: the desktop attaches an error message
      // but result.assets still holds the images that DID save. Throwing
      // here would discard real, paid-for assets and invite a full retry
      // that double-spends — surface what landed instead.
      const partialFailure =
        !result.success && Array.isArray(result.assets) && result.assets.length > 0
      const arriving = stillArriving('image', result, price.credits)
      if (arriving) return arriving
      const late = result.stillArriving?.length ?? 0
      if (!result.success && !partialFailure && !result.refunded_count) {
        throw new GenerationFailedError(result.error ?? 'Generation failed')
      }
      const substitution = [seat.note, desktopSeat.note].filter(Boolean).join(' ')
      if (result.background) {
        const ids = result.generationIds ?? (result.generationId ? [result.generationId] : [])
        return backgroundSubmitted(
          `${imageModel} image generation`,
          ids,
          {
            model: imageModel,
            ...(substitution ? { ranOn: sentModel } : {}),
            costKey,
            projectId: input.projectId,
            cost_cents: totalCents,
            cost_credits: totalCents,
          },
          [refEcho, substitution].filter(Boolean).join(' ')
        )
      }
      const assetList: Array<Record<string, unknown>> = result.assets
        ?? (result.asset ? [result.asset] : [])
      const images: Array<{ data: string; mimeType: string }> = []
      for (const asset of assetList) {
        const id = (asset as { id?: string }).id
        if (!id) continue
        try {
          const img = await desktop.get<{
            data: string
            mimeType: string
            bytes: number
          }>('/agent/assets/image', { id })
          images.push({ data: img.data, mimeType: img.mimeType })
        } catch {
          // Vision payload is best-effort; skip if the disk read fails.
        }
      }
      const requestedCount = input.count ?? 1
      const counts = paidUnits(assetList.length, late, result.refunded_count)
      const chargedCents = result.success ? totalCents : price.credits * counts.paid_count
      if (!assetList.length && counts.refunded_count) {
        return ok({ ...counts, cost_credits: 0, status: 'failed', partial: true, error: result.error, generationIds: result.generationIds },
          `No images saved. Refunds confirmed for ${counts.refunded_count} of ${requestedCount}. ${result.error ?? ''}`)
      }
      return {
        text: (images.length > 0 ? `${IMAGE_ATTACHED} ` : '') +
          (promptWarning ? `${promptWarning} ` : '') +
          (partialFailure
          ? `Partial result: ${assetList.length} of ${requestedCount} image(s) saved into project ${input.projectId} ` +
            `for ${fmtCredits(chargedCents)}${chargedCents < totalCents ? `, not the ${fmtCredits(totalCents)} quoted` : ''}. ` +
            (late ? `${late} paid and still downloading. Check slates_get_generation_status for ${result.stillArriving?.join(', ')}. Do not make them again. ` : '') +
            (counts.refunded_count ? `${counts.refunded_count} refunded. ` : '') +
            (result.error ? `${result.error} ` : '') +
            `Prompt: "${truncateText(input.prompt, 60)}${input.prompt.length > 60 ? '...' : ''}"`
          : `Generated ${assetList.length} image(s) into project ${input.projectId} ` +
            `for ${fmtCredits(totalCents)}. ` +
            `Prompt: "${truncateText(input.prompt, 60)}${input.prompt.length > 60 ? '...' : ''}"` +
            (refEcho ? ` ${refEcho}` : '')) +
          (substitution ? ` ${substitution}` : ''),
        images,
        data: {
          model: imageModel,
          ...(substitution ? { ranOn: sentModel } : {}),
          costKey,
          projectId: input.projectId,
          aspectRatio: input.aspectRatio,
          resolution,
          cost_cents: chargedCents,
          cost_credits: chargedCents,
          ...counts,
          ...(late ? { stillArriving: result.stillArriving } : {}),
          // Compact refs only — the full rows (prompt/settings/paths) were a
          // multi-KB leak per generation and everything needed downstream is
          // the id/code/label.
          assets: assetList.map(compactAsset),
          generationIds: result.generationIds ?? (result.generationId ? [result.generationId] : []),
          ...(partialFailure
            ? { partial: true, error: result.error ?? 'unknown error', requested_count: requestedCount, quoted_credits: totalCents }
            : {}),
        },
      }
    }

    // /proxy/generate kicks off a credit-aware job and returns a jobId
    // for fal (async providers). We poll /proxy/jobs/{jobId} until
    // the status is `completed` or `failed`, then fetch each image URL
    // and inline as base64 so the calling LLM sees the pixels.
    // The fal endpoint differs by mode: bare model id for text-to-image,
    // `/edit` when reference image URLs are provided. Sending text-to-image
    // to `/edit` 422s on the missing `image_urls` field.
    const hasReferenceImages =
      !!input.referenceImageUrls && input.referenceImageUrls.length > 0
    const endpoint = hasReferenceImages
      ? 'google/nano-banana-3/edit'
      : 'google/nano-banana-3'
    // The server keeps the job a submit bought under this id, so an answer lost on the way back is asked for by it
    // (below), and a call that still cannot tell hands the id back to be repeated with, never a fresh one.
    const generationId = pressId as string
    const cloud = ctx.cloud()
    type ProxySubmit = { success: boolean; data?: { images?: Array<{ url?: string }> }; jobId?: string; error?: string }
    const stillWanted = () => !ctx.signal?.aborted && (ctx.spend?.approved() ?? true)
    approvedSpend(ctx, input)
    const send = () => cloud.post<ProxySubmit | null>('/proxy/generate', {
      generationId,
      provider: 'fal',
      type: 'image',
      model: costKey,
      endpoint,
      // The body the desktop's `buildFalNanoBananaRequest` (slate src/main/api/fal.ts)
      // sends, field for field; the proxy derives the cost key from it
      // (slates-api src/lib/fal-image-keys.ts).
      params: {
        prompt: input.prompt,
        aspect_ratio: input.aspectRatio ?? '1:1',
        // The proxy derives the billed rung from fal's uppercase enum.
        resolution: resolution.toUpperCase(),
        // Sent, never left to fal's default: a default is a bill nobody chose.
        // `medium` is what the key's thinking allowance prices; the proxy
        // refuses `high`, which no key prices.
        thinking_level: 'medium',
        // The proxy bills this count against the single-image key.
        num_images: input.count ?? 1,
        safety_tolerance: '5',
        output_format: 'png',
        ...(input.backgroundMode ? { background: input.backgroundMode } : {}),
        ...(hasReferenceImages
          ? { image_urls: input.referenceImageUrls }
          : {}),
      },
    }, { signal: ctx.signal, stillWanted })
    const bought = async (): Promise<ProxySubmit | null> => {
      const held = await cloud.get<{ jobId?: string }>(`/proxy/generations/${generationId}`).catch(() => null)
      return held?.jobId ? { success: true, jobId: held.jobId } : null
    }
    const submitted = await whileServerAway(send, stillWanted).catch(async (error: unknown) => {
      // Refused at the first try: this call bought nothing, and the error says why. One that names an earlier call's id
      // may be refused for an image that call bought.
      if (error instanceof SlatesCloudHttpError && error.status < 500) {
        const earlier = input.requestId ? await bought() : null
        if (earlier) return earlier
        throw error
      }
      return { lost: error instanceof Error ? error.message : String(error) }
    })
    // An answer that never arrived, or arrived unreadable, may still have bought the image: ask for it by its id.
    let proxyResult: ProxySubmit
    if (submitted && typeof submitted === 'object' && !('lost' in submitted)) {
      proxyResult = submitted
    } else {
      const held = await bought()
      if (!held) {
        const why = submitted && 'lost' in submitted ? submitted.lost : 'its answer could not be read'
        return ok({
          pending: true,
          requestId: generationId,
          message:
            `Slates cannot tell yet whether this image was bought (${why}). Call slates_generate_image again with the same arguments and requestId=${generationId}: ` +
            'if this call bought it, that returns it and charges nothing again; if not, it buys it once. A call without that requestId buys another image.',
        })
      }
      proxyResult = held
    }
    if (!proxyResult.success) {
      throw new GenerationFailedError(proxyResult.error ?? 'Generation failed')
    }

    let imagesPayload: Array<{ url?: string }> | undefined =
      proxyResult.data?.images
    if (!imagesPayload && proxyResult.jobId) {
      const completed = await pollProxyJob(cloud, proxyResult.jobId, generationId, { signal: ctx.signal })
      imagesPayload = completed.images
    }

    const urls = (imagesPayload ?? [])
      .map((i) => i.url)
      .filter((u): u is string => !!u)
    if (urls.length === 0) {
      throw new GenerationFailedError('Generation completed but returned no image URLs.')
    }
    // The credits are spent by now, so a URL that will not download is
    // reported with its link rather than thrown away or inlined as an error page.
    const images: Array<{ data: string; mimeType: string }> = []
    const notInlined: string[] = []
    for (const url of urls) {
      const img = await inlineResultImage(url)
      if (img) images.push(img)
      else notInlined.push(url)
    }
    return {
      text:
        (images.length > 0 ? `${IMAGE_ATTACHED} ` : '') +
        (promptWarning ? `${promptWarning} ` : '') +
        `Generated ${urls.length} image(s) for ${fmtCredits(totalCents)}. ` +
        (notInlined.length > 0
          ? `${notInlined.length} of them could not be attached here; they are paid for and at data.urls (${notInlined.join(' ')}). Open those links before describing them, and do not generate them again. `
          : '') +
        `Prompt: "${truncateText(input.prompt, 60)}${input.prompt.length > 60 ? '...' : ''}"`,
      images,
      data: {
        urls,
        model: imageModel,
        costKey,
        aspectRatio: input.aspectRatio,
        resolution,
        cost_cents: totalCents,
        cost_credits: totalCents,
      },
    }
  },
}

/** One result URL as an inline image, or null when it does not answer with an image. */
async function inlineResultImage(url: string): Promise<{ data: string; mimeType: string } | null> {
  try {
    const r = await fetch(url)
    const mimeType = r.headers.get('content-type') || 'image/png'
    if (!r.ok || !mimeType.startsWith('image/')) return null
    return { data: Buffer.from(await r.arrayBuffer()).toString('base64'), mimeType }
  } catch {
    return null
  }
}

/** An update takes our server away for up to a minute, so a purchase is sent again for this long, as the app does. */
const SERVER_AWAY_MS = 90_000

const SERVER_AWAY_WAITS_MS = [1000, 3000, 5000]

/** Sends a purchase that carries its own `generationId` until the server answers: it keeps one job per id, so a repeat
 *  never buys twice. An answer of the server's own, and the last failure, go to the caller. A repeat refused (too many a
 *  minute, a key gone) says nothing about the try whose answer was lost, so it is thrown as one that is not known. Nothing is sent again once
 *  `stillWanted` is false: the call was taken back, or the approval to spend was. */
async function whileServerAway<T>(send: () => Promise<T>, stillWanted: () => boolean): Promise<T> {
  const from = Date.now()
  for (let tries = 0, waited = 0; ; tries++) {
    try {
      return await send()
    } catch (error) {
      const answered = error instanceof SlatesCloudHttpError && !error.byGateway
      const wait = SERVER_AWAY_WAITS_MS[Math.min(tries, SERVER_AWAY_WAITS_MS.length - 1)]!
      if (answered && tries > 0) throw new Error(`${error.message}, after a try that got no answer`)
      if (answered || !stillWanted() || Math.max(waited, Date.now() - from) + wait > SERVER_AWAY_MS) throw error
      await new Promise((r) => setTimeout(r, wait))
      waited += wait
      if (!stillWanted()) throw error
    }
  }
}

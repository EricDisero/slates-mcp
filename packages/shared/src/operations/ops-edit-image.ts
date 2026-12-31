import { DEFAULT_GPT_QUALITY, defaultImageResolutionFor, GPT_BACKGROUNDS, GPT_QUALITY_TIERS, IMAGE_RESOLUTIONS, type ImageResolution, MODEL_CAPABILITIES, promptLengthError } from '../prompts/model-capabilities.js'
import { toolModelFor } from '../prompts/model-facts.js'
import { truncateText } from '../truncate-text.js'
import { describeResolvedRefs, formatRef, resolveAssetRefs } from './asset-refs.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { assertImageCapabilities, DEFAULT_IMAGE_MODEL, defaultImageSeatFor, desktopModelId, droppedImageParams, type GptBackgroundId, type GptQualityId, IMAGE_ASPECT_RATIOS, IMAGE_MODELS, imageCostKey, type ImageModelId, imageReferenceCap, isGptImageModel, isImageModelV4, referenceCapRefusal, refuseDropped, takesBackgroundMode } from './image-keys.js'
import { approvedCreditsField, approvedSpend, asksFirst, ASSET_UUID_ONLY, BACKGROUND_DESCRIBE, BACKGROUND_HANDOVER, backgroundSubmitted, CONFIRM_GATE_SENTENCE, CONFIRM_PARAM, fmtCredits, GenerationFailedError, nameRunning, ok, type Operation, paidUnits, requestedCredits, requireGuideRead, stillArriving, toolPriceChanged, zEnum } from './op-contract.js'
import { priceOf } from './price.js'
import { z } from 'zod/v3'

// Cheap metadata-only lookup used by the mechanical-op confirm gates
// (motion_transfer, lip_sync). Returns the user-facing reference string
// without pulling any pixels — purely so the agent can announce the
// chosen assets to the user in shared vocabulary.
async function lookupAssetRef(
  desktop: { get<T>(path: string, params?: Record<string, string | number | boolean | null | undefined>): Promise<T> },
  id: string
): Promise<string> {
  try {
    const r = await desktop.get<{ code: string | null; label: string | null }>('/agent/assets/path', { id })
    return formatRef({ asset_id: id, code: r.code ?? null, label: r.label ?? null })
  } catch {
    return id
  }
}

// ── Edit image ──────────────────────────────────────────────────

/** References an edit carries beside the source, which is image 1 of the same request. */
const editReferenceCap = (model: string): number => Math.max(0, imageReferenceCap(model) - 1)

/** The models a 1.5.8 desktop sends edit references on, frozen with that build: on every other model it drops them and bills the edit in full. */
const LEGACY_EDIT_REFERENCE_MODELS: readonly string[] = ['nano-banana-2', 'nano-banana-2-lite', 'nano-banana-pro']

 // 1.5.8's ids, retired since

export const editImage: Operation<{
  projectId: string
  sourceAssetId: string
  prompt: string
  editModel?: ImageModelId
  referenceAssetIds?: string[]
  maskImageAssetId?: string
  resolution?: ImageResolution
  quality?: GptQualityId
  backgroundMode?: GptBackgroundId
  aspectRatio?: string
  confirm?: boolean
  approvedCredits?: number
  background?: boolean
}> = {
  id: 'slates_edit_image',
  billable: true,
  description:
    'Edit a picture or photo from a text instruction, such as removing a person, changing the background or making a jacket red. The result is a NEW asset (prompt prefixed \'[Edit]\'); the source is untouched. Default model ' + toolModelFor('image-edit') + ' (the image-edit tool seat, the model the app\'s Edit box opens on). Every model also takes referenceAssetIds, up to its reference cap less one: the source is image 1 of the request, and more than that is refused. Use slates-edit-and-iterate for missing edit craft; reuse current guidance already in context. ' +
    CONFIRM_GATE_SENTENCE,
  input: z.object({
    projectId: z.string().uuid(),
    sourceAssetId: z.string().uuid().describe('Image asset to edit. Must exist in the project. ' + ASSET_UUID_ONLY),
    prompt: z.string().min(1).describe('The change, not the whole image. @name and #look words attach nothing here: pass those pictures in referenceAssetIds.'),
    editModel: zEnum(IMAGE_MODELS).optional(),
    referenceAssetIds: z.array(z.string().uuid().describe(ASSET_UUID_ONLY)).max(Math.max(...IMAGE_MODELS.map(editReferenceCap))).optional().describe(`Images beside the source, which is image 1. Each model's own cap: ${IMAGE_MODELS.map((m) => `${m} ${editReferenceCap(m)}`).join(', ')}.`),
    maskImageAssetId: z.string().min(1).optional().describe("Nano Banana 3 white-on-black mask. The result keeps the source's size, whatever resolution says."),
    resolution: z.enum(IMAGE_RESOLUTIONS).optional().describe(`Omit for the model default. Sizes: ${IMAGE_MODELS.map((m) => `${m} ${(MODEL_CAPABILITIES[m]?.imageResolutions ?? []).join('/')}`).join(', ')}.`),
    quality: z.enum(GPT_QUALITY_TIERS).optional().describe(`GPT Image tier; default ${DEFAULT_GPT_QUALITY}.`),
    backgroundMode: z.enum(GPT_BACKGROUNDS).optional().describe('Nano Banana 3, GPT Image, Seedream 5.5. transparent = PNG with alpha.'),
    aspectRatio: zEnum(IMAGE_ASPECT_RATIOS).optional().describe("Omit to keep the source picture's shape: the edit runs at the nearest ratio the model takes, and the reply names it. Each model's ratios: slates_generate_image's aspectRatio. A price dimension on GPT Image."),
    confirm: z.boolean().optional().describe(CONFIRM_PARAM),
    approvedCredits: approvedCreditsField,
    background: z.boolean().optional().describe(BACKGROUND_DESCRIBE),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('edit-image', 'image editing')
    if (input.background) {
      await desktop.requireCapability('background-generation', 'background generation')
    }
    // The image-edit tool's seat (TOOL_SEAT), the model the app's own Edit uses;
    // on a desktop that predates Seedream 5.5, the seat it knows (defaultImageSeatFor).
    const requestedModel = input.editModel ?? (input.maskImageAssetId !== undefined ? 'nano-banana-3' : undefined)
    const seat = requestedModel
      ? await defaultImageSeatFor(() => desktop, requestedModel, `${requestedModel} editing`)
      : toolModelFor('image-edit') === DEFAULT_IMAGE_MODEL
        ? await defaultImageSeatFor(() => desktop, undefined, 'image editing')
        : { model: toolModelFor('image-edit') as ImageModelId, note: '' }
    const editModel = seat.model
    if (input.maskImageAssetId !== undefined) {
      if (editModel !== 'nano-banana-3') throw new Error('Mask editing requires Nano Banana 3.')
      await desktop.requireCapability('nb3-studio-v1', 'Nano Banana 3 mask editing')
    }
    const lengthError = promptLengthError(editModel, input.prompt)
    if (lengthError) throw new Error(lengthError)
    const resolution = input.resolution ?? defaultImageResolutionFor(editModel)
    // The same gates as slates_generate_image, from the same functions.
    const refusal = droppedImageParams(editModel, input) ??
      assertImageCapabilities({ model: editModel, aspectRatio: input.aspectRatio, resolution })
    if (refusal) return ok(refusal)
    requireGuideRead(ctx, editModel)
    const desktopSeat = await desktopModelId(desktop, editModel, `${editModel} editing`, undefined, { resolution, backgroundMode: input.backgroundMode })
    const sentModel: string = desktopSeat.model
    if (input.maskImageAssetId !== undefined && sentModel !== 'nano-banana-3') throw new Error('Mask editing requires Nano Banana 3 on this desktop.')
    if (isImageModelV4(editModel)) {
      await desktop.requireCapability('image-models-v4', `${editModel} editing`)
    }
    if (input.referenceAssetIds?.length && !LEGACY_EDIT_REFERENCE_MODELS.includes(editModel)) {
      await desktop.requireCapability('edit-references-all-models', `references on a ${editModel} edit`)
    }
    // Past the model's cap the desktop sends the first ones and leaves the rest out: refused, never trimmed.
    const overCap = referenceCapRefusal(editModel, input.referenceAssetIds?.length ?? 0, editReferenceCap(editModel), 'referenceAssetIds', 'references beside the source')
    if (overCap) return ok(overCap)
    const maskRefs = await resolveAssetRefs(ctx, input.projectId, input.maskImageAssetId !== undefined ? [input.maskImageAssetId] : [])
    const maskEcho = input.maskImageAssetId ? describeResolvedRefs([{ ref: input.maskImageAssetId, role: 'mask' }], maskRefs) : ''
    const request = {
      projectId: input.projectId,
      sourceAssetId: input.sourceAssetId,
      editModel: sentModel,
      referenceAssetIds: input.referenceAssetIds,
      ...(input.maskImageAssetId !== undefined ? { maskImageAssetId: maskRefs.id(input.maskImageAssetId) } : {}),
      resolution,
      ...(isGptImageModel(editModel) ? { gptQuality: input.quality ?? DEFAULT_GPT_QUALITY } : {}),
      aspectRatio: input.aspectRatio,
    }
    // The desktop prices the edit off the source picture: a ratio left out follows the picture's own
    // shape, and on GPT Image the ratio is part of the key, so only the desktop knows which key bills.
    // A desktop before 'edit-image-quote' prices a missing ratio at the 16:9 key, as this op did.
    const quote = await desktop.hasCapability('edit-image-quote')
      ? await desktop.post<{ costKey: string; credits: number; aspectRatio?: string; resolution?: ImageResolution }>('/agent/generation/edit-image-quote', { request })
      : null
    const aspectRatio = quote?.aspectRatio ?? input.aspectRatio
    // A masked edit runs at the source's own size, which the desktop measures and an older one never names.
    const ranAt = (input.maskImageAssetId !== undefined && quote?.resolution) || resolution
    const sizeNote = ranAt === resolution ? '' : `A masked edit keeps the picture's own size, so this runs at ${ranAt.toUpperCase()}, not ${resolution.toUpperCase()}.`
    // The older desktop's key. Nano Banana and GPT Image edits charge the same key as gen; FLUX routes
    // to a dedicated edit endpoint priced under an '-edit' key; Seedream 5.5 bills every input image,
    // the source included. Mirrors `editCreditKey` in the desktop's src/shared/imageEdit.ts.
    const legacyKey = (): string =>
      editModel === 'flux-3'
        ? `${imageCostKey(editModel, resolution)}-edit`
        : imageCostKey(editModel, resolution, input.quality, input.aspectRatio, 1 + (input.referenceAssetIds?.length ?? 0))
    const costKey = quote?.costKey ?? legacyKey()
    const { credits: totalCents, list: listQuote } = await priceOf(ctx, costKey, { inProject: true, quoted: quote?.credits })
    const requested = requestedCredits(ctx, input)
    if (requested != null && listQuote > requested) return toolPriceChanged(`${editModel} edit`, requested, { credits: listQuote, costKey })

    if (asksFirst(ctx, input, totalCents > CONFIRM_CREDITS)) {
      const sourceRef = await lookupAssetRef(desktop, input.sourceAssetId)
      return ok({
        requires_confirm: true,
        variant: costKey,
        estimated_cents: totalCents,
        estimated_credits: totalCents,
        approvedCredits: listQuote,
        source_ref: sourceRef,
        message:
          `Cost: ${fmtCredits(totalCents)} to edit ${sourceRef} with ${editModel} (${costKey})` +
          (aspectRatio && !input.aspectRatio ? `, at ${aspectRatio}, the ratio nearest the picture's shape. ` : '. ') +
          (sizeNote ? `${sizeNote} ` : '') +
          `Re-call with confirm=true, approvedCredits=${listQuote} after the user explicitly OKs the spend. ` +
          `When discussing with the user, refer to the source by its code (matches the gallery badge).`,
      })
    }

    approvedSpend(ctx)
    const startedAt = Date.now()
    const result = await desktop.post<{
      success: boolean
      background?: boolean
      asset?: Record<string, unknown>
      generationId?: string
      generationIds?: string[]
      error?: string
      /** References past the model's cap that the desktop left out, in words. */
      note?: string
    }>('/agent/generation/edit-image', {
      ...request,
      // The ratio the quote named, so the run bills the key that was confirmed.
      aspectRatio,
      prompt: input.prompt,
      ...(takesBackgroundMode(sentModel) ? { gptBackground: input.backgroundMode } : {}),
      background: input.background,
    }).catch((error: unknown) => nameRunning(desktop, 'image', 1, input.projectId, startedAt, error))
    const arriving = stillArriving('image edit', result, totalCents)
    if (arriving) return arriving
    if (!result.success) throw new GenerationFailedError(result.error ?? 'Image edit failed')
    const substitution = [seat.note, desktopSeat.note].filter(Boolean).join(' ')
    if (result.background) {
      const ids = result.generationIds ?? (result.generationId ? [result.generationId] : [])
      return backgroundSubmitted(`${editModel} image edit`, ids, {
        editModel,
        variant: costKey,
        projectId: input.projectId,
        sourceAssetId: input.sourceAssetId,
        cost_cents: totalCents,
        cost_credits: totalCents,
        ...(result.note ? { note: result.note } : {}),
        ...(substitution ? { ranOn: sentModel } : {}),
      }, [result.note ? `${result.note}.` : '', substitution, sizeNote, maskEcho].filter(Boolean).join(' ') || undefined)
    }

    // Inline the edited result so the LLM sees whether the surgery landed —
    // same best-effort pattern as slates_generate_image.
    const images: Array<{ data: string; mimeType: string }> = []
    const newAssetId = (result.asset as { id?: string } | undefined)?.id
    if (newAssetId) {
      try {
        const img = await desktop.get<{ data: string; mimeType: string; bytes: number }>(
          '/agent/assets/image',
          { id: newAssetId }
        )
        images.push({ data: img.data, mimeType: img.mimeType })
      } catch {
        // Vision payload is best-effort; skip if the disk read fails.
      }
    }
    return {
      text:
        `Edited image saved as a new asset in project ${input.projectId} ` +
        `for ${fmtCredits(totalCents)} via ${editModel}. ` +
        `Edit: "${truncateText(input.prompt, 60)}${input.prompt.length > 60 ? '...' : ''}"` +
        (result.note ? ` ${result.note}.` : '') +
        (substitution ? ` ${substitution}` : '') +
        (sizeNote ? ` ${sizeNote}` : '') +
        (maskEcho ? ` ${maskEcho}` : ''),
      images,
      data: {
        editModel,
        ...(substitution ? { ranOn: sentModel } : {}),
        variant: costKey,
        projectId: input.projectId,
        sourceAssetId: input.sourceAssetId,
        resolution: ranAt,
        ...(aspectRatio ? { aspectRatio } : {}),
        cost_cents: totalCents,
        cost_credits: totalCents,
        asset: result.asset,
        generationId: result.generationId,
        ...paidUnits(1),
        ...(result.note ? { note: result.note } : {}),
      },
    }
  },
}

/**
 * The picture viewer's EXTRACT (its Cells tab): a 2x2 or 3x3 grid picture, cells cropped out and re-rendered
 * at full resolution, each as its own new picture. BILLABLE, and priced by the DESKTOP: its quote is the
 * `imageCost` the viewer's Extract button prints, for this seat, rung and cell count, so the price an agent
 * is shown cannot differ from the button's. The confirm gate is every billable op's: above CONFIRM_CREDITS
 * with no `confirm`, the op answers with the price and the exact prompt, and spends nothing.
 */

/** The seats the viewer's Cells box offers. Mirrors slate's `GRID_EXTRACT_MODELS` (`shared/prompts/storyboard-grids.ts`), which this package cannot import. */
const GRID_EXTRACT_SEATS = ['nano-banana-3', 'flux-3', 'seedream-5-5'] as const

interface ExtractQuote {
  gridCode: string | null
  cells: string[]
  model: string
  modelLabel: string
  resolution: string
  aspectRatio: string
  credits: number
  creditsPerCell: number
  referencesSent: number
  prompt: string
  notes: string[]
}

export const extractGridCells: Operation<{
  projectId: string
  assetId: string
  cells: string[]
  model?: (typeof GRID_EXTRACT_SEATS)[number]
  resolution?: ImageResolution
  aspectRatio?: string
  prompt?: string
  referenceAssetIds?: string[]
  confirm?: boolean
  approvedCredits?: number
  background?: boolean
}> = {
  id: 'slates_extract_grid_cells',
  billable: true,
  description:
    "Pull cells out of a 2x2 or 3x3 grid picture, as the picture viewer's Cells tab does: each named cell is cropped and re-rendered at full resolution as its own NEW picture (the grid is untouched). Name cells as they read on screen, row number then column letter: 1A top-left, 2C second row third column. Default seat " +
    toolModelFor('grid-extract') +
    " (the grid-extract tool seat, what the viewer opens on); resolution and aspect ratio default as the viewer does (the seat's own rung, the ratio nearest the grid's shape). prompt adds words to every cell; on the default seat @name and #look in it attach their pictures, and referenceAssetIds adds pictures, as in the viewer. " +
    CONFIRM_GATE_SENTENCE +
    " The confirm answer carries the price the viewer's Extract button prints and the exact prompt that will be sent.",
  input: z.object({
    projectId: z.string().uuid(),
    assetId: z.string().min(1).describe('The grid picture — UUID or badge code. Must be a 2x2 or 3x3 grid.'),
    cells: z.array(z.string().regex(/^[1-3][A-Ca-c]$/, 'a cell is its row number then column letter, e.g. 1A')).min(1).max(9).describe('Cells to extract, e.g. ["1A","2C"].'),
    model: zEnum(GRID_EXTRACT_SEATS).optional(),
    resolution: z.enum(IMAGE_RESOLUTIONS).optional().describe("Default and ceiling are the seat's own, as in the viewer."),
    aspectRatio: z.string().optional().describe("Output aspect ratio, one the seat offers. Default: the ratio nearest the grid's own shape."),
    prompt: z.string().max(2500).optional().describe('Words for every cell (what the shot is). On the default seat @name and #look attach their pictures; the crop is image 1.'),
    referenceAssetIds: z.array(z.string()).max(13).optional().describe('Pictures added beside the crop (default seat only), UUIDs or badge codes.'),
    confirm: z.boolean().optional().describe(CONFIRM_PARAM),
    approvedCredits: approvedCreditsField,
    background: z.boolean().optional().describe(BACKGROUND_DESCRIBE),
  }),
  async run(input, ctx) {
    requireGuideRead(ctx, input.model ?? toolModelFor('grid-extract'))
    const desktop = ctx.desktop()
    await desktop.requireCapability('grid-extract', 'extracting grid cells')
    const seat = await desktopModelId(desktop, input.model, 'Nano Banana 3 grid extraction', undefined, input)
    if (!input.model && input.resolution === '8k') {
      await desktop.requireCapability('image-models-v7', '8K grid extraction')
    }
    if (input.background) await desktop.requireCapability('background-generation', 'background generation')
    const refs = await resolveAssetRefs(ctx, input.projectId, [input.assetId, ...(input.referenceAssetIds ?? [])])
    const grid = refs.row(input.assetId)
    const request = {
      projectId: input.projectId,
      assetId: grid.id,
      cells: input.cells.map((c) => c.toUpperCase()),
      model: seat.model,
      resolution: input.resolution,
      aspectRatio: input.aspectRatio,
      prompt: input.prompt,
      referenceAssetIds: input.referenceAssetIds?.map((r) => refs.id(r)),
    }
    // The desktop prices it: the viewer's own `imageCost`, for this seat, rung and cell count. The desktop also
    // refuses what the viewer would (not a grid, a cell the grid lacks, a seat it does not offer) before any spend.
    const quote = await desktop.quote<ExtractQuote>('/agent/generation/extract-quote', 'request', request)
    // The desktop notes the pictures a seat leaves out: refused here, since a run that asks no price would bill without them.
    const notes = quote.notes.map((note) => `${note.replace(/\.$/, '')}.`).join(' ')
    const dropped = refuseDropped([{ param: 'referenceAssetIds', set: !!input.referenceAssetIds?.length, consumed: !notes, why: notes }])
    if (dropped) return ok(dropped)
    const gridName = grid.code ?? grid.id
    const requested = requestedCredits(ctx, input)
    if (requested != null && quote.credits > requested) return toolPriceChanged('extraction', requested, { credits: quote.credits })
    if (asksFirst(ctx, input, quote.credits > CONFIRM_CREDITS)) {
      return ok({
        requires_confirm: true,
        estimated_credits: quote.credits,
        estimated_cents: quote.credits,
        approvedCredits: quote.credits,
        cells: quote.cells,
        model: quote.model,
        resolution: quote.resolution,
        aspectRatio: quote.aspectRatio,
        credits_per_cell: quote.creditsPerCell,
        prompt_sent: quote.prompt,
        ...(quote.notes.length ? { notes: quote.notes } : {}),
        message:
          `Cost: ${fmtCredits(quote.credits)} to extract ${quote.cells.length} cell${quote.cells.length === 1 ? '' : 's'} (${quote.cells.join(', ')}) of ${gridName} with ${quote.modelLabel} at ${quote.resolution}, ${fmtCredits(quote.creditsPerCell)} each. ` +
          (notes ? `${notes} ` : '') +
          `Re-call with confirm=true, approvedCredits=${quote.credits} after the user explicitly OKs the spend. When discussing with the user, refer to the grid by its code (matches the gallery badge).`,
      })
    }
    approvedSpend(ctx)
    const startedAt = Date.now()
    const result = await desktop.post<{
      success?: boolean
      background?: boolean
      assets?: Array<Record<string, unknown>>
      generationIds?: string[]
      stillArriving?: string[]
      refunded_count?: number
      results?: Array<{ cell: string; generationId: string; status: 'completed' | 'processing' | 'failed'; asset?: Record<string, unknown>; reason?: string }>
      cells: string[]
      error?: string
    }>('/agent/generation/extract-cells', { ...request, background: input.background })
      .catch((error: unknown) => nameRunning(desktop, 'image', quote.cells.length, input.projectId, startedAt, error))
    if (result.background) {
      return backgroundSubmitted(`extraction of ${quote.cells.join(', ')} from ${gridName}`, result.generationIds ?? [], {
        projectId: input.projectId,
        gridAssetId: grid.id,
        cells: quote.cells,
        results: result.results,
        model: quote.model,
        cost_credits: quote.credits,
        ...(notes ? { notes: quote.notes } : {}),
      })
    }
    const arriving = stillArriving('extraction', result, quote.creditsPerCell)
    const results = result.results
    if (!results && arriving) return arriving
    if (!results && !result.assets?.length) throw new GenerationFailedError(result.error ?? 'Extraction failed')
    const saved = results?.filter(r => r.status === 'completed' && r.asset)
    const assets = saved?.map(r => r.asset!) ?? result.assets ?? []
    // Older desktops omit the pairing. Only a complete set is safe to label by position.
    const cells = saved?.map(r => r.cell) ?? (assets.length === quote.cells.length ? quote.cells : [])
    const late = results?.filter(r => r.status === 'processing').map(r => r.generationId) ?? result.stillArriving ?? []
    const counts = paidUnits(assets.length, late.length, result.refunded_count)
    const spent = quote.creditsPerCell * counts.paid_count
    const codes = assets.map((a, i) => `${cells[i] ? cells[i] + ': ' : ''}${a.code ?? a.id}`).join(', ')
    const failed = results?.filter(r => r.status === 'failed').map(r => `${r.cell}: ${r.reason}`).join('. ')
    const pending = results?.filter(r => r.status === 'processing').map(r => `${r.cell}: ${r.generationId}`).join(', ') ?? late.join(', ')
    return {
      text:
        `Saved ${assets.length} of ${quote.cells.length} cells from ${gridName}${codes ? ' (' + codes + ')' : ''}. ${fmtCredits(spent)}. ` +
        (failed ? `Failed: ${failed}. ` : '') +
        (pending ? `Paid and still downloading: ${pending}. Check slates_get_generation_status. Do not make them again. ` : '') +
        (counts.refunded_count ? `${counts.refunded_count} refunded. ` : '') +
        (notes ? `${notes} ` : '') +
        (assets.length ? BACKGROUND_HANDOVER : ''),
      data: {
        projectId: input.projectId,
        gridAssetId: grid.id,
        cells, results, ...counts,
        ...(result.success === false ? { partial: true } : {}),
        ...(late.length ? { stillArriving: late, ...(!assets.length && { status: 'processing' }) } : {}),
        model: quote.model,
        resolution: quote.resolution,
        aspectRatio: quote.aspectRatio,
        cost_credits: spent,
        assets,
        generationIds: !assets.length && late.length ? late : result.generationIds,
      },
    }
  },
}

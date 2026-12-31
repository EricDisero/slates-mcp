import { DesktopUnreachableError } from '../auth.js'
import { DesktopTimeoutError } from '../clients/desktop.js'
import { describeCraftCard } from '../prompts/craft-cards.js'
import { draftFinishResolutionsFor, previsModelIssue } from '../prompts/model-capabilities.js'
import { brainSkills } from '../skills/my-brain.js'
import { assetModelOf, AssetRefs, describesRecurringShotSubject, fetchProjectLibraryRefs, findUnusedLibraryRefs, hasAnchoredImageMention, isBlockingVideoRef, resolveAssetRefs } from './asset-refs.js'
import { sheetAdvisory, type SheetAdvisory } from './film-craft.js'
import { resolveGuideTopic } from './guide-topics.js'
import { desktopDraft, IMAGE_MODELS, type ImageModelId, needsSeedance26Desktop } from './image-keys.js'
import { approvedSpend, BACKGROUND_DESCRIBE, backgroundSubmitted, CONFIRM_PARAM, fmtCredits, GenerationFailedError, hasGuide, ok, type Operation, OperationCancelledError, orderPlaced, recordGenerationRejection, requireGuideRead } from './op-contract.js'
import { type DesktopShotQuote, type ShotDetail, shotReader } from './shot-helpers.js'
import { DEFAULT_VIDEO_MODEL, VIDEO_MODELS } from './video-keys.js'
import { refuseVoiceInSlowedPlace } from './voice-speed.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v3'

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
    "Ask again about a Shot's take that was sent and may be paid for but that Slates cannot reach, or let go of it so the Shot can be made again. First use check. If it still answers unreached, tell the user which Shot it is and that it may be paid for twice, and wait for their yes. Never use make-anyway without the user's own yes to these very takes: it can pay twice for the Shot. It generates nothing: the Shot needs a new quote and a new yes after it, and it refuses, changing nothing, when one of the takes has news.",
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

import { NoSlatesAccountError, SlatesAccount } from '../clients/account.js'
import { type CreditsBalance, type ModelRegistryResponse, SlatesCloudHttpError } from '../clients/cloud.js'
import { SlatesDesktopClient } from '../clients/desktop.js'
import { bannedTokenWarning, describeBannedTokens, describeBannedTokensForSkill } from '../prompts/banned-tokens.js'
import { describeCraftCard } from '../prompts/craft-cards.js'
import { MAX_IMAGE_VARIATIONS } from '../prompts/generation-policy.js'
import { type AspectRatio, DEFAULT_GPT_QUALITY, GPT_BACKGROUNDS, GPT_QUALITY_TIERS, type GptBackground, IMAGE_RESOLUTIONS, type ImageResolution, MODEL_CAPABILITIES, NB3_RESOLUTIONS, RETIRED_MODELS, type VideoResolution, checkVideoResolution, defaultImageResolutionFor, defaultVideoResolutionFor, describeAspectRatios, describeReferenceImageCaps, nb3VideoToImageCostKey, promptLengthError, retiredModelOfKey } from '../prompts/model-capabilities.js'
import { defaultModelFor, describeRouting, toolModelFor } from '../prompts/model-facts.js'
import { hasReferenceMention } from '../prompts/reference-composer.js'
import { brainSkills } from '../skills/my-brain.js'
import { truncateText } from '../truncate-text.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { SHEET_ADVISORY_PARAM, sheetAdvisory, sheetAdvisoryAnswer } from './film-craft.js'
import { creditCost, listCredits, priceOf } from './price.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v3'
import { ASSET_UUID_ONLY, AUDIO_MODELS, type AudioModel, BACKGROUND_DESCRIBE, BACKGROUND_HANDOVER, BATCH_DESCRIBE, CONFIRM_GATE_SENTENCE, CONFIRM_PARAM, type Clarification, EDIT_VIDEO_MODELS, ELEVEN_SFX_MAX_SECONDS, ELEVEN_SFX_MIN_SECONDS, FOLDER_DESCRIBE, GenerationFailedError, type GptQualityId, IMAGE_ASPECT_RATIOS, IMAGE_ATTACHED, IMAGE_MODELS, type ImageModelId, KEYS_ACCOUNT, MINIMAX_FREE_REF_IMAGES_BY_MODEL, type Operation, OperationCancelledError, SEED_AUDIO_MAX_SECONDS, SEED_AUDIO_MIN_SECONDS, TTS_BUCKET_CHARS, TTS_MAX_CHARACTERS, VIDEO_MODELS, VIDEO_RESOLUTIONS, approvedCreditsField, approvedSpend, asksFirst, assertBatch, assertImageCapabilities, assertVideoCapabilities, audioCostKey, backgroundSubmitted, billsEachInputImage, compactAsset, confirmGateSentence, describeResolvedRefs, desktopModelId, draftResolution, editClipBounds, fmtCredits, folderBody, formatRef, gptKeyTier, gptQualityWhy, hasGuide, hasKey, heldBody, imageBackgroundWhy, imageCostKey, imageReferenceCap, isGptImageModel, isTtsModel, keysAccount, loadDynamicPrice, nameRunning, ok, omniFlashEditCostKey, paidUnits, parseMuseVideo2CostKey, payingAccounts, previewAssets, promptingSkillFor, referenceCapRefusal, referenceSecondsRefusal, referenceVideoClips, refuseDropped, replyIdField, requestedCredits, requireGuideRead, resolveAssetRefs, resolveGuideTopic, resolveVideoModel, seedanceEditCostKey, seedanceFaceRoute, stillArriving, takesBackgroundMode, toolCeiling, toolPriceChanged, ttsMaxCharactersFor, videoCostKey, zEnum } from './ops-core.js'

export const getMe: Operation<Record<string, never>> = {
  id: 'slates_get_me',
  description: 'Identity, license tier, and credit balance for the connected Slates account: the one signed in to the app, which pays for work in a project. `account_note` says when it is the cloud key\'s instead. `headless_account` appears only when this computer\'s cloud key is another account\'s, which pays for calls without a project.',
  input: z.object({}).strict(),
  async run(_input, ctx) {
    const account = new SlatesAccount(ctx)
    const { me, headless } = await payingAccounts(ctx, account)
    return ok({ ...me, ...keysAccount(account), ...(headless ? { headless_account: { email: headless.email, tier: headless.tier, credit_balance: headless.credit_balance ?? headless.credit_balance_cents ?? 0 } } : {}) })
  },
}


export const getCreditBalance: Operation<Record<string, never>> = {
  id: 'slates_get_credit_balance',
  description: 'Current credit balance only (credits never expire); slates_get_me also returns identity and license tier. Read it to answer a balance question or to check there is enough for a quoted total.',
  input: z.object({}).strict(),
  async run(_input, ctx) {
    const account = new SlatesAccount(ctx)
    const [r, headless] = await Promise.all([
      account.get<CreditsBalance>('/api/agent/credits/balance'),
      hasKey(ctx) ? payingAccounts(ctx).then((accounts) => accounts.headless, () => undefined) : undefined,
    ])
    const credits = r.credit_balance ?? r.credit_balance_cents ?? 0
    const other = headless ? headless.credit_balance ?? headless.credit_balance_cents ?? 0 : undefined
    return ok(
      { success: r.success, credit_balance: credits, ...keysAccount(account), ...(headless ? { headless_account: { email: headless.email, credit_balance: other } } : {}) },
      `Balance: ${fmtCredits(credits)}.` + (account.answeredByKey ? ` ${KEYS_ACCOUNT}.` : '') + (headless ? ` That is the account signed in to the Slates app, which pays for work in a project. A call without a project is paid by this computer's cloud key, ${headless.email}: ${fmtCredits(other ?? 0)}.` : ''),
    )
  },
}


export const listAvailableModels: Operation<{ filter?: string }> = {
  id: 'slates_list_available_models',
  description: 'Registry of generation model cost keys with per-call credit cost, as a compact "key credits" table. Optional `filter` substring (e.g. "kling" or "nano-banana") keeps the result small — prefer it. For a single known model, slates_estimate_generation_cost is cheaper still.',
  input: z.object({
    filter: z.string().optional().describe('Substring match on the model key, e.g. "kling-v4.5" or "seedance"'),
  }),
  async run(input, ctx) {
    const r = await new SlatesAccount(ctx).get<ModelRegistryResponse>('/api/agent/models')
    // The server keeps a retired seat's keys for older desktops; an agent is never offered them.
    let models = r.models.filter((m) => !retiredModelOfKey(m.model))
    if (input.filter) {
      const q = input.filter.toLowerCase()
      models = models.filter((m) => m.model.toLowerCase().includes(q))
    }
    // Compact text table — "key credits" lines are ~5x denser than the raw
    // JSON registry (the full pretty-printed dump was an ~8k-token leak).
    const table = models.map((m) => `${m.model} ${creditCost(m)}`).join('\n')
    const text =
      `${models.length} COST keys (credits per generation)${input.filter ? ` matching "${input.filter}"` : ''}. ` +
      `NOTE: these are billing keys for cost lookup ONLY — the \`model\` param on the generate ops takes a BASE id. ` +
      // Derived from the SSOT arrays, not restated: a hand-written list here
      // drifts the moment a model lands (it already omitted omni-flash).
      `slates_generate_video: ${VIDEO_MODELS.join(' | ')} (duration/videoResolution as separate params). ` +
      `slates_generate_audio: ${AUDIO_MODELS.join(' | ')} (durationSeconds as a separate param):\n` +
      table
    // The whole text rides in `data` too: the MCP server mirrors `data` as structuredContent, and a host that
    // shows only structuredContent (Claude Code) otherwise hands the model `{count}` and no prices (2026-10-18).
    return { text, data: { count: models.length, text } }
  },
}


/** A quote waits this long for the desktop's look check, then goes out without it. */
const LOOK_CHECK_WAIT_MS = 3_000


/** What `ask` answers, or undefined when it fails or takes longer than `ms`: for an extra an answer must never depend on. */
async function answerWithin<T>(ms: number, ask: () => Promise<T | undefined>): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms) })
  try {
    return await Promise.race([ask(), late])
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}


export const estimateGenerationCost: Operation<{
  model: string
  prompt?: string
  quantity?: number
  duration?: number
  /** TTS models (`seed-tts-3` | `inworld-tts-2`) only — the character count of the text, which is what they
   *  bill on. Those surfaces have no duration dimension at all. */
  characters?: number
  /** `seed-tts-3` only — quote a cloned voice take: `'activate'` includes the one-time setup charge on a clip's first synthesis; `'reuse'` prices repeat takes (speech only). */
  voiceClone?: 'activate' | 'reuse'
  /** The FULL union — the runtime Zod enum is generated from MODEL_CAPABILITIES
   *  and `assertVideoCapabilities` is the per-model narrowing authority. */
  videoResolution?: VideoResolution
  resolution?: ImageResolution
  quality?: GptQualityId
  aspectRatio?: string
  sound?: boolean
  seedanceDraft?: boolean
  batch?: boolean
  seedanceFace?: boolean
  seedanceRealFace?: boolean
  referenceImages?: number
  videoReferenceSecondsEach?: number[]
  videoRefSeconds?: number
  audioRefSeconds?: number
  lit?: boolean
  includeGuide?: boolean
}> = {
  id: 'slates_estimate_generation_cost',
  description:
    'Quote credits before generating. For saved Shots, boards and scenes use slates_get_board_quote. Pass a model id and settings; only the Muse Video 2 edit and continue seats need an exact cost key. Show the total and wait for approval. Returns the model card and requires_confirm above the threshold. Pass prompt and the answer also names one thing that would make the result look AI-made, with its fix; offer it once with the price.',
  input: z.object({
    model: z.string().describe('Generation model id (e.g. "seedance-2") or exact cost key (e.g. "seedance-2-1080p-8s").'),
    prompt: z.string().optional().describe('The words you would send: checks their length and their look before you quote.'),
    lit: z.boolean().optional().describe('Pass true when a start frame, a reference clip, a location or a look already sets the light.'),
    quantity: z.number().int().min(1).max(10).optional().describe('Number of generations (default 1)'),
    // Video windows and resolutions GENERATED from MODEL_CAPABILITIES. The
    // hand-typed "Video 3-15" here was wrong the day seedance-2.5 (4-30s)
    // shipped, and "Seedance defaults to 1080p" was wrong for 2.5, which has no
    // 1080p at all.
    // 🚨 THE PER-MODEL TABLES ARE NOT REPEATED HERE. `slates_generate_video`
    // carries `describeDurations` and `describeVideoResolutions` and is always
    // in context beside this op; a second copy is 1.2 KB of the same generated
    // text on every turn, and it would go stale in exactly one direction — the
    // one where someone edits a table and forgets there were two.
    duration: z.number().int().min(1).max(360).optional().describe(
      `Seconds for video or per-second audio (seed-audio-1.5 ${SEED_AUDIO_MIN_SECONDS}-${SEED_AUDIO_MAX_SECONDS}, eleven-sfx ${ELEVEN_SFX_MIN_SECONDS}-${ELEVEN_SFX_MAX_SECONDS}). Not for TTS — pass characters.`
    ),
    characters: z.number().int().min(1).max(TTS_MAX_CHARACTERS).optional().describe(
      `TTS text length (${TTS_BUCKET_CHARS}-char buckets; Han chars count as 2 on seed-tts-3).`
    ),
    voiceClone: z.enum(['activate', 'reuse'], { errorMap: () => ({ message: 'Choose "activate" for the first cloned take and its setup, or "reuse" for repeat takes on an active clone.' }) }).optional().describe(
      'seed-tts-3 cloned voice: "activate" (first take + setup) or "reuse" (repeat takes).'
    ),
    videoResolution: zEnum(VIDEO_RESOLUTIONS).optional().describe(
      'Video only. Omitted, each model quotes at its own default. Ladders: see slates_generate_video\'s videoResolution.'
    ),
    resolution: z.enum(IMAGE_RESOLUTIONS).optional().describe('Image only. Omit for the model default; pass the same value to generation.'),
    quality: z.enum(GPT_QUALITY_TIERS).optional().describe(`GPT Image tier; default ${DEFAULT_GPT_QUALITY}.`),
    aspectRatio: z.string().optional().describe('GPT Image: the frame shape changes the price; pass the generation\'s value.'),
    sound: z.boolean().optional().describe('Pass false for a silent take on models that allow turning audio off (same price).'),
    seedanceDraft: z.boolean().optional().describe('Create a finishable 480p preview on Seedance 2.5 or Kling 4.5 Preview.'),
    batch: z.boolean().optional().describe(BATCH_DESCRIBE),
    seedanceFace: z.boolean().optional().describe('Seedance Face row, for an AI character\'s face.'),
    seedanceRealFace: z.boolean().optional().describe('Seedance with a consented real person (premium key).'),
    includeGuide: z.boolean().optional().describe('Send the prompting card again.'),
    videoReferenceSecondsEach: z.array(z.number().nonnegative()).optional().describe('Seconds of each reference video, one per clip. Never the sum.'),
    videoRefSeconds: z.number().nonnegative().optional().describe('DEPRECATED: one clip.'),
    audioRefSeconds: z.number().nonnegative().optional().describe('Combined reference-audio seconds, attached voices too.'),
    referenceImages: z.number().int().min(0).optional().describe(
      `MiniMax H3 and seedream-5-5: how many reference images the generation carries; without it the quote is too low. seedream-5-5 pays for every input image, @mention pictures and an edit's source included. minimax-h3 gives ${MINIMAX_FREE_REF_IMAGES_BY_MODEL['minimax-h3']} free, minimax-h3-max ${MINIMAX_FREE_REF_IMAGES_BY_MODEL['minimax-h3-max']}; start/end frames are free and not counted. Other models ignore it.`
    ),
  }),
  async run(input, ctx) {
    const video = resolveVideoModel(input.model)
    const lengthError = promptLengthError(video?.model ?? input.model, input.prompt)
    if (lengthError) throw new Error(lengthError)
    // A retired seat is never quoted: its keys still bill older desktops, and `nano-banana-2-1k` (the
    // retired Nano Banana 2 at 1K) would otherwise answer an agent that meant Nano Banana 2.1.
    const retired = retiredModelOfKey(input.model)
    if (retired) {
      throw new Error(`${retired} was retired and ${RETIRED_MODELS[retired]} replaced it. Quote ${RETIRED_MODELS[retired]} with its supported resolutions and reference options.`)
    }
    if (input.seedanceDraft) {
      input.videoResolution = draftResolution(video?.model, input.videoResolution ?? video?.videoResolution)
    }
    if (input.batch || video?.batch) assertBatch(video?.model)
    const account = new SlatesAccount(ctx)
    let unasked: NoSlatesAccountError | undefined
    const registry = await account.get<ModelRegistryResponse>('/api/agent/models').catch(async (error: unknown) => {
      // An app too old to be asked its prices still quotes a video, so this goes on to the key and asks for that.
      if (!video || !(error instanceof NoSlatesAccountError) || !(await account.appIsTooOld())) throw error
      unasked = error
      return { models: [] } as Pick<ModelRegistryResponse, 'models'>
    })
    const liveModels = registry.models.filter((m) => !retiredModelOfKey(m.model))
    const byKey = new Map(liveModels.map((m) => [m.model, creditCost(m)]))
    const byListKey = new Map(liveModels.map((m) => [m.model, listCredits(m)]))

    // 1) exact registry cost key
    let key: string | null = !input.seedanceDraft && !input.batch && byKey.has(input.model) ? input.model : null
    // Reference keys encode total billed seconds, so look up the exact key even on a dynamic registry.
    if (video?.billedSeconds !== undefined || parseMuseVideo2CostKey(input.model)?.family === 'continue') key = input.model.trim().toLowerCase()
    // 2) image base id + resolution (+ quality for GPT Image)
    if (!key) {
      // IMAGE_MODELS, never a second hand-typed copy: this list is declared
      // below (a runtime read, so no temporal-dead-zone hazard) and is the same
      // enum `slates_generate_image` accepts. Two copies is how the estimate op
      // would quietly stop pricing the seventh image model.
      const img = IMAGE_MODELS.find((m) => m === input.model)
      // ⚙ NO INLINE DEFAULT. `imageCostKey`'s own parameter default is the ONE
      // home for the fallback tier, and `pricing-consistency-check.mjs` pins it
      // to the desktop's. This line read `?? 'medium'` while every generate path
      // billed `high`, so the op the doctrine tells agents to call before every
      // generation quoted 1 cr for a 2 cr job. Four separate copies of one
      // default is what made that possible; there are now none.
      if (img) {
        // The gate generation runs, so a quote never prices what generation refuses.
        const resolution = input.resolution ?? defaultImageResolutionFor(img)
        const capErr = assertImageCapabilities({ model: img, aspectRatio: input.aspectRatio, resolution })
        if (capErr) return ok(capErr)
        key = imageCostKey(img, resolution, input.quality, input.aspectRatio, input.referenceImages ?? 0)
      }
    }
    // 2a) audio base id → seconds. Both surfaces bill per second, so a
    //     duration is always required. Runs BEFORE the video resolver: it is
    //     forgiving by design and "seed-audio" would otherwise be mistaken for
    //     a seedance spelling.
    if (!key && (AUDIO_MODELS as readonly string[]).includes(input.model)) {
      const m = input.model as AudioModel
      // The TTS seats price on CHARACTERS, so they leave this per-second lane
      // entirely. Asking for a duration here would quote a number that does not
      // exist for them.
      if (isTtsModel(m)) {
        const maxChars = ttsMaxCharactersFor(m)
        if (!input.characters) {
          return ok({
            requires_clarification: true,
            missing: ['characters'],
            message: `${m} bills per character, not per second — there is no duration to pass. Send the LENGTH OF THE TEXT to be spoken as \`characters\` (1-${maxChars}).`,
          })
        }
        if (input.characters > maxChars) {
          return ok({
            requires_clarification: true,
            missing: ['characters'],
            message: `${m} accepts up to ${maxChars} characters in one take — ${input.characters} would be refused at generation time. Split the text and quote each line.`,
          })
        }
        key = audioCostKey({ model: m, characters: input.characters, cloneMode: m === 'seed-tts-3' ? input.voiceClone : undefined })
      }
      if (!key && !input.duration) {
        return ok({
          requires_clarification: true,
          missing: ['duration'],
          message:
            m === 'seed-audio-1.5'
              ? 'Seed Audio 1.5 cost scales with the REQUESTED duration — and that duration is what the user is billed regardless of what comes back (it has no duration parameter; the number is written into the prompt). Pass duration in seconds (3-120).'
              : 'Sound Effects bills per second — pass duration in seconds (1-22).',
        })
      }
      // REFUSE an out-of-range duration rather than quoting the clamped price.
      // audioCostKey clamps (it has to — it mirrors the desktop, which clamps),
      // so without this an agent asking for 2s of Seed Audio would be handed a
      // real 3s price and no hint that 2s is not a thing it can order. The
      // generate op gates the same way; the two must agree or the quote is a
      // promise the generation refuses to keep.
      // Only the PER-SECOND surfaces have duration bounds. Keyed by those two
      // ids rather than by AudioModel so adding a third surface on a different
      // unit is a compile error here instead of a silent `undefined` bounds
      // lookup that would throw at quote time.
      const audioBounds: Record<'seed-audio-1.5' | 'eleven-sfx', { min: number; max: number }> = {
        'seed-audio-1.5': { min: SEED_AUDIO_MIN_SECONDS, max: SEED_AUDIO_MAX_SECONDS },
        'eleven-sfx': { min: ELEVEN_SFX_MIN_SECONDS, max: ELEVEN_SFX_MAX_SECONDS },
      }
      if (!key && !isTtsModel(m) && input.duration) {
        const bounds = audioBounds[m]
        if (input.duration < bounds.min || input.duration > bounds.max) {
          return ok({
            requires_clarification: true,
            missing: ['duration'],
            message:
              `${m} accepts ${bounds.min}-${bounds.max} seconds — ${input.duration}s is outside that range and would be refused at generation time. ` +
              'Re-ask with a duration in range.',
          })
        }
        key = audioCostKey({ model: m, durationSeconds: input.duration })
      }
    }
    // 2b) Fixed-duration video-edit base ids (Omni Flash 1.2 Edit, Seedance 2.5 Edit)
    if (!key && (input.model === 'omni-flash-1-2-edit' || input.model === 'seedance-2.5-edit')) {
      if (!input.duration) {
        return ok({
          requires_clarification: true,
          missing: ['duration'],
          message: `${input.model} bills per second of source clip length — pass duration.`,
        })
      }
      const clip = editClipBounds(input.model)
      if (input.duration < clip.min || input.duration > clip.max) {
        return ok({
          requires_clarification: true,
          missing: ['duration'],
          message: `${input.model} edits clips of ${clip.min}-${clip.max} seconds; ${input.duration}s is outside that, and slates_edit_video refuses it. Trim the source or pick another edit engine.`,
        })
      }
      const resErr = checkVideoResolution(input.model, input.videoResolution)
      if (resErr) return ok({ requires_clarification: true, missing: ['videoResolution'], message: resErr })
      key =
        input.model === 'seedance-2.5-edit'
          ? seedanceEditCostKey({
              duration: input.duration,
              videoResolution: (input.videoResolution ?? defaultVideoResolutionFor('seedance-2.5-edit')) as VideoResolution,
              seedanceFace: input.seedanceFace === true,
            })
          : omniFlashEditCostKey(input.duration, (input.videoResolution ?? defaultVideoResolutionFor('omni-flash-1-2-edit')) as VideoResolution)
    }
    // 3) video base id (or cost-key spelling) → the same forgiving resolver
    //    the generate op uses, so the two can never disagree about a model.
    if (!key) {
      const resolved = video
      if (resolved) {
        const duration = input.duration ?? resolved.duration
        if (!duration) {
          return ok({
            requires_clarification: true,
            missing: ['duration'],
            message: `"${resolved.model}" cost scales with duration — pass duration (seconds) to estimate.`,
          })
        }
        // Refuse an out-of-range combination rather than quoting a key that does
        // not exist — the generate op gates the same way, from the same data, so
        // a quote can never promise something generation then refuses.
        const capErr = assertVideoCapabilities({
          model: resolved.model,
          aspectRatio: input.aspectRatio,
          videoResolution: input.videoResolution ?? resolved.videoResolution,
          duration,
        })
        if (capErr) return ok(capErr)
        const refErr = referenceSecondsRefusal(resolved.model, referenceVideoClips(input), seedanceFaceRoute(input))
        if (refErr) return ok(refErr)
        key = videoCostKey({
          model: resolved.model,
          duration,
          videoResolution:
            input.videoResolution ??
            resolved.videoResolution ??
            // Seedance quotes are resolution-scaled, so a missing resolution has
            // to fall back to the model's OWN default — the ladders differ per
            // row and a blanket literal can quote a key that does
            // not exist. Read from the SSOT; this used to be a hand-typed
            // model-id ternary.
            defaultVideoResolutionFor(resolved.model),
          sound: input.sound ?? resolved.sound,
          seedanceFace: input.seedanceFace ?? resolved.seedanceFace,
          seedanceRealFace: input.seedanceRealFace ?? resolved.seedanceRealFace,
          referenceImages: input.referenceImages ?? resolved.referenceImages,
          videoReferenceSecondsEach: referenceVideoClips(input), audioRefSeconds: input.audioRefSeconds,
          batch: input.batch || resolved.batch,
        })
      }
    }

    if (!unasked) await loadDynamicPrice(account, byKey, key, byListKey)
    else {
      const { model, duration, videoResolution, sound, seedanceFace, seedanceRealFace } = { ...video, ...input, model: video!.model, duration: input.duration ?? video!.duration }
      const quote = await ctx.desktop().quote<{ costKey: string; credits: number }>('/agent/generation/video-quote', 'request', {
        model, duration, videoResolution: videoResolution ?? defaultVideoResolutionFor(model), sound, seedanceFace, seedanceRealFace,
        seedanceDraft: input.seedanceDraft, ...(input.batch ? { batch: true } : {}), aspectRatio: input.aspectRatio, prompt: input.prompt ?? 'A quote.',
      }).catch(() => null)
      // The desktop prices the clip alone: with references in the key, its figure is another job's.
      if (!key || quote?.costKey !== key) throw unasked
      byKey.set(key, quote.credits)
    }
    const perCredits = key != null ? byKey.get(key) : undefined
    const perListCredits = key != null ? (byListKey.get(key) ?? perCredits) : undefined
    if (key != null && perCredits == null && key !== input.model) {
      // The model is known and these parameters built a key the price list lacks: name the key, not the model.
      throw new Error(
        `No price for ${key}: ${input.model} has no row with these parameters. Check duration, resolution, quality and the reference counts against slates_generate_* for this model, or pass an exact registry cost key from slates_list_available_models.`
      )
    }
    if (key == null || perCredits == null) {
      // Every id in the error comes from the SSOT arrays. The image half was
      // hand-typed and named three of six, so an agent that mis-spelled
      // `gpt-image-2-5-flare` was told the model did not exist.
      throw new Error(
        `Unknown model: ${input.model}. Pass a base id (${VIDEO_MODELS.join(' | ')} | ${AUDIO_MODELS.join(' | ')} | ${IMAGE_MODELS.join(' | ')}) plus duration/resolution params, or use slates_list_available_models with a filter.`
      )
    }
    const qty = input.quantity ?? 1
    const perList = perListCredits ?? perCredits
    const totalCredits = perCredits * qty
    const totalListCredits = perList * qty
    // 🚨 THE CRAFT CARD RIDES THIS RESULT. Measured 2026-08-30: the never-use
    // list inlined where the agent could not skip it moved compliance 0/8 →
    // 30/32, while the same guidance behind `slates_get_prompting_guide` sat at
    // 13% before AND after. This is that placement applied to the POSITIVE half.
    // It is here rather than in a param description because a description is
    // paid for on every turn of every session and read once — this is paid for
    // only by the call that is about to use the model.
    // A tool or engine key (upscale, the reasoning model) has no guide and gets no card.
    // Of the model that would run: bare `seedance` is 2.0 to generate, and the 2.5 guide to somebody asking about Seedance.
    const skill = resolveGuideTopic(video?.model ?? input.model)
    // From the user's brain: their My brain card for this model rides first when they wrote one (craft-cards.ts).
    const repeated = !!skill && !input.includeGuide && hasGuide(ctx, skill)
    const card = skill && !repeated ? describeCraftCard(skill, brainSkills().skills[skill]) : ''
    const banned = skill && !repeated ? describeBannedTokensForSkill(skill) : ''
    // Before the card on purpose: the desktop strips a repeated card by cutting
    // the text at "--- HOW TO PROMPT", and this line must survive that.
    const ownImage = (IMAGE_MODELS as readonly string[]).includes(input.model) ? (input.model as ImageModelId) : null
    const cheaper = ownImage ? cheaperImageOptions(byKey, perCredits, ownImage, input.aspectRatio, input.referenceImages ?? 0) : null
    const framing = input.aspectRatio ?? '16:9'
    const unpricedNote = cheaper?.unpriced.length
      ? ` Not on the price list at ${framing}: ${cheaper.unpriced.join(', ')}; estimate one directly to price it.`
      : ''
    const cheaperLine = cheaper?.shown.length
      ? `\nCheaper per image on the price list at ${framing}` +
        `${cheaper.cheaper > cheaper.shown.length ? ` (${cheaper.shown.length} of ${cheaper.cheaper})` : ''}: ` +
        cheaper.shown.map((o) => {
          const settings = [
            ...(o.resolution !== defaultImageResolutionFor(o.model) ? [o.resolution] : []),
            ...(o.quality && o.quality !== DEFAULT_GPT_QUALITY ? [`quality ${o.quality}`] : []),
          ]
          return `${o.model} ${fmtCredits(o.credits)}${settings.length ? ` (${settings.join(', ')})` : ''}`
        }).join('; ') + `.${unpricedNote}`
      : unpricedNote ? `\n${unpricedNote.trim()}` : ''
    // The base id the quote is for, off the key it priced: a pasted cost key names its model too.
    const seatIn = <T extends string>(models: readonly T[]): T | undefined => models.find((m) => key === m || key?.startsWith(`${m}-`))
    const videoSeat = seatIn(AUDIO_MODELS) ? undefined : seatIn(EDIT_VIDEO_MODELS) ?? video?.model
    const lookSeat = videoSeat ?? seatIn(IMAGE_MODELS)
    const checked = input.prompt?.trim() && lookSeat
      ? await answerWithin(LOOK_CHECK_WAIT_MS, async () => {
          const desktop = ctx.desktop()
          if (!(await desktop.hasCapability('look-check'))) return undefined
          return desktop.post<{ look: unknown; lookNote: string | null }>('/agent/look-check', { prompt: input.prompt, model: lookSeat, lit: input.lit })
        })
      : undefined
    // Before the card, like the cheaper line: the desktop cuts a repeated card at its heading.
    const lookLine = checked?.lookNote
      ? `\n${checked.lookNote}`
      : videoSeat && qty >= 3 && !input.prompt
        ? '\nShots on a list: when three in a row are the same size (all wides, all close-ups), say so in one sentence and offer to change one of them, by number, at the same price ("shot 3 as a close-up of the hands"). Leave the rest of their list as they wrote it.'
        : ''
    // Beside the price, where it is read: a rule in the instructions still let one reply in six give a second size's
    // total with none of its lines.
    const sumLine = videoSeat
      ? `\nEvery total you give that includes this, a second size or option too, shows its parts: "${fmtCredits(totalCredits)} for the video + the rest = the total".`
      : ''
    const isBatchedImage = ownImage != null || isBatchedImageCostKey(key)
    // Image calls accept `count` in one call, so their ceiling is the batch list total; every other surface
    // (video, audio, edit, studio/upsample, tools) runs one generation per call, so passing a multi-unit sum
    // as approvedCredits would over-approve a single recomposed call.
    const approvedForCall = isBatchedImage ? totalListCredits : perList
    const discounted = totalListCredits !== totalCredits
    const listNote = discounted
      ? qty > 1 && !isBatchedImage
        ? `; list ${fmtCredits(totalListCredits)} total, approvedCredits=${perList} per call`
        : qty > 1 && isBatchedImage
          ? `; list ${fmtCredits(totalListCredits)}, approvedCredits=${totalListCredits} for count=${qty} (${perList} each)`
          : `; list ${fmtCredits(totalListCredits)}, approvedCredits=${totalListCredits}`
      : qty > 1 && !isBatchedImage
        ? `; approvedCredits=${perList} per call`
        : ''
    return ok({
      model: input.model,
      cost_key: key,
      quantity: qty,
      cost_per_credits: perCredits,
      total_credits: totalCredits,
      approvedCredits: approvedForCall,
      ...(qty > 1 ? { approved_credits_per_generation: perList } : {}),
      ...(discounted ? { list_credits: totalListCredits, ...(qty > 1 ? { list_credits_per_generation: perList } : {}) } : {}),
      requires_confirm: totalCredits > CONFIRM_CREDITS,
      ...(cheaper?.shown.length ? { cheaper_options: cheaper.shown } : {}),
      ...(checked ? { look: checked.look } : {}),
      ...(card ? { craft_card: card, craft_card_skill: skill } : {}),
      ...(banned ? { banned_tokens: banned } : {}),
    }, `${input.model}${qty > 1 ? ` ×${qty}` : ''}: ${fmtCredits(totalCredits)} (${key}${listNote}).` +
      cheaperLine +
      sumLine +
      lookLine +
      (card ? `\n\n--- HOW TO PROMPT ${input.model} ---\n${card}` : repeated ? `\nYou already have how to prompt ${input.model}; includeGuide: true sends it again.` : '') +
      (banned ? `\n\n${banned}` : ''))
  },
}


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


/** The exact `model` ids `slates_generate_image` accepts. */
/** Derived compatibility export for callers enumerating the 3k ladder. */
export const THREE_K_IMAGE_MODELS = Object.keys(MODEL_CAPABILITIES).filter(
  (id) => MODEL_CAPABILITIES[id].imageResolutions?.includes('3k')
)


/** The default image seat before Seedream 5.5 took it, which an older desktop still renders. */
const PREVIOUS_DEFAULT_IMAGE_MODEL = 'gpt-image-2-6-sunburst' satisfies ImageModelId


/**
 * The seat to run when the caller left `model` out, on this desktop. Seedream
 * 5.5 is the default, and only a desktop advertising `image-models-v6` (1.6.10
 * and newer) knows it: an older one would render its Nano Banana fallback at a
 * Seedream quote. So an unnamed call on such a desktop runs the previous
 * default, which it knows, and the result says so; a call that NAMES Seedream
 * 5.5 is refused with the update message instead, since the caller asked for it.
 */
async function defaultImageSeatFor(
  desktop: () => Pick<SlatesDesktopClient, 'requireCapability'>,
  named: ImageModelId | undefined,
  feature: string
): Promise<{ model: ImageModelId; note: string }> {
  const model = named ?? DEFAULT_IMAGE_MODEL
  if (model !== 'seedream-5-5') return { model, note: '' }
  if (named) {
    await desktop().requireCapability('image-models-v6', feature)
    return { model, note: '' }
  }
  try {
    await desktop().requireCapability('image-models-v6', feature)
    return { model, note: '' }
  } catch {
    return {
      model: PREVIOUS_DEFAULT_IMAGE_MODEL,
      note: `${PREVIOUS_DEFAULT_IMAGE_MODEL} ran as the default image model: this Slates desktop predates Seedream 5.5, the default now. Update Slates to run it.`,
    }
  }
}


/**
 * The seats that arrived 2026-10-23, which only a desktop advertising
 * `image-models-v4` knows. 🚨 A NEW TOKEN, as v3 was for GPT Image 2.5: an older
 * desktop has neither id in its registry and would fall back to its Nano Banana
 * path while this op quotes the new seat's price.
 */
export function isImageModelV4(model: string | undefined): boolean {
  return model === 'nano-banana-2-1' || model === 'flux-3'
}


/** The one image seat with a headless path (no projectId): the MCP asks the proxy for it directly. */
export const HEADLESS_IMAGE_MODEL = 'nano-banana-3' satisfies ImageModelId


/**
 * GPT Image's alpha switch — fal's `background` field.
 *
 * 🚨 EXPOSED AS `backgroundMode`, NOT `background`, ON EVERY OP. These ops
 * already carry a `background: boolean` meaning "run asynchronously and poll",
 * and that boolean got here first. One word, two unrelated meanings, is how an
 * agent ends up asking for a transparent PNG and getting a job id.
 *
 * Costs nothing: fal prices GPT Image on size × quality alone, so this is not
 * part of any cost key. `auto` is fal's default and ours.
 */
export type GptBackgroundId = GptBackground


/** The image options only some calls read. Generate and edit both run this; `scripts/image-op-guards-check.mjs` proves every row refuses. */
function droppedImageParams(
  model: string,
  input: { projectId?: string; referenceImageUrls?: string[]; backgroundMode?: GptBackgroundId; quality?: GptQualityId; folderId?: string | null; requestId?: string }
): Clarification | null {
  return refuseDropped([
    {
      param: 'referenceImageUrls',
      set: (input.referenceImageUrls?.length ?? 0) > 0,
      consumed: !input.projectId,
      why: 'URLs reach the headless path only. With a projectId, upload each picture with slates_upload_reference_image and pass referenceAssetIds, or drop projectId for a headless run.',
    },
    {
      param: 'backgroundMode',
      set: input.backgroundMode !== undefined && input.backgroundMode !== 'auto',
      consumed: takesBackgroundMode(model),
      why: imageBackgroundWhy(model),
    },
    { param: 'quality', set: input.quality !== undefined, consumed: isGptImageModel(model), why: gptQualityWhy(model) },
    {
      param: 'folderId',
      set: input.folderId !== undefined && input.folderId !== null,
      consumed: !!input.projectId,
      why: 'A folder belongs to a project. Pass the projectId it lives in, or drop folderId.',
    },
    {
      param: 'requestId',
      set: input.requestId !== undefined,
      consumed: !input.projectId,
      why: 'A requestId resumes a headless image only. In a project, look at slates_list_generations first: the desktop keeps every picture it started. Only if this one is not there, call again without requestId.',
    },
  ])
}


/** True for cost keys served by `slates_generate_image` (which batches `count` variations in one call), excluding single-shot studio/upsample keys. */
function isBatchedImageCostKey(costKey: string): boolean {
  const base = IMAGE_MODELS.find((m) => costKey.startsWith(`${m}-`))
  if (!base) return false
  const suffix = costKey.slice(base.length + 1)
  const rungs = IMAGE_RESOLUTIONS.join('|')
  if (base === 'nano-banana-3') return new RegExp(`^(?:v2i-)?(?:${rungs})$`).test(suffix)
  if (billsEachInputImage(base)) return new RegExp(`^(?:${rungs})(?:-ref\\d+)?$`).test(suffix)
  if (isGptImageModel(base)) {
    const tiers = GPT_QUALITY_TIERS.map(gptKeyTier).join('|')
    return new RegExp(`^(?:${tiers})-(?:${rungs})(?:-sq|-43)?$`).test(suffix)
  }
  return new RegExp(`^(?:${rungs})$`).test(suffix)
}


type CheaperImageOption = { model: ImageModelId; credits: number; resolution: ImageResolution; quality?: GptQualityId }


/**
 * Image settings on the price list that cost less per image than `than`: each
 * seat's cheapest legal resolution (and GPT Image tier), ties going to the
 * seat's default resolution and then the higher tier. The quoted seat's own
 * cheaper setting is kept first, then the cheapest others, four in all.
 * Priced at `aspectRatio` (GPT Image prices square and 4:3 frames higher) and
 * read only from the registry the estimate already fetched: a seat whose key
 * at that framing is not on the list is reported unpriced, never fetched.
 *
 * WHY IT RIDES THE ESTIMATE: asked for "the cheapest and best version" on
 * 2026-10-07, the agent priced Nano Banana 2 alone (6 credits), called it the
 * cheapest option and generated; 1- and 2-credit seats were never compared.
 * Which seat is right stays the agent's call ("cheap" and "best" trade), so
 * nothing is routed here: the comparison is a fact in front of it instead.
 */
function cheaperImageOptions(
  byKey: ReadonlyMap<string, number>,
  than: number,
  own: ImageModelId,
  aspectRatio?: string,
  referenceCount = 0
): { shown: CheaperImageOption[]; cheaper: number; unpriced: ImageModelId[] } {
  const all: CheaperImageOption[] = []
  const unpriced: ImageModelId[] = []
  for (const model of IMAGE_MODELS) {
    const qualities: Array<GptQualityId | undefined> = isGptImageModel(model) ? [...GPT_QUALITY_TIERS] : [undefined]
    const fallback = defaultImageResolutionFor(model)
    let best: CheaperImageOption | null = null
    for (const resolution of MODEL_CAPABILITIES[model]?.imageResolutions ?? []) {
      for (const quality of qualities) {
        const credits = byKey.get(imageCostKey(model, resolution, quality, aspectRatio, referenceCount))
        if (credits == null) continue
        const better = !best || credits < best.credits || (credits === best.credits && (
          (resolution === fallback && best.resolution !== fallback) ||
          (resolution === best.resolution && quality != null && best.quality != null &&
            GPT_QUALITY_TIERS.indexOf(quality) > GPT_QUALITY_TIERS.indexOf(best.quality))))
        if (better) best = { model, credits, resolution, ...(quality ? { quality } : {}) }
      }
    }
    if (!best) unpriced.push(model)
    else if (best.credits < than) all.push(best)
  }
  const sorted = all.sort((x, y) => x.credits - y.credits || x.model.localeCompare(y.model))
  const mine = sorted.filter((o) => o.model === own)
  return { shown: [...mine, ...sorted.filter((o) => o.model !== own)].slice(0, 4), cheaper: sorted.length, unpriced }
}


// The default image seat with a project to route through, READ from MODEL_FACTS
// `tier`. Asserted at load so a default moved to a seat this op cannot send
// fails the build instead of every omitted-model call.
const DEFAULT_IMAGE_MODEL = defaultModelFor('image') as ImageModelId

if (!(IMAGE_MODELS as readonly string[]).includes(DEFAULT_IMAGE_MODEL)) {
  throw new Error(`slates_generate_image: default image seat ${DEFAULT_IMAGE_MODEL} is not in IMAGE_MODELS`)
}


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


interface ProxyJobStatus {
  status: 'pending' | 'processing' | 'completed' | 'failed'
  /** The server holds the job until its model has room: how many go before it. */
  waiting?: { ahead: number }
  data?: { images?: Array<{ url?: string }> }
  error?: string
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


/** Poll statuses that cannot change by asking again: a lost login, no credits, no access, no such job. */
const PROXY_POLL_FINAL_STATUSES = new Set([401, 402, 403, 404])

/** Poll failures in a row (network or 5xx) before the poller stops and says so. */
const PROXY_POLL_MAX_FAILURES = 10


/**
 * Wait for a headless proxy job. The job is submitted and its credits held
 * before this runs, so every way out but `completed` and `failed` names the
 * `requestId` it was bought under: the same call with it returns this job's
 * picture, and a call without it is a second paid job.
 * It used to swallow every poll error for five minutes and then throw a bare
 * timeout with no job id (2026-11-24).
 */
export async function pollProxyJob(
  cloud: { get<T>(path: string): Promise<T> },
  jobId: string,
  requestId: string,
  options: { intervalMs?: number; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ images?: Array<{ url?: string }> }> {
  const intervalMs = options.intervalMs ?? 3000
  const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000
  const held = (why: string) =>
    `${why} This picture is bought and may still be on its way. To get it, call slates_generate_image again with the same arguments and requestId=${requestId}: ` +
    'that never pays for it twice. A call without that requestId buys another picture.'
  const start = Date.now()
  let failures = 0
  let ahead: number | undefined
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, intervalMs))
    if (options.signal?.aborted) throw new OperationCancelledError(held('Stopped waiting.'))
    let status: ProxyJobStatus
    try {
      status = await cloud.get<ProxyJobStatus>(`/proxy/jobs/${jobId}`)
      failures = 0
      ahead = status.waiting?.ahead
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = (err as { status?: unknown }).status
      if (typeof code === 'number' && PROXY_POLL_FINAL_STATUSES.has(code)) throw new GenerationFailedError(held(`Polling stopped: ${message}.`))
      if (++failures >= PROXY_POLL_MAX_FAILURES) throw new GenerationFailedError(held(`Polling failed ${failures} times in a row: ${message}.`))
      continue
    }
    if (status.status === 'completed') return status.data ?? {}
    if (status.status === 'failed') {
      throw new GenerationFailedError(status.error ?? 'Generation failed')
    }
  }
  const seconds = Math.round(timeoutMs / 1000)
  throw new GenerationFailedError(held(ahead === undefined ? `Still running after ${seconds}s.` : `Still waiting in line after ${seconds}s, ${ahead} ahead: it has not started yet.`))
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

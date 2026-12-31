import { NoSlatesAccountError, SlatesAccount } from '../clients/account.js'
import { type CreditsBalance, type ModelRegistryResponse } from '../clients/cloud.js'
import { describeBannedTokensForSkill } from '../prompts/banned-tokens.js'
import { describeCraftCard } from '../prompts/craft-cards.js'
import { checkVideoResolution, DEFAULT_GPT_QUALITY, defaultImageResolutionFor, defaultVideoResolutionFor, GPT_QUALITY_TIERS, IMAGE_RESOLUTIONS, type ImageResolution, MODEL_CAPABILITIES, promptLengthError, RETIRED_MODELS, retiredModelOfKey, type VideoResolution } from '../prompts/model-capabilities.js'
import { brainSkills } from '../skills/my-brain.js'
import { AUDIO_MODELS, audioCostKey, type AudioModel, ELEVEN_SFX_MAX_SECONDS, ELEVEN_SFX_MIN_SECONDS, isTtsModel, SEED_AUDIO_MAX_SECONDS, SEED_AUDIO_MIN_SECONDS, TTS_BUCKET_CHARS, TTS_MAX_CHARACTERS, ttsMaxCharactersFor } from './audio-keys.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { resolveGuideTopic } from './guide-topics.js'
import { assertImageCapabilities, billsEachInputImage, gptKeyTier, type GptQualityId, IMAGE_MODELS, imageCostKey, type ImageModelId, isGptImageModel } from './image-keys.js'
import { fmtCredits, hasGuide, hasKey, KEYS_ACCOUNT, keysAccount, ok, type Operation, payingAccounts, zEnum } from './op-contract.js'
import { creditCost, listCredits, loadDynamicPrice } from './price.js'
import { assertBatch, assertVideoCapabilities, BATCH_DESCRIBE, draftResolution, EDIT_VIDEO_MODELS, editClipBounds, MINIMAX_FREE_REF_IMAGES_BY_MODEL, omniFlashEditCostKey, parseMuseVideo2CostKey, referenceSecondsRefusal, referenceVideoClips, resolveVideoModel, seedanceEditCostKey, seedanceFaceRoute, VIDEO_MODELS, VIDEO_RESOLUTIONS, videoCostKey } from './video-keys.js'
import { z } from 'zod/v3'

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

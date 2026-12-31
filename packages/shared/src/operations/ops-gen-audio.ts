import { promptLengthError, promptLengthFor } from '../prompts/model-capabilities.js'
import { describeRouting } from '../prompts/model-facts.js'
import { truncateText } from '../truncate-text.js'
import { describeResolvedRefs, resolveAssetRefs } from './asset-refs.js'
import { AUDIO_MODELS, audioCostKey, type AudioModel, clampAudioSeconds, droppedAudioParams, ELEVEN_SFX_DEFAULT_SECONDS, ELEVEN_SFX_MAX_SECONDS, ELEVEN_SFX_MIN_SECONDS, INWORLD_VOICE_CLONE, isTtsModel, SEED_AUDIO_DEFAULT_SECONDS, SEED_AUDIO_MAX_SECONDS, SEED_AUDIO_MIN_SECONDS, TTS_MODEL, TTS_MODELS, ttsMaxCharactersFor, type TtsModel } from './audio-keys.js'
import { CONFIRM_CREDITS } from './confirm-threshold.js'
import { approvedCreditsField, approvedSpend, asksFirst, BACKGROUND_DESCRIBE, backgroundSubmitted, CONFIRM_GATE_SENTENCE, CONFIRM_PARAM, fmtCredits, folderBody, folderIdField, GenerationFailedError, nameRunning, ok, type Operation, paidUnits, requestedCredits, requireGuideRead, stillArriving, toolPriceChanged } from './op-contract.js'
import { priceOf } from './price.js'
import { refuseVoiceSpeed } from './voice-speed.js'
import { z } from 'zod/v3'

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

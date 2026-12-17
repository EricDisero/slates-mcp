/** Connected host, not an API model: capabilities are checked at runtime. */
export const CHATGPT_IMAGE_HOST = {
  id: 'chatgpt-account', label: 'ChatGPT',
  note: 'Generate with your connected ChatGPT account',
  usage: 'Uses your ChatGPT account limits',
} as const

// Per-model prompting facts — routing doctrine and the prompt formula, as
// KNOWLEDGE (for skills + lead-magnet + op descriptions).
//
// 🚨 THE REFERENCE CAPS ARE NO LONGER TYPED HERE (2026-08-16). They are DERIVED
// from `MODEL_CAPABILITIES` in ./model-capabilities.ts, which is now the single
// definition — the same module `slate/src/shared/pricing.ts` spreads into every
// MODEL_REGISTRY entry. This file used to hand-mirror those numbers "for
// documentation"; a hand-mirror in the same package as the source is exactly the
// defect the capability SSOT exists to delete, so `caps()` below does the lookup
// and a wrong id throws at module load instead of shipping a stale number.
//
// 🚨 `notes` IS ROUTING ONLY — why you would pick THIS seat over its neighbour.
// Nothing else. Not capability numbers (MODEL_CAPABILITIES owns those and already
// GENERATES prose for them into every op's param descriptions), not prices (the
// rate functions own those, and the agent's own REAL NUMBERS ONLY rule forbids it
// repeating a figure it cannot point to in a tool result), not prompt craft (the
// matching slates-prompting-* skill owns that, loaded on demand).
//
// It was all four for a while: 16,799 characters of `notes` carried 80 resolution
// tokens, 42 duration claims, 23 hard-typed prices and two skills' worth of craft
// into a prompt prefix that is always in context. A `notes` string is a third
// rendering of a fact, and a third rendering is a third thing that can survive a
// doctrine reversal the other two got. `scripts/agent-surface-lockstep-check.mjs`
// check 5 now fails the build if a price or a capability number reappears here.
//
// Relative cost claims STAY ("dearer than 2.0 at every shared tier") — that is
// routing. The figures go, because those are data.

import { MODEL_CAPABILITIES } from './model-capabilities.js'
import { DEFAULT_IMAGE_SEAT, TOOL_SEAT, type BuiltInTool } from './generation-policy.js'
import type { PromptingTipsKey } from './prompting-tips.js'

/** Authoring presets only: these do not claim hosted ChatGPT API capabilities. */
export const CHATGPT_FRAMING_RATIOS = MODEL_CAPABILITIES['gpt-image-2-6-sunburst'].aspectRatios
export function composeChatGptFraming(prompt: string, aspectRatio?: string): string {
  if (aspectRatio === undefined) return prompt
  if (!CHATGPT_FRAMING_RATIOS.includes(aspectRatio as typeof CHATGPT_FRAMING_RATIOS[number])) {
    throw new Error('Choose a supported ChatGPT framing preset')
  }
  // Reuse may contain our previous appended request. Replace only this exact suffix.
  const base = prompt.replace(/\n\nRequested output framing: \d+:\d+ aspect ratio\.$/, '')
  return `${base}\n\nRequested output framing: ${aspectRatio} aspect ratio.`
}

export interface ModelFact {
  id: string
  label: string
  kind: 'image' | 'video' | 'audio'
  /**
   * Which op this seat is reachable through. `edit` rows live on
   * slates_edit_video and must never appear in slates_generate_video's routing
   * list — they were mixed into one VIDEO block with nothing marking them.
   * Explicit rather than an id-suffix test: a structural test on "-edit" holds
   * only while that substring is unique, which is how isOmniFlashModel broke.
   */
  route: 'generate' | 'edit'
  /**
   * Where this seat sits in the routing story, as DATA rather than as a word
   * inside `notes`. `default` is the seat an agent (or a web page) reaches for
   * when nothing about the shot argues otherwise: exactly ONE per kind per
   * route, asserted at module load below. `specialist` is picked for a named
   * reason the notes give (premium, speed, volume, audio, cheapest, edit fidelity).
   * `niche` is never the default and never headlines; the notes say why.
   *
   * WHY A FIELD: "DEFAULT" lived only as a word inside notes. The 2026-08-10
   * Seedance 2.5 commit wrote "the DEFAULT video model" into Seedance 2.0's note
   * meaning the default SEEDANCE seat (a bare "seedance" resolves to 2.0), and for
   * a month two rows read as the default while the routing doctrine then in force
   * (Eric, 2026-07-03: Kling 3.0 the general-purpose default, Seedance the premium
   * escalation) never changed. The marketing site meanwhile headlined a
   * `niche` row, because no check could read a tier out of prose. The tier is
   * DATA now; the notes describe, they do not rank.
   *
   * CURRENT DOCTRINE (Eric, 2026-09-13, superseding 2026-07-03): SEEDANCE 2.5 IS
   * THE DEFAULT VIDEO MODEL, in the app picker and in agent routing — "it's the
   * best in the world". 2.0 is the specialist for native 4K and for the same
   * resolution cheaper; Kling is the specialist for cost-effective start-frame,
   * performance and lip-sync work and the only engine behind Motion Transfer and
   * Lip Sync. Recorded in the vault's prompting-ssot.md the same day.
   *
   * IMAGE (Eric, 2026-11-16, superseding 2026-09-15): SEEDREAM 5.5 IS THE
   * DEFAULT IMAGE MODEL, in the app picker and in agent routing. The two sheet
   * tools follow it too since 2026-12-06 (`TOOL_SEAT`). Nano Banana 3 keeps
   * the only headless path, so an image call with no project still runs there.
   * Changing the default lives in this tier field; quality/resolution live in model-capabilities.ts.
   * Consumers and generated skill partials derive them. slates-web reads this to order its model lineup
   * and to fail its build when a niche seat is named more often than the default.
   */
  tier: 'default' | 'specialist' | 'niche'
  /**
   * The model's entry in `PROMPTING_TIPS`, the user-facing tips page
   * (slates.video/docs/prompting). Several seats share one (both GPT Image 2.6
   * seats, the MiniMax H3 seats). `null` declares the model has none yet;
   * slates-api's model-lifecycle check fails a fact without the field.
   */
  tipsKey: PromptingTipsKey | null
  /**
   * The registry rows a family-level fact speaks for, when its id is not their
   * prefix (`kling-v3` for `kling-v3.0-std`). Any other row takes the fact whose
   * id it equals or starts with followed by `-`, the longest such id winning.
   */
  variants?: readonly string[]
  // ── Reference caps — DERIVED, never typed. See `caps()` below. ──
  /** Max reference images (image models) — null if not applicable. */
  maxRefImages: number | null
  /** Max ingredient images (video models) — null if not applicable. */
  maxIngredients: number | null
  /** Reference VIDEOS accepted in one generation. null = none. */
  maxReferenceVideos?: number | null
  /** Reference AUDIO clips accepted in one generation. null = none. */
  maxReferenceAudio?: number | null
  /** Combined seconds across every reference video. */
  maxReferenceVideoSeconds?: number | null
  /** Combined seconds across every reference audio clip. */
  maxReferenceAudioSeconds?: number | null
  /** Ceiling on TOTAL reference files across all modalities. */
  maxReferenceFilesTotal?: number | null
  /**
   * An audio reference needs at least one image or video reference alongside.
   *
   * Still declared here rather than derived: it is a BEHAVIOURAL rule, not a
   * cap, and its runtime home is the registry FEATURE flag
   * `features.audioRefNeedsCompanion` (which gates composer affordances). Only
   * Seedance 2.0 sets it; 2.5 allowing audio-only references is one of the
   * things the second seat buys.
   */
  audioRefNeedsCompanion?: boolean
  notes: string
}

/**
 * Reference caps for a fact, read out of the capability SSOT.
 *
 * The argument is a `MODEL_CAPABILITIES` key, which is a REGISTRY model id — and
 * two facts here are FAMILY-level (`kling-v3`, `kling-v3-edit`)
 * with no registry row of their own, so they name a representative variant.
 * That is safe because the caps are identical across the variants in each
 * family (std/pro/omni/omni-pro all take 4; both edit rows take 4) — and if a future variant diverges, this becomes a wrong number
 * rather than a crash, so split the fact rather than picking a side.
 *
 * Throws on an unknown id: a typo must fail the build, not ship as `null` caps
 * that quietly tell an agent a model reads no references.
 */
function caps(capabilityId: string): Pick<
  ModelFact,
  | 'maxRefImages' | 'maxIngredients' | 'maxReferenceVideos' | 'maxReferenceAudio'
  | 'maxReferenceVideoSeconds' | 'maxReferenceAudioSeconds' | 'maxReferenceFilesTotal'
> {
  const c = MODEL_CAPABILITIES[capabilityId]
  if (!c) throw new Error(`MODEL_FACTS: no MODEL_CAPABILITIES entry for "${capabilityId}"`)
  return {
    maxRefImages: c.maxRefImages ?? null,
    maxIngredients: c.maxIngredientImages ?? null,
    maxReferenceVideos: c.maxReferenceVideos ?? null,
    maxReferenceAudio: c.maxReferenceAudio ?? null,
    maxReferenceVideoSeconds: c.maxReferenceVideoSeconds ?? null,
    maxReferenceAudioSeconds: c.maxReferenceAudioSeconds ?? null,
    maxReferenceFilesTotal: c.maxReferenceFilesTotal ?? null,
  }
}

/**
 * One sentence of multimodal-reference capacity for a model, derived. Returns
 * an empty string for a model that takes none, so a caller can append it
 * unconditionally.
 */
export function multimodalRefSummary(id: string): string {
  const f = MODEL_FACTS.find((m) => m.id === id)
  if (!f) return ''
  const v = f.maxReferenceVideos ?? 0
  const a = f.maxReferenceAudio ?? 0
  if (v === 0 && a === 0) return ''
  const parts: string[] = []
  if (v > 0) parts.push(`${v} video${v === 1 ? '' : 's'} (${f.maxReferenceVideoSeconds}s total)`)
  if (a > 0) parts.push(`${a} audio clip${a === 1 ? '' : 's'} (${f.maxReferenceAudioSeconds}s total)`)
  const total = f.maxReferenceFilesTotal ? `, ${f.maxReferenceFilesTotal} files max` : ''
  // A model with no audio slot says nothing about audio (Omni Flash 1.2 reads
  // reference videos but no audio).
  const companion = a === 0
    ? '; no audio references.'
    : f.audioRefNeedsCompanion
      ? '; audio needs an image or video alongside.'
      : '; audio-only is allowed.'
  return `${f.label}: up to ${parts.join(' + ')}${total}${companion}`
}

/**
 * The prompt words that make Seedance 2.5 reclassify a reference-carrying
 * request as a video EDIT or EXTEND — after which it fails on task-type
 * constraints it never set, ASYNCHRONOUSLY, once the job has queued.
 *
 * 🚨 THIS DRIVES A WARNING THAT NAMES THE WORDS. It must never drive a rewrite:
 * silently mutating the user's prompt to dodge a provider classifier is banned
 * by the prompt-transparency invariant (slate/CLAUDE.md). "Remove the tripod" is
 * the user's sentence; the honest move is to say what will happen.
 *
 * ⚠️ MIRRORED, and the mirror is deliberate. The desktop's copy is
 * `SEEDANCE_EDIT_INTENT_KEYWORDS` + `SEEDANCE_EXTEND_INTENT_KEYWORDS` in
 * `slate/src/shared/pricing.ts`, which cannot import from this package (it is
 * loaded by the renderer through the `@shared/*` alias, with no npm dependency).
 * Same situation as `promptComposition.ts` ↔ `reference-composer.ts`. Change one,
 * change the other in the same pass. Both sides match on a WORD BOUNDARY, so
 * "added" and "readdress" are not hits.
 */
export const SEEDANCE_TASK_INTENT_WORDS = [
  // The edit half and the extension half of ByteDance's own trigger lists
  // (Seedance 2.5 prompt guide → "Trigger keywords in prompt"). 'insert',
  // 'delete' and 'modify' are named there and were missing here; 'change to',
  // 'extend forward/backward', 'continue from' and 'extend the story' are all
  // caught by the shorter word already in the list.
  'add', 'insert', 'remove', 'delete', 'modify', 'replace', 'change', 'edit the video',
  'extend', 'continue', 'continue the story',
] as const

/** Which trigger words a prompt actually contains, so a warning can name them.
 *  Mirrors `seedanceTaskIntentWords()` in slate/src/shared/pricing.ts. */
export function seedanceTaskIntentWords(prompt: string): string[] {
  return SEEDANCE_TASK_INTENT_WORDS.filter((w) =>
    new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(prompt)
  )
}

/** Every model that reads reference video and/or audio, for op descriptions. */
export function multimodalRefModels(): string[] {
  return MODEL_FACTS
    .filter((m) => (m.maxReferenceVideos ?? 0) > 0 || (m.maxReferenceAudio ?? 0) > 0)
    .map((m) => m.id)
}

export const MODEL_FACTS: ModelFact[] = [
  {
    id: 'nano-banana-3',
    tipsKey: 'nano-banana',
    route: 'generate',
    tier: 'specialist',
    label: 'Nano Banana 3',
    kind: 'image',
    ...caps('nano-banana-3'),
    notes: 'Only headless image seat. Use for multi-reference edits, transparent PNGs, 8K delivery, or graphics that call for specific colors and typography.',
  },
  {
    id: 'gpt-image-2-6-flare',
    tipsKey: 'gpt-image-2-6',
    route: 'generate',
    tier: 'specialist',
    // GPT Image 2.6 replaced 2.5 on 2026-11-10 (Eric), seat for seat; stored
    // 2.5 ids migrate through RETIRED_MODELS. The 2.5 notes' comparisons with
    // GPT Image 2 were OpenAI's for 2.5 and are not carried over.
    label: 'GPT Image 2.6 Flare',
    kind: 'image',
    ...caps('gpt-image-2-6-flare'),
    notes: 'THE FAST GPT IMAGE SEAT — OpenAI\'s small model, optimized for SPEED. Route here when speed matters: drafts, exploration, volume. TEXT / DIAGRAM / PANEL work — shot grids, text-bearing panels. When quality outranks speed, escalate to Sunburst. Own content filter, distinct from Gemini\'s. Killed by a head-to-head at the intended crop going the other way.',
  },
  {
    id: 'gpt-image-2-6-sunburst',
    tipsKey: 'gpt-image-2-6',
    route: 'generate',
    // The default image seat until 2026-11-16, when Seedream 5.5 took it (Eric).
    tier: 'specialist',
    label: 'GPT Image 2.6 Sunburst',
    kind: 'image',
    ...caps('gpt-image-2-6-sunburst'),
    notes: 'THE QUALITY GPT IMAGE SEAT — OpenAI\'s most capable image model, same price as Flare, deliberately SLOWER. Route here for polish over realism: designed graphics, dense in-image text and layout, and multi-reference edits where every reference must survive into one frame. Explore on Flare, finish on Sunburst.',
  },
  {
    id: 'flux-3',
    tipsKey: null,
    route: 'generate',
    tier: 'specialist',
    // Black Forest Labs' FLUX 3 Image, replacing FLUX.2 Max 2026-10-23 (Eric).
    label: 'FLUX 3 Image',
    kind: 'image',
    ...caps('flux-3'),
    notes: 'The premium less-filtered image seat: photoreal frames, precise layout and in-image text, at its loosest safety setting, which can still reject a prompt. Auto-routes to its edit endpoint when references are present.',
  },
  {
    id: 'seedream-5-5',
    tipsKey: null,
    route: 'generate',
    tier: 'default',
    // ByteDance's Seedream 5.5 on BytePlus ModelArk direct, replacing Seedream
    // 5 Lite and taking the default image seat from Sunburst, 2026-11-16 (Eric:
    // "there's no comparison in Fidelity for video frames and realistic looking
    // images"). Stored 5 Lite ids migrate through RETIRED_MODELS.
    label: 'Seedream 5.5',
    kind: 'image',
    ...caps('seedream-5-5'),
    notes: 'DEFAULT IMAGE MODEL — the realism seat: photoreal people, places and products, and start and end frames for video, where it holds fidelity better than the GPT Image seats. Cheaper than every other seat at full quality (GPT Image on its low and medium tiers costs less) and less filtered, though it can still reject a prompt. Renders a TRANSPARENT background on request (backgroundMode). Go to Sunburst for designed graphics and dense in-image text.',
  },
  {
    id: 'seedance-2',
    tipsKey: 'seedance',
    route: 'generate',
    tier: 'specialist',
    label: 'Seedance 2.0',
    kind: 'video',
    ...caps('seedance-2'),
    audioRefNeedsCompanion: true,
    notes: 'The lower-cost Seedance seat through native 4K (Pro), with the same physics, effects and scale strengths; shorter takes, fewer references, no timestamps. VIDEO-ONLY. A bare "seedance" still resolves here for older CLIs that expect 4K.',
  },
  {
    id: 'seedance-2.5',
    tipsKey: 'seedance-2-5',
    route: 'generate',
    tier: 'default',
    label: 'Seedance 2.5',
    kind: 'video',
    ...caps('seedance-2.5'),
    // No companion requirement — audio-only references are one of the things
    // the second seat actually buys.
    notes: 'DEFAULT VIDEO MODEL — the strongest seat for physics, effects, scale and hero shots, and the only Seedance that takes long single takes, many references, audio-only references and integer-second timestamps. Generate directly through native 4K (Pro), or finish a selected 480p draft at 1080p or 4K. The final is billed separately at full duration. LENGTH is the price dial — quote long takes first. VIDEO-ONLY. Timestamp grammar and the edit/extend words that make the provider reclassify and fail a generation are in slates-prompting-seedance-2-5.',
  },
  {
    id: 'seedance-2.5-edit',
    tipsKey: 'seedance-2-5-edit',
    route: 'edit',
    tier: 'default',
    label: 'Seedance 2.5 Edit',
    kind: 'video',
    // Takes reference images (subject swaps, location swaps, painted Video Brush masks) on BytePlus and EvoLink.
    ...caps('seedance-2.5-edit'),
    notes: 'DEFAULT VIDEO EDIT MODEL — the flagship video-to-video edit seat: takes the source clip plus reference images (character swaps, location swaps, painted Video Brush masks), reaches longer clips than the other edit engines, and edits audio on the same row (re-voice, re-accent, translate with re-fitted lips, replace BGM). Set seedanceFace: true when an AI character face is visible; real-person footage that the Face route rejects goes to Kling O3 Edit. Costs about 1.2x a plain 2.5 generation of the same length: an edit bills at twice the reduced video-reference rate.',
  },
  {
    id: 'kling-v3',
    variants: ['kling-v3.0-std', 'kling-v3.0-pro', 'kling-v3.0-omni', 'kling-v3.0-omni-pro'],
    tipsKey: 'kling',
    route: 'generate',
    tier: 'specialist',
    label: 'Kling 3.0',
    kind: 'video',
    // Family-level fact — caps are identical across std/pro/omni/omni-pro.
    ...caps('kling-v3.0-std'),
    notes: 'THE COST-EFFECTIVE SEAT — strong start-frame adherence (identity, layout, text), acting, dialogue and lip-sync; pick it when the budget matters and the shot is a performance or a start-frame animation. Kling is also the ONLY engine behind the Motion Transfer and Lip Sync tools.',
  },
  {
    id: 'kling-v3-edit',
    variants: ['kling-v3.0-omni-edit', 'kling-v3.0-omni-pro-edit'],
    tipsKey: 'kling-edit',
    route: 'edit',
    tier: 'specialist',
    label: 'Kling O3 Video Edit',
    kind: 'video',
    // Family-level fact; 4 = combined subject elements + style refs per edit.
    ...caps('kling-v3.0-omni-edit'),
    notes: 'VIDEO-TO-VIDEO EDIT, the real-person and bit-exact-audio specialist: takes element/style reference images and its keepAudio preserves the original audio verbatim. Route here for real-person footage Seedance\'s face policy rejects, or when bit-exact original audio is required. One instruction beat per pass — multi-beat prompts get under-executed.',
  },
  {
    id: 'kling-v4.0',
    tipsKey: 'kling',
    route: 'generate',
    tier: 'specialist',
    // Added 2026-10-23 beside Kling 3.0, which stays the Kling seat (Eric). One
    // row: no Standard/Pro split. No reference caps: fal's reference-to-video
    // for 4.0 is not sold, so `caps()` returns nulls and the composer refuses
    // references. Start/end FRAMES are unaffected.
    label: 'Kling 4.0',
    kind: 'video',
    ...caps('kling-v4.0'),
    notes: 'The newest Kling, for single takes longer than Kling 3.0 reaches. Dearer per second and slower than 3.0, and on the same start frame 3.0 Pro won on camera and feel, so Kling 3.0 stays the Kling seat for everything else. Sound is always on at no extra cost. Start frame with an optional last frame, multi-shot sequences, or text alone; no reference images. VIDEO-ONLY.',
  },
  {
    id: 'omni-flash-1-2',
    tipsKey: 'omni-flash',
    route: 'generate',
    tier: 'specialist',
    // Gemini Omni Flash 1.2 replaced 1.1 on 2026-11-10 (Eric), seat for seat;
    // stored 1.1 ids migrate through RETIRED_MODELS. Caps are Google's (the
    // narrower rung): 6 reference images, reference videos by output length.
    label: 'Gemini Omni Flash 1.2',
    kind: 'video',
    ...caps('omni-flash-1-2'),
    notes: 'Google\'s video model with native synced audio in the same pass; 1080p and 4K are upscales of its 720p render. Takes a start frame with an optional last frame, or reference images plus short reference videos that carry a likeness (their audio is ignored), with no audio references. Describe each input\'s role in plain words; it reads no tags. It cuts between shots by default, so ask for a single shot. Route here for cheap takes with sound and reference-driven character consistency; H3 and H3 Max Turbo cost less per second. VIDEO-ONLY. Hero-shot quality against Seedance is not yet measured.',
  },
  {
    id: 'omni-flash-1-2-edit',
    tipsKey: 'omni-flash-edit',
    route: 'edit',
    tier: 'specialist',
    label: 'Omni Flash 1.2 Edit',
    kind: 'video',
    // 0: prompt + source clip ONLY — no element/style refs on this endpoint.
    ...caps('omni-flash-1-2-edit'),
    notes: 'VIDEO-TO-VIDEO EDIT, prompt-only specialist. Footage-synced prop, effect, environment and lighting swaps when no reference photo or mask is needed; its top resolution tiers are upscales; it does not edit voices. Takes NO reference images — identity swaps and Video Brush masks go to Seedance 2.5 Edit (default) or Kling O3 Edit. Fidelity is EARNED by prompt discipline; the exact form is in slates-prompting-omni-flash.',
  },
  {
    id: 'minimax-h3',
    tipsKey: 'minimax-h3',
    route: 'generate',
    tier: 'specialist',
    label: 'MiniMax H3',
    kind: 'video',
    ...caps('minimax-h3'),
    // fal's reference-to-video refuses an audio-only reference: "Audio cannot
    // be the only reference input; provide at least one reference image or
    // video with it." Same behavioural rule as Seedance 2.0.
    audioRefNeedsCompanion: true,
    notes: 'THE AUTHORED-AUDIO SEAT — reach for H3 when the sound is part of the shot rather than a switch on it: synchronised dialogue, scene sound and an audience-only score directed as three separate layers in ONE pass, across eleven languages. Kling and Seedance treat audio as on/off. Only H3 also carries a DECLARED REFERENCE RELATIONSHIP (kept whole, partly kept, transferred, or a loose echo). VIDEO-ONLY. Its top two resolution tiers are UPSCALES of the native render, not larger generations — judge at native and upscale in post. Reference images past the fifth are a PAID key dimension: pass referenceImages when quoting.',
  },
  {
    id: 'minimax-h3-max',
    tipsKey: 'minimax-h3',
    route: 'generate',
    tier: 'specialist',
    label: 'MiniMax H3 Max',
    kind: 'video',
    // References landed 2026-09-09 when the "h3-max/reference-to-video returns
    // 404" claim was retired against the fetched schema (caps come from
    // model-capabilities.ts; the rip is second-brain/business/projects/slates/
    // provider-docs/fal-minimax-h3-openapi-schemas.md, section 6).
    ...caps('minimax-h3-max'),
    // Quoted off THAT endpoint's reference_audio_urls description, not copied
    // from the base row: "Audio cannot be the only reference input; provide at
    // least one reference image or video with it."
    audioRefNeedsCompanion: true,
    notes: 'THE SPEED SEAT, dearer than base H3 at 768p and equal at 480p — never the cheap H3 and never the default. A post-train of the H3 weights: MEASURED 2026-08-27 at about 12x faster than base H3 on the same prompt and params, queue to finished file, plus a thin vendor-reported quality edge. It tops out at a 1080p refinement of its 768p render. It takes the same omni-reference set as base H3 and animates start and end frames — but not both in one call, the same as base H3: frames and references go to different endpoints. Never describe this row as taking no image or reference input. Route here when a fast turnaround on text-to-video or a start-frame shot is worth the premium.',
  },
  {
    id: 'minimax-h3-max-turbo',
    tipsKey: 'minimax-h3',
    route: 'generate',
    tier: 'specialist',
    label: 'MiniMax H3 Max Turbo',
    kind: 'video',
    // Added 2026-09-29. No reference caps: fal publishes text-to-video and
    // image-to-video for Turbo and its reference-to-video returns 404, so
    // `caps()` returns nulls and the composer refuses references.
    ...caps('minimax-h3-max-turbo'),
    notes: 'THE BUDGET SEAT of the MiniMax family: a second post-train of the H3 weights, billed at half H3 Max\'s rate at every tier. Its 1080p is a refinement of the native 768p render, not a native 1080p generation. INPUTS ARE FRAMES, NOT REFERENCES: text-to-video and start/end frames only, with no reference endpoint, so reference-driven consistency goes to H3 Max or base H3. Route here for drafts, volume and cheap coverage, then re-run the keeper on H3 Max or a hero seat.',
  },
  {
    id: 'happywan',
    tipsKey: 'happywan',
    route: 'generate',
    tier: 'specialist',
    label: 'HappyWan',
    kind: 'video',
    // 50 images + 10 videos (45s total, 24-60 fps) + 10 audio (45s total), 70 files max.
    ...caps('happywan'),
    notes: 'Alibaba\'s flagship all-in-one video model, added 2026-12-07: extended single-pass takes with native dialogue, sound effects and music, sound on or off, and no server-side prompt rewriting. First frame, last frame, or both, or heavy multimodal references across images, videos and audio cited as Image N / Video N / Audio N (audio-only allowed); frames and references never mix. Reference video seconds bill on top of the output. Route here for long single-pass takes, timed multi-shot scenes and reference-heavy shots on a budget; Seedance 2.5 stays the default. VIDEO-ONLY.',
  },
  {
    id: 'muse-video-2',
    tipsKey: 'muse-video-2',
    route: 'generate',
    tier: 'specialist',
    label: 'Muse Video 2',
    kind: 'video',
    ...caps('muse-video-2'),
    notes: 'Sound always on. Route here for cloned-voice dialogue, lip sync to a supplied track, character-sheet casts and motion copied from a clip. Seedance 2.5 stays the default and takes previs. VIDEO-ONLY.',
  },
  {
    id: 'muse-video-2-edit',
    tipsKey: 'muse-video-2',
    route: 'edit',
    tier: 'specialist',
    label: 'Muse Video 2 Edit',
    kind: 'video',
    ...caps('muse-video-2-edit'),
    notes: 'VIDEO-TO-VIDEO EDIT with voice or music clips: restyles and whole-clip changes, new audio unless kept.',
  },
  {
    id: 'muse-video-2-continue',
    tipsKey: 'muse-video-2',
    route: 'edit',
    tier: 'specialist',
    label: 'Muse Video 2 Continue',
    kind: 'video',
    ...caps('muse-video-2-continue'),
    notes: 'CONTINUES A CLIP from its last frame, carrying its sound, people and place; returns only the new footage.',
  },
  {
    id: 'magi-2',
    tipsKey: 'magi-2',
    route: 'generate',
    tier: 'specialist',
    label: 'MAGI-2',
    kind: 'video',
    // 1080p only; 10 images + 5 videos + 5 audio, each clip 2-30s, 30s per type.
    ...caps('magi-2'),
    notes: "First on Artificial Analysis image-to-video that day, level with Seedance 2.5 inside the confidence interval, at a small fraction of its price per second. 1080p only, sound on or off. Start frame with an optional end frame, or references across images, videos and audio, each named in the prompt by what it shows; frames and references never mix, and references add nothing to the bill. Route here for small, cheap image-to-video jobs. Seedance 2.5 stays the default and runs the main workflow (draft, edit, upscale), and a Blender previs blocking always goes to Seedance 2.5 (MAGI-2 ignored one in our 2026-11-26 test). VIDEO-ONLY.",
  },
  {
    id: 'seed-audio-1.5',
    tipsKey: 'seed-audio',
    route: 'generate',
    tier: 'default',
    label: 'Seed Audio 1.5',
    kind: 'audio',
    // ONE image XOR up to 6 audio clips — the two inputs are mutually exclusive.
    ...caps('seed-audio-1.5'),
    notes: 'DEFAULT audio model — the one-pass SCENE workhorse: dialogue, SFX and ambience together from plain description. Route here for continuity beds, room tone, crowd and nature soundscapes, and multi-speaker scenes. AUDIO-ONLY. Takes one image XOR audio reference clips, never both. Prompt form and the length rule are in slates-prompting-seed-audio.',
  },
  {
    id: 'eleven-sfx',
    tipsKey: 'eleven-sfx',
    route: 'generate',
    tier: 'specialist',
    label: 'ElevenLabs Sound Effects v2',
    kind: 'audio',
    ...caps('eleven-sfx'),
    notes: 'ONE-SHOT SOUND EFFECT with an EXACT duration — route here for a single hit that must land on a frame (door slam, whoosh, impact, UI blip) or for a seamless loop. AUDIO-ONLY. For layered scenes with dialogue or room tone, seed-audio-1.5 does it in one pass instead.',
  },
  {
    id: 'seed-tts-3',
    tipsKey: 'seed-tts-3',
    route: 'generate',
    tier: 'specialist',
    label: 'Seed TTS 3.0',
    kind: 'audio',
    ...caps('seed-tts-3'),
    notes: 'DEFAULT FOR PRESET SPEECH — choose a voiceId from slates_list_voices. Use Audio Tags and voiceInstruction for delivery. Billed per character. Cloning is temporarily gated. Use inworld-tts-2 for cloning or voice design.',
  },
  {
    id: 'inworld-tts-2',
    tipsKey: 'inworld-tts-2',
    route: 'generate',
    tier: 'specialist',
    label: 'Inworld Realtime TTS-2',
    kind: 'audio',
    ...caps('inworld-tts-2'),
    notes: 'VOICE CLONING AND DESIGN — use voiceReferenceAssetId for a temporary clone with no setup fee, or voiceDescription to design from words. Speech bills per character. Use seed-tts-3 for preset narration.',
  },
]

/**
 * One default per lane, asserted where the data is declared. Two rows both
 * reading "DEFAULT" is exactly the drift `tier` exists to make impossible, and
 * a lane with no default leaves an agent (and slates-web) nothing to lead with.
 */
for (const kind of ['image', 'video', 'audio'] as const) {
  for (const route of ['generate', 'edit'] as const) {
    const lane = MODEL_FACTS.filter((f) => f.kind === kind && f.route === route)
    if (lane.length === 0) continue
    const defaults = lane.filter((f) => f.tier === 'default').map((f) => f.id)
    if (defaults.length !== 1) {
      throw new Error(
        `MODEL_FACTS: ${kind}/${route} must have exactly one tier: 'default' row, found ${defaults.length}` +
          (defaults.length ? ` (${defaults.join(', ')})` : '')
      )
    }
  }
}

/**
 * The one `default` seat for a kind and route, READ from `tier`.
 * Anything that needs "the default image model" calls this instead of naming
 * one: the op surface and slates-web both hand-typed nano-banana-2 for six days
 * after the app picker moved to Sunburst.
 */
export function defaultModelFor(
  kind: ModelFact['kind'],
  route: ModelFact['route'] = 'generate'
): string {
  const fact = MODEL_FACTS.find((f) => f.kind === kind && f.route === route && f.tier === 'default')
  if (!fact) throw new Error(`MODEL_FACTS: no default ${kind} seat on the ${route} route`)
  return fact.id
}

/**
 * The seat a built-in tool renders on when its caller names no model. Resolves
 * `TOOL_SEAT` (generation-policy.ts, THE home): `'default-image'` follows the
 * default image seat above, a model id pins the tool. The desktop resolves the
 * same table through its generated mirror, so an op description, the skill
 * partial and the handler that bills cannot name different models.
 */
export function toolModelFor(tool: BuiltInTool): string {
  const seat = TOOL_SEAT[tool]
  return seat === DEFAULT_IMAGE_SEAT ? defaultModelFor('image') : seat
}

const FACT_BY_ID = new Map(MODEL_FACTS.map((m) => [m.id, m]))

// A pinned tool seat must be a live image model, or the tool quotes and fires
// an id nothing can render. Asserted at load, like the one-default-per-kind rule.
for (const [tool, seat] of Object.entries(TOOL_SEAT)) {
  if (seat !== DEFAULT_IMAGE_SEAT && FACT_BY_ID.get(seat)?.kind !== 'image') {
    throw new Error(`TOOL_SEAT: ${tool} is pinned to "${seat}", which is not an image model in MODEL_FACTS`)
  }
}

/**
 * Routing prose for one lane, generated from the SSOT.
 *
 * THE ONE RENDERER. The Studio Agent's system prompt, the MCP server's
 * instructions and the generate/edit ops' `model` descriptions all call this —
 * so "never restate model routing in an op description" (slates-mcp/CLAUDE.md)
 * is now enforced by there being nothing to restate. Before this, the video op
 * carried 1,282 characters of hand-written routing that repeated MODEL_FACTS
 * phrase for phrase ("SECOND SEAT", "AUTHORED-AUDIO", "never the default"),
 * in the same file that forbids exactly that.
 */
export function describeRouting(
  kind: ModelFact['kind'],
  route: ModelFact['route'] = 'generate'
): string {
  return MODEL_FACTS.filter((f) => f.kind === kind && f.route === route)
    .map((f) => `${f.label}: ${f.notes}`)
    .join('\n')
}

/**
 * The fact a registry row reads: its own, or a family fact naming it in `variants`. Never a prefix guess:
 * an edit model's key (`seedance-2-5-edit`) extends a generation model's id and would read as that model.
 */
export function getModelFact(id: string): ModelFact | undefined {
  return FACT_BY_ID.get(id) ?? MODEL_FACTS.find((f) => f.variants?.includes(id))
}

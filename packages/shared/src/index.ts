export * from './auth.js'
export { mapClientFamily, setAgentSurface } from './clients/client-family.js'
export { SlatesCloudClient, DEFAULT_CLOUD_BASE_URL, resolveCloudBaseUrl, isAllowedCloudBaseUrl, neverLeft, resetCloudFailoverState, type SlatesCloudClientOptions, type SlatesCloudRequestOptions, type SlatesUserInfo, type CreditsBalance, type ModelRegistryResponse } from './clients/cloud.js'
export { SlatesAccount, NoSlatesAccountError } from './clients/account.js'
export { SlatesDesktopClient, endDesktopSession, setDesktopClientIdentity, type DesktopHealth } from './clients/desktop.js'
export { BRAIN_SHAPE, SKILLS } from './skills/content.js'
export { BRAIN_CACHE, brainFiles, clearServedBrain, refreshServedBrain, servedBrain, useBrainSource, type LockedGuide, type ServedBrain } from './skills/served.js'
export { myBrainProblems, type BrainShape, type MyBrainProblem } from './skills/brain-check.js'
export { parseSkillMetadata, stripGuideSources, type SkillMetadata } from './skills/metadata.js'
export { MY_BRAIN_RULES, myBrainLearning, myBrainLessons, remember, setMyBrainLearning, type MyBrainLesson, type RememberInput, type RememberResult } from './skills/my-brain-write.js'
export { ARCHIVE_AFTER_DAYS, archiveUnused, archiveUnusedDaily, brainSkills, loadMyBrain, myBrainDir, myBrainPreload, noteUsed, MY_BRAIN_PRELOAD_CHARS, type Brain } from './skills/my-brain.js'
export * as operations from './operations/index.js'
// Every host turns raw tool arguments into an op call through these, so the schema applies everywhere.
export { flattenZodError, parseOperationInput, prepareOperation, runOperation, type ParsedInput, type PreparedOperation } from './operations/parse-input.js'
export { ALL_OPERATIONS, VIDEO_MODELS, AUDIO_MODELS, IMAGE_MODELS, TTS_MODEL, TTS_MODELS, isTtsModel, ttsMaxCharactersFor, defaultContext, GuideNotReadError, OperationCancelledError, type Operation, type OperationContext, type OperationResult, type OperationAnnotations, type OperationTier, type OperationGroup, type TtsModel } from './operations/index.js'
export { currentName, OLD_NAMES, operationNamed, withCurrentNames, type NamedOperation, type OldName } from './operations/index.js'
// The spend thresholds the DESKTOP and the SKILLS both quote. `CONFIRM_CREDITS`
// is the op-level confirm gate; `DEVIATION_FACTOR` is the Studio Agent's
// re-ask multiplier, which lived only in `loop.ts` while `slates-cost-discipline`
// told the agent a different number. One home, both readers.
export { CONFIRM_CREDITS, DEVIATION_FACTOR, WORKING_METHOD_TOPIC } from './operations/index.js'
// The ONE mention/colour grammar the op pre-flight and the desktop Studio Agent guard both call (no second copy to drift).
export { hasRawAnchoredImageMention, isStandaloneHexColorTag, isBlockingVideoRef } from './operations/index.js'
// 🚨 THE ONE SCHEMA RENDERER + the tier/annotation tables. The desktop rendered
// `$refStrategy:'none'` and the MCP server rendered `openApi3`, so surface
// parity was proven of the ID SET and unproven of the BYTES. Both call this now.
export {
  toolDefinitions, toolDefinition, groupFor, tierFor,
  OPERATION_GROUPS, GROUP_SUMMARY, STARTUP_TOOL_IDS, type ToolDefinition,
} from './operations/index.js'
// Model routing/prompting facts — the SSOT the desktop Studio Agent system
// prompt derives its MODEL ROUTING doctrine from (kind: image | video | audio,
// default/premium/niche notes). Edit model-facts.ts, never prose copies.
export {
  MODEL_FACTS, getModelFact, multimodalRefSummary, multimodalRefModels,
  // THE routing renderer — the system prompt, the MCP instructions and the
  // generate ops all call this one function, so routing prose exists once.
  describeRouting,
  // Mirrored in slate/src/shared/pricing.ts — see the constant's own header for
  // why the mirror exists and why it must never drive a prompt rewrite.
  SEEDANCE_TASK_INTENT_WORDS, seedanceTaskIntentWords,
  type ModelFact,
} from './prompts/model-facts.js'
// Model CAPABILITY SSOT — what each model will ACCEPT (aspect ratios incl.
// per-provider overrides, video resolutions, duration windows, reference caps).
// `slate/src/shared/pricing.ts` spreads these into every MODEL_REGISTRY entry;
// the op surface validates against them and GENERATES its `.describe()` prose
// from them. Never hand-type a capability fact an LLM will read.
export {
  MODEL_CAPABILITIES, ALL_ASPECT_RATIOS, AGENT_ROUTE_PROVIDER,
  getModelCapability, aspectRatiosFor, videoResolutionsFor, defaultVideoResolutionFor,
  durationsFor, durationValuesFor, aspectRatioUnion, videoResolutionUnion, durationBounds,
  checkAspectRatio, checkVideoResolution, checkDuration, checkReferenceShape,
  checkVideoParams, checkReferenceSeconds, checkFramesWithReferenceMedia, billedReferenceSeconds, referenceClipInBounds, referenceSecondsBounds,
  REFERENCE_SECONDS_TOLERANCE, maxIngredientImagesFor, aspectRatioApplies,
  maxReferenceVideosFor, lastFrameMaxSecondsFor,
  previsModelIssue, draftFinishResolutionsFor, supportsFinishableDraft,
  KLING_V4_5_PROMPT_LIMITS, kling45PromptWeight,
  describeAspectRatios, describeVideoResolutions, describeDurations, describeReferenceImageCaps,
  type AspectRatio, type VideoResolution, type ModelCapability,
  type DurationCapability, type VideoResolutionCapability, type ReferenceSecondsVerdict,
  NB3_RESOLUTIONS, NB3_UPSAMPLE_RESOLUTIONS, NB3_STUDIO_ASPECT_RATIOS, NB3_IMAGE_TOKENS, NB3_OUTPUT_TOKEN_USD_PER_M,
  NB3_MEDIUM_ALLOWANCE_USD, NB3_HIGH_ALLOWANCE_USD, NB3_SVG_ALLOWANCE_USD, NB3_V2I_ALLOWANCE_USD,
  NB3_LAYER_MIN, NB3_LAYER_MAX, NB3_LAYER_DEFAULT, NB3_SEGMENT_MIN, NB3_SEGMENT_MAX,
  NB3_PERCEPTION_TASKS, NB3_SEGMENT_PLACEMENTS, ANTIGRAVITY_IMAGE_ASPECT_RATIOS,
  nb3UpsampleCostKey, nb3LayersCostKey, nb3SegmentCostKey, nb3SvgCostKey, nb3VideoToImageCostKey, nb3PerceptionCostKey,
  nb3ImageCogs, nb3UpsampleCogs, nb3LayersCogs, nb3SegmentCogs, nb3SvgCogs, nb3VideoToImageCogs, nb3PerceptionCogs,
  type Nb3Resolution, type Nb3UpsampleResolution,
} from './prompts/model-capabilities.js'
// 🚨 AGENT GUIDANCE SSOT — the working method, the hard rules and the guide
// index, as ONE string both surfaces consume: the desktop Studio Agent's whole
// system prompt (slate/src/main/studio-agent/context.ts) and the MCP server's
// `instructions`. Neither may author doctrine prose of its own; the guidance
// layer drifted for exactly as long as it had no single home.
//
// Exported from the ROOT barrel only, never from ./prompts — that subpath is
// bundled by the desktop RENDERER and must stay small and Node-free, and this
// module pulls in the whole embedded SKILLS record.
// Only what a CONSUMER calls. `buildSkillIndex`, `WORKING_METHOD` and
// `HARD_RULES` are used inside agent-doctrine.ts and by nothing else, so they
// stay off the public surface — an export nothing calls is an export nothing
// keeps honest, which is why `buildModelRouting` was deleted rather than left
// here "in case".
export { buildAgentDoctrine, buildMcpInstructions, ROUTER_NOTICE, type AgentSurface } from './prompts/agent-doctrine.js'
export { truncateText } from './truncate-text.js'
export { BRAIN_ROUTER, DIRECTOR_CARD, MY_BRAIN_TOPIC, PLAYBOOKS } from './prompts/brain.js'
// Banned prompt tokens — EXTRACTED from the skills' own never-use lists and
// inlined into the generate ops' descriptions. Enforcement of "load the guide"
// that the model cannot skip, because a description is always in context.
export {
  // BANNED_PROMPT_TOKENS + describeBannedTokens: the lockstep checker and the
  // ops. findBannedTokens: the eval harness scorer. bannedTokenWarning: the ops.
  // `bannedTokensFor` is internal to the module and stays there.
  BANNED_PROMPT_TOKENS, describeBannedTokens,
  findBannedTokens, bannedTokenWarning,
  // refusableBannedTokens: the desktop Studio Agent loop's pre-spend refusal
  // (slate studio-agent/guards.ts) — the checkable subset, honouring each
  // block's call-shape limit.
  refusableBannedTokens,
  // Per-model lists — the 13 skills the two cross-model lists never covered.
  bannedTokensForSkill, describeBannedTokensForSkill,
  type BannedToken, type BannedTokenScope, type BannedTokenCondition,
} from './prompts/banned-tokens.js'
// 🚨 CRAFT CARDS — the POSITIVE half of the guide, extracted from the skills'
// own `@card` blocks and delivered on the estimate result. The eval scorer reads
// CRAFT_CARDS to build its lever vocabulary, so the assertion can never be
// scored against a hand-retyped word list.
export { CRAFT_CARDS, CRAFT_CARD_CEILING, craftCard, craftCardOf, describeCraftCard, oversizedCraftCards } from './prompts/craft-cards.js'
// Per-model prompting tips — the SSOT for the desktop "See prompting tips"
// modals. The desktop renders these; it never hand-writes tips content.
export { PROMPTING_TIPS, getPromptingTips, type PromptingTipsEntry, type PromptingTipCard, type PromptingTipsKey } from './prompts/prompting-tips.js'
export { SLATES_API_URL, SLATES_API_FALLBACK_URL } from './api-url.js'
export { APP_MANUAL, appManualIndex, appManualSections, manualReader } from './manual/index.js'
// Version handshake: the two published entry points tell the agent and the
// terminal when a newer package is out. See update-check.ts for the design.
export { UPDATE_CACHE_FILE, compareVersions, cachedLatestVersion, refreshLatestVersion, updateNotice } from './update-check.js'

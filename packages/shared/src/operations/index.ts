// Barrel + external-contract anchors for `@slatesvideo/shared/operations`.
// Cohesive operation domains live in sibling `ops-*.ts` modules.
import { truncateText } from '../truncate-text.js'
import { withApprovedAccount } from './approved-account.js'
import { OLD_NAMES, currentName, oldName } from './old-names.js'
import { GROUP_SUMMARY, OPERATION_GROUPS, annotate, groupFor, nearestTools, searchTools, tierFor, toolDefinitions } from './surface.js'
import { z } from 'zod/v3'
import { blenderDocs, blenderExecute, blenderRenderBlocking, blenderScene, blenderStatus } from './ops-blender.js'
import { type ImageModelId } from './image-keys.js'
import { type Operation, type OperationAnnotations, type OperationGroup, type OperationTier, ok } from './op-contract.js'
import { editImage, extractGridCells } from './ops-edit-image.js'
import { estimateGenerationCost, getCreditBalance, getMe, listAvailableModels } from './ops-estimate.js'
import { generateImage } from './ops-gen-image.js'
import { editVideo, getGenerationStatus, listGenerations, trimVideo } from './ops-edit-video.js'
import { generateAudio, listVoices } from './ops-gen-audio.js'
import { generateVideo } from './ops-gen-video.js'
import { getPromptingGuide, rememberInMyBrain } from './ops-guides.js'
import { batchUpdateFrames, breakDownReference, copyLibraryItemToProject, createLibraryItem, deleteLibraryItem, deleteScene, deleteShot, deleteStoryboard, exportTemplate, getProductPage, getReferenceBreakdown, getTemplate, importProduct, importTemplate, listLibrary, manageLibraryCategory, reorderScenes, updateFrame, updateLibraryItem, updateScene, updateStoryboard } from './ops-library-templates.js'
import { previsBake, previsCreate, previsGet, previsPatch } from './ops-previs.js'
import { connectChatGpt, copyAssetsToProject, createFolder, deleteAsset, deleteFolder, exportAssets, generateAntigravityImage, generateCharacterIdentity, generateChatGptImage, generateEnvironmentPlate, getChatGptStatus, listAssets, listFolders, listPins, lookAtAssets, moveAssetsToFolder, moveAssetsToProject, moveEntityToProject, pinReferences, renameFolder, saveExternalImage, setAssetFavorite, setFolderCover, unpinReference, updateAsset, uploadReferenceImage } from './ops-assets.js'
import { addFrame, addScene, createProject, createStoryboard, deleteProject, getPack, getProject, getProjectDirectory, getStoryboardWithFrames, listPacks, listProjects, listStoryboards, openSampleProject, relocateProject, setProjectPack, undoRelocateProject, updateProject } from './ops-projects.js'
import { checkShotTake, editCut, finishDrafts, generateFromShots, getBoardProgress, getCutDraftStatus, quoteBoard, quoteDrafts } from './ops-board-generate.js'
import { breakScriptIntoShots, changeScriptSection, changeScriptSuggestions, createScriptVariation, getScriptDocument, getScriptSections, getScriptSuggestions, getScriptUses, getShotInputs, makeShotFromScript, mergeScene, pasteScript, previewScriptVariation, proposeScriptMarkdown, proposeShotBreakdown, readScriptMarkdown, reuseShotTake, splitScene, writeScriptDocument } from './ops-script.js'
import { createShot, duplicateShot, getShot, listShots, mergeShots, refileTake, splitShot, splitTake, updateShot, usePicturesAsFirstFrames } from './ops-shots.js'
import { coverWords, cutByTranscript, cutToBeats, editAssetTranscript, editBeatGrid, findBeats, fitMusic, getAssetTranscript, getBeatGrid, makeFirstCut, putBackWords, transcribeAsset } from './ops-captions-speech.js'
import { addClipToTimeline, addStockSfx, applyAudioPreset, applyVoice, autoCalibrateEffect, autoDuck, copyEffects, editVoice, fixSoundSides, getAutoDuck, getTimelineLoudness, isolateVoice, levelDialogue, listSavedVoices, listStockSfx, reorderClips, saveMySfx, saveVoice, syncAudioWaveform } from './ops-timeline-audio.js'
import { addTimelineTrack, addTransition, editTimelineClips, manageTimelineMarker, removeTimelineTrack, removeTransition, setClipKeyframes, updateClip, updateTimelineSettings, updateTimelineTrack, updateTransition } from './ops-clip-edit.js'
import { addMovement, autoColourClip, cleanUpDialogue, closeTimelineGaps, copyClips, exportLook, freezeFrame, getReviewPacket, imageStudio, listLooks, manageLook, matchColour, matchLoudness, pasteClipSettings, punchIn, readColour, repeatTimelineClip, resolveReviewNote, slideClip, stabilizeClip, stretchTimelineClip, upscaleImage } from './ops-clip-finishing.js'
import { addAdjustmentLayer, createCompoundClip, decomposeCompoundClip, deleteMotionTrack, editWhipPans, extractVideoFrame, findWhipPans, getSubjectMask, getWhipPans, joinOnWhip, listMotionTracks, maskSubject, pinClipToTrack, repairDroppedFrames, scanDroppedFrames, setCameraShake, setMotionBlur, setOpticalFlow, trackMotion } from './ops-masks-tracking.js'
import { addCaptions, addHtmlClip, addImageOverlay, addTextClip, checkComposition, exportCaptions, getHtmlClipParts, importSubtitles, listMotionBlocks, patchHtmlClip, placeMoments, searchSpoken, updateHtmlClip, updateOverlayClip } from './ops-overlays-html.js'
import { cancelExportBatch, editVariantSlots, editVariants, exportCuts, exportSound, exportVideo, getExportBatch, getRecipe, getReframeReport, getVariantGrid, getVariants, reframeClip } from './ops-variants-export.js'
import { editV2vPass, evaluateSplitTestWinner, exportGoogleAdsEditorCsv, findWinningAds, getDiagnosticsStatus, getMyAdResults, listV2vPasses, listVisualQaRuns, listWinningAdNiches, moreLikeThis, planSplitTest, quoteV2vPasses, runV2vPasses, setRecipeVerdict, v2vPassesToVariants, visualQaRecordRound, visualQaSample } from './ops-ads-review.js'
import { applyTimeline, attachClips, fitBox, getAudioAnalysis, getPlaybackHealth, linkClips, listBlueprints, listTimelineCheckpoints, muteClips, placeObjectWipe, probeTimeline, reloadWindow, removeTimelineClips, renderTimelineFrames, rippleToFrame, timelineChanges, timelineCheckpoint, timelinePutBack, timelineRestore } from './ops-timeline-perception.js'
import { controlRecording, deleteRecording, exportTimelineXml, findMissingFiles, getRecorder, getTimeline, importTimeline, listTimelines, revealFile, saveTimeline, startRecording } from './ops-timeline-read.js'
import { getManualPicture, getView, highlightControl, setView } from './ops-view.js'
import { getAppSettings, getAsset, getComposer, getSelection, getSpendLimits, getUsage, getWorkspaceState, linkAssetSource, reorderDock, setAppSettings, setComposer, setSelection, setSpendLimits } from './ops-workspace.js'
import { AUDIO_MODELS as CORE_AUDIO_MODELS } from './audio-keys.js'
import { IMAGE_MODELS as CORE_IMAGE_MODELS } from './image-keys.js'
import { CENTS_PER_CREDIT as CORE_CENTS_PER_CREDIT } from './op-contract.js'
import { VIDEO_MODELS as CORE_VIDEO_MODELS } from './video-keys.js'

// External-contract anchors (read directly by slates-api rate-mirror-check.mjs,
// slates-web llm-docs extract-facts.mjs, and scripts/build-plugins.mjs).
// Verified equal to `leaf modules` at module load so they can never drift silently.
const CENTS_PER_CREDIT = 3 // peg: 1 credit = 3¢ billed = 2¢ COGS (mirror of slates-api)

// ── Video model vocabulary ──────────────────────────────────────
//
// Declared HERE, above every op, because both `slates_estimate_generation_cost`
// and `slates_generate_video` build their Zod schemas from it at module load —
// and a schema is evaluated in source order, so a list declared below the first
// op that reads it is a temporal-dead-zone crash, not a lint nit.

// Exported: the exact `model` ids slates_generate_video accepts — consumed
// by the desktop Studio Agent system prompt (SSOT; never restate these ids
// in prose that can drift).
export const VIDEO_MODELS = [
  'seedance-2',
  'seedance-2.5',
  'seedance-2.6',
  'seedance-2.6-flash',
  'kling-v4.5',
  'omni-flash-1-2',
  'happywan',
  'muse-video-2',
  'magi-2',
  'minimax-h3',
  'minimax-h3-max',
  'minimax-h3-max-turbo',
] as const

// ── Audio ───────────────────────────────────────────────────────

// Exported: the exact `model` ids slates_generate_audio accepts — consumed
// by the desktop Studio Agent system prompt (SSOT; never restate these ids
// in prose that can drift). Mirrors VIDEO_MODELS for the third media type.
export const AUDIO_MODELS = ['seed-audio-1.5', 'eleven-sfx', 'seed-tts-3', 'inworld-tts-2'] as const

export const IMAGE_MODELS = [
  'nano-banana-3',
  'gpt-image-2-6-flare',
  'gpt-image-2-6-sunburst',
  'flux-3',
  'seedream-5-5',
] as const satisfies readonly ImageModelId[]

if (CENTS_PER_CREDIT !== CORE_CENTS_PER_CREDIT) throw new Error('CENTS_PER_CREDIT drift between index.ts and leaf modules')
if (VIDEO_MODELS.join(',') !== CORE_VIDEO_MODELS.join(',')) throw new Error('VIDEO_MODELS drift between index.ts and leaf modules')
if (AUDIO_MODELS.join(',') !== CORE_AUDIO_MODELS.join(',')) throw new Error('AUDIO_MODELS drift between index.ts and leaf modules')
if (IMAGE_MODELS.join(',') !== CORE_IMAGE_MODELS.join(',')) throw new Error('IMAGE_MODELS drift between index.ts and leaf modules')

// ── Re-exports from domain modules ─────────────────────────────
// ── Credits (2026-07-07 re-denomination) ────────────────────────
// Costs are ABSTRACT CREDITS now, not dollars. The API's model registry
// returns `cost_credits` (with `cost_cents` kept as a legacy alias carrying
// the same credit value); balances the same. Read via creditCost(); display
// via fmtCredits(). The confirm gate fires above CONFIRM_CREDITS (≈ the old
// $0.50 gate at the 3¢/credit peg).
export { CONFIRM_CREDITS } from './confirm-threshold.js'
export { currentName, OLD_NAMES, withCurrentNames, type OldName } from './old-names.js'
export { toolDefinitions, toolDefinition, groupFor, tierFor, OPERATION_GROUPS, GROUP_SUMMARY, type ToolDefinition, STARTUP_TOOL_IDS } from './surface.js'
export { blenderStatus, blenderExecute, blenderScene, blenderDocs, blenderRenderBlocking } from './ops-blender.js'
export { isBlockingVideoRef, describesRecurringShotSubject, findUnusedLibraryRefs, isStandaloneHexColorTag, hasRawAnchoredImageMention } from './asset-refs.js'
export { SEED_AUDIO_MIN_SECONDS, SEED_AUDIO_MAX_SECONDS, SEED_AUDIO_DEFAULT_SECONDS, ELEVEN_SFX_MIN_SECONDS, ELEVEN_SFX_MAX_SECONDS, ELEVEN_SFX_DEFAULT_SECONDS, TTS_MODEL, TTS_MODELS, isTtsModel, TTS_BUCKET_CHARS, ttsMaxCharactersFor, TTS_MAX_CHARACTERS, TTS_BUCKET_COUNT, TTS_VOICE_CLONE, INWORLD_VOICE_CLONE, audioCostKey } from './audio-keys.js'
export { resolveGuideTopic } from './guide-topics.js'
export { isGptImageModel, takesBackgroundMode, isOmniFlash12Model, assertImageCapabilities, imageCostKey } from './image-keys.js'
export { InsideDirectorError, defaultContext, OperationCancelledError, CONNECT_FOR_BRAIN, GuideNotReadError, recordGenerationRejection, DEVIATION_FACTOR } from './op-contract.js'
export { EDIT_VIDEO_MODELS, videoCostKey, omniFlashEditCostKey, museVideo2CostKey, parseMuseVideo2CostKey, seedanceEditCostKey } from './video-keys.js'
export type { TtsModel, AudioModel } from './audio-keys.js'
export type { ImageModelId, GptQualityId } from './image-keys.js'
export type { OperationContext, OperationResult, Operation, OperationAnnotations, OperationTier, OperationGroup } from './op-contract.js'
export type { MuseVideo2KeyFamily } from './video-keys.js'
export { THREE_K_IMAGE_MODELS, isImageModelV4, HEADLESS_IMAGE_MODEL, pollProxyJob } from './image-keys.js'
export { editImage, extractGridCells } from './ops-edit-image.js'
export { getMe, getCreditBalance, listAvailableModels, estimateGenerationCost } from './ops-estimate.js'
export { generateImage } from './ops-gen-image.js'
export type { GptBackgroundId } from './image-keys.js'
export { editVideo, trimVideo, getGenerationStatus, listGenerations } from './ops-edit-video.js'
export { listVoices, generateAudio } from './ops-gen-audio.js'
export { generateVideo } from './ops-gen-video.js'
export { museVideo2EditCostKey, SEEDANCE_25_EDIT_MAX_SECONDS } from './video-keys.js'
export { retiredModelOfTopic, nearestGuideName, WORKING_METHOD_TOPIC, getPromptingGuide, rememberInMyBrain } from './ops-guides.js'
export { listLibrary, createLibraryItem, updateLibraryItem, deleteLibraryItem, manageLibraryCategory, copyLibraryItemToProject, getTemplate, exportTemplate, importTemplate, getReferenceBreakdown, breakDownReference, getProductPage, importProduct, updateStoryboard, deleteStoryboard, updateScene, deleteScene, reorderScenes, updateFrame, batchUpdateFrames, deleteShot } from './ops-library-templates.js'
export { previsCreate, previsGet, previsPatch, previsBake } from './ops-previs.js'
export { listAssets, lookAtAssets, getChatGptStatus, connectChatGpt, generateChatGptImage, generateAntigravityImage, saveExternalImage, uploadReferenceImage, updateAsset, listFolders, createFolder, moveAssetsToFolder, setAssetFavorite, exportAssets, listPins, pinReferences, unpinReference, moveAssetsToProject, copyAssetsToProject, moveEntityToProject, generateCharacterIdentity, generateEnvironmentPlate, deleteAsset, renameFolder, deleteFolder, setFolderCover } from './ops-assets.js'
export { listProjects, createProject, openSampleProject, getProject, listPacks, getPack, setProjectPack, listStoryboards, createStoryboard, getStoryboardWithFrames, addScene, addFrame, updateProject, deleteProject, getProjectDirectory, relocateProject, undoRelocateProject } from './ops-projects.js'
export { generateFromShots, quoteBoard, checkShotTake, getBoardProgress, quoteDrafts, finishDrafts, getCutDraftStatus, editCut } from './ops-board-generate.js'
export { previewScriptVariation, createScriptVariation, getScriptUses, getShotInputs, reuseShotTake, getScriptSections, changeScriptSection, getScriptSuggestions, changeScriptSuggestions, getScriptDocument, writeScriptDocument, readScriptMarkdown, proposeScriptMarkdown, proposeShotBreakdown, makeShotFromScript, breakScriptIntoShots, splitScene, mergeScene, pasteScript } from './ops-script.js'
export { createShot, updateShot, duplicateShot, listShots, getShot, usePicturesAsFirstFrames, splitShot, splitTake, refileTake, mergeShots } from './ops-shots.js'
export { transcribeAsset, getAssetTranscript, editAssetTranscript, cutByTranscript, putBackWords, coverWords, makeFirstCut, getBeatGrid, findBeats, editBeatGrid, fitMusic, cutToBeats } from './ops-captions-speech.js'
export { getAutoDuck, autoDuck, getTimelineLoudness, addClipToTimeline, listStockSfx, addStockSfx, saveMySfx, reorderClips, isolateVoice, levelDialogue, applyAudioPreset, fixSoundSides, autoCalibrateEffect, listSavedVoices, saveVoice, applyVoice, editVoice, copyEffects, syncAudioWaveform } from './ops-timeline-audio.js'
export { addTransition, updateTransition, removeTransition, editTimelineClips, updateClip, manageTimelineMarker, addTimelineTrack, setClipKeyframes, updateTimelineTrack, removeTimelineTrack, updateTimelineSettings } from './ops-clip-edit.js'
export { freezeFrame, stabilizeClip, slideClip, closeTimelineGaps, repeatTimelineClip, stretchTimelineClip, addMovement, punchIn, cleanUpDialogue, autoColourClip, readColour, matchColour, listLooks, manageLook, exportLook, copyClips, pasteClipSettings, matchLoudness, imageStudio, upscaleImage, getReviewPacket, resolveReviewNote } from './ops-clip-finishing.js'
export { getSubjectMask, maskSubject, getWhipPans, findWhipPans, editWhipPans, joinOnWhip, extractVideoFrame, trackMotion, listMotionTracks, deleteMotionTrack, pinClipToTrack, addAdjustmentLayer, createCompoundClip, decomposeCompoundClip, setMotionBlur, setCameraShake, setOpticalFlow, scanDroppedFrames, repairDroppedFrames } from './ops-masks-tracking.js'
export { addTextClip, addImageOverlay, updateOverlayClip, searchSpoken, placeMoments, addCaptions, importSubtitles, exportCaptions, addHtmlClip, updateHtmlClip, getHtmlClipParts, patchHtmlClip, checkComposition, listMotionBlocks } from './ops-overlays-html.js'
export { exportCuts, getExportBatch, cancelExportBatch, getVariantGrid, getVariants, editVariantSlots, editVariants, getRecipe, getReframeReport, reframeClip, exportVideo, exportSound } from './ops-variants-export.js'
export { exportGoogleAdsEditorCsv, getMyAdResults, setRecipeVerdict, moreLikeThis, planSplitTest, evaluateSplitTestWinner, visualQaSample, visualQaRecordRound, listVisualQaRuns, listV2vPasses, editV2vPass, quoteV2vPasses, runV2vPasses, v2vPassesToVariants, getDiagnosticsStatus, findWinningAds, listWinningAdNiches } from './ops-ads-review.js'
export { renderTimelineFrames, applyTimeline, listBlueprints, fitBox, probeTimeline, getPlaybackHealth, reloadWindow, getAudioAnalysis, timelineCheckpoint, listTimelineCheckpoints, timelineRestore, timelineChanges, timelinePutBack, muteClips, linkClips, attachClips, rippleToFrame, removeTimelineClips, placeObjectWipe } from './ops-timeline-perception.js'
export { listTimelines, saveTimeline, getTimeline, getRecorder, startRecording, controlRecording, deleteRecording, importTimeline, findMissingFiles, exportTimelineXml, revealFile } from './ops-timeline-read.js'
export { getView, setView, getManualPicture, highlightControl } from './ops-view.js'
export { getWorkspaceState, getSelection, setSelection, getComposer, setComposer, reorderDock, getUsage, getAppSettings, setAppSettings, getSpendLimits, setSpendLimits, getAsset, linkAssetSource } from './ops-workspace.js'

// Anchored directly in index.ts so `slates-api/scripts/ads-surface-check.mjs` can verify the
// TikTok-only provider fence directly on `dist/operations/index.js`.
type ClientAdReportInput = {
  platform: 'tiktok'
  accountId?: string
  managerId?: string
  since?: string
  until?: string
  projectId?: string
}

export const getClientAdReport: Operation<ClientAdReportInput> = {
  id: 'slates_get_client_ad_report',
  // No Google Ads: Google's Ads API policy bars re-exposing it through an MCP server on our Cloud project.
  description: 'List connected TikTok Ads advertisers, or read date-range ad performance with linked Slates exports. Uses the signed-in desktop connection. Publishing and account changes happen in the window. Google Ads results are shown only in the Slates window: agents cannot read or change Google Ads, so send the person to Ads, then Google Ads.',
  input: z.object({
    platform: z.enum(['tiktok']),
    accountId: z.string().regex(/^\d{1,24}$/).optional(),
    managerId: z.string().regex(/^\d{10}$/).optional(),
    since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    projectId: z.string().uuid().optional().describe('Resolve linked export names within this project.'),
  }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('client-ads', 'connected ad account reporting')
    return ok(await desktop.get('/agent/client-ads', { ...input }))
  },
}

/**
 * Task discovery and exact schemas share one operation. Older Director hosts
 * use result.data.tools to control availability, so retain that wire shape.
 */
export const loadTools: Operation<{ group?: string; query?: string; names?: string[] }> = {
  id: 'slates_load_tools',
  // Worded to be true on both surfaces: the desktop agent must load an
  // extended tool before calling it, while the MCP server lists every tool, so
  // "missing from your list" never happens there by default.
  description: 'Find Slates tools in everyday words. Use query for a task or group for a short list. Then call slates_load_tools with names (up to five) for their exact schemas. Groups: ' + Object.entries(GROUP_SUMMARY).map(([g, s]) => `${g}: ${s}`).join('; '),
  input: z.object({
    group: z.string().max(100).optional().describe('One of the groups named above. Any other word is searched for.'),
    query: z.string().max(1000).optional().describe('Search for a task such as generate image, create shot, or edit video.'),
    names: z.array(z.string()).optional().describe('Exact operation names to load after discovery. Their permission annotations remain separate.'),
  }),
  async run(input, ctx) {
    // Agents send a guessed name, a name beside a query, or a long list (issues #51 and #127), so each runs as far as
    // it can: the real names load, a guess answers with the tools it was reaching for.
    const real = (id: string) => ALL_OPERATIONS.find((op) => op.id === id)
    const asked = [...new Set((input.names ?? []).map((name) => currentName(real(`slates_${name}`) ? `slates_${name}` : name)))]
    const group = input.group && Object.hasOwn(GROUP_SUMMARY, input.group) ? input.group as OperationGroup : undefined
    const query = [input.query, group ? undefined : input.group?.replace(/[_-]+/g, ' ')].filter((words) => words?.trim()).join(' ').trim()
    if (!asked.length && !query && !group) throw new Error('Pass query (the task in everyday words), group, or names.')
    const unknown = asked.filter((id) => !real(id))
    const near = unknown.flatMap((id) => nearestTools(ALL_OPERATIONS, id))
    const note = unknown.length
      ? `No tool is named ${unknown.join(', ')}.${near.length ? ` Closest real tools: ${[...new Set(near.map((op) => op.id))].join(', ')}.` : ' Search with query.'}` : ''
    const byGroup = !asked.length && !query ? group : undefined
    if (unknown.length === asked.length && !(byGroup && !ctx?.loadedToolNames)) {
      const listed = byGroup
        ? ALL_OPERATIONS.filter(op => OPERATION_GROUPS[byGroup].includes(op.id))
        : [...new Set([...near, ...(query ? searchTools(ALL_OPERATIONS, query).map(({ op }) => op) : [])])]
      const matches = listed.map(op => {
        const first = op.description.split(/(?<=[.!?])\s|\n/, 1)[0]
        const description = first.length > 160 ? `${truncateText(first, 159).trimEnd()}…` : first
        const summary = { name: op.id, description }
        return byGroup ? summary : { ...summary, billable: !!op.billable, annotations: op.annotations }
      })
      return ok({ ...(byGroup ? { group: byGroup } : {}), ...(note ? { note } : {}), matches },
        [note, ...matches.map((o) => `${o.name}: ${o.description}`)].filter(Boolean).join('\n') || 'No matching tools. Try another task description.')
    }
    const names = byGroup ? OPERATION_GROUPS[byGroup] : asked.filter(real)
    const defs = toolDefinitions(ALL_OPERATIONS.filter((op) => names.includes(op.id)), { surface: 'mcp' })
    const selection = ctx?.loadedToolNames
    for (const name of names) selection?.add(name)
    return ok({ group: byGroup, ...(note ? { note } : {}), tools: defs, ...(selection ? { loadedNames: [...selection] } : {}) },
      `${note ? `${note}\n` : ''}Loaded tools (call by name):\n${JSON.stringify(defs)}`)
  },
}


// ── Aggregation ─────────────────────────────────────────────────

export const ALL_OPERATIONS: ReadonlyArray<Operation<unknown>> = [
  getWorkspaceState as unknown as Operation<unknown>,
  getSelection as unknown as Operation<unknown>,
  setSelection as unknown as Operation<unknown>,
  getView as unknown as Operation<unknown>,
  setView as unknown as Operation<unknown>,
  getManualPicture as unknown as Operation<unknown>,
  highlightControl as unknown as Operation<unknown>,
  getComposer as unknown as Operation<unknown>,
  setComposer as unknown as Operation<unknown>,
  reorderDock as unknown as Operation<unknown>,
  getUsage as unknown as Operation<unknown>,
  getAppSettings as unknown as Operation<unknown>,
  setAppSettings as unknown as Operation<unknown>,
  getSpendLimits as unknown as Operation<unknown>,
  setSpendLimits as unknown as Operation<unknown>,
  getAsset as unknown as Operation<unknown>,
  linkAssetSource as unknown as Operation<unknown>,
  transcribeAsset as unknown as Operation<unknown>,
  getAssetTranscript as unknown as Operation<unknown>,
  editAssetTranscript as unknown as Operation<unknown>,
  cutByTranscript as unknown as Operation<unknown>,
  putBackWords as unknown as Operation<unknown>,
  coverWords as unknown as Operation<unknown>,
  makeFirstCut as unknown as Operation<unknown>,
  getSubjectMask as unknown as Operation<unknown>,
  maskSubject as unknown as Operation<unknown>,
  getBeatGrid as unknown as Operation<unknown>,
  findBeats as unknown as Operation<unknown>,
  editBeatGrid as unknown as Operation<unknown>,
  cutToBeats as unknown as Operation<unknown>,
  fitMusic as unknown as Operation<unknown>,
  getWhipPans as unknown as Operation<unknown>,
  findWhipPans as unknown as Operation<unknown>,
  editWhipPans as unknown as Operation<unknown>,
  joinOnWhip as unknown as Operation<unknown>,
  extractVideoFrame as unknown as Operation<unknown>,
  getMe as unknown as Operation<unknown>,
  getCreditBalance as unknown as Operation<unknown>,
  listAvailableModels as unknown as Operation<unknown>,
  estimateGenerationCost as unknown as Operation<unknown>,
  listProjects as unknown as Operation<unknown>,
  createProject as unknown as Operation<unknown>,
  openSampleProject as unknown as Operation<unknown>,
  getProject as unknown as Operation<unknown>,
  listPacks as unknown as Operation<unknown>,
  getPack as unknown as Operation<unknown>,
  setProjectPack as unknown as Operation<unknown>,
  listAssets as unknown as Operation<unknown>,
  lookAtAssets as unknown as Operation<unknown>,
  uploadReferenceImage as unknown as Operation<unknown>,
  updateAsset as unknown as Operation<unknown>,
  saveExternalImage as unknown as Operation<unknown>,
  getChatGptStatus as unknown as Operation<unknown>,
  connectChatGpt as unknown as Operation<unknown>,
  generateChatGptImage as unknown as Operation<unknown>,
  generateAntigravityImage as unknown as Operation<unknown>,
  listFolders as unknown as Operation<unknown>,
  createFolder as unknown as Operation<unknown>,
  moveAssetsToFolder as unknown as Operation<unknown>,
  setAssetFavorite as unknown as Operation<unknown>,
  exportAssets as unknown as Operation<unknown>,
  listPins as unknown as Operation<unknown>,
  pinReferences as unknown as Operation<unknown>,
  unpinReference as unknown as Operation<unknown>,
  moveAssetsToProject as unknown as Operation<unknown>,
  copyAssetsToProject as unknown as Operation<unknown>,
  moveEntityToProject as unknown as Operation<unknown>,
  generateCharacterIdentity as unknown as Operation<unknown>,
  generateEnvironmentPlate as unknown as Operation<unknown>,
  listStoryboards as unknown as Operation<unknown>,
  createStoryboard as unknown as Operation<unknown>,
  getStoryboardWithFrames as unknown as Operation<unknown>,
  addScene as unknown as Operation<unknown>,
  addFrame as unknown as Operation<unknown>,
  generateImage as unknown as Operation<unknown>,
  generateVideo as unknown as Operation<unknown>,
  generateAudio as unknown as Operation<unknown>,
  listVoices as unknown as Operation<unknown>,
  editVideo as unknown as Operation<unknown>,
  trimVideo as unknown as Operation<unknown>,
  editImage as unknown as Operation<unknown>,
  imageStudio as unknown as Operation<unknown>,
  extractGridCells as unknown as Operation<unknown>,
  getGenerationStatus as unknown as Operation<unknown>,
  listGenerations as unknown as Operation<unknown>,
  listTimelines as unknown as Operation<unknown>,
  saveTimeline as unknown as Operation<unknown>,
  exportCuts as unknown as Operation<unknown>,
  getExportBatch as unknown as Operation<unknown>,
  cancelExportBatch as unknown as Operation<unknown>,
  getVariantGrid as unknown as Operation<unknown>,
  getVariants as unknown as Operation<unknown>,
  editVariantSlots as unknown as Operation<unknown>,
  editVariants as unknown as Operation<unknown>,
  getRecipe as unknown as Operation<unknown>,
  reframeClip as unknown as Operation<unknown>,
  getReframeReport as unknown as Operation<unknown>,
  freezeFrame as unknown as Operation<unknown>,
  stabilizeClip as unknown as Operation<unknown>,
  slideClip as unknown as Operation<unknown>,
  closeTimelineGaps as unknown as Operation<unknown>,
  repeatTimelineClip as unknown as Operation<unknown>,
  stretchTimelineClip as unknown as Operation<unknown>,
  addMovement as unknown as Operation<unknown>,
  punchIn as unknown as Operation<unknown>,
  cleanUpDialogue as unknown as Operation<unknown>,
  autoColourClip as unknown as Operation<unknown>,
  readColour as unknown as Operation<unknown>,
  matchColour as unknown as Operation<unknown>,
  listLooks as unknown as Operation<unknown>,
  manageLook as unknown as Operation<unknown>,
  exportLook as unknown as Operation<unknown>,
  copyClips as unknown as Operation<unknown>,
  pasteClipSettings as unknown as Operation<unknown>,
  copyEffects as unknown as Operation<unknown>,
  getAutoDuck as unknown as Operation<unknown>,
  autoDuck as unknown as Operation<unknown>,
  matchLoudness as unknown as Operation<unknown>,
  upscaleImage as unknown as Operation<unknown>,
  getReviewPacket as unknown as Operation<unknown>,
  resolveReviewNote as unknown as Operation<unknown>,
  getMyAdResults as unknown as Operation<unknown>,
  getClientAdReport as unknown as Operation<unknown>,
  exportGoogleAdsEditorCsv as unknown as Operation<unknown>,
  setRecipeVerdict as unknown as Operation<unknown>,
  moreLikeThis as unknown as Operation<unknown>,
  planSplitTest as unknown as Operation<unknown>,
  evaluateSplitTestWinner as unknown as Operation<unknown>,
  visualQaSample as unknown as Operation<unknown>,
  visualQaRecordRound as unknown as Operation<unknown>,
  listVisualQaRuns as unknown as Operation<unknown>,
  listV2vPasses as unknown as Operation<unknown>,
  editV2vPass as unknown as Operation<unknown>,
  quoteV2vPasses as unknown as Operation<unknown>,
  runV2vPasses as unknown as Operation<unknown>,
  v2vPassesToVariants as unknown as Operation<unknown>,
  getDiagnosticsStatus as unknown as Operation<unknown>,
  findWinningAds as unknown as Operation<unknown>,
  listWinningAdNiches as unknown as Operation<unknown>,
  getTimeline as unknown as Operation<unknown>,
  getTimelineLoudness as unknown as Operation<unknown>,
  addClipToTimeline as unknown as Operation<unknown>,
  listStockSfx as unknown as Operation<unknown>,
  addStockSfx as unknown as Operation<unknown>,
  saveMySfx as unknown as Operation<unknown>,
  reorderClips as unknown as Operation<unknown>,
  removeTimelineClips as unknown as Operation<unknown>,
  editTimelineClips as unknown as Operation<unknown>,
  updateClip as unknown as Operation<unknown>,
  addTransition as unknown as Operation<unknown>,
  updateTransition as unknown as Operation<unknown>,
  removeTransition as unknown as Operation<unknown>,
  manageTimelineMarker as unknown as Operation<unknown>,
  addTimelineTrack as unknown as Operation<unknown>,
  addTextClip as unknown as Operation<unknown>,
  addImageOverlay as unknown as Operation<unknown>,
  updateOverlayClip as unknown as Operation<unknown>,
  setClipKeyframes as unknown as Operation<unknown>,
  searchSpoken as unknown as Operation<unknown>,
  placeMoments as unknown as Operation<unknown>,
  addCaptions as unknown as Operation<unknown>,
  importSubtitles as unknown as Operation<unknown>,
  exportCaptions as unknown as Operation<unknown>,
  addHtmlClip as unknown as Operation<unknown>,
  updateHtmlClip as unknown as Operation<unknown>,
  getHtmlClipParts as unknown as Operation<unknown>,
  patchHtmlClip as unknown as Operation<unknown>,
  checkComposition as unknown as Operation<unknown>,
  listMotionBlocks as unknown as Operation<unknown>,
  updateTimelineTrack as unknown as Operation<unknown>,
  removeTimelineTrack as unknown as Operation<unknown>,
  updateTimelineSettings as unknown as Operation<unknown>,
  exportVideo as unknown as Operation<unknown>,
  renderTimelineFrames as unknown as Operation<unknown>,
  listBlueprints as unknown as Operation<unknown>,
  applyTimeline as unknown as Operation<unknown>,
  fitBox as unknown as Operation<unknown>,
  probeTimeline as unknown as Operation<unknown>,
  getPlaybackHealth as unknown as Operation<unknown>,
  reloadWindow as unknown as Operation<unknown>,
  getAudioAnalysis as unknown as Operation<unknown>,
  timelineCheckpoint as unknown as Operation<unknown>,
  listTimelineCheckpoints as unknown as Operation<unknown>,
  timelineRestore as unknown as Operation<unknown>,
  timelineChanges as unknown as Operation<unknown>,
  timelinePutBack as unknown as Operation<unknown>,
  muteClips as unknown as Operation<unknown>,
  linkClips as unknown as Operation<unknown>,
  attachClips as unknown as Operation<unknown>,
  rippleToFrame as unknown as Operation<unknown>,
  placeObjectWipe as unknown as Operation<unknown>,
  trackMotion as unknown as Operation<unknown>,
  listMotionTracks as unknown as Operation<unknown>,
  deleteMotionTrack as unknown as Operation<unknown>,
  pinClipToTrack as unknown as Operation<unknown>,
  addAdjustmentLayer as unknown as Operation<unknown>,
  createCompoundClip as unknown as Operation<unknown>,
  decomposeCompoundClip as unknown as Operation<unknown>,
  setMotionBlur as unknown as Operation<unknown>,
  setCameraShake as unknown as Operation<unknown>,
  isolateVoice as unknown as Operation<unknown>,
  levelDialogue as unknown as Operation<unknown>,
  applyAudioPreset as unknown as Operation<unknown>,
  fixSoundSides as unknown as Operation<unknown>,
  listSavedVoices as unknown as Operation<unknown>,
  saveVoice as unknown as Operation<unknown>,
  applyVoice as unknown as Operation<unknown>,
  editVoice as unknown as Operation<unknown>,
  autoCalibrateEffect as unknown as Operation<unknown>,
  syncAudioWaveform as unknown as Operation<unknown>,
  setOpticalFlow as unknown as Operation<unknown>,
  scanDroppedFrames as unknown as Operation<unknown>,
  repairDroppedFrames as unknown as Operation<unknown>,
  previsCreate as unknown as Operation<unknown>,
  previsGet as unknown as Operation<unknown>,
  previsPatch as unknown as Operation<unknown>,
  previsBake as unknown as Operation<unknown>,
  exportTimelineXml as unknown as Operation<unknown>,
  exportSound as unknown as Operation<unknown>,
  importTimeline as unknown as Operation<unknown>,
  findMissingFiles as unknown as Operation<unknown>,
  getRecorder as unknown as Operation<unknown>,
  startRecording as unknown as Operation<unknown>,
  controlRecording as unknown as Operation<unknown>,
  deleteRecording as unknown as Operation<unknown>,
  revealFile as unknown as Operation<unknown>,
  updateProject as unknown as Operation<unknown>,
  deleteProject as unknown as Operation<unknown>,
  getProjectDirectory as unknown as Operation<unknown>,
  relocateProject as unknown as Operation<unknown>,
  undoRelocateProject as unknown as Operation<unknown>,
  deleteAsset as unknown as Operation<unknown>,
  renameFolder as unknown as Operation<unknown>,
  deleteFolder as unknown as Operation<unknown>,
  setFolderCover as unknown as Operation<unknown>,
  listLibrary as unknown as Operation<unknown>,
  createLibraryItem as unknown as Operation<unknown>,
  updateLibraryItem as unknown as Operation<unknown>,
  deleteLibraryItem as unknown as Operation<unknown>,
  manageLibraryCategory as unknown as Operation<unknown>,
  copyLibraryItemToProject as unknown as Operation<unknown>,
  getTemplate as unknown as Operation<unknown>,
  exportTemplate as unknown as Operation<unknown>,
  importTemplate as unknown as Operation<unknown>,
  getReferenceBreakdown as unknown as Operation<unknown>,
  breakDownReference as unknown as Operation<unknown>,
  getProductPage as unknown as Operation<unknown>,
  importProduct as unknown as Operation<unknown>,
  updateStoryboard as unknown as Operation<unknown>,
  deleteStoryboard as unknown as Operation<unknown>,
  updateScene as unknown as Operation<unknown>,
  deleteScene as unknown as Operation<unknown>,
  reorderScenes as unknown as Operation<unknown>,
  updateFrame as unknown as Operation<unknown>,
  batchUpdateFrames as unknown as Operation<unknown>,
  deleteShot as unknown as Operation<unknown>,
  // ── Shots: the prompt bar, serialized ────────────────────────────────
  // Beside the storyboard ops because that is the neighbourhood they belong to
  // — structure, not spend. The one that spends sits last in the group.
  createShot as unknown as Operation<unknown>,
  updateShot as unknown as Operation<unknown>,
  duplicateShot as unknown as Operation<unknown>,
  // Split and merge are the CHOP decision — where the rhythm and the price are
  // actually decided. They sit beside the writers, not with the spender.
  splitShot as unknown as Operation<unknown>,
  mergeShots as unknown as Operation<unknown>,
  // A take founding its own Shot, or moving between Shots (P2.3).
  splitTake as unknown as Operation<unknown>,
  refileTake as unknown as Operation<unknown>,
  // The script IS the shots (P2.4a): one text per scene, Shots as ranges of it.
  getScriptUses as unknown as Operation<unknown>,
  getShotInputs as unknown as Operation<unknown>,
  reuseShotTake as unknown as Operation<unknown>,
  previewScriptVariation as unknown as Operation<unknown>,
  createScriptVariation as unknown as Operation<unknown>,
  getScriptSections as unknown as Operation<unknown>,
  changeScriptSection as unknown as Operation<unknown>,
  getScriptSuggestions as unknown as Operation<unknown>,
  changeScriptSuggestions as unknown as Operation<unknown>,
  getScriptDocument as unknown as Operation<unknown>,
  readScriptMarkdown as unknown as Operation<unknown>,
  proposeScriptMarkdown as unknown as Operation<unknown>,
  proposeShotBreakdown as unknown as Operation<unknown>,
  writeScriptDocument as unknown as Operation<unknown>,
  makeShotFromScript as unknown as Operation<unknown>,
  breakScriptIntoShots as unknown as Operation<unknown>,
  splitScene as unknown as Operation<unknown>,
  mergeScene as unknown as Operation<unknown>,
  pasteScript as unknown as Operation<unknown>,
  listShots as unknown as Operation<unknown>,
  getShot as unknown as Operation<unknown>,
  usePicturesAsFirstFrames as unknown as Operation<unknown>,
  generateFromShots as unknown as Operation<unknown>,
  quoteBoard as unknown as Operation<unknown>,
  checkShotTake as unknown as Operation<unknown>,
  getBoardProgress as unknown as Operation<unknown>,
  quoteDrafts as unknown as Operation<unknown>,
  finishDrafts as unknown as Operation<unknown>,
  getCutDraftStatus as unknown as Operation<unknown>,
  editCut as unknown as Operation<unknown>,
  getPromptingGuide as unknown as Operation<unknown>,
  rememberInMyBrain as unknown as Operation<unknown>,
  loadTools as unknown as Operation<unknown>,
  // ── Blender previs, LAST and deliberately ────────────────────────────
  // These six landed at the TOP once, which put a third transport nobody
  // without Blender can reach ahead of `slates_get_workspace_state` in every
  // conversation the app has. They are a niche lane off the end of the surface,
  // and the list should read that way.
  //
  // ⚠️ POSITION NO LONGER CONTROLS COST. They are the `blender` tier group (see
  // surface.ts), so the desktop does not send them at all until
  // `slates_load_tools` asks for them. Order here is now the READING order on
  // the MCP surface, which sends everything — still last, same reason.
  blenderStatus as unknown as Operation<unknown>,
  blenderExecute as unknown as Operation<unknown>,
  blenderScene as unknown as Operation<unknown>,
  blenderDocs as unknown as Operation<unknown>,
  blenderRenderBlocking as unknown as Operation<unknown>,
]


// ── Surface metadata, stamped once at load ──────────────────────
//
// 🚨 DERIVED, NEVER HAND-SET PER OP. Every op gets all four MCP annotations and
// its tier here, from the rules in `surface.ts`, so a new op cannot ship
// un-annotated (which a host reads as "not destructive") or accidentally
// deferred. The lockstep check re-derives the hints INDEPENDENTLY from each
// op's own transport verbs, so a read-only claim on an op that posts is caught
// rather than trusted.
for (const op of ALL_OPERATIONS) {
  const mutable = op as {
    id: string
    input: z.ZodTypeAny
    billable?: boolean
    annotations?: OperationAnnotations
    tier?: OperationTier
    group?: OperationGroup
  }
  mutable.annotations = annotate(mutable.id, mutable.billable)
  if (mutable.billable) mutable.input = withApprovedAccount(mutable.input)
  mutable.tier = tierFor(mutable.id)
  mutable.group = groupFor(mutable.id)
}


// A group naming an op that does not exist would silently defer nothing, and
// the tool it meant to hold back would keep costing prefix bytes forever.
{
  const ids = new Set(ALL_OPERATIONS.map((o) => o.id))
  for (const [group, members] of Object.entries(OPERATION_GROUPS)) {
    for (const id of members) {
      if (!ids.has(id)) {
        throw new Error(
          `[operations] OPERATION_GROUPS.${group} names "${id}", which is not in ALL_OPERATIONS. ` +
            `Fix the id or drop the entry — a phantom member defers nothing.`
        )
      }
    }
  }
}


// ── A tool by the name it was called by ─────────────────────────
//
// Every host looks a tool up here. A name from before a merge gives back the
// tool that replaced it (the same object, so what it costs, asks and is gated on
// is the new tool's), with its arguments turned into the new shape.

const OPS_BY_ID = new Map(ALL_OPERATIONS.map((op) => [op.id, op]))

for (const { id, to } of OLD_NAMES) {
  if (OPS_BY_ID.has(id)) throw new Error(`[operations] ${id} is both a tool and an old name. Drop one.`)
  if (!OPS_BY_ID.has(to)) throw new Error(`[operations] The old name ${id} points at ${to}, which is not a tool.`)
}


export interface NamedOperation {
  op: Operation<unknown>
  /** The arguments as `op` takes them. */
  input: (given: unknown) => unknown
  /** The name took no project, so a host's own default is not put in one. */
  noProject?: boolean
}


export function operationNamed(name: string): NamedOperation | undefined {
  const old = oldName(name)
  const op = OPS_BY_ID.get(old?.to ?? name)
  if (!op) return undefined
  return {
    op,
    noProject: old?.noProject,
    input: (given) =>
      old && typeof given === 'object' && given !== null && !Array.isArray(given) ? old.input(given as Record<string, unknown>) : given,
  }
}

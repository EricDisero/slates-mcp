// ============================================================
// THE TOOL SURFACE: annotations, tiers, and the ONE schema renderer.
//
// Three jobs that all answer "what does a client see, and when":
//
//   1. ANNOTATIONS (MCP spec 2025-06-18). `readOnlyHint` / `destructiveHint` /
//      `idempotentHint` / `openWorldHint`, so a host can auto-approve a read
//      and warn on a delete. Without them `slates_list_assets` prompts exactly
//      like `slates_delete_project`, every prompt looks the same, and the user
//      learns to click through all of them.
//
//   2. TIERS. 90 ops is 112 KB of descriptions and JSON schemas on EVERY
//      desktop Studio Agent turn. `core` is what a session needs to work;
//      `extended` is selected through `slates_load_tools`. Tiers are a DESKTOP
//      mechanism: we build every turn there, so a load reaches the model. The
//      MCP server lists every op and leaves hiding definitions to the host
//      (tiering there left Claude and Codex users unable to generate in 0.6.0;
//      see the TOOLS comment in packages/mcp/src/server.ts).
//
//   3. ONE SCHEMA RENDERER. The desktop rendered `$refStrategy: 'none'` and
//      the MCP server rendered `target: 'openApi3'`, so "the two surfaces
//      expose the same tools" was true of the ID SET and unproven of the
//      BYTES. `toolDefinitions()` is now the only renderer either one calls.
//
// 🚨 NOTHING HERE IS HAND-SET PER OP. Annotations are derived from the op id
// by the rules below, and `scripts/agent-surface-lockstep-check.mjs` re-derives
// them INDEPENDENTLY from each op's own transport verbs — a `readOnlyHint` on
// an op whose `run` body posts is a lie that lets a host auto-approve a
// mutation, so the check has to be able to catch it, and it is mutation-tested.
// ============================================================

import { searchTerms } from '../prompts/search-terms.js'
import { currentName } from './old-names.js'
import { PLAIN_WORDS } from './plain-words.js'
import { truncateText } from '../truncate-text.js'
import { zodToJsonSchema } from 'zod-to-json-schema'
import type { z } from 'zod/v3'
import type { OperationAnnotations, OperationGroup, OperationTier } from './op-contract.js'

/** Structural shape of an op, declared locally so this module never imports a
 *  VALUE from the registry (which imports this one). */
export interface SurfaceOp {
  id: string
  description: string
  input: z.ZodType<unknown>
  billable?: boolean
  tier?: OperationTier
  group?: OperationGroup
  annotations?: OperationAnnotations
}

// ── 1. Annotations ──────────────────────────────────────────────────────────

/** Ops that only read. Prefixes, because the verb IS the first word of the id. */
const READ_ONLY_PREFIXES = [
  'slates_get_',
  'slates_list_',
  // Several pictures at once POST, because the ids are the payload; it writes nothing.
  'slates_look_at_assets',
  'slates_estimate_',
  'slates_blender_status',
  'slates_blender_scene',
  'slates_blender_docs',
  'slates_previs_get',
  // Runs HyperFrames' check on a composition and writes nothing; it POSTs because the document is the payload.
  'slates_check_composition',
  'slates_quote_drafts',
  // Searches the winning-ads catalog; GET only.
  'slates_find_winning_ads',
  // Prices stacked video edits; it POSTs because the pass list is the payload, and spends nothing.
  'slates_quote_v2v_passes',
  // Renders timeline frames for inspection; POSTs because frames/timesSec arrays are payload, writes nothing.
  'slates_render_timeline_frames',
  'slates_probe_timeline',
  // Reads the stored transcripts; it POSTs because the words are the payload.
  'slates_search_spoken',
  'slates_read_colour',
  'slates_timeline_changes',
]

/**
 * Ops whose effect a user cannot undo from inside Slates, beside every `slates_delete_`, which `annotate` marks by its name.
 *
 * Moves are here on purpose: `slates_move_assets_to_project` relocates files on
 * disk, and an agent that guessed the wrong project has no "put it back"
 * without knowing where they came from. A rename is recoverable; a move across
 * projects, in practice, is not.
 *
 * `slates_blender_execute` runs arbitrary Python as the user, and on a desktop
 * from before its guard `slates_export_template` writes over its path without
 * asking. The other exports are not here: `slates_export_video` and
 * `slates_export_timeline_xml` refuse an existing file unless told
 * `overwrite: true`, and `slates_export_assets` renames on a clash.
 */
const DESTRUCTIVE_IDS = new Set([
  'slates_move_assets_to_folder',
  'slates_move_assets_to_project',
  'slates_move_entity_to_project',
  'slates_relocate_project',
  'slates_undo_relocate_project',
  'slates_merge_shots',
  // The scene row goes.
  'slates_merge_scene',
  'slates_split_shot',
  'slates_edit_asset_transcript',
  // make-anyway lets go of a take that may be paid for.
  'slates_check_shot_take',
  'slates_blender_execute',
  'slates_export_template',
  'slates_timeline_restore',
  // It cuts the recording's clip into pieces, and `replace` takes a camera's own sound off the timeline.
  'slates_sync_audio_waveform',
  // Its delete takes a saved look out of every project, and Undo does not bring it back.
  'slates_manage_look',
  // Its delete is the same, and only the object it answers brings the voice back.
  'slates_edit_voice',
  // It throws away an export part way through, and only making the file again brings it back.
  'slates_cancel_export_batch',
])

/** Same input, same end state — `update`/`set`/`reorder`/`rename` all overwrite
 *  rather than append, so re-running one is a no-op rather than a second edit. */
const IDEMPOTENT_PREFIXES = [
  'slates_update_',
  'slates_set_',
  'slates_reorder_',
  'slates_rename_',
  'slates_batch_update_',
  'slates_reframe_',
  'slates_cancel_export_batch',
]

const startsWithAny = (id: string, prefixes: readonly string[]): boolean =>
  prefixes.some((p) => id.startsWith(p))

/** Ops that can fetch from the HyperFrames registry on GitHub: a listing, a block, a caption component. */
const REGISTRY_IDS: ReadonlySet<string> = new Set(['slates_list_motion_blocks', 'slates_add_html_clip', 'slates_add_captions'])
/**
 * Ops that fetch a web address the user names: product intake (a store's page and its pictures) and a
 * reference link (a Meta Ad Library page and the ad's video file, or a direct video link).
 */
const WEB_PAGE_IDS: ReadonlySet<string> = new Set(['slates_get_product_page', 'slates_import_product', 'slates_break_down_reference'])
const CONNECTED_IMAGE_IDS: ReadonlySet<string> = new Set(['slates_generate_chatgpt_image', 'slates_generate_antigravity_image'])

/**
 * Derive an op's four hints.
 *
 * `openWorldHint` means "reaches something outside this system": every billable
 * op hits a provider, every Blender op hits a separate process over a socket,
 * the registry ops may fetch from GitHub, and the product intake ops fetch a
 * web page. Everything else touches only the user's own workspace.
 */
export function annotate(id: string, billable: boolean | undefined): OperationAnnotations {
  const readOnlyHint = startsWithAny(id, READ_ONLY_PREFIXES)
  return {
    readOnlyHint,
    // A read is never destructive, whatever the id looks like.
    destructiveHint: !readOnlyHint && (id.startsWith('slates_delete_') || DESTRUCTIVE_IDS.has(id)),
    // A scene replacement without a revision can change the words again on retry.
    idempotentHint: readOnlyHint || (id !== 'slates_update_script_document' && startsWithAny(id, IDEMPOTENT_PREFIXES)),
    openWorldHint: !!billable || id.startsWith('slates_blender_') || REGISTRY_IDS.has(id) || WEB_PAGE_IDS.has(id) || CONNECTED_IMAGE_IDS.has(id),
  }
}

// ── 2. Tiers ────────────────────────────────────────────────────────────────

/**
 * The deferred groups, by op id. Everything NOT listed here is `core`.
 *
 * The cut is "what a session needs to do the work" versus "what it needs once,
 * when the user asks for that thing". Creating, generating, reviewing and
 * shot-listing are core; tidying the library, cutting a timeline, renaming and
 * deleting, and driving Blender are not — and each is a coherent thing a user
 * asks for by name, which is what makes a group loadable in one call.
 *
 * 🚨 A GROUP IS A BUDGET, NOT A LAW. If `final_state` falls on timeline or
 * library tasks after this shipped, move those ops back to core. The point is
 * the per-turn byte count, and a deferral that costs a turn every time is not
 * paying for itself.
 */
export const OPERATION_GROUPS: Record<OperationGroup, readonly string[]> = {
  // Generation, editing, connected image hosts, voices and asset ingest.
  generate: [
    'slates_generate_image',
    'slates_generate_video',
    'slates_generate_audio',
    'slates_edit_video',
    'slates_edit_image',
    'slates_image_studio',
    'slates_upscale_image',
    'slates_extract_grid_cells',
    'slates_generate_character_identity',
    'slates_generate_environment_plate',
    'slates_generate_chatgpt_image',
    'slates_generate_antigravity_image',
    'slates_get_chatgpt_status',
    'slates_connect_chatgpt',
    'slates_list_voices',
    'slates_list_generations',
    'slates_list_available_models',
    'slates_upload_reference_image',
    'slates_save_external_image',
    'slates_extract_video_frame',
    'slates_get_asset',
    'slates_edit_cut',
  ],
  // Boards, scenes, shots, takes, quoting and variant slots.
  board: [
    'slates_list_storyboards',
    'slates_create_storyboard',
    'slates_get_storyboard_with_frames',
    'slates_add_scene',
    'slates_add_frame',
    'slates_update_frame',
    'slates_create_shot',
    'slates_update_shot',
    'slates_split_take',
    'slates_refile_take',
    'slates_make_shot_from_script',
    'slates_break_script_into_shots',
    'slates_split_scene',
    'slates_merge_scene',
    'slates_paste_script',
    'slates_list_shots',
    'slates_get_shot',
    'slates_use_pictures_as_first_frames',
    'slates_generate_from_shots',
    'slates_get_board_quote',
    'slates_check_shot_take',
    'slates_get_board_progress',
    'slates_get_variants',
    'slates_edit_variant_slots',
    'slates_edit_variants',
  ],
  // Selection, views, composer, account, packs, product intake, review notes and My brain.
  workspace: [
    'slates_get_selection',
    'slates_set_selection',
    'slates_get_view',
    'slates_set_view',
    'slates_get_manual_picture',
    'slates_highlight_control',
    'slates_get_composer',
    'slates_set_composer',
    'slates_get_me',
    'slates_get_credit_balance',
    'slates_get_project',
    'slates_list_packs',
    'slates_get_pack',
    'slates_set_project_pack',
    'slates_get_review_packet',
    'slates_resolve_review_note',
    'slates_get_diagnostics_status',
    'slates_get_reference_breakdown',
    'slates_get_product_page',
    'slates_import_product',
    'slates_open_sample_project',
    'slates_remember',
  ],
  // Folders, styles, and moving assets around. Reached when the user says
  // "tidy this up", never while making the thing.
  library: [
    'slates_list_folders',
    'slates_create_folder',
    'slates_rename_folder',
    'slates_delete_folder',
    'slates_set_folder_cover',
    'slates_move_assets_to_folder',
    'slates_set_asset_favorite',
    'slates_export_assets',
    'slates_list_pins',
    'slates_pin_references',
    'slates_unpin_reference',
    'slates_move_assets_to_project',
    'slates_copy_assets_to_project',
    'slates_move_entity_to_project',
    'slates_list_library',
    'slates_create_library_item',
    'slates_update_library_item',
    'slates_delete_library_item',
    'slates_manage_library_category',
    'slates_copy_library_item_to_project',
    'slates_get_template',
    'slates_export_template',
    'slates_import_template',
    'slates_get_project_directory',
    'slates_relocate_project',
    'slates_undo_relocate_project',
    'slates_reveal_file',
    'slates_reorder_dock',
    'slates_link_asset_source',
  ],
  // Script documents, anchored sections, versions and variations.
  script: [
    'slates_get_script_document', 'slates_update_script_document', 'slates_read_script_markdown',
    'slates_propose_script_markdown', 'slates_propose_shot_breakdown', 'slates_get_script_sections',
    'slates_update_script_section', 'slates_get_script_suggestions', 'slates_update_script_suggestions',
    'slates_get_script_uses', 'slates_preview_script_variation', 'slates_create_script_variation',
    'slates_get_shot_inputs', 'slates_reuse_shot_take',
  ],
  // Core timeline structure, clips, tracks, transitions, markers and export.
  timeline: [
    'slates_list_timelines', 'slates_save_timeline', 'slates_get_timeline',
    'slates_add_clip_to_timeline', 'slates_reorder_clips', 'slates_remove_timeline_clips',
    'slates_edit_timeline_clips', 'slates_update_clip', 'slates_copy_clips', 'slates_paste_clip_settings',
    'slates_add_transition', 'slates_update_transition', 'slates_remove_transition',
    'slates_manage_timeline_marker', 'slates_add_timeline_track', 'slates_update_timeline_track',
    'slates_remove_timeline_track', 'slates_update_timeline_settings',
    'slates_close_timeline_gaps', 'slates_repeat_clip', 'slates_stretch_clip', 'slates_slide_clip',
    'slates_freeze_frame', 'slates_punch_in', 'slates_trim_video', 'slates_mute_clips',
    'slates_link_clips', 'slates_attach_clips', 'slates_ripple_to_frame',
    'slates_export_video', 'slates_export_cuts', 'slates_export_timeline_xml', 'slates_import_timeline',
  ],
  // Speech transcripts, dialogue cleanup, loudness, music beats, SFX, saved voices and recorder.
  audio: [
    'slates_get_timeline_loudness', 'slates_get_audio_analysis', 'slates_match_loudness',
    'slates_auto_duck', 'slates_get_auto_duck', 'slates_clean_up_dialogue',
    'slates_isolate_voice', 'slates_level_dialogue', 'slates_apply_audio_preset',
    'slates_auto_calibrate_effect', 'slates_sync_audio_waveform', 'slates_fix_sound_sides',
    'slates_copy_effects', 'slates_export_sound',
    'slates_list_stock_sfx', 'slates_add_stock_sfx', 'slates_save_my_sfx',
    'slates_list_saved_voices', 'slates_save_voice', 'slates_apply_voice', 'slates_edit_voice',
    'slates_transcribe_asset', 'slates_get_asset_transcript', 'slates_edit_asset_transcript',
    'slates_cut_by_transcript', 'slates_make_first_cut', 'slates_put_back_words', 'slates_cover_words',
    'slates_search_spoken', 'slates_place_moments',
    'slates_get_beat_grid', 'slates_find_beats', 'slates_edit_beat_grid', 'slates_cut_to_beats', 'slates_fit_music',
    'slates_get_recorder', 'slates_start_recording', 'slates_control_recording', 'slates_delete_recording',
  ],
  // Colour, looks, overlays, HTML motion layers, captions, masks, tracking, wipes and motion effects.
  effects: [
    'slates_auto_colour_clip', 'slates_read_colour', 'slates_match_colour',
    'slates_list_looks', 'slates_manage_look', 'slates_export_look',
    'slates_add_text_clip', 'slates_add_image_overlay', 'slates_update_overlay_clip',
    'slates_add_html_clip', 'slates_update_html_clip', 'slates_get_html_clip_parts',
    'slates_patch_html_clip', 'slates_check_composition', 'slates_list_motion_blocks',
    'slates_add_captions', 'slates_import_subtitles', 'slates_export_captions',
    'slates_set_clip_keyframes', 'slates_add_movement', 'slates_fit_box', 'slates_reframe_clip',
    'slates_stabilize_clip', 'slates_set_motion_blur', 'slates_set_camera_shake', 'slates_set_optical_flow',
    'slates_get_subject_mask', 'slates_mask_subject', 'slates_place_object_wipe',
    'slates_get_whip_pans', 'slates_find_whip_pans', 'slates_edit_whip_pans', 'slates_join_on_whip',
    'slates_track_motion', 'slates_list_motion_tracks', 'slates_delete_motion_track', 'slates_pin_clip_to_track',
    'slates_add_adjustment_layer', 'slates_create_compound_clip', 'slates_decompose_compound_clip',
  ],
  // Visual QA, probing, diagnostics, dropped frames, checkpoints, blueprints, drafts, export batches and V2V passes.
  qa: [
    'slates_visual_qa_sample', 'slates_visual_qa_record_round', 'slates_list_visual_qa_runs',
    'slates_render_timeline_frames', 'slates_probe_timeline', 'slates_get_playback_health',
    'slates_reload_window', 'slates_find_missing_files',
    'slates_scan_dropped_frames', 'slates_repair_dropped_frames',
    'slates_timeline_changes', 'slates_timeline_put_back',
    'slates_timeline_checkpoint', 'slates_list_timeline_checkpoints', 'slates_timeline_restore',
    'slates_list_blueprints', 'slates_apply_timeline',
    'slates_quote_drafts', 'slates_finish_drafts', 'slates_get_cut_draft_status',
    'slates_get_export_batch', 'slates_cancel_export_batch', 'slates_get_variant_grid',
    'slates_get_recipe', 'slates_get_reframe_report',
    'slates_list_v2v_passes', 'slates_edit_v2v_pass', 'slates_quote_v2v_passes',
    'slates_run_v2v_passes', 'slates_v2v_passes_to_variants',
  ],
  // Rename, delete, reorder. The 63-op CRUD tail the review measured at 39.5 KB.
  admin: [
    'slates_update_project',
    'slates_update_asset',
    'slates_delete_project',
    'slates_delete_asset',
    'slates_update_storyboard',
    'slates_delete_storyboard',
    'slates_update_scene',
    'slates_delete_scene',
    'slates_reorder_scenes',
    'slates_delete_shot',
    'slates_batch_update_frames',
    'slates_duplicate_shot',
    'slates_split_shot',
    'slates_merge_shots',
    'slates_get_usage',
    'slates_get_app_settings',
    'slates_set_app_settings',
    'slates_get_spend_limits',
    'slates_set_spend_limits',
  ],
  ads: [
    'slates_get_client_ad_report',
    'slates_export_google_ads_editor_csv',
    'slates_get_my_ad_results',
    'slates_set_recipe_verdict',
    'slates_more_like_this',
    'slates_plan_split_test',
    'slates_evaluate_split_test_winner',
    'slates_find_winning_ads',
    'slates_list_winning_ad_niches',
    'slates_break_down_reference',
  ],
  // Built-in 3D previs: blocking scenes, surgical edits and the baked reference clip.
  previs: [
    'slates_previs_create',
    'slates_previs_get',
    'slates_previs_patch',
    'slates_previs_bake',
  ],
  // A third transport nobody without Blender installed can reach.
  blender: [
    'slates_blender_status',
    'slates_blender_execute',
    'slates_blender_scene',
    'slates_blender_docs',
    'slates_blender_render_blocking',
  ],
}

const GROUP_BY_OP = new Map<string, OperationGroup>()
for (const [group, ids] of Object.entries(OPERATION_GROUPS) as Array<
  [OperationGroup, readonly string[]]
>) {
  for (const id of ids) GROUP_BY_OP.set(id, group)
}

export function groupFor(id: string): OperationGroup | undefined {
  return GROUP_BY_OP.get(id)
}

/** Only the explicit startup set appears in every Slates Basic prompt. */
export const STARTUP_TOOL_IDS = new Set([
  'slates_load_tools', 'slates_get_prompting_guide', 'slates_get_workspace_state',
  'slates_list_projects', 'slates_create_project', 'slates_list_assets',
  'slates_look_at_assets', 'slates_get_generation_status', 'slates_estimate_generation_cost',
])

export function tierFor(id: string): OperationTier {
  return STARTUP_TOOL_IDS.has(id) ? 'core' : 'extended'
}

/** One-line summary of each group, for `slates_load_tools`' own description. */
export const GROUP_SUMMARY: Record<OperationGroup, string> = {
  generate: 'image/video/audio generation, edits, upscale, grids, character/location sheets, ChatGPT/Google images, uploads',
  board: 'boards, scenes, shots, takes, quoting, generating from shots, variant slots',
  workspace: 'selection, view, composer, account/balance, packs, product intake, review notes, My brain',
  library: 'folders, favorites, pins, Library items, templates, asset export/move/copy, project folders',
  script: 'script documents, anchored sections, versions, reusable passages, variations',
  timeline: 'cuts, tracks, clips, transitions, markers, settings, video/XML export',
  audio: 'transcripts, first cuts, dialogue cleanup, loudness, ducking, beats, SFX, saved voices, recorder',
  effects: 'colour/looks/LUTs, text/image/HTML layers, captions, keyframes, reframe, masks, tracking, wipes, motion blur/shake',
  qa: 'visual QA, frame probing, playback health, dropped frames, checkpoints, drafts, export batches, variant grid, V2V passes',
  ads: 'ad accounts, Google Ads Editor CSV, split tests, winning ads, reference breakdown',
  admin: 'rename/delete/reorder projects, assets, boards, scenes, shots; spend limits, app settings',
  previs: 'built-in 3D previs scenes, camera paths, stand-ins, baked reference clips',
  blender: 'Blender previs bridge — scene inspection, bpy execution, docs, grey-box render',
}

// ── 3. The one schema renderer ──────────────────────────────────────────────

export interface ToolDefinition {
  name: string
  description: string
  /** JSON Schema. Both surfaces read the same object under their own key name. */
  inputSchema: Record<string, unknown>
  annotations: OperationAnnotations
}

/**
 * zod-to-json-schema writes a tuple the draft-07 way, `items: [a, b]`. Claude's API reads tool
 * schemas as draft 2020-12, where `items` must be one schema, so it refuses the whole request with
 * a 400 (and Claude Code drops the tool). 2020-12 spells a tuple `prefixItems`, with `items` taking
 * the old `additionalItems`. Receipt: 2026-10-26, five tools (the keyframe easing's `cubicBezier`,
 * caption `phrases`) unusable in Claude Code and the Studio Agent since 0.6.3.
 */
function draft2020Tuples(node: unknown): void {
  if (Array.isArray(node)) return node.forEach(draft2020Tuples)
  if (!node || typeof node !== 'object') return
  const n = node as Record<string, unknown>
  if (Array.isArray(n.items)) {
    n.prefixItems = n.items
    if ('additionalItems' in n) n.items = n.additionalItems
    else delete n.items
    delete n.additionalItems
  }
  Object.values(n).forEach(draft2020Tuples)
}

/**
 * Two lines every agent paid for in every session, 5,300 tokens of the full list: no field but these, on 553 objects,
 * and not empty, on 382 texts. The parse refuses both without them and names the field (`known-fields.ts`), and no host
 * needs them: an API asks for the first only on a tool sent as `strict`, and none of ours is. Removed 2026-12-26.
 * `true` stays: it says a row may have any field. `scripts/unknown-fields-check.mjs` holds all of this.
 */
function leaveOutWhatTheParseHolds(node: unknown): void {
  if (Array.isArray(node)) return node.forEach(leaveOutWhatTheParseHolds)
  if (!node || typeof node !== 'object') return
  const n = node as Record<string, unknown>
  if (n.additionalProperties === false) delete n.additionalProperties
  if (n.minLength === 1) delete n.minLength
  Object.values(n).forEach(leaveOutWhatTheParseHolds)
}

type Rendered = Record<string, unknown> & { type?: string | string[]; anyOf?: Rendered[]; enum?: unknown[]; properties?: Record<string, Rendered>; items?: Rendered }

/**
 * One field by its type, its choices and what a list holds. Never narrower than the field: a host may check a call
 * against it. A list says what it holds, because an API refuses a tool whose list does not.
 */
function bare(field: Rendered): Rendered {
  const shapes = field.anyOf ?? [field], types = [...new Set(shapes.flatMap((shape) => shape.type ?? []))]
  const choices = shapes.every((shape) => shape.enum || shape.type === 'null') ? shapes.flatMap((shape) => shape.enum ?? [null]) : null
  const list = shapes.find((shape) => shape.items)
  return {
    ...(shapes.every((shape) => shape.type !== undefined) ? { type: types.length === 1 ? types[0] : types } : {}),
    ...(choices ? { enum: choices } : {}), ...(list ? { items: { type: list.items?.type ?? 'object' } } : {}),
  }
}

/** What `outlined` (copy-schema.ts) leaves of a field: its description, and the names and types of its own fields. */
function outline(schema: Rendered): Rendered {
  const { description, type, required, items, properties } = schema
  return {
    type, ...(description ? { description } : {}),
    ...(items ? { items: items.properties ? outline(items) : bare(items) } : {}),
    ...(properties ? { properties: Object.fromEntries(Object.entries(properties).map(([name, field]) => [name, bare(field)])) } : {}),
    ...(required ? { required } : {}),
  }
}

/** A schema as an agent reads it. `whole` writes out the insides of an `outlined` field too: how slates_get_timeline's `lists` sends one. */
export function agentSchema(input: unknown, whole = false): Record<string, unknown> {
  const schema = zodToJsonSchema(input as never, {
    $refStrategy: 'none',
    ...(whole ? {} : { postProcess: (json, def) => (json && (def as { outlined?: true }).outlined ? outline(json as Rendered) : json) as typeof json }),
  }) as Record<string, unknown>
  delete schema.$schema
  draft2020Tuples(schema)
  leaveOutWhatTheParseHolds(schema)
  return schema
}

/**
 * Render one op's tool definition.
 *
 * `$refStrategy: 'none'` is the shape both surfaces now emit: inlined, so no
 * client has to resolve a `$ref`, and byte-identical between them — which is
 * what makes "the two surfaces expose the same tools" checkable rather than
 * merely asserted about the id set.
 */
export function toolDefinition(op: SurfaceOp): ToolDefinition {
  const schema = agentSchema(op.input)
  // zod-to-json-schema 3 renders a zod 4 schema as `{}`, without an error, and
  // a bare `zod` import is a zod 4 schema now. Every op imports `zod/v3`, the old
  // API inside the zod 4 package, so one consumer's zod serves both. Until then
  // slate's install lost shared's nested zod 3 after a hand-copy (2026-10-17) and
  // every Studio Agent tool went to the brain with no parameters. Refuse to render
  // a tool like that.
  if (schema.type !== 'object') {
    throw new Error(
      `${op.id}: its input schema rendered as ${truncateText(JSON.stringify(schema), 80)}, not an object. ` +
        "Either the op's input is not a z.object, or it was built from `zod` instead of `zod/v3`, which " +
        'zod-to-json-schema cannot convert: import z from `zod/v3`, then rebuild.'
    )
  }
  return {
    name: op.id,
    description: op.description,
    inputSchema: schema,
    annotations: op.annotations ?? annotate(op.id, op.billable),
  }
}

/**
 * Render a tool surface.
 *
 * `desktop` sends `core` plus whatever groups have been loaded this run; `mcp`
 * renders every definition for the fixed MCP list.
 */
export function toolDefinitions(
  ops: readonly SurfaceOp[],
  opts: { surface: 'desktop' | 'mcp'; groups?: readonly OperationGroup[]; names?: readonly string[] }
): ToolDefinition[] {
  const loaded = new Set(opts.groups ?? [])
  const named = new Set((opts.names ?? []).map(currentName))
  return ops
    .filter((op) => {
      if (opts.surface === 'mcp') return true
      const group = groupFor(op.id)
      return STARTUP_TOOL_IDS.has(op.id) || named.has(op.id) || (group !== undefined && loaded.has(group))
    })
    .map(toolDefinition)
}

/** How many letters apart two words are. */
export function lettersApart(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}

/** The real tools a guessed name was reaching for: the ones spelled almost like it, then the ones for its words. */
export function nearestTools<T extends Pick<SurfaceOp, 'id' | 'description'>>(operations: readonly T[], guess: string): T[] {
  const bare = (id: string): string => id.toLowerCase().replace(/^slates_/, '')
  const name = bare(guess)
  const spelled = operations.map(op => ({ op, apart: lettersApart(name, bare(op.id)) }))
    .filter(({ apart }) => apart <= Math.max(1, Math.floor(name.length / 4)))
    .sort((a, b) => a.apart - b.apart || a.op.id.localeCompare(b.op.id)).slice(0, 3).map(({ op }) => op)
  const worded = searchTools(operations, name.replace(/_/g, ' ')).slice(0, 3).map(({ op }) => op)
  return [...new Set([...spelled, ...worded])].slice(0, 5)
}

/** Words that carry no task: how a person asks, not what for. A query made only of these keeps them. */
const ASK_FILLER = ('how what when where why whose now just really very some any there here one thing stuff bit way so too got get ' +
  'getting give need want like know tell ok okay hey yes no not dont im ive ill its theres heres thats can cant could would should will ' +
  'wont am been being did does doing if but then than also actually still lot help us bring let lets').split(' ')

/** What a match is worth by where the word sits. A long description mentions everything, so its body counts least. */
const NAME = 3, PLAIN = 2.5, FIRST_SENTENCE = 1.2, BODY = 0.3

/** Rank tools for a task said in a person's words, returning at most ten. Rarer words count for more. */
export function searchTools<T extends Pick<SurfaceOp, 'id' | 'description'>>(
  operations: readonly T[], query: string, plainWords: Readonly<Record<string, string>> = PLAIN_WORDS,
): Array<{ op: T; score: number }> {
  const asked = searchTerms(query, ASK_FILLER)
  const terms = asked.length ? asked : searchTerms(query)
  const documents = operations.map(op => {
    const first = op.description.split(/(?<=[.:])\s/, 1)[0]
    return { op, fields: [[NAME, op.id], [PLAIN, plainWords[op.id] ?? ''], [FIRST_SENTENCE, first], [BODY, op.description]]
      .map(([worth, text]) => ({ worth: worth as number, words: new Set(searchTerms(text as string)) })) }
  })
  /** The best place each word was found in this tool, 0 when nowhere. */
  const worth = (doc: (typeof documents)[number], term: string): number => doc.fields.find(field => field.words.has(term))?.worth ?? 0
  const rarity = new Map(terms.map(term =>
    [term, Math.log(1 + documents.length / (1 + documents.filter(doc => worth(doc, term) > BODY).length))]))
  return documents
    .map(doc => ({ op: doc.op, score: terms.reduce((sum, term) => sum + worth(doc, term) * rarity.get(term)!, 0) }))
    .filter(match => match.score > 0).sort((a, b) => b.score - a.score || a.op.id.localeCompare(b.op.id)).slice(0, 10)
}

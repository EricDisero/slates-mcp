import { DesktopTimeoutError } from '../clients/desktop.js'
import { resolveAssetRefs } from './asset-refs.js'
import { localFile, ok, okWith, type Operation, type OperationContext, type OperationResult, withoutNulls } from './op-contract.js'
import { requireNamedCut, SUBTITLE_FILES, timelineFrames, type TracksWithClips } from './timeline-inputs.js'
import { z } from 'zod/v3'

// Text and image overlays (slate's finished-ads plan, L1). The look's lists, limits, ranges and defaults
// mirror slate's `src/shared/textStyles.ts`, `src/shared/overlays.ts` and `src/main/editor/overlays.ts`,
// and the batch cap slate's `src/main/agent/routes-editor.ts`, which this package cannot import;
// lockstep check 12 fails when they differ. The 0..1 position and
// opacity are fractions by definition, not a desktop choice.
// A desktop before the caption presets refuses one of the last six by name, so they need no gate.
const TEXT_STYLE_IDS = ['word-pop', 'keyword', 'subtitle', 'headline', 'clean', 'plain',
  'active-pill', 'reel-bold', 'impact-hook', 'lower-third', 'minimal-caption', 'kinetic-pop'] as const

// A text clip set exactly (slate 1.6.x, capability text-fonts): the fonts Slates carries, the exact size,
// the picture before the words and a line of clips, mirrored from slate's `src/shared/textStyles.ts` and
// `src/shared/overlays.ts` like the rest (lockstep check 12).
const TEXT_FONT_IDS = ['bebas-neue', 'montserrat-medium', 'montserrat-bold', 'montserrat-extrabold', 'montserrat-black',
  'geist-regular', 'geist-medium', 'geist-semibold', 'geist-bold'] as const

const TEXT_FONT_SIZE_RANGE = { min: 0.005, max: 0.5 } as const

const TEXT_PICTURE_HEIGHT_RANGE = { min: 0.1, max: 5 } as const

const TEXT_PICTURE_GAP_RANGE = { min: 0, max: 2 } as const

const TEXT_LINE_GAP_RANGE = { min: 0, max: 4 } as const

const TEXT_LINE_NAME_MAX = 40

const TEXT_LINE_PLACE_MAX = 99

const TEXT_STYLE_DEFAULT = 'subtitle'

const OVERLAY_TEXT_MAX = 2000

const OVERLAY_WORDS_MAX = 2000

const OVERLAY_WORD_TEXT_MAX = 200

const OVERLAY_SIZE_RANGE = { min: 0.25, max: 4 } as const

const OVERLAY_WIDTH_RANGE = { min: 0.01, max: 2 } as const

const OVERLAY_DEFAULT_SECONDS = 3

const OVERLAY_BATCH_MAX = 500

/** Text the desktop accepts: not blank (it trims before checking), at most `max` characters. A pattern, not a refine, so the JSON schema a host checks says it too. */
const overlayText = (max: number) => z.string().max(max).regex(/\S/, 'must not be blank')

const overlayPlacementInput = {
  startSec: z.number().min(0).optional().describe('Where the clip starts, in timeline seconds. startSec or startFrame is required, not both.'),
  startFrame: z.number().int().min(0).optional().describe('Where the clip starts, in timeline frames.'),
  durationSec: z.number().positive().optional().describe(`How long it shows, in seconds. Default: ${OVERLAY_DEFAULT_SECONDS}.`),
  endFrame: z.number().int().min(1).optional().describe('The frame it ends before, instead of durationSec.'),
  trackId: z.string().uuid().optional().describe('An overlay track (slates_add_timeline_track, type overlay). Default: the topmost unlocked, shown overlay track with room, or a new one on top.'),
}

const overlayPositionInput = {
  x: z.number().min(0).max(1).optional().describe("The centre's distance from the left edge, as a fraction of the frame's width."),
  y: z.number().min(0).max(1).optional().describe("The centre's distance from the top edge, as a fraction of the frame's height."),
}

const textSizeInput = z
  .number().min(OVERLAY_SIZE_RANGE.min).max(OVERLAY_SIZE_RANGE.max)
  .describe(`A multiple of the style's text size, ${OVERLAY_SIZE_RANGE.min} to ${OVERLAY_SIZE_RANGE.max}; 1 is the style's own.`)

const imageWidthInput = z
  .number().min(OVERLAY_WIDTH_RANGE.min).max(OVERLAY_WIDTH_RANGE.max)
  .describe(`Its width as a fraction of the frame's width, ${OVERLAY_WIDTH_RANGE.min} to ${OVERLAY_WIDTH_RANGE.max}; above 1 it runs past the frame's edges. The height follows the picture.`)

const textLookInput = {
  style: z.enum(TEXT_STYLE_IDS).optional().describe(`Default: ${TEXT_STYLE_DEFAULT}. word-pop lights up the spoken word when the clip has words.`),
  ...overlayPositionInput,
  size: textSizeInput.optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('The text colour as #rrggbb. Default: the style\'s.'),
}

/** The fields of a text clip set exactly; each is checked by the desktop again. */
const textSetInput = {
  font: z.enum(TEXT_FONT_IDS).describe("A font Slates carries, drawn the same in preview and export on any machine. Default: the style's font."),
  fontSize: z.number().min(TEXT_FONT_SIZE_RANGE.min).max(TEXT_FONT_SIZE_RANGE.max)
    .describe("The exact size as a fraction of the frame's height (72 px on a 1920-high frame is 0.0375); replaces size."),
  pictureAssetId: z.string().min(1).describe('An image asset in the project (code IMG-A12 or id) drawn before the words, centred on them.'),
  pictureHeight: z.number().min(TEXT_PICTURE_HEIGHT_RANGE.min).max(TEXT_PICTURE_HEIGHT_RANGE.max)
    .describe("The picture's height as a multiple of the font size. Default: the capitals' height."),
  pictureGap: z.number().min(TEXT_PICTURE_GAP_RANGE.min).max(TEXT_PICTURE_GAP_RANGE.max)
    .describe('The space after the picture, a multiple of the font size. Default: 0.25.'),
  line: z
    .object({
      name: z.string().max(TEXT_LINE_NAME_MAX).regex(/\S/, 'must not be blank'),
      place: z.number().int().min(0).max(TEXT_LINE_PLACE_MAX).optional().describe('Left to right, lowest first. Default: 0; a tie keeps the lower track first.'),
    })
    .strict()
    .describe("Text clips on screen together with one line name are set side by side, centred as one on the first clip's x and y."),
  gap: z.number().min(TEXT_LINE_GAP_RANGE.min).max(TEXT_LINE_GAP_RANGE.max)
    .describe('In a line: the space before this clip, a multiple of its font size. Default: 0.25.'),
}

type TextSet = {
  font?: (typeof TEXT_FONT_IDS)[number]; fontSize?: number; pictureAssetId?: string; pictureHeight?: number; pictureGap?: number
  line?: { name: string; place?: number }; gap?: number
}

type TextSetPatch = { [K in keyof TextSet]?: TextSet[K] | null }

const TEXT_SET_FIELDS = Object.keys(textSetInput) as (keyof TextSet)[]

/** The plain style came with text-fonts (slate 22f76ea), so a desktop without the token lacks it. */
const TEXT_FONTS_STYLE = 'plain'

/**
 * Items setting a text clip exactly, or in the plain style, need a desktop that takes them (an older one
 * would drop the fields and draw in the style's font, or not know the style), and their pictures named by
 * code become asset ids.
 */
async function textSetItems<T extends { pictureAssetId?: string | null; style?: string | null }>(
  ctx: OperationContext, desktop: ReturnType<OperationContext['desktop']>, projectId: string, items: T[]
): Promise<T[]> {
  const needsFonts = (item: T): boolean => item.style === TEXT_FONTS_STYLE
    || TEXT_SET_FIELDS.some((field) => (item as Record<string, unknown>)[field] !== undefined)
  if (!items.some(needsFonts)) return items
  await desktop.requireCapability('text-fonts', 'bundled fonts, exact sizes, pictures and lines on text clips')
  const named = items.flatMap((item) => (typeof item.pictureAssetId === 'string' ? [item.pictureAssetId] : []))
  if (named.length === 0) return items
  const refs = await resolveAssetRefs(ctx, projectId, named)
  return items.map((item, i) => {
    if (typeof item.pictureAssetId !== 'string') return item
    const asset = refs.get(item.pictureAssetId)
    if (!asset) throw new Error(`items[${i}].pictureAssetId "${item.pictureAssetId}" is not an asset in this project (slates_list_assets).`)
    return { ...item, pictureAssetId: asset.id }
  })
}

const overlayWordsInput = z
  .array(
    z
      .object({ text: overlayText(OVERLAY_WORD_TEXT_MAX), start: z.number().min(0), end: z.number().min(0) })
      .strict()
      .refine((w) => w.end > w.start, { message: 'end must be after start' })
  )
  .max(OVERLAY_WORDS_MAX)
  .describe("Word timings in timeline seconds, for captions that follow the voice; each word's end comes after its start.")

/** An item must start once: startSec or startFrame, and end at most once: durationSec or endFrame. Refused here, naming it. */
function requireOverlayStart(items: { startSec?: number; startFrame?: number; durationSec?: number; endFrame?: number }[]): void {
  items.forEach((item, i) => {
    if (item.startSec === undefined && item.startFrame === undefined) throw new Error(`items[${i}] needs startSec or startFrame.`)
    if (item.startSec !== undefined && item.startFrame !== undefined) throw new Error(`items[${i}]: give startSec or startFrame, not both.`)
    if (item.durationSec !== undefined && item.endFrame !== undefined) throw new Error(`items[${i}]: give durationSec or endFrame, not both.`)
  })
}

/** The clips an overlay write made and how long the timeline is now: the whole timeline came back with them, 13,000 characters after eight titles. */
function overlaysAdded(r: { clips?: unknown[]; timeline?: { id?: string; frameRate?: number; tracks?: TracksWithClips } | null }, what: string, note = ''): OperationResult {
  const { id: timelineId, frameRate, tracks } = r.timeline ?? {}
  const durationFrames = tracks && timelineFrames(tracks)
  const clips = r.clips ?? []
  return okWith(withoutNulls({ clips, timelineId, durationFrames, frameRate }), `Added ${clips.length} ${what}${clips.length === 1 ? '' : 's'}.${note}`)
}

export const addTextClip: Operation<{
  projectId: string; timelineId?: string
  items: ({ text: string; words?: z.infer<typeof overlayWordsInput>; style?: (typeof TEXT_STYLE_IDS)[number]; x?: number; y?: number; size?: number; color?: string; startSec?: number; startFrame?: number; durationSec?: number; endFrame?: number; trackId?: string } & TextSet)[]
}> = {
  id: 'slates_add_text_clip',
  description:
    "Put text on the timeline: captions, a headline, a keyword, a call to action, a title-card label, a logo with words. Each item is one text clip on an overlay track, drawn over the video in preview and export; a batch lands in one transaction, all or none. Captions that follow the voice: one clip per line, with each word's timing in words. Set a label exactly with font (a font Slates carries) and fontSize (a fraction of the frame's height); it then centres the middle of its capitals on x, y. pictureAssetId draws an image before the words; clips sharing a line name are set side by side and centred as one, so a logo strip such as 'Blender + slates' is three items in one line (needs text-fonts; update Slates on refusal). Read slates_get_timeline first for the frame rate and where clips sit (with lists: true for textFonts). Returns the clips and the timeline's length. Change one later with slates_update_overlay_clip, remove it with slates_remove_timeline_clips.",
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    items: z
      .array(
        z
          .object({
            text: overlayText(OVERLAY_TEXT_MAX).describe('What it says.'),
            words: overlayWordsInput.optional(),
            ...textLookInput,
            font: textSetInput.font.optional(),
            fontSize: textSetInput.fontSize.optional(),
            pictureAssetId: textSetInput.pictureAssetId.optional(),
            pictureHeight: textSetInput.pictureHeight.optional(),
            pictureGap: textSetInput.pictureGap.optional(),
            line: textSetInput.line.optional(),
            gap: textSetInput.gap.optional(),
            ...overlayPlacementInput,
          })
          .strict()
      )
      .min(1)
      .max(OVERLAY_BATCH_MAX),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-overlays', 'text and image overlays')
    await requireNamedCut(desktop, input.timelineId)
    requireOverlayStart(input.items)
    const items = await textSetItems(ctx, desktop, input.projectId, input.items)
    return overlaysAdded(await desktop.post('/agent/timeline/add-text', { ...input, items }), 'text clip')
  },
}

export const addImageOverlay: Operation<{
  projectId: string; timelineId?: string
  items: ({ assetId: string; x?: number; y?: number; width?: number; fill?: boolean; opacity?: number; startSec?: number; startFrame?: number; durationSec?: number; endFrame?: number; trackId?: string })[]
}> = {
  id: 'slates_add_image_overlay',
  description:
    "Put a picture over the video on the timeline: a logo, a product shot, an end card, a badge. Each item is one image clip on an overlay track, drawn in preview and export; a batch lands in one transaction, all or none. The picture is an image asset already in the project. Returns the clips and the timeline's length. For photos one after another as the video itself, use slates_add_clip_to_timeline. Change one later with slates_update_overlay_clip, remove it with slates_remove_timeline_clips.",
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    items: z
      .array(
        z
          .object({
            assetId: z.string().min(1).describe('An image asset in the project: its code (IMG-A12) or id.'),
            ...overlayPositionInput,
            width: imageWidthInput.optional().describe(`${imageWidthInput.description} Default: half.`),
            fill: z.boolean().optional().describe('true covers the whole frame (x and y choose which part shows). Left out: a photo with no video under it fills, one over a video is half the width.'),
            opacity: z.number().min(0).max(1).optional().describe('Default: 1, fully opaque.'),
            ...overlayPlacementInput,
          })
          .strict()
      )
      .min(1)
      .max(OVERLAY_BATCH_MAX),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-overlays', 'text and image overlays')
    await requireNamedCut(desktop, input.timelineId)
    requireOverlayStart(input.items)
    const refs = await resolveAssetRefs(ctx, input.projectId, input.items.map((item) => item.assetId))
    const items = input.items.map((item, i) => {
      const asset = refs.get(item.assetId)
      if (!asset) throw new Error(`items[${i}].assetId "${item.assetId}" is not an asset in this project (slates_list_assets).`)
      return { ...item, assetId: asset.id }
    })
    const r = await desktop.post<{ clips?: Array<{ clip?: { overlay?: { fill?: boolean } | null } }> }>('/agent/timeline/add-image-overlay', { ...input, items })
    // A desktop from before fill drops it without a word and lays the photo at half the width.
    const small = items.some((item, i) => item.fill && r.clips?.[i]?.clip?.overlay?.fill !== true)
    return overlaysAdded(r, 'image overlay', small ? ' This Slates cannot fill the frame with a photo yet, so it is not full size: update Slates, or set its width to 1.' : '')
  },
}

export const updateOverlayClip: Operation<{
  projectId: string
  items: ({ clipId: string; text?: string; words?: z.infer<typeof overlayWordsInput>; style?: (typeof TEXT_STYLE_IDS)[number] | null; x?: number | null; y?: number | null; size?: number | null; color?: string | null; width?: number | null; fill?: boolean | null; opacity?: number | null } & TextSetPatch)[]
}> = {
  id: 'slates_update_overlay_clip',
  description:
    "Change a text clip's words or look, or an image overlay's place, size and opacity. Only the fields you name change; null puts one back to the style's or the default. A text clip also takes font, fontSize, pictureAssetId (null takes the picture away), pictureHeight, pictureGap, line and gap, as slates_add_text_clip describes (needs text-fonts); in a line, x and y are read from its first clip. words replaces a text clip's timings, and [] drops them; new text keeps the old timings, so send words with it. To move it or change how long it shows, use slates_edit_timeline_clips (move, trim). A batch lands in one transaction, all or none. Returns the changed clips.",
  input: z.object({
    projectId: z.string().uuid(),
    items: z
      .array(
        z
          .object({
            clipId: z.string().uuid().describe('A text or image clip (slates_get_timeline).'),
            text: overlayText(OVERLAY_TEXT_MAX).optional().describe('Text clips: what it says.'),
            words: overlayWordsInput.optional(),
            style: z.enum(TEXT_STYLE_IDS).nullable().optional().describe(`Text clips. null: ${TEXT_STYLE_DEFAULT}.`),
            x: z.number().min(0).max(1).nullable().optional().describe("The centre's distance from the left edge, as a fraction of the frame's width."),
            y: z.number().min(0).max(1).nullable().optional().describe("The centre's distance from the top edge, as a fraction of the frame's height."),
            size: textSizeInput.nullable().optional().describe(`Text clips: ${textSizeInput.description}`),
            color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional().describe('Text clips: #rrggbb.'),
            width: imageWidthInput.nullable().optional().describe(`Image clips: ${imageWidthInput.description}`),
            fill: z.boolean().nullable().optional().describe('Image clips: true covers the whole frame (x and y choose which part shows); false goes back to its width.'),
            opacity: z.number().min(0).max(1).nullable().optional().describe('Image clips.'),
            font: textSetInput.font.nullable().optional(),
            fontSize: textSetInput.fontSize.nullable().optional(),
            pictureAssetId: textSetInput.pictureAssetId.nullable().optional().describe(`${textSetInput.pictureAssetId.description} null: none.`),
            pictureHeight: textSetInput.pictureHeight.nullable().optional(),
            pictureGap: textSetInput.pictureGap.nullable().optional(),
            line: textSetInput.line.nullable().optional().describe(`${textSetInput.line.description} null: out of the line.`),
            gap: textSetInput.gap.nullable().optional(),
          })
          .strict()
          .refine((item) => Object.keys(item).some((k) => k !== 'clipId'), { message: 'name at least one field to change besides clipId' })
      )
      .min(1)
      .max(OVERLAY_BATCH_MAX),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline-overlays', 'text and image overlays')
    const items = await textSetItems(ctx, desktop, input.projectId, input.items)
    return ok(await desktop.post('/agent/timeline/update-overlay', { ...input, items }))
  },
}

const SPOKEN_SEARCH = 'finding footage by what is said in it'

/** Mirrors MAX_SPOKEN_HITS in slate's src/shared/spokenSearch.ts: the most one search returns and one call places. */
const SPOKEN_MOMENTS_MAX = 500

export const searchSpoken: Operation<{ projectId: string; query: string; unit?: 'word' | 'sentence' }> = {
  id: 'slates_search_spoken',
  billable: false,
  description:
    "Find every second somebody says these words, in every video and sound of the project that has a transcript. Whole words, in order; capitals, accents and punctuation do not matter. Pass each hit's assetId, startSec and endSec to slates_place_moments to build a supercut, or to slates_add_clip_to_timeline for one. `unheard` lists files it could not search: when the answer matters, say how many and offer to run slates_transcribe_asset on them, which is free and runs on the user's computer.",
  input: z
    .object({
      projectId: z.string().uuid(),
      query: z
        .string()
        .refine((q) => (q.match(/[\p{L}\p{N}]/gu) ?? []).length >= 2, { message: 'query needs at least 2 letters or digits' })
        .describe('The words to find.'),
      unit: z.enum(['word', 'sentence']).optional().describe('What each moment plays: only the words (word, the default) or the sentence they sit in (at most 15 s).'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('spoken-search', SPOKEN_SEARCH)
    const r = await ctx.desktop().post<{ files: unknown[]; total: number; moments: number; heard: number; unheard: string[] }>('/agent/assets/search-spoken', input)
    const more = r.moments > SPOKEN_MOMENTS_MAX ? ` The first ${SPOKEN_MOMENTS_MAX} moments of ${r.moments} are here.` : ''
    const unheard = r.unheard.length ? ` Not searched, because nobody has transcribed them: ${r.unheard.length}.` : ''
    return okWith(r, `Matches: ${r.total}, in ${r.files.length} of ${r.heard} transcribed files.${more}${unheard}`)
  },
}

export const placeMoments: Operation<{
  projectId: string; timelineId: string; moments: Array<{ assetId: string; startSec: number; endSec: number }>; startFrame?: number
}> = {
  id: 'slates_place_moments',
  billable: false,
  description:
    "Lay stretches of files end to end on a timeline, in the order you give them, as one undo step for the user. Videos go on a video track with their own sound and sounds on an audio track, on one clock. The files are never cut: each clip's edges can be pulled out again, and a muted or locked track is never used. A moment past the end of its file is left out and counted in pastEnd; anything else wrong and nothing lands.",
  input: z
    .object({
      projectId: z.string().uuid(),
      timelineId: z.string().uuid().describe('The cut (slates_get_timeline or slates_list_timelines).'),
      moments: z
        .array(
          z
            .object({
              assetId: z.string().min(1).describe('A video or a sound of this project: its code (VID-V3) or id.'),
              startSec: z.number().min(0),
              endSec: z.number().positive(),
            })
            .strict()
            .refine((m) => m.endSec > m.startSec, { message: 'endSec must be after startSec' })
        )
        .min(1)
        .max(SPOKEN_MOMENTS_MAX)
        .describe("Each stretch in the file's own seconds, as slates_search_spoken returns them."),
      startFrame: z.number().int().min(0).optional().describe('Where the first one starts. Default: after everything on the timeline.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('spoken-search', SPOKEN_SEARCH)
    const refs = await resolveAssetRefs(ctx, input.projectId, input.moments.map((m) => m.assetId))
    const r = await ctx.desktop().post<{ clipIds: string[]; startFrame: number; endFrame: number; pastEnd?: number }>('/agent/timeline/place-moments', {
      ...input,
      moments: input.moments.map((m) => ({ ...m, assetId: refs.id(m.assetId) })),
    })
    return okWith(r, `Placed ${r.clipIds.length} clip${r.clipIds.length === 1 ? '' : 's'}, frames ${r.startFrame} to ${r.endFrame}.${r.pastEnd ? ` Left out, past the end of their file: ${r.pastEnd}.` : ''}`)
  },
}

// Captions (slate's finished-ads plan L2) and HTML layers (the engine plan's E4). The caption default,
// the emphasis tiers and the registry's item types mirror slate's `src/main/transcription/captions.ts`,
// `src/shared/captionBuild.ts` and `src/main/layers/registry.ts`; lockstep check 12 fails when they differ.
const CAPTION_STYLE_DEFAULT = 'word-pop'

const CAPTION_TIERS = ['regular', 'italic', 'emphasis', 'slam'] as const

const MOTION_REGISTRY_TYPES = ['block', 'component', 'example'] as const

/** Mirrors slate's src/main/layers/captionComponents.ts: the caption-* components checked to draw fed words. */
const CAPTION_COMPONENTS = [
  'caption-highlight', 'caption-pill-karaoke', 'caption-weight-shift', 'caption-glitch-rgb', 'caption-neon-glow',
  'caption-gradient-fill', 'caption-kinetic-slam', 'caption-clip-wipe', 'caption-matrix-decode', 'caption-particle-burst',
  'caption-neon-accent', 'caption-editorial-emphasis',
] as const

const htmlCompositionInput = z.string().min(1).describe('A composition: a whole HTML document whose GSAP timeline is registered on window.__timelines. Slates seeks that timeline to every frame with its callbacks off, so onUpdate, onComplete and the other callbacks never run; drive a number or text that changes with a tween on a function property, which is called with the new value on every frame drawn.')

const htmlVariablesInput = z.record(z.union([z.string(), z.number(), z.boolean()])).describe("Values for the composition's or block's declared variables, by name: text, numbers or true/false. A picture (declared type image) takes an image asset id (UUID) of this project, or \"\" for the layer's own picture, and reads back as its path in the project folder (images/logo.png); a web address or another project's picture is refused.")

type CaptionsResult = {
  trackId: string; createdTrack: boolean; clipIds: string[]; words: number; phrases: number; timing: string[]
  mismatches: Array<{ clipId: string; heard: string; written: string; start: number }>
  skipped: Array<{ clipId: string; reason: string }>
  transcribed: string[]
  findings?: CompositionFindings
}

export const addCaptions: Operation<{
  projectId: string; timelineId: string; clipIds?: string[]
  source?: 'transcript' | 'script' | 'words'
  words?: z.infer<typeof overlayWordsInput>
  style?: (typeof TEXT_STYLE_IDS)[number]
  phrases?: Array<[number, number]>
  tiers?: Record<string, (typeof CAPTION_TIERS)[number]>
  trackId?: string
  component?: (typeof CAPTION_COMPONENTS)[number]
  html?: string; variables?: Record<string, string | number | boolean>
}> = {
  id: 'slates_add_captions',
  billable: false,
  description:
    "Caption the speech in a cut: one text clip per phrase on an overlay track, each carrying its words so the spoken word lights up on the frame it is said. Free; any transcription it needs runs on the user's machine. source transcript (the default) uses the words heard in each clip, aligned to within a frame, transcribing first when needed; script spreads the clip's Shot line over the speech, with estimated timing; words takes your own timed words in timeline seconds. By default every clip with sound is captioned on a new Captions track on top. Phrases follow the caption rules unless you pass your own; tiers mark emphasis per word. The result lists mismatches, where what was heard differs from the Shot's written line (the caption shows what was said: fix the line or the captions), and skipped clips with the reason. Craft: slates_get_prompting_guide (topic: slates-captions). Change a text caption later with slates_update_overlay_clip, and a component or html caption layer with slates_update_html_clip.",
  input: z
    .object({
      projectId: z.string().uuid(),
      timelineId: z.string().uuid().describe('The cut (slates_get_timeline or slates_list_timelines).'),
      clipIds: z.array(z.string().uuid()).min(1).optional().describe('Video or audio clips whose speech to caption. Default with transcript: every clip with sound.'),
      source: z.enum(['transcript', 'script', 'words']).optional().describe('Default: words when you pass words, else transcript.'),
      words: overlayWordsInput.min(1).optional().describe('With source words: the words and their times in timeline seconds.'),
      style: z.enum(TEXT_STYLE_IDS).optional().describe(`Default: ${CAPTION_STYLE_DEFAULT}, which lights up the spoken word.`),
      phrases: z
        .array(z.tuple([z.number().int().min(0), z.number().int().min(1)]))
        .min(1)
        .optional()
        .describe("Your own phrases as [from, to) word index ranges, in order and not overlapping: from is the phrase's first word, to is one past its last. Words count across the whole call in timeline order, and only those inside each clip's in and out points: a trimmed clip's earlier words are not counted (see slates-captions)."),
      tiers: z
        .record(z.string().regex(/^\d+$/, 'a word index'), z.enum(CAPTION_TIERS))
        .optional()
        .describe('Emphasis by word index (the same count as phrases). Unnamed words are regular. Drawn by components and by your own html layer, never by the text styles, which show regular. An html layer gets the emphasis and slam words as KEYWORDS; caption-editorial-emphasis sets italic and emphasis (slam draws as emphasis); kinetic-slam, clip-wipe, particle-burst, neon-glow and neon-accent colour emphasis and slam words as keywords.'),
      trackId: z.string().uuid().optional().describe('An overlay track to use. Default: a new Captions track on top.'),
      component: z.enum(CAPTION_COMPONENTS).optional().describe("A caption component instead of text clips: one HTML clip animating every word in that component's look (style does not apply). Preview them with slates_list_motion_blocks (query: caption, type: component)."),
      html: htmlCompositionInput.optional().describe("Your own caption layer instead of a component or text clips: a composition that reads var WORDS = [{ text, start, end }], RAW_GROUPS (phrases as [first, last] word indexes), KEYWORDS (a Set of emphasis word indexes) and DURATION, which Slates fills from the words, phrases and tiers. The slates-layer-brand-captions guide is one ready to use and adapt. Its declared values become the clip's Inspector controls. Not with component or style."),
      variables: htmlVariablesInput.optional().describe(`${htmlVariablesInput.description} With html.`),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('captions', 'captions')
    if (input.component) await ctx.desktop().requireCapability('caption-components', 'caption components')
    if (input.html !== undefined) await ctx.desktop().requireCapability('caption-html', 'caption layers of your own')
    if (input.style === TEXT_FONTS_STYLE) await ctx.desktop().requireCapability('text-fonts', 'the plain text style')
    if (input.html !== undefined && input.component) throw new Error('html is your own caption layer and component a ready one. Pass one or the other.')
    if (input.html !== undefined && input.style) throw new Error('style is for text-clip captions; your html brings its own look. Pass one or the other.')
    if (input.variables && input.html === undefined) throw new Error('variables go with html, the composition that declares them.')
    if (input.component && input.style) throw new Error('style is for text-clip captions; a component brings its own look. Pass one or the other.')
    if (input.words && input.source && input.source !== 'words') throw new Error(`words go with source words; source ${input.source} finds its own.`)
    if (input.source === 'words' && !input.words) throw new Error('source words needs words: [{ text, start, end }] in timeline seconds.')
    const r = await ctx.desktop().post<CaptionsResult>('/agent/timeline/add-captions', input).catch((error: unknown) => {
      // The desktop lays them once it has heard every clip, so a second call would put a second set on the cut.
      if (error instanceof DesktopTimeoutError) {
        const heard = (input.source ?? (input.words ? 'words' : 'transcript')) === 'transcript'
        error.message = 'Slates is still working on these captions and puts them on by itself when it is done. Do not call this again yet. ' +
          (heard
            // Each of these ends: it joins the run in flight, or answers no speech or why the file cannot be read.
            ? 'To know when it is done, call slates_transcribe_asset (free) on the file behind each clip: it joins what is running and ends with the words, no speech, or an error (out of time: call it again, it still joins). When every one has ended, wait a minute and read slates_get_timeline. The captions are there, or no clip had words and there is nothing to caption. Call this again only if a clip had words and there are none.'
            : 'Read slates_get_timeline in 10 minutes. If the captions are not there then, tell the person and ask before you call this again.')
      }
      throw error
    })
    const lines = [
      input.component || input.html !== undefined
        ? `Added one ${input.component ?? 'caption layer'} clip over ${r.words} words (timing ${r.timing.join(', ')}) on ${r.createdTrack ? 'a new' : 'the'} track ${r.trackId}. ${describeFindings(r.findings)}`
        : `Added ${r.phrases} caption clip${r.phrases === 1 ? '' : 's'} (${r.words} words, timing ${r.timing.join(', ')}) on ${r.createdTrack ? 'a new' : 'the'} track ${r.trackId}.`,
      r.mismatches.length ? `Heard ≠ written in ${r.mismatches.length} place${r.mismatches.length === 1 ? '' : 's'}: ${r.mismatches.map((m) => `"${m.heard}" for "${m.written}" at ${m.start}s`).join('; ')}.` : '',
      r.skipped.length ? `Skipped: ${r.skipped.map((s) => `${s.clipId} (${s.reason})`).join('; ')}.` : '',
    ].filter(Boolean)
    return okWith(r, `${lines.join(' ')}`)
  },
}

export const importSubtitles: Operation<{
  projectId?: string; timelineId: string; path?: string; text?: string; style?: (typeof TEXT_STYLE_IDS)[number]; offsetSec?: number; name?: string
}> = {
  id: 'slates_import_subtitles',
  billable: false,
  description:
    "Put a subtitle file on a new track as text clips the user can edit and restyle, at the file's own times. Use it for a translated subtitle file or captions made elsewhere; for captions from speech use slates_add_captions. Tell the user what was left out when `skipped` is not empty.",
  input: z
    .object({
      projectId: z.string().uuid().optional().describe("Refused when the timeline is another project's."),
      timelineId: z.string().uuid().describe('The cut (slates_get_timeline or slates_list_timelines).'),
      path: localFile('path', ['srt', 'vtt']).optional().describe('A .srt or .vtt on this computer. path or text, not both.'),
      text: z.string().min(1).optional().describe("The file's contents, times included."),
      style: z.enum(TEXT_STYLE_IDS).optional().describe('A text style, as in slates_add_captions. Default: subtitle.'),
      offsetSec: z.number().finite().optional().describe('Seconds added to every time (negative: earlier). Without it, a file that counts from an hour is moved to the start.'),
      name: z.string().min(1).optional().describe("The new track's name. Default: Subtitles."),
    })
    .strict()
    .refine((d) => (d.path === undefined) !== (d.text === undefined), { message: 'Pass exactly one of path or text' }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('subtitle-files', SUBTITLE_FILES)
    const r = await ctx.desktop().post<{ trackId: string; subtitles: number; skipped: Array<{ line: number; reason: string }> }>('/agent/timeline/import-subtitles', input)
    const left = r.skipped.length ? ` Left out: ${r.skipped.map((s) => `line ${s.line} (${s.reason})`).join('; ')}.` : ''
    return okWith(r, `Added ${r.subtitles} subtitle${r.subtitles === 1 ? '' : 's'} on a new track ${r.trackId}.${left}`)
  },
}

export const exportCaptions: Operation<{ timelineId: string; outputPath: string; overwrite?: boolean }> = {
  id: 'slates_export_captions',
  billable: false,
  description:
    "Save a timeline's captions alone as a .srt or .vtt, for YouTube, Meta or a web page. Titles are left out when the timeline has captions. Fails if the file exists unless overwrite is true. For a caption file beside an exported video, pass captionFile to slates_export_video.",
  input: z
    .object({
      timelineId: z.string().uuid().describe('The cut (slates_get_timeline or slates_list_timelines).'),
      outputPath: localFile('outputPath', ['srt', 'vtt']).describe('Absolute path ending in .srt or .vtt.'),
      overwrite: z.boolean().optional(),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('subtitle-files', SUBTITLE_FILES)
    const r = await ctx.desktop().post<{ outputPath: string; cues: number; from: 'captions' | 'text' }>('/agent/timeline/export-captions', input)
    return ok(r, `Saved ${r.cues} caption${r.cues === 1 ? '' : 's'} to ${r.outputPath}${r.from === 'text' ? ' from the text clips: the timeline has no captions' : ''}.`)
  },
}

/** What HyperFrames' check found in a composition, returned by the check and on every add and update. */
type CompositionFinding = { code: string; message: string; selector?: string; fixHint?: string }

type CompositionFindings = { ok: boolean; errors: CompositionFinding[]; warnings: CompositionFinding[] }

/** Says what the check came to. The findings are in the answer's data, and are not said twice. */
const describeFindings = (f: CompositionFindings | undefined): string => {
  if (!f) return ''
  const count = (items: CompositionFinding[], word: string) => `${items.length} ${word}${items.length === 1 ? '' : 's'}`
  const warnings = f.warnings.length ? count(f.warnings, 'warning') : ''
  if (f.errors.length) return `Check found ${count(f.errors, 'error')}${warnings && ` and ${warnings}`}, listed in the data: fix the error${f.errors.length === 1 ? '' : 's'} before moving on.`
  return warnings ? `Check passed with ${warnings}, listed in the data.` : 'Check passed.'
}

export const addHtmlClip: Operation<{
  projectId: string; timelineId: string; trackId?: string
  startFrame: number; endFrame?: number; durationSec?: number
  html?: string; block?: string; variables?: Record<string, string | number | boolean>
}> = {
  id: 'slates_add_html_clip',
  description:
    "Put an HTML motion layer on the timeline: an animated caption, lower third, end card, title, logo sting or background plate, drawn on an overlay track in preview and export. An HTML clip is a composition, an HTML document with a GSAP timeline registered on window.__timelines. Pass your own html, or block with the name of a registry block (slates_list_motion_blocks) and its variables; html with block replaces the block's document and keeps its files. It loads the project's own pictures, SVGs, fonts, stylesheets and scripts by their path in the project's folder (images/logo.svg, fonts/Brand.woff2, css/brand.css, js/library.js; slates_get_project_directory gives the folder) and no other file; an export fails, naming the font, when a declared font does not load. Write data-motion-blur='on' on the root (Slates adds it when missing; 'off' opts out): HTML elements and SVG parts moved with x, y, scale or rotation blur by their real speed; 3D turns and canvas do not. Slates' composition check runs before the clip lands, then Slates draws the layer and checks how it moves; both sets of findings come back here: fix every error with slates_update_html_clip, look at the frames each motion_ warning names with slates_render_timeline_frames, and fix what you see there or say why it stays; the same warning after two fixes calls for a different design. Keep a transparent foreground and a background plate on separate tracks. Free. Read slates_get_timeline first for the frame rate and where clips sit. Craft: slates_get_prompting_guide (topic: slates-motion).",
  input: z
    .object({
      projectId: z.string().uuid(),
      timelineId: z.string().uuid().describe('The cut (slates_get_timeline or slates_list_timelines).'),
      trackId: z.string().uuid().optional().describe('An overlay track (slates_add_timeline_track, type overlay). Without it the desktop picks or makes one; createdTrack says which.'),
      startFrame: z.number().int().min(0).describe('Where the clip starts, in timeline frames.'),
      endFrame: z.number().int().min(1).optional().describe('The frame it ends before. Give endFrame or durationSec, not both; without either, the duration the composition or block declares.'),
      durationSec: z.number().positive().optional().describe('How long it shows, in seconds.'),
      html: htmlCompositionInput.optional().describe(`${htmlCompositionInput.description} html, block or both.`),
      block: z.string().min(1).optional().describe('A registry block name from slates_list_motion_blocks.'),
      variables: htmlVariablesInput.optional(),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('html-clips', 'HTML layers')
    if (input.html === undefined && input.block === undefined) throw new Error('Give html (a composition document) or block (a registry block name).')
    if (input.endFrame !== undefined && input.durationSec !== undefined) {
      const { timeline } = await ctx.desktop().get<{ timeline?: { id: string; frameRate: number } }>('/agent/timeline', { timelineId: input.timelineId })
      if (timeline?.id !== input.timelineId || input.startFrame + Math.max(1, Math.round(input.durationSec * timeline.frameRate)) !== input.endFrame) {
        throw new Error('The length and end frame disagree. Give just endFrame or durationSec.')
      }
      const { durationSec: _sameLength, ...frames } = input
      input = frames
    }
    const r = await ctx.desktop().post<{ clipId: string; trackId: string; createdTrack: boolean; findings?: CompositionFindings }>('/agent/timeline/add-html-clip', input)
    return okWith(r, `Added HTML clip ${r.clipId} on ${r.createdTrack ? 'a new' : 'the'} track ${r.trackId}. ${describeFindings(r.findings)}`)
  },
}

export const updateHtmlClip: Operation<{ projectId: string; clipId: string; html?: string; variables?: Record<string, string | number | boolean> | null }> = {
  id: 'slates_update_html_clip',
  description:
    "Change an HTML clip's composition or its variables. Like slates_add_html_clip, the composition loads the project's own pictures, SVGs, fonts, stylesheets and scripts by their path in the project's folder. Slates' composition check and motion check run again and their findings come back here: fix every error, and look at the frames each motion_ warning names before moving on. Only what you pass changes. To move it or change how long it shows, use slates_edit_timeline_clips (move, trim).",
  input: z
    .object({
      projectId: z.string().uuid(),
      clipId: z.string().uuid().describe('An HTML clip (slates_get_timeline).'),
      html: htmlCompositionInput.optional().describe(`${htmlCompositionInput.description} Replaces the whole document.`),
      variables: htmlVariablesInput.nullable().optional().describe(`${htmlVariablesInput.description} Replaces them all; null clears them.`),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('html-clips', 'HTML layers')
    if (input.html === undefined && input.variables === undefined) throw new Error('Pass html or variables to change.')
    const r = await ctx.desktop().post<{ clipId: string; findings?: CompositionFindings }>('/agent/timeline/update-html-clip', input)
    return okWith(r, `Updated HTML clip ${r.clipId}. ${describeFindings(r.findings)}`)
  },
}

const LAYER_PARTS = "changing a layer's words, colours, fonts and timing in place"

export const getHtmlClipParts: Operation<{ projectId?: string; clipId: string }> = {
  id: 'slates_get_html_clip_parts',
  billable: false,
  description:
    "Read what can be changed inside a graphic, title or motion block already on the timeline: each piece of text, colour, font and animation timing in its HTML, with an id, a label and its value now. Read this, then change only those with slates_patch_html_clip, instead of rewriting the document with slates_update_html_clip. Values a composition declares itself are not here: set those as `variables`. Returns `base`, which the patch needs. Writes nothing. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    clipId: z.string().uuid().describe('An HTML clip (slates_get_timeline).'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layer-parts', LAYER_PARTS)
    return ok(await ctx.desktop().post('/agent/timeline/inspect-html-clip', input))
  },
}

export const patchHtmlClip: Operation<{
  projectId?: string
  clipId: string
  base: string
  edits: Array<{ id: string; value: string | { start?: number; duration?: number; ease?: string } } | { find: string; replace: string }>
}> = {
  id: 'slates_patch_html_clip',
  billable: false,
  description:
    "Change words, colours, fonts or animation timing inside a graphic on the timeline and leave every other character of it alone. Read it with slates_get_html_clip_parts first and pass its `base`. Each edit is `{ id, value }` for a part (text; a colour as #rrggbb; a font name; or `{ start, duration, ease }` in seconds for timing), or `{ find, replace }` for exact text that appears once in the HTML. All the edits are made or none is. Refused if the layer changed since you read it: read it again. Returns the new `base`, so you can patch again, and the composition check's findings: fix every error. Free.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    clipId: z.string().uuid().describe('An HTML clip (slates_get_timeline).'),
    base: z.string().min(1).describe('From slates_get_html_clip_parts, or the last patch.'),
    edits: z.array(z.union([
      z.object({
        id: z.string().min(1).describe('A part from slates_get_html_clip_parts.'),
        value: z.union([z.string(), z.object({ start: z.number().min(0).optional(), duration: z.number().min(0).optional(), ease: z.string().min(1).optional() }).strict()]),
      }).strict(),
      z.object({ find: z.string().min(1).describe('Exact text that is in the HTML once.'), replace: z.string() }).strict(),
    ])).min(1).max(200),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layer-parts', LAYER_PARTS)
    const r = await ctx.desktop().post<{ clipId: string; base: string; findings?: CompositionFindings }>('/agent/timeline/patch-html-clip', input)
    return okWith(r, `Changed HTML clip ${r.clipId}. ${describeFindings(r.findings)}`)
  },
}

export const checkComposition: Operation<{ html: string; projectId?: string }> = {
  id: 'slates_check_composition',
  description:
    "Check a composition before it lands, with Slates' composition check: its errors and warnings, each with a code, a message and, where it has one, the selector it found. Writes nothing. A file the composition names by its path in the project's folder (a picture, SVG, font, stylesheet or script) is served to it, so name one there instead of a remote address the check flags. Pass `projectId` to have the check read the script and style files it names there too. slates_add_html_clip and slates_update_html_clip run the same check, and also draw the layer to check how it moves, so use this one while drafting.",
  input: z.object({
    html: htmlCompositionInput,
    projectId: z.string().uuid().optional().describe('The project whose files the HTML names by path.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('html-clips', 'HTML layers')
    const r = await ctx.desktop().post<CompositionFindings>('/agent/compositions/check', input)
    return okWith(r, `${describeFindings(r)}`)
  },
}

type MotionRegistryListing = { items: Array<{ name: string; type: (typeof MOTION_REGISTRY_TYPES)[number]; title?: string; description?: string; tags?: string[] }>; total: number; source: string; fetchedAt: string; offline?: boolean }

export const listMotionBlocks: Operation<{ query?: string; type?: (typeof MOTION_REGISTRY_TYPES)[number] }> = {
  id: 'slates_list_motion_blocks',
  description:
    "Search the motion block library for ready-made motion layers, such as captions, lower thirds and end cards: each item's name, type, title, description and tags. The list is the library at the version this Slates build runs, so every item in it draws here. Put a block on the timeline with slates_add_html_clip (block: its name).",
  input: z
    .object({
      query: z.string().min(1).max(200).optional().describe('Words to match, such as "lower third" or "kinetic caption".'),
      type: z.enum(MOTION_REGISTRY_TYPES).optional().describe('Default: block, the items slates_add_html_clip takes.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('html-clips', 'HTML layers')
    const r = await ctx.desktop().get<MotionRegistryListing>('/agent/compositions/registry', { query: input.query, type: input.type })
    const rows = r.items.map((i) => `- ${i.name} (${i.type})${i.title ? `: ${i.title}` : ''}${i.description ? ` — ${i.description}` : ''}${i.tags?.length ? ` [${i.tags.join(', ')}]` : ''}`)
    const shown = r.total > r.items.length ? `${r.items.length} of ${r.total} registry items (search to narrow it)` : `${r.items.length} registry item${r.items.length === 1 ? '' : 's'}`
    const from = r.offline ? `the list saved ${r.fetchedAt} (the registry could not be reached)` : `${r.source}, fetched ${r.fetchedAt}`
    return ok(r, `${shown} from ${from}.\n${rows.join('\n')}`)
  },
}

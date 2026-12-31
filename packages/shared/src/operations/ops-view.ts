import { ok, type Operation } from './op-contract.js'
import { COLOUR_GRADE, deliveryAspectInput } from './timeline-inputs.js'
import { z } from 'zod/v3'

// The view's three lists, mirrored from the desktop's `@shared/types/view`
// (`LENSES`, `CUT_SIDES`, `DOCK_SECTIONS`), which this package cannot import.
// Lockstep check 12 fails when they differ.
const VIEW_LENSES = ['board', 'media', 'script'] as const

const VIEW_CUT_SIDES = ['bottom', 'left', 'right'] as const

const VIEW_DOCK_SECTIONS = ['storyboards', 'library', 'folders', 'pinned'] as const

// W3: the one window's two layouts (`WINDOW_LAYOUTS`), and its shape (`SHAPE_SETTINGS`).
const VIEW_WINDOW_LAYOUTS = ['plan', 'edit'] as const

// What the timeline's Viewer shows (`VIEWER_MODES`).
const VIEW_VIEWER_MODES = ['source', 'timeline'] as const

const VIEW_SHAPE_SETTINGS = ['auto', 'landscape', 'vertical'] as const

// 1.6.1: what the user is looking at. Mirrors slate's `@shared/types/view` (lockstep check 12).
const VIEW_BOARD_LEVELS = ['film', 'scenes', 'shot'] as const

const VIEW_BOARD_FILTERS = ['all', 'with-clip', 'without-clip'] as const

const VIEW_MEDIA_TABS = ['all', 'images', 'videos', 'audio'] as const

const VIEW_SETTINGS_PANES = ['account', 'ai', 'storage', 'logs', 'general', 'shortcuts', 'about', 'keys'] as const

const PLAY_RATES = [-8, -4, -2, -1, 1, 2, 4, 8] as const

const OWN_SHORTCUTS = 'keyboard shortcuts of your own'

type DockSection = (typeof VIEW_DOCK_SECTIONS)[number]

/** What each dock section is called on screen. */
const DOCK_SECTION_NAMES: Record<DockSection, string> = { storyboards: 'Boards', library: 'Library', folders: 'Folders', pinned: 'Pinned' }

const gridSelectionInput = z.object({ rowKeys: z.array(z.string()), aspects: z.array(deliveryAspectInput) }).strict()

/** The shape both view ops speak. Mirrors `ViewReport` in the desktop's
 *  `@shared/types/view`; the desktop is the only writer, and it answers every
 *  call with what its own stores settled on. */
interface ViewShape {
  projectId: string | null
  lens: (typeof VIEW_LENSES)[number]
  cut: { open: boolean; full: boolean; side: (typeof VIEW_CUT_SIDES)[number]; height: number; width: number; timelineId?: string | null; format?: string; gridSelection?: z.infer<typeof gridSelectionInput>; automation?: Array<{ trackId: string; line: string }> }
  /** The mixer under the timeline; it and `cut.automation` are absent from a desktop that has neither. */
  soundRoom?: { open: boolean; strip: string | null; height: number; soloLanes: string[] }
  /** The wheels, curves and scopes under the timeline; absent from a desktop without them. */
  colourRoom?: { open: boolean; height: number }
  /** `folded` is absent from a desktop whose view predates folding. */
  leftDock: { open: boolean; width: number; folded?: DockSection[] }
  studioAgent: { enabled: boolean; open: boolean; width: number }
  /** Absent from a desktop older than 1.6.0. */
  script?: { details: boolean; textScale?: number; panelShotId?: string | null }
  // 1.6.1 (absent from older desktops)
  board?: { id: string | null; level: string; cardWidth: number; filter: string; linkedClips: boolean; scriptFollowsDrag: boolean; collapsedSceneIds: string[] }
  media?: { tab: string | null; folderId: string | null; unfiledOnly: boolean; search: string; favoritesOnly: boolean; linkedOnly: boolean; rounds: boolean; cardSize: number; sourcesShown: string[]; hiddenCategoryIds: string[] }
  library?: { categoryId: string | null }
  /** `mode` and `sourceAssetId`: the timeline's Viewer, absent from a desktop of 1.6.2 or older. */
  viewer?: { assetId: string | null; mode?: 'source' | 'timeline'; sourceAssetId?: string | null }
  compare?: { open: boolean; assetIds: string[] }
  review?: { on: boolean; notesOpen: boolean; assetIds: string[] | null }
  animatic?: { open: boolean }
  settings?: { open: boolean }
  composer?: { open: boolean }
  /** W3 (slate a4f829b): the layout and which areas show; absent from older desktops. */
  window?: {
    layout: 'plan' | 'edit'
    lens: boolean
    viewer: boolean
    inspector: 'column' | 'folded' | null
    timeline: boolean
    lensWidth: number
    // Layouts as presets (desktops with `layout-presets`); older desktops leave these out.
    preset?: string
    presetName?: string
    changed?: boolean
    presets?: Array<{ id: string; name: string; builtIn: boolean }>
    shape?: 'landscape' | 'vertical'
    shapeSetting?: (typeof VIEW_SHAPE_SETTINGS)[number]
  }
  layers?: string[]
  notes?: string[]
  /** When the desktop last reported it. */
  updatedAt: string
}

/** 1.6.1: what the user is looking at, in the words on screen. Empty parts are left out. */
const describeLooking = (v: ViewShape): string => {
  const parts: string[] = []
  if (!v.projectId) parts.push('Home (the project list) is showing.')
  if (v.board?.id) {
    const level = v.board.level === 'film' ? 'Film' : v.board.level === 'shot' ? 'Shot' : 'Scenes'
    const filter = v.board.filter === 'with-clip' ? ', Filter: With a linked clip' : v.board.filter === 'without-clip' ? ', Filter: Without a linked clip' : ''
    parts.push(`The open board is ${v.board.id} (View: ${level}${filter}).`)
  }
  if (v.library?.categoryId) parts.push(`A Library page is in Media's place (category ${v.library.categoryId}).`)
  else if (v.media) {
    const narrowing = [
      v.media.unfiledOnly && 'No folder only',
      v.media.search && `search "${v.media.search}"`,
      v.media.favoritesOnly && 'favorites only',
      v.media.linkedOnly && 'only with linked videos',
    ].filter(Boolean)
    parts.push(`Media's tab is ${v.media.tab}${narrowing.length ? `, narrowed to ${narrowing.join(', ')}` : ''}.`)
  }
  if (v.media?.folderId) parts.push(`Folder ${v.media.folderId} is chosen: new pictures land in it.`)
  if (v.viewer?.assetId) parts.push(`The picture viewer is open on ${v.viewer.assetId}.`)
  if (v.viewer?.mode === 'source' && v.viewer.sourceAssetId) parts.push(`The timeline's Viewer shows the clip ${v.viewer.sourceAssetId} (Source).`)
  if (v.soundRoom?.open) parts.push(`The Sound room is open (${v.soundRoom.height}px)${v.soundRoom.strip ? ` on ${v.soundRoom.strip === 'master' ? 'the master' : `track ${v.soundRoom.strip}`}` : ''}.`)
  if (v.soundRoom?.soloLanes.length) parts.push(`Only these tracks play in the preview (solo): ${v.soundRoom.soloLanes.join(', ')}.`)
  if (v.colourRoom?.open) parts.push(`The Colour room is open (${v.colourRoom.height}px).`)
  if (v.cut.automation?.length) parts.push(`Automation lines show on ${v.cut.automation.map((a) => `track ${a.trackId} (${a.line})`).join(', ')}.`)
  if (v.compare?.open) parts.push(`Compare is open on ${v.compare.assetIds.length} items.`)
  if (v.animatic?.open) parts.push('The animatic is up.')
  if (v.settings?.open) parts.push('Settings is open.')
  if (v.composer && !v.composer.open) parts.push("The prompt box is hidden (the ' key shows it).")
  if (v.script?.panelShotId) parts.push(`The Script page's shot panel is open on Shot ${v.script.panelShotId}.`)
  if (v.layers?.length) parts.push(`Open over the page: ${v.layers.join(', ')}.`)
  if (v.notes?.length) parts.push(`Not applied: ${v.notes.join('; ')}.`)
  return parts.length ? ' ' + parts.join(' ') : ''
}

const describeView = (v: ViewShape): string => {
  const under = v.window ? 'along the bottom of the window' : `under the ${v.lens} tab`
  const where = v.window && !v.window.timeline
    ? 'hidden'
    : v.cut.full
      ? 'filling the workspace'
      : v.cut.open
        ? v.cut.side === 'bottom'
          ? `a ${v.cut.height}px band ${under}`
          : `a ${v.cut.width}px column on the ${v.cut.side} of the ${v.lens} tab`
        : 'closed, resting as one line at the bottom'
  const areas = v.window
    ? [v.window.lens && `the ${v.lens} tab`, v.window.viewer && 'the Viewer', v.window.inspector && (v.window.inspector === 'column' ? 'the Inspector drawer open' : 'the Inspector drawer shut for want of room'), v.window.timeline && 'the timeline'].filter(Boolean) as string[]
    : []
  const agent = v.studioAgent.enabled
    ? v.studioAgent.open
      ? `the Slates Director panel is open (${v.studioAgent.width}px)`
      : 'the Slates Director panel is closed'
    : 'Slates Director is switched off in Settings'
  return (
    `The ${v.lens} tab is ${v.window && !v.window.lens ? 'hidden' : 'showing'}. The timeline is ${where}. ` +
    `The project navigator is ${v.leftDock.open ? `open (${v.leftDock.width}px)` : 'closed'}, and ${agent}.` +
    (v.leftDock.folded?.length ? ` Folded in the navigator: ${v.leftDock.folded.map((f) => DOCK_SECTION_NAMES[f] ?? f).join(', ')}.` : '') +
    (v.window
      ? ` The window is in the ${v.window.presetName ?? (v.window.layout === 'edit' ? 'Edit' : 'Plan')} layout${
          v.window.changed ? ' (changed since it was saved)' : ''
        }${v.window.shape ? `, ${v.window.shape}` : ''}, showing ${
          areas.length > 1 ? `${areas.slice(0, -1).join(', ')} and ${areas.at(-1)}` : areas[0] ?? 'none of its areas'
        }.`
      : '') +
    (v.script ? ` The Script page shows ${v.script.details ? 'Words + shots (each shot\'s picture beside its words)' : 'Words (the words alone)'}.` : '') +
    describeLooking(v)
  )
}

/**
 * How the Slates window is ARRANGED right now — which lens is showing, where
 * the timeline sits, which side panels are open. Read it before rearranging
 * anything, so you change one thing and leave the rest as the user had it.
 */
export const getView: Operation<Record<string, never>> = {
  id: 'slates_get_view',
  description:
    "What the user is looking at in Slates: Home or a project, the tab (Media, Script or Board), the open board and its View and Filter, Media's tab, chosen folder and narrowing, a Library page, the picture viewer, the timeline Viewer's mode and clip, Compare, the animatic, Settings, whether the prompt box is hidden, the timeline, its automation lines, the Sound room, the Colour room and the side panels, and, from a desktop with the one-window layout, the window's layout (Edit, Plan or one the user saved, whether it changed since saved, the landscape or vertical shape, which areas show, the Viewer's Inspector drawer open or shut for want of room), and any dialog or menu open over the page. New desktops also report cut.format and the selected variant grid rows and aspects. Read it before telling the user where to click.",
  input: z.object({}).strict(),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('view', 'the window layout')
    const r = await ctx.desktop().get<{ view: ViewShape | null; reason?: string }>('/agent/view')
    if (!r.view) {
      return {
        text: r.reason
          ? `Slates has not reported a window layout yet (${r.reason}).`
          : 'Slates has not reported a window layout yet.',
        data: { view: null },
      }
    }
    return { text: describeView(r.view), data: { view: r.view } }
  },
}

/**
 * Rearrange the window. Every field is optional and only what you name moves,
 * so parking the timeline does not also change the lens.
 *
 * 🚨 THE APP ANSWERS, NOT THE REQUEST. Sizes are clamped by the app's own
 * rules and the reply reports what it settled on — ask for a 10px timeline and
 * you are told 420, because that is what is on the user's screen. A window too
 * small to show the timeline beside the board will not split at all; it shows
 * the timeline full-screen instead, and says so.
 */
export const setView: Operation<{
  projectId?: string | null
  lens?: (typeof VIEW_LENSES)[number]
  cut?: { open?: boolean; full?: boolean; side?: (typeof VIEW_CUT_SIDES)[number]; height?: number; width?: number; timelineId?: string; format?: string; gridSelection?: z.infer<typeof gridSelectionInput>; playRate?: number; automation?: Array<{ trackId: string; line?: string }> }
  soundRoom?: { open?: boolean; strip?: string; soloLanes?: string[] }
  colourRoom?: { open?: boolean }
  leftDock?: { open?: boolean; width?: number; folded?: DockSection[] }
  studioAgent?: { open?: boolean; width?: number }
  script?: { details?: boolean; textScale?: number; panelShotId?: string | null }
  board?: { id?: string; sceneId?: string; level?: (typeof VIEW_BOARD_LEVELS)[number]; cardWidth?: number; filter?: (typeof VIEW_BOARD_FILTERS)[number]; linkedClips?: boolean; scriptFollowsDrag?: boolean; collapsedSceneIds?: string[] }
  media?: { tab?: (typeof VIEW_MEDIA_TABS)[number]; folderId?: string | null; unfiledOnly?: boolean; search?: string; favoritesOnly?: boolean; linkedOnly?: boolean; rounds?: boolean; cardSize?: number; revealAssetId?: string }
  library?: { categoryId: string | null }
  viewer?: { assetId?: string | null; mode?: (typeof VIEW_VIEWER_MODES)[number] }
  compare?: { open?: boolean; assetIds?: string[] }
  review?: boolean
  reviewAssetIds?: string[] | null
  animatic?: { open: boolean; fromShotId?: string }
  settings?: { open?: boolean; pane?: (typeof VIEW_SETTINGS_PANES)[number]; shortcuts?: Record<string, string | null> }
  composer?: { open: boolean }
  window?: {
    layout?: (typeof VIEW_WINDOW_LAYOUTS)[number]
    preset?: string
    reset?: boolean
    shape?: (typeof VIEW_SHAPE_SETTINGS)[number]
    viewer?: boolean
    inspector?: boolean
    lensWidth?: number
  }
}> = {
  id: 'slates_set_view',
  description:
    "Show or open something in the app as the user's clicks would. Switch project, tab, board, scene or cut. Set Board view and filters, narrow Media, open Library or a Media card, show a picture, clip, Compare, Review, animatic or Settings. Change the Script layout and text size, Board card size and linked clips, the dock or Director panel, or the one-window layout and its areas. soundRoom shows a mixer strip and its effects: use it to show a change you made in the mix, or before asking for a level by ear. colourRoom shows the picked clip's wheels, curves and scopes: use it to show a grade, or before asking for a judgement. cut.automation shows a track's or clip's values over time as a line: use it after you write keyframes, so the user can see and drag them. It changes the view only. The app applies the fields it can and returns the settled view and any refusals. Opening a different project restores its own view and applies the project change alone. On 1.6.27 and older, send projectId on its own.",
  input: z
    .object({
      projectId: z.string().nullable().optional().describe('Open this project, or null for Home. Opening another project applies this field alone. On 1.6.27 and older, send it separately.'),
      lens: z.enum(VIEW_LENSES).optional().describe('Which tab the centre shows.'),
      cut: z
        .object({
          open: z.boolean().optional().describe('Show or hide the timeline.'),
          full: z.boolean().optional().describe('Give the timeline the whole workspace.'),
          side: z
            .enum(VIEW_CUT_SIDES)
            .optional()
            .describe('Where the timeline is parked; picking a side opens the timeline. On a desktop with the one-window layout it always runs along the bottom: another side comes back as a note and is not applied.'),
          height: z.number().optional().describe("The bottom band's height in px."),
          width: z.number().optional().describe("The side column's width in px; with the one-window layout, the Viewer's width in the Plan layout."),
          timelineId: z.string().optional().describe('The named cut to show on the timeline (slates_list_timelines).'),
          format: deliveryAspectInput.optional().describe('Preview this delivery format; requires ad-variant-export.'),
          gridSelection: gridSelectionInput.optional().describe('Selected existing grid rows and delivery formats; requires ad-variant-export. Does not export.'),
          playheadFrame: z.number().int().min(0).optional().describe('Move the open timeline playhead to this frame.'),
          play: z.boolean().optional().describe('Start (true) or pause (false) timeline playback.'),
          playRate: z.number().refine((v) => (PLAY_RATES as readonly number[]).includes(v), { message: `playRate is one of ${PLAY_RATES.join(', ')}` }).optional().describe(`Play at this rate: ${PLAY_RATES.join(', ')}. 1 is ordinary play; below 0 runs backward. Every other rate has no sound. Only watching: no clip changes.`),
          automation: z
            .array(z.object({ trackId: z.string(), line: z.string().optional().describe('volume (default), pan or <effect id>/<parameter>.') }).strict())
            .optional()
            .describe('Every sound track of the open timeline to show a line on; an empty list hides them all. A track or line that is not there comes back in the notes, with the lines the track has.'),
        })
        .strict()
        .optional(),
      soundRoom: z
        .object({
          open: z.boolean().optional(),
          strip: z.string().optional().describe("The strip shown large: a track's id, or master."),
          soloLanes: z.array(z.string()).optional().describe('Every track to solo; an empty list ends solo. Only the preview hears it, never an export.'),
        })
        .strict()
        .optional()
        .describe('The mixer under the timeline.'),
      colourRoom: z
        .object({ open: z.boolean().optional() })
        .strict()
        .optional()
        .describe('The colour wheels, curves and scopes under the timeline, for the picked clip. It takes the place of the Sound room.'),
      leftDock: z
        .object({
          open: z.boolean().optional(),
          width: z.number().optional().describe('Width in px.'),
          folded: z
            .array(z.enum(VIEW_DOCK_SECTIONS))
            .optional()
            .describe('Every section to fold to its title (storyboards is Boards); a section not named unfolds. Applies to the open project.'),
        })
        .strict()
        .optional()
        .describe('The project navigator on the left.'),
      studioAgent: z
        .object({
          open: z.boolean().optional(),
          width: z.number().optional().describe('Width in px.'),
        })
        .strict()
        .optional()
        .describe('The Slates Director panel on the right. It cannot be opened while the agent is off in Settings.'),
      script: z
        .object({
          details: z.boolean().optional().describe("Words + shots (true): each shot's picture beside its words on the Script page. Words (false): the words alone."),
          textScale: z.number().optional().describe("The page's text size; 1 is the default."),
          panelShotId: z.string().nullable().optional().describe("Open this Shot's details panel on the Script page (it binds the Shot to the prompt box, as a click does); null closes it."),
        })
        .strict()
        .optional()
        .describe('The Script page.'),
      board: z
        .object({
          id: z.string().optional().describe('Open this board (on Board and Script).'),
          sceneId: z.string().optional().describe('Scroll the Board to this scene.'),
          level: z.enum(VIEW_BOARD_LEVELS).optional().describe('View: Film (posters), Scenes (the working card) or Shot (each card open).'),
          cardWidth: z.number().optional().describe('Card width in px, anywhere between the stops.'),
          filter: z.enum(VIEW_BOARD_FILTERS).optional().describe('Filter: every shot, only shots with a linked clip, or only shots without one.'),
          linkedClips: z.boolean().optional().describe('Show the row of linked clips under each shot.'),
          scriptFollowsDrag: z.boolean().optional().describe("The board menu's Script follows a drag."),
          collapsedSceneIds: z.array(z.string()).optional().describe('Every scene to fold; a scene not named unfolds.'),
        })
        .strict()
        .optional(),
      media: z
        .object({
          tab: z.enum(VIEW_MEDIA_TABS).optional(),
          folderId: z.string().nullable().optional().describe('Choose this folder (new pictures land in it), or null for all media.'),
          unfiledOnly: z.boolean().optional().describe('Show only media in no folder.'),
          search: z.string().optional().describe("Media's search box (matches prompts)."),
          favoritesOnly: z.boolean().optional(),
          linkedOnly: z.boolean().optional().describe('Images tab: only pictures with a linked video.'),
          rounds: z.boolean().optional().describe('Group by generation.'),
          cardSize: z.number().optional().describe('Card size in px.'),
          revealAssetId: z.string().optional().describe('Jump to this card in Media, undoing only what hides it (the app says what it changed).'),
        })
        .strict()
        .optional(),
      library: z.object({ categoryId: z.string().nullable() }).strict().optional().describe("Open a Library category's page in Media's place; null goes back to the grid."),
      viewer: z
        .object({
          assetId: z.string().nullable().optional().describe("A picture opens in the picture viewer; a clip plays in the timeline's Viewer (Source), on desktops after 1.6.2. null closes the picture viewer."),
          mode: z.enum(VIEW_VIEWER_MODES).optional().describe("What the timeline's Viewer shows: source (a clip opened to watch) or timeline (the timeline). Compare opens through compare.open. Desktops from 1.6.3."),
        })
        .strict()
        .refine((v) => v.assetId !== undefined || v.mode !== undefined, { message: 'viewer: name assetId or mode' })
        .optional(),
      compare: z
        .object({ open: z.boolean().optional(), assetIds: z.array(z.string()).max(4).optional().describe('The compare set, two to four items.') })
        .strict()
        .optional(),
      review: z.boolean().optional().describe("Review mode on or off, as the Viewer's Review button: on shows the Viewer with the Notes view in its drawer, where the person marks, rates and sends notes."),
      reviewAssetIds: z.array(z.string()).nullable().optional().describe('With review on: the pictures and clips the arrow keys step through (a round to review); null steps through what is on screen. Turns review on.'),
      animatic: z.object({ open: z.boolean(), fromShotId: z.string().optional() }).strict().optional().describe('Play the board as a rough cut from a Shot (the Board or Script tab must be showing).'),
      settings: z.object({
        open: z.boolean().optional(),
        pane: z.enum(VIEW_SETTINGS_PANES).optional().describe('With open: true.'),
        shortcuts: z.record(z.string().nullable()).optional().describe("The person's own keys, only when they ask: a command id to a key ('Ctrl+Shift+K', 'F9'), null to take its key away, 'default' to put its own back. A key that is taken or needed comes back in the notes, and so does an id that is not there, with the nearest ones."),
      }).strict()
        .refine((s) => s.open !== undefined || (s.shortcuts !== undefined && s.pane === undefined), { message: 'settings: say open, or give shortcuts alone' })
        .optional().describe('Open Settings, on a pane (ai is AI tools, keys is API keys, shortcuts is the keyboard), or change the keyboard shortcuts.'),
      composer: z.object({ open: z.boolean() }).strict().optional().describe('Show or hide the prompt box.'),
      window: z
        .object({
          layout: z.enum(VIEW_WINDOW_LAYOUTS).optional().describe('edit gives the Viewer the room, with Media, Board and Script a column at its left; plan gives it to them, with the Viewer a column at their right.'),
          preset: z
            .string()
            .min(1)
            .optional()
            .describe("Switch to this layout, by id or by name in any case: Edit, Plan or one the user saved (slates_get_view lists them in window.presets). An unknown name comes back as a note naming the layouts."),
          reset: z.boolean().optional().describe("true puts the current layout back as it was saved (the Layout map's Reset layout)."),
          shape: z
            .enum(VIEW_SHAPE_SETTINGS)
            .optional()
            .describe('landscape: the timeline full width along the bottom. vertical: the Viewer and the Inspector full height at the right, Media, Board and Script over the timeline at the left. auto follows the open timeline (vertical while it is taller than wide).'),
          viewer: z.boolean().optional().describe('Show or hide the Viewer.'),
          inspector: z.boolean().optional().describe("Open or shut the Inspector, the Viewer's drawer (opening it shows the Viewer); in a window with no room, Media, Board and Script fold to make room."),
          lensWidth: z.number().optional().describe("The Media, Board and Script column's width in px in the Edit layout."),
        })
        .strict()
        .optional()
        .describe('The one window (desktops with it): its layout, its shape and which areas show.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('view', 'the window layout')
    if (Object.keys(input).length === 0) {
      throw new Error('Name at least one field to change, e.g. lens, board, media, viewer or settings.')
    }
    // The 1.6.1 fields need a desktop that knows them; an older one would drop them without a word.
    const LOOKING = ['projectId', 'board', 'media', 'library', 'viewer', 'compare', 'animatic', 'settings', 'composer'] as const
    const widened =
      LOOKING.some((k) => input[k] !== undefined) ||
      input.cut?.timelineId !== undefined ||
      input.script?.textScale !== undefined ||
      input.script?.panelShotId !== undefined
    if (widened) await ctx.desktop().requireCapability('view-v2', 'showing and opening things in the window')
    if (input.window?.preset !== undefined || input.window?.reset !== undefined || input.window?.shape !== undefined) {
      await ctx.desktop().requireCapability('layout-presets', 'choosing a layout or the window shape')
    }
    if (input.cut?.format !== undefined || input.cut?.gridSelection !== undefined) {
      await ctx.desktop().requireCapability('ad-variant-export', 'delivery preview and variant grid selection')
    }
    if (input.review !== undefined || input.reviewAssetIds !== undefined) await ctx.desktop().requireCapability('view-review', 'Review mode')
    if (input.colourRoom !== undefined) await ctx.desktop().requireCapability('colour-grade', COLOUR_GRADE)
    if (input.cut?.playRate !== undefined) await ctx.desktop().requireCapability('play-rate', 'playing backward and faster')
    if (input.settings?.shortcuts !== undefined || input.settings?.pane === 'shortcuts') await ctx.desktop().requireCapability('own-shortcuts', OWN_SHORTCUTS)
    // `window`, `soundRoom` and `cut.automation` have no capability token. An older desktop's view report leaves them
    // out, and it refuses a patch of nothing else as empty or drops them without a word, so read the report first.
    const onlyWindow = input.window !== undefined && Object.entries(input).every(([k, v]) => k === 'window' || v === undefined)
    if (onlyWindow || input.soundRoom !== undefined || input.cut?.automation !== undefined) {
      const { view } = await ctx.desktop().get<{ view: ViewShape | null }>('/agent/view')
      const lacks = !view
        ? null
        : input.soundRoom !== undefined && view.soundRoom === undefined
          ? 'Sound room'
          : input.cut?.automation !== undefined && view.cut.automation === undefined
            ? 'automation lines'
            : onlyWindow && view.window === undefined
              ? 'one-window layout'
              : null
      if (lacks) return { text: `Nothing was changed: this Slates has no ${lacks}; update Slates.`, data: { view } }
    }
    const r = await ctx.desktop().post<{ view: ViewShape | null; reason?: string }>('/agent/view', input)
    if (!r.view) {
      return { text: r.reason ? `Nothing was changed (${r.reason}).` : 'Nothing was changed.', data: { view: null } }
    }
    // A desktop whose view predates folding takes the patch and ignores `folded`.
    const noFolds = input.leftDock?.folded !== undefined && r.view.leftDock.folded === undefined
      ? " This Slates cannot fold the navigator's sections; update Slates."
      : ''
    // A desktop from before the one window takes the patch and ignores `window`.
    const noWindow = input.window !== undefined && r.view.window === undefined
      ? ' This Slates has no one-window layout, so window was not applied; update Slates.'
      : ''
    return { text: describeView(r.view) + noFolds + noWindow, data: { view: r.view } }
  },
}

/**
 * SHOW AND POINT (1.6.1). The manual's pictures and a ring around a live control, so an agent can
 * answer "where is it?" with the thing itself instead of a paragraph. Neither changes the project or
 * the view. The pictures come from the INSTALLED app (it ships them), so they show the user's version;
 * the public URL is for a client that renders only links. Decisions 13-16 in second-brain
 * plans/2026-09-30-slates-manual-for-llms-1-6-1-decisions.md.
 */
export const getManualPicture: Operation<{ id?: string }> = {
  id: 'slates_get_manual_picture',
  description:
    'A picture of a Slates screen from the app manual, with numbered callouts and their legend, taken from the version the user runs. Pass the picture id the manual names (app-manual sections show "Picture `id`"); no id lists them. Show one when the user cannot find something or asks what a screen looks like; never unasked. When the control is on screen, slates_highlight_control points at the real thing instead.',
  input: z
    .object({ id: z.string().min(1).optional().describe('Picture id from the manual, e.g. "window-overview". Omit to list.') })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('manual-pictures', "the manual's pictures")
    if (!input.id) {
      const r = await ctx.desktop().get<{ appVersion: string; pictures: Array<{ id: string; title: string; url: string }> }>('/agent/manual/pictures')
      return ok(r, r.pictures.length ? r.pictures.map((p) => `${p.id}: ${p.title}`).join('\n') : 'This Slates ships no manual pictures.')
    }
    const p = await ctx.desktop().get<{
      id: string
      title: string
      data: string
      mimeType: string
      url: string
      appVersion: string
      callouts: Array<{ n: number; target: string; name: string }>
    }>('/agent/manual/picture', { id: input.id })
    const legend = p.callouts.length ? '\n' + p.callouts.map((c) => `${c.n}. ${c.name} (${c.target})`).join('\n') : ''
    return {
      text: `${p.title} (Slates ${p.appVersion}). Link: ${p.url}${legend}`,
      images: [{ data: p.data, mimeType: p.mimeType }],
      data: { id: p.id, title: p.title, url: p.url, appVersion: p.appVersion, callouts: p.callouts },
    }
  },
}

export const highlightControl: Operation<{ target?: string; caption?: string; list?: boolean }> = {
  id: 'slates_highlight_control',
  description:
    "Point at a control in the user's Slates window: a grey outline around it for a few seconds, with your caption beside it. It clicks nothing and never changes the view; the user's next click clears it. Target ids are listed at the end of each app-manual surface section (\"controls you can point at\"), or pass list:true to get every id with whether it is on screen now. shown:false means it is not on screen: tell the user the way there, or open that view with slates_set_view if they want you to.",
  input: z
    .object({
      target: z.string().min(1).optional().describe('Control id, e.g. "shell.titlebar.search".'),
      caption: z.string().max(140).optional().describe('A few words shown beside it, e.g. "Click here to open the timeline".'),
      list: z.boolean().optional().describe('Return every target id, its on-screen name, where it is, and whether it is on screen now.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('ui-pointer', 'pointing at controls')
    if (input.list || !input.target) {
      const r = await ctx.desktop().get<{ targets: Array<{ id: string; name: string; where: string; onScreen: boolean }> }>('/agent/ui/targets')
      const on = r.targets.filter((t) => t.onScreen)
      return ok(r, `${r.targets.length} controls; on screen now: ${on.map((t) => `${t.id} (${t.name})`).join(', ') || 'none reported'}.`)
    }
    const r = await ctx.desktop().post<{ target: string; shown: boolean; reason?: string; name: string; where: string }>('/agent/ui/highlight', {
      target: input.target,
      caption: input.caption,
    })
    return ok(
      r,
      r.shown
        ? `Pointing at ${r.name} (${r.where}) in the user's window.`
        : `${r.name} is not on screen (${r.reason ?? 'not shown'}). It is at: ${r.where}. Tell the user the way there, or open that view with slates_set_view if they ask you to.`
    )
  },
}

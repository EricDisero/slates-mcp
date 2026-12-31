import { DEFAULT_GPT_QUALITY, defaultImageResolutionFor, promptLengthFor } from '../prompts/model-capabilities.js'
import { defaultModelFor } from '../prompts/model-facts.js'
import { ATTACHMENT_ROLE_DESCRIPTION } from '../prompts/shot-spec.js'
import { z } from 'zod/v3'
import { COLOUR_GRADE, type Operation, type ProjectRow, type TimelinePlace, type WorkspaceProjects, compactAsset, deliveryAspectInput, desktopModelId, ok, packContext, requireProjectIds, resolveAssetRefs } from './ops-core.js'

export const getWorkspaceState: Operation<{ projectId?: string; limit?: number }> = {
  id: 'slates_get_workspace_state',
  description:
    'Read the workspace: the active project (or a note on why there is none), its Director Pack, recent projects and generation defaults.',
  input: z.object({
    projectId: z.string().optional(),
    limit: z.number().int().min(1).max(200).optional().describe('How many projects to list, newest first. Default 40.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    const hasPacks = await desktop.hasCapability('director-packs')
    const workspace = hasPacks
      ? await desktop.get<WorkspaceProjects>('/agent/workspace', { projectId: input.projectId })
      : await desktop.get<WorkspaceProjects>('/agent/projects')
    // 🚨 COMPACT ROWS, AND A CAP. This returned every project's FULL row — fine
    // at fourteen projects and unbounded by construction, on the one op the
    // doctrine tells the agent to call first in every session. The fields kept
    // are the ones a routing decision actually uses; the full row is one
    // slates_get_project away.
    const limit = input.limit ?? 40
    const rows = workspace.projects ?? []
    const compact = rows.slice(0, limit).map((p) => ({
      id: p.id,
      name: p.name,
      asset_count: p.assetCount ?? p.asset_count ?? undefined,
      updated_at: p.updatedAt ?? p.updated_at ?? undefined,
    }))
    let activeProject = workspace.activeProject
    if (!hasPacks && input.projectId) {
      const r = await desktop.get<{ project: unknown }>('/agent/projects/get', { id: input.projectId })
      activeProject = r.project
    }
    return ok({
      projects: compact,
      project_count: rows.length,
      ...(rows.length > compact.length
        ? { truncated: `${rows.length - compact.length} more — raise limit or call slates_list_projects.` }
        : {}),
      activeProject,
      ...(hasPacks ? { activeProjectId: workspace.activeProjectId } : {}),
      ...(workspace.activeProjectNote ? { activeProjectNote: workspace.activeProjectNote } : {}),
      ...await packContext(workspace, ctx),
      ...(workspace.guidedQuestions === false
        ? { guided_questions: 'off: the user turned walkthroughs off. Never ask a set of questions: draft from what they gave and say what you guessed.' }
        : {}),
      generationDefaults: {
        imageModel: defaultModelFor('image'),
        imageResolution: defaultImageResolutionFor(defaultModelFor('image')),
        gptQuality: DEFAULT_GPT_QUALITY,
        videoModel: defaultModelFor('video'),
      },
    })
  },
}


const clipName = (c: { code: string | null; label: string | null }): string => c.code ?? c.label ?? 'a clip'


/** The selected clips, each by its id and start, since the same footage can be there twice; a clip and its own sound are one. */
function describeSelectedClips(clips: TimelinePlace['selectedClips']): string {
  const soundOf = (clip: (typeof clips)[number]) => clip.trackType === 'video' && clip.code !== null
    ? clips.find((c) => c.trackType === 'audio' && c.code === clip.code && c.start.frame === clip.start.frame) : undefined
  const sounds = new Set(clips.map(soundOf))
  return clips.filter((clip) => !sounds.has(clip)).map((clip) => {
    const sound = soundOf(clip)
    return `${clipName(clip)}${sound ? ' with its sound' : ''} at ${clip.start.timecode}, clipId ${clip.id}${sound ? ` (sound ${sound.id})` : ''}`
  }).join('; ')
}


/** "here" and "this" on the timeline, in one line: the playhead, the clips under it and the words spoken there. */
function describePlace(t: TimelinePlace): string {
  const under = t.underPlayhead.map(clipName)
  const words = t.underPlayhead.map((c) => c.words).find(Boolean)
  return (
    `On the timeline "${t.name}" the playhead is at ${t.playhead.timecode}` +
    (under.length ? `, over ${under.join(', ')}` : ', over no clip') +
    (t.selectedClips.length ? `; selected clips: ${describeSelectedClips(t.selectedClips)}` : '') +
    (words ? `; spoken around it: "${words}"` : '') +
    `. projectId ${t.projectId}, timelineId ${t.timelineId}.`
  )
}


/**
 * What the user has selected in the app RIGHT NOW. The selection band in every
 * grid (images, clips, audio, storyboard shots) reports its ids to the desktop,
 * and the image viewer reports what is open; the desktop looks codes and labels
 * up at request time. Exists so "make these into videos" needs no codes typed.
 */
export const getSelection: Operation<Record<string, never>> = {
  id: 'slates_get_selection',
  description:
    // Lean on purpose: WHEN to call it is the doctrine's ASSET CODES line, and
    // this description is paid on every desktop turn (lockstep § 7).
    'The user\'s live selection in the Slates app: ticked cards (with codes), the image open in the viewer, and where they are on the open timeline (playhead, selected clips, the clips under the playhead and the words spoken there).',
  input: z.object({}).strict(),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('selection', 'reading the live selection')
    const r = await ctx.desktop().get<{
      selection: {
        surface: string
        projectId: string | null
        projectName: string | null
        items: unknown[]
        updatedAt: string
      } | null
      viewing: { projectId: string | null; item: unknown; updatedAt: string } | null
      /** Desktops from engine-test item 17 on; older ones omit it. */
      timeline?: TimelinePlace | null
    }>('/agent/selection')
    const describe = (row: Record<string, unknown>): string =>
      row.code ? (row.label ? `${row.code} — ${row.label}` : String(row.code)) : String(row.id)
    const selected = r.selection
      ? r.selection.items.map((i) => {
          const row = i as Record<string, unknown>
          return row.type === 'shot'
            ? { id: row.id, code: row.code ?? null, label: row.label ?? null, type: 'shot' }
            : compactAsset(row)
        })
      : []
    const viewed = r.viewing ? compactAsset(r.viewing.item) : null
    const lines: string[] = []
    if (r.selection) {
      const where = r.selection.projectName ? ` in project "${r.selection.projectName}"` : ''
      lines.push(
        `${selected.length} selected on the ${r.selection.surface} tab${where} (projectId ${r.selection.projectId}): ` +
          selected.map(describe).join(', ') +
          '.'
      )
    }
    if (viewed) lines.push(`Open in the viewer: ${describe(viewed)}.`)
    const place = r.timeline ?? null
    if (place) lines.push(describePlace(place))
    if (lines.length === 0) {
      lines.push(
        'Nothing is selected and no image is open in the viewer. Ask the user to select the cards in Slates (click or drag), or to name the codes.'
      )
    }
    return {
      text: lines.join(' '),
      data: {
        selection: r.selection
          ? {
              surface: r.selection.surface,
              project_id: r.selection.projectId,
              project_name: r.selection.projectName,
              items: selected,
              updated_at: r.selection.updatedAt,
            }
          : null,
        viewing: viewed
          ? { project_id: r.viewing!.projectId, item: viewed, updated_at: r.viewing!.updatedAt }
          : null,
        timeline: place,
      },
    }
  },
}


// 1.6.1: what is ticked. Mirrors slate's `SELECTION_TARGETS` and `SELECTION_MODES` in `@shared/types/view`
// (lockstep check 12), which this package cannot import.
const SELECTION_TARGETS = ['media', 'board', 'timeline'] as const

const SELECTION_MODES = ['replace', 'add', 'remove', 'clear', 'all'] as const


/**
 * SET what is selected, as the user's clicks do: the cards ticked in Media, the Shots ticked on the Board, the
 * clips selected on the timeline (which also opens the Cut on them, scrolls to them and opens the Inspector).
 * Pairs with `slates_get_selection`, which reads it: "tick the shots with no clip, then price them" is this op
 * and then the quote. The desktop applies it through the stores the grids write and answers with what SETTLED.
 */
export const setSelection: Operation<{
  surface: (typeof SELECTION_TARGETS)[number]
  mode: (typeof SELECTION_MODES)[number]
  ids?: string[]
  projectId?: string
}> = {
  id: 'slates_set_selection',
  expectsOpenProject: true,
  description:
    "Select cards in Media, Shots on the Board or clips on the timeline, as clicks, Shift-click, Escape and Ctrl/Cmd+A do: replace makes the ids the whole selection, add and remove change only them, clear empties it, all ticks everything the tab shows (Media: the grid as filtered, folded rounds left out; Board: every Shot on the open board; timeline: every clip on the open timeline). Every surface needs a project open in the window, Media its grid showing and the Board the Board or Script tab; slates_set_view opens and switches. On the timeline, clip ids open their timeline, scroll to them and open the Inspector on the last, so use it to show the user a clip instead of asking them to click it; all, or replace with no ids, needs a timeline open (slates_set_view cut.timelineId). Ids are asset ids or badge codes (Media), Shot ids or SHOT-A codes (Board) or clip ids from slates_get_timeline (timeline, all on one timeline). Answers with the selection as it settled and names any id it could not select. slates_get_selection reads it back (timeline clips under timeline.selectedClips); what is selected is what the user means by 'these'.",
  input: z
    .object({
      surface: z.enum(SELECTION_TARGETS),
      mode: z.enum(SELECTION_MODES),
      ids: z.array(z.string().min(1)).max(500).optional().describe('Asset ids or codes (media), Shot ids or codes (board) or clip ids (timeline). Not used by clear or all.'),
      projectId: z.string().uuid().optional().describe('The project you expect the window to show; refused if another is open. Defaults to the open project.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('selection-set', 'setting what is selected')
    if (input.surface === 'timeline') await ctx.desktop().requireCapability('timeline-select', 'selecting timeline clips')
    if ((input.mode === 'add' || input.mode === 'remove') && !input.ids?.length) throw new Error(`${input.mode} needs ids.`)
    const r = await ctx.desktop().post<{
      selection: { surface: string; projectId: string; timelineId?: string | null; ids: string[]; items: Array<{ id: string; code: string | null; label: string | null; track?: string; start?: { frame: number; timecode: string } }> } | null
      reason?: string
      notes?: string[]
    }>('/agent/selection', input)
    if (!r.selection) return { text: `Nothing was changed (${r.reason ?? 'no answer'}).`, data: { selection: null } }
    const where = r.selection.surface === 'media' ? 'Media' : r.selection.surface === 'timeline' ? 'the timeline' : 'the Board'
    const named = (row: { id: string; code: string | null; label: string | null; track?: string; start?: { timecode: string } }): string => {
      const coded = row.code ? (row.label ? `${row.code} — ${row.label}` : row.code) : null
      // A timeline row appends its id, so its label may stand in for a code; a Media or Board row without one is named by its id.
      return row.track && row.start ? `${coded ?? row.label ?? row.id} (${row.track}, ${row.start.timecode}, ${row.id})` : coded ?? row.id
    }
    const notes = r.notes?.length ? ` Not applied: ${r.notes.join('; ')}.` : ''
    return {
      text: (r.selection.items.length ? `${r.selection.items.length} selected on ${where}: ${r.selection.items.map(named).join(', ')}.` : `Nothing is selected on ${where}.`) + notes,
      data: { selection: r.selection, notes: r.notes ?? [] },
    }
  },
}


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


/**
 * THE PROMPT BOX (1.6.1, decision 20): read what it holds and stage a change in it, so an agent can fill
 * in the model, words, settings and references and leave the user to press Generate on the exact request.
 * Staging never spends. The desktop builds the report from what the box draws and applies a patch through
 * the box's own setters (`slate/src/renderer/src/components/prompt/agentComposer.ts`); this is its shape.
 */
interface ComposerReport {
  projectId: string
  open: boolean
  lane: 'image' | 'video' | 'audio'
  model: { id: string; label: string; face: boolean }
  destination: 'slates' | 'chatgpt'
  bound: { shotId: string; code: string | null; name: string } | null
  draftFrom: { assetId: string; code: string | null } | null
  prompt: string
  promptMax: number | null
  params: Array<{ id: string; label: string; value: string; options: Array<{ value: string; label: string; locked?: string }> }>
  tiles: Array<{ badge: string; kind: string; role: string | null; name: string; token: string | null; assetId: string | null; code: string | null; sent: boolean; voice?: boolean }>
  composedPrompt: string
  unresolved: string[]
  dangling: string[]
  notice: { tone: 'error' | 'note'; text: string } | null
  generate: string
  canRestoreDraft: boolean
  canRestoreSetup: boolean
  running: number
}


const COMPOSER_ROLES = Object.keys(ATTACHMENT_ROLE_DESCRIPTION) as [string, ...string[]]


function describeComposer(r: ComposerReport): string {
  const lines: string[] = []
  const where = r.bound
    ? `editing Shot ${r.bound.code ?? r.bound.shotId}${r.bound.name ? ` "${r.bound.name}"` : ''} (every change is saved to it)`
    : r.draftFrom
      ? `a draft from ${r.draftFrom.code ?? r.draftFrom.assetId}`
      : 'an unsaved draft'
  lines.push(`Prompt box (${r.open ? 'showing' : 'hidden'}), ${r.lane} lane, ${r.model.label}${r.destination === 'chatgpt' ? ' (ChatGPT)' : ''}; ${where}.`)
  lines.push(`Words (${promptLengthFor(r.model.id, r.prompt)}${r.promptMax ? `/${r.promptMax}` : ''}): ${r.prompt ? JSON.stringify(r.prompt) : 'none'}`)
  if (r.params.length) lines.push(`Settings: ${r.params.map((p) => `${p.label} ${p.value || '(none)'}`).join(' · ')}`)
  if (r.tiles.length) {
    const tiles = r.tiles.map(
      (t) => `${t.badge} ${t.code ?? t.name}${t.role ? ` (${t.role})` : t.token ? ` (${t.token})` : ''}${t.voice ? ' voice' : ''}${t.sent ? '' : ' NOT SENT'}`
    )
    lines.push(`References: ${tiles.join(', ')}`)
  }
  if (r.composedPrompt !== r.prompt) lines.push(`Sent as: ${JSON.stringify(r.composedPrompt)}`)
  if (r.unresolved.length) lines.push(`Match nothing (sent as plain words): ${r.unresolved.join(', ')}`)
  if (r.dangling.length) lines.push(`Point past what is sent: ${r.dangling.join(', ')}`)
  if (r.notice) lines.push(`Notice line: ${r.notice.text}`)
  lines.push(`Button: ${r.generate}.${r.running ? ` ${r.running} generating.` : ''}`)
  return lines.join('\n')
}


export const getComposer: Operation<Record<string, never>> = {
  id: 'slates_get_composer',
  description:
    "What the prompt box holds right now, as the user sees it: the lane and model, whether it is editing a Shot or a draft, the words, every setting with the values it offers, each reference tile with its number, role and whether the model's limit leaves it out, the exact text the model receives (See what gets sent), mentions that match nothing, the notice line, and the Generate button's price. Read it before telling the user what a press will do, or before staging with slates_set_composer.",
  input: z.object({}).strict(),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('composer', 'reading the prompt box')
    const r = await ctx.desktop().get<{ report: ComposerReport | null; reason?: string }>('/agent/composer')
    if (!r.report) return { text: r.reason ?? 'The prompt box did not answer.', data: { report: null } }
    return { text: describeComposer(r.report), data: r.report }
  },
}


export const setComposer: Operation<{
  projectId?: string
  bindShotId?: string | null
  clear?: boolean
  restoreDraft?: boolean
  restoreSetup?: boolean
  fromAssetId?: string
  editSourceAssetId?: string
  lane?: 'image' | 'video' | 'audio'
  model?: string
  prompt?: string
  addMentions?: string[]
  attach?: Array<{ assetId: string; role?: string }>
  detach?: string[]
  setRole?: Array<{ assetId: string; role: string }>
  params?: Record<string, string | number | boolean>
  voice?: { presetId: string } | { clipAssetId: string } | { description: string }
}> = {
  id: 'slates_set_composer',
  expectsOpenProject: true,
  description:
    "Stage a request in the user's prompt box, as their own clicks would, and leave it for them to press Generate: edit a Shot in it or stop, clear or restore the draft, reuse a result's prompt, edit a clip, pick the lane and model, write the words, attach pictures, clips or audio with roles, re-file or remove them, set settings and the voice. It never generates and never spends; the answer is the box as it settled (the same report as slates_get_composer) plus a line for anything it could not apply and why. Use it when the user wants a setup ready to look at; to generate yourself, quote with slates_estimate_generation_cost and use the generate ops.",
  input: z
    .object({
      projectId: z.string().uuid().optional().describe('The project you expect the box to be in; refused if another is open.'),
      bindShotId: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe('Edit this Shot in the box (id or code; every change is saved to it); null stops editing and brings the draft back.'),
      clear: z.boolean().optional().describe('Empty the unsaved draft; restoreDraft undoes it. Not while a Shot is bound.'),
      restoreDraft: z.boolean().optional().describe('Put back the draft that Clear, Reuse prompt or Edit with AI replaced (they swap).'),
      restoreSetup: z.boolean().optional().describe('On a bound Shot, swap back the setup Continue replaced (writes the Shot; again swaps back).'),
      fromAssetId: z.string().min(1).optional().describe("Reuse prompt: this result's recipe replaces the box (id or code)."),
      editSourceAssetId: z.string().min(1).optional().describe('Edit with AI: this clip becomes the canvas and the box starts clean.'),
      lane: z.enum(['image', 'video', 'audio']).optional().describe('The Image / Video / Audio tab; it lands on the last model used there.'),
      model: z
        .string()
        .min(1)
        .optional()
        .describe('A model id (slates_list_available_models), `<id>::face` for its Face row, or `chatgpt`.'),
      prompt: z.string().optional().describe('Replaces the words. @name and #name attach what they name, as typing does.'),
      addMentions: z
        .array(z.string().regex(/^[@#]\S+$/))
        .optional()
        .describe('@name / #name added at the end of the words (slates_list_library gives each item its mention).'),
      attach: z
        .array(z.object({ assetId: z.string().min(1), role: z.enum(COMPOSER_ROLES).optional() }).strict())
        .optional()
        .describe(
          'Pictures, clips or audio from the project (id or code). A picture with no role goes in as a dropped one does; a clip is a video-reference, audio an audio-reference.'
        ),
      detach: z
        .array(z.string().min(1))
        .optional()
        .describe("Take these out of the box: asset ids or codes, or a character's id to drop the voice her @mention brought."),
      setRole: z
        .array(z.object({ assetId: z.string().min(1), role: z.enum(COMPOSER_ROLES) }).strict())
        .optional()
        .describe("Re-file pictures already in the box, as a tile's role menu does."),
      params: z
        .record(z.union([z.string(), z.number(), z.boolean()]))
        .optional()
        .describe('Settings by id, each to a value it offers (slates_get_composer lists both), applied after the model.'),
      voice: z
        .union([
          z.object({ presetId: z.string().min(1) }).strict(),
          z.object({ clipAssetId: z.string().min(1) }).strict(),
          z.object({ description: z.string().min(1) }).strict(),
        ])
        .optional()
        .describe('The voice on a voice model: a preset (slates_list_voices), an audio clip in the project, or described in words.'),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('composer', 'staging the prompt box')
    if (Object.keys(input).filter((k) => k !== 'projectId').length === 0) {
      throw new Error('Name at least one change, e.g. model, prompt, attach or params. To read the box, use slates_get_composer.')
    }
    // The box takes the model by name, so a seat this desktop lacks is staged as the one it has (`desktopModelId`).
    // A length given as text ("15", "15s") is the same length: the 10-second check must see it.
    const asked = input.params?.duration
    const duration = typeof asked === 'number' ? asked : typeof asked === 'string' && Number.isFinite(Number.parseFloat(asked)) ? Number.parseFloat(asked) : undefined
    const seat = await desktopModelId(ctx.desktop(), input.model, `staging ${input.model}`, duration, {
      resolution: typeof input.params?.imageResolution === 'string' ? input.params.imageResolution : undefined,
      backgroundMode: typeof input.params?.gptBackground === 'string' ? input.params.gptBackground : undefined,
    })
    const r = await ctx.desktop().post<{ report: ComposerReport | null; reason?: string; skipped?: string[] }>('/agent/composer', { ...input, ...(seat.note ? { model: seat.model } : {}) })
    if (!r.report) return { text: `Nothing was staged (${r.reason ?? 'no answer'}).`, data: { report: null } }
    const skipped = r.skipped?.length ? `\nNot applied:\n- ${r.skipped.join('\n- ')}` : ''
    return { text: `${describeComposer(r.report)}${skipped}${seat.note ? `\n${seat.note}` : ''}`, data: { report: r.report, skipped: r.skipped ?? [], ...(seat.note ? { modelNote: seat.note } : {}) } }
  },
}


/**
 * AGENT PARITY (1.6.1): what a user could do in the window and an agent could not. Each calls a desktop
 * route that runs the window's own function (`slate/src/main/agent/routes-parity.ts`). Plan step 5b,
 * second-brain plans/2026-09-30-slates-manual-for-llms-1-6-1.md.
 */
export const reorderDock: Operation<{ projectId: string; folderIds?: string[]; assetIds?: string[] }> = {
  id: 'slates_reorder_dock',
  description: 'Reorder folders or pinned images in the left dock. Pass folderIds for folders or assetIds (UUIDs or badge codes) for pins, in the order you want. The items you leave out stay in order after them. Returns the full new order.',
  input: z.object({
    projectId: z.string().uuid(),
    folderIds: z.array(z.string().min(1)).min(1).optional(),
    assetIds: z.array(z.string().min(1)).min(1).optional(),
  }).strict().refine(({ folderIds, assetIds }) => !!folderIds !== !!assetIds, 'Give either folderIds or assetIds.'),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('reorder', 'reordering folders and pins')
    const { projectId, folderIds, assetIds } = input
    if (folderIds) {
      const { folders } = await desktop.get<{ folders: ProjectRow[] }>('/agent/folders', { projectId })
      requireProjectIds(projectId, 'folder', folderIds, folders)
      return ok(await desktop.post('/agent/folders/reorder', { projectId, folderIds }))
    }
    const pins = assetIds!
    const resolved = await resolveAssetRefs(ctx, projectId, pins)
    return ok(await desktop.post('/agent/pins/reorder', { projectId, assetIds: pins.map((ref) => resolved.id(ref)) }))
  },
}


export const getUsage: Operation<{ period?: 'week' | 'month' | 'all' }> = {
  id: 'slates_get_usage',
  description:
    'What Settings → Account → Usage shows: estimated spend across every project for this month (default), the last 7 days or all time, the image and video counts, video seconds and the models spent on most.',
  input: z.object({ period: z.enum(['week', 'month', 'all']).optional() }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('usage', 'usage')
    return ok(await ctx.desktop().get('/agent/usage', { period: input.period ?? 'month' }))
  },
}


export const getAppSettings: Operation<Record<string, never>> = {
  id: 'slates_get_app_settings',
  description:
    "The app's own settings an agent may read: the app version, the projects folder, which tab a never-opened project lands on (newProjectLens), whether ChatGPT Images and Antigravity Images are enabled, whether vague requests are offered a walkthrough (guidedQuestions), whether short prompts typed in the app are written up first (writeUpPrompts), which host runs Slates Director (slates, codex, claude or antigravity) with each host's model and thinking level ('' is its default), importWithoutCopy (their own drops and picks are used where they are, with no second copy), and makeProxiesAtImport (off by default) with proxies: what the clips' proxies take on disk, per project. Keys and sign-in are private.",
  input: z.object({}).strict(),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('app-settings', 'app settings')
    return ok(await ctx.desktop().get('/agent/app-settings'))
  },
}


/** The desktop's own list (slate `src/shared/studioAgentHosts.ts`). */
const STUDIO_AGENT_HOSTS = ['slates', 'codex', 'claude', 'antigravity'] as const


type AppSettingsPatch = {
  newProjectLens?: 'media' | 'script' | 'board'
  chatGptImagesEnabled?: boolean
  antigravityImagesEnabled?: boolean
  guidedQuestions?: boolean
  writeUpPrompts?: boolean
  studioAgentHost?: (typeof STUDIO_AGENT_HOSTS)[number]
  studioAgentCodexModel?: string
  studioAgentCodexEffort?: string
  studioAgentClaudeModel?: string
  studioAgentClaudeEffort?: string
  studioAgentAntigravityModel?: string
  studioAgentAntigravityEffort?: string
  makeProxiesAtImport?: boolean
  importWithoutCopy?: boolean
  clearProxies?: string
}


const HOST_KEYS = ['studioAgentHost', 'studioAgentCodexModel', 'studioAgentCodexEffort', 'studioAgentClaudeModel', 'studioAgentClaudeEffort'] as const

const ANTIGRAVITY_HOST_KEYS = ['studioAgentAntigravityModel', 'studioAgentAntigravityEffort'] as const


export const setAppSettings: Operation<AppSettingsPatch> = {
  id: 'slates_set_app_settings',
  description:
    "Change an app setting the user asked you to: newProjectLens (the first tab: media, script or board), chatGptImagesEnabled and antigravityImagesEnabled (Settings → AI tools), guidedQuestions (Offer a walkthrough on vague requests), writeUpPrompts (Write up short prompts typed in the app), or who runs Slates Director: studioAgentHost (slates, codex on the user's ChatGPT plan, claude on their Claude plan, or antigravity on their Google account) and each host's model and thinking level, using ids from that host or '' for its default. makeProxiesAtImport starts off. importWithoutCopy is Import without a second copy (Settings → Storage), for the user's own drops and picks. clearProxies ('all', or a project id) deletes those proxies, and clips use their original files until proxies are made again. The projects folder, keys and sign-in are the user's to change.",
  input: z
    .object({
      newProjectLens: z.enum(['media', 'script', 'board']).optional(),
      chatGptImagesEnabled: z.boolean().optional(),
      antigravityImagesEnabled: z.boolean().optional(),
      guidedQuestions: z.boolean().optional(),
      writeUpPrompts: z.boolean().optional(),
      studioAgentHost: z.enum(STUDIO_AGENT_HOSTS).optional(),
      studioAgentCodexModel: z.string().max(120).optional(),
      studioAgentCodexEffort: z.string().max(120).optional(),
      studioAgentClaudeModel: z.string().max(120).optional(),
      studioAgentClaudeEffort: z.string().max(120).optional(),
      studioAgentAntigravityModel: z.string().max(120).optional(),
      studioAgentAntigravityEffort: z.string().max(120).optional(),
      makeProxiesAtImport: z.boolean().optional().describe('Only when the user asked: on, every camera file that needs a proxy gets one at import.'),
      importWithoutCopy: z.boolean().optional().describe('Turn it on only when the user asked.'),
      clearProxies: z.union([z.literal('all'), z.string().uuid()]).optional().describe("'all', or one project's id: deletes its proxies."),
    })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('app-settings', 'app settings')
    if (input.antigravityImagesEnabled !== undefined) {
      await ctx.desktop().requireCapability('antigravity-images-v1', 'Antigravity Images settings')
    }
    // An older desktop has the route but not these keys: ask it by capability, so it says "update Slates".
    if (input.guidedQuestions !== undefined) await ctx.desktop().requireCapability('look-check', 'turning walkthroughs on or off')
    if (input.writeUpPrompts !== undefined) await ctx.desktop().requireCapability('write-up', 'writing up short prompts')
    if (input.importWithoutCopy !== undefined) await ctx.desktop().requireCapability('import-without-copy', 'importing without a second copy')
    if (HOST_KEYS.some((key) => input[key] !== undefined)) {
      await ctx.desktop().requireCapability('agent-host', "choosing who does Slates Director's thinking")
    }
    if (input.studioAgentHost === 'antigravity' || ANTIGRAVITY_HOST_KEYS.some((key) => input[key] !== undefined)) {
      await ctx.desktop().requireCapability('agent-host-antigravity', 'putting Slates Director on Antigravity from here (the user can, in Settings → AI tools)')
    }
    if (input.makeProxiesAtImport !== undefined || input.clearProxies !== undefined) {
      await ctx.desktop().requireCapability('proxies', 'proxies')
    }
    return ok(await ctx.desktop().post('/agent/app-settings', input))
  },
}


const SPEND_LIMIT = z.number().int().min(0).nullable()


export const getSpendLimits: Operation<{ projectId?: string }> = {
  id: 'slates_get_spend_limits',
  description:
    "The project's spend limit and this session's budget, in credits, where a session is this MCP connection or CLI run and a new one starts at the full default budget: each limit (null is none), what is spent against it and what is left, as shown beside Generate. A generation over either one is refused with its cost and what is left; read this before a run of generations.",
  input: z.object({ projectId: z.string().uuid().optional().describe('Defaults to the open project.') }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('spend-limits', 'spend limits')
    return ok(await ctx.desktop().get('/agent/spend-limits', { projectId: input.projectId }))
  },
}


export const setSpendLimits: Operation<{ projectId?: string; projectLimitCredits?: number | null; sessionBudgetCredits?: number | null; confirm?: boolean }> = {
  id: 'slates_set_spend_limits',
  description:
    "Set the project's spend limit or this session's budget (per MCP connection or CLI run, not across them), in credits; null removes one. Lowering a limit is yours to do. Raising or removing one, the session budget included, needs the user's OK in chat first: without confirm it changes nothing and returns requires_confirm. Pass confirm=true only after the user says yes, never on your own.",
  input: z
    .object({
      projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
      projectLimitCredits: SPEND_LIMIT.optional().describe('What this project may spend in all, by hand and by every agent.'),
      sessionBudgetCredits: SPEND_LIMIT.optional().describe('What this MCP connection or CLI run may spend.'),
      confirm: z.boolean().optional().describe("Set true only to relay the user's explicit OK to raise or remove a limit."),
    })
    .strict(),
  async run(input, ctx) {
    if (input.projectLimitCredits === undefined && input.sessionBudgetCredits === undefined) {
      throw new Error('Pass projectLimitCredits, sessionBudgetCredits or both.')
    }
    await ctx.desktop().requireCapability('spend-limits', 'spend limits')
    return ok(await ctx.desktop().post('/agent/spend-limits', input))
  },
}


export const getAsset: Operation<{ projectId: string; assetId: string }> = {
  id: 'slates_get_asset',
  description:
    'One asset in full (UUID or badge code): its recorded prompt, model, settings and inputs, its source picture and linked clips, and what uses it: onTimelines (which timelines play it now), videosMadeFromIt and usedInShots. slates_list_assets rows are compact; read this before reusing or explaining one card.',
  input: z.object({ projectId: z.string().uuid(), assetId: z.string().min(1) }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('asset-detail', 'reading one asset in full')
    const id = (await resolveAssetRefs(ctx, input.projectId, [input.assetId])).id(input.assetId)
    return ok(await ctx.desktop().get('/agent/assets/get', { id, projectId: input.projectId }))
  },
}


export const linkAssetSource: Operation<{ projectId: string; assetId: string; imageAssetId: string | null }> = {
  id: 'slates_link_asset_source',
  description:
    "Link a clip to the picture it came from, as the clip card's Link video to image does (it adds a link; a clip can have several), or pass imageAssetId null to unlink it from every picture. UUIDs or badge codes.",
  input: z
    .object({ projectId: z.string().uuid(), assetId: z.string().min(1).describe('The clip.'), imageAssetId: z.string().min(1).nullable().describe('The picture, or null to unlink.') })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('asset-link', 'linking a clip to its picture')
    const refs = [input.assetId, ...(input.imageAssetId ? [input.imageAssetId] : [])]
    const resolved = await resolveAssetRefs(ctx, input.projectId, refs)
    return ok(
      await ctx.desktop().post('/agent/assets/link-source', {
        assetId: resolved.id(input.assetId),
        imageAssetId: input.imageAssetId ? resolved.id(input.imageAssetId) : null,
      })
    )
  },
}

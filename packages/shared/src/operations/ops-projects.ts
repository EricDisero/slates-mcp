import { ASSET_UUID_ONLY, ok, okWith, type Operation, type OperationResult, packContext, type WorkspaceProjects } from './op-contract.js'
import { describeVarietyReport, type VarietyReport } from './shot-helpers.js'
import { z } from 'zod/v3'

// ── Projects ────────────────────────────────────────────────────

export const listProjects: Operation<Record<string, never>> = {
  id: 'slates_list_projects',
  description: 'Full records for every project in the desktop workspace, unbounded. To start a session use slates_get_workspace_state instead: the compact list, the active project and generation defaults.',
  input: z.object({}).strict(),
  async run(_input, ctx) {
    const r = await ctx.desktop().get<{ projects: unknown[] }>('/agent/projects')
    return ok(r)
  },
}

export const createProject: Operation<{ name: string }> = {
  id: 'slates_create_project',
  description: 'Create a new Slates project, only when the user asks for one; otherwise work in the current project (slates_get_workspace_state). Returns the new project record.',
  input: z.object({ name: z.string().min(1).max(120) }),
  async run(input, ctx) {
    const r = await ctx.desktop().post<{ project: unknown }>('/agent/projects', { name: input.name })
    return ok(r)
  },
}

export const openSampleProject: Operation<{ fresh?: boolean }> = {
  id: 'slates_open_sample_project',
  billable: false,
  description:
    "Get the finished sample project: a short video already cut on a timeline with its sound, titles and music, to look at, change and export. Use it for a new person with nothing made yet, or anyone who wants to see a finished timeline. It is the sample made earlier, just as they left it, or a new one when there is none (a few seconds). 0 credits. Show it with slates_set_view (projectId).",
  input: z
    .object({ fresh: z.boolean().optional().describe('true makes a clean copy beside the earlier one. Only when they ask for one.') })
    .strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('sample-project', 'the sample project')
    const r = await ctx.desktop().post<{ projectId: string; timelineId: string; created: boolean }>('/agent/projects/sample', input)
    return ok(r, `${r.created ? 'Made the sample project' : 'The sample project made earlier, as they left it'}: projectId ${r.projectId}, timelineId ${r.timelineId}.`)
  },
}

export const getProject: Operation<{ id: string }> = {
  id: 'slates_get_project',
  description: 'Get a Slates project by id.',
  input: z.object({ id: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    type Result = { project: unknown } & Pick<WorkspaceProjects, 'activePack' | 'ownedPaidPacks'>
    const { project, ...packs } = await desktop.hasCapability('director-packs')
      ? await desktop.get<Result>('/agent/projects/:projectId', undefined, { projectId: input.id })
      : await desktop.get<Result>('/agent/projects/get', { id: input.id })
    return ok({ project, ...await packContext(packs, ctx) })
  },
}

// Mirror the controlled facets in slates-api/src/lib/packs/taxonomy.ts.
const packSlug = z.string().max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)

const packFilters = z.object({
  craft: z.enum(['code-motion', 'generative-video', 'generative-image', 'editing-cuts', 'captions-type', 'blocking-3d', 'audio-sfx', 'ad-playbook']).optional(),
  useCase: z.enum(['product-ads', 'ugc-talking-head', 'saas-launch', 'cinema-film', 'social-reels', 'explainers', 'brand-logo', 'music-visuals']).optional(),
  vibe: z.enum(['cinematic', 'raw-handheld', 'minimal', 'editorial', 'kinetic', 'tactile-3d', 'liquid-glass', 'print-riso', 'hud-tech', 'high-energy']).optional(),
  aspect: z.enum(['9:16', '16:9', '1:1', '4:5']).optional(),
  credits: z.enum(['zero', 'low', 'ai-gen']).optional(),
  input: z.enum(['idea', 'product-photo', 'your-footage', 'script']).optional(),
  q: z.string().max(200).optional(),
  owned: z.boolean().optional().describe('True shows packs on the signed-in account.'),
}).strict()

export const listPacks: Operation<z.infer<typeof packFilters>> = {
  id: 'slates_list_packs',
  description: 'Browse Director Packs by creative craft, use case, vibe, aspect ratio, credit use, or required input. Returns pack summaries, ownership and Complete Collection upgrade information.',
  input: packFilters,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('director-packs', 'browsing Director Packs')
    return ok(await desktop.get('/agent/packs', input))
  },
}

export const getPack: Operation<{ slug: string }> = {
  id: 'slates_get_pack',
  description: 'Inspect a Director Pack by slug, including facets, contents, demos and quick brief. Packs on the signed-in account include their activation directive and guide names.',
  input: z.object({ slug: packSlug }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('director-packs', 'reading a Director Pack')
    return ok(await desktop.get('/agent/packs/:slug', undefined, { slug: input.slug }))
  },
}

export const setProjectPack: Operation<{ projectId: string; packId: string | null; brief?: Record<string, string> | null }> = {
  id: 'slates_set_project_pack',
  description: 'Set the active Director Pack on a project when the user asks to use it. Requires a pack the account owns. Add optional quick-brief answers by field key, or pass null as packId to clear the selection. This does not buy a pack or generate media.',
  input: z.object({
    projectId: z.string().uuid(),
    packId: packSlug.nullable(),
    brief: z.record(z.string().max(500)).refine((brief) => Object.keys(brief).length <= 10, 'Use at most 10 brief fields')
      .describe('Quick-brief answers, up to 10 fields of 500 characters each.').nullable().optional(),
  }).strict(),
  async run({ projectId, packId, brief }, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('director-packs', 'setting the project’s Director Pack')
    return ok(await desktop.post('/agent/projects/:projectId/pack', { packId, brief }, { projectId }))
  },
}

// ── Storyboards ─────────────────────────────────────────────────

export const listStoryboards: Operation<{ projectId: string }> = {
  id: 'slates_list_storyboards',
  description: 'List the boards (storyboards) in a Slates project.',
  input: z.object({ projectId: z.string().uuid() }),
  async run(input, ctx) {
    return ok(await ctx.desktop().get('/agent/storyboards', { projectId: input.projectId }))
  },
}

export const createStoryboard: Operation<{
  projectId: string
  name: string
  description?: string
}> = {
  id: 'slates_create_storyboard',
  description:
    'Create a new board (storyboard) with a default first scene. Returns the board record.',
  input: z.object({
    projectId: z.string().uuid(),
    name: z.string().min(1).max(80),
    description: z.string().optional(),
  }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/storyboards', input))
  },
}

export const getStoryboardWithFrames: Operation<{ storyboardId: string }> = {
  id: 'slates_get_storyboard_with_frames',
  // 🚨 ONE BOARD, TWO READERS. Every frame carries its Shots — the same rows,
  // in the same order, that the user is looking at. Before this the agent got
  // scenes and frames with no Shots, so the user read an arranged board while
  // the agent read an unordered pile.
  description:
    "Deep-fetch a board: every scene, every slot, and the SHOT in each slot — its script line, references, model, params and takes — plus the piece's variety distribution. This is the same board, in the same order, that the user is reading.",
  input: z.object({ storyboardId: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    const [storyboard, scenes] = await Promise.all([
      desktop.get<{ storyboard: unknown }>('/agent/storyboards/get', { id: input.storyboardId }),
      desktop.get<{
        scenes: unknown[]
        variety: VarietyReport | null
        varietySummary: string
      }>('/agent/scenes/full', { storyboardId: input.storyboardId }),
    ])
    return okWith(
      { ...storyboard, scenes: scenes.scenes, variety: scenes.variety },
      describeVarietyReport(scenes.variety)
    )
  },
}

export const addScene: Operation<{ storyboardId: string; name: string; position?: number }> = {
  id: 'slates_add_scene',
  description: 'Add a new scene to a board.',
  input: z.object({
    storyboardId: z.string().uuid(),
    name: z.string().min(1).max(120),
    position: z.number().int().min(0).optional(),
  }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/scenes', input))
  },
}

export const addFrame: Operation<{
  projectId: string
  storyboardId: string
  sceneId: string
  assetId: string
  shotLabel?: string
  notes?: string
  position?: number
}> = {
  id: 'slates_add_frame',
  // ⚠️ THIS OP AND `slates_create_shot({ frameId })` NOW OVERLAP: two doors to
  // "put something in a scene". Naming the wart is cheaper than merging them
  // mid-release. Use THIS one only to park an existing picture; use
  // slates_create_shot to write a beat, which is almost always what you want.
  description:
    'Park an EXISTING image in a scene as a new slot. It creates a Shot for that picture automatically, because a scene is a list of Shots. To write a beat — line, references, model, prompt — use slates_create_shot instead; it needs no image and files itself.',
  input: z.object({
    projectId: z.string().uuid(),
    storyboardId: z.string().uuid(),
    sceneId: z.string().uuid(),
    assetId: z.string().uuid().describe(ASSET_UUID_ONLY),
    shotLabel: z.string().optional(),
    notes: z.string().optional(),
    position: z.number().int().min(0).optional(),
  }),
  async run(input, ctx) {
    return ok(await ctx.desktop().post('/agent/frames', input))
  },
}

// ── CRUD completion (agent API v1 routes — no capability check) ─

export const updateProject: Operation<{ id: string; name?: string; description?: string }> = {
  id: 'slates_update_project',
  description: 'Update a Slates project\'s name and/or description.',
  input: z.object({
    id: z.string().uuid(),
    name: z.string().min(1).max(120).optional(),
    description: z.string().optional(),
  }),
  async run(input, ctx) {
    return ok(
      await ctx.desktop().post('/agent/projects/update', {
        id: input.id,
        data: { name: input.name, description: input.description },
      })
    )
  },
}

export const deleteProject: Operation<{ id: string; confirm?: boolean }> = {
  id: 'slates_delete_project',
  description:
    'Permanently delete a Slates project, including its assets and boards. On newer apps only folders Slates can prove belong to the project are removed. Tell the user where foldersLeft (could not remove) and foldersNotTouched (may be backups) are. Newer apps refuse while the project is generating or saving a file. Set confirm=true only after the user explicitly agrees.',
  input: z.object({
    id: z.string().uuid(),
    confirm: z.boolean().optional().describe('Set true only after the user explicitly OKs the deletion.'),
  }),
  async run(input, ctx) {
    if (!input.confirm) {
      return ok({
        requires_confirm: true,
        message:
          'Deleting a project permanently removes its assets, boards and project files. Set confirm=true only after the user explicitly agrees.',
      })
    }
    const r = await ctx.desktop().post<{ deleted: string; foldersLeft?: string[]; foldersNotTouched?: string[] }>('/agent/projects/delete', { id: input.id })
    const left = r.foldersLeft?.length ? ` Could not remove: ${r.foldersLeft.join(', ')}.` : ''
    const backups = r.foldersNotTouched?.length ? ` May be backups and were left in place: ${r.foldersNotTouched.join(', ')}.` : ''
    return left || backups ? ok(r, `Project deleted.${left}${backups} Tell the user where these folders are.`) : ok(r)
  },
}

export const getProjectDirectory: Operation<{ id: string }> = {
  id: 'slates_get_project_directory',
  description:
    'Get the absolute on-disk folder of a Slates project — useful for choosing an export outputPath default (e.g. <dir>/exports/final.mp4).',
  input: z.object({ id: z.string().uuid() }),
  async run(input, ctx) {
    return ok(await ctx.desktop().get('/agent/projects/location', { id: input.id }))
  },
}

/** What both relocation routes answer: the folder the project now uses, and
 *  the one its files could not all be removed from, when that happened. */
function relocated(r: { directory?: string; leftBehind?: string }, done: string): OperationResult {
  const text = r.leftBehind
    ? `${done} to ${r.directory}. Some files could not be removed from ${r.leftBehind}, so both folders exist and the project uses the new one; tell the user, and delete the old folder once nothing holds it open. There is no undo for this move.`
    : `${done} to ${r.directory}.`
  return ok(r, text)
}

export const relocateProject: Operation<{ id: string }> = {
  id: 'slates_relocate_project',
  description:
    "Move a project stored in an older folder into the current projects folder (Settings › Storage's move): its files are copied, every path is pointed at the copy, then the old folder is removed. slates_get_project_directory says where it is now. slates_undo_relocate_project puts it back while Slates stays open. Refused while the project is generating.",
  input: z.object({ id: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('project-relocate', 'moving a project into the current projects folder')
    const r = await desktop.post<{ directory?: string; leftBehind?: string }>('/agent/projects/relocate', { id: input.id })
    const moved = relocated(r, 'Moved the project')
    return r.leftBehind ? moved : { ...moved, text: `${moved.text} slates_undo_relocate_project puts it back until Slates quits.` }
  },
}

export const undoRelocateProject: Operation<{ id: string }> = {
  id: 'slates_undo_relocate_project',
  description:
    "Put a project moved by slates_relocate_project (or Settings › Storage) back in the folder it came from. Works only for the last move, in the same run of Slates, and only while nothing has moved it since.",
  input: z.object({ id: z.string().uuid() }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('project-relocate', 'moving a project back')
    return relocated(await desktop.post<{ directory?: string; leftBehind?: string }>('/agent/projects/relocate-undo', { id: input.id }), 'Moved the project back')
  },
}

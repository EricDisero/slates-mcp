import { z } from 'zod/v3'
import { type Operation, ok } from './ops-core.js'

// ── Built-in 3D previs (slate routes-previs.ts) ─
// Structured blocking and scripted geometry share one editable PRV- scene and the same VID- bake.

const PREVIS_3D = 'built-in 3D previs'

// slate's `src/shared/previs.ts` lists and bounds, mirrored (lockstep check 16): a schema that drifts refuses a
// scene the app takes, or sends one it rejects.
const PREVIS_ASPECTS = ['16:9', '9:16', '1:1', '4:5'] as const

const PREVIS_GROUNDS = ['grey', 'checker'] as const

const PREVIS_SILHOUETTES = ['humanoid', 'car', 'box', 'prop'] as const

const PREVIS_EASINGS = ['linear', 'easeIn', 'easeOut', 'easeInOut'] as const

const PREVIS_LIMITS = {
  fps: { min: 12, max: 60 },
  durationSec: { min: 0.25, max: 120 },
  lensMm: { min: 14, max: 200 },
  tileMeters: { min: 0.1, max: 50 },
  handheld: { min: 0, max: 1 },
} as const

const PREVIS_ID_PATTERN = /^[A-Za-z0-9_-]+$/

const previsId = z.string().regex(PREVIS_ID_PATTERN, 'Letters, digits, - and _ only.')

const previsBounded = (name: keyof typeof PREVIS_LIMITS) => z.number().min(PREVIS_LIMITS[name].min).max(PREVIS_LIMITS[name].max)

const previsVec3 = z.tuple([z.number(), z.number(), z.number()])

const previsPose = z.object({
  pos: previsVec3.describe('Camera position, metres (y up).'),
  lookAt: previsVec3.optional().describe('Aim point; default [0, 0.9, 0].'),
  followActorId: z.string().min(1).optional().describe('Aim at this actor instead of lookAt: its id, or the name of an object the program adds.'),
})

const previsKeyframe = z.object({
  t: z.number().min(0).describe('Seconds.'),
  pos: previsVec3.describe('Ground position, metres.'),
  rotY: z.number().optional().describe('Facing, radians; 0, the default, faces +z.'),
  scale: z.number().positive().optional(),
})

const previsActor = z.object({
  id: previsId,
  name: z.string().min(1).optional().describe('Default: the id.'),
  color: z.string().min(1).optional().describe('A plain colour word or a hex, one per subject; default the next free of red, blue, green, orange, purple, lime.'),
  silhouette: z.enum(PREVIS_SILHOUETTES).optional().describe('Default humanoid.'),
  facingMarker: z.boolean().optional().describe('A light bar on the front; default true.'),
  mention: z.string().optional().describe('The cast @mention this proxy stands for, e.g. "@Hero"; the legend reads RED = @Hero.'),
  keyframes: z.array(previsKeyframe).min(1).optional().describe('Where it stands and when; default, still at the centre.'),
})

const previsBlock = z.object({
  id: previsId, name: z.string().min(1).optional().describe('Default: the id.'),
  size: previsVec3.describe('Width, height, depth in metres.'), pos: previsVec3.describe('Centre.'), rotY: z.number().optional().describe('Radians; default 0.'),
})

const previsShot = z.object({
  id: previsId,
  name: z.string().min(1).optional().describe('Default: the id.'),
  startSec: z.number().min(0),
  endSec: z.number().positive().describe('Shots never overlap; the next shot starting is a hard cut.'),
  lensMm: previsBounded('lensMm').optional().describe('Default 35.'),
  easing: z.enum(PREVIS_EASINGS).optional(),
  handheld: previsBounded('handheld').optional().describe('Deterministic handheld sway, 0 to 1.'),
  boardShotId: z.string().optional().describe('The board Shot this setup previews.'),
  cameraStart: previsPose,
  cameraEnd: previsPose.optional().describe('Left out, the camera holds still.'),
})

const previsFormat = z.object({
  fps: previsBounded('fps').optional().describe('Default 24.'),
  aspect: z.enum(PREVIS_ASPECTS).optional().describe('Default 16:9.'),
  durationSec: previsBounded('durationSec').optional().describe('Default: to the end of the last shot or key.'),
})

const previsSet = z.object({
  ground: z.enum(PREVIS_GROUNDS).optional().describe('checker, the default, reads speed and distance; grey is a plain floor.'),
  tileMeters: previsBounded('tileMeters').optional().describe('One checker square, metres; default 1.'),
  blocks: z.array(previsBlock).optional().describe('Grey boxes for walls, doors, counters, cover.'),
})

const previsScene = z.object({
  version: z.literal(1).optional(),
  format: previsFormat.optional(),
  set: previsSet.optional(),
  actors: z.array(previsActor).optional(),
  shots: z.array(previsShot).optional(),
})

const previsSource = z.string().min(1).max(64000).refine((s) => !!s.trim(), 'Provide JavaScript source.').describe(
  'Synchronous JavaScript body, three.js style. THREE, scene, camera, useCamera(), frame((t,i)=>{}), params, format and ground(false) are there already. ' +
  'Add named top-level meshes or groups to scene, one editable actor per root. Build all geometry before frame, in solid colours. ' +
  'Animate transforms and visibility in frame (seconds, frame index). Call useCamera() for a custom path and lens. ' +
  'Lights are ignored; lines and points are left out, and program.leftOut says so. No imports, network, DOM, shaders or textures. Example in slates-previs-blocking.'
)

const previsParams = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/), z.number().finite())
  .refine((p) => Object.keys(p).length <= 48, 'Use up to 48 numeric controls.')
  .describe('Up to 48 numeric controls for the Inspector. Start names with a letter, then use letters, digits or underscores (48 characters total).')

const previsProgram = z.object({
  source: previsSource,
  params: previsParams.optional(),
  format: previsFormat.strict().optional()
    .describe('Or give it in scene.format, never both. Defaults to 6 seconds at 24 fps, 16:9.'),
}).strict()

const previsProgramChange = previsProgram.omit({ format: true }).partial().refine(
  (p) => p.source !== undefined || Object.keys(p.params ?? {}).length > 0,
  'Provide program.source or at least one program.params value.'
)

const previsTarget = {
  projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
  previsId: z.string().min(1).optional().describe('The scene id, its PRV- code, its gallery asset id or its baked video.'),
  code: z.string().min(1).optional().describe('Alias of previsId for a PRV- code.'),
}

const previsPatchInput = z.object({
  format: previsFormat.optional().describe('A shorter durationSec trims the shot it cuts through. Left out, the scene grows to a later shot or key.'),
  set: previsSet.omit({ blocks: true }).optional(),
  upsertBlocks: z.array(previsBlock.partial().extend({ id: previsId })).optional().describe('Adds a block, or changes only the fields named.'),
  removeBlockIds: z.array(previsId).optional(),
  upsertActors: z.array(previsActor.omit({ keyframes: true, mention: true }).partial().extend({
    id: previsId, keyframes: z.array(previsKeyframe).optional(), mention: z.string().nullable().optional(),
  })).optional(),
  removeActorIds: z.array(previsId).optional(),
  upsertActorKeyframes: z.array(previsKeyframe.partial().extend({ actorId: previsId, t: z.number().min(0) })).optional()
    .describe('Adds or changes one key by its time. A new key without pos or rotY keeps where the actor was then.'),
  removeActorKeyframes: z.array(z.object({ actorId: previsId, t: z.number().min(0) })).optional(),
  upsertShots: z.array(previsShot.omit({ cameraStart: true, cameraEnd: true, boardShotId: true }).partial().extend({
    id: previsId,
    boardShotId: z.string().nullable().optional(),
    cameraStart: previsPose.partial().extend({ lookAt: previsVec3.nullable().optional(), followActorId: z.string().min(1).nullable().optional() }).optional(),
    cameraEnd: previsPose.partial().extend({ lookAt: previsVec3.nullable().optional(), followActorId: z.string().min(1).nullable().optional() }).optional(),
  })).optional().describe('Changes only the fields named; null clears an optional field.'),
  removeShotIds: z.array(previsId).optional(),
  shotOrder: z.array(previsId).optional().describe('Every shot id in a new order; the time slots stay put.'),
})


type PrevisRecordOut = Record<string, unknown> & { scene?: unknown; scenes?: Record<string, unknown>[] }

const previsSummary = ({ scene: _scene, humanPaths: _paths, look, ...rest }: Record<string, unknown>) =>
  look ? { ...rest, look: { note: (look as { note: unknown }).note } } : rest


function previsRef(input: { previsId?: string; code?: string }): string {
  const ref = input.previsId ?? input.code
  if (!ref) throw new Error('Pass previsId (or code): list the project’s scenes with slates_previs_get.')
  return ref
}


export const previsCreate: Operation<{ projectId?: string; name?: string; scene?: unknown; program?: z.infer<typeof previsProgram> }> = {
  id: 'slates_previs_create',
  billable: false,
  description:
    'First read slates_get_prompting_guide (topic: slates-previs-blocking). Create an editable 3D previs scene (PRV-) for free on this computer. Use program for custom geometry, animated groups, curved camera moves, roll or continuous zoom. Use scene for colour-coded stand-ins, sets and timed shots. Combine both or omit both for a starter. Returns id, assetId, code, name, revision, cutSeconds, colorLegend, look and scene: look says what each shot shows and names one thing worth fixing while it is free. Adjust with slates_previs_patch and bake a reference clip with slates_previs_bake. Requires previs-3d and, for programs, previs-program.',
  input: z.object({
    projectId: previsTarget.projectId,
    name: z.string().min(1).optional().describe('Default "Untitled Previs".'),
    scene: previsScene.strict('Pass program alongside scene. Use only the documented scene fields.').optional(),
    program: previsProgram.optional(),
  }).strict().refine((d) => !(d.scene?.format && d.program?.format), { message: 'Give the format once: scene.format or program.format, not both.' }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('previs-3d', PREVIS_3D)
    if (input.program) await ctx.desktop().requireCapability('previs-program', 'programmable 3D previs')
    const r = await ctx.desktop().post<Record<string, unknown>>('/agent/previs/create', input)
    const { id, assetId, code, name, revision, cutSeconds, colorLegend, look, scene } = r
    return ok({ id, assetId, code, name, revision, cutSeconds, colorLegend, look, scene })
  },
}


export const previsGet: Operation<{ projectId?: string; previsId?: string; code?: string }> = {
  id: 'slates_previs_get',
  billable: false,
  description:
    "List a project's 3D previs scenes, or read one by previsId or PRV- code: scene, cutSeconds, colorLegend (legendLine reads RED = @Hero), look (each shot's size, move and subject, and one free fix as a shot ready for patch.upsertShots), humanPaths and humanEdits (what the person changed by hand since your last edit), lastBakedAssetId and bakedRevision (the bake is stale when it is below revision). Read before patching. Free. Requires previs-3d.",
  input: z.object(previsTarget).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('previs-3d', PREVIS_3D)
    const id = input.previsId ?? input.code
    const r = await ctx.desktop().get<PrevisRecordOut>('/agent/previs', { projectId: input.projectId, previsId: id })
    return ok(r.scenes ? { scenes: r.scenes.map(previsSummary) } : r)
  },
}


export const previsPatch: Operation<{ projectId?: string; previsId?: string; code?: string; name?: string; patch?: unknown; program?: z.infer<typeof previsProgramChange> | null; overrideHuman?: string[] }> = {
  id: 'slates_previs_patch',
  billable: false,
  description:
    'Read slates_previs_get first. Change selected shots, actors, keys, set blocks or format in patch, or rename with name. Pass program.params alone to merge controls. Pass program.source alone to keep existing controls or with params to replace the whole control set. Preserve root names and hand edits. Only name a humanPaths entry in overrideHuman when the person asked to change it. Returns scene, kept, changedShotIds, cutSeconds, colorLegend and look. Rebake afterwards. Free. Requires previs-3d and, for programs, previs-program.',
  input: z.object({
    ...previsTarget,
    name: z.string().min(1).optional(),
    patch: previsPatchInput.strict('Pass program alongside patch. Use only the documented patch fields.').optional(),
    program: previsProgramChange.nullable().optional().describe(
      'Only when asked to remove a program, pass null. This removes scripted actors and camera motion, detaches their follow targets, and keeps regular actors and shots. An ordinary scene is unchanged. Hand-edited controls and scripted actors require explicit overrideHuman paths.'
    ),
    overrideHuman: z.array(z.string()).optional().describe('Human-edited paths this patch may change, e.g. program.params.radius, shot:push.lensMm or a whole shot:<id>.'),
  }).strict().refine((d) => d.patch !== undefined || d.name !== undefined || d.program !== undefined, { message: 'Pass patch, program or name.' }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('previs-3d', PREVIS_3D)
    if (input.program !== undefined) await ctx.desktop().requireCapability('previs-program', 'programmable 3D previs')
    const r = await ctx.desktop().post<Record<string, unknown>>('/agent/previs/patch', { ...input, previsId: previsRef(input), code: undefined })
    const { id, code, revision, scene, kept, changedShotIds, cutSeconds, colorLegend, look, humanEdits } = r
    return ok({ id, code, revision, scene, kept, changedShotIds, cutSeconds, colorLegend, look, humanEdits })
  },
}


export const previsBake: Operation<{ projectId?: string; previsId?: string; code?: string }> = {
  id: 'slates_previs_bake',
  billable: false,
  description:
    "Bake a 3D previs scene into a deterministic MP4 blocking clip saved as a project VID- video asset, the same frames every time. It is in Media already: never import its file. Pass the returned assetId in slates_generate_video's videoReferenceAssetIds, durationSec as the reference length, cutSeconds for the cut timing and colorLegend lines to bind each colour to its @mention. Returns previsId, code, assetId, assetCode, filePath, durationSec, width, height, cutSeconds and colorLegend. Returns look too: the size and move of each shot, and one free fix when shots repeat or the camera never moves. A video copies this camera exactly, so offer that fix before you quote the video, and go ahead unchanged if they decline. Free and local; seconds to a minute. Requires previs-3d.",
  input: z.object(previsTarget).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('previs-3d', PREVIS_3D)
    return ok(await ctx.desktop().post('/agent/previs/bake', { projectId: input.projectId, previsId: previsRef(input) }))
  },
}

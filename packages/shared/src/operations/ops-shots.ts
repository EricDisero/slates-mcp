import { promptLengthError } from '../prompts/model-capabilities.js'
import { SHEET_ADVISORY_PARAM, sheetAdvisory, sheetAdvisoryAnswer } from './film-craft.js'
import { desktopModelId } from './image-keys.js'
import { fmtCredits, ok, type Operation, SHOT_PROJECT_DESCRIBE, UUID_RE } from './op-contract.js'
import { assertShotCapabilities, assertStoredShotCapabilities, boardSoFar, buildShotSpecInput, checkSpokenTextAlignment, describeVarietyReport, type DesktopShotQuote, FRAMING_NOTE, namedShot, namedSpecPatch, requireDraftShotDesktop, SHOT_ROWS_CHARS, shotAttachments, type ShotOpParams, type ShotOpRefs, type ShotOpScript, shotParamsPatch, shotParamsSchema, shotParamsSchemaTerse, shotReader, shotRefsSchema, shotRefsSchemaTerse, shotScriptPatch, shotScriptSchema, shotScriptSchemaTerse, type ShotSummary, shotWritePrice, storedAudioRefIds, type VarietyReport } from './shot-helpers.js'
import { SHOT_SPOKEN_FIELDS, spokenTextByAssetId } from './video-keys.js'
import { z } from 'zod/v3'

export const createShot: Operation<
  ShotOpRefs &
    ShotOpScript & {
      projectId: string
      name?: string
      prompt?: string
      fromAssetId?: string
      model?: string
      params?: ShotOpParams
      frameId?: string
      sceneId?: string
      storyboardId?: string
      position?: number
      confirmAdvisory?: boolean
    }
> = {
  id: 'slates_create_shot',
  description:
    'Write one beat of the piece — a Shot: its script line, its references with their roles, its model and params, and the prompt that fires. It needs NO image to exist, so a whole film can be written, arranged and priced before anything is generated. It lands in the board automatically (the open scene, else the most recent board) — never unfiled. Saves only: it generates and spends nothing; price with slates_get_board_quote and fire with slates_generate_from_shots after the user approves. ' +
    FRAMING_NOTE,
  input: z.object({
    projectId: z.string().uuid(),
    name: z.string().max(120).optional().describe('What to call it. Shown on the card; the prompt supplies one if you omit it.'),
    prompt: z.string().min(1).optional().describe('The RAW prompt, @mentions intact. Never write "image 1" yourself — the composer numbers references, and a hand-written number is wrong the moment one moves. Required unless fromAssetId supplies the recipe.'),
    fromAssetId: z.string().optional().describe("Save as shot: start from this asset's RECORDED recipe (UUID or badge code) — its prompt, model, settings and references — as Media's Save as shot does. That result becomes the Shot's first take unless another Shot already holds it. Anything else you pass overrides the recipe."),
    model: z.string().optional().describe('Model id — the same ids slates_generate_image / slates_generate_video / slates_generate_audio take, and their descriptions carry the routing. Optional: a Shot can be planned before the model is decided.'),
    params: shotParamsSchema,
    refs: shotRefsSchema,
    firstFrameAssetId: z.string().optional().describe('Starting frame for image-to-video (UUID or badge code).'),
    lastFrameAssetId: z.string().optional().describe('Ending frame (UUID or badge code).'),
    audioRefSpokenText: z.array(z.string()).optional().describe('Same order and length as refs["audio-reference"]; use "" for a clip with no words. The model RE-TRANSCRIBES a supplied take, so only text decides the words.'),
    characterIds: z.array(z.string().uuid()).optional().describe('Characters the prompt @mentions — stored as ENTITY ids, so updating the character updates every Shot that names it.'),
    environmentIds: z.array(z.string().uuid()).optional(),
    styleIds: z.array(z.string().uuid()).optional(),
    frameId: z.string().uuid().optional().describe('Put it in this exact frame. Optional — omit it and the Shot files itself into a scene, creating a board if there is none.'),
    sceneId: z.string().uuid().optional().describe('File it into this scene. Optional; ignored when frameId is given.'),
    storyboardId: z.string().uuid().optional().describe('File it into this board (its last scene, or a new one). Optional; ignored when frameId or sceneId is given.'),
    position: z.number().int().min(0).optional().describe('Slot in the scene it files into, 0 = first. Omit to file it last.'),
    confirmAdvisory: z.boolean().optional().describe(SHEET_ADVISORY_PARAM),
    ...shotScriptSchema,
  }),
  async run(input, ctx) {
    if (!input.prompt && !input.fromAssetId) throw new Error('Pass a prompt, or fromAssetId to save a result\'s recorded recipe as the Shot.')
    const lengthError = promptLengthError(input.model, input.prompt)
    if (lengthError) throw new Error(lengthError)
    const sheet = input.confirmAdvisory ? null : sheetAdvisory([{ name: 'This Shot', prompt: input.prompt }], 'save it as written')
    if (sheet) return ok(sheetAdvisoryAnswer(sheet))
    const capErr = assertShotCapabilities(input.model, input.params, !!(input.firstFrameAssetId || input.lastFrameAssetId), shotAttachments(input))
    if (capErr) return capErr
    const alignErr = checkSpokenTextAlignment(input)
    if (alignErr) return alignErr
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    await requireDraftShotDesktop(desktop, input.model, input.params)
    // 1.6.0 ignores fromAssetId, and would then refuse the missing prompt.
    if (input.fromAssetId) await desktop.requireCapability('shot-from-asset', 'saving a result as a Shot')
    // 1.5.8 ignores `position` and files the Shot last.
    if (input.position !== undefined) await desktop.requireCapability('shot-position', 'placing a new Shot at a slot')
    const { spec, refEcho, seatNote } = await buildShotSpecInput(ctx, input.projectId, input)
    const r = await desktop.post<{ shot: Record<string, unknown>; unsavedPaths?: string[] }>('/agent/shots', {
      projectId: input.projectId,
      name: input.name,
      // From a result, only what the caller NAMED goes over its recorded recipe: the route merges it.
      spec: input.fromAssetId ? namedSpecPatch(input, spec) : { ...spec, ...shotScriptPatch(input) },
      fromAssetId: input.fromAssetId,
      frameId: input.frameId ?? null,
      sceneId: input.sceneId ?? null,
      storyboardId: input.storyboardId ?? null,
      position: input.position,
    })
    const fromNote = input.fromAssetId
      ? ` Saved from ${input.fromAssetId}: its recorded recipe is the Shot's, and that result is its first take (unless another Shot already holds it).` +
        (r.unsavedPaths?.length ? ` ${r.unsavedPaths.length} recorded attachment(s) are not project assets and are not on the Shot.` : '')
      : ''
    // 🔑 THE COUNTS RIDE THIS RESULT TOO (2026-10-07). Writing a shot list is
    // when sameness is cheapest to fix, and the eval showed the agent wrote
    // three Shots and never called slates_list_shots in 3 of 4 trials. Same
    // reasoning as describeVarietyReport: what it must choose to fetch does not
    // reach it, so the board's running counts arrive with each new Shot. A
    // storyboardId placed the Shot only when no frameId or sceneId came with it
    // (the schema ignores it then), so only then does it name the board.
    const varietyNote = await boardSoFar(desktop, {
      projectId: input.projectId,
      shotId: r.shot?.id as string | undefined,
      storyboardId: input.storyboardId && !input.frameId && !input.sceneId ? input.storyboardId : undefined,
    })
    const price = await shotWritePrice(desktop, [r.shot], input.projectId)
    // The CODE is the address the user sees on the row — say it back so the
    // next call, and the next sentence to the user, can point at it.
    return ok(
      r.shot,
      `${(r.shot?.code as string) || 'Shot'} — "${(r.shot?.name as string) || 'Untitled'}". ${refEcho}${fromNote}${seatNote ? ` ${seatNote}` : ''}`.trim() + varietyNote + price
    )
  },
}

export const updateShot: Operation<
  ShotOpRefs &
    ShotOpScript & {
      shotId: string
      projectId: string
      name?: string
      prompt?: string
      model?: string
      params?: ShotOpParams
      attachFrameId?: string
      detachFrameId?: string
      posterAssetId?: string | null
    }
> = {
  id: 'slates_update_shot',
  description:
    'Change part of a Shot, or attach/detach it from a board frame — anything you omit is left exactly as it was. Saves only: it generates and spends nothing. ' +
    FRAMING_NOTE,
  input: z.object({
    shotId: z.string().describe('The Shot id, or its SHOT-A code as shown on the row.'),
    projectId: z.string().uuid().describe('The Shot\'s project — badge codes and entity ids resolve against it.'),
    name: z.string().max(120).optional(),
    prompt: z.string().optional(),
    model: z.string().optional(),
    params: shotParamsSchemaTerse,
    refs: shotRefsSchemaTerse,
    firstFrameAssetId: z.string().optional(),
    lastFrameAssetId: z.string().optional(),
    audioRefSpokenText: z.array(z.string()).optional(),
    characterIds: z.array(z.string().uuid()).optional(),
    environmentIds: z.array(z.string().uuid()).optional(),
    styleIds: z.array(z.string().uuid()).optional(),
    attachFrameId: z.string().uuid().optional().describe('Attach this Shot to a board frame.'),
    detachFrameId: z.string().uuid().optional().describe('Detach it from a frame. Not its last one: pass attachFrameId too, or delete the Shot.'),
    posterAssetId: z.string().nullable().optional().describe('Which reference represents this Shot as a thumbnail. Defaulted automatically (first frame, else the first image reference, else the newest take) — only set it to OVERRIDE, and pass null to go back to the default.'),
    ...shotScriptSchemaTerse,
  }),
  async run(input, ctx) {
    const capErr = assertShotCapabilities(input.model, input.params, !!(input.firstFrameAssetId || input.lastFrameAssetId), shotAttachments(input))
    if (capErr) return capErr
    const needsStoredAudioRefs = input.audioRefSpokenText !== undefined && input.refs?.['audio-reference'] === undefined
    if (!needsStoredAudioRefs) {
      const alignErr = checkSpokenTextAlignment(input)
      if (alignErr) return alignErr
    }
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    const read = shotReader(desktop, input.shotId, input.projectId)
    const storedErr = await assertStoredShotCapabilities(input.model, input.params, read, input.prompt, shotAttachments(input))
    if (storedErr) return storedErr
    await requireDraftShotDesktop(desktop, input.model, input.params, read)
    let storedAudio: string[] | undefined
    if (needsStoredAudioRefs) {
      storedAudio = storedAudioRefIds(await read())
      const alignErr = checkSpokenTextAlignment({
        refs: storedAudio.length > 0 ? { 'audio-reference': storedAudio } : undefined,
        audioRefSpokenText: input.audioRefSpokenText,
      })
      if (alignErr) return alignErr
    }
    const specInput = storedAudio ? { ...input, audioRefSpokenText: undefined } : input
    const { spec, seatNote, posterAssetId } = await buildShotSpecInput(ctx, input.projectId, specInput)
    if (storedAudio && storedAudio.length > 0) {
      spec.audioRefSpokenText = spokenTextByAssetId(storedAudio, input.audioRefSpokenText, SHOT_SPOKEN_FIELDS) ?? {}
    }
    // Only send the halves the caller actually named; the route merges a PARTIAL
    // spec over the stored one, so an omitted field is never silently cleared.
    const patch = namedSpecPatch(input, spec)
    const r = await desktop.post<{ shot: Record<string, unknown> }>('/agent/shots/update', {
      id: (await read()).id,
      data: {
        name: input.name,
        ...(Object.keys(patch).length > 0 ? { spec: patch } : {}),
        attachFrameId: input.attachFrameId,
        detachFrameId: input.detachFrameId,
        posterAssetId,
      },
    })
    // An edit to framing changes the counts, and the agent read them BEFORE it
    // (agent eval round 11: two runs fixed a repeat and never saw the new counts).
    const varietyNote = await boardSoFar(desktop, { projectId: input.projectId, shotId: r.shot?.id as string | undefined })
    const price = Object.keys(patch).length ? await shotWritePrice(desktop, [r.shot], input.projectId) : ''
    return ok(r.shot, JSON.stringify(r.shot) + (seatNote ? `\n${seatNote}` : '') + varietyNote + price)
  },
}

export const duplicateShot: Operation<{
  shotId: string
  projectId?: string
  name?: string
  prompt?: string
  model?: string
  params?: ShotOpParams
  frameId?: string | null
}> = {
  id: 'slates_duplicate_shot',
  description:
    'Fork a saved Shot, changing the prompt, the model or any param on the COPY in the same call — make one, fork it five times, change one thing on each. The original is never touched.',
  input: z.object({
    shotId: z.string().describe('The Shot id, or its SHOT-A code.'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
    name: z.string().max(120).optional().describe('Name for the copy (default: the original plus "copy").'),
    prompt: z.string().optional().describe('Replace the prompt on the copy. Omit to keep the original\'s.'),
    model: z.string().optional().describe('Point the copy at a different model — the A/B lever. The prompt is NOT rewritten, and the copy records which model it was written for.'),
    params: shotParamsSchemaTerse,
    frameId: z.string().uuid().nullable().optional().describe('Attach the copy to this frame. Omit to keep the original\'s frame; pass null to leave it unattached.'),
  }),
  async run(input, ctx) {
    const capErr = assertShotCapabilities(input.model, input.params)
    if (capErr) return capErr
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    const read = shotReader(desktop, input.shotId, input.projectId)
    const storedErr = await assertStoredShotCapabilities(input.model, input.params, read, input.prompt)
    if (storedErr) return storedErr
    await requireDraftShotDesktop(desktop, input.model, input.params, read)
    // Only the halves actually named. The route merges two levels deep, so an
    // omitted param on the copy keeps the original's value rather than clearing it.
    const spec: Record<string, unknown> = {}
    if (input.prompt !== undefined) spec.prompt = input.prompt
    const seat = await desktopModelId(desktop, input.model, `a Shot on ${input.model}`, input.params?.duration, {
      resolution: input.params?.imageResolution, backgroundMode: input.params?.gptBackground,
    })
    if (input.model !== undefined) spec.model = seat.model
    if (input.params !== undefined) {
      const voiceRef = input.params.voiceReferenceAssetId
      if (voiceRef && !UUID_RE.test(voiceRef)) {
        const built = await buildShotSpecInput(ctx, (await read()).projectId, { params: input.params })
        spec.params = built.spec.params
      } else {
        spec.params = shotParamsPatch(input.params)
      }
    }
    const r = await desktop.post<{ shot: Record<string, unknown> }>('/agent/shots/duplicate', {
      id: (await read()).id,
      name: input.name,
      ...(Object.keys(spec).length > 0 ? { spec } : {}),
      frameId: input.frameId,
    })
    const price = await shotWritePrice(desktop, [r.shot], input.projectId)
    return ok(r.shot, `Forked into "${(r.shot?.name as string) || 'Untitled'}".${seat.note ? ` ${seat.note}` : ''}${price}`)
  },
}

export const listShots: Operation<{ projectId: string; storyboardId?: string; frameId?: string }> = {
  id: 'slates_list_shots',
  description:
    "Read the shot list — every Shot as a compact row in board order (scene, then position), with its place on the board (2C: scene number and slot letter, as the window shows it and the user says it), the piece's cut count, runtime, saved-recipe price and its variety distribution. Read this before firing a set: when one shot size dominates, or three cuts in a row share a camera move, ask whether the film wants it, and fix it while it is still free.",
  input: z.object({
    projectId: z.string().uuid(),
    storyboardId: z.string().uuid().optional().describe('Only Shots attached to a frame in this board.'),
    frameId: z.string().uuid().optional().describe('Only Shots attached to this frame.'),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    // Prices come only from the desktop's quote; a 1.5.8 desktop has none.
    await desktop.requireCapability('board-quote', 'Shot prices')
    const r = await desktop.get<{
      shots: ShotSummary[]
      variety: VarietyReport | null
      varietySummary: string
    }>('/agent/shots', {
      projectId: input.projectId,
      storyboardId: input.storyboardId,
      frameId: input.frameId,
    })
    const rows = r.shots ?? []
    const projectId = input.projectId
    const quote = projectId && rows.length
      ? await desktop.quote<DesktopShotQuote>('/agent/shots/quote', 'input', { projectId, shotIds: rows.map((r) => r.id) })
      : null
    let total = 0
    let unpriced = 0
    const shots = rows.map((s) => {
      const q = quote?.items.find(i => i.shotId === s.id)
      if (q?.credits == null) unpriced += 1
      total += q?.credits ?? 0
      return {
        id: s.id,
        code: s.code,
        name: s.name,
        scene: s.sceneName,
        position: s.position,
        ...(s.place !== undefined ? { place: s.place } : {}),
        model: s.model,
        references: s.referenceCount,
        cuts: s.cuts,
        runtime_seconds: s.runtimeSeconds,
        speaker: s.speaker,
        line: s.line,
        delivery: s.delivery,
        action: s.action,
        prop: s.prop,
        shot_size: s.shotSize,
        camera: s.camera,
        continues: s.continues,
        credits: q?.credits ?? null,
      }
    })
    // 🚨 THE ROWS ARE IN THE TEXT. The desktop Studio Agent reads only `text`
    // (`opResultToContent` in slate's studio-agent/ops.ts); `data` reaches MCP
    // clients as structured content and nobody else. This text used to be the
    // totals alone, so the in-app agent could see "3 shot(s), 444 credits" and
    // no Shot it could name: on 2026-10-07 it listed the same board six times,
    // tried `slates_get_shot("SHOT-1")`, and the eval trial timed out.
    // The variety report comes first and the rows stop at SHOT_ROWS_CHARS, so a
    // long board can never push the report past the desktop's 12,000-character
    // result cap (TOOL_RESULT_CHAR_CAP in slate's studio-agent/ops.ts).
    const rowText: string[] = []
    let rowChars = 0
    for (const s of shots) {
      const line = [
        [s.place, s.code].filter(Boolean).join(' ') || '—',
        JSON.stringify(s.name),
        s.model ?? 'no model',
        s.credits == null ? 'unpriced' : fmtCredits(s.credits),
        `id ${s.id}`,
      ].join(' · ')
      if (rowChars + line.length + 1 > SHOT_ROWS_CHARS) break
      rowText.push(line)
      rowChars += line.length + 1
    }
    const omitted = shots.length - rowText.length
    const report = describeVarietyReport(r.variety)
    return ok(
      { shots, total_credits: total, unpriced, variety: r.variety },
      `${shots.length} shot(s), at least ${fmtCredits(total)} to fire them all` +
        (unpriced > 0 ? ` (${unpriced} could not be priced — no model or no duration set).` : '.') +
        (report ? `\n\n${report}` : '') +
        (rowText.length ? `\n\n${rowText.join('\n')}` : '') +
        (omitted > 0
          ? `\n…and ${omitted} more Shot(s) not listed here: pass storyboardId or frameId to list part of the board, or read one with slates_get_shot.`
          : '')
    )
  },
}

export const getShot: Operation<{ shotId: string; projectId?: string }> = {
  id: 'slates_get_shot',
  description:
    'Read one Shot in full — the COMPOSED prompt the request will actually carry, its numbered references, anything it points at that no longer exists, its exact credit quote, and its place on the board (2C, as the window shows it). Audit your own work here before firing.',
  input: z.object({
    shotId: z.string().describe('The Shot id, or its SHOT-A code as shown on the row.'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    // Prices come only from the desktop's quote; a 1.5.8 desktop has none.
    await desktop.requireCapability('board-quote', 'Shot prices')
    // A read by the Shot's own id needs no project: the project only says where a code is looked up, and a
    // default one (the CLI's `slates use`) must not refuse a Shot that lives elsewhere.
    const scope = UUID_RE.test(input.shotId.trim()) ? undefined : input.projectId
    const r = { shot: await shotReader(desktop, input.shotId, scope)() }
    const quote = await desktop.quote<DesktopShotQuote>('/agent/shots/quote', 'input', { projectId: r.shot.projectId, shotIds: [r.shot.id] })
    const q = quote.items[0]

    return ok(
      { ...r.shot, credits: q.credits, quoteFingerprint: quote.fingerprint },
      `${r.shot.place ? `${r.shot.place} ` : ''}"${r.shot.name || 'Untitled'}" — ${r.shot.model ?? 'no model set'}, ` +
        (q.credits != null && !r.shot.blocked
          ? `${fmtCredits(q.credits ?? 0)}.`
          : `CANNOT FIRE YET: ${r.shot.blocked ?? 'not priceable — set a model and a duration.'}`) +
        (r.shot.blocked ? '' : ` Fires with ${JSON.stringify(r.shot.firesWith)}.`) +
        `\nCOMPOSED PROMPT (what the model is told): ${r.shot.composedPrompt}\n${JSON.stringify({ ...r.shot, composedPrompt: undefined })}`
    )
  },
}

/**
 * The Board's "Use pictures as first frames": each video Shot with a picture and no first frame starts its
 * video from that picture. The desktop runs the command's own pick and write (`firstFrameCandidate`,
 * `withFirstFrame`), so the recipe changes exactly as a click changes it. Free: nothing is generated.
 */
export const usePicturesAsFirstFrames: Operation<{ projectId: string; shotIds?: string[] }> = {
  id: 'slates_use_pictures_as_first_frames',
  description:
    "The Board's 'Use pictures as first frames': each video Shot that has a picture and no first frame starts its video from that picture (its tile picture, else its newest picture take; a picture that was its only plain Reference moves into the frame slot). Nothing is generated and nothing is charged. Pass shotIds (ids or SHOT-A codes) to act on those Shots; omit them to act on every Shot of the board open in the window, as the command does (open one with slates_set_view first). Returns, per Shot, the picture it set or why it had none.",
  input: z
    .object({
      projectId: z.string().uuid(),
      shotIds: z.array(z.string().min(1)).min(1).max(200).optional().describe('Only these Shots. Omit for every Shot of the board open in the window.'),
    })
    .strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('first-frames', 'using pictures as first frames')
    const r = await desktop.post<{
      set: number
      results: Array<{ shotId: string; code: string | null; place: string | null; set: boolean; firstFrameAssetId?: string; reason?: string | null }>
    }>('/agent/shots/first-frames', input)
    const name = (row: { code: string | null; place: string | null; shotId: string }): string => row.place ?? row.code ?? row.shotId
    const lines = r.results.map((row) => `${name(row)}: ${row.set ? 'first frame set' : (row.reason ?? 'nothing to set')}`)
    const price = await shotWritePrice(desktop, r.results.filter(row => row.set).map(row => ({ id: row.shotId })), input.projectId)
    return {
      text: `${r.set} of ${r.results.length} Shot${r.results.length === 1 ? '' : 's'} now start from their picture.${lines.length ? `\n${lines.join('\n')}` : ''}${price}`,
      data: r,
    }
  },
}

/**
 * SPLIT and MERGE — the chop decision, and the only two cross-row operations on
 * this surface.
 *
 * 🔑 THIS IS THE EXECUTIVE CALL, AND IT IS WHY THEY ARE OPS. *"Sometimes you
 * might be using more dialogue in one single 30-second generation. Sometimes it
 * might just be a 4-second generation of one line."* Merging five lines into
 * one long take or splitting them into five short ones changes the rhythm AND
 * the price, and the agent has to be able to re-chop what it wrote.
 *
 * 🚨 NEITHER EDITS TEXT AS A SIDE EFFECT. Split moves the text after a caret
 * the caller placed; merge joins two texts at their boundary. Nothing else in
 * either row is rewritten. That property is what keeps a finished script
 * finished, and it is the acceptance test for anything added here later.
 */
export const splitShot: Operation<{ shotId: string; projectId?: string; caret?: number }> = {
  id: 'slates_split_shot',
  description:
    'Split one Shot into two at a caret in its line. The text after the caret moves to the new Shot, which INHERITS the model, params and references and lands directly after it in the scene. A mid-sentence split marks the second row as continuing the first — one sentence, two cuts, which is the signature voiceover move. Takes stay with the first row. Omit the caret to add a sibling cut with the same visuals and no words moved.',
  input: z.object({
    shotId: z.string().describe('The Shot id, or its SHOT-A code.'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
    caret: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Character offset into the Shot's `line` to cut at. Omitted = the end of the line."),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    const r = await desktop.post<{
      first: Record<string, unknown>
      second: Record<string, unknown>
    }>('/agent/shots/split', { id: (await shotReader(desktop, input.shotId, input.projectId)()).id, caret: input.caret })
    const price = await shotWritePrice(desktop, [r.first, r.second], input.projectId)
    return ok(
      r,
      `Split into ${(r.first?.code as string) || 'the first Shot'} and ` +
        `${(r.second?.code as string) || 'a new Shot'}. Duration was INHERITED, not divided — ` +
        `set it on each if the chop changed how long they run.${price}`
    )
  },
}

export const splitTake: Operation<{
  shotId: string
  projectId?: string
  assetId: string
  sceneId?: string
  position?: number
  name?: string
}> = {
  id: 'slates_split_take',
  description:
    "Move a take to a NEW Shot made from its recorded recipe (to move it to an existing Shot, use slates_refile_take). The result (a take under `shotId`) moves to a new Shot whose recipe is the take's RECORDED one — the prompt, model, params and references it was actually made from, which may differ from what the source Shot says now. The new Shot lands directly after the source by default; the source keeps its other takes and its recipe untouched, and is never deleted when emptied. Script fields (line, speaker) start empty on the new row.",
  input: z.object({
    shotId: z.string().describe('The source Shot id, or its SHOT-A code.'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
    assetId: z.string().describe('The take to move — an asset id or its IMG-A / VID-A code. Must be a take of `shotId`.'),
    sceneId: z.string().uuid().optional().describe("Scene for the new Shot. Omitted = the source's scene."),
    position: z.number().int().min(0).optional().describe('Frame position in that scene. Omitted = directly after the source.'),
    name: z.string().optional().describe("The new Shot's name. Omitted = the take's label or the first 60 characters of its prompt."),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('takes', 'moving takes between Shots')
    const r = await desktop.post<{
      shot: Record<string, unknown>
      source: Record<string, unknown>
      moved: number
      unsavedPaths: string[]
    }>('/agent/shots/split-take', { ...input, shotId: await namedShot(desktop, input.shotId, input.projectId) })
    const unsaved = r.unsavedPaths?.length
      ? ` ${r.unsavedPaths.length} recorded attachment(s) are not project assets and were not carried.`
      : ''
    const price = await shotWritePrice(desktop, [r.shot], input.projectId)
    return ok(
      r,
      `${(r.shot?.code as string) || 'A new Shot'} founded from that take, after ${(r.source?.code as string) || 'the source'}, with the take's recorded recipe.${unsaved}${price}`
    )
  },
}

export const refileTake: Operation<{ assetId: string; fromShotId?: string | null; toShotId: string; projectId?: string }> = {
  id: 'slates_refile_take',
  description:
    'Move a take (a result) from one Shot to another in the same project. Only the attribution moves: neither Shot\'s recipe changes, the asset stays where it is in Media, and a clip that a frame prefers keeps that role. `fromShotId` is a guard — the take moves only if it still hangs under that Shot (omit it to claim an unattributed result). An emptied Shot is kept, never deleted. To start a new Shot from the take, use slates_split_take.',
  input: z.object({
    assetId: z.string().describe('The take — an asset id or its IMG-A / VID-A code.'),
    fromShotId: z.string().nullable().optional().describe('The Shot it hangs under now (id or SHOT-A code). Omitted or null = an unattributed result.'),
    toShotId: z.string().describe('The Shot to move it to (id or SHOT-A code).'),
    projectId: z.string().uuid().optional().describe(SHOT_PROJECT_DESCRIBE),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('takes', 'moving takes between Shots')
    const toShotId = await namedShot(desktop, input.toShotId, input.projectId)
    const fromShotId = input.fromShotId == null ? input.fromShotId : await namedShot(desktop, input.fromShotId, input.projectId)
    const r = await desktop.post<{ moved: number; shot: Record<string, unknown> }>('/agent/shots/refile-take', { ...input, toShotId, fromShotId })
    return ok(
      r,
      r.moved > 0
        ? `Moved to ${(r.shot?.code as string) || 'that Shot'}.`
        : `Nothing moved — that result is not under the Shot you named (or is already under ${(r.shot?.code as string) || 'the target'}).`
    )
  },
}

export const mergeShots: Operation<{ firstId: string; secondId: string; projectId?: string }> = {
  id: 'slates_merge_shots',
  description:
    "Merge two adjacent Shots into one. Texts join, references union, the FIRST Shot's model and params win, and the durations SUM — which may exceed the model's window, in which case it is shown and never blocked. Lossy in one direction: the second Shot's model and params are discarded. A merge you make cannot be undone (Ctrl+Z in the app covers only the user's own), so confirm with the user first; the takes stay as the history.",
  input: z.object({
    firstId: z.string().describe('The Shot that survives — its model and params win. Id or SHOT-A code.'),
    secondId: z.string().describe('The Shot folded into it. Id or SHOT-A code.'),
    projectId: z.string().uuid().optional().describe("The Shots' project. A SHOT-A code is unique only within its project, so pass this with codes."),
  }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('shots', 'saved Shots')
    const first = await shotReader(desktop, input.firstId, input.projectId)()
    const second = await shotReader(desktop, input.secondId, first.projectId)()
    const r = await desktop.post<{ shot: Record<string, unknown> }>('/agent/shots/merge', { firstId: first.id, secondId: second.id })
    const price = await shotWritePrice(desktop, [r.shot], input.projectId)
    return ok(
      r.shot,
      `Merged into ${(r.shot?.code as string) || 'one Shot'} — ` +
        `${r.shot?.cuts ?? 1} cut(s), ${r.shot?.runtimeSeconds ?? 'no'} second(s).${price}`
    )
  },
}

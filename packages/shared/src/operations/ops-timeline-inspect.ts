import { DesktopTimeoutError, SlatesDesktopClient } from '../clients/desktop.js'
import { clearable } from './clip-merge.js'
import { FRAME_RATE_NAMES, frameRateInput, frameRateName, requireFrameRates } from './frame-rates.js'
import { JOINS_ASKED_FOR, JOINS_SENT_ALONG, joinPictures } from './join-pictures.js'
import { describeSpeech, speechOf } from './speech-cuts.js'
import { placesOf } from './speech.js'
import { agentSchema } from './surface.js'
import { refuseAppliedVoiceSpeed, refuseHeardSpeed } from './voice-speed.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v3'
import { type CutOptions, type Operation, type OperationContext, type OperationResult, type TimelinePlace, type TimelineView, type TracksWithClips, UUID_RE, WINNING_ADS, absolutePath, approvedSpend, audioEffectList, clipGradeInput, cutOptionsInput, deliveryAspectInput, exportTimelineTarget, keyframeEasing, localFile, ok, requireDeliveryEncoding, requireGuideRead, requireNamedCut, requireProjectIds, resolveAssetRefs, timelineFrames, withoutNulls } from './ops-core.js'

// ── Wave 6: the Winners Loop, Visual QA, stacked video edits, diagnostics, winning ads ──

const META_WINNERS = 'the Winners Loop (ad results per recipe)'


const googleAdsEditorInput = z.object({
  outputPath: localFile('outputPath', ['csv']).describe('Absolute local path for the Google Ads Editor .csv file.'),
  overwrite: z.boolean().optional().describe('Set true only when the user wants to replace the existing file.'),
  campaigns: z.array(z.object({
    name: z.string().min(1).describe('Name of the Search campaign. Editor can match an existing campaign by name.'),
    dailyBudget: z.number().finite().positive().describe('Daily budget in the Google Ads account currency.'),
    bidStrategy: z.enum([
      'Manual CPC', 'Maximize clicks', 'Maximize conversions', 'Maximize conversion value',
      'Target CPA', 'Target ROAS', 'Target impression share',
    ]),
    targetCpa: z.number().finite().positive().optional().describe('Target cost per action in the account currency, if applicable.'),
    targetRoasPercent: z.number().finite().positive().optional().describe('Target return on ad spend as a percent, e.g. 300 for 300%.'),
    maximumCpcBidLimit: z.number().finite().positive().optional().describe('Campaign maximum CPC bid limit, if applicable.'),
    negativeKeywords: z.array(z.string().min(1)).optional().describe('Campaign-level negative keywords as plain text, without a leading minus.'),
    adGroups: z.array(z.object({
      name: z.string().min(1),
      maxCpc: z.number().finite().positive().optional().describe('Default maximum cost per click in the account currency.'),
      keywords: z.array(z.object({
        text: z.string().min(1).describe('Plain keyword text. Set matchType separately.'),
        matchType: z.enum(['Broad', 'Phrase', 'Exact', 'Negative', 'Negative Broad', 'Negative Phrase', 'Negative Exact']),
        maxCpc: z.number().finite().positive().optional().describe('Maximum cost per click for a positive keyword.'),
      }).strict()).optional(),
      ads: z.array(z.object({
        headlines: z.array(z.string().min(1)).min(3).max(15).describe('3–15 headlines, up to 30 characters each. Double-width characters count as two.'),
        descriptions: z.array(z.string().min(1)).min(2).max(4).describe('2–4 descriptions, up to 90 characters each. Double-width characters count as two.'),
        path1: z.string().min(1).optional().describe('First display URL segment, up to 15 characters. Double-width characters count as two.'),
        path2: z.string().min(1).optional().describe('Second display URL segment, up to 15 characters. Double-width characters count as two.'),
        finalUrl: z.string().url().describe('An HTTP(S) landing page URL written as text in the CSV.'),
      }).strict()).optional().describe('Responsive search ads.'),
    }).strict()).optional(),
  }).strict()).min(1),
}).strict()


export const exportGoogleAdsEditorCsv: Operation<z.infer<typeof googleAdsEditorInput>> = {
  id: 'slates_export_google_ads_editor_csv',
  description: 'Write a local Google Ads Editor CSV for Search campaigns, daily budgets, bids, ad groups, keywords and responsive search ads. Every row carries Paused. Google Ads Editor handles negative keywords as exclusions under the paused campaign or ad group. The user signs into Editor, imports the file, reviews and presses Post themselves. Slates never reads or changes the account. Check headers on import, including the responsive search ad layout and daily budget. Set asset pinning and shared budgets in Editor if needed. The result includes row counts and exact import steps. Use a destination the user approves and only replace an existing file at their request. No credits used.',
  billable: false,
  input: googleAdsEditorInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('google-ads-editor-export', 'Google Ads Editor CSV export')
    const r = await desktop.post<{ outputPath: string; rowCounts: Record<string, number>; editorSteps: string[] }>(
      '/agent/google-ads-editor/export', input,
    )
    return ok(r, [`Exported a paused Google Ads Editor CSV to ${r.outputPath}.`, ...r.editorSteps].join('\n'))
  },
}


export const getMyAdResults: Operation<{ projectId?: string }> = {
  id: 'slates_get_my_ad_results',
  description:
    "How the person's own ads did: what each exported ad recipe earned in their ad account over the last pulled range, as the account reports it: spend, purchases, ROAS, the person's winner or loser mark, the losers, and the project's split tests (splitTests: each local id for slates_evaluate_split_test_winner, campaign, status and stored winner). Never remake a recipe listed in losers. Read this before planning more variants of an ad. Free. Requires meta-winners; update Slates on capability refusal.",
  input: z.object({ projectId: z.string().uuid().optional().describe('One project; absent: every project.') }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('meta-winners', META_WINNERS)
    return ok(await ctx.desktop().get('/agent/meta/winners', { projectId: input.projectId }))
  },
}


export const setRecipeVerdict: Operation<{ recipeId: string; projectId?: string | null; verdict: 'winner' | 'loser' | null; note?: string }> = {
  id: 'slates_set_recipe_verdict',
  description:
    "Mark an ad recipe a winner or a loser (null clears the mark), as the person decided from its results. A loser is never remade; More like this starts from a winner. Free. Requires meta-winners; update Slates on capability refusal.",
  input: z.object({
    recipeId: z.string().min(1).describe('The recipe ID from slates_get_my_ad_results or an export.'),
    projectId: z.string().uuid().nullable().optional(),
    verdict: z.enum(['winner', 'loser']).nullable(),
    note: z.string().max(2000).optional(),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('meta-winners', META_WINNERS)
    return ok(await ctx.desktop().post('/agent/meta/verdict', input))
  },
}


export const moreLikeThis: Operation<{ exportRef: string; openHookSlot?: boolean; extraHookCount?: number }> = {
  id: 'slates_more_like_this',
  description:
    "Start a new cut from a winning export: its hook becomes a slot holding the winning hook plus open ones, and the answer quotes what finishing the variants would cost. Nothing is generated; show the person the quote before filling an open hook. Free. Requires meta-winners; update Slates on capability refusal.",
  input: z.object({
    exportRef: z.string().min(1).describe('The export reference from slates_get_my_ad_results (exportRef).'),
    openHookSlot: z.boolean().optional().describe('Default true: the hook becomes a slot.'),
    extraHookCount: z.number().int().min(1).optional().describe('Open hook alternatives to add; the app caps it.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('meta-winners', META_WINNERS)
    return ok(await ctx.desktop().post('/agent/meta/more-like-this', input))
  },
}


const SPLIT_TEST_INPUT = z.object({
  projectId: z.string().uuid(),
  accountId: z.string().min(1).describe('The ad account id.'),
  campaignName: z.string().min(1),
  dailyBudgetMinor: z.number().int().positive().describe("The ad set's daily budget in the currency's minor units (cents)."),
  currency: z.string().min(3).max(3),
  exportRefs: z.array(z.string().min(1)).min(2).describe('The exported variants, one paused ad each.'),
  country: z.string().length(2).describe('Two-letter audience country.'),
  specialAdCategories: z.array(z.string()).nullable().describe('[] when none apply; the plan refuses null.'),
  pageId: z.string().min(1),
  destinationUrl: z.string().url(),
  headline: z.string().optional(),
  primaryText: z.string().optional(),
  cta: z.string().optional(),
  thresholdSpend: z.number().nonnegative().nullable().optional(),
  thresholdImpressions: z.number().int().nonnegative().nullable().optional(),
}).strict()


export const planSplitTest: Operation<z.infer<typeof SPLIT_TEST_INPUT>> = {
  id: 'slates_plan_split_test',
  description:
    "Plan a split test of exported variants: one campaign, one ad set and one paused ad per variant, checked against the spend caps, with every problem named. Creates nothing; the person creates the paused test from New split test… in Meta Ads. Free. Requires meta-winners; update Slates on capability refusal.",
  input: SPLIT_TEST_INPUT,
  async run(input, ctx) {
    await ctx.desktop().requireCapability('meta-winners', META_WINNERS)
    return ok(await ctx.desktop().post('/agent/meta/split-test/plan', input))
  },
}


export const evaluateSplitTestWinner: Operation<{ testId: string; thresholds?: { minSpend?: number | null; minImpressions?: number | null } }> = {
  id: 'slates_evaluate_split_test_winner',
  description:
    "Call a split test's winner from the ad account's report for that test's own ads only (read now, from the day the test was made): no call until every variant has results and passes the spend and impression thresholds; it compares ROAS (else cost per purchase, else click rate) and labels every figure as the ad account reports it. A tie or no call clears an older stored winner. Free. Requires meta-winners; update Slates on capability refusal.",
  input: z.object({
    testId: z.string().min(1).describe('The local split test id, from splitTests in slates_get_my_ad_results.'),
    thresholds: z.object({
      minSpend: z.number().nonnegative().nullable().optional(),
      minImpressions: z.number().int().nonnegative().nullable().optional(),
    }).strict().optional().describe("Absent: the test's own thresholds."),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('meta-winners', META_WINNERS)
    return ok(await ctx.desktop().post('/agent/meta/split-test/winner', input))
  },
}


const VISUAL_QA = 'Visual QA'


export const visualQaSample: Operation<{ projectId?: string; timelineId?: string; runId?: string; maxRounds?: number; budget?: number }> = {
  id: 'slates_visual_qa_sample',
  description:
    "Visual QA, step one of a round: stills of the cut's overlay beats, transition middles and cuts, returned inline so you see every frame, with what this machine measured in them (clipped or crowded text, contrast, hold times, gaps), the rubric and the critique prompt. Score every still against the rubric, then answer with slates_visual_qa_record_round. Pass runId to take the next round's stills after your fixes. Free: the looking is yours. Requires visual-qa; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's timeline."),
    runId: z.string().min(1).optional().describe('Continue this run with its next round; absent starts a run.'),
    maxRounds: z.number().int().positive().optional().describe("Rounds a new run takes; the app's default and limits apply."),
    // 24 is the desktop's MAX_VISUAL_QA_SAMPLES (slate src/shared/visualQa.ts), which the route enforces too.
    budget: z.number().int().positive().max(24).optional().describe("The most stills a round takes, up to 24; the app's default applies."),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('visual-qa', VISUAL_QA)
    const r = await ctx.desktop().post<{ stills?: Array<{ sampleId: string; data: string; mimeType: string }>; samples?: Array<{ id: string; sec: number }> } & Record<string, unknown>>(
      '/agent/timeline/visual-qa/sample', input)
    const stills = r.stills ?? []
    const { stills: _inline, ...data } = r
    const when = new Map((r.samples ?? []).map((s) => [s.id, s.sec]))
    const check = await speechOf(ctx.desktop(), input), speech = describeSpeech(check)
    const joins = await joinPictures(ctx.desktop(), check, 1, JOINS_SENT_ALONG)
    return {
      text: `${speech ? `${speech}\n\n` : ''}${JSON.stringify(data)}\n\nStills, in order: ${stills.map((s) => `${s.sampleId} (${when.get(s.sampleId) ?? '?'}s)`).join(', ') || 'none could be read'}.${joins.text && ` ${joins.text}`}`,
      images: [...stills.map((s) => ({ data: s.data, mimeType: s.mimeType })), ...joins.images],
      data,
    }
  },
}


const VQA_DIMENSION = z.enum(['alignment', 'legibility', 'hierarchy', 'pacing', 'transitions', 'motion', 'restraint'])


export const visualQaRecordRound: Operation<{
  runId: string
  scores: Partial<Record<z.infer<typeof VQA_DIMENSION>, number>>
  findings: Array<{
    sampleId: string; dimension: z.infer<typeof VQA_DIMENSION>; severity: 'blocker' | 'should-fix' | 'polish'; diagnosis: string; exactFix: string
    region?: { x: number; y: number; w: number; h: number } | null; span?: { startSec: number; endSec: number } | null; targetClipId?: string; targetTransitionId?: string
    findingId?: string
  }>
  summary?: string
  promoteToReview?: boolean
}> = {
  id: 'slates_visual_qa_record_round',
  description:
    "Visual QA, step two: record your scores (0-10 per rubric dimension) and findings for the round slates_visual_qa_sample handed you, each finding on its still with what is wrong and the exact fix. A measured finding stays unless your finding restates it (findingId) at the same or a higher severity. Answers pass or iterate, the score change and what stays open; after fixing, sample the next round with the same runId. A round is recorded once: on the final round pass promoteToReview: true, which turns what stays open into Review notes for the person only if the round does not pass. Free. Requires visual-qa; update Slates on capability refusal.",
  input: z.object({
    runId: z.string().min(1).describe('From slates_visual_qa_sample.'),
    scores: z.record(VQA_DIMENSION, z.number().min(0).max(10)).describe('Every rubric dimension, 0-10.'),
    findings: z.array(z.object({
      sampleId: z.string().min(1).describe('The still it was seen in.'),
      dimension: VQA_DIMENSION,
      severity: z.enum(['blocker', 'should-fix', 'polish']),
      diagnosis: z.string().min(1).describe('What is wrong, in that frame.'),
      exactFix: z.string().min(1).describe('The change that fixes it: what to set, to what.'),
      region: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).strict().nullable().optional().describe('Where in the frame, as fractions 0-1.'),
      span: z.object({ startSec: z.number(), endSec: z.number() }).strict().nullable().optional(),
      targetClipId: z.string().optional(),
      targetTransitionId: z.string().optional(),
      findingId: z.string().optional().describe("The measured finding's id this one restates; it replaces it only at the same or a higher severity."),
    }).strict()),
    summary: z.string().optional(),
    promoteToReview: z.boolean().optional(),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('visual-qa', VISUAL_QA)
    return ok(await ctx.desktop().post('/agent/timeline/visual-qa/round', input))
  },
}


export const listVisualQaRuns: Operation<{ projectId?: string; timelineId?: string; runId?: string }> = {
  id: 'slates_list_visual_qa_runs',
  description:
    "A timeline's Visual QA runs, newest first: status, rounds, round one's score against the last and the gain; runId reads one run in full. Free. Requires visual-qa; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional(),
    runId: z.string().min(1).optional(),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('visual-qa', VISUAL_QA)
    return ok(await ctx.desktop().get('/agent/timeline/visual-qa/runs', input))
  },
}


const V2V = 'stacked video edits'

const V2V_KIND = z.enum(['swap-person', 'change-angle', 'change-location', 'move-camera', 'relight', 'video-brush'])

const V2V_RECIPE = {
  model: z.string().min(1).optional().describe("The edit model; absent: the app's default."),
  prompt: z.string().optional(),
  params: z.record(z.unknown()).optional().describe('The kind\'s settings: subjectAssetId, locationAssetId, preset, directionDeg, colorTemp, diffusion, brushMode, videoResolution. Asset ids or badge codes.'),
  referenceAssetIds: z.array(z.string().min(1)).optional().describe('Asset ids or badge codes.'),
  startFrame: z.number().int().nonnegative().optional().describe('Timeline frame where the edited moment starts.'),
  endFrame: z.number().int().positive().optional().describe('Timeline frame where it ends (exclusive).'),
}


/** A pass's asset references (UUIDs or badge codes) resolved against the project at call time. */
async function resolvePassAssets<T extends { params?: Record<string, unknown>; referenceAssetIds?: string[] }>(ctx: OperationContext, projectId: string, input: T): Promise<T> {
  const params = input.params ?? {}
  const named = ['subjectAssetId', 'locationAssetId'].filter((k) => typeof params[k] === 'string') as Array<'subjectAssetId' | 'locationAssetId'>
  const refs = [...named.map((k) => params[k] as string), ...(input.referenceAssetIds ?? [])]
  if (!refs.length) return input
  const resolved = await resolveAssetRefs(ctx, projectId, refs)
  const id = (ref: string): string => resolved.id(ref)
  return {
    ...input,
    ...(input.params ? { params: { ...params, ...Object.fromEntries(named.map((k) => [k, id(params[k] as string)])) } } : {}),
    ...(input.referenceAssetIds ? { referenceAssetIds: input.referenceAssetIds.map(id) } : {}),
  }
}


export const listV2vPasses: Operation<{ projectId: string; timelineId: string; clipId?: string }> = {
  id: 'slates_list_v2v_passes',
  description:
    "The stacked video edits on a timeline (or one clip), bottom first: each pass's kind, moment, settings, recipe ID, status, output and estimated credits. Free. Requires v2v-edits; update Slates on capability refusal.",
  input: z.object({ projectId: z.string().uuid(), timelineId: z.string().min(1), clipId: z.string().min(1).optional() }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('v2v-edits', V2V)
    return ok(await ctx.desktop().get('/agent/timeline/v2v', input))
  },
}


export const editV2vPass: Operation<{
  projectId: string; action: 'create' | 'update' | 'delete' | 'reorder'
  input?: { timelineId: string; clipId: string; kind: z.infer<typeof V2V_KIND>; label?: string; model?: string; prompt?: string; params?: Record<string, unknown>; referenceAssetIds?: string[]; startFrame?: number; endFrame?: number }
  passId?: string
  patch?: { label?: string; enabled?: boolean; orderIndex?: number; model?: string; prompt?: string; params?: Record<string, unknown>; referenceAssetIds?: string[]; startFrame?: number; endFrame?: number }
  timelineId?: string; clipId?: string; orderedIds?: string[]
}> = {
  id: 'slates_edit_v2v_pass',
  description:
    "Add a video edit to part of a clip on the timeline (Video edits on screen), stacked and reversible: swap the person, change the angle or place, move the camera, relight, or a brushed area. For a new clip in Media, use slates_edit_video. It also changes, removes and reorders the edits there. Each pass edits the output of the one under it. Saving a pass generates nothing; quote with slates_quote_v2v_passes, then run. Free. Requires v2v-edits; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid(),
    action: z.enum(['create', 'update', 'delete', 'reorder']),
    input: z.object({ timelineId: z.string().min(1), clipId: z.string().min(1), kind: V2V_KIND, label: z.string().optional(), ...V2V_RECIPE }).strict().optional().describe('create: the new pass.'),
    passId: z.string().min(1).optional().describe('update and delete.'),
    patch: z.object({ label: z.string().optional(), enabled: z.boolean().optional(), orderIndex: z.number().int().nonnegative().optional(), ...V2V_RECIPE }).strict().optional().describe('update: the fields to change.'),
    timelineId: z.string().min(1).optional().describe('reorder.'),
    clipId: z.string().min(1).optional().describe('reorder.'),
    orderedIds: z.array(z.string().min(1)).optional().describe('reorder: every pass on the clip, bottom first.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('v2v-edits', V2V)
    const body = {
      ...input,
      ...(input.input ? { input: await resolvePassAssets(ctx, input.projectId, input.input) } : {}),
      ...(input.patch ? { patch: await resolvePassAssets(ctx, input.projectId, input.patch) } : {}),
    }
    return ok(await ctx.desktop().post('/agent/timeline/v2v/pass', body))
  },
}


export const quoteV2vPasses: Operation<{ projectId: string; passIds: string[] }> = {
  id: 'slates_quote_v2v_passes',
  description:
    "Price stacked video edits before running them: per pass the billed seconds, credits, warnings or what blocks it, its recipe ID, and the total. Show the person the total; slates_run_v2v_passes takes it as maxCredits and quoteFingerprint as the quote it runs. Free. Requires v2v-edits; update Slates on capability refusal.",
  input: z.object({ projectId: z.string().uuid(), passIds: z.array(z.string().min(1)).min(1) }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('v2v-edits', V2V)
    return ok(await ctx.desktop().post('/agent/timeline/v2v/quote', input))
  },
}


export const runV2vPasses: Operation<{ projectId: string; timelineId: string; passIds: string[]; maxCredits: number; quoteFingerprint: string; requestId?: string; maxParallel?: number }> = {
  id: 'slates_run_v2v_passes',
  billable: true,
  description:
    "Run stacked video edits that slates_quote_v2v_passes priced and the person approved: each pass edits the output of the one under it, independent passes in parallel. maxCredits is the approved total and quoteFingerprint the quote's own; a run that would cost more, or whose passes changed since the quote, is refused before anything runs. Pass a requestId of your own: a retry with the same one returns the first run's result and spends nothing again. The answer's cost_credits is what the run charged. Spends credits. Requires v2v-edits; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid(),
    timelineId: z.string().min(1).describe("The passes' timeline; every pass must be on it."),
    passIds: z.array(z.string().min(1)).min(1),
    maxCredits: z.number().int().nonnegative().describe("The quote's total the person approved."),
    quoteFingerprint: z.string().min(1).describe('quoteFingerprint from slates_quote_v2v_passes for these passes.'),
    requestId: z.string().min(1).max(200).optional().describe('Your idempotency key for this run; reuse it only to retry the same run.'),
    maxParallel: z.number().int().positive().optional(),
  }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('v2v-edits', V2V)
    // Every selected pass must be on the named timeline: the model guides checked are those of exactly the passes run.
    const { passes } = await desktop.get<{ passes: Array<{ id: string; model: string }> }>('/agent/timeline/v2v', { projectId: input.projectId, timelineId: input.timelineId })
    const byId = new Map(passes.map((p) => [p.id, p]))
    const missing = input.passIds.filter((id) => !byId.has(id))
    if (missing.length) throw new Error(`These passes are not on timeline ${input.timelineId}: ${missing.join(', ')}. Run passes of one timeline at a time.`)
    for (const model of new Set(input.passIds.map((id) => byId.get(id)!.model))) requireGuideRead(ctx, model)
    const { approvedCredits: atMost = input.maxCredits } = approvedSpend(ctx)
    const requestId = input.requestId ?? randomUUID()
    return ok(await desktop.post('/agent/timeline/v2v/run', { ...input, requestId, maxCredits: Math.min(input.maxCredits, atMost) }).catch((error: unknown) => {
      if (error instanceof DesktopTimeoutError) {
        error.message = `These edits may still be running and are already paid for, not failed. In a few minutes call slates_run_v2v_passes again with the same arguments and requestId=${requestId}: it answers with this run's result and never pays twice. An edit back at draft was not sent: quote it again to run it.`
      }
      throw error
    }))
  },
}


export const v2vPassesToVariants: Operation<{ projectId: string; timelineId: string; passIds: string[]; slotName?: string }> = {
  id: 'slates_v2v_passes_to_variants',
  description:
    "Send finished video edits of one clip's moment to the variant grid: a slot on the timeline with one alternative per pass, each keeping its recipe ID, so they export as ad variants. Free. Requires v2v-edits; update Slates on capability refusal.",
  input: z.object({ projectId: z.string().uuid(), timelineId: z.string().min(1), passIds: z.array(z.string().min(1)).min(1), slotName: z.string().min(1).optional() }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('v2v-edits', V2V)
    return ok(await ctx.desktop().post('/agent/timeline/v2v/to-variants', input))
  },
}


export const getDiagnosticsStatus: Operation<Record<string, never>> = {
  id: 'slates_get_diagnostics_status',
  description:
    "Whether this Slates shares crash and error reports and what it last caught, each marked captured locally / queued: delivery is never confirmed, so tell the person a bug was captured and queued, not that it arrived. Reads only. Free. Requires diagnostics; update Slates on capability refusal.",
  input: z.object({}).strict(),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('diagnostics', 'the diagnostics status')
    return ok(await ctx.desktop().get('/agent/diagnostics/status'))
  },
}


export const findWinningAds: Operation<{
  query?: string; niche?: string; platform?: 'all' | 'meta' | 'google'; minRunDays?: number; format?: 'all' | 'video' | 'image'
  activeOnly?: boolean; hasBreakdown?: boolean; sort?: 'run_length' | 'variations' | 'recent'; limit?: number; offset?: number
}> = {
  id: 'slates_find_winning_ads',
  description:
    "Search proven ads: the ads that ran longest, by niche, platform, format and words in the advertiser, headline, body or button, each with how long it ran, its variations and its link. The answer says where the list came from and how fresh it is. Break one down into shots with slates_break_down_reference (its adId). Free. Requires winning-ads; update Slates on capability refusal.",
  input: z.object({
    query: z.string().optional(),
    niche: z.string().optional().describe('A niche id from slates_list_winning_ad_niches.'),
    platform: z.enum(['all', 'meta', 'google']).optional(),
    minRunDays: z.number().int().nonnegative().optional(),
    format: z.enum(['all', 'video', 'image']).optional(),
    activeOnly: z.boolean().optional(),
    hasBreakdown: z.boolean().optional(),
    sort: z.enum(['run_length', 'variations', 'recent']).optional(),
    limit: z.number().int().positive().optional().describe("The app caps it."),
    offset: z.number().int().nonnegative().optional(),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('winning-ads', WINNING_ADS)
    return ok(await ctx.desktop().get('/agent/reference/winning-ads', input))
  },
}


export const listWinningAdNiches: Operation<Record<string, never>> = {
  id: 'slates_list_winning_ad_niches',
  description: 'The winning-ads niches and how many ads each holds, for slates_find_winning_ads. Free. Requires winning-ads; update Slates on capability refusal.',
  input: z.object({}).strict(),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('winning-ads', WINNING_ADS)
    return ok(await ctx.desktop().get('/agent/reference/winning-ads/niches'))
  },
}

interface ListedTimeline {
  id: string; name: string; width: number; height: number; frameRate: number
  tracks: TracksWithClips; delivery?: unknown; taxonomy?: unknown
}

/** The timeline the window shows, when the desktop can say. */
async function openTimelineId(desktop: SlatesDesktopClient): Promise<string | undefined> {
  if (!(await desktop.hasCapability('selection'))) return undefined
  return desktop.get<{ timeline?: TimelinePlace | null }>('/agent/selection').then((r) => r.timeline?.timelineId, () => undefined)
}


export const listTimelines: Operation<{ projectId: string }> = {
  id: 'slates_list_timelines', description: "List the independent named cuts in a project (not a slot's alternative timelines: slates_get_variants names those). Each has its id, name, size, frame rate, length and clip count, its delivery and naming when set, and onScreen for the one open in the window; slates_get_timeline has the clips. Use the selected timelineId for edits, builds and exports.",
  input: z.object({ projectId: z.string().uuid() }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('named-cuts', 'named cuts')
    const [{ timelines }, open] = await Promise.all([
      ctx.desktop().get<{ timelines: ListedTimeline[] }>('/agent/timelines', input),
      openTimelineId(ctx.desktop()),
    ])
    return ok({
      timelines: timelines.map(({ id, name, width, height, frameRate, tracks, delivery, taxonomy }) => ({
        id, name, width, height, frameRate, durationSec: Math.round((timelineFrames(tracks) / frameRate) * 100) / 100,
        clips: tracks.reduce((sum, track) => sum + track.clips.length, 0),
        ...(id === open ? { onScreen: true } : {}), ...(delivery ? { delivery } : {}), ...(taxonomy ? { taxonomy } : {}),
      })),
    })
  },
}

export const saveTimeline: Operation<{ projectId: string; timelineId?: string; copyFrom?: string; name: string } & CutOptions> = {
  id: 'slates_save_timeline', description: 'Make a new timeline (a named cut), copy a whole one, or rename the explicit timelineId, with optional delivery, naming taxonomy and explicit variant grid bindings. Existing cuts and the legacy default stay intact. New fields require ad-variant-export; null clears them. Read delivery ids and dimensions from slates_get_variant_grid; never infer slot roles from labels. To make another version of an ad, copy the timeline with copyFrom and change the copy; do not rebuild it clip by clip.',
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    copyFrom: z.string().min(1).optional().describe('A timeline or checkpoint id of this project: the new timeline is a full copy of it (tracks with their levels and effects, clips, keyframes, transitions, markers, size, export settings). delivery, taxonomy and gridBinding sent along replace the copy\'s. Not with timelineId.'),
    name: z.string().min(1), ...cutOptionsInput,
  }).refine((d) => !d.copyFrom || !d.timelineId, { message: 'copyFrom makes a new timeline: leave timelineId out', path: ['copyFrom'] }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('named-cuts', 'named cuts')
    if (input.delivery !== undefined || input.taxonomy !== undefined || input.gridBinding !== undefined) {
      await ctx.desktop().requireCapability('ad-variant-export', 'cut delivery, naming and grid bindings')
    }
    await requireDeliveryEncoding(ctx.desktop(), input.delivery)
    // An older desktop ignores copyFrom and makes an empty timeline.
    if (input.copyFrom) await ctx.desktop().requireCapability('timeline-copy', 'copying a whole timeline')
    return ok(withoutNulls(await ctx.desktop().post('/agent/timelines', input)))
  },
}


/** What can be picked, not what is on the timeline: the same on every read, so it is sent when asked for. */
const TIMELINE_LISTS: readonly string[] = ['transitionKinds', 'audioEffects', 'eq', 'textStyles', 'textFonts', 'captionPalette', 'safeArea', 'audioBitrates', 'speedRampRange']

/** Fields too long for every tool that takes them: their one home, sent when named. */
const FIELD_GUIDES = ['effects', 'grade'] as const

const fieldGuide = (name: (typeof FIELD_GUIDES)[number]) => agentSchema(name === 'effects' ? audioEffectList : clearable(clipGradeInput), true)


/** Only the lists asked for by name. How to write a field is ours, so it needs no app. */
async function namedLists({ lists, ...cut }: { projectId: string; timelineId?: string; lists: string[] }, ctx: OperationContext): Promise<OperationResult> {
  const guides = FIELD_GUIDES.filter((name) => lists.includes(name)), picked = lists.filter((name) => TIMELINE_LISTS.includes(name))
  const sent: Record<string, unknown> = Object.fromEntries(guides.map((name) => [name, fieldGuide(name)]))
  if (picked.length) {
    await ctx.desktop().requireCapability('timeline', 'timeline editing')
    await requireNamedCut(ctx.desktop(), cut.timelineId)
    const read = await ctx.desktop().get<Record<string, unknown>>('/agent/timeline', cut)
    for (const name of picked) sent[name] = read[name] ?? 'This version of Slates sends no such list. Update Slates.'
  }
  return ok(sent)
}


export const getTimeline: Operation<{ projectId: string; timelineId?: string; objectWipes?: boolean; lists?: boolean | string[]; joinPictures?: number }> = {
  id: 'slates_get_timeline',
  description:
    'Get (or lazily create) a named editing timeline, or the stable legacy default when timelineId is omitted, with all tracks, clips, markers, and a flat clipIndex mapping every clip back to its source asset (assetId + code + label). Frames are the unit of time; durationSec is provided. Call this before adding, reordering, or removing clips, and before exporting — it tells you the timeline id, frame rate, resolution, and current end frame. A field left out is at its default. hideLost on a clip that hides something says from when to when it was lost, so the whole picture is hidden there, naming which of several (panel.hide.also[0]). hideOff: where its keys take Hide to 0, so what it hides shows. Mend a loss, best first: a face with a subject mask as its cover (slates_mask_subject, then slates_update_clip); a plate, a sign or a screen with slates_track_motion and continues. A clip whose file has or needs a proxy carries proxy (needed with a reason, making, ready, failed; playsSlowly when the monitor measured it stuttering); notices, printed first, name the clips that may show no picture or play slowly: tell the user and offer the proxy, making one only on their yes. eqs reads every EQ on a clip, a track or the master as its bands, each with its id, and its level in dB by octave. objectWipes: true adds objectWipes: candidates, the cuts a subject crossing the frame could carry as an object wipe, best first, each with its confidence, the transition to add and the trim that puts the crossing on the cut (make the trim with slates_edit_timeline_clips in the trim’s mode: roll where the other clip has the media to give, else ripple; then slates_add_transition); and unmasked, the clips at a cut whose footage has no subject mask yet: make the mask of what moves there and ask again. lists adds what can be picked: transition kinds, title styles and fonts, safe areas; or alone, how to write a clip\'s effects or grade.',
  input: z.object({
    projectId: z.string().uuid(), timelineId: z.string().uuid().optional(),
    objectWipes: z.boolean().optional().describe('Also find object wipes: cuts a moving subject could carry, read from the subject masks the clips already have.'),
    lists: z.union([z.boolean(), z.array(z.enum([...FIELD_GUIDES, ...TIMELINE_LISTS])).min(1)], { errorMap: () => ({ message: `true, or a list of any of these: ${[...FIELD_GUIDES, ...TIMELINE_LISTS].join(', ')}` }) }).optional().describe(`What can be picked, with defaults and ranges: true adds ${TIMELINE_LISTS.join(', ')}; names send only those, without the timeline. ["effects"] or ["grade"] is how to write that field: every type or control, its range and when to use it. Ask once, before you write one or add a transition, a title or captions.`),
    joinPictures: z.number().int().min(1).optional().describe(`Also draw the sound at the speech joins, ${JOINS_ASKED_FOR} at a time, the doubtful ones first: 1 for the first, then the number the last answer names. Look at them before you call speech cut well.`),
  }).refine((d) => !Array.isArray(d.lists) || (!d.objectWipes && !d.joinPictures), { message: 'named lists come alone: ask for objectWipes or joinPictures in another call', path: ['lists'] }),
  async run(input, ctx) {
    if (Array.isArray(input.lists)) return namedLists(input as { projectId: string; timelineId?: string; lists: string[] }, ctx)
    const desktop = ctx.desktop()
    await desktop.requireCapability('timeline', 'timeline editing')
    await requireNamedCut(desktop, input.timelineId)
    if (input.objectWipes) await desktop.requireCapability('matte-transitions', 'object wipes')
    const r = await desktop.get<TimelineView & { success: boolean }>('/agent/timeline', {
      projectId: input.projectId, timelineId: input.timelineId, ...(input.objectWipes ? { objectWipes: 'true' } : {}),
    })
    const t = r.timeline ?? {}
    const clipCount =
      r.clipIndex?.length ??
      (t.tracks ?? []).reduce((n, tr) => n + (tr.clips?.length ?? 0), 0)
    const durationSec = t.durationSec ?? r.durationSec
    const dims = t.width && t.height ? `${t.width}x${t.height}` : '?'
    const notices = (r as { notices?: string[] }).notices ?? []
    // A null says a field is at its default, and more than half of an answer was nulls.
    const view: Record<string, unknown> = withoutNulls(Object.fromEntries(Object.entries(r).filter(([key]) => input.lists || !TIMELINE_LISTS.includes(key))))
    if (!input.lists) view.listsLeftOut = `${TIMELINE_LISTS.join(', ')}: pass lists: true to read them.`
    const check = await speechOf(desktop, input), speech = describeSpeech(check)
    const joins = input.joinPictures ? await joinPictures(desktop, check, input.joinPictures, JOINS_ASKED_FOR) : null
    const read = ok(
      view,
      (notices.length ? `Notices:\n${notices.map((n) => `- ${n}`).join('\n')}\n\n` : '') +
        `Timeline for project ${input.projectId}: ${clipCount} clip(s) on ${t.tracks?.length ?? '?'} track(s), ` +
        `${durationSec ?? '?'}s at ${t.frameRate ? frameRateName(t.frameRate) : '?'} fps, ${dims}.\n\n` +
        (speech ? `${speech}\n\n` : '') +
        (joins ? `${joins.text}\n\n` : '') +
        JSON.stringify(view)
    )
    return joins ? { ...read, images: joins.images } : read
  },
}


// ── The recorder (slate's routes-recorder.ts and src/shared/recorder.ts, lockstep check 12) ─

const RECORDER = 'the recorder'

interface RecorderAnswer {
  phase: 'off' | 'waiting' | 'starting' | 'counting' | 'recording' | 'paused' | 'saving'
  seconds: number
  recording: string[]
  /** While it waits for the person: what it is filled in with. */
  ready?: string[]
  saved?: { clips: { assetId?: string }[]; clipIds: string[]; note?: string }
  error?: string
  next?: string
  startFrame?: number
  playsTimeline?: boolean
}

interface RecordFrom { id: string; name: string }

interface RecorderSources { screens?: RecordFrom[]; cameras?: RecordFrom[]; microphones?: RecordFrom[]; computerSound?: string; blocked?: string }

/** Director reads only the text, so the ids a start needs are in it. */
const describeSources = (s: RecorderSources): string => {
  const list = (what: string, from: RecordFrom[] = []): string => `${what}: ${from.map((d) => `${d.name} (${d.id})`).join(', ') || 'none'}.`
  return [list('Screens and windows', s.screens), list('Cameras', s.cameras), list('Microphones', s.microphones), s.computerSound && `Computer sound: ${s.computerSound}.`, s.blocked].filter(Boolean).join(' ')
}

const RECORDED_WORDS: Record<string, string> = { mic: 'microphone', computer: 'computer sound' }

/** `asked`: what this start asked for. An older app does not say what its waiting recorder is filled in with. */
const describeRecorder = (r: RecorderAnswer, asked: string[] = []): string => {
  const at = `${Math.round(r.seconds)} s`, what = (r.phase === 'waiting' ? r.ready ?? asked : r.recording ?? []).map((kind) => RECORDED_WORDS[kind] ?? kind).join(', ')
  const now = r.phase === 'waiting' ? `NOT recording yet: the recorder is open${what ? `, ready to record ${what},` : ''} and waits for the person to press Start recording.`
    : r.phase === 'starting' || r.phase === 'counting' ? `Starting: ${what}.`
    : r.phase === 'recording' ? `Recording ${what}, ${at} so far.`
    : r.phase === 'paused' ? `Paused at ${at} (${what}).`
    : r.phase === 'saving' ? 'Saving the recording: read slates_get_recorder again until it is off.'
    : 'Not recording.'
  const { saved } = r, n = saved?.clipIds.length ?? 0, files = saved?.clips.flatMap((c) => c.assetId ?? []).join(', ')
  // Saved comes first: an app from before also calls a take it saved failed when a device dropped out of it.
  const last = r.phase !== 'off' ? (r.error ? ` ${r.error.replace(/\.?$/, '.')}` : '') : saved ? ` The last one is saved${n ? `, ${n} ${n === 1 ? 'clip' : 'clips'} on the timeline: ${saved.clipIds.join(', ')}` : ` in Media, not on the timeline${files ? `: ${files}` : ''}`}.${saved.note ? ` ${saved.note}` : ''}`
    : r.error ? ` ${r.error.replace(/\.?$/, '.')}` : ''
  const frame = r.startFrame === undefined ? 'the playhead' : `frame ${r.startFrame}`
  const plays = r.phase === 'off' || r.playsTimeline === undefined ? '' : r.playsTimeline ? ` The timeline plays from ${frame}.`
    : r.phase === 'recording' || r.phase === 'paused' ? ' The timeline is not playing.' : ` The timeline has nothing after ${frame}, so nothing plays.`
  return `${now}${plays}${last}${r.next ? ` ${r.next}` : ''}`
}


export const getRecorder: Operation<{ sources?: boolean }> = {
  id: 'slates_get_recorder',
  billable: false,
  description:
    "See whether Slates is recording the screen, camera, microphone or computer sound, for how long, what it is ready to record while it waits for the person (ready), and what the last recording became (saved, with its clips). sources: true also lists what can be recorded: screens and windows, cameras and microphones with their ids, whether computer sound can be had, and blocked, what the computer has turned off, such as a Mac's screen permission. Requires recorder; update Slates on capability refusal.",
  input: z.object({ sources: z.boolean().optional().describe('true: also what there is to record. Ask before slates_start_recording.') }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('recorder', RECORDER)
    const status = await desktop.get<RecorderAnswer>('/agent/recorder/status')
    const sources = input.sources ? await desktop.get<RecorderSources>('/agent/recorder/sources') : undefined
    return ok({ ...status, ...(sources ? { sources } : {}) }, `${describeRecorder(status)}${sources ? ` ${describeSources(sources)}` : ''}`)
  },
}


export const startRecording: Operation<{
  projectId: string; screen?: string; camera?: boolean | string; microphone?: boolean | string; computerSound?: boolean
  playTimeline?: boolean; hideSlates?: boolean; startFrame?: number
}> = {
  id: 'slates_start_recording',
  billable: false,
  description:
    "Record the person's screen, a window, their camera, microphone and computer sound together; each lands on the timeline as its own clip, linked and in sync. Only when the person asked to record, and only the kinds they asked for: it captures them and what is on their screen. Name at least one. The first time in a session each kind is asked for, Slates opens the recorder filled in and answers phase waiting: nothing records until the person presses Start recording, so tell them to. After that it counts down 3 seconds and starts, at the timeline's frame rate. If the recorder already waits for the person, records or saves, it says so and starts nothing. For a voiceover, microphone with playTimeline and no screen plays the timeline as they speak; they should wear headphones. Stop it with slates_control_recording. Free and local. Requires recorder; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid().describe('Slates shows this project, and the clips go on its timeline.'),
    screen: z.string().regex(/^(screen|window):/).optional().describe('A screen or window id from slates_get_recorder with sources: true.'),
    camera: z.union([z.boolean(), z.string().min(1)]).optional().describe("true for the computer's own default, or a camera's id."),
    microphone: z.union([z.boolean(), z.string().min(1)]).optional().describe("true for the computer's own default, or a microphone's id."),
    computerSound: z.boolean().optional().describe('What the computer plays.'),
    playTimeline: z.boolean().optional().describe('Plays the timeline from startFrame while it records, for a voiceover. Never with screen.'),
    hideSlates: z.boolean().optional().describe("Slates' own window is left out of a recorded screen by default. false shows it, for a film of Slates itself; the first time, that waits for the person's Start."),
    startFrame: z.number().int().min(0).optional().describe('The timeline frame the clips start at; the playhead when left out.'),
  }).strict().refine((d) => !!(d.screen || d.camera || d.microphone || d.computerSound), { message: 'Choose at least one of screen, camera, microphone and computerSound' })
    .refine((d) => !(d.screen && d.playTimeline), { message: 'The timeline cannot play while a screen is recorded. Leave screen out to speak over the cut, or playTimeline out to record the screen' }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('recorder', RECORDER)
    const r = await desktop.post<RecorderAnswer>('/agent/recorder/start', input)
    const asked = [input.screen && 'screen', input.camera && 'camera', input.microphone && 'mic', input.computerSound && 'computer'].filter((kind) => typeof kind === 'string')
    return ok(r, describeRecorder(r, asked))
  },
}


export const controlRecording: Operation<{ action: 'pause' | 'resume' | 'stop' }> = {
  id: 'slates_control_recording',
  billable: false,
  description:
    "Pause, resume or stop the recording under way. A pause is cut out of the clips. stop saves it to Media and the timeline; a long one is still saving when this answers, so read slates_get_recorder until it is off, then saved names the clips; stopped during the countdown, nothing was recorded. To throw the recording away, use slates_delete_recording. Requires recorder; update Slates on capability refusal.",
  input: z.object({ action: z.enum(['pause', 'resume', 'stop']) }).strict(),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('recorder', RECORDER)
    const r = input.action === 'stop' ? await desktop.post<RecorderAnswer>('/agent/recorder/stop', {})
      : await desktop.post<RecorderAnswer>('/agent/recorder/pause', { paused: input.action === 'pause' })
    return ok(r, describeRecorder(r))
  },
}


export const deleteRecording: Operation<Record<string, never>> = {
  id: 'slates_delete_recording',
  billable: false,
  description:
    "Stop the recording under way and throw it away: nothing is saved, and it cannot be brought back. When this answers it is gone, so another can start. Only when the person says to discard it. To keep it, use slates_control_recording with stop. Requires recorder; update Slates on capability refusal.",
  input: z.object({}).strict(),
  async run(_input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('recorder', RECORDER)
    const r = await desktop.post<RecorderAnswer>('/agent/recorder/stop', { discard: true })
    return ok(r, r.phase === 'off' ? 'Thrown away: nothing was saved. Not recording.' : describeRecorder(r))
  },
}


export const importTimeline: Operation<{ projectId: string; path: string; sequence?: string }> = {
  id: 'slates_import_timeline',
  billable: false,
  description:
    "Open an edit made in Premiere, DaVinci Resolve or Final Cut 7 as a new timeline in this project, from an XML (Final Cut 7 XML, the kind Premiere and Resolve export). Nothing that is already here changes. It uses the media where the file says it is; clips whose file is not there come in as missing, and slates_find_missing_files reconnects them. shows lists what was hidden there and is in the open here: tell the person first. toCheck lists what is on the timeline but not as it was, and notCarried what was left out: tell the person both. It keeps its own frame rate where Slates has it: use the frameRate returned; toCheck says when it differs. Free. Requires timeline-import; update Slates on capability refusal.",
  input: z.object({
    projectId: z.string().uuid(),
    path: localFile('path', ['xml']).describe('Absolute path of the .xml file.'),
    sequence: z.string().min(1).optional().describe('Which timeline, by name, when the file holds more than one.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('timeline-import', "opening another editor's timeline")
    return ok(await ctx.desktop().post('/agent/timeline/import', input))
  },
}


export const findMissingFiles: Operation<{ projectId?: string; timelineId?: string; foundAt?: string; missing?: string; apply?: boolean }> = {
  id: 'slates_find_missing_files',
  billable: false,
  description:
    "List the project's missing files. Give foundAt (a folder or one file's new place) to preview found, notFound and otherProjects (how many other projects also reconnect). Finding one file finds others that moved with it. Show the preview first. Only apply: true reconnects clips across all those projects and clears Undo on affected timelines. Free. Requires find-missing.",
  input: z.object({
    projectId: z.string().uuid().optional().describe('This or timelineId.'),
    timelineId: z.string().uuid().optional().describe('Any timeline of the project.'),
    foundAt: absolutePath('foundAt').optional().describe("A folder to look in, or the missing file's new place."),
    missing: z.string().min(1).optional().describe('One missing file, by the path it had, when foundAt is a file. Needs foundAt.'),
    apply: z.boolean().optional().describe('true reconnects what was found. Needs foundAt.'),
  }).strict().refine((d) => !!(d.projectId || d.timelineId), { message: 'Pass projectId or timelineId' })
    .refine((d) => d.foundAt !== undefined || (d.missing === undefined && d.apply === undefined), { message: "Give foundAt: the file's new place, or a folder to look in" }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('find-missing', 'finding moved files')
    return ok(await ctx.desktop().post('/agent/timeline/find-missing', input))
  },
}


export const exportTimelineXml: Operation<{
  projectId?: string
  timelineId?: string
  outputPath: string
  overwrite?: boolean
}> = {
  id: 'slates_export_timeline_xml',
  timelineOwnsProject: true,
  description:
    "Export the project's timeline as FCP7/XMEML XML — the file DaVinci Resolve imports directly (File → Import → Timeline) to recreate the edit with references to the original clip media on disk. Use this for DaVinci Resolve or Premiere; current Final Cut Pro requires FCPXML, which this tool does not export. Newer apps write each file's own timecode, switch off muted clips, and export constant speed changes and ramps as Time Remap on picture and sound. In 1.6.27 and older, a ramp's sound plays at one average speed. Each graded shot's colour goes beside the XML as a LUT, named in the clip's comment, because this file format cannot hold a grade: tell the person to put them on in Resolve or Premiere, and what leftOut says a LUT could not hold. A timeline that hides a face or a plate is refused, because the file points at the footage where it still shows: export a video. Never take Hide off yourself. Pass an absolute outputPath ending in .xml; fails if the file exists unless overwrite=true. Use projectId for the default timeline or timelineId for a named cut. If you give both, the timeline must belong to that project.",
  input: z
    .object({
      projectId: z.string().uuid().optional(),
      timelineId: z.string().uuid().optional(),
      outputPath: localFile('outputPath', ['xml'])
        .describe('Absolute path for the XML file, ending in .xml (e.g. C:\\Users\\you\\Videos\\ad.xml or /Users/you/ad.xml).'),
      overwrite: z.boolean().optional(),
    })
    .refine((d) => !!(d.projectId || d.timelineId), {
      message: 'Pass projectId or timelineId',
    }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('export', 'timeline XML export')
    const r = await desktop.post<{ success: boolean; outputPath?: string; looksPath?: string | null; notCarried?: string[]; looks?: Array<{ name: string; clipIds: string[]; leftOut?: string[] }> }>(
      '/agent/timeline/export-xml',
      {
        ...await exportTimelineTarget(desktop, input),
        outputPath: input.outputPath,
        overwrite: input.overwrite,
      }
    )
    const looks = r.looks ?? []
    const left = looks.filter((l) => l.leftOut?.length).map((l) => `${l.name} (${l.leftOut?.join(', ')})`)
    const colour = looks.length
      ? ` The colour is in ${r.looksPath} as ${looks.length} LUT${looks.length === 1 ? '' : 's'}, each named in its clip's comment, to put on by hand.${left.length ? ` Not in a LUT: ${left.join('; ')}.` : ''}`
      : ''
    const lost = r.notCarried?.length ? ` Not in this XML, so tell the person: ${r.notCarried.join(', ')}.` : ''
    return ok(r, `Exported timeline XML to ${r.outputPath ?? input.outputPath}. Import in DaVinci Resolve via File → Import → Timeline.${colour}${lost}`)
  },
}


export const revealFile: Operation<{ path: string }> = {
  id: 'slates_reveal_file',
  description:
    'Open the OS file manager (Explorer/Finder) with the given file selected — use after slates_export_video / slates_export_timeline_xml so the user can see the file you wrote. Absolute path required; the file must exist.',
  input: z.object({ path: absolutePath('path') }),
  async run(input, ctx) {
    const desktop = ctx.desktop()
    await desktop.requireCapability('export', 'revealing files in the file manager')
    return ok(await desktop.post('/agent/reveal-file', input))
  },
}


// ── Agent perception, checkpoints & UI↔Agent editing parity ────
const SUPERPOWERS = 'timeline perception, checkpoints, and editing parity'


export const renderTimelineFrames: Operation<{
  projectId?: string
  timelineId?: string
  frames?: number[]
  timesSec?: number[]
  range?: { from: number; to: number; step?: number }
  around?: { frame: number; before?: number; after?: number; step?: number }
  output?: 'inline' | 'files'
  sheet?: boolean
  aspect?: string
  maxLongSide?: number
  format?: 'jpeg' | 'png'
  lanes?: string[]
  transparent?: boolean
  compareCheckpointId?: string
}> = {
  id: 'slates_render_timeline_frames',
  billable: false,
  description:
    'Render exact composited frames from the live timeline engine (including colour grading, LUTs, subject masks, 3D panels, blend modes, transitions, text, pictures, and motion layers) with automated exposure scope and horizontal black-band/gap detection (`findings`, `blackBands`). Select frames with `frames`, `timesSec`, `range: {from, to, step}`, or `around: {frame, before, after, step}` (up to 16 inline, or up to 240 with `output: "files"`, each at the full size asked for). Set `sheet: true` for a labelled contact sheet. `lanes` draws only the picture tracks named, and `transparent: true` gives PNGs see-through where nothing is drawn (both need lane-stills). Pass `compareCheckpointId` from slates_timeline_checkpoint for side-by-side before/after diffs. Free. Requires editor-superpowers; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
    frames: z.array(z.number().int().min(0)).min(1).max(240).optional().describe('Timeline frame numbers to render (up to 16 inline, 240 with output:"files").'),
    timesSec: z.array(z.number().min(0)).min(1).max(240).optional().describe('Timeline timestamps in seconds to render.'),
    range: z.object({ from: z.number().int().min(0), to: z.number().int().min(0), step: z.number().int().min(1).optional() }).optional().describe('Render a frame range {from, to, step}.'),
    around: z.object({ frame: z.number().int().min(0), before: z.number().int().min(0).optional(), after: z.number().int().min(0).optional(), step: z.number().int().min(1).optional() }).optional().describe('Render frames around a transition/cut frame.'),
    output: z.enum(['inline', 'files']).optional().describe('inline (default) returns images directly; files writes PNGs under the OS temp folder (slates-agent-frames) and allows up to 240 frames.'),
    sheet: z.boolean().optional().describe('When true, builds a labelled contact sheet of all rendered frames.'),
    aspect: deliveryAspectInput.optional().describe('Optional delivery aspect to preview.'),
    maxLongSide: z.number().int().min(160).max(1920).optional().describe('Longest output edge in pixels (default 960, max 1920).'),
    format: z.enum(['jpeg', 'png']).optional().describe('Image encoding (default jpeg).'),
    lanes: z.array(z.string().min(1)).min(1).optional().describe('Track ids of the only picture tracks to draw, a hidden one too. Not with compareCheckpointId.'),
    transparent: z.boolean().optional().describe('true: PNGs with a see-through background instead of black. Not with compareCheckpointId.'),
    compareCheckpointId: z.string().min(1).optional().describe('Optional checkpointId from slates_timeline_checkpoint for side-by-side before/after diff.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    if (input.lanes || input.transparent) await ctx.desktop().requireCapability('lane-stills', 'pictures of some tracks on their own, or see-through')
    const r = await ctx.desktop().post<{
      timelineId: string
      fps: number
      width: number
      height: number
      renderer: 'engine' | 'fallback'
      output?: 'inline' | 'files'
      dir?: string
      contactSheetPath?: string
      contactSheetData?: string
      findings?: Array<{ frame: number; kind: string; detail: string }>
      frames: Array<{
        frame: number
        sec: number
        width: number
        height: number
        mimeType: string
        data?: string
        filePath?: string
        scope: { meanLuma: number; p98Luma: number; highlightClipPct: number; shadowCrushPct: number }
        maxBlackBandPx?: number
        comparison?: { checkpointId: string; checkpointFrame?: number; meanPixelDiff?: number; sideBySideData?: string; sideBySidePath?: string; mimeType: string }
      }>
      warnings?: string[]
    }>('/agent/timeline/render-frames', input)
    const images: Array<{ data: string; mimeType: string }> = []
    // What each picture is, in the order they are sent: nothing on the pictures says so.
    const shown: string[] = []
    const show = (data: string, mimeType: string, what: string): void => { shown.push(`${images.push({ data, mimeType })} ${what}`) }
    if (r.contactSheetData) show(r.contactSheetData, 'image/png', 'contact sheet')
    const metaFrames = (r.frames ?? []).map((f) => {
      if (f.data) show(f.data, f.mimeType, `f${f.frame}${f.comparison ? ' now' : ''}`)
      if (f.comparison?.sideBySideData) show(f.comparison.sideBySideData, f.comparison.mimeType, `f${f.frame}, checkpoint left, now right`)
      return {
        frame: f.frame,
        sec: f.sec,
        width: f.width,
        height: f.height,
        ...(f.filePath ? { filePath: f.filePath } : {}),
        scope: f.scope,
        ...(f.maxBlackBandPx !== undefined ? { maxBlackBandPx: f.maxBlackBandPx } : {}),
        ...(f.comparison ? { comparison: { checkpointId: f.comparison.checkpointId, checkpointFrame: f.comparison.checkpointFrame, meanPixelDiff: f.comparison.meanPixelDiff, ...(f.comparison.sideBySidePath ? { sideBySidePath: f.comparison.sideBySidePath } : {}) } } : {}),
      }
    })
    const data = {
      timelineId: r.timelineId,
      fps: r.fps,
      width: r.width,
      height: r.height,
      renderer: r.renderer,
      ...(r.dir ? { dir: r.dir } : {}),
      ...(r.contactSheetPath ? { contactSheetPath: r.contactSheetPath } : {}),
      ...(r.findings?.length ? { findings: r.findings } : {}),
      ...(r.warnings?.length ? { warnings: r.warnings } : {}),
      frames: metaFrames,
    }
    return {
      text: `${JSON.stringify(data)}\n\nRendered ${metaFrames.length} frame(s) via ${r.renderer}: ${metaFrames.map((f) => `f${f.frame} (${f.sec}s)`).join(', ')}.${r.findings?.length ? ` Findings: ${r.findings.length} black-band issue(s).` : ''}${shown.length ? ` Pictures, in order: ${shown.join('; ')}.` : ''}`,
      images,
      data,
    }
  },
}


/** Slates measures Reels and Stories by Meta's rule for ads, the stricter one. */
const META_AD_AREA = "The safe area here is Meta's rule for ads, whose text and button cover the bottom. A post that is not an ad covers less: do not move a title for it alone."

const BLUEPRINTS = 'whole edits made from raw footage'

const LAYERED_EDITING = 'atomic layered timeline apply, exact output-space box placement, and geometry probing'


const boxSides = { x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive(), unit: z.enum(['px', 'frac']).optional() }

const boxInput = z.object({
  ...boxSides,
  fit: z.enum(['cover', 'contain']).optional(),
  focusX: z.number().min(0).max(1).optional(),
  focusY: z.number().min(0).max(1).optional(),
  zoom: z.number().positive().optional(),
  clipBox: z.object(boxSides).strict().optional(),
}).strict()

const boxKeyInput = boxInput.extend({ frame: z.number().min(0), timelineFrame: z.boolean().optional(), easing: keyframeEasing.optional() }).strict()

/** The same object as a field beside it, held to the same shape: its fields are not listed a second time, which every session would load. */
const asAbove = <T extends z.ZodTypeAny>(shape: T): z.ZodType<z.infer<T>> => z.record(z.unknown()).superRefine((value, ctx) => {
  for (const issue of shape.safeParse(value).error?.issues ?? []) ctx.addIssue(issue)
}) as unknown as z.ZodType<z.infer<T>>

const boxWords = 'Where the picture goes in the finished frame: x and y are its left and top, unit px, or frac for 0 to 1 of the frame (told from the numbers when left out). fit cover (default) fills the box and crops, contain shows the whole picture; focusX and focusY, 0 to 1, choose what a crop keeps; clipBox cuts the picture to a second box.'

const boxKeysWords = "The box moving: the same fields with frame, counted from the clip's start (timelineFrame: true counts on the timeline), and easing to the next key (linear, ease, ease-in, ease-out, ease-in-out, hold or { cubicBezier: [x1, y1, x2, y2] })."


const APPLY_CLIP_WORDS = 'What it shows: assetId (a code or id) for a video or sound; on an overlay track a picture is { kind: "image", assetId }, a graphic { html, variables }, a title { kind: "text", overlay: { text, style, x, y, size, color } }. ' +
  'When: startFrame or startSec (default 0), then durationSec, durationFrames, or endFrame, which is a place on the timeline after the start. Which part of the file: sourceInSec, sourceOutSec, or sourceInFrame, sourceOutFrame in its own frames. ' +
  'Also speed, reversed, volume, muted, opacity, scale, positionX, positionY, fadeInFrames, fadeOutFrames, audioFadeInFrames, audioFadeOutFrames, box and boxKeys as slates_fit_box has them, keyframes { property: [{ frame, value, easing }] }, look, reframes, ref, attachTo. Any other field is refused.'


export const applyTimeline: Operation<{
  projectId?: string
  timelineId?: string
  name?: string
  mode?: 'replace' | 'merge'
  dryRun?: boolean
  allowHtmlErrors?: boolean
  setDefault?: boolean
  settings?: { width?: number; height?: number; frameRate?: number }
  tracks?: Array<{
    ref?: string
    type: 'video' | 'overlay' | 'audio'
    name: string
    muted?: boolean
    locked?: boolean
    volume?: number
    clips?: Array<Record<string, unknown>>
  }>
  blueprint?: { id: string; footage: Record<string, unknown>; words: Record<string, unknown>; accent?: string }
}> = {
  id: 'slates_apply_timeline',
  billable: false,
  description:
    'Atomically build or replace a complete multi-track layered timeline in ONE transaction and ONE live window refresh (auto-checkpoints before replace). Supports video, overlay (image/html/text), and audio tracks; every clip requires explicit duration (`endFrame`, `durationFrames`, or `durationSec`) and accepts exact output-space `box` / `boxKeys` (`{x, y, width, height, unit, fit, focusX, focusY, zoom, clipBox}`), keyframes, looks, fades, speeds, and HTML compositions (lint-checked before writing; errors fail unless `allowHtmlErrors: true`). `attachTo` on a clip names the `ref` of another to stay with through later edits. Or send `blueprint` in place of `tracks` to make a whole finished edit from raw footage (slates_list_blueprints). Use `dryRun: true` to validate without writing; with a blueprint it returns the tracks, to change and send yourself. Free. Requires layered-editing; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe('Existing timeline ID to replace or merge into.'),
    name: z.string().min(1).optional().describe('Timeline name (finds existing by name or creates new).'),
    mode: z.enum(['replace', 'merge']).optional().describe('replace (default) replaces all tracks after saving a checkpoint and keeps the markers (markersKept in the answer); merge prepends picture tracks above existing tracks and appends audio tracks.'),
    dryRun: z.boolean().optional().describe('Validate specs and HTML compositions without writing.'),
    allowHtmlErrors: z.boolean().optional().describe('When true, write HTML clips even if lint reports errors (default false: errors reject).'),
    setDefault: z.boolean().optional().describe('Make this the project default timeline.'),
    settings: z.object({ width: z.number().int().min(64).optional(), height: z.number().int().min(64).optional(), frameRate: frameRateInput.optional().describe(FRAME_RATE_NAMES) }).optional(),
    tracks: z.array(z.object({
      ref: z.string().optional(),
      type: z.enum(['video', 'overlay', 'audio']),
      name: z.string().min(1),
      muted: z.boolean().optional(),
      locked: z.boolean().optional(),
      volume: z.number().min(0).max(2).optional(),
      clips: z.array(z.record(z.unknown())).optional().describe(APPLY_CLIP_WORDS),
    })).min(1).optional().describe('Ordered tracks (index 0 = topmost on screen), each with {type, name, clips:[...]}. This or blueprint.'),
    blueprint: z.object({
      id: z.string().min(1),
      footage: z.record(z.unknown()).describe('Each slot: a list of asset ids, or {assetId, inSec, outSec, atSec, focusX, focusY}. inSec and outSec trim the file; atSec is seconds into the cut; focusX and focusY (0 to 1) keep a face in a crop.'),
      words: z.record(z.unknown()).describe('The words it puts on screen. A list entry may be {text, atSec} where the blueprint says timed.'),
      accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('Brand colour, #rrggbb.'),
    }).strict().optional().describe('A whole edit from slates_list_blueprints, in place of tracks.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layered-editing', LAYERED_EDITING)
    await requireFrameRates(ctx.desktop(), input.settings?.frameRate)
    if (!input.tracks === !input.blueprint) throw new Error('Send tracks, or a blueprint from slates_list_blueprints: one of them.')
    if (input.blueprint || input.tracks?.some((t) => t.clips?.some((c) => c.attachTo !== undefined))) await ctx.desktop().requireCapability('blueprints', BLUEPRINTS)
    const codes = (input.tracks ?? []).flatMap((t) => (t.clips ?? []).flatMap((c) => (typeof c.assetId === 'string' && c.assetId && !UUID_RE.test(c.assetId) ? [c.assetId] : [])))
    if (codes.length) {
      const refs = await resolveAssetRefs(ctx, input.projectId, codes)
      const tracks = input.tracks!.map((t) => ({ ...t, clips: t.clips?.map((c) => (codes.includes(c.assetId as string) ? { ...c, assetId: refs.id(c.assetId as string) } : c)) }))
      input = { ...input, tracks }
    }
    await refuseAppliedVoiceSpeed(ctx.desktop(), input)
    return ok(await ctx.desktop().post('/agent/timeline/apply', input))
  },
}


export const listBlueprints: Operation<Record<string, never>> = {
  id: 'slates_list_blueprints',
  billable: false,
  description:
    'List the whole edits Slates can make from raw footage in one call: a split-screen property showcase for real estate, a direct-response ad, a software or SaaS launch film, and a founder or talking-head reel. Each says what footage and words it takes. Look here first when someone hands over footage and wants a finished video; then call slates_apply_timeline with `blueprint`. Writes nothing. Free.',
  input: z.object({}).strict(),
  async run(_input, ctx) {
    await ctx.desktop().requireCapability('blueprints', BLUEPRINTS)
    return ok(await ctx.desktop().get('/agent/blueprints'))
  },
}


export const fitBox: Operation<{
  projectId?: string
  timelineId?: string
  clipId?: string
  box?: z.infer<typeof boxInput>
  boxKeys?: z.infer<typeof boxKeyInput>[]
  items?: Array<{ clipId: string; box?: z.infer<typeof boxInput>; boxKeys?: z.infer<typeof boxKeyInput>[] }>
}> = {
  id: 'slates_fit_box',
  billable: false,
  description:
    'Place one or more timeline clips into exact output-space rectangles (split-screen panes, picture-in-picture, animated windows) using `frameLeft..frameBottom` + cover/contain `scale` and `position` in one transaction. Pass `{clipId, box | boxKeys}` or `items: [...]`. Free. Requires layered-editing; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional(),
    timelineId: z.string().min(1).optional(),
    clipId: z.string().uuid().optional(),
    box: boxInput.optional().describe(boxWords),
    boxKeys: z.array(asAbove(boxKeyInput)).optional().describe(boxKeysWords),
    items: z.array(z.object({ clipId: z.string().uuid(), box: asAbove(boxInput).optional(), boxKeys: z.array(asAbove(boxKeyInput)).optional() }).strict()).min(1).optional().describe('Several clips at once, each with its own box or boxKeys, as those fields are above.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layered-editing', LAYERED_EDITING)
    if (!input.items && !input.clipId) throw new Error('Name the clip: clipId with box or boxKeys, or items.')
    if ((input.items ?? [input]).some((item) => !item.box && !item.boxKeys?.length)) throw new Error('Each clip needs a box { x, y, width, height } or boxKeys.')
    return ok(await ctx.desktop().post('/agent/timeline/fit-box', input))
  },
}


const TIMELINE_CHECKS = ['contrast', 'safe-area', 'occlusion', 'audio', 'pacing'] as const

const TIMELINE_PLATFORMS = ['tiktok', 'reels', 'meta-feed', 'stories', 'shorts', 'youtube'] as const


export const probeTimeline: Operation<{
  projectId?: string
  timelineId?: string
  frames?: number[]
  timesSec?: number[]
  range?: { from: number; to: number; step?: number }
  checks?: 'all' | Array<(typeof TIMELINE_CHECKS)[number]>
  platform?: (typeof TIMELINE_PLATFORMS)[number]
}> = {
  id: 'slates_probe_timeline',
  billable: false,
  description:
    'Zero-GPU instant geometry probe of a timeline: returns exact per-layer output pixel rects `{left, top, right, bottom, width, height}`, source rects, opacity, sourceSeconds, and automated `uncoveredVertical` gap findings across up to 256 frames. With `checks`, also the faults in the whole cut before anyone renders it: text too faint to read, text off the frame or under the buttons a platform draws, text hidden behind another layer, sound that clips, vanishes or clicks, and shots too short to see or text too quick to read. Each finding says what, where and how to fix it; `unknown` means it could not tell (it never looks inside a graphic or a compound clip), so look at that frame. Use before or alongside `slates_render_timeline_frames` to verify pixel-exact pane alignment. Free. Requires layered-editing; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional(),
    timelineId: z.string().min(1).optional(),
    frames: z.array(z.number().int().min(0)).min(1).max(256).optional(),
    timesSec: z.array(z.number().min(0)).min(1).max(256).optional(),
    range: z.object({ from: z.number().int().min(0), to: z.number().int().min(0), step: z.number().int().min(1).optional() }).optional(),
    checks: z.union([z.literal('all'), z.array(z.enum(TIMELINE_CHECKS)).min(1)]).optional().describe('Which faults to look for; "all" for every one.'),
    platform: z.enum(TIMELINE_PLATFORMS).optional().describe('Where the cut will be posted, for what its own interface covers.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layered-editing', LAYERED_EDITING)
    if (input.checks !== undefined) await ctx.desktop().requireCapability('timeline-checks', 'the timeline checks')
    const r = await ctx.desktop().post<Record<string, unknown>>('/agent/timeline/probe', input)
    return ok(input.checks !== undefined && (input.platform === 'reels' || input.platform === 'stories') ? { ...r, platformNote: META_AD_AREA } : r)
  },
}


export const getPlaybackHealth: Operation<{ limit?: number }> = {
  id: 'slates_get_playback_health',
  billable: false,
  description:
    'What went wrong while the preview played in the open Slates window: dropped frames, a blank or frozen picture, slow decoding, sound drifting from the picture or dropping out, and a lost graphics card. Use it when someone says playback stutters, freezes, goes black or loses sync. It holds what happened since Slates opened, stays on this machine, and says nothing about an exported file. Writes nothing. Free.',
  input: z.object({ limit: z.number().int().min(1).max(256).optional().describe('How many of the latest faults to list.') }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('playback-health', 'playback health')
    return ok(await ctx.desktop().get('/agent/playback/health', input))
  },
}


export const reloadWindow: Operation<{
  projectId?: string
  scope?: string
  resetHistoryOf?: string
}> = {
  id: 'slates_reload_window',
  billable: false,
  description:
    'Broadcast a live refresh event to the open Slates desktop window (defaults to scope "timeline") so external changes appear immediately without restarting Slates. Free. Requires layered-editing; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional(),
    scope: z.string().optional(),
    resetHistoryOf: z.string().optional(),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('layered-editing', LAYERED_EDITING)
    return ok(await ctx.desktop().post('/agent/reload', input))
  },
}


export const getAudioAnalysis: Operation<{
  projectId?: string
  timelineId?: string
  trackId?: string
  clipId?: string
  assetId?: string
  fromSec?: number
  toSec?: number
  binsPerSec?: number
  silenceThresholdDb?: number
  minSilenceSec?: number
  minOnsetGapSec?: number
  maxTransients?: number
}> = {
  id: 'slates_get_audio_analysis',
  billable: false,
  description:
    'Analyze audio energy and events for a clip, asset, track, or full timeline mix: returns peak and RMS dBFS envelopes, audio-energy quiet spans (loudness alone, for music, effects and ambience: a quiet word ending reads as silence, so never cut speech by them; use the word times of slates_get_asset_transcript), and transient/impact onset timestamps (with timeline frame numbers) for snapping cuts, zoom punch-ins, speed ramps, flashes, and SFX hits. Free. Requires editor-superpowers; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Analyze this timeline's mix (defaults to the project's default timeline when clipId/assetId are omitted)."),
    trackId: z.string().min(1).optional().describe('Solo and analyze one track of the timeline.'),
    clipId: z.string().min(1).optional().describe('Analyze the part of its file one clip plays; each hit carries the timeline frame it is heard on.'),
    assetId: z.string().min(1).optional().describe('Analyze one library/project asset directly (id or badge code).'),
    fromSec: z.number().min(0).optional().describe('Start time in seconds (default 0): on the timeline, or in the source file with clipId or assetId.'),
    toSec: z.number().min(0).optional().describe('Optional end time in seconds, after fromSec.'),
    binsPerSec: z.number().int().min(1).max(100).optional().describe('Envelope bins per second (default 10). Lowered to keep at most 1,200 bins; the answer gives the rate used.'),
    silenceThresholdDb: z.number().min(-90).max(-5).optional().describe('Silence threshold in dBFS (default -40).'),
    minSilenceSec: z.number().min(0.05).max(30).optional().describe('Minimum silence span duration in seconds (default 0.35).'),
    minOnsetGapSec: z.number().min(0.04).max(5).optional().describe('Minimum gap between transient peaks in seconds (default 0.15).'),
    maxTransients: z.number().int().min(1).max(250).optional().describe('Maximum transient timestamps returned (default 60).'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    let body = { ...input }
    if (input.assetId) {
      const resolved = await resolveAssetRefs(ctx, input.projectId, [input.assetId])
      body = { ...body, assetId: resolved.id(input.assetId) }
    }
    return ok(await ctx.desktop().post('/agent/timeline/audio-analysis', body))
  },
}


export const timelineCheckpoint: Operation<{ projectId?: string; timelineId?: string; label?: string }> = {
  id: 'slates_timeline_checkpoint',
  billable: false,
  description:
    'Save an immutable snapshot of a timeline (settings, tracks, clips, keyframes, transitions, and markers) before making bold or experimental edits. It stays after Slates closes and the person sees it in Versions, so label it in words they would know ("Before the faster middle"). Slates saves one by itself before your first change. The ones you save stay (up to 200); of those Slates saves by itself, the newest 40, then the last of each hour, and after two days of each day. Use the returned checkpointId with slates_timeline_restore to roll back atomically or with slates_render_timeline_frames compareCheckpointId to inspect before/after diffs. Free. Requires editor-superpowers; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
    label: z.string().max(120).optional().describe('Optional human-readable label for this checkpoint.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().post('/agent/timeline/checkpoint', input))
  },
}


export const listTimelineCheckpoints: Operation<{ projectId?: string; timelineId?: string }> = {
  id: 'slates_list_timeline_checkpoints',
  billable: false,
  description:
    'List a timeline\'s versions, newest first: yours, the ones the person named, and the ones Slates kept as they worked. Go back to one with slates_timeline_restore, or see what changed since with slates_timeline_changes. Free. Requires editor-superpowers; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().get('/agent/timeline/checkpoints', input))
  },
}


export const timelineRestore: Operation<{ projectId?: string; checkpointId: string }> = {
  id: 'slates_timeline_restore',
  billable: false,
  description:
    'Atomically restore a timeline to a previously saved checkpointId (from slates_timeline_checkpoint), reverting tracks, clips, keyframes, transitions, markers, and timeline settings in one transaction while preserving original IDs. To undo one change and keep the rest, use slates_timeline_put_back. The cut it replaces is saved first: restore the returned beforeRestoreCheckpointId to undo it. The timeline\'s own Undo history is cleared. Free. Requires editor-superpowers; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    checkpointId: z.string().min(1).describe('Checkpoint ID returned by slates_timeline_checkpoint or slates_list_timeline_checkpoints.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().post('/agent/timeline/restore', input))
  },
}


const TIMELINE_CHANGES = 'what changed since a version'


export const timelineChanges: Operation<{ projectId?: string; checkpointId: string }> = {
  id: 'slates_timeline_changes',
  billable: false,
  description:
    'List what changed on a timeline since a checkpoint, one line per change: shots taken out or added, trims, moves, takes, words, colour, sound, transitions, track effects. Later clips that only moved along are not listed. Read it after your own edits to check them and to tell the user what you did in their words; slates_timeline_put_back undoes any one line. alsoChanged is what only going back to the whole checkpoint undoes. Free. Requires timeline-changes; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    checkpointId: z.string().min(1).describe('From slates_timeline_checkpoint or slates_list_timeline_checkpoints.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('timeline-changes', TIMELINE_CHANGES)
    return ok(await ctx.desktop().get('/agent/timeline/changes', input))
  },
}


export const timelinePutBack: Operation<{ projectId?: string; checkpointId: string; changeId: string }> = {
  id: 'slates_timeline_put_back',
  billable: false,
  description:
    'Undo one change since a checkpoint and keep every other edit: a shot returns to its place and the timeline opens to make room, a trim returns, a setting returns. Use it when the user likes the new version apart from one thing. It refuses, in words, when something else is in that place now. Returns what it put back and left, how many changes remain. Free. Requires timeline-changes; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    checkpointId: z.string().min(1).describe('The checkpoint slates_timeline_changes was read against.'),
    changeId: z.string().min(1).describe('The line to undo, from slates_timeline_changes.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('timeline-changes', TIMELINE_CHANGES)
    return ok(await ctx.desktop().post('/agent/timeline/put-back', input))
  },
}


export const muteClips: Operation<{ projectId?: string; clipIds: string[]; muted: boolean }> = {
  id: 'slates_mute_clips',
  billable: false,
  description:
    'Mute or unmute one or more audio-bearing clips on a timeline without muting their track. Free. Requires editor-superpowers; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    clipIds: z.array(z.string().min(1)).min(1).describe('Clip IDs to mute or unmute.'),
    muted: z.boolean().describe('True to mute, false to unmute.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    if (!input.muted) await refuseHeardSpeed(ctx.desktop(), { projectId: input.projectId, clipIds: input.clipIds, change: { muted: false } })
    return ok(await ctx.desktop().post('/agent/timeline/mute-clips', input))
  },
}


export const linkClips: Operation<{ projectId?: string; clipIds: string[]; link: boolean }> = {
  id: 'slates_link_clips',
  billable: false,
  description:
    'Link clips so they move and trim together (e.g. a video clip and its split audio), or unlink them so each moves independently. Free. Requires editor-superpowers; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    clipIds: z.array(z.string().min(1)).min(1).describe('Clip IDs to link (at least 2 when link=true) or unlink.'),
    link: z.boolean().describe('True to link together, false to unlink.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().post('/agent/timeline/link-clips', input))
  },
}


export const attachClips: Operation<{ projectId: string; clipIds: string[]; parentClipId: string | null }> = {
  id: 'slates_attach_clips',
  billable: false,
  description:
    'Attach graphics, captions, lower thirds, callouts, cutaways or sound effects to the clip they belong to, such as the person talking, so each stays on its own word or moment when that clip is split, trimmed, moved, slipped, retimed or cut by transcript. Attach them before you recut a take. Pass `parentClipId: null` to let them go; they stay where they are. Undoable. Free.',
  input: z.object({
    projectId: z.string().uuid(),
    clipIds: z.array(z.string().min(1)).min(1).describe('The clips to attach, or let go.'),
    parentClipId: z.string().min(1).nullable().describe('The clip they stay with, on the same timeline; null to let them go.'),
  }).strict(),
  async run({ projectId, clipIds, parentClipId }, ctx) {
    await ctx.desktop().requireCapability('clip-anchors', 'clips attached to other clips')
    return ok(parentClipId === null
      ? await ctx.desktop().post('/agent/timeline/detach-clips', { projectId, clipIds })
      : await ctx.desktop().post('/agent/timeline/attach-clips', { projectId, clipIds, parentClipId }))
  },
}


export const rippleToFrame: Operation<{
  projectId?: string
  timelineId?: string
  frame?: number
  sec?: number
  side: 'start' | 'end'
  trackIds?: string[]
  anchorId?: string
  linked?: boolean
}> = {
  id: 'slates_ripple_to_frame',
  billable: false,
  description:
    'Ripple-trim the start or end of the clip under a frame (playhead) and close the gap across all unlocked tracks (or named trackIds) in sync, matching the editor Q/W ripple-to-playhead action. Pass frame or sec. Free. Requires editor-superpowers; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    timelineId: z.string().min(1).optional().describe("Defaults to the project's default timeline."),
    frame: z.number().int().min(0).optional().describe('Timeline frame number (or pass sec).'),
    sec: z.number().min(0).optional().describe('Timeline timestamp in seconds (or pass frame).'),
    side: z.enum(['start', 'end']).describe('start removes before the frame; end removes after the frame.'),
    trackIds: z.array(z.string().min(1)).optional().describe('Limit ripple to these track IDs; omit for all unlocked tracks.'),
    anchorId: z.string().min(1).optional().describe('Explicit anchor clip ID under the frame.'),
    linked: z.boolean().optional().describe('Include linked clips on other tracks (default true).'),
  }).strict().refine((d) => d.frame !== undefined || d.sec !== undefined, { message: 'Pass frame or sec' }),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().post('/agent/timeline/ripple-to-frame', input))
  },
}


const removeTimelineInput = z.object({
  projectId: z.string().uuid().optional().describe('Defaults to the open project. Required with ripple.'),
  timelineId: z.string().min(1).optional().describe('For time ranges. Defaults to the project timeline.'),
  clipId: z.string().uuid().optional().describe('Remove this one clip and leave its gap.'),
  ripple: z.boolean().optional().describe('With clipId: remove it and its linked clips, and move later clips left. Needs projectId.'),
  startFrame: z.number().int().min(0).optional().describe('Where the time to remove starts, in frames. Or use startSec.'),
  startSec: z.number().min(0).optional().describe('Where the time to remove starts, in seconds. Or use startFrame.'),
  endFrame: z.number().int().min(1).optional().describe('First frame that stays. Or use endSec.'),
  endSec: z.number().positive().optional().describe('Where the time to remove ends, in seconds. Or use endFrame.'),
  trackIds: z.array(z.string().min(1)).min(1).optional().describe('For start and end: take it from these tracks. Default: every unlocked track.'),
  ranges: z.array(z.object({
    trackId: z.string().min(1),
    startFrame: z.number().int().min(0),
    endFrame: z.number().int().min(1),
  }).strict()).min(1).optional().describe('Track spans to clear. Later clips stay at their times.'),
  among: z.array(z.string().min(1)).optional().describe('With ranges: allow only these clip IDs to be cut.'),
  linked: z.boolean().optional().describe('With ranges: also clear covered linked sound. Default true.'),
}).strict().superRefine((input, issues) => {
  const { clipId, ripple, timelineId, startFrame, startSec, endFrame, endSec, trackIds, ranges, among, linked } = input
  const hasBounds = [startFrame, startSec, endFrame, endSec, trackIds].some(value => value !== undefined)
  const hasSpanOptions = among !== undefined || linked !== undefined
  const refuse = (message: string) => issues.addIssue({ code: 'custom', message })
  if (clipId !== undefined) {
    if (hasBounds || ranges || hasSpanOptions || timelineId !== undefined) refuse('Give clipId with optional ripple, or a time range, whichever you want to remove.')
    return
  }
  if (ripple !== undefined) refuse('ripple goes with clipId.')
  if (ranges) {
    if (hasBounds) refuse('Give ranges to clear track spans, or a single start and end to close the gap.')
    return
  }
  if (hasSpanOptions) refuse('among and linked go with ranges.')
  if ((startFrame === undefined) === (startSec === undefined)) refuse('Pass exactly one of startFrame or startSec')
  if ((endFrame === undefined) === (endSec === undefined)) refuse('Pass exactly one of endFrame or endSec')
})


export const removeTimelineClips: Operation<z.infer<typeof removeTimelineInput>> = {
  id: 'slates_remove_timeline_clips',
  billable: false,
  description: 'Delete a clip or cut out a time range, with an option to close the gap. Source files stay in the project. Give clipId to leave a gap (black on video, or no overlay). Set ripple: true with projectId to close it; its linked sound or picture then goes too. Text and image overlays keep their times. Give a start and end to cut out that time and close the gap across unlocked tracks, keeping picture, sound and captions in sync in one undo step. Give ranges to clear separate spans on named tracks and leave room for inserts in one edit. Use slates_cut_by_transcript to take out words.',
  input: removeTimelineInput,
  async run(input, ctx) {
    const desktop = ctx.desktop()
    if (input.clipId !== undefined) {
      await desktop.requireCapability('timeline', 'timeline editing')
      if (input.ripple) {
        await desktop.requireCapability('timeline-editing', 'ripple delete')
        if (!input.projectId) throw new Error('ripple needs projectId.')
      }
      if (input.projectId) {
        const places = await placesOf(desktop, input.projectId, [input.clipId])
        requireProjectIds(input.projectId, 'clip', [input.clipId], places.map(({ clip, timeline }) => ({ id: clip.id, projectId: timeline.projectId })))
      }
      return ok(await desktop.post('/agent/timeline/remove-clip', input))
    }
    if (input.ranges) {
      await desktop.requireCapability('editor-superpowers', SUPERPOWERS)
      return ok(await desktop.post('/agent/timeline/overwrite-range', input))
    }
    await desktop.requireCapability('remove-range', 'taking a stretch of time out of a timeline')
    return ok(await desktop.post('/agent/timeline/remove-range', input))
  },
}


export const placeObjectWipe: Operation<{
  projectId?: string
  fromClipId: string
  toClipId: string
  maskId: string
  sourceFirst: number
}> = {
  id: 'slates_place_object_wipe',
  billable: false,
  description:
    'Place a detected subject-crossing object wipe transition on a cut (fromClipId → toClipId), automatically performing the candidate roll/ripple trim onto the crossing and adding the object wipe transition in one atomic step. Discover candidates first with slates_get_timeline (objectWipes: true). Free. Requires editor-superpowers; update Slates on capability refusal.',
  input: z.object({
    projectId: z.string().uuid().optional().describe('Defaults to the open project.'),
    fromClipId: z.string().min(1).describe('Outgoing clip ID at the cut.'),
    toClipId: z.string().min(1).describe('Incoming clip ID at the cut.'),
    maskId: z.string().min(1).describe('Subject mask ID from the object-wipe candidate.'),
    sourceFirst: z.number().int().min(0).describe('Starting source frame of the crossing from the object-wipe candidate.'),
  }).strict(),
  async run(input, ctx) {
    await ctx.desktop().requireCapability('editor-superpowers', SUPERPOWERS)
    return ok(await ctx.desktop().post('/agent/timeline/place-object-wipe', input))
  },
}

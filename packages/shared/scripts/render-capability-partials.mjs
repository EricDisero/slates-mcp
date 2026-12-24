// ============================================================
// GENERATED PARTIALS — the numbers a skill states that the CODE enforces.
//
// 🚨 FOUR SKILLS STATED FOUR NUMBERS THE OPS REFUSE (measured 2026-09-02):
//
//   * `slates-model-selection` said Seed Audio takes "1–120s". The op's floor
//     is 3, and it REFUSES below it. An agent following the skill quoted a
//     duration the proxy rejects — the exact bug the 2026-08 audio fix removed
//     from the code, still alive in the prose beside it.
//   * The same table, and `slates-prompting-elevenlabs`'s own frontmatter, said
//     Sound Effects takes "0.5–22s". The floor is 1.
//   * `slates-cost-discipline` told the agent the deviation threshold was
//     ">25%". The desktop pauses at 20%.
//   * Two skills hand-typed the confirm threshold as "~17 credits" — right
//     today, and a rate change away from being wrong in three places.
//
// Every one of those was a fact the code already owned. So they are GENERATED
// now: this script reads the built `@slatesvideo/shared` dist and writes
// `skills/_partials/thresholds.md`, which `sync-partials.mjs` injects between
// the `@inject:thresholds` markers in every skill that quotes one. Change the
// constant; the skills follow on the next build, and `sync-partials --check`
// fails the build if they have not.
//
// MODES
//   (no flag)  write the partial(s)
//   --check    fail if what is on disk differs from what would be written
//
// Runs BEFORE sync-partials in the build chain — it produces the partial that
// sync-partials then injects.
// ============================================================

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { brainDir } from '../../../scripts/brain-source.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const pkgRoot = join(here, '..')
// These partials are injected into brain files only, so they live in slates-api's brain/_partials/; single-repo CI
// has no brain and skips.
const brain = brainDir()
if (!brain) process.exit(0)
const partialsDir = join(brain, '_partials')
const CHECK = process.argv.includes('--check')

const dist = join(pkgRoot, 'dist', 'index.js')
let shared
try {
  shared = await import(pathToFileURL(dist).href)
} catch {
  console.error(
    '[capability-partials] packages/shared/dist is missing or stale — run `tsc` first. ' +
      'This script reads the BUILT constants, not the source, so it cannot disagree with what ships.'
  )
  process.exit(1)
}

const {
  CONFIRM_CREDITS,
  DEVIATION_FACTOR,
  operations: { SEED_AUDIO_MIN_SECONDS, SEED_AUDIO_MAX_SECONDS, ELEVEN_SFX_MIN_SECONDS, ELEVEN_SFX_MAX_SECONDS },
} = shared

const deviationPct = Math.round((DEVIATION_FACTOR - 1) * 100)

/** The one place these four facts are written for a human to read. */
const thresholds = `<!-- GENERATED from @slatesvideo/shared — do not edit between the markers.
     Source: CONFIRM_CREDITS, DEVIATION_FACTOR and the audio bounds in
     packages/shared/src/operations/index.ts. -->

**The thresholds, from the code that enforces them:**

- **Confirm gate:** above **${CONFIRM_CREDITS} credits** an op returns \`requires_confirm\` and will not <!-- src: price: CONFIRM_CREDITS, 2026-11-26 -->
  proceed until you re-call with \`confirm: true\` and what the quote named: its \`approvedCredits\`, or for saved Shots its \`fingerprint\` and \`requestId\`. Without them the quote comes back and nothing runs. This is a code gate, not permission to spend: every generation still needs the user-approved plan or quote.
- **Deviation pause:** the desktop Slates Director stops and re-asks when projected generation spend
  exceeds the approved plan by more than **${deviationPct}%**. This is no headroom: a step priced above what the user approved needs a fresh OK.
- **Seed Audio duration:** **${SEED_AUDIO_MIN_SECONDS}–${SEED_AUDIO_MAX_SECONDS} seconds.** There is no duration
  parameter on the model — the number you pass is written into the prompt AND is what the user is
  billed. Outside that range the op refuses rather than clamping.
- **Sound Effects duration:** **${ELEVEN_SFX_MIN_SECONDS}–${ELEVEN_SFX_MAX_SECONDS} whole seconds**, billed per second, never left for the
  model to pick. Trim a shorter hit on the timeline.

- **The user's own limits:** read what is left with \`slates_get_spend_limits\` before quoting a batch.

Never quote a credit figure from memory: \`slates_estimate_generation_cost\` returns the real one, \`slates_get_board_quote\` for saved Shots.`

const { defaultModelFor } = await import(pathToFileURL(join(pkgRoot, 'dist/prompts/model-facts.js')).href)
const { DEFAULT_GPT_QUALITY } = await import(pathToFileURL(join(pkgRoot, 'dist/prompts/model-capabilities.js')).href)
const imageDefault = defaultModelFor('image')
// The quality tier is a GPT Image dial; another default seat has none to name.
const imageDefaults = `**Image default:** ${imageDefault}${imageDefault.startsWith('gpt-image-') ? `, quality \`${DEFAULT_GPT_QUALITY}\`` : ''}, ${shared.MODEL_CAPABILITIES[imageDefault].defaultImageResolution}. Without a project, use \`${shared.operations.HEADLESS_IMAGE_MODEL}\`. User overrides take priority.\n\n| Model | Default resolution |\n|---|---|\n${Object.entries(shared.MODEL_CAPABILITIES).filter(([, c]) => c.imageResolutions).map(([id, c]) => `| ${id} | ${c.defaultImageResolution} |`).join('\n')}`
// The sheet tools' seat, rung, tier and framing: what the desktop handler bills
// and what its screens print, from the same TOOL_SEAT table (generation-policy.ts).
// This line read "Default to Nano Banana 2 at 2K", typed, until 2026-09-21.
const { toolModelFor } = await import(pathToFileURL(join(pkgRoot, 'dist/prompts/model-facts.js')).href)
const { SHEET_TOOL_ASPECT_RATIO, SHEET_TOOL_GPT_QUALITY } = await import(pathToFileURL(join(pkgRoot, 'dist/prompts/generation-policy.js')).href)
const sheetLine = (tool, label) => {
  const model = toolModelFor(tool)
  // The package's own predicate, never a prefix match on the id.
  const usesQuality = shared.operations.isGptImageModel(model)
  return `- **${label}:** \`${model}\` at ${shared.MODEL_CAPABILITIES[model].defaultImageResolution}${usesQuality ? `, quality \`${SHEET_TOOL_GPT_QUALITY}\`` : ''}, one ${SHEET_TOOL_ASPECT_RATIO} image.`
}
// A seat whose key moves with the input count (read from the key builder itself).
const billsInputs = ['character-sheet', 'environment-plate'].some((tool) => {
  const model = toolModelFor(tool)
  const rung = shared.MODEL_CAPABILITIES[model].defaultImageResolution
  return shared.operations.imageCostKey(model, rung, undefined, undefined, 1) !== shared.operations.imageCostKey(model, rung)
})
const sheetToolDefaults = `**What the sheet tools render on** (omit \`model\`, except for a real person's sheet: pass \`nano-banana-3\`, which held a real face best):

${sheetLine('character-sheet', 'Character identity sheet')}
${sheetLine('environment-plate', 'Establishing image')}

Price a sheet for that model at ${SHEET_TOOL_ASPECT_RATIO}, with resolution and quality left at their defaults.${billsInputs ? ' Every input image bills: pass `referenceImages` (the base image, plus the item\'s current picture and original source when they differ).' : ''}`
const modelRouting = ['**Current model routing, generated from the operation routing source:**', ...[['image', 'generate'], ['video', 'generate'], ['video', 'edit'], ['audio', 'generate']].map(([kind, route]) => `### ${kind} ${route}\n\n${shared.describeRouting(kind, route)}`)].join('\n\n')
const files = { 'thresholds.md': thresholds, 'image-defaults.md': imageDefaults, 'sheet-tool-defaults.md': sheetToolDefaults, 'model-routing.md': modelRouting }

let drift = 0
mkdirSync(partialsDir, { recursive: true })
for (const [name, body] of Object.entries(files)) {
  const path = join(partialsDir, name)
  let current = null
  try {
    current = readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
  } catch {
    /* missing is drift */
  }
  const next = `${body}\n`
  if (current === next) continue
  if (CHECK) {
    console.error(`[capability-partials] _partials/${name} is stale.`)
    drift++
  } else {
    writeFileSync(path, next)
    console.log(`[capability-partials] wrote _partials/${name}`)
  }
}

if (drift > 0) {
  console.error('[capability-partials] run `npm run render-partials -w packages/shared` to fix.')
  process.exit(1)
}
console.log(
  `[capability-partials] ${CHECK ? 'verified' : 'rendered'} ${Object.keys(files).length} partial(s) ` +
    `(confirm ${CONFIRM_CREDITS}cr, deviation ${deviationPct}%, seed-audio ${SEED_AUDIO_MIN_SECONDS}-${SEED_AUDIO_MAX_SECONDS}s, sfx ${ELEVEN_SFX_MIN_SECONDS}-${ELEVEN_SFX_MAX_SECONDS}s)`
)

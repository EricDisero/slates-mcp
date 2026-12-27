/**
 * An agent finds a tool by the person's own words. The Director starts with nine tools and searches for the
 * rest, so this scores `searchTools` on real asks: restaurant owners, editors, YouTubers, film makers.
 *
 * On 2026-12-23 a right tool was in the first three for 41% of these, now 96%. Below the floors, give the tool named
 * under "Missed" its missing word in `operations/plain-words.ts`, or a plainer first sentence.
 *
 * It also holds the weight of what every session loads, so a new tool earns its room.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadTypeScriptModule } from './load-typescript.mjs'

const operations = new URL('../packages/shared/src/operations/', import.meta.url)
const { ALL_OPERATIONS } = loadTypeScriptModule(new URL('index.ts', operations))
const { searchTools, toolDefinitions } = loadTypeScriptModule(new URL('surface.ts', operations))
const { buildMcpInstructions, ROUTER_NOTICE } = loadTypeScriptModule(new URL('../prompts/agent-doctrine.ts', operations))
const { PLAIN_WORDS } = loadTypeScriptModule(new URL('plain-words.ts', operations))
/** Ask to the tools that do the job, any one of them, without the `slates_`. */
const asks = Object.entries(JSON.parse(readFileSync(new URL('./plain-asks.json', import.meta.url), 'utf8')))
const real = new Set(ALL_OPERATIONS.map((op) => op.id))

const gone = [...new Set([...Object.keys(PLAIN_WORDS), ...asks.flatMap(([, tools]) => tools.split(' ').map((t) => `slates_${t}`))])].filter((id) => !real.has(id))
assert.deepEqual(gone, [], 'plain-words.ts and plain-asks.json name only tools that exist: rename or remove these')

// Each of these seems to answer a whole ask, so an agent goes straight to it, before the router; and its guide changes
// how it is used. What the agent reads there names the guide. A tool that needs others first, or says it all itself, needs none.
const guideFirst = {
  slates_clean_up_dialogue: 'slates-cuts',
  slates_join_on_whip: 'slates-whip-pans', slates_auto_duck: 'slates-cuts', slates_reframe_clip: 'slates-cuts',
  slates_add_transition: 'slates-transitions', slates_break_down_reference: 'slates-storyboard-from-script', slates_previs_create: 'slates-previs-blocking',
}
for (const [id, guide] of Object.entries(guideFirst)) {
  const { description } = ALL_OPERATIONS.find((op) => op.id === id)
  assert.ok(new RegExp(`slates_get_prompting_guide \\(topic: ${guide}(, query: "[^"]+")?\\)`).test(description.slice(0, 180)), `${id} opens by naming its guide, ${guide}`)
}

// Some clients keep the first 2,048 characters of a description: past that an agent never reads it. What belongs to one field goes in that field's own.
const listed = toolDefinitions(ALL_OPERATIONS, { surface: 'mcp' })
const long = listed.filter((tool) => tool.description.length > 2048).map((tool) => `${tool.name} ${tool.description.length}`)
assert.deepEqual(long, [], 'every tool description is at most 2,048 characters')

// What a session pays before the person's first word, in tokens (characters / 4). Each cap is what shared 0.7.40, the
// release people had on 2026-12-26, cost with 289 tools, but two: the full list was 136,212 and came to 127,000 that
// day, so its cap keeps the gain; the names cost what they did that day with 301 tools, and the shorter instructions
// and router pay for that, which the last line holds. Over a cap, say it in fewer words, leave out
// what a guide or a twin field says, or fold the new tool into one that is here. Never raise a cap to pass.
const tokens = (text) => text.length / 4
const weights = listed.map(({ name, description, inputSchema }) => ({ name, all: tokens(JSON.stringify({ name, description, input_schema: inputSchema })), words: tokens(description) }))
const instructions = tokens(buildMcpInstructions()), router = tokens(ROUTER_NOTICE)
const names = tokens(listed.map(({ name }) => `mcp__slates__${name}`).join('\n'))
const sizes = [
  ['every tool in full', weights.reduce((sum, { all }) => sum + all, 0), 128_000],
  ['the tool names alone', names, 2_753],
  ['the server instructions', instructions, 1_658],
  ['the router, sent with the first answer', router, 1_704],
  ['names, instructions and router together', names + instructions + router, 6_008],
]
const whole = (n) => Math.ceil(n).toLocaleString('en-US')
const heavy = sizes.filter(([, size, cap]) => Math.floor(size) > cap)
const biggest = weights.sort((a, b) => b.all - a.all).slice(0, 12).map(({ name, all, words }) => `  ${name} ${whole(all)}, its description ${whole(words)} of them`)
assert.deepEqual(heavy, [], `too heavy to load: ${heavy.map(([what, size, cap]) => `${what} is ${whole(size)} tokens, the cap ${whole(cap)}`).join('; ')}. The biggest tools:\n${biggest.join('\n')}`)

// The narrow tools of 2026-12-26: each does one thing, so it never comes first for an ask that is not its own.
const narrow = new Set(['start_recording', 'get_recorder', 'control_recording', 'delete_recording', 'add_movement', 'stretch_clip', 'repeat_clip',
  'close_timeline_gaps', 'fix_sound_sides', 'export_sound', 'import_timeline', 'find_missing_files'].map((id) => `slates_${id}`))
const pushedIn = []

const missed = []
const firstMisses = new Map()
let one = 0, three = 0, ten = 0, oneWithout = 0, threeWithout = 0, tenWithout = 0
for (const [ask, tools] of asks) {
  const right = new Set(tools.split(' ').map((t) => `slates_${t}`))
  const found = searchTools(ALL_OPERATIONS, ask).map(({ op }) => op.id)
  const at = found.findIndex((id) => right.has(id))
  const without = searchTools(ALL_OPERATIONS, ask, {}).findIndex(({ op }) => right.has(op.id))
  if (at !== 0 && narrow.has(found[0])) pushedIn.push(`  "${ask}" wants ${tools}; first is ${found[0]}`)
  if (at === 0) one++
  if (without === 0) oneWithout++
  else firstMisses.set(tools, [...(firstMisses.get(tools) ?? []), ask])
  if (without >= 0 && without < 3) threeWithout++
  if (without >= 0) tenWithout++
  if (at >= 0) ten++
  if (at >= 0 && at < 3) three++
  else missed.push(`  ${at < 0 ? 'not in ten' : `number ${at + 1}`}: "${ask}" wants ${tools}; first is ${found[0] ?? 'nothing'}`)
}
assert.deepEqual(pushedIn, [], `a narrow tool comes first for an ask that is not its own: take the word that brought it out of its line in plain-words.ts, or give it to the right tool\n${pushedIn.join('\n')}`)
const share = (n) => n / asks.length
const line = `${asks.length} asks: a right tool in the first three for ${three}, in ten for ${ten}`
assert.ok(share(three) >= 0.93 && share(ten) >= 0.97, `${line} (floors 93% and 97%). Missed:\n${missed.join('\n')}`)
console.log(`plain-asks: ${line}`)
console.log(`plain-asks: loaded, in tokens: ${sizes.map(([what, size, cap]) => `${what} ${whole(size)} of ${whole(cap)}`).join('; ')}`)
console.log(`plain-asks: top 1/3/10 with plain words ${one}/${three}/${ten}; without ${oneWithout}/${threeWithout}/${tenWithout}`)
if (process.argv.includes('--misses')) {
  for (const [tools, examples] of [...firstMisses].sort((a, b) => b[1].length - a[1].length).slice(0, 15)) {
    console.log(`${tools} (${examples.length}): ${examples.slice(0, 5).join(' | ')}`)
  }
}

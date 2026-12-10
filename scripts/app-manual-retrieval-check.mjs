// check:app-manual-retrieval — a user's question lands on the section that answers it, cheaply.
//
// Users ask their agent instead of reading the manual (Eric, 2026-09-30: progressive disclosure "needs to
// be absolutely perfect, very token efficient"). So the question is the unit: each row below is phrased
// the way a person asks, names the section (or sections) that answer it, and must come back first, within
// the token ceiling. It reads slate's SOURCE manual through the same reader the op uses, so it runs
// before build:llm-docs has copied the manual here.
//
//   node scripts/app-manual-retrieval-check.mjs            # fails under 90% first-hit, or over the ceiling
//   node scripts/app-manual-retrieval-check.mjs --verbose  # every question, what came back, its cost
//
// Decision: second-brain plans/2026-09-30-slates-manual-for-llms-1-6-1-decisions.md § 0.

import { existsSync, readFileSync } from 'node:fs'
import { manualReader } from '../packages/shared/dist/index.js'
import { desktopSource } from './desktop-source.mjs'

// Single-repo CI has no desktop checkout: there it reads the manual this package ships, which
// build:llm-docs generated from that same file.
const source = desktopSource('docs/slates-llm-manual.md')
const manual = existsSync(source)
  ? readFileSync(source, 'utf8')
  : (await import('../packages/shared/dist/manual/content.js')).APP_MANUAL
const reader = manualReader(manual)
const verbose = process.argv.includes('--verbose')

/** An answer is one section, or two that fit together: ~1.5k tokens, plus the Related line. */
const ANSWER_TOKENS = 1800
const FIRST_HIT = 0.9

// [question, any of these heading fragments is a right first answer]
const QUESTIONS = [
  ['how do I export my video as an mp4', ['Timeline: export an MP4']],
  ['change the font of my title to bebas neue', ["a text clip's font, picture and line"]],
  ['put the blender logo next to the words in one centred line', ["a text clip's font, picture and line", 'an agent sets a text clip']],
  ['send my edit to davinci resolve to color grade', ['Timeline: export for DaVinci']],
  ['how do I import a paused Search campaign CSV into Google Ads Editor', ['Google Ads Editor: export a paused Search campaign CSV']],
  ['cut the song from one downbeat to the next with a 10 ms crossfade', ['a music edit between frames']],
  ['set the audio bitrate of my export to 320 kbps', ['settings button', 'export an MP4']],
  ['is my mix loud enough for tiktok, what are its lufs', ['Timeline: loudness meter']],
  ['check the true peak of my mix is under -1 dBTP', ['Timeline: loudness meter']],
  ['find the BPM and downbeats of my song', ['Timeline: beat grid']],
  ['put a new picture on the phone screen in my clip and make it stick', ['Timeline: motion tracking']],
  ['pin a logo to a moving car', ['Timeline: motion tracking']],
  ['put one color grade over every clip at once', ['Timeline: adjustment layers']],
  ['group several clips into one clip', ['Timeline: compound clips']],
  ['make the camera shake on every bass hit', ['Timeline: motion effects']],
  ['add motion blur to my text animation', ['Timeline: motion effects']],
  ['remove the background noise from my interview', ['Timeline: voice isolation']],
  ['isolate the voice in a noisy clip', ['Timeline: voice isolation']],
  ['my takes are at different volumes, even out the voice', ['Timeline: Level dialogue']],
  ['dialogue leveler', ['Timeline: Level dialogue']],
  ['make my voiceover sound professional in one click', ['Timeline: audio presets']],
  ['standardize dialogue', ['Timeline: audio presets']],
  ['set the compressor threshold automatically', ['Timeline: compressor, de-esser and limiter pictures']],
  ['sync my camera audio with my external mic', ['Timeline: Sync audio']],
  ['line up two cameras by sound', ['Timeline: Sync audio']],
  ['where is the gain reduction meter', ['Timeline: compressor, de-esser and limiter pictures']],
  ['my slow motion is choppy', ['Timeline: Smooth slow-mo']],
  ['how do I fix dropped or frozen frames in a video?', ['Dropped-frame repair']],
  ['export without moving the window', ['Timeline: export in the background']],
  ['can I export ProRes camera footage', ['Timeline: export in the background']],
  ['add a compressor to a voice', ['Timeline: compressor, limiter']],
  ['soften harsh s sounds', ['Timeline: compressor, limiter']],
  ['cut my clips to the beat of the music', ['Timeline: cut to the beat']],
  ['how do I make a video from a picture', ['make a video from a picture', 'first frame and last frame']],
  ['how do I buy more credits', ['Buy credits']],
  ['how do I delete a project', ['Home: delete a project']],
  ['rename my project', ['rename a project', 'titlebar left']],
  ['keep the same character in every shot', ['keep a character', 'Library']],
  ['what does Not sent mean on a reference tile', ['Not sent']],
  ['how do I hide the prompt box', ['Prompt box: hide']],
  ['how do I open the timeline', ['Timeline: open, close']],
  ['why does the timeline cover the whole board', ['Timeline: size and resize']],
  ['how do I split a clip in the timeline', ['Timeline: split a clip']],
  ['add a dissolve between two clips', ['Timeline: transitions']],
  ['how do I make a J-cut so the sound starts early', ['split edit']],
  ['slow a clip down to half speed', ['speed, volume, split edit']],
  ['make a layer multiply or screen over the clip under it', ['blend, grain and colour']],
  ['turn a clip black and white', ['blend, grain and colour']],
  ['move the cut between two clips without changing the length', ['roll, slip and ripple']],
  ['add a marker on the timeline', ['Timeline: markers']],
  ['change the timeline frame rate to 30 fps', ['Timeline: settings button']],
  ['how do I connect Claude Desktop to Slates', ['connect Claude', 'Claude Desktop']],
  ['install the Slates Blender add-on from AI tools settings', ['use Slates in Codex, Claude, Antigravity or Blender']],
  ['make images with my ChatGPT account', ['ChatGPT']],
  ['what keyboard shortcuts are there', ['Keys anywhere', 'KEYS AND COMMANDS']],
  ['select all the images in media', ['Media: select cards', 'Keys on Media']],
  ['move pictures to another project', ['Move or copy', 'send media to another project']],
  ['make a folder for my pictures', ['Folders', 'file media into']],
  ['where do my new pictures get saved', ['folder dot', 'Folders']],
  ['generate every shot on the board that has no video yet', ['Generate panel', 'price and generate']],
  ['what is a shot', ['What a Shot is']],
  ['make cheap previews of every shot first', ['Previews', 'cheap previews', 'try ideas cheaply']],
  ['break my script into shots', ['Break into', 'cut it into Shots', 'write the script', 'break script into shots']],
  ['undo a change in the script', ['Script: undo and redo']],
  ['save different versions of a passage', ['sections and versions', 'keep versions']],
  ['the studio agent tab disappeared', ['turn it on or off', 'Studio Agent tab is gone', 'app, files and sign-in']],
  ['does the studio agent cost credits', ['credits and cost']],
  ['can the studio agent think on my claude plan', ['where it thinks']],
  ['how do I use Blender with Slates for a camera move', ['Blender previs']],
  ['block out a shot in 3D with stand-ins and bake a blocking clip', ['3D previs']],
  ['use codex with my chatgpt plan for the studio agent', ['where it thinks']],
  ['how do I connect a plan and install Codex for the Director', ['Director: Connect a plan']],
  ['stop the agent while it is running', ['stop or cancel a run']],
  ['import my own video files', ['import your own files']],
  ['my iphone photos will not import', ['importable file types', 'app, files and sign-in']],
  ['what happens if I close the app while it is generating', ['Recovery', 'close the app during a generation']],
  ['can I use slates offline', ['Offline', 'use Slates offline']],
  ['which video model should I use', ['WHICH MODEL TO USE', 'Which model should I use']],
  ['how many credits per second does seedance cost', ['MODEL REFERENCE TABLE', 'Video Models']],
  ['add a voice to a character', ['voices on items', 'attach a voice']],
  ['use my own voice recording for a voiceover', ['own voice recording', 'Clips and Describe']],
  ['compare two images side by side', ['Compare']],
  ['change something in a picture by describing it', ['Edit box', 'edit a picture', 'edit an image']],
  ['trim a clip to a shorter length', ['Trim & split']],
  ['save a still frame from a video', ['Extract a frame', 'grab a still']],
  ['make a character lip sync to speech', ['lip sync']],
  ['what exactly gets sent to the model', ['See what gets sent']],
  ['change which tab new projects open on', ['General']],
  ['move all my projects to a new computer', ['move to a new computer', 'move projects']],
  ['report a failed generation to support', ['report a failed generation', 'Generation logs']],
  ['point at the export button for me', ['controls you can point at', 'Export']],
  ['how do I pair my phone with Slates Remote', ['Slates Remote pairing']],
  ['how do I change the spend cap for my phone in Slates Remote', ['per-device spend cap']],
  ['how do I save a full resolution photo or MP4 to my phone from Slates Remote', ['Save to phone at full resolution']],
  ['how do I share a guest review link from Slates Remote', ['timestamped comments and guest links']],
  ['how do I record a take with the Slates Remote teleprompter', ['Slates Remote Teleprompter']],
  // Held out while tuning (2026-09-30), then kept so a later heading edit cannot quietly break them.
  ['how do I duplicate a shot', ['Duplicate', 'Shot card strip']],
  ['how do I pin a reference image', ['Pinned', 'pin picker']],
  ['where is the generate button', ['Generate button']],
  ['my generation failed what do I do', ['generation failed', 'generation errors']],
  ['how do I sign out', ['sign in and sign out', 'Account pane']],
  ['change the order of scenes', ['scene header', 'drag to reorder']],
  ['what is the animatic', ['the animatic']],
  ['delete a folder but keep the pictures', ['folder menu', 'delete a folder']],
  ['how do I zoom into the timeline', ['Timeline: zoom']],
  ['make the cards bigger on the board', ['View panel', 'View sizes']],
  ['turn off sound on a video generation', ['video settings', 'Audio inside a video clip']],
  ['how do I rename a board', ['Boards', 'board name']],
  ['remake a winning ad with my own product', ['break a reference ad into shots']],
  ['turn this video into a shot list', ['break a reference ad into shots']],
  ['break down an ad from a Meta Ad Library link', ['break down a reference ad from a link']],
  ['add my product from its shop page link', ['add a product from its page link']],
  ['add the pictures from a shop page to a product I already have', ['fill an item from a product page link']],
  ['put my logo from the Library into the end card layer', ["a layer's values in the inspector"]],
  ['make ad variants with different hooks and one body', ['ad variants']],
  ['compare Meta Ads performance and find the exported video', ['Meta Ads reporting']],
  ['publish a Meta video ad and change the ad set budget', ['Meta Ads publishing']],
  ['publish a paused Google Ads YouTube video from my export', ['Google Ads reporting and YouTube video ads']],
  ['connect TikTok Ads and publish a video ad paused', ['TikTok Ads reporting and paused video ads']],
  ['J-cut between the hook and the body', ['the seam between a hook and the body']],
  ['export several cuts at once', ['Export several cuts', 'Export several timelines']],
  ['export ad variants in several delivery formats', ['variant grid', 'ad variants — the grid', 'delivery formats', 'Export several cuts', 'Export several timelines']],
  ['ten hooks and one body in four formats: how many files, and what do the missing takes cost', ['ad variants — the grid']],
  ['why does exporting my variants again take no time', ['fast variant export', 'segment cache']],
  ['stop a batch export now and retry unfinished files', ['batch export', 'cancel and retry', 'Export several cuts', 'Export several timelines']],
  ['reframe a clip for a delivery format without changing my cut', ['reframe', 'delivery framing']],
  ['where are my export manifest and Meta CSV after restarting', ['manifest and CSV', 'batch history', 'Export several cuts', 'Export several timelines']],
]

let hits = 0
let worst = 0
const misses = []
for (const [question, wanted] of QUESTIONS) {
  const answer = reader.sections(question)
  const tokens = Math.round(answer.length / 4)
  worst = Math.max(worst, tokens)
  // The first section's heading: the `###` under the context `##`, else the `##` itself.
  const heading = (answer.match(/^### (.+)$/m) ?? answer.match(/^## (.+)$/m))?.[1] ?? ''
  const hit = wanted.some((w) => heading.toLowerCase().includes(w.toLowerCase()))
  if (hit) hits++
  else misses.push(`  "${question}"\n    got:  ${heading}\n    want: ${wanted.join(' | ')}`)
  if (tokens > ANSWER_TOKENS) misses.push(`  "${question}": ${tokens} tokens, over ${ANSWER_TOKENS}`)
  if (verbose) console.log(`${hit ? '✓' : '✖'} ${String(tokens).padStart(5)} tok  ${question}\n           → ${heading}`)
}
const index = Math.round(reader.index().length / 4)
const rate = hits / QUESTIONS.length
console.log(`app-manual retrieval: ${hits}/${QUESTIONS.length} first hits (${Math.round(rate * 100)}%), largest answer ${worst} tokens, index ${index} tokens, whole manual ${Math.round(manual.length / 4)} tokens`)
if (rate < FIRST_HIT || misses.some((m) => m.includes(' over '))) {
  console.error(`✖ app-manual retrieval:\n${misses.join('\n')}`)
  process.exit(1)
}
if (misses.length) console.log(`misses (under the ${Math.round(FIRST_HIT * 100)}% floor, reported):\n${misses.join('\n')}`)

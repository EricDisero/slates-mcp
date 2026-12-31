import { BRAIN_ROUTER, ROUTER_ALIASES } from '../prompts/brain.js'
import { defaultModelFor } from '../prompts/model-facts.js'
import { SKILLS } from '../skills/content.js'

// Maps a model id to its prompting guide (frontmatter `name:`), so guidance
// text points at a guide that actually exists.
//
// 🚨 ONE RESOLVER. This was a second hand-typed alias table beside
// `resolveGuideTopic()`, and it had already fallen behind: it knew nothing
// about one seat, so every generation on it was told to read the cost skill
// instead of its own guide. Delegate; the ordering traps (2.5 before seedance,
// seed-audio before seedance, minimax before both) are solved once, there. A
// model with no guide throws: `VIDEO_MODEL_GUIDES` below runs it over the whole
// video roster at load, and slates-api's model-lifecycle check over the registry.
export function promptingSkillFor(model: string): string {
  const guide = resolveGuideTopic(model)
  if (!guide) throw new Error(`No prompting guide resolves for model ${model}: add its prefix to resolveGuideTopic in packages/shared/src/operations/index.ts.`)
  return guide
}

export function resolveGuideTopic(topic: string): string | null {
  const t = topic.trim().toLowerCase()
  if (Object.hasOwn(SKILLS, t)) return t
  // The brain's front door: the Director card and the router (prompts/brain.ts).
  if (ROUTER_ALIASES.includes(t)) return BRAIN_ROUTER
  if (t === 'slates-character-turnaround' || t === 'character-turnaround') {
    return 'slates-character-identity'
  }
  // ⚠️ Previs aliases sit HIGH, before the model-prefix rules below. `dialogue`
  // already resolves to the Seed Audio guide, and `style`/`camera` words are a
  // hair away from the style-prompting and model blocks — anchoring these here
  // keeps a previs ask out of an audio guide.
  if (
    t === 'previs' ||
    t === 'pre-vis' ||
    t === 'previz' ||
    t === 'blocking' ||
    t === 'blockout' ||
    t === 'greybox' ||
    t === 'grey-box' ||
    t === 'graybox' ||
    t === 'blender'
  ) {
    return 'slates-previs-blocking'
  }
  // Fights, above the `anime` style prefix below: a drawn fight has its own guide, and a fight with no style named gets the
  // photoreal one, whose first lines point a drawn fight to the other. Asking for real people wins over a drawn word ("not
  // anime"). A fight's previs, music, sound or captions is not a question about fighting, so it goes on to its own guide.
  if (/\b(fight|fights|fighting|martial[- ]arts|brawl)\b/.test(t) && !/\b(pre-?vi[sz]|blocking|music|sounds?|sfx|captions?|subtitles?)\b/.test(t)) {
    if (/\b(photo-?real(istic)?|live[- ]action|real people)\b/.test(t)) return 'slates-fight-photoreal'
    return /\b(anime|animat(ed|ion)|cartoons?|comics?|manga|manhwa|ghibli|drawn|cel[- ]shaded|2-?d)\b/.test(t) ? 'slates-fight-anime' : 'slates-fight-photoreal'
  }
  // Timeline craft: placing transitions, and the cutting pass (trim, roll, slip, J- and L-cuts).
  if (t === 'transition' || t === 'transitions' || t === 'dissolve' || t === 'crossfade' || t === 'wipe') return 'slates-transitions'
  // Starting from a finished ad: the breakdown and the remake.
  if (t === 'remake' || t === 'reference ad' || t === 'reference-ad' || t === 'breakdown' || t === 'break down') return 'slates-storyboard-from-script'
  if (t === 'cut' || t === 'cuts' || t === 'cutting' || t === 'editing' || t === 'pacing' || t === 'trim' || t === 'j-cut' || t === 'l-cut' || t === 'split-edit' || t === 'split edit') return 'slates-cuts'
  if (['variants', 'variant', 'ad-variants', 'ad variants', 'hook variants', 'variant grid', 'variant-grid'].includes(t)) return 'slates-ad-variants'
  if (['captions', 'caption', 'subtitles', 'subtitle', 'transcribe', 'transcript', 'transcription'].includes(t)) return 'slates-captions'
  // `motion-graphics` is HyperFrames' own guide, matched by name before these aliases.
  if (['motion', 'motion-layers', 'motion layers', 'layers', 'html-clip', 'html clip', 'lower-third', 'lower third', 'end-card', 'end card'].includes(t)) return 'slates-motion'
  if (t === 'camera' || t === 'camera-moves' || t === 'camera moves' || t === 'shot-list' || t === 'shot list') {
    return 'slates-camera-language'
  }
  // The cinematic-look catalogue: light, exposure, grade, what a lens does to the
  // picture, imperfection. Above the model prefixes like the blocks before it;
  // `camera` stays with camera-language, `lens` and `lighting` are look words.
  if (
    t === 'cinematic' ||
    t === 'cinematic-look' ||
    t === 'cinematic look' ||
    t === 'film-look' ||
    t === 'film look' ||
    t === 'look' ||
    t === 'lighting' ||
    t === 'light' ||
    t === 'exposure' ||
    t === 'grade' ||
    t === 'grading' ||
    t === 'color-grade' ||
    t === 'colour-grade' ||
    t === 'silhouette' ||
    t === 'lens' ||
    t === 'lenses' ||
    t === 'realism' ||
    t === 'natural-light' ||
    t === 'natural light' ||
    t === 'too-perfect' ||
    t === 'imperfection'
  ) {
    return 'slates-cinematic-look'
  }
  if (t === 'blocking-to-prompt' || t === 'previs-prompt' || t === 'reference-video' || t === 'video-to-video' || t === 'v2v') {
    return 'slates-blocking-to-prompt'
  }
  if (t === 'dialogue-blocking' || t === 'dialogue blocking' || t === '180-rule' || t === 'eyelines' || t === 'seating') {
    return 'slates-dialogue-blocking'
  }
  if (t === 'restyle' || t === 're-style' || t === 'style-swap' || t === 'style swap' || t === 'style-variants') {
    return 'slates-restyle-from-blocking'
  }
  if (
    t === 'model-selection' ||
    t === 'model selection' ||
    t === 'which-model' ||
    t === 'which model' ||
    t === 'routing' ||
    t === 'model-routing'
  ) {
    return 'slates-model-selection'
  }
  if (t.startsWith('nano-banana')) return 'slates-prompting-nano-banana-3'
  if (t === 'sunburst' || t === 'flare' || t.startsWith('gpt-image') || t.startsWith('gpt image')) return 'slates-prompting-gpt-image-2-6'
  if (t.startsWith('flux')) return 'slates-prompting-flux-3'
  if (t.startsWith('seedream')) return 'slates-prompting-seedream-5-5'
  if (t.startsWith('omni-flash') || t.startsWith('gemini-omni') || t === 'omni flash') return 'slates-prompting-omni-flash'
  if (t.startsWith('happywan') || t.startsWith('happy-wan') || t === 'alibaba-happy-wan' || t === 'black-falcon' || t.startsWith('wan') || t === 'alibaba-wan-3.0') return 'slates-prompting-happywan'
  if (t.startsWith('magi')) return 'slates-prompting-magi-2'
  // Every Muse Video 2 seat and cost key (`muse-video-2-edit`, `muse-video-2-v2v-20s`); not `museum`.
  if (t === 'muse' || t.startsWith('muse-') || t.startsWith('muse video') || t.startsWith('meta-muse') || t === 'meta muse') return 'slates-prompting-muse-video-2'
  // MiniMax H3 — both seats share one skill. Placed BEFORE the seed/seedance
  // block for the same reason seed-audio is: no prefix collision exists today,
  // but a `minimax-*` id must never fall through to a Seedance guide.
  if (
    t.startsWith('minimax') ||
    t.startsWith('hailuo') ||
    t === 'h3' ||
    t.startsWith('h3-')
  ) {
    return 'slates-prompting-minimax-h3'
  }
  if (t === 'edit-video' || t === 'video-edit' || t === 'edit video' || t === 'video edit') return resolveGuideTopic(defaultModelFor('video', 'edit'))
  if (
    t === 'kling' ||
    t.startsWith('kling-v4.5') ||
    t.startsWith('kling-4.5') ||
    t.startsWith('kling-v4-5') ||
    t.startsWith('kling-4-5') ||
    t === 'kling 4.5' ||
    t === 'kling 4.5 preview'
  ) {
    return 'slates-prompting-kling-v4-5'
  }
  // Audio — TTS seats FIRST (seed-tts-3 BEFORE seedance because it starts with "seed"),
  // then seed-audio, then eleven-sfx.
  if (
    t.startsWith('seed-tts') ||
    t === 'seed tts' ||
    t === 'tts' ||
    t === 'text-to-speech' ||
    t === 'text to speech' ||
    t === 'voiceover' ||
    t === 'voice'
  ) {
    return 'slates-prompting-seed-tts-3'
  }
  if (t.startsWith('inworld')) {
    return 'slates-prompting-inworld-tts'
  }
  // seed-audio BEFORE the seedance check: "seed-audio" also starts with "seed",
  // and falling through would hand the video guide to the audio model (the
  // exact class of aliasing bug this comment block warns about). `dialogue`
  // stays here: dialogue inside a SCENE is what seed-audio is for, while a
  // single voice saying a single line is the TTS seat above.
  if (
    t.startsWith('seed-audio') ||
    t === 'seed audio' ||
    t === 'audio' ||
    t === 'dialogue'
  ) {
    return 'slates-prompting-seed-audio'
  }
  if (t.startsWith('eleven') || t.startsWith('elevenlabs') || t === 'sfx' || t === 'sound-effects' || t === 'sound effects') {
    return 'slates-prompting-elevenlabs'
  }
  // ⚠️ 2.5 BEFORE the generic `seedance` prefix — the same ordering trap as
  // seed-audio-before-seedance above. 2.0 is matched by its number, and a bare
  // `seedance` opens the 2.5 guide.
  if (
    t.startsWith('seedance-2.5') ||
    t.startsWith('seedance-25') ||
    t.startsWith('seedance-2-5') ||
    t.startsWith('seedance2.5') ||
    t === 'seedance 2.5'
  ) {
    return 'slates-prompting-seedance-2-5'
  }
  if (/^seedance[- ]?2[.\-]?6(?:\b|$)/.test(t)) return 'slates-prompting-seedance-2-6'
  if (/^seedance[- ]?2(?:[.\-]0)?(?:-|$)/.test(t)) return 'slates-prompting-seedance'
  if (t.startsWith('seedance')) return 'slates-prompting-seedance-2-5'
  // Style names → the per-style prompting guide (photoreal/anime/painterly/
  // 3d-render across Seedance/Kling/Nano Banana). Matches the style-library ids plus
  // the obvious spellings users type.
  if (
    t === 'style' ||
    t === 'styles' ||
    t.startsWith('photoreal') ||
    t.startsWith('anime') ||
    t.startsWith('painterly') ||
    t === '3d-render' ||
    t === '3d render' ||
    t === 'comic'
  ) {
    return 'slates-style-prompting'
  }
  return null
}

// Per-model PROMPTING TIPS — the short, curated, FREE prompting guidance.
// SINGLE SOURCE OF TRUTH: this file. Nothing downstream authors tips copy (no
// hand-written tips JSX or prose anywhere — that's how the Omni Flash modal shipped
// showing another model's tips under a Kling title).
//
// WHERE IT RENDERS (changed 2026-08-10): exactly one place, the generated page
// https://slates.video/docs/prompting, emitted by slates-web
// scripts/build-llm-docs.mjs via scripts/llm-docs/extract-tips.ts. It used to
// render inside the desktop app's Settings modal — 92 cards, 12 families,
// two-up, in a 448px drawer. It is documentation, so it lives on the web; the
// app links to it. Do not add an in-app renderer back (slate/CLAUDE.md →
// Prompting-tips SSOT).
//
// A NEW ENTRY NEEDS A READING GROUP. extract-tips.ts owns the order the page
// lists families in; a key that appears in no group ships in this package and
// renders on no page. The generator warns, it does not fail — check the
// `npm run build:llm-docs` output.
//
// Relationship to the skills: packages/shared/skills/slates-prompting-*.md
// are the LONG-FORM agent guidance; these tips are the curated end-user
// subset of the same knowledge. When a skill's rules change, update the
// matching entry here in the same pass. Keys are model FAMILIES — the
// desktop maps concrete model ids to a family key with its MODEL_REGISTRY
// helpers (the runtime truth for ids lives in slate/src/shared/pricing.ts).
//
// Cards whose content is ALSO doctrine (not just model trivia) compose their
// copy from skills/_partials/*.md via PARTIALS rather than restating it. The
// NANO_BANANA reference card is why: it shipped "label every role" — retired
// doctrine — for thirteen months after the reversal, in the same package as
// the rule forbidding it. Hand-sync didn't merely drift, it survived a
// reversal. Add a short partial; don't hand-copy a rule into a card.

import { PARTIALS } from './partials.generated.js'

export interface PromptingTipCard {
  heading: string
  /** Monospace example line(s). \n renders as a line break. */
  example?: string
  note: string
  /** Render highlighted as a critical/mandatory card. */
  critical?: boolean
}

export interface PromptingTipsEntry {
  /** Family label for the modal title ("Prompting Tips — {label}"). */
  label: string
  /** Intro paragraphs above the cards. */
  intro: string[]
  /** Two columns of tip cards. */
  columns: [PromptingTipCard[], PromptingTipCard[]]
  /** Footer callout paragraphs. */
  footer?: string[]
}

export type PromptingTipsKey =
  | 'seedance'
  | 'seedance-2-5'
  | 'seedance-2-5-edit'
  | 'seedance-2-6'
  | 'kling-4-5'
  | 'omni-flash'
  | 'omni-flash-edit'
  | 'minimax-h3'
  | 'happywan'
  | 'muse-video-2'
  | 'magi-2'
  | 'nano-banana'
  | 'gpt-image-2-6'
  | 'seedream-5-5'
  | 'seed-audio'
  | 'eleven-sfx'
  | 'seed-tts-3'
  | 'inworld-tts-2'

const SEEDANCE: PromptingTipsEntry = {
  label: 'Seedance 2.0',
  intro: [
    'Seedance 2.0 is a multimodal director: it reads your text, images, video and audio at once and splits them into a "spatial layer" (what is in frame) and a "temporal layer" (how it changes). So a good prompt is an engineering-style instruction, not a piece of copywriting. Audio is always generated alongside video at no extra cost.',
    "ByteDance's official advanced formula has 8 slots: precise subject + action details + scene/environment + lighting & color tone + camera movement + visual style + image quality + constraints. Sweet spot 60-150 words for a single shot, longer for multi-shot.",
  ],
  columns: [
    [
      {
        heading: 'Pin the subject in the first sentence',
        example: 'A matte black earbud case sits on a polished obsidian surface...',
        note: "The first 20-30 words are the identity anchor. If the subject isn't locked in immediately, Seedance will hallucinate new subjects mid-generation.",
      },
      {
        heading: 'Shot 1 / Shot 2 / Shot 3 — never time stamps',
        example: 'Shot 1: Side shot of the alley; the man slowly starts running.\nShot 2: He knocks over a fruit stand; the camera shakes and cuts to his face.\nShot 3: He climbs a low wall; the camera pulls back onto the empty street.',
        note: 'ByteDance: write a "Shot 1 / Shot 2 / Shot 3" storyboard in the order events occur, then merge it into one prompt. Do NOT write "At 4 seconds" or "0:00–0:03" and do not set per-shot durations — Seedance 2.0 does not respond to timestamps at all, and forcing them "may lead to abnormal generation results." Let the plot set the pacing. (Seedance 2.5 is the exception: it does read integer-second timestamps.)',
        critical: true,
      },
      {
        heading: 'Order inside each shot',
        example: 'camera move → action + expression → position change → audio',
        note: "ByteDance's recommended per-shot order. Lead with the camera (\"slowly push in from a wide shot\", \"fixed camera position\", \"cut to...\"), then what the subject does, then where they end up, then the sound.",
      },
      {
        heading: 'Lighting is a top quality lever',
        example: 'One tungsten lamp on the desk is the only light. It catches the left side of her face; the room behind her falls to black.',
        note: 'Name one source, where it sits, what it lights and what stays dark. Lighting has its own slot in the official formula: put it before or beside the subject.',
      },
    ],
    [
      {
        heading: 'Standard camera terms — including shot size',
        example: 'medium shot · close-up · wide shot · slow push-in · smooth lateral tracking · fixed shot',
        note: 'ByteDance: the model has a strong understanding of camera terminology, so use it directly — this is an open vocabulary, not a fixed list, and shot size counts as camera direction. Only ONE camera movement per shot: asking for push, pull, pan and move at once increases image instability.',
      },
      {
        heading: 'Slow, gentle, continuous movement',
        example: 'slowly raise a hand · quickly turn the head · walk slowly · sit down naturally with the motion',
        note: 'Official rule: name the body part and quantify range, speed and force — and prefer small continuous movement over sprints, big jumps and violent rolls. Slow motion can be asked for in plain words.',
      },
      {
        heading: 'Externalize emotion',
        example: '❌ she looks very sad\n✅ head lowering, shoulders trembling slightly, eyes reddening, fingers clutching the corner of her clothing',
        note: 'Replace abstract emotion words with the physical detail that shows them. This is the single highest-leverage habit in ByteDance\'s guide — the model renders bodies, not adjectives.',
      },
      {
        heading: 'Nobody holds still',
        example: '❌ she screams, mouth open\n✅ she yells at him with both hands up, grabs the dash as the car snaps sideways, then slaps his shoulder twice',
        note: PARTIALS['living-performance-short'],
        critical: true,
      },
      {
        heading: 'Separate camera from subject motion',
        example: 'The earbud rises smoothly. The camera tracks upward.',
        note: 'Two different sentences. Mixing them ("the camera speed ramps as the earbud rises") is a common cause of shaky, glitchy output.',
      },
      {
        heading: 'Images, clips and audio in ONE generation',
        example: 'Marcus (image 1) performs the motion from video 1 and uses the voice timbre from audio 1.',
        note: 'Attaching a clip does NOT mean "edit this clip". A video or audio attachment is a REFERENCE, numbered in the rail exactly like an image, and it sits alongside your images in the same generation — the composer cites them as "image N", "video N", "audio N", in rail order, and shows you the exact sentence before you press Generate. Reorder the tiles to change what those numbers mean. To actually rewrite a clip, use Edit with AI instead — that is a different, deliberate choice. EACH MODALITY IS NUMBERED SEPARATELY, from 1 — two images and one clip are "image 1", "image 2" and "video 1", never a single running count, so an audio reference is "audio 1" no matter how many images sit in front of it.',
        critical: true,
      },
      {
        heading: 'Give a character a voice',
        example: 'Sarah (image 1) uses the voice timbre from audio 1. She says, "We open in ten minutes."',
        note: 'An audio reference can mean five different things to Seedance — music, dialogue, voice, tone or timbre — so SAY WHICH. Name it as the voice timbre and the clip supplies the voice while your prompt supplies the words; leave it unroled and the model falls back to dialogue, re-transcribes the clip and speaks ITS words instead (a real take came back as "a map called Slates" for "an app called Slates"). Bind each speaker in a sentence rather than by attachment order — position carries nothing: "Images 1-2 are Character 1 and correspond to Audio 1; Images 3-4 are Character 2 and correspond to Audio 2." Verbatim from ByteDance. Audio-alone works on 2.5; on 2.0 pair it with at least one image or video.',
        critical: true,
      },
      {
        heading: 'Multi-character shots — forbid twins',
        example: 'Throughout the video, characters with completely identical appearance, clothing, and accessories are prohibited. Do not generate duplicate avatars or a twin effect.',
        note: 'With several characters in frame, Seedance can render the same person twice. ByteDance\'s fix: bind each character to its image ("Marcus (image 1)"), append that constraint verbatim at the end, and prefer single-person reference photos. On 2.0, stability drops past 4 reference people, so compose a group still first; 2.5 stays stable up to about 8.',
      },
    ],
  ],
  footer: [
    'Say how the picture looks, not how good it is: the light source, what falls dark, the grain. Skip "8K / masterpiece / trending on artstation." Seedance has no negative-prompt field, so constraints go inline: "keep it subtitle-free", "do not generate a logo", "do not generate a watermark".',
    'Style block at the end: one primary anchor plus 2-3 supporting details. End with "Single continuous take" if you want one shot with no cuts. Never write "no cut" or "seamless transition" — those aren\'t in the training vocabulary.',
    'Multi-modal: up to 9 images, 3 videos and 3 audio references — 12 files in total, with the reference video capped at 15 seconds combined and the audio at 15. An audio reference on 2.0 needs at least one image or video alongside it (2.5 accepts audio on its own). Cite them by type and index — "Zhang San@Image 1", or the "Marcus (image 1)" form Slates composes from your @mentions. Never cite an asset ID instead of the image number; the model can\'t associate the two. Max length: 4,000 characters.',
    'A reference VIDEO changes the price: it bills input seconds PLUS output seconds, summed across every clip attached. Two 5-second references on an 8-second generation bills 18 seconds, not 8. The Generate button and the duration menu both show that total before you commit. Over the cap is refused rather than trimmed, precisely so you are never charged for a clip the model never saw.',
    'Don\'t cross-pollinate image-model syntax: named lenses, apertures and film stocks ("85mm f/1.4", "Kodak Portra 400") are a Nano Banana lever and a Seedance anti-pattern. Translate them into shot size, depth of field and colour tone instead.',
  ],
}

/** The 2.0 tip that 2.5 REVERSES — 2.0 ignores timestamps, 2.5 acts on them.
 *  Matched by heading so the 2.5 entry drops it rather than contradicting it. */
const SEEDANCE_NO_TIMESTAMPS_HEADING = 'Shot 1 / Shot 2 / Shot 3 — never time stamps'

const SEEDANCE_25: PromptingTipsEntry = {
  ...SEEDANCE,
  label: 'Seedance 2.5',
  intro: [
    'Seedance 2.5 supports takes up to 30 seconds, up to 30 image references plus 10 video and 10 audio references, audio-only references and integer-second timestamps. Both 2.0 and 2.5 can generate directly at native 4K with Pro. Choose 2.5 to cut with 480p drafts and finish approved takes at 1080p or 4K.',
    "ByteDance's official advanced formula has 8 slots: precise subject + action details + scene/environment + lighting & color tone + camera movement + visual style + image quality + constraints. Sweet spot 60-150 words for a single shot, longer for multi-shot.",
  ],
  columns: [
    [
      {
        heading: 'Do not write edit instructions here',
        example: '\u274c a wide shot of the workshop, remove the tripod\n\u2705 the workshop bench, clear and uncluttered',
        note: 'With a reference video attached, "add", "insert", "remove", "delete", "modify", "replace", "change", "extend" and "continue" make Seedance 2.5 treat the request as a video EDIT, and it then fails on constraints it never set — after the job has queued. Describe the finished frame instead. To actually edit a clip, attach it and pick Seedance 2.5 Edit.',
        critical: true,
      },
      {
        heading: 'Timestamps work here — they do not on 2.0',
        example: '0-3 seconds: he steps off the curb, rain starting.\n3-7 seconds: headlights sweep across him; he turns.\n7-15 seconds: he runs; the camera falls behind.',
        note: PARTIALS['seedance-25-timestamps-short'],
        critical: true,
      },
      ...SEEDANCE.columns[0].filter((t) => t.heading !== SEEDANCE_NO_TIMESTAMPS_HEADING),
    ],
    [
      {
        heading: '720p is not the cheap one here',
        example: '30s \u00b7 720p \u00b7 Seedance 2.5 Face = 489 credits\n15s \u00b7 1080p \u00b7 Seedance 2.0 Face = 411 credits',
        note: 'Length affects the price. Try 4–8 seconds while finding the shot. For a take you can finish later, select Draft before generating and save the 480p proxy. The finish quote covers the whole source at the chosen resolution, including referenced video, even if the cut uses only a few seconds. The draft and final are billed separately.',
        critical: true,
      },
      {
        heading: 'Audio-only references',
        example: 'Reference the timbre in audio 1 to generate...',
        note: '2.5 accepts an audio reference on its own — a voice line, a music bed, a room tone — with no image or video alongside it. 2.0 could not. Audio references never cost extra on any Seedance row.',
      },
      ...SEEDANCE.columns[1],
    ],
  ],
  footer: [
'30 image references is a budget, not a target — 2-4 strong references still beat both extremes, one per role. ByteDance\'s own ceilings for 2.5: 1-8 subjects bound by image reference stay stable (9-12 works but needs re-rolls), 1-5 subjects bound by video or audio reference, and 5-10 seconds is the sweet spot for a reference clip. Unlike 2.0, a multi-view turnaround sheet can be a single subject reference here — past 5 subjects, go back to one view per image. The larger budget is for long multi-shot takes and for video plus audio references alongside images.',
    'A reference VIDEO bills input seconds PLUS output seconds, and 2.5 accepts references up to 30s combined — so a 20-second reference driving a 20-second output bills 40 seconds. On a Face row the reference counts as at least as long as the output: a 5-second reference on a 20-second output bills 40 seconds, not 25. With Face off, it counts as at least two thirds of the output: a 5-second reference on a 15-second output bills 25 seconds, not 20. The Generate button shows the total.',
    ...(SEEDANCE.footer ?? []).slice(0, 2),
    'Frames and reference images stay mutually exclusive, and on a first/last-frame generation Seedance 2.5 chooses the aspect ratio itself — the ratio control shows "Adaptive" because the start frame decides the shape.',
  ],
}

const SEEDANCE_26_TIPS: PromptingTipsEntry = {
  label: 'Seedance 2.6 and 2.6 Flash',
  intro: ['Seedance 2.6 renders up to native 4K (Pro). Flash costs less per second and renders up to 1080p. Neither has Draft Mode: make drafts on Seedance 2.5.'],
  columns: [[
    {
      heading: 'Give each reference a job',
      example: 'Use Image 1 for the courier, Video 1 for the dolly move, and Audio 1 for her voice.',
      note: 'Number images, videos and audio separately. Spell out which subject or property each reference controls.',
    },
  ], [
    {
      heading: 'Block the action in whole-second beats',
      example: '0–2 seconds: she turns into the alley with the parcel. 2–5 seconds: she stops, and the camera settles beside her.',
      note: 'Name what visibly changes in each beat. If you supply a start or end frame, let the frame set the shape.',
    },
  ]],
  footer: [
    'With Face on and a reference attached, words like add, remove, replace, change, extend or continue can turn a new take into an edit, which then fails. Describe the finished shot instead.',
    'A reference VIDEO bills its seconds plus the output. A short one counts as at least two thirds of the output, or the full output with Face on: a 2-second reference on a 30-second take bills 50 seconds, or 60 with Face. The Generate button shows the total.',
  ],
}

const SEEDANCE_25_EDIT: PromptingTipsEntry = {
  ...SEEDANCE_25,
  label: 'Seedance 2.5 Edit',
  intro: [
    'Seedance 2.5 Edit changes an existing clip: attach the clip, describe only what should be different, and the original motion, framing and timing are kept. Alongside Muse Video 2 Edit, it accepts clips up to 30 seconds (4 to 30s, against 3-15s on Omni Flash Edit) and adds up to 5 reference or mask images.',
    'Output length and aspect ratio follow the SOURCE clip, so there is no duration or ratio control — the clip you attach is the quote. Output is 480p, 720p (the default), 1080p or, with Pro, 4K, with native audio.',
  ],
  columns: [
    [
      {
        heading: 'Name the change, keep the rest',
        example: 'Strictly edit the clip, and change the blue jacket from navy to red.',
        note: 'The clip already carries its composition, motion, timing and performance — re-describing them fights the model. Say the change as "from A to B" rather than as an outcome: naming what it currently is tells the model what to overwrite. One change per pass; chain passes for compound edits. Never write "reference the video" in an edit: that phrasing gets the request re-read as a fresh generation inspired by your clip instead of an edit of it.',
        critical: true,
      },
      {
        heading: 'Scope the edit in time',
        example: 'Change the man\'s action from drinking coffee to mopping the floor from 4-6 seconds, and leave the rest of the clip unchanged.',
        note: PARTIALS['seedance-25-timestamps-short'],
        critical: true,
      },
      {
        heading: 'Turn Face on when a face is visible',
        note: 'Without Face, Seedance refuses a clip that shows a human character. Choose it so the edit can run, not for its price. Editing has no consented real-person option.',
        critical: true,
      },
      {
        heading: 'An edit costs about 1.2x a generation',
        note: 'A Seedance edit bills at twice the reduced video-reference rate, so a 20-second edit costs about 1.2x a 20-second generation. Read the number on the Generate button rather than reasoning from the generation rate.',
      },
    ],
    [
      {
        heading: 'When to use it instead of the others',
        note: 'Reach for it when you need up to 5 reference or mask images on a 4-30s clip (or Face-enabled character edits). Inside 3-15s, choose Omni Flash Edit for prompt-only footage-synced edits, or Muse Video 2 Edit (4-30s) when supplying reference audio or choosing a different output length.',
      },
      {
        heading: 'It edits the audio too',
        example: 'Only edit the man\'s dialogue: change it to "Don\'t come over here," in an American accent. Keep everything else unchanged.',
        note: 'The same engine rewrites what is heard while the picture stays put — change a line, change an accent, translate the dialogue and re-fit the lip movement, or strip and replace music and sound effects. Priced like any other edit, on the source clip\'s length.',
      },
      {
        heading: 'Up to 5 reference images',
        note: 'Attach character sheets, replacement props or Video Brush masks alongside the clip for identity-locked edits.',
      },
    ],
  ],
  footer: [
    'Trim before you edit, not after: the bill is the source clip\'s length rounded up, so a 30-second clip you only needed 8 seconds of costs nearly four times what it had to.',
    'Clips under 20 seconds edit most reliably. Up to 30 is accepted, and the returned clip can land within about a third of a second of the source length — only transition frames are compressed, nothing is cut.',
  ],
}

const KLING_4_5: PromptingTipsEntry = {
  label: 'Kling 4.5 Preview',
  intro: [
    'Kling 4.5 Preview renders 3–45 second takes in a single pass with native stereo dialogue, music and sound effects included. Start with 480p Draft Mode to test staging and motion cheaply, then finish keepers at 1080p in the same sitting before the draft countdown runs out.',
    'Text-to-video (six ratios), or image-to-video from a start frame, an end frame, or both (the start frame sets the aspect ratio, else the end frame). Or reference images of your characters, places, props and products, with any of the six ratios. Frames and reference images do not go together. No reference video or audio in preview.',
  ],
  columns: [
    [
      {
        heading: 'Write in order: Subject → Action → Camera → Sound',
        example: 'A rooftop courier in a yellow raincoat leaps across wet slate tiles. Camera tracks sideways at roof height, holding a beat as her boots skid. Sound: driving rain, wet sole slap, distant train horn.',
        note: 'Put what is on screen and what it does first, then the camera path and sound. Keep beats concrete and observable; end with inline exclusions like "no on-screen text, no subtitles, no watermark".',
        critical: true,
      },
      {
        heading: 'Cite boundary frames as @image_1 and @image_2',
        example: 'Camera pushes slowly into @image_1 as embers drift across the alley, settling cleanly onto @image_2.',
        note: '@image_1 is the start frame and @image_2 is the end frame. A prompt is optional with a start frame alone, and required whenever an end frame is attached.',
        critical: true,
      },
      {
        heading: 'Cite reference images as @Image1, @Image2 and say what each one is',
        example: 'The courier from @Image1 rides the scooter from @Image2 through the night market in @Image3.',
        note: 'Reference images keep a character, place, prop or product the same across the clip. Give every image one job in the prompt. A prompt is required. The clip can open on a collage of your images: ask for one second more, then trim to the first clean frame. Trimming is free.',
        critical: true,
      },
      {
        heading: 'Draft at 480p, finish keepers at 1080p right away',
        note: 'Draft Mode saves money from 2+ takes onward (finishing bills the full 1080p rate separately). Live drafts expire quickly (about an hour), so watch the live countdown on the take and finish keepers in the same sitting.',
        critical: true,
      },
    ],
    [
      {
        heading: 'Timed beats or one continuous shot',
        example: 'Joined by hard cuts. Shot 1, 0-5s: ... Shot 2, 5-10s: ...',
        note: 'Write simple story beats for loose scenes, or gap-free timed shots ("joined by hard cuts") for multi-cut pacing. For an unbroken take, explicitly write "one continuous shot with no cuts".',
      },
      {
        heading: 'Dialogue in quotes with speaker and delivery',
        example: 'The mechanic (raspy British voice, calm, measured pace) says: "Hold the torch steady."',
        note: 'Put spoken lines in quotation marks, name the speaker by role or appearance, and state accent, tone and pace next to the line. Write speech in its target language; keep one speaker at a time.',
      },
      {
        heading: 'Fights: real people move naturally, anime goes ultra fast',
        note: 'Real people: write the moves as one flowing chain with no times on them, say "natural human speed, never sped up", and keep the camera level. Anime: lock the look on line 1 (e.g. "2D hand-drawn TV anime, flat cel shading, clean black ink line art, no 3D render"), write both fighters acting simultaneously (never turn-based), demand real-time speed with no slow motion, and make every heavy hit crack or move the room.',
      },
    ],
  ],
  footer: [
    'No separate negative prompt field: write exclusions inline ("no subtitles, no on-screen text, no watermark, no background music").',
    'Audio is always generated and included in the price. To add your own music track on the timeline, end with "Audio: no background music. Sound effects and ambience only."',
  ],
}

const OMNI_FLASH: PromptingTipsEntry = {
  label: 'Gemini Omni Flash 1.2',
  intro: [
    'Gemini Omni Flash 1.2 renders 720p natively, with 1080p and 4K as upscales, and native synced audio included — dialogue, SFX, and ambient generate WITH the video at no extra cost. 3-15s, 16:9 or 9:16. Text-to-video, a start frame with an optional last frame (10s or less with a last frame), or references: up to 6 images, and reference videos of 3s or less, three on a clip of 10s or less and one on 11-15s. A last frame never mixes with references, and there are no audio references.',
  ],
  columns: [
    [
      {
        heading: 'Ask for one shot',
        example: 'In a single continuous shot, ...',
        note: 'By default it cuts between a few shots of its own. Say "single continuous shot" or "no scene cuts" when you want one.',
        critical: true,
      },
      {
        heading: 'Structure like a shot brief',
        example: 'subject + action + setting + camera + lighting + tone',
        note: 'Descriptive prompts are fine for generation (the short-prompt rule is edit-only).',
      },
      {
        heading: 'Dialogue',
        example: 'The barista says, "Your usual?"',
        note: 'Audio is prompt-driven — there are no audio parameters. Dialogue in quotes.',
      },
      {
        heading: 'Sound in plain language',
        example: 'rain patters on the tin roof · distant traffic hum',
        note: 'Describe sounds directly in the prose — no SFX: prefix needed.',
      },
      {
        heading: 'Time the beats',
        example: 'After 3 seconds, a woman enters the scene.',
        note: 'Plain words place an event in time, which matters more on a 15s clip; a timecode form ([0-5s] ..., [5-10s] ...) works too.',
      },
    ],
    [
      {
        heading: 'Say what each input is for',
        example: 'The man in image 1 walks into the cafe from image 2...',
        note: 'Describe each image\'s or video\'s role in plain words: it reads no bracket tags. Up to 6 reference images, at most 3 per character and 2 characters. A reference video carries a likeness only; its sound is ignored.',
      },
      {
        heading: 'Negatives as plain instructions',
        example: 'Do not show text.',
        note: 'No negative-prompt field — write what to avoid as a direct instruction.',
      },
      {
        heading: 'Know its role',
        note: 'Drafts and audio in one pass; H3 and H3 Max Turbo cost less per second. For hero shots, start on Seedance 2.5, the default.',
      },
    ],
  ],
}

const OMNI_FLASH_EDIT: PromptingTipsEntry = {
  label: 'Omni Flash 1.2 Edit',
  intro: [
    'Omni Flash 1.2 Edit changes what the prompt names in an existing 3-15s clip, footage-synced — prop, effect, environment, and lighting swaps. Prompt + source clip only: no reference images (identity swaps that need refs → Seedance 2.5 Edit). 720p output by default, 1080p and 4K as upscales; voice editing unsupported.',
  ],
  columns: [
    [
      {
        heading: 'One short change — MANDATORY',
        example: 'Small magical flames appear on his fingertips when he snaps his fingers, and vanish when he blows on them. Keep everything else the same.',
        note: "Google's own doc: simple prompts work best; overly descriptive prompts cause unintended changes. Long \"keep every frame identical\" preambles make drift WORSE. One change, then the magic phrase.",
        critical: true,
      },
      {
        heading: 'Always end with the preservation phrase',
        example: '...Keep everything else the same.',
        note: 'The one documented preservation lever. Every edit prompt ends with it.',
      },
      {
        heading: 'Never name objects as metaphors',
        example: '❌ a candle-like flame  →  ✅ small magical flames on his fingertips',
        note: '"Candle-like" renders a literal candle in his hand. Describe the effect itself.',
      },
    ],
    [
      {
        heading: 'One effect on an action already in the clip, never a chain of cues',
        example: '❌ ...appears WHEN he calls it, perches AS he walks',
        note: "Beat-by-beat stage directions cued to moments in the footage hard-fail the request. Collapse to one continuous action; the model syncs it to the footage's own motion.",
      },
      {
        heading: 'Frame effects as harmless VFX',
        example: '❌ his fingertips catch fire  →  ✅ magical flames appear on his fingertips',
        note: "Google's safety filter is strict about harm-to-person phrasing. Magical/harmless framing passes.",
      },
      {
        heading: 'Expect a possible tail artifact',
        note: "Occasional jitter or a doubled final speech beat in the last ~0.5s. Trim the tail on the timeline — don't burn a re-roll on it.",
      },
    ],
  ],
  footer: [
    'Ship via segment-splice: edit only the seconds where the change happens (Trim / Split first), then splice back over the original on the timeline with the original audio underneath. Chain edits one change at a time — each edit saves as a new clip linked to its parent.',
  ],
}

const GPT_IMAGE_26: PromptingTipsEntry = {
  label: 'GPT Image 2.6',
  intro: [
    'Two models at the same price: Flare is the faster one; Sunburst is the better-quality one, and slower. Explore on Flare, finish on Sunburst.',
    'The most reliable model for readable text, ordered panels, designed graphics and exact placement. For photoreal people and video start frames, use Seedream 5.5, the default image model.',
  ],
  columns: [
    [
      {
        heading: 'Name each reference where it is used',
        example: 'The woman from image 1 cooks on a rocky summit, lit and graded like image 2.',
        note: PARTIALS['reference-tips-short'],
      },
      {
        heading: 'Quote text that must render',
        example: 'the word "SLATES" once in small plain letters on the left chest',
        note: "Quoted strings render most reliably. Describe a font's feel, never its name, and keep on-image text under about 30 words.",
      },
      {
        heading: 'Set the quality tier on purpose',
        example: 'low · medium · high · xhigh · max',
        note: 'High is the everyday tier and max costs about four times as much. Medium is cheap enough to draft on; go past high only when tiny type or a finished frame needs it.',
      },
    ],
    [
      {
        heading: 'The look: describe what the camera sees',
        example: 'She is close to a silhouette: her face falls into deep shadow.\nThe sky around the sun burns out to white.',
        note: PARTIALS['cinematic-tips-short'],
        critical: true,
      },
      {
        heading: 'Describe the frame, or swap into one you own',
        example: 'Dark hiking trousers. The only things on the rock are the stove and the pan.\nTake image 1 and change only the character to the character in image 2.',
        note: PARTIALS['cinematic-routes-short'],
      },
    ],
  ],
}

const SEEDREAM_55: PromptingTipsEntry = {
  label: 'Seedream 5.5',
  intro: [
    'The default image model, for anything that must look real: people, places, products, and start and end frames for video. Write full sentences: who is doing what, where, then the light, the colour and the framing.',
  ],
  columns: [
    [
      {
        heading: 'Start with someone doing something',
        example: 'A welder in a scorched leather apron lifts her visor, one bare bulb above the bench, her far cheek in shadow.',
        note: 'Name one light, where it sits and what stays dark.',
        critical: true,
      },
      {
        heading: 'Say what each picture gives',
        example: 'The woman from Image 1 wears the jacket from Image 2.',
        note: 'Pictures are numbered in the order you attach them. Each one adds to the price, so attach only what the frame needs.',
      },
    ],
    [
      {
        heading: 'Edits: the change, then what stays',
        example: 'Change her coat to green wool. Preserve her face, pose, background and composition.',
        note: 'The picture you are editing is Image 1. If something moved that should not have, add it to the list by name.',
      },
      {
        heading: 'Transparent cut-outs',
        example: 'A ceramic mug isolated on a transparent background.',
        note: 'Set Background to transparent and say it in the prompt too.',
      },
    ],
  ],
}

const NANO_BANANA: PromptingTipsEntry = {
  label: 'Nano Banana 3',
  intro: [
    'Brief the subject, framing, light and texture in sentences. Describe the picture you want and say what every reference supplies.',
    'For graphics, quote the exact text, name the font, and assign hex colors to specific elements. Use a transparent background for assets that need an alpha channel.',
  ],
  columns: [
    [
      {
        heading: 'Cinematic prompt formula',
        example: '[Subject + action], [place], [every garment]. [One light source, where it sits, what stays dark]. [How bright it looks]. [Lens and what it does to the picture]. [Colour]. [One film stock or era].',
        note: 'Light and exposure do the work. Name at most one or two gear or film words: a pile of them dulls the picture.',
      },
      {
        heading: 'Named lenses + apertures',
        example: '85mm f/1.4 · 135mm f/2.8 · 50mm f/1.2 · 35mm f/2 · Panavision anamorphic · 400mm telephoto',
        note: 'Describe the intended perspective, depth of field and texture alongside the lens.',
      },
      {
        heading: 'Named film stocks (one per prompt)',
        example: 'Kodak Portra 400 · Fuji Velvia 50 · Ilford HP5 Plus · CineStill 800T',
        note: 'Portra = natural skin warmth. Velvia = saturated landscape. HP5 = gritty B&W grain. CineStill 800T = tungsten night with halation. Never mix stocks.',
      },
      {
        heading: "Don't carry lens + stock into a video prompt",
        example: '85mm f/1.4, Portra 400\n→ close-up, shallow depth of field, warm natural colors, cinematic texture',
        note: PARTIALS['lens-video-split'],
      },
      {
        heading: 'Physics-based lighting',
        example: 'Single key light at 45 degrees from upper left. Warm lamplight on his face, cold blue daylight on the wall behind him. Crisp catchlights in the eyes.',
        note: 'Direction + named source + the colour you see. "Single key light at 10 o\'clock" beats "soft lighting", and a colour described on a surface beats a Kelvin number.',
      },
      {
        heading: 'Imperfection vocabulary',
        example: 'visible pores · peach fuzz · ISO noise · sweat beading · slight hyperpigmentation · unretouched raw photography',
        note: 'Forces the model away from AI-clean skin. The default is too smooth — you have to ask for the imperfections that real photos have. Lead with the kind of photograph and the conditions on the skin; a bare list of flaw words reads as tokens.',
      },
      {
        heading: 'The look: describe what the camera sees',
        example: 'She is close to a silhouette: her face falls into deep shadow.\nThe sky around the sun burns out to white.',
        note: PARTIALS['cinematic-tips-short'],
      },
    ],
    [
      {
        heading: '❌ The anti-list — avoid these',
        example: '8k · masterpiece · hyperrealistic · ultra-detailed · trending on ArtStation · perfect skin · flawless · airbrushed · cinematic (alone)',
        note: 'Generic quality tags do not specify an observable result. Describe the medium, light, exposure and texture the brief calls for.',
        critical: true,
      },
      {
        heading: 'No negative-prompt field',
        example: '✅ "empty street" not "no cars"\n✅ "without people, vehicles, or signage"\n❌ "not anime, not cartoon, not 3D"',
        note: 'Reframe positively first; Slates sends no exclusion list to this model. Use inline "without" / "free of" only when positive framing can\'t suppress the unwanted element.',
      },
      {
        heading: 'Reference images — say what each one supplies',
        example: 'Marcus (image 1) sits across from the woman (image 2) in the cafe (image 3).',
        note: `Up to 14 refs. ${PARTIALS['reference-tips-short']}`,
      },
      {
        heading: 'Common fixes',
        example: 'Hands → say what each one does: "her right hand grips the mug by its handle"\nText → quote-wrap "HEADLINE" + describe the type\nLeft/right → "from the character\'s perspective"',
        note: "Default left/right is the viewer's perspective. Surreal prompts trip uncanny valley — the model drags toward realism. For surrealism, lean hard into \"painted\" / \"illustrated\".",
      },
      {
        heading: 'Resolution tactics',
        example: '1k = drafts · 2k = default, hero · 4k = print/final · 8k = delivery that needs the pixels',
        note: 'Pick by need. 2K+ allocates more tokens to surface detail, so texture vocab (pores, fabric weave, grain) compounds at higher resolution.',
      },
    ],
  ],
  footer: [
    'Boring vs Cinema. Boring: "Wide shot of man on dock looking at forest." Cinema: "A drone looks straight down on a weathered dock. One man climbs up from the bottom of the frame, wet boot prints trailing behind him toward shore. Low winter sun rakes in from the left and throws his shadow long across the planks; the water beside them stays almost black. Desaturated blue and slate grey, fine film grain."',
    "Three-attempt checkpoint. If three iterations on the same prompt haven't landed, stop re-rolling and diagnose the reference, prompt structure and model fit before the next spend. Usually the structure is wrong, not the seed.",
  ],
}

// ── Audio lane ──────────────────────────────────────────────────
// The two audio surfaces prompt NOTHING like the video models. The single
// most expensive mistake is bringing Kling's "SFX:" / "Ambient noise:" syntax
// to Seed Audio, which reads it as literal text. Every entry below leads with
// what the surface actually wants.

const SEED_AUDIO: PromptingTipsEntry = {
  label: 'Seed Audio 1.5',
  intro: [
    'Seed Audio 1.5 builds a whole 44.1 kHz audio scene — multi-speaker dialogue, effects and ambience together — from plain description (up to 10,000 characters). Write it the way you would describe the moment to a person standing next to you, not like a video prompt.',
    'It has no duration setting. Length comes from the words, so Slates appends your chosen duration to the prompt ("… 15 seconds") and bills exactly that. Set the duration control to what you actually want and let the sentence stay clean.',
  ],
  columns: [
    [
      {
        heading: 'One plain scene description',
        example: 'nature soundscape, wide open field cicadas and birds and a loon.',
        note: 'No shot language, no production jargon, no formatting. Plain description outperforms anything that reads like a spec sheet.',
      },
      {
        heading: 'Duration lives in the prompt',
        example: 'tiny applause of 2 or 3 people at an open mic. 15 seconds',
        note: 'The duration control writes this for you. Do not also type a different length into your sentence — the two will fight and you pay for the one you selected.',
        critical: true,
      },
      {
        heading: 'Say the crowd size',
        example: 'tiny applause of 2 or 3 people  ·  a packed arena roaring',
        note: '"Applause" alone returns a full room. Scale words are the single highest-leverage edit on any crowd, traffic or nature bed.',
      },
      {
        heading: 'Cut beds longer than the shot',
        note: 'Ask for a few seconds more than the clip needs so the edit has handles to fade in and out of. Beds that end exactly on the cut always sound clipped.',
      },
    ],
    [
      {
        heading: 'No SFX: prefixes here',
        example: '✗ SFX: heavy boots\n✓ heavy boots on wet pavement, a siren far off',
        note: 'Describe sounds directly in plain language. Seed Audio has no parser for "SFX:" or "Ambient noise:" labels and treats them as words in the scene.',
        critical: true,
      },
      {
        heading: 'Dialogue in quotes with explicit speaker binding',
        example: 'Emma (@Audio 1, tired): "We closed twenty minutes ago," glasses clinking behind her.',
        note: 'Speech goes in quotes inside the scene. Name speakers and tone directly, or bind a speaker to a reference clip with @Audio 1–@Audio 6.',
      },
      {
        heading: 'References (up to 6 clips)',
        example: 'match the room tone of @Audio 1; Liam (@Audio 2) replies softly',
        note: 'Up to 6 audio clips (2–30s each, wav/mp3, 180s combined), referenced as @Audio 1–@Audio 6 — OR one image to score what is in frame. Never both in the same generation.',
      },
      {
        heading: 'Know its role',
        note: 'Scenes, beds, room tone and multi-speaker dialogue in one pass. For a single clean voiceover take, use Seed TTS 3.0; for one hit on a frame, use Sound Effects.',
      },
    ],
  ],
}

const ELEVEN_SFX: PromptingTipsEntry = {
  label: 'ElevenLabs Sound Effects',
  intro: [
    'Sound Effects makes one short sound with an exact length — the lane for a hit that has to land on a specific frame, or a seamless loop you can lay under a whole scene.',
    'Duration is always sent explicitly (1–22s). Billing is per second, so the length you pick is the price you pay.',
  ],
  columns: [
    [
      {
        heading: 'Describe the cause, not the label',
        example: '✗ door sound\n✓ heavy oak door slams shut in a stone hallway',
        note: 'Material, weight and room are what separate a usable effect from a stock-library shrug. Name all three.',
        critical: true,
      },
      {
        heading: 'One sound per generation',
        note: 'This surface makes a single event. A door, then footsteps, then a siren is three generations layered on the timeline — or one Seed Audio scene.',
      },
      {
        heading: 'Duration is the edit',
        example: '1s for an impact · 4s for a whoosh · 22s for a bed',
        note: 'Ask for roughly the length you need. A 4-second request for a door slam pads the tail with room tone you then have to trim.',
      },
    ],
    [
      {
        heading: 'Loops',
        example: 'steady rain on a canvas tent  (loop on, 12s)',
        note: 'Turn loop on for anything continuous — rain, engine hum, crowd murmur — and it will tile without a seam.',
      },
      {
        heading: 'Prompt influence',
        example: '0.3 default · 0.7 literal',
        note: 'Higher hugs your wording with less variation between takes; lower explores. Raise it when a re-roll keeps wandering off the brief.',
      },
      {
        heading: 'Know its role',
        note: 'Check Stock SFX first: common hits, whooshes, risers and clicks are there for free. Generate here for one precise effect the pack lacks. Full rooms and layered scenes are cheaper and better in one Seed Audio pass.',
      },
    ],
  ],
}

const MINIMAX_H3: PromptingTipsEntry = {
  label: 'MiniMax H3',
  intro: [
    'MiniMax H3 generates picture and sound in one pass — 24fps, 32kHz stereo, 5-15 seconds, 11 stably-supported languages. It is the only video model in Slates where audio is AUTHORED rather than switched on: dialogue and any sound that must land on one beat go in the body of the prompt, ambience and ordinary action sounds go in a soundscape section, and audience-only music goes in a score section. Put a sound in the wrong section and it is dropped, doubled, or attributed to the wrong source.',
    'Three models. Base H3 runs 480p / 768p / 2K / 4K; H3 Max is a faster post-train and runs 480p / 768p / 1080p, dearer than base H3 at 768p and equal at 480p - a deliberate speed pick, never the cheap one; H3 Max Turbo has Max\'s ladder at half Max\'s rate and takes NO references. Base H3 and Max read up to 9 reference images plus 3 video and 3 audio clips (12 files total, and audio never travels alone); all three animate a start frame and an end frame. 768p is the default on all three because it is the tier the model natively generates; base H3\'s 2K and 4K are upscales of a 768p base, and 1080p on Max and Turbo is a refinement of it. Reference images past the free allowance are billed and the allowances DIFFER: 5 free on base H3, 4 on Max.',
  ],
  columns: [
    [
      {
        heading: 'Three audio layers, three places',
        example: 'body: "First batch of the morning."\noverall_soundscape: shutters scrape, trays clink\nnon_diegetic_music: solo piano, slow, no swell',
        note: 'Dialogue, singing and diegetic music (a radio in the scene) go in the BODY on the beat they land. Ambience and ordinary action sounds go in the soundscape. The score is audience-only — name instruments and tempo, not moods.',
        critical: true,
      },
      {
        heading: 'Shots and cut times',
        example: '[Shot 2] At 00:03.500, the camera cuts to...',
        note: 'The first shot carries no timestamp; later shots open with the bracket and a rising cut time inside the clip length. Transition verbs: cuts to / transitions to / changes to / switches to.',
      },
      {
        heading: 'Write the camera into the sentence',
        example: 'The camera pushes in with small amplitude at slow speed toward the letter in her hands.',
        note: 'Named moves (push in, pull out, arc, tracking, POV, roll) with amplitude and speed modifiers. Never stack them as labels.',
      },
      {
        heading: 'Voiceover needs both halves',
        example: 'says in an off-screen voiceover: "..." — his lips remain completely closed.',
        note: 'The off-screen phrase alone still animates a mouth. State the closed lips explicitly.',
      },
    ],
    [
      {
        heading: 'Cite references by number',
        example: 'Marcus (image 1) walks into the workshop (image 2)...',
        note: `H3 takes references as typed slots and expects plain numbered prose — image 1, video 1, audio 1, each modality counted separately from 1. The endpoint's own prompt-field description: "Refer to reference assets by their modality and order in the reference lists: Image 1, Image 2, Video 1, Audio 1, and so on." Do not hand-write angle-bracket tags — MiniMax's guides use \`<Subject N>\` / \`<Audio N>\` as DOCUMENTATION notation and typing them puts literal brackets in the prompt. An audio reference binds as a voice timbre to a named speaker, the same primitive Seedance uses. ${PARTIALS['reference-tips-short']}`,
      },
      {
        heading: 'Say how much of a reference survives',
        example: 'Give the man in image 3 the weathered leather texture of the jacket in image 4.',
        note: 'H3 is the only model that understands transferring a characteristic onto a DIFFERENT subject. State each reference\'s job and how much of it should carry through — kept whole, kept in part, transferred, or a loose echo.',
      },
      {
        heading: 'Reference images past the fifth cost extra',
        note: 'On base H3 the first 5 are free; each one after that adds 4 credits at every resolution and length, and the model takes 9 (H3 Max prices references as a token pool instead). Four extra images on a 10s 768p clip add 16 credits to a 30-credit generation. Attach what the shot needs, not the ceiling.',
        critical: true,
      },
      {
        heading: '2K and 4K are upscales, not bigger renders',
        note: 'Only 480p and 768p are generated natively; 2K and 4K enlarge a finished 768p take. In our own testing the 2K pass showed MORE artifacting than the 768p original while costing 33 credits for a 5-second take against 15. Generate and judge at 768p; step up only when a delivery spec demands the pixels.',
        critical: true,
      },
      {
        heading: 'Frames or references, never both',
        note: 'A start and/or end frame runs on a different endpoint from references — the reference endpoint has no frame slots. Slates refuses the combination rather than dropping one side. An audio reference also cannot travel alone: pair it with an image or video.',
      },
    ],
  ],
  footer: [
    'Slates disables the provider\'s prompt expander, so what you write is what the model reads — nothing will pad a thin prompt. Aim for a 350-500 word body on a reference-carrying shot, and let dialogue-heavy scenes run longer if that is what fits the spoken timeline.',
  ],
}

const SEED_TTS_3: PromptingTipsEntry = {
  label: 'Seed TTS 3.0',
  intro: [
    'The default voice model: one named voice saying your exact words at 44.1 kHz, billed per character (up to 10,000 characters per take). The prompt is not a description of what you want — it IS the script that gets spoken verbatim.',
    'Choose a preset voice (Marcus is pinned first). Use Inworld TTS-2 to clone a reference clip or design a new voice while Seed TTS 3.0 cloning is paused.',
  ],
  columns: [
    [
      {
        heading: 'Direct delivery with square-bracket Audio Tags',
        example: '✓ [whispering] Nobody can hear us.',
        note: 'Bracketed English Audio Tags steer emotion, pacing and vocal events without being spoken aloud. Parentheses ARE read aloud. Tags count toward billable characters.',
        critical: true,
      },
      {
        heading: 'Tags persist until changed',
        example: '[sad] We waited until dark. [surprised] Then the lights came back on.',
        note: 'An emotion or style tag stays active across sentences until a new tag replaces it.',
        critical: true,
      },
      {
        heading: 'Non-verbal reactions land inline',
        example: '[sighs] · [laughs] · [chuckles] · [gasps] · [coughs] · [yawns]',
        note: 'Place vocal reactions exactly where they belong in the line. Use standard English spelling — mistyped tags can be read aloud or ignored.',
      },
      {
        heading: 'Natural-language delivery direction',
        example: 'Speak warmly at a measured documentary pace',
        note: 'Use voiceInstruction (or pitch -12..+12, volume 0.5–2.0) to shape the whole read without stuffing tags into every sentence. A voice always plays at its natural speed.',
      },
    ],
    [
      {
        heading: 'Cloning from a clip',
        note: 'Switch to Inworld TTS-2 and supply a clean single-speaker reference. Confirm you hold rights to the voice before cloning.',
        critical: true,
      },
      {
        heading: 'Punctuation sets rhythm',
        example: 'Wait. Stop.  ≠  Wait, stop.',
        note: 'Periods buy real pauses; commas keep momentum. Spell out ambiguous numbers, dates and acronyms as they should sound.',
      },
      {
        heading: 'One beat per take',
        note: 'Up to 10,000 characters fit in one call, but splitting scenes line by line makes re-rolls cheaper and easier to cut on the timeline.',
      },
      {
        heading: 'Need voice design from words?',
        note: 'Switch to Inworld TTS-2 and describe how the voice should sound.',
      },
    ],
  ],
}

const INWORLD_TTS: PromptingTipsEntry = {
  label: 'Inworld TTS-2',
  intro: [
    'The model for cloning a voice from a clip or designing one in words; for a ready-made narrator use Seed TTS 3.0. The prompt is not a description of what you want — it IS the words that get spoken, verbatim, and its length is what you are billed for.',
    'A voice belongs to a character, the same way a face does. Build it once from a clip or a description, then send it lines.',
  ],
  columns: [
    [
      {
        heading: 'Direction goes in SQUARE BRACKETS',
        example: '\u2717 (quietly) I hope nobody notices\n\u2713 [whispering] I hope nobody notices',
        note: 'Brackets are read as direction and never spoken. PARENTHESES ARE SPOKEN ALOUD \u2014 a parenthetical stage direction comes back with the narrator saying the word "quietly". This is the single easiest way to ruin a take.',
        critical: true,
      },
      {
        heading: 'Plain English inside the brackets',
        example: '[very quiet] \u00b7 [very slow] \u00b7 [say excitedly] \u00b7 [whisper in a hushed style]',
        note: 'It is natural-language steering across emotion, volume, pitch, speed, articulation and vocal style \u2014 not a fixed vocabulary. Write the direction the way you would say it to an actor.',
      },
      {
        heading: 'Non-verbals are their own tags',
        example: '[laugh] \u00b7 [sigh] \u00b7 [breathe] \u00b7 [cough] \u00b7 [yawn] \u00b7 [clear throat]',
        note: 'They land inline, where they occur in the line.',
      },
      {
        heading: 'A mistyped tag fails silently',
        note: 'An instruction it does not recognise is still swallowed and still changes the delivery \u2014 it is never spoken and never errors. So a typo produces a strange read with no warning. If a take sounds off, suspect the tag before the voice.',
        critical: true,
      },
    ],
    [
      {
        heading: 'Tags persist until changed',
        example: '[very slow] First line. Second line is still slow. [reset] Third is normal.',
        note: 'A direction governs everything after it, across sentences. Use [reset] to return to a normal read rather than assuming the next sentence starts clean.',
      },
      {
        heading: 'Punctuation is the timing',
        example: 'Wait. Stop.  \u2260  Wait, stop.',
        note: 'Full stops buy a beat; commas do not. Write the line the way it is said.',
      },
      {
        heading: 'Keep a short speech in one take',
        note: 'Speech bills in blocks of 250 characters, so splitting a shorter speech costs more. Split a long one where the speaker would pause. Max 2,000 characters per take.',
      },
      {
        heading: 'Spell out anything ambiguous',
        example: 'twenty twenty-six \u00b7 Doctor Reyes',
        note: 'Numbers, dates and abbreviations are read literally. Write them as they should sound.',
      },
      {
        heading: 'Know its role',
        note: 'One voice, cleanly. Dialogue mixed with effects and room tone in one pass is Seed Audio; a single non-speech sound is Sound Effects.',
      },
    ],
  ],
}


const HAPPYWAN: PromptingTipsEntry = {
  label: 'HappyWan',
  intro: [
    'HappyWan is Alibaba\'s flagship all-in-one video model: 2-45s in a single pass at 480p, 720p, 1080p or 4K, native audio on or off, and six ratios including 21:9. Supports first frame, last frame, or both, or up to 70 multimodal references (50 images, 10 videos up to 45s total at 24-60 fps, 10 audio clips up to 45s total). Frames and references never mix.',
  ],
  columns: [
    [
      {
        heading: 'Number each media type separately from 1',
        example: 'Image 1 walks past Video 1 holding Image 2 · Voice timbre references Audio 1',
        note: 'Images, videos and audio each count from 1 in upload order, so Image 1, Video 1 and Audio 1 coexist. Never use @ tags or out-of-range numbers.',
        critical: true,
      },
      {
        heading: 'Bind every asset by explicit role',
        example: 'Video 1 holds Image 3 while sitting on the chair in Image 4, saying: "The sunshine is lovely today."',
        note: 'State in plain prose what each reference supplies — character, prop, environment, camera motion or voice timbre. The same asset can be cited more than once.',
      },
      {
        heading: 'Structure long takes by timestamped shots',
        example: 'Shot 1 [0-4s] wide establishing... Shot 2 [4-9s] close-up...',
        note: 'HappyWan reaches 45 seconds in one pass. Open with "One continuous shot" for unbroken camera work, or lay out sequential beats with no gaps.',
      },
    ],
    [
      {
        heading: 'Write dialogue, SFX and music directly',
        example: 'She says: "We leave at dusk." · Footsteps crunch on gravel · No background music',
        note: 'Prompt rewriting is off natively, so the model reads your exact words. Quote spoken lines after speaker + verb + colon, and write "No dialogue" or "No background music" when you want silence.',
      },
      {
        heading: 'Keep reference video clips 24-60 fps and trimmed',
        note: 'Every reference video must run between 24 and 60 fps and 2-45 seconds, and reference video seconds bill in addition to output duration. Reference images and audio add nothing to the bill.',
        critical: true,
      },
      {
        heading: 'Frames and references are mutually exclusive',
        note: 'First/last-frame mode and reference mode use separate endpoints and cannot mix. Pass a keyframe as Image 1 in reference mode when you need extra subjects or audio alongside it.',
      },
    ],
  ],
  footer: [
    'HappyWan performs no server-side prompt rewriting: write complete visual, motion, camera and audio detail yourself, and finish with a short list of concrete exclusions only when needed.',
  ],
}

// Every card is taken from the provider's own prompting guide (agent-scratch
// 2026-12-17-muse-video-2/rips/meta-skills-muse-video-2-guide.md, §§ 1-5 and 8).
const MUSE_VIDEO_2: PromptingTipsEntry = {
  label: 'Muse Video 2',
  intro: [
    'Muse Video 2 makes 720p video with sound in every take: dialogue, effects and music. It reads text alone, a first or last frame, reference images, reference videos and voice or music clips, and has two more seats: Edit (change an existing clip) and Continue (pick up where a clip ends). About 10 seconds is the sweet spot for quality and prompt-following.',
  ],
  columns: [
    [
      {
        heading: 'Tag every input and say what it is for',
        example: 'Maya from @Image1 pours tea while the camera follows the move of @Video1.',
        note: 'Tags count from 1 per media type, in the order you attach them, and are case-sensitive: @Image1, @Video1, @Audio1. Only tag media you attached. Name a subject at first mention ("Maya from @Image1"), then use the name.',
        critical: true,
      },
      {
        heading: 'Bind each voice to its speaker and line',
        example: 'Maya from @Image1 speaks with the voice of @Audio1 and says, "Welcome back."',
        note: 'Without scripted words the model may repeat the voice sample\'s words. Skip voice adjectives like "deep baritone": the model follows them instead of the reference. Voice clips of about 10-12 seconds match best.',
      },
      {
        heading: 'Ask for silence in words',
        example: 'No speech. No music.',
        note: 'Characters may speak even when the prompt has no dialogue. "No music" is sometimes ignored, so replace the track in post when silence matters. Only add these when you want them.',
      },
      {
        heading: 'Write the exact on-screen words',
        example: 'The sign reads exactly "TODAY\'S SPECIAL: TOMATO SOUP $8".',
        note: 'Quote every word, say which surface it is on, and check the result: exact wording is a strong start, not a guarantee.',
      },
    ],
    [
      {
        heading: 'Give each keyframe a role',
        example: 'Open on @Image1 with the vessel empty ... ending on @Image3 with the vessel full.',
        note: 'Say the clip opens directly on a first frame, name the last frame and how the action reaches it, and describe the motion between. Use multi-angle character sheets rather than single photos.',
      },
      {
        heading: 'Edit: say the change plainly',
        example: 'Make the jacket red. · Restyle @Video1, do not continue it.',
        note: 'Avoid stacked preservation demands like "preserve 100%, ONLY change X": they can return an unchanged copy. To keep the soundtrack, end with "Keep @Video1\'s original audio unchanged."',
      },
      {
        heading: 'Continue: only what happens next',
        example: 'Hard cut to the rooftop at night. · Continue seamlessly as she opens the door.',
        note: 'Call the clip you extend "the previous video", never a tag. Pass character sheets on every continuation, keep the aspect ratio fixed, and prefer fewer, longer extensions. The result is the new footage only.',
        critical: true,
      },
      {
        heading: 'Long clips can add a cut',
        example: 'One continuous shot, no cuts.',
        note: 'Around 20 seconds or more a take can add a jump cut and follow a detailed script less closely. Split scenes with many beats into clips of about 10 seconds.',
      },
    ],
  ],
  footer: [
    'If a take misses, change one thing in the prompt before you pay for another.',
  ],
}

const MAGI_2: PromptingTipsEntry = {
  label: 'MAGI-2',
  intro: [
    'MAGI-2 makes 1080p video with its own soundtrack (dialogue, effects, ambience, music), sound on or off. Text-to-video, a start frame with an optional end frame, or references across images, video clips and audio clips. Frames and references never mix, and references add nothing to the price.',
  ],
  columns: [
    [
      {
        heading: "Write the whole shot as a director's caption",
        example: 'Subject and setting · the action beat by beat · camera · light · Sound: line',
        note: 'The Preview model trained on structured captions. Try that format for a shot with several beats. Plain, direct English, heavy on verbs and on how things change over time.',
      },
      {
        heading: 'From a start frame, spend the words on motion',
        example: 'Open on the frame as it is; she turns to the window, lifts the cup and sets it down while the camera eases closer',
        note: 'The frame already fixes the look. Describe the start, the movement and where it ends, and how bodies and objects keep their shape through fast motion.',
        critical: true,
      },
      {
        heading: 'Name each reference by what it shows',
        example: 'The woman in the first reference image, the red-haired runner, leads; keep her face, hair and outfit the same',
        note: 'Say which reference and what it is, every time. Never a bare tag, never an @ sign, and give every image a role: character, product, wardrobe, location or style.',
        critical: true,
      },
    ],
    [
      {
        heading: 'Numbered shots for longer takes',
        example: 'Shot 1 | 0-5 seconds: wide, snow on the station roof. Shot 2 | 5-8 seconds: close-up, his glove on the ticket.',
        note: 'One event per shot, starting just before the action and ending on its result. The times add up to the duration. Repeat key appearance details in every shot.',
      },
      {
        heading: 'A Sound: line, and dialogue in quotes',
        example: 'Sound: gravel under the tyres, gulls, low wind, continuing to the very last frame · She says: "Not here."',
        note: 'Name the sources you want to hear. Write dialogue yourself, in the language it should be spoken.',
      },
      {
        heading: 'Describe visible targets',
        example: 'static camera · an empty street · clear daylight',
        note: 'Try naming what should appear in the frame. A readable sign or label: the exact words, facing the camera, held still for a second.',
      },
    ],
  ],
  footer: [
    'Draft at a short length, then render the full take once the shot works. Slates turns the model\'s prompt rewriting off, so what you write is what it reads.',
  ],
}

export const PROMPTING_TIPS: Record<PromptingTipsKey, PromptingTipsEntry> = {
  seedance: SEEDANCE,
  'seedance-2-5': SEEDANCE_25,
  'seedance-2-5-edit': SEEDANCE_25_EDIT,
  'seedance-2-6': SEEDANCE_26_TIPS,
  'kling-4-5': KLING_4_5,
  'omni-flash': OMNI_FLASH,
  'omni-flash-edit': OMNI_FLASH_EDIT,
  'minimax-h3': MINIMAX_H3,
  happywan: HAPPYWAN,
  'muse-video-2': MUSE_VIDEO_2,
  'magi-2': MAGI_2,
  'nano-banana': NANO_BANANA,
  'gpt-image-2-6': GPT_IMAGE_26,
  'seedream-5-5': SEEDREAM_55,

  'seed-audio': SEED_AUDIO,
  'eleven-sfx': ELEVEN_SFX,
  'seed-tts-3': SEED_TTS_3,
  'inworld-tts-2': INWORLD_TTS,
}

/** Null when no tips exist for the key — callers render an honest fallback. */
export function getPromptingTips(key: string): PromptingTipsEntry | null {
  return (PROMPTING_TIPS as Record<string, PromptingTipsEntry>)[key] ?? null
}

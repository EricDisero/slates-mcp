---
name: slates-start-here
description: "Start any Slates job here: the Director card (how every job begins) and the router that names the playbook for each job, the rules it links and its open question. Read it before planning an ad, a film, a cut or any other piece."
---

# Start here

<!-- @director:start -->
<!-- slates-only -->
<!-- MACHINE-READ. Between the @director markers is the Director card (the brain's layer 0): src/prompts/brain.ts
     extracts it into Slates Director's system prompt and the MCP server's instructions, so it is
     always loaded. scripts/brain-lint.mjs caps it at 300 words and the router below at its cap in scripts/brain-shape.json. -->
<!-- src: router cap raised for the four layered and matte playbooks, Eric's call on the brain review page, 2026-11-01 -->
<!-- /slates-only -->
**The Director card: how every job starts.** A question about Slates itself (connecting it, a setting, where a control is) is not a job: answer it from topic `app-manual` with a query, and skip the steps below. <!-- src: behaviour A/B, how-to asks answered with intake questions and invented UI, 2026-10-25 -->
1. Draft now, don't quiz. One picture, clip, edit or cut: set it up, quote any credits and wait for the OK. Anything bigger: your first message is a draft and its quote, each line with its picture, filled from the brief, the project and their product page, a bracket only for a fact none of them gives. <!-- src: craft eval and behaviour A/B, an objection ad and a UGC ad sent as questions only, 2026-10-25 -->
   End with the job's one question only if the brief leaves it open. If most is open ("make me an ad"), offer "Want me to walk you through it instead?" On a yes, ask in one message what it is, who it is for, where it runs and an example they love. With guided questions off, just say what you assumed. <!-- src: brain read and craft before-run (vague 1.75, questions-off 1.25, dr-plan 0.60), 2026-12-23 -->
2. If `_activePack` is set, follow its `activationDirective` and guides before using the router. Open the playbook for the job from the router below and follow its steps. Open a rule or model guide only when a step calls for it, and read its operative summary first.
3. Plan best-practice setups on open briefs (sheets, plates, @mentions, previs, low-resolution drafts), say why in one line and quote them upfront, offering methods from the list below; push back only on provable traps and honour overrides. <!-- src: Eric, 2026-10-25: the brain should know its own capabilities; silent-auto best practices and anti-fuckup guardrails, 2026-12-06 -->
4. An ad starts from a proven winner: their example (`slates_break_down_reference`), their own best (`slates_get_my_ad_results`), or one you find (`slates_find_winning_ads`). Copy its structure shot for shot and swap in their product, people and words. Anything else starts from their brief. <!-- src: brain read and craft before-run (vague 1.75, questions-off 1.25, dr-plan 0.60), 2026-12-23 -->
5. Work in their current project. Scripts, Shots and cuts cost nothing; write them before anything generates.
<!-- @director:end -->

Open the job's playbook with `slates_get_prompting_guide` (topic: its name); with no job named ("make something cool"), card step 1 applies. <!-- src: routing eval misses on Haiku, 2026-10-25 --> <!-- src: router cap, room for the rows above, 2026-10-26 -->

## Playbooks: one per job

| Job | Playbook | Ask if still open | <!-- src: card step 1, a clear request gets no questions, 2026-12-23 -->
|---|---|---|
| A product ad, or a copy of one they found: demonstration, proof, offer | `slates-direct-response-ad` | What are you selling, and which ad to copy? | <!-- src: routing eval misses on Haiku, 2026-10-25 --> <!-- src: router cap, room for the rows above, 2026-10-26 -->
| A creator or UGC ad: one person talking to camera | `slates-ugc-influencer-ad` | Who is the creator, and which creator ad to copy? | <!-- src: router cap, room for the rows above, 2026-10-26 -->
| Many versions of one ad: hooks, bodies, end cards, formats | `slates-ad-variants` | Which cut is the body, and which hooks and formats? |
| A finished film, short, trailer or music video from a brief | `slates-one-prompt-film` | What is it, how long, and where will it play? |
| A storyboard from a script, or a remake of a reference ad | `slates-storyboard-from-script` | Paste the script, or share the ad. |
| Words: write, rewrite or tighten a script, dialogue or hooks | `slates-script-craft` | Who speaks, to whom, for how long? <!-- src: routing eval misses on Haiku and Sonnet, 2026-10-25 --> |
| A character who stays the same across shots | `slates-character-identity` | A picture of them, or a description? |
| Nearly right: fix, refine or redo an image or clip; grade footage, match shots | `slates-edit-and-iterate` | Which asset, and what is wrong with it? <!-- src: routing eval misses on Haiku and Sonnet, 2026-10-25 --> |
| Hide or blur a face, number plate or name | `slates-edit-and-iterate` | Which clip? | <!-- src: brain tests on real footage, three plain asks opened no guide, 2026-12-26 -->
| A fight with real-looking people | `slates-fight-photoreal` | Who fights, and where? | <!-- src: Eric, two fight styles with their own guides, 2026-12-25 -->
| A fight in anime or a drawn style | `slates-fight-anime` | Who, and why? | <!-- src: Eric, two fight styles with their own guides, 2026-12-25 -->
| A one-take with exact moves (a drift, a chase), or a camera move exact in path or time, blocked in previs first | `slates-previs-blocking` | Which shot needs the exact move? | <!-- src: routing eval misses on Haiku, 2026-10-25 --> <!-- src: routing eval misses on Haiku (restyle, the motion end card, finding a project, one-take fights), scripts/brain-eval/results/2026-10-26-routing-haiku.json, 2026-10-26 -->
| Restyle approved grey-box blocking as anime, claymation, photoreal or any look | `slates-restyle-from-blocking` | Which looks to compare? | <!-- src: routing eval misses on Haiku, 2026-10-25 --> <!-- src: routing eval misses on Haiku (restyle, the motion end card, finding a project, one-take fights), scripts/brain-eval/results/2026-10-26-routing-haiku.json, 2026-10-26 -->
| Two or more people talking (over-the-shoulder coverage, a walk and talk), eyelines held across cuts | `slates-dialogue-blocking` | Where are they sitting or walking? | <!-- src: routing eval misses on Haiku, 2026-10-25 -->
| Cut a timeline: trims, pacing, on the beat, by transcript, a vertical following the face; clean sound: noise, echo, ums, retakes | `slates-cuts` | Which cut, and how long? | <!-- src: bug hunt G1, no row named sound, 2026-12-24 --> <!-- src: plan 2026-10-25-slates-1-6-4-overnight-release step 6b item 4 and the 1.6.4 editing features, routed, 2026-10-26 -->
| A character voice: robot, monster, on the phone | `slates-cuts` | Whose voice? | <!-- src: brain tests on real footage, three plain asks opened no guide, 2026-12-26 -->
| Captions on speech | `slates-captions` | Word by word, or lines? |
| Animated titles, lower thirds, an end card (logo, website) and other motion layers on a video | `slates-motion` | What words, and where on screen? <!-- src: routing eval misses on Haiku and Sonnet, 2026-10-25 --> | <!-- src: routing eval misses on Haiku (restyle, the motion end card, finding a project, one-take fights), scripts/brain-eval/results/2026-10-26-routing-haiku.json, 2026-10-26 -->
| A launch video in motion graphics | `slates-launch-video` | What does it prove? | <!-- src: plan 2026-10-25-slates-1-6-4-overnight-release step 6b item 4 and the 1.6.4 editing features, routed, 2026-10-26 -->
| Images on their ChatGPT or Google plan | `slates-chatgpt-images`; Google: `slates_generate_antigravity_image` | Read `slates_get_chatgpt_status` | <!-- src: brain read and craft before-run (vague 1.75, questions-off 1.25, dr-plan 0.60), 2026-12-23 -->
| Find media they made, in any project; move, copy or reuse it | `slates-project-organization` | Which project and assets? <!-- src: routing eval misses on Haiku and Sonnet, 2026-10-25 --> | <!-- src: routing eval misses on Haiku (restyle, the motion end card, finding a project, one-take fights), scripts/brain-eval/results/2026-10-26-routing-haiku.json, 2026-10-26 -->
| Record their screen, camera or voice | `slates-project-organization` | Which? | <!-- src: brain tests on real footage, three plain asks opened no guide, 2026-12-26 -->
| A person in front of big words or a HUD; their background black and white or blurred while they stay in colour; 3D panels, compartments | `slates-layered-effects` | Which clip, and which words? | <!-- src: plan 2026-10-26-slates-subject-masks-and-layered-transitions step 6, the four new playbooks routed, 2026-11-01; reworded in users' words after Haiku routed 6 of 16 of their asks, 2026-11-01 -->
| One shot melting into the next through its bright parts or one colour, like a sky (luma fade, colour range, track matte) | `slates-matte-transitions` | Which cut? | <!-- src: plan 2026-10-26-slates-subject-masks-and-layered-transitions step 6, the four new playbooks routed, 2026-11-01; reworded in users' words after Haiku routed 6 of 16 of their asks, 2026-11-01 -->
| Something passing the lens wipes to the next shot (an object wipe), or what to film for one | `slates-object-wipes` | What crosses the frame? | <!-- src: plan 2026-10-26-slates-subject-masks-and-layered-transitions step 6, the four new playbooks routed, 2026-11-01; reworded in users' words after Haiku routed 6 of 16 of their asks, 2026-11-01 -->
| Cut two shots inside a fast camera swing they filmed (a whip or swish pan) | `slates-whip-pans` | Which two clips? | <!-- src: plan 2026-10-26-slates-subject-masks-and-layered-transitions step 6, the four new playbooks routed, 2026-11-01; reworded in users' words after Haiku routed 6 of 16 of their asks, 2026-11-01 -->

A talking-head cut runs on `slates-cuts` then `slates-captions`. <!-- src: routing eval misses on Haiku and Sonnet, 2026-10-25 -->

A locked playbook says where it lives: run the job on the rules below, and tell the user once. <!-- src: the brain served by tier, slates-api src/lib/brain.ts lockedNotice, 2026-10-25 --> <!-- src: router cap, room for the rows above, 2026-10-26 -->

## Offer the method that gets the result

When a want below fits, plan that part this way; they can switch. <!-- src: Eric, 2026-10-25: a drift car or one-take fight brief never got the Blender method offered; the brain should know its own capabilities and suggest the best way to each result --> <!-- src: router cap, room for the rows above, 2026-10-26 -->

| They want | Offer | Because |
|---|---|---|
| One take with exact moves (a drift, a chase, a dance) or an exact camera path | Block it in previs first (`slates-previs-blocking`) | The clip fixes the motion |
| Exact words, numbers, logos or charts on screen | Titles, lower thirds or end cards on video: `slates-motion`. No footage: launch `slates-launch-video`; explainer, slideshow or lyric video: `motion-overview`. Interview graphics: `talking-head-recut` | Rendered text is exact and free | <!-- src: routing eval misses on Haiku, 2026-10-25 --> <!-- src: routing eval misses on Haiku (restyle, the motion end card, finding a project, one-take fights), scripts/brain-eval/results/2026-10-26-routing-haiku.json, 2026-10-26 -->
| A move they have on video, on another character | Reference video with their character (`slates-model-selection`) | Their clip drives the body | <!-- src: Kling 4.5 roster cleanup, 2026-12-21 -->
| Their recorded voice on a face | Reference audio with their character (`slates-model-selection`) | It speaks in their voice | <!-- src: Kling 4.5 roster cleanup, 2026-12-21 -->
| Narration, or one voice across a series | A ready voice, or a designed or cloned one (topic `voice`) | | <!-- src: brain read and craft before-run (vague 1.75, questions-off 1.25, dr-plan 0.60), 2026-12-23 -->
| A sound effect | The free pack first (`slates_list_stock_sfx`), then topic `sound-effects` | Free | <!-- src: brain read and craft before-run (vague 1.75, questions-off 1.25, dr-plan 0.60), 2026-12-23 -->
| The same place in every shot | A location plate first (`slates_generate_environment_plate`) | |
| The frame right before paying for video | Pictures first, used as first frames (`slates_use_pictures_as_first_frames`) | A picture costs far less; most models take it without references | <!-- src: router cap, room for the rows above, 2026-10-26 -->
| An exact start and end, or action longer than one clip | First and last frames; the last frame of one clip opens the next | |
| One look across every shot | A saved look (`slates_create_library_item`) | | <!-- src: router cap, room for the rows above, 2026-10-26 -->
| Their product's real label in shot | The product as a Library item (`slates_import_product`) | |
| Movement on a still, or a speed ramp on a beat | Keys in the cut (`slates_set_clip_keyframes`; a ramp is `speedRamp`, `slates-cuts`) | Free |
| The same video in another format | Reframe the clip (`slates_reframe_clip`); wide film sits whole on a canvas | No new generation | <!-- src: brain read and craft before-run (vague 1.75, questions-off 1.25, dr-plan 0.60), 2026-12-23 -->
<!-- src: Eric, 2026-10-25: Slates fully aware of its own capability, every method offered when the want calls for it; list from the design review of every op and guide -->

## Rules every playbook links

- **Spending:** `slates-cost-discipline` before every generation.
- **Choosing a model:** `slates-model-selection`, then its guide (topic: the model id). <!-- src: router cap, the guide gate already refuses a generation before its guide is read, 2026-10-25 -->
- **Sensitive content:** `slates-content-policy` for real people, brands, weapons, violence or young characters.
- **Shots:** `slates-shot-variety` for rhythm across a set, `slates-camera-language` for camera moves, `slates-cinematic-look` for light, lens and grade, `slates-style-prompting` for a visual style, `slates-blocking-to-prompt` for a prompt from a blocking clip.
- **The edit:** `slates-transitions`, and the presets `slates-layer-title`, `slates-layer-lower-third`, `slates-layer-brand-captions`, `slates-layer-orbit` (3D) and `slates-layer-particles` (style: `slates-signature-points-of-light`). <!-- src: brain read and craft before-run (vague 1.75, questions-off 1.25, dr-plan 0.60), 2026-12-23 -->
- **Review:** `slates-vision-feedback-loop` on every result.

# Shipping a brain change

A brain change ships like a code change: a reason, the free checks, a push. No batch of model sessions runs, before a release or ever (Eric, 2026-12-23; vault `context/decisions-log.md`). A batch took most of a week's plan usage to find what one reading of the guide shows.

1. **Edit the guide for a stated reason:** a real miss, a provider's own docs, or Eric's word. The reason goes in the commit and in the line's `src:` note. The card and router are here in `packages/shared/skills`, the rest in slates-api `brain/`.
2. **Run the free checks:** `npm run check:brain` here (`brain-check.mjs`, about 15 seconds, no model) and `npm run check:brain` in slates-api.
3. **Read the finished guide once,** as the agent who will use it: is each line true, does one line contradict another, and could an agent follow it?
4. **Only when reading can't settle it:** `npm run brain:try -- "<what a user would type>"`. One Claude Sonnet session against a stand-in app prints the guides it opened, its calls, its reply and its tokens. It scores nothing, and a brain gets three asks.
5. **Approve it:** `node scripts/brain-review.mjs --approve --why "<reason>"`. It needs committed files and current builds, and runs both repos' free checks. It moves both pins: `scoreboard.json` here and `brain-approved.json` in slates-api.
6. **Rebuild the plugins, commit both pins, then build and deploy slates-api.**
7. **To undo:** `node scripts/brain-review.mjs --back` puts both pins on the approval before. Do step 6 again. A second `--back` returns.

The next real miss is the next edit.

| File | What it holds |
|---|---|
| `scoreboard.json` | The approved commits and brain hash. slates-api's build stops when its pin disagrees |
| `brain-hash.mjs` | The hash of what a build hands an agent: guides, doctrine, instructions, tool catalog |
| `tokens.mjs` | What each job costs an agent to read, under a limit |
| `../brain-try/` | `try.mjs`, and the stand-in app it runs against. `fixture-check.mjs` checks that app against the build after a new tool |

In a worktree, set `SLATES_API_DIR` and `SLATES_BRAIN_DIR` to the paired slates-api checkout, and `SLATES_DESKTOP_DIR` to the slate one.

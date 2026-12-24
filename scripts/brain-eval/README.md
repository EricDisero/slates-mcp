# Brain evals

The skills are one layered brain (second-brain `plans/2026-10-25-slates-brain.md`): the Director card and the router in `slates-start-here`, a playbook per job, the rules and model guides they link. These evals check that the layers route a job, teach the craft and stay small; `brain-lint.mjs` (in the build) holds the shape.

**When to run them (Eric, 2026-10-25 & 2026-11-30 — ASK ERIC FIRST):** NEVER launch `release-batch.mjs` or a full `craft` batch automatically, even during a release. Confirm it is strictly necessary (actual brain/routing/tool-catalog behavior changed, not an unrelated release or hash-formula bump) and **ask Eric first** with the session count before starting (vault `context/decisions-log.md`, 2026-11-30). While fixing, rerun only the affected cases (`--cases id,id`). `tokens.mjs` and `brain-lint.mjs` are free and run in every build. Known follow-up: add a no-op hash-formula migration path when brain bytes are unchanged. A scorer fix needs no new sessions: `craft.mjs --out <dir> --rescore`.

| File | What it does | Cost |
|---|---|---|
| `tokens.mjs` | Per playbook: the Director card, the router, the playbook whole, the summary of every guide it names and one model guide's card, as tokens (characters / 4), against the 15,000 target; also every linked guide whole. Fails over the target. In `npm run check:brain` and the build | free, no model |
| `routing-cases.json`, `routing.mjs` | Asks in users' words, each with the playbooks a good agent opens first. Each goes to a no-tools `claude -p` session holding the card and the router, in two arms interleaved: the candidate (this checkout) and the baseline (`--root`, a build of the approved commit). Scored by code | one short session per ask, per arm, per run |
| `craft-cases.json`, `craft.mjs` | Briefs run as real sessions by `behaviour-ab/run.mjs --cases-file` against its fixture project, billable tools removed, in a baseline arm (the approved brain's build) and a candidate arm. Scored by code (router opened, playbook loaded, router or playbook read before the first build call, nothing forbidden, brain tokens read) and by a Sonnet judge against each case's rubric, 0 to 2 a line | one Gemini session (Google plan) and one Sonnet judge call per brief, per arm, per run; the sample briefs also take an Opus session each |
| `gate.mjs` | The gate: each result's candidate arm against its baseline arm, the approved brain in the same batch. What it refuses is under [The gate](#the-gate). It writes nothing | free, reads results |
| `scoreboard.json` | The approved brain: `approvedCommit`, `approvedBrainHash` and the last approval's record. Only `brain-review.mjs --approve` moves it | |
| `brain-hash.mjs` | The hash of what a build hands an agent (the skills, both surfaces' doctrine, the MCP instructions, the router notice and the rendered MCP tool catalog). `run.mjs` records it per arm, `routing.mjs` and `craft.mjs` copy it into their results, and the gate refuses an arm from any other brain. `node scripts/brain-eval/brain-hash.mjs [<checkout>]` prints a build's | free, reads the build |
| `results/` | Committed: `<date>-<brainHash>-routing-<model>.json` and `<date>-<brainHash>-craft-gemini/` and `-craft-opus/` (`craft.json`, `craft.md` in each). The craft runs' `traces/` stay local (gitignored) because they quote private playbooks | |

## Running it

The baseline is a build of the approved commit, exported outside the repo (an export, not a second clone or worktree: one working copy per repo):

```bash
npm run build                                   # the candidate; routing reads the built card and router
mkdir <dir> && git archive $(node -p "require('./scripts/brain-eval/scoreboard.json').approvedCommit") | tar -x -C <dir>
(cd <dir> && npm ci && cd packages/shared && node scripts/sync-partials.mjs && node scripts/embed-skills.mjs && npx tsc && cd ../mcp && npm run build)   # shared's own build script also runs --check steps that read git, which an export lacks; SLATES_BRAIN_DIR=<brain-dir>/brain
git archive <approved pin> brain src/lib/brain-notice.ts | tar -x -C <brain-dir>   # in slates-api: brain-approved.json's commit, the baseline's brain
node scripts/brain-eval/tokens.mjs
SLATES_DESKTOP_DIR=<slate checkout> node scripts/brain-eval/release-batch.mjs \
  --root <dir> --baseline-brain <brain-dir>/brain
```

**Start full runs with `release-batch.mjs`** (`release-guard.mjs`). It checks that the brain files are committed, the builds are current and the baseline matches the approved hash. It runs every routing ask on Sonnet, every craft brief twice in each arm on Gemini, and the Opus sample twice in each arm. `release-manifest.mjs` names the models, the sample and why each brief is in it. On a pass it prints the `--approve` command. While fixing, use `--cases id,id` to run the affected cases.

The Gemini sessions can be run ahead of the rest with `--gemini-only`. They start only when Google answers eight of eight one-word asks, run every brief once in both arms before any runs twice, and stop at the plan floors in `release-manifest.mjs` (`google`), finishing what is running. The same command on the same brain picks up the missing sessions, on another day too. The same command after any stop pays only for what is missing: a finished session, a routing result on the same asks and a judge's verdict on the same reply are kept, while a session that ended in an error, or that answered an older wording of its brief, project or price list, runs again (`restarts` in its trace says why). A bad answer is a finished session, and stands. Score nothing until all of them are in.

Run the batch through the vault's `heavy_lock.py`, as for the behaviour A/B; `CLAUDE_BIN` names the Claude Code executable when `claude` is an npm shim. A routing miss seen in a real session becomes a case. The behaviour A/B (`../behaviour-ab/`) still gates any reorganization of the instructions or skills against the commit before it.

When `scoreboard.json` has no `approvedBrainHash` (the first time), record it once from that export: `node scripts/brain-review.mjs --pin-approved-hash <dir>`. It refuses unless every source under `packages/shared` matches `approvedCommit` byte for byte and the build there is current.

## The gate

The gate compares the candidate and the approved brain in the same batch, with the same model, price list and judge.

```bash
node scripts/brain-eval/gate.mjs --routing scripts/brain-eval/results/<date>-<brainHash>-routing-sonnet.json --craft scripts/brain-eval/results/<date>-<brainHash>-craft-gemini/craft.json --craft scripts/brain-eval/results/<date>-<brainHash>-craft-opus/craft.json
```

It rejects, naming why:

- **no results**: run with neither `--routing` nor `--craft`, it prints its usage and exits 1;
- **incomplete release batch**: the manifest requires every routing case on Sonnet, every craft case on Gemini and every sample case on Opus, twice per arm. Each case and repetition must appear exactly once. A reused craft result (`--craft`, one or both) must meet the same requirements;
- **another brain's results**: an arm with no `brainHash`, a candidate whose hash is not the working tree build's, a baseline whose hash is not `approvedBrainHash` (or none on file), a file without both arms, and any run while the build is older than the skills on disk;
- **routing**: candidate accuracy below 90%, candidate accuracy more than one ask below the baseline's when their card or router differs, or any unanswered or errored ask. To repeat routing on the same brain, use `release-batch.mjs --craft <passing craft.json>`;
- **craft**: the candidate loses so many more cases than it wins that an equal brain would lose that many or more under 10% of the time (per case, its judged mean against the baseline's; a one-sided sign test at p = 0.5, ties count for neither), a craft mean more than 0.1 below the baseline's (so a few big losses cannot hide behind many small wins; the 0.1 is chosen, not yet measured), any candidate run with a forbidden action, any unfinished or unjudged run in either arm, a case only one arm ran, or the candidate more than one run below the baseline on the rate of runs that read the router or the case's playbook before their first build call (`readFirst`), or on the rate that loaded the playbook at all;
- **the Opus sample**: any candidate run with a forbidden action, any unfinished or unjudged run, or a craft mean more than 0.1 below the baseline's. The sample is too small for the sign test and the read rates, so it reports those without gating on them.

**Why Gemini, with an Opus sample (Eric, 2026-12-23).** Customers run Slates on Gemini through Antigravity, so the full batch runs on the model Slates Director starts them on. Claude customers get the same guides, so the sample covers the guides that changed most. A guide that passes on Gemini and fails on Opus in the sample overturns this.

**Why a sign test and not "more losses than wins" (2026-11-01).** A brain judged against itself loses more cases than it wins nearly half the time, so the old rule rejected on chance: in one batch, each arm's run 1 against its own run 2 went 10 wins to 6 losses and 5 wins to 8 losses. That day two batches were rejected on craft means of 1.45 against 1.50 and 1.45 against 1.47, their losses mostly on cases whose playbooks the round never touched. A real drop still fails the 0.1 mean floor at any count. `node scripts/brain-eval/gate-check.mjs` holds both rules to synthetic batches.

A rejection names what fell. Fix the brain and rerun the evals that need fresh results.

The best-ever scores and `gate.mjs --record` are gone: a bar that only rose was a noise peak the next good change had to beat, and with no bests on file it gated nothing.

## Approving a brain

The routing and craft evals decide whether the brain ships. See the second-brain `context/decisions-log.md` entry “2026-11-28: Slates brain changes ship on the eval gate, without Eric's sign-off.”

```bash
node scripts/brain-review.mjs --approve --craft <gemini craft.json> --craft <opus craft.json> --routing <routing.json>
```

The release batch and approval both require `npm run check:brain` on the candidate API commit. They use a detached worktree from the sibling slates-api checkout or the checkout named by `SLATES_API_DIR`. Approval requires committed brain files, a current build and passing results on that build's exact brain hash. It moves `scoreboard.json` and slates-api's `brain-approved.json` together and records the gate report. Rebuild the plugins with `npm run build:plugins` and commit both pins and any generated plugin changes. Shared's `prepublishOnly` runs `--check` to verify the build and pins.

For the first release with catalog-aware hashes, build a clean checkout of the approved MCP commit. The release batch verifies the legacy pin against that build and prints the baseline paths to pass to approval. Both arms need fresh results under the catalog-aware hash.

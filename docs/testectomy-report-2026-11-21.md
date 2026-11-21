# Testectomy pass: release/2.4.7 test suite (2026-11-21)

## testectomy: ParadigmEve (Vitest suite, `test/`)

Before → after (full verify, `npm run verify:ci`): 6,582 tests run / 601 s of Vitest → 6,542 tests run (21 listed tests skipped, 1 file excluded) / 396 s of Vitest. No tests are expected to fail.
The same suite without the skip list (`npm test`): 6,582 tests / 433 s, all passing. The test fixes alone account for 168 s of the 205 s saved.
Lines: tests +19 / −5 in 4 files; new skip mechanism `test/skip-in-full-verify.ts` (21) and `test/skip-in-full-verify.json` (138); config +13 / −5. No production lines changed.
Baseline: green. 6,582 passed, 44 skipped, 0 failed. Typecheck, comment ratchet, locale audit, privacy and notices checks all pass. The 44 baseline skips are platform-gated (`skipIf`/`runIf` for POSIX, macOS or live hosts) and run on the CI hosts where they apply; none is skipped on every run.
Specs written: none (pruning only; see Follow-ups).

Scope: the owner asked to mark tests that have historically never failed as skipped in full verify instead of deleting them, with no GitHub issues and no commits. The skill's DELETE verdict is therefore **SKIP**: the test stays in the repository and still runs with `npm test`.

Bugs (0): no product defect found. One dead-code question is listed under Open questions.
Kept (626 of 647 classified declarations): every row has a keep-bar reason in the audit ledgers. The few kept tests that looked like junk are listed under "Kept on purpose".
Fixed (4): listed under "Fixed tests" below.
Converted (0): four CONVERT candidates are listed as follow-ups. None was applied in this pass.
Gaps filled (0).
Bite check: 5 mutations to production code (`extension/background.js` ×2, `extension/chatgpt-dom.js`, `src/main/session/store.ts`). Each fixed test failed on an assertion and the mutations were reverted. `git diff` shows no change to those files.
Skipped in full verify (21 tests + 1 file): grouped by junk pattern below.
Proof run: listed at the end of this report.

## How "never failed" was measured

- **Per file:** `git log --follow` in this repository, plus the upstream chat-on-steroids history for files that came from it (186 of 329 test files). 106 files were never modified after their creating commit.
- **Per test:** `git blame` over every test declaration (5,889 declarations), in both histories, matched by test title. 3,495 declarations were never modified after they were written, and they took 959 s of the 1,909 s summed test time.
- **Limits of the proxy:**
  - This repository's history starts on 2026-09-17, and most test files arrived in the 2.2.5 import commit.
  - A test can fail and catch a regression that is fixed in production code without the test changing. Git does not record that.
  - No CI run history was available here (`gh` is not installed).
  - So "never modified" is the best local proxy, not proof. That is why every skip also needs a junk pattern and no keep-bar rule.

## Classification coverage

- Classified in full, one verdict per declaration with an evidence line: 647 declarations.
  - Every test in the 106 never-modified files, except `candidate-eval.test.ts`, which is handled as a whole file.
  - Every never-modified test in the three slowest jsdom suites: `renderer-timeline`, `renderer-state` and `model-picker-state`.
- Auditor verdicts: KEEP 607, SKIP 31, FIX 5, CONVERT 4.
- After my review of every SKIP: 21 skipped and 10 overridden to KEEP (listed below).
- The other ~2,700 never-modified declarations sit in large files that changed elsewhere (`content-script`, `bridge`, `mcp`, `session`, `agents`, `extension`). They were not classified in this pass and are left untouched, which the skill treats as KEEP. They are the next areas; see Follow-ups.

## Skipped in full verify, by junk pattern

Mechanism: `test/skip-in-full-verify.json` holds every entry with its pattern and evidence.

- `npm run verify:ci` and the CI locale job call `vitest run --mode verify`.
  - In that mode, `vitest.config.ts` excludes the listed files.
  - It also loads `test/skip-in-full-verify.ts`, which skips the listed tests by full name.
  - Each skipped test shows in the run as `↓ … [listed in test/skip-in-full-verify.json; runs with npm test]`.
- Every other run still runs everything: `npm test`, `npm run test:affected`, a plain `npx vitest run <file>`, and the CI plugin step.
- To put a test back into full verify, delete its entry.
- The mechanism is plain Node and Vitest config, with no shell syntax, so it works the same on Windows, macOS and Linux.

### Dormant developer tool (1 file, 19 tests, 113–218 s of worker time)

- `test/candidate-eval.test.ts`: tests the Phase-0 candidate-eval experiment harness (`scripts/candidate-eval`). No package script, CI job or shipped code runs that harness, and its experiment closed with 2.3.8. 13 of its 14 declarations have not changed since 2026-10-10. Each test builds git fixture repos and spawns git and node many times. Run `npx vitest run test/candidate-eval.test.ts` before the next harness run.

### Duplicates another test (11)

- `schedule-acceptance-core` "resolves Stockholm spring-forward gaps…": same input and expected instant as `schedule.test.ts` "moves a spring DST gap to the first real local minute".
- `schedule-acceptance-core` "resolves Stockholm fall-back folds…": same input and expected instant as `schedule.test.ts` "uses only the first real instant in an autumn DST fold".
- `schedule-acceptance-core` "never interprets unknown user time as free time": the same rule at the same resolver is in `user-schedule.test.ts`.
- `schedule-acceptance-main` "uses optimistic CAS for edits and rejects a stale revision": covered by `schedule.test.ts` "uses optimistic revision fencing…".
- `schedule-acceptance-main` "rejects executable schedule creation when context prose/provenance has no user authority": a bare `.rejects.toThrow()` passes on any error. `schedule.test.ts` "requires the authorization hash to match executable work and never treats provenance as authority" guards the same rule against the authority message.
- `schedule-acceptance-e2e` "resolves overlap only after Eve has an explicit bounded duration": covered by `schedule-projection.test.ts`.
- `long-running-request-continuity-acceptance` "navigates %Thread/#Quilt and request/result sources…": the same navigation and ambiguity refusal as `workspace-reference-links.test.ts`.
- `installer-art` "keeps the two approved goddess PNGs as the canonical locked artwork": the SHA-256 lock lives in `scripts/make-installer-art.mjs`, and the kept `--check` and bitmap tests run that script.
- `tray-image` "retains the colored status raster as a Windows fallback…": the same pixel assertions as the kept Linux status-dot test.
- `native-notification-dedupe` "does not merge distinct turns or request states": distinct keys are also exercised by the kept bounded-set test.
- `model-picker-state` "uses the alternate shell picker owner and portal…": the same flow, plus a second reasoning control, is run by the kept test "collapses equivalent intelligence and reasoning controls to one exact shell picker owner".

### Restates constants or mock call arguments (4)

- `window-icon` "uses the packaged branded runtime PNG on Linux" and "uses the packaged goddess PNG explicitly for Windows…": they assert the exact path string the helper builds. A rename fails them, and they cannot detect a missing icon file.
- `exec-output-budget` "separates the default budget from the safety ceiling": restates the two numbers. The kept outcome tests fail if truncation or clamping breaks.
- `preload-plans` "exposes only the named Plans CRUD/lifecycle IPC calls": asserts channel names passed to a mocked `ipcRenderer.invoke`. The main side of the Plans channels is exercised in `ipc.test.ts`.

### Exact source grep (2)

- `search` "keeps the breadth-first directory queue append-only…": greps for `let directoryHead = 0;`. A rename fails it, and the other name-search tests still exercise search.
- `archive-preload` "types Archive IPC with the renderer-safe contract…": greps a type-only import, which has no runtime effect and which typecheck already enforces.

### Depends on nothing (2)

- `long-running-request-continuity-acceptance` "keeps an optional Pin-to-%Thread prompt inert…": the check-in owner has no path that creates pins, so "pins stay empty" cannot fail.
- `pet-choreography` "keeps carried text on the authored hand anchors…": it only checks that points are finite and inside an arbitrary 0–160 px bound. The kept release test pins the geometry.

### Fixture supplies the owner's result (1)

- `long-running-request-continuity-acceptance` "recovers a missed meaningful progress ping and dedupes…": the dedupe comes from the test's own claim ledger, not production code. `request-checkins.test.ts` covers the owner.

### Depends on the past (1)

- `renderer-timeline` "does not expose the retired End turn menu action": asserts that a removed control stays removed.

## Kept on purpose (proposed SKIP, overridden to KEEP)

- `installer-art` "wires only generated goddess derivatives into every visible assisted-NSIS art slot": package-contents contract (keep bar 6). Only its "old paths absent" line is junk.
- `fsops` formatBytes table: formatter (keep bar 4). The auditor rated it low confidence.
- `agent-plan-renderer` completed-step styling: carries the only "Completed" aria-label check.
- `edit-context-menu` handler test: the only proof of the native edit menu wiring.
- `renderer-state` aria-current for the selected settings tab and Setup step: the tab half exists nowhere else.
- `schedule-acceptance-core` "does not mint executable authority from Plan, Pin, Thread, or chat prose": a security rule (keep bar 2).
- `schedule-acceptance-main` exception-window test: the create path's 7-day check is not proven elsewhere.
- `schedule-legacy-authority` pre-2.3.4 digest: a compatibility contract for stored schedules (keep bar 6).
- `release-visual-selection` scoring rules: they assert a rule ("prefer a clear user action"), not the weights.
- `tray-image` Linux status dot: the only guard that running and stopped stay visually distinct.
- Also kept, though they look like source greps:
  - `continuation-marker` "is mirrored exactly by the Companion": the extension cannot import the shared regex.
  - `extension` "never sends tool arguments or secrets out of the page context": security.
  - `extension` goal deadline above the app timeout: reads both values and guards a real past regression.

## Fixed tests (assertions unchanged; each now awaits the real signal or moves the clock)

1. `test/session.test.ts`: every test now gets its own sessions root in `beforeEach`.
   - All 159 tests had shared one root, so each later test scanned every session the earlier tests left behind. Tests ran 5–20 s each, and the file needed 90 s and 240 s per-test timeouts.
   - The file now takes 35 s alone instead of 207 s, and 30 s instead of 340 s inside the full run.
   - Bite check: dropping the newest-handoff guard in `pruneSessions` makes "never prunes the session holding the newest handoff" fail.
2. `test/project-successor.test.ts`: in the fake Chrome tabs, the created page now redeems its `clf=` command marker, as the real Companion does.
   - Five tests had waited out the 15 s `SUCCESSOR_REDEEM_WAIT_MS` each. The file now takes 0.1 s instead of 75 s.
   - Bite check: forcing `successorChatBase` to the root makes two tests fail on the URL assertion.
3. `test/desktop-input-maintenance.test.ts` "places an offered worker in its unfocused background window…": the same marker redeem fix, applied in this test only. It now takes 0.02 s instead of 15 s.
   - Bite check: `autoDiscardable: true` in background placement makes it fail.
4. `test/model-picker-state.test.ts` "keeps conflicting provider picker owners ambiguous…": now uses fake timers for the 15 s picker deadline. jsdom schedules its timers on Node's, so moving the clock is enough. It now takes 0.07 s instead of 15 s.
   - Bite check: changing `triggerCount > 1` to `> 2` makes it report `picker_open_failed`, and the test fails.
   - `afterEach` now also restores real timers.

## Open questions

- `src/main/archive/archive-memory.ts`, the `.evechat` export/import path, and the archive rebuild and integrity-summary functions have no production importer; only their own tests call them. Are they meant to ship in 2.4.7, or are they dead code with tests keeping them alive?
- `scripts/candidate-eval/release-visual-selection.mjs` has the same question as the harness: if it is retired, `release-visual-selection.test.ts` can join the skip list.
- `copilot-auth-keeper.test.ts` assumes nothing listens on 127.0.0.1:8000, so it may behave differently on a machine running a real gateway. Not reproduced.
- `pet-activity.test.ts` says "exact deadline" but asserts 2 s past it.

## Follow-ups (not done in this pass)

**FIX (time and flake):**
- `model-picker-state` "reports a bounded diagnostic when no native model picker trigger exists" waits about 18 s on real time. Fake timers alone did not settle it, probably because a deadline loop reads jsdom's own `performance.now()`.
- `model-picker-mixed.test.ts` waits 15 s. It is new in the latest 2.4.7 commit, so it was left alone.
- `content-script` "refuses matching rendered text when the current exact provider user object contradicts it" waits 15 s.
- The `renderer-timeline` `append()` helper sleeps a fixed 500 ms on 32 call sites.
- `schedule-workspace-renderer` polls with `vi.waitFor`.

**FIX (assertions that cannot fail):**
- `exec-output-budget` ceiling test: its input sits exactly at the ceiling.
- `fsops` hash test: checks the format, not the value.
- `model-picker-state` timeout-constant test.
- Three trivially true asserts inside kept `renderer-timeline` tests.

**CONVERT:**
- `fsops` directory listing rows → the neighbouring listDirectory tests.
- `plugins-catalog` security loop → its first test.
- `request-checkins` duplicate → its keeper.

**Wall time:**
- `renderer-timeline.test.ts` (251 s, one worker) is now the long pole, then `renderer-state` (140 s).
- Each test boots the whole renderer, so splitting each file in two would let Vitest run the halves in parallel without changing any assertion.

**Next classification areas:** the ~2,700 never-modified tests in `content-script`, `bridge`, `mcp`, `session`, `agents` and `extension` (one area per pass).

**Test-only seams:** the `reset…ForTests` / `set…ForTests` exports stay. They are shared teardown, and no skip made one dead.

**Not written, by request:** SPEC.md files and the AGENTS.md test policy. They can be added cheaply on the next pass.

## Timings

| Step | Before | After |
| --- | --- | --- |
| rg, locales, comment ratchet, notices, electron | 6.6 s | 6.2 s |
| verify:privacy | 38.4 s | 28.6 s (varies run to run) |
| typecheck | 5.4 s | 5.0 s |
| Vitest main | 577.2 s | 372.0 s |
| Vitest computer.test.ts | 12.4 s | 12.5 s |
| Vitest mcp-shutdown.test.ts | 11.4 s | 11.1 s |
| **verify:ci total** | **651 s** | **436 s** |
| Summed per-file test time | 1,909 s | 1,096 s |
| Everything incl. listed tests (`npm test` equivalent) | 601 s Vitest | 433 s Vitest, 6,582 passed |

Measured on the maintainer's Windows x64 laptop with Vitest `maxWorkers: 4`, once per side.

## Proof run

- Baseline: every `verify:ci` step run separately and timed. All passed; Vitest 6,582 passed, 44 skipped, 0 failed.
- After: the same steps with `--mode verify`. All passed; 6,542 passed, 65 skipped (44 platform + 21 listed), 0 failed. `candidate-eval.test.ts` excluded.
- Everything without the skip list: 6,582 passed, 44 skipped, 0 failed.
- `npm run typecheck`: pass. `npm run lint:comments`: PASS. All comments added during the pass were removed to satisfy the ratchet; the reasons live in this report and in the JSON.
- `git diff --check` on changed files: clean.
- Each fixed file was run alone, before and after its change.
- Bite-check mutations were reverted. `git diff` on the three production files is empty.

## Files already modified before this pass (left as they were)

When this pass started, the working tree already had uncommitted changes in 57 tracked files and 2 untracked paths. None of them was edited by this pass: no file overlaps.

- `agent-arena/v0.2/*`, `agent-arena/v0.3/*` (13 files)
- `docs/adr/0001-exact-model-selection-proof.md`, `docs/adr/README.md`, `docs/vault/02-runtime-browser-recovery.md`
- `scripts/` (10 files, including `scripts/candidate-eval/*`)
- `src/main/` (20 files) and `src/renderer/` (4 files)
- `test/artifact-download.test.ts`, `test/computer-swapped-buttons.test.ts`, `test/pins-quilts-renderer.test.ts`, `test/plans.test.ts`, `test/workspace-library-navigation.test.ts`
- `transcription-engine/ldw/cli.py`, `transcription-engine/ldw/rpc.py`
- Untracked: `docs/adr/0004-localization-audit-advisory.md`, `docs/maintenance/comment-reviews/`

Changed by this pass:

- `.github/workflows/ci.yml`
- `package.json`
- `vitest.config.ts`
- `test/session.test.ts`
- `test/project-successor.test.ts`
- `test/model-picker-state.test.ts`
- `test/desktop-input-maintenance.test.ts`
- New: `test/skip-in-full-verify.ts`, `test/skip-in-full-verify.json`, and this report

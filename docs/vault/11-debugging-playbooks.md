# 11 — Debugging playbooks

Back to [vault index](README.md).

These are **evidence collection orders**, not permission to apply broad repairs. The recurring rule is: identify the earliest false fact, then fix its owner. Do not add a downstream retry/watchdog to compensate for an upstream identity or durability bug.

## Wrong chat was touched

Collect in this order:

1. exact ChatGPT conversation id(s), not sidebar title;
2. local session id and `meta.json` current chat plus conversation lineage;
3. request-id attribution around the action in `events.jsonl`;
4. current block/supersession state;
5. any browser repair token/reason/claim in app logs;
6. whether Compact & Resume had already moved A -> B.

Inspect:

- `src/main/mcp/call-context.ts`
- `src/main/session/correlation.ts`
- `src/main/session/store.ts`
- `src/main/bridge.ts`
- `src/main/session/continuation.ts`

Do **not** select the intended chat from title, newest timestamp or visible foreground tab.

Before any repair/reload, prove the target is still the same registered document and not a
focused human ChatGPT tab with an active draft, voice, typing or pending navigation. A pinned
or newly retargeted tab is not disposable recovery capacity. See
[browser repair custody](02-runtime-browser-recovery.md).

## Message was duplicated, lost or appeared in the wrong transport

Start with the durable `session-input` row, not the browser composer.

Questions:

- Was the row still `queued`, claimed by `tool`, claimed by `browser`, or `sent`?
- Was `offeredAt` present?
- Was browser Send authorized?
- Is there a stable `messageId` / `deliveredAt`?
- Was a later exact request seen that proves tool receipt?
- Did a positive terminal turn allow route transition?
- Is the entry a user instruction, Goal/finish debt, worker/Prime finding, restart wake or
  legacy heartbeat attention? The current 22-minute review itself runs in a worker.

Never automatically replay an ambiguous browser send.

For a red **“Not sent: the browser did not pick up this message within 60
seconds”** row, distinguish the original queue record from what the browser
actually observed. If the row is still owned by nobody and has no offer,
Send authorization, message id or receipt, the 2.4.4 c3 UI should show one
**Force Send** action and **Dismiss**, in separate non-overlapping positions.
If any browser claim or uncertain Send exists, **Force Send must disappear**;
only manual **Restore to composer** and **Dismiss** are appropriate. Preserve
the current composer draft, do not force-click a send to debug the row, and
do not treat disappearance of an Activity warning as proof of delivery.
See `test/renderer-timeline.test.ts` and `test/session-input.test.ts`.

### Force Send seems unavailable or refuses to send

Check `src/main/session/input.ts::forceBrowserInput`, `forceSendRefusal`,
`forceBrowserContextValid` and `src/main/session/start-input.ts::forceSendDesktopInput`:

1. Locate the **original** durable user row by id. Confirm it is queued or has the specific
   pre-pickup browser-start failure, with no tool/browser owner, offer, Send authorization,
   delivered message id or receipt. A cancelled ambiguous send is ineligible.
2. Check exact local session and conversation lineage after Compact & Resume, Block/privacy
   status, and any selected model **family and reasoning effort**. A `-thinking`/`-instant`
   observed lane suffix may be equivalent to its selected model family; distinct models are not.
3. Identify a same-session competing **user** queue row or browser Send. **Queued** app-owned
   findings and attention rows alone must not block the author's untouched row; a different chat's
   pending wake likewise must not occupy this composer.
4. At final browser admission, inspect current target route, human draft/voice activity and
   native Send evidence. A successful Force Send is still one attempted transport, not proof
   ChatGPT accepted it; never manually type a duplicate to make the queue look empty.

The 2026-10-16 source includes regression tests for same-session blocker filtering and the
exact GPT-6 model-family comparison (`test/session-input.test.ts`). A local acceptance result
for one forced message does not prove every privacy/duplicate edge has been exercised.

## Copilot EVE-Al does not read, or an upstream tool round fails

First identify the **exact Eve session, input/turn and bound Microsoft conversation**, its
selected Copilot model and its signed gateway account. Inspect the recorded session's
`tool_call`, `chat_error` and `turn_end` events and their actual `contentRecipient` and tool
status. Read-only sources are the session archive, redacted `app.log`, and in a debug build
the `COPILOT DEBUG` boundary metadata (`agent_prompt_prepared`, `gateway_response`,
`gateway_refusal`, `conversation_bound`). A gateway diagnostic ID or status can help join
events, but a log line or an upstream Copilot response alone does not prove a Core tool ran.

1. **No guide read:** Check that the opening activated `# EVE-Al suite`, that the offered Core
   catalog includes `read`, and that the first Copilot request contains the EVE-Al guide-read
   directive. If Copilot instead replies in prose or a `final` envelope, no `read` was invoked;
   the first-turn gate reports *did not successfully read EVEAL.md* and fails the turn.
   `COPILOT_TOOL_PROTOCOL_REJECTED` means a malformed/unoffered/oversized JSON tool request
   was rejected before execution. A JSON request printed in Microsoft's page is only a
   proposal. The required receipt is a successful Eve `read` for
   `/paradigmeve-eveal/EVEAL.md` (or its supported line range), in the local tool events.
2. **Read succeeded, later gateway refusal:** Correlate the successful local `read` event with
   the next `EVE VERIFIED TOOL RESULT` round and the gateway's following HTTP status. The read
   gate was met, but neither suite completion nor later tool execution follows from it.
   Inspect the redacted gateway error category and diagnostic ID if present. A `502` or other
   5xx is an **uncertain upstream outcome**, not proof of quota exhaustion, an account switch,
   or that Microsoft never received the turn. Even if a message says quota or rate limit,
   record that as the returned refusal until the route's actual limit is independently proven.
   A signed 429 belongs to the client's before-upstream refusal set, alongside
   400/401/409/422; it does not authorize an automatic replay.
3. **Account or gateway gate failed:** Compare the signed read-only `/health` fields
   (`authenticated`, `auth_state`, `gateway_build`, account fingerprint/aliases, account type,
   tenant, license/scenario and advertised models) with the existing session binding.
   `COPILOT_ACCOUNT_OR_SESSION_CHANGED`, `COPILOT_UPSTREAM_ID_*` and
   `COPILOT_UPSTREAM_UNCERTAIN` are identity/dispatch fences; preserve the existing owner.
   Same-account fingerprint aliases require the authenticated gateway's proof. Never use a
   personal/free account in place of the bound organization account or move a Microsoft UUID
   to a different Eve conversation to bypass a refusal.

For offline Windows sign-in triage, `scripts/copilot-token-doctor.ps1` reads the gateway's
private cache and outputs bounded metadata without token values, network calls or renewal;
it cannot prove Microsoft accepts chat. A debug gateway may already have bounded
`gateway-debug.jsonl` metadata under its private session diagnostics directory, but the
one-shot `copilot-request-capture.ps1 -Arm` changes future capture behavior and is **not**
a read-only diagnostic. Do not print raw `token.json`, cookies, full prompt captures or
credentials into reports. Do not navigate the active ChatGPT tab, open Edge to test sign-in,
send provider probes, clear the ledger, retry an uncertain upstream send or silently switch
provider/account while investigating. See `copilot-agent-runtime.ts`, `copilot-client.ts`,
`copilot-conversations.ts`, `session/ollama-chat.ts` and tests
`copilot-agent-runtime.test.ts`, `copilot-client.test.ts`, `ollama-chat-provider.test.ts`.

## Worker appears dead

For experimental **Google Antigravity ACP** workers, distinguish
`invited` from `active`, inspect the exact run and worker result, and
check the redacted `app.log` markers. A `finished` worker can contain
Google provider-error text rather than a successful response. For
CLI executable path/PATH, API-key authentication, HTTP 400, Paid Tier
HTTP 429, signed CLI and restart behavior, read
[26 — Gemini ACP worker troubleshooting](26-gemini-antigravity-acp-workers.md#troubleshooting-decision-path).

Check broker state before opening/replacing anything:

- active run id and owning agent conversation (the broker records this as `prime` internally);
- worker state (`active`, `detached`, `sleeping`, `waking`, terminal);
- exact worker conversation id;
- browser tab census / worker revival command status;
- latest first-hand tool/turn liveness;
- whether the chat is blocked or superseded.

A closed tab only proves **detached**, not finished. A browser revival ACK only proves message acceptance, not active worker liveness.

For a heartbeat review worker, inspect the app-owned debt key and broker's actual assigned
review task before reviving it. A silent review worker can be slept and reused with bounded
backoff, but its missing `chat_review_complete` receipt means the epoch is still pending.

## Plan went backward after restart

Compare:

1. first-class durable `plans` state;
2. the session's `plan.json` projection;
3. Plan provenance session id/checklist steps;
4. archive state and `updatedAt`.

Current contract: session-plan data is import-only once a matching first-class Plan exists. If a stale
session projection overwrites newer first-class progress, that is a regression in `plans.ts`, not a
reason to manually edit AppData.

## Worker completed work but Eve activity shows only one Done Plan

Separate **worker run history**, **session-local Plan** and **first-class Plan catalog** before
changing filters. In order:

1. Inspect the worker broker's exact run/worker conversation and its recorded `update_plan`
   calls. If a worker never called `update_plan`, there is no worker Plan to display; tool activity,
   completion prose and `agents action=finish` do not create a backfilled checklist.
2. If a Plan exists, follow `provenance.sessionId` through `origin.kind=worker` (or the
   `resume.fromSessionId` chain); `plans.ts::planAudience` assigns it to Eve activity from this
   **durable ancestry**, not the worker name or sidebar title. A missing/ambiguous source cannot
   safely be guessed into the worker category.
3. Check the first-class `plans` catalog, session `plan.json` revision, and section (`live` or
   `done`). A completed checklist can be Live/Ready to archive before its actual archive. For
   worker Plans, exact delivered finish-report evidence can trigger automatic archive; inspect
   `archiveWorkerPlansForDeliveredReport` and worker `reportMessageId` when a completed Plan is
   unexpectedly still Live. Human Plans require the user's archive action.
4. Compare Eve activity and human-facing Plans/Verified work projections with these same
   source records. A missing visible Plan after a proven worker `update_plan` is a projection/
   attribution issue; a missing Plan without such a call is a worker workflow gap. A trailing
   "Report to Prime" checkbox on an older worker Plan is not substantive unfinished work.

The current broker asks the **heartbeat review worker** explicitly to create its own Plan.
For other multi-step workers, provide that requirement in the assignment and verify the real
`update_plan` receipt; do not describe historical workers as though they all have Plans.

## Pin points to the wrong recorded source conversation

Determine whether the source has a stable message/call identity and whether the session crossed Compact & Resume.

The correct fallback is a **saved Pin without a false live link**, not “link it to the session's newest conversation.” Inspect:

- `src/main/pins.ts`
- `src/renderer/pin-provenance.ts`
- session `chatIds` lineage.

## Tool calls land in Unattributed activity

Symptom: `request attribution: no page evidence for <id> within 20000ms`, `identity_ms=20000`, and
`work_context` reporting `shared-eve`. All calls of one assistant turn share one request id.

1. Compare the failing request id with the turn: did the turn start before the current app process
   (`app started`) or before the tab's last reload? ChatGPT announces the id only when the turn starts,
   so a turn spanning an install needs the reconnect re-offer; test attribution with a **fresh user
   turn** instead.
2. In the Eve tab, check `performance.timeOrigin` against the install time. A page loaded before the
   Companion update still runs the old `usage.js`.
3. Arm a read-only stream probe (wrap `fetch`, record only event types and the key paths of
   `request_id` / `conversation_id` in `/backend-api/f/conversation`, plus `cos-request-origin`
   posts). If the stream shape moved, fix `usage.js`; if the id was forwarded, follow it through
   `/correlations` in the bridge.
4. A healthy join logs `attributed to <conversation> from its earlier stream sighting`.

Inspect `extension/usage.js`, `extension/content.js` (`flushStreamRequestOrigins`,
`currentStreamSightings`), `src/main/bridge.ts` (`/correlations`, `completeEarlySighting`) and
`src/main/mcp/inbound.ts`.

## Eve replies are missing from an app chat

Symptom: user messages record but no `assistant_message` appears, turns stall at "No visible progress
for ten minutes", and queued app messages wait behind a turn that never ends.

1. Search the session's `messages/` and `events.jsonl` for `assistant_message` across sessions; a
   global absence starting on one date points at a ChatGPT page change, not one chat.
2. Confirm the running Companion build (manifest `version_name`) matches the installed one.
3. In the live tab, ask the installed `fiber.js` for one scan (`clf-fiber-ask` → `clf-fiber-reply`) and
   inspect `turns[].messages`. Empty turns with visible replies mean the page model moved: walk the
   exchange's React fibers for where the reply's provider id now lives (props, hook state, context)
   and report only structure, never text.
4. Build the regression fixture from that probed shape, and run the shipped `fiber.js` + `content.js`
   together end to end; hand-written descriptors hid this class of break twice.

If ChatGPT instead displays a bare transport-error notice without a native Retry control or
alert role, inspect `extension/chatgpt-dom.js` error detection before diagnosing the whole
assistant stream as empty. Read current source and build a fixture for the exact rendered shape;
do not reload a healthy, actively generating page just to collect evidence.

## Stale "Still working" request toasts

A Request Trail record stays `running` after admission. A toast must still need live proof (see
[Current state](10-current-state-and-acceptance.md)): compare the record's origin session `endedAt`,
`activeTurnId` and `finishTurn.startedAt`, and whether a newer record exists for the same session.
Inspect `src/main/request-trail-checkins.ts` (`liveRequestTurns`) before touching the notifier.

## Eve says connected but Companion is not usable

Separate these facts:

- MCP tunnel connected?
- Companion token paired?
- Companion authenticated traffic present recently?
- exact ChatGPT tab census nonzero?
- a **current-version / protocol-15 document** registered after this app process started?

For reinstall, inspect the chosen controller log and `app.log`. The current controller's readiness
fence is protocol 15; a successful fence means a current Companion document is registered, not merely
that the Electron process relaunched.

## Upgrade/reinstall seems to stall

Do not pre-close Eve/Chrome. Check:

1. only one package builder owns `release/`;
2. installer timestamp/hash actually changed after build completion;
3. external `windows-self-reinstall.ps1` process is alive;
4. installer log shows the app-running prompt and accepted close;
5. installed Eve process comes back;
6. `/recovery` current document proof reports bridge 15 and `ready=true`;
7. installed `app.asar` matches the package before declaring success.

For a debug-flavor rehearsal, also verify Settings -> Agents & automation reports `Build channel: debug` and use `-InstallerPath .\release\ParadigmEve-Windows-x64-debug.exe` rather than the controller's canonical shipping default.

## Plugins settings keeps opening

Inspect durable `plugin-refresh` rows:

- surface;
- schema id versus completed schema id;
- connector name;
- exact app id;
- `attempted`, `required`, `manual`, `deferred`.

Name-only identity change should not create perpetual browser maintenance. An identity-only row with
no app/attempt/completion proof should become deferred until a real declaration change creates new work.

Companion extension update is not connector schema refresh.

## Relative path resolved incorrectly

Check exact caller conversation identity and `workspace.ts` first. A workspace belongs to `chat:<conversation-id>`, learned from prior absolute paths.

If there is no exact caller identity, relative resolution should be refused. Never add a global cwd fallback.

Then verify the path still passes `sandbox.ts` realpath containment; workspace convenience never widens permission.

## Heartbeat keeps reappearing

Inspect the bounded durable `state/chat-review-heartbeat.json` debt, its `reviewLane`, exact
key, `planBatch`/`planAcks`, the worker broker task and its source session records. Read only
the debt's locally recorded session window and selected Plan provenance. **Do not inspect
ChatGPT browser history** to fill a missing source. The worker's permitted review calls and
Prime delivery are separate timelines.

Ask:

- Did the authorized **worker**, with this exact key, record direct `chat_review_plan`
  acknowledgements for every selected Plan and an accepted `chat_review_complete` receipt?
- Did the Prime source session move A → B via Compact & Resume or an exact owner transfer?
  Check lineage rather than assigning by recency.
- Did a worker turn end without that receipt? Check stale-worker revival/backoff before
  sending another identical task every minute.
- Was the finding sent to Prime, still pending, or preserved in `uncertainFindings` because
  a browser Send may already have happened? Never resend an ambiguous finding.

The review worker is **read-only** and can report a still-valid task; Prime decides whether to
execute it. A completed review does not imply that Prime executed any finding. The current
code tests worker-key authority, Plan revision fences, uncertain finding custody and broker
backoff; failed or blocked review remains reportable and may keep a durable debt.

## Compact & Resume or restart wake targets the wrong chat

Compare the exact session id, `chatIds` lineage, source A and successor B, pending recovery
input id/turn id, and continuation WAL stage before attempting any delivery. A durable startup
wake belongs to one interrupted turn and cannot be copied to a new guessed conversation; the
active Compact & Resume transaction prevents ordinary messages entering superseded A.
Destination `attempt` and `dispatch` checkpoints are distinct. A click with no acceptance
receipt may already have sent the handoff, so preserve its ambiguity. Browser repair must not
reuse the continuation command tab or overwrite a human-edited draft. Inspect
`src/main/session/recovery-memory.ts`, `src/main/session/continuation.ts`,
`extension/background.js` and `extension/content.js` before any corrective navigation.

## A failure after a tool/browser side effect

Before retrying, classify the boundary:

- **pre-claim failure** — usually safe to retry if current authority still agrees;
- **claim durable, side effect not attempted** — retry policy depends on that subsystem's checkpoint;
- **side effect may have happened, receipt missing** — ambiguous; inspect state, do not blindly replay;
- **receipt confirmed** — advance/close the obligation, do not redo it.

That pattern is shared by browser sends, plugin refresh clicks, worker delivery, continuation prompts and browser repairs.

---

> **Implementation contracts.** The sections below moved here unchanged from the former single-file
> `AGENTS.md` map. Their § numbers are kept so references such as “§14” still resolve; the
> [Vault index](README.md#former-agentsmd-sections) lists where each section lives.

## 19. Debugging, tests and working here

Before editing, inspect `git status --short` and `git diff -- <intended files>`. Reproduce one
concrete identity through the relevant owners. State the intended behavior and the first wrong
transition, then repair that owner. For a race, pause A before publication, complete B, resume A
and prove it cannot overwrite/resurrect B. Prefer exact epochs/receipts and serialized semantic
mutations over sleeps. Add a meaningful regression for production behavior, including the
neighboring negative case; documentation-only changes need documentation checks instead.

Browser-facing fixes require hands-on work in the real signed-in ChatGPT page. Inspect the
current native DOM, editor and turn evidence before designing a fix; do not infer provider
behavior from mocks or old selectors. Reproduce briefly, repair the earliest wrong boundary,
then reload the changed extension/install the changed app and repeat the real user flow.
During broad acceptance, rotate through compaction, workers, Desktop input, native images and
transcript/turn start-and-finish behavior. Pass concrete failures to bounded fix workers while
continuing other checks. Reduce a repeated failure to a short reproduction instead of spending
the whole run replaying one long workflow; avoid optimizing speculative edge cases.

| Symptom / boundary | Open first | Nearest `test/*.test.ts` families |
| --- | --- | --- |
| Wrong chat, Unattributed, false tool failure | kernel → correlation → recorder | `mcp`, `correlation`, `attribution-repair`, `call-context`, `mcp-inflight` |
| Wrong path/project or cross-worker terminal | sandbox/workspace/projects → kernel/ownership | `sandbox`, `projects`, `kernel-project-workspace`, `workspace`, `swarm`, `codex-runtime-parity` |
| Missing/duplicate input, attachments, checkpoints or semantic review | input/chat-review-heartbeat → bridge → DOM/receipts | `session-input*`, `chat-review-heartbeat`, `input-delivery-integration`, `finish-input-integration`, `task-request`, `chatgpt-dom-input` |
| Worker family/slot/inbox/revival | agents → bridge → background | `agents`, `kernel-run-inbox`, `agent-communication`, `swarm`, `extension` |
| Unexpected tab/reload/model/refresh | operation owner → browser election → native observation | `bridge*`, `browser*`, `extension`, `content-script`, `model-*`, `plugin-refresh*` |
| Lost compaction or Goal debt | continuation/goal → store → bridge | `continuation`, `resume`, `goal*`, `session-finish` |
| Transcript order, UI clobber, usage | store/chronology → IPC → renderer | `session`, `chronology`, `renderer-*`, `timeline-scroll`, `session-usage`, `usage-observer` |
| Files/patch/output/code-mode | concrete tool owner → kernel serialization | `codex-*`, `exec-*`, `code-mode-*`, `mcp-tool-declarations`, `artifact-download` |
| Plugins/auth/native Desktop | manager/exposure/OAuth or computer frame owner | `plugins-*`, `computer*`, `tools-desktop-*`, `macos-*` |
| Startup/connection/shipping | lifecycle/config/connection or packaging script | `config`, `window-*`, `shutdown`, `tunnel*`, `packaging`, `update`, `third-party-notices` |

Discover current suites with `rg --files test`; do not maintain a stale suite count. Validate
both ends of every changed protocol: app↔extension, content↔MAIN, main↔preload↔renderer,
schema↔handler↔recorder and durable write↔restore. Run the nearest suites, adjacent boundary
tests and `npm run verify` for production edits. Build/package when that layer can differ.

```sh
npm run dev
npm run typecheck
npm test -- --run test/<target>.test.ts
npm run test:affected -- --list           # preview tests affected by uncommitted edits
npm run test:affected -- --base HEAD~1    # include the latest committed change
npm run verify:privacy
npm run verify:notices
npm run verify
npm run build
npm run dist                       # current OS, x64 + arm64
npm run dist:dir:mac:x64            # example unpacked target on a matching host
```

`test:affected` is a development feedback shortcut. It compares tracked and
untracked paths to `HEAD` by default, or to `--base <commit>` to include changes
already committed by an agent. `--list` previews the selected suites. It uses
Vitest's dependency mapping and keeps `computer.test.ts` and
`mcp-shutdown.test.ts` in separate processes. Changes to the runner, build
scripts, browser extension, native/resources and shared test setup force the
whole Vitest suite; source changes with no mapped tests do too. An empty result
for a clean `HEAD` says nothing about tests run before that commit. On Windows
PowerShell use `npm.cmd` if the `npm.ps1` execution policy blocks `npm`.

This command is an iteration aid, not an acceptance receipt. For a changed
protocol, also run the neighboring integration suites from the table above.
Before a reviewed production change is accepted, the `verify:ci` gate remains
required. Since the 21 November 2026 testectomy, it uses a **filtered CI
verification selection**, not every test in the repository: `vitest run --mode
verify` excludes the dormant `candidate-eval.test.ts` file and skips 21
individually listed tests through `test/skip-in-full-verify.json` and
`test/skip-in-full-verify.ts`. Skipped tests remain available under plain
`npm test` or ordinary targeted `vitest run` invocations. See
[the testectomy evidence](../testectomy-report-2026-11-21.md) when comparing test
counts and elapsed times. Partial tests do not make `npm run build` an
incremental installer or verify an installed application.

A remote agent with its own permitted cloud sandbox can use the same locked
Node/Vitest tooling without the Windows laptop: `npm ci`, then
`npm run test:affected -- --base <comparison-commit>` for iteration and
`npm run verify:ci` when the full suite is warranted. The comparison commit
must exist in that checkout (shallow Git clones may need more history).
`npm run build` bundles the application in that sandbox when an actual build
is needed; Windows and macOS packaging and live acceptance still require their
respective platform checks. GitHub's existing manual `workflow_dispatch`
runs the full cross-platform CI for an authorized pushed ref; do not treat
unpublished local 2.4.7 edits as available there.

Use `npm ci` for an intentionally needed reproducible dependency install, not as routine
cleanup of this shared tree. `verify:ci` fetches rg, checks locales, the comment ratchet,
privacy/notices/native-source metadata, typechecks and verifies Electron resolves.
It then runs Vitest in `--mode verify`: the main batch excludes both
`computer.test.ts` and `mcp-shutdown.test.ts`, which run in separate processes
in that same mode. For changes touching any skipped test, also run its ordinary
targeted suite. `vitest.config.ts` forces Node, bounded hooks/tests, `CLF_BRIDGE_PORTS=0`
and test-only `CLF_EVIDENCE_MS=1500`; never let tests contact the installed production bridge.
Opt-in live plugin/macOS probes are separate evidence, not implied by the ordinary suite.

When delegation is authorized, reuse a suitable worker. Give each assignment the project,
concrete task, evidence, allowed files, ownership boundaries, checks and expected handoff.
Use at most two direct development subagents concurrently by default; an explicit user instruction
to run a larger bounded batch overrides that default up to the product hard limit. Explicitly prohibit nested
delegation. Audit-only means no source/test/config/AppData writes beyond the named report.
The prime independently verifies important claims; parallel reports are hypotheses, not votes.

Record changes and actual checks in a focused worklog. Keep security reproductions/private
session material out of public docs and fixtures; follow `SECURITY.md`. Do not package, install,
commit or publish merely because a source/documentation task was requested.

Runtime data is under Electron userData: `%APPDATA%/ParadigmEve` on Windows,
`~/Library/Application Support/ParadigmEve` on macOS and the XDG config location on Linux.
Inspect exact session/state files (§4), never edit live ledgers as a repair shortcut. `logger.ts`
keeps a redacted 500-entry ring and bounded async `app.log` batches with rotation, explicit
overload omissions, a two-second final flush and separate `.crash` snapshot. Logs are human
diagnostics, not restart authority; secrets must never be printed to investigate a connection.

# 10 — Current state and acceptance

Back to [vault index](README.md).

**Current candidate line: 2.5.4.** Use the [2.5.4 notes](../release-notes/v2.5.4.md) for current scope; a source revision, packaged installer and installed dogfood pass are separate receipts.

**Historical 2.5.3 development evidence (22 December 2026):** The checkout was `release/2.5.3`, not yet tagged. The latest installed private candidate is **C16** for Windows x64; its full `verify:ci` and packaging passed. C16 contains the restart draft recovery ([ADR 0014](../adr/0014-clear-leftover-drafts-on-restart.md)) and the first post-compaction answer fix ([ADR 0013](../adr/0013-read-the-committed-page-copy.md)); both still need installed-app scenario checks. The CLI sign-in buttons, the fix that keeps the wake of a later restart, and the Echo update came **after C16** and require a new candidate. See the [2.5.3 release preparation notes](../release-notes/v2.5.3.md). The 2.4.1–2.4.8 cases below are **historical**. Source, tests, packages, installed bytes, provider replies and GitHub Release assets are separate levels of proof; never substitute one for another.

### 2.5.3 outstanding verification: Echo and the 33 UI languages

- **Languages:** the app offers 33: English source strings and 32 catalogs. Strict locale and Parakeet audits passed with **2,578 keys per catalog** (including 10 keys used by the new CLI sign-in UI). Direct parity and interpolation checks found no missing or extra catalog keys. Matching keys do not prove native-speaker quality.
- **Echo panels:** their text is translated and follows language changes in source. Switching among all 33 languages with each Echo state has not been checked in the installed app.
- **Echo itself:** [ADR 0011](../adr/0011-optional-echo-vision-model.md) owns its contracts. The installed C14 app shows the **Echo / FreeFall** shortcut and both Echo panels under **Settings → Agents & automation**. The model download, Echo app, microphone, desktop control and planning with a real provider have not been tried.
- **Terminal and caller proof:** in the installed app, exact Companion caller proof, read-only `provider_cli` status checks and approved-folder `exec_command` with auto-approve worked. Codex CLI (`gpt-6.3-astra`) and Claude Code (`claude-opus-5-6`) are now explicitly selected; both authenticated CLI status checks succeed. No delegated model run or new installed sign-in UI flow was performed for this acceptance record. A message sent from the ChatGPT phone app still needs its own check.
- **Kept sandbox files:** `test/contained-program-windows.integration.test.ts` covers `run_program` with `keep` in the real Windows sandbox. It runs only when `EVE_VERIFY_MXC_FIXTURE` holds the full path, with backslashes, of a packaged `contained-programs` folder, and needs Node in `C:/Program Files/nodejs`. Set `TEMP` and `TMP` to a folder outside `AppData`: started from a coding agent's shell, Node could not read `AppData` inside the sandbox and the test failed. It passed from two other folders on 22 December. A normal test run skips it.

Current 2.4.6 Guided setup evidence is split deliberately by level. The release line passed full
`verify:ci`, packaging checks, the real Windows `Load unpacked` picker (`1152` via focus → `Ctrl+A` → type,
with actual picker disappearance as the receipt), and a real-Chrome deterministic provider smoke
using production `setupPageStep()` with fixed synthetic tunnel/key data. The production guide HTML/JS
and its loopback action/status server were exercised in a disposable Chrome profile for the automatic
happy path, Companion false→true gate, automatic-failure manual fallback, manual recovery, and Stop
while an exact provider request remained pending. A later host smoke exposed a stale automatic-failure
banner after successful manual recovery; current source clears that presentation state without
restarting automatic setup. The setup family, typecheck/diff-check, real-Chrome regression, and
`accept:fresh-install` (**192/192**) pass with the fix. A truly pristine installed first run still
requires a disposable Windows VM/account or another machine; do not manufacture that evidence by
deleting the current user's AppData.

## 2.4.8 C25 — installed private candidate, release gates open

- **Installed:** C25 Windows x64 debug (December 2, 2026), built at the app-shell Fiber recording fix.
  One unattended Compact & Resume committed live after a long sleep, with session identity kept.
- **Source only, for C26:** escaped handoff-marker parsing; `/activity` always carrying the
  running local-call count so Compact & Resume never presses Stop on an unknown count; Eve
  routines more than 15 minutes late failed as `missed` instead of started late.
- **Open gates before a tag:** live Compact & Resume on the installed C26 started by hand,
  automatically, after sleep and from restart recovery, each keeping the session and sending once
  per side; a pinned, reproducible Copilot gateway for any public package; a live Gemini delegate
  round trip if the orchestrator is claimed.
- **Scheduling:** once and weekly at any `HH:mm`. No every-N-minutes, 60-second or 30-second
  trigger exists; that is planned as a separate interval lane in a later release.

See [2.4.8 release notes](../release-notes/v2.4.8.md).

## 2.4.7 C24 Copilot personal continuation — first live gate passed

On 9 November 2026, the running Windows gateway's SHA-256 matched the packaged
C24 build. A new follow-up in the previously blocked personal Copilot Eve session
completed with `CONTINUITY PASS`; signed gateway metadata reported the same
requested/returned upstream ID, and the user showed that response below an
older marker in Microsoft's **original conversation**. The durable ledger still
held the original account fingerprint and Microsoft UUID. This is live evidence
for same-account recovery without replacing the chat. Overnight natural refresh
*after* C24 installation, one human-controlled Eve restart, truly different-
account refusal and organizational account behavior are still unverified.
See [2.4.7 release notes](../release-notes/v2.4.7.md#c24-copilot-verified-legacy-account-alias--9-november-2026).

## 2.4.7 C28 — installed private candidate, conversation continuity accepted

On 11 November 2026 the C28 Windows x64 debug candidate was installed after
independent installed/package byte checks. The human sent into the previously
established personal Copilot chat after the update, and the response retained
the earlier `C23-ORBIT-711` marker and C24 continuity exchange. C24/C28 signed
gateway metadata matched the same account and upstream thread identity.
This passes the live upgrade/continuity gate, **not** the still-pending idle
refresh, sleep/wake, 24-hour expiry, reconnect-cancel, offline, different-account
or organizational-account acceptance cases. C27 rollback copies remain available.
The C28 gateway bundle was built from uncommitted external gateway source; the
Eve source checkpoint alone could not make that historical installer reproducible.
On 3 December the gateway source was recovered and committed publicly at
`absol89/windows-copilot-api@7e550905`. The release pin now points to that commit;
a fresh public-source gateway build and pinned staging passed on Windows x64.
This does not retroactively convert the installed candidate into a released build.

## 18 November 2026: 2.4.7 source versus installed acceptance

The **source/manual** on `release/2.4.7` includes these local commits, not yet proven by a new installed build:

| Commit | Current source behavior | Proof boundary |
| --- | --- | --- |
| `551526fe` and `3f7d9f9a` | A manual Compact & Resume preserves an ambiguous destination Send instead of replaying or auto-opening a competing chat. Trusted Cancel records its surface and document/request provenance; manual chat B is selected only when the source's state remains safe after authorization. | Source/tests; manual tab selection is not destination acceptance. |
| `2d60a860` | A new Copilot EVE-Al turn leads with a concrete `read(EVEAL.md)` instruction, without synthesizing a call or receipt. | Source/tests; a model may still decline tool syntax or encounter quota. |
| `2c0bbc61` | A completed Fiber response can close its exact generation after a live ChatGPT row remount only when terminal request IDs, calls and approval state prove ownership; Stop remains authoritative. | Source/tests, not blanket permission to end a quiet turn. |
| `f6d0589f` and `8ed83987` | Native picker group IDs can include `:` while execution slugs remain strict; selection success requires a closed menu and a second exact model/effort read, avoiding accidental repeat Enter. | Source/tests, not an assertion that an unreleased model is available. |
| `ddac4584` | Recorded user messages retain the first observed ChatGPT conversation identity, and empty-composer Cancel targets only the delivery originally shown to the person. | Source/tests; a user-message echo is not a Send ACK. |

**Private installed evidence:** The Windows x64 **C45** package was installed with a no-focus external controller. At the November 18 read-only check, the installed `app.asar` SHA-256 was `67190CF74E5FE901CAF5D3804A0BB6EECBEEE2F4D501962A2CE39895CAA38613`; the loopback `/recovery` endpoint reported `ready: true`, bridge 15. This proves the C45 installation/reconnect only, **not** the later November 18 commits, other platforms or public publication. The source may carry further local commits after this documentation snapshot.

**Copilot live gates:** The person confirmed the same Microsoft conversation ID was preserved after reboot on the personal account. In the C45 acceptance trace, a Copilot Think turn invoked the real Eve Core `read` tool for `/paradigmeve-eveal/EVEAL.md` (59 lines) before an upstream HTTP 502 rejected the follow-up with the result; that particular full tool round did not complete. A later personal Think EVE-Al attempt recorded 15 tool calls (14 successful), multiple file reads and a created Eve Plan, but failed before the full evaluation finished. These are positive **tool invocation/Plan** observations, not a completed benchmark, proof of model superiority or an authorized retry of a rejected Send. The organizational account and different-account refusal are separate gates.

The [runtime manual](02-runtime-browser-recovery.md), [session/continuation manual](04-sessions-outbox-and-continuation.md), [MCP/tool manual](03-mcp-connectors-and-tools.md) and [debugging playbooks](11-debugging-playbooks.md) describe the current implementation. Read the exact current commit and tests before assuming a private candidate contains any post-C45 source change.

## Historical 2.4.1 product state (not current 2.4.6 installation evidence)

- Current tagged source: **`v2.4.1`** on public `main` and `release/2.4.1` (2026-10-17; the
  GitHub release page shows the tagged commit): onboarding fixes on top of `v2.4.0`. A Windows
  x64 candidate passed installed self-testing before the tag.
- Package version, `APP_VERSION` and Companion manifest all declare **2.4.1**.
- Bridge protocol: **15**.
- The locally installed **Windows x64 debug self-test build** was produced from
  an earlier 2.4.0 source commit with a recorded patch. Its build/packaging
  checks passed; it was installed and exercised locally. Installed app/asar and
  Vulkan engine/probe bytes were checked against the packaged build. This does
  not establish that later tagged source changes were installed.
- The `v2.4.0` tag is source provenance. Public installers/downloads depend on
  separate CI packaging, checksums and publication; the tag alone proves none
  of those completed, and local Windows acceptance does not cover other OSes.
- Windows local self-test builds here use **debug** flavor unless release policy changes.
- The shared working tree may be dirty because coordinated tasks can be in flight at once.
- Do not reset, clean, checkout, or overwrite unrelated work to manufacture a clean tree.

## Languages and localization

- The app offers English plus twelve locales: Svenska (`sv-SE`), Español (Latinoamérica, `es-419`),
  Deutsch (`de`), Français (`fr`), Português (Brasil) (`pt-BR`), 日本語 (`ja`), 한국어 (`ko`),
  简体中文 (`zh-CN`), 繁體中文 (`zh-TW`), Русский (`ru`), Türkçe (`tr`) and Tiếng Việt (`vi`).
  English is the source text in code. All twelve JSON catalogs had **2,226 matching source keys**
  with no absent/empty values in the December 2 source audit (`npm run audit:locales`), but this is structural coverage,
  **not** a claim that every sentence has passed native-speaker review. Missing runtime keys still
  fall back to English. The native setup guide and splash have their own narrower language support.
- The language is chosen in Setup or Settings → Appearance and stored as `cos.ui.language`.
- The installation's agent name (`config.mcp.connectorName`, default `Eve`) replaces `Eve` in catalog
  text, with the right possessive per language. `Eve Browser` and `Eve Plugins` never change.
- The localhost setup guide opens in the app language, has its own three-language picker, shows Eve's
  coffee cup and translates the connector description users paste into ChatGPT. Third-party UI labels
  stay in English.
- Localized spellings of the built-in names (`%utgifter`, `%gastos`, `%hur`, `%cómo`, `%organisera`,
  `%organizar`, `plan`/`planer`/`planes`) route to `%expenses`, `%how`, `%organize` and `#plans` through the
  shared resolver. An exact user-created name wins, and Eve is told the alias and, when the rest of the
  message is in the alias's language, to answer in that language.
- The Pins **`%instructions` category** contains prompted Threads with no Pins;
  it is a category label, not a guaranteed built-in `%instructions` Thread alias.
  Open an individual saved instruction using its exact `%ThreadName`. Pets can
  be renamed (display name only) and ship per-language descriptions.
- Details and the evidence checklist: [16 — Languages, localization and aliases](16-languages-localization-and-aliases.md).

## Knowledge and work model

- Every Pin belongs to exactly one **Thread**.
- `%thread` activates one bounded Thread, including its standing Thread prompt and saved Pins.
- Starting a chat explicitly from a Thread uses the same prompt + Pins activation.
- `#quilt` selects saved Pins from a wider Quilt of Threads, without activating member Thread prompts.
- `#` is the Quilt sigil and `%` is the Thread sigil. Do not teach another Quilt sigil.
- A Thread may belong to several Quilts and a Quilt may contain several Threads.
- Threads own editable standing prompts, distinct from Prompt Pins.
- Current authored user text remains the final instruction boundary.
- Plans are first-class durable objects. Completing checklist items does not archive a Plan;
  human/Prime Plans remain Live until explicit archive moves them to Done.
- **Plans** defaults to human-facing work (including Prime-authored Plans).
  **Eve activity** contains Plans from exact worker/helper-origin sessions, with
  worker execution checklists and Live/Done sections. The human Plans tab also
  displays expandable Verified work summaries of Eve activity.
- A completed worker Plan becomes Ready to archive after its actual work is
  done; it can auto-archive when the worker's current finish report is proven
  delivered to Prime. A mere sent/queued report cannot close it. An explicit
  cancellation preserves any incomplete checklist as cancelled history.
- Pins → Create is a local unsaved editor, not a chat. Save requires a non-empty unique name and the
  object kind follows content: Pins → Thread, prompt without Pins → Instruction, no prompt/Pins → Concept.
  Link and description do not classify the object.
- Plans → Create is conversational: it resolves the durable `plans` starter identity, opens
  a fresh Thread chat, and starts with `Make me a 3 step plan to get started with %plans` so the user
  sees the durable Plan workflow immediately. A true editable Plans Create form remains deferred
  beyond this source line.
- Starter Threads use a one-time migration generation. A legacy library with none of the current
  shipped starter references receives that generation; existing starter references and later user
  edits/deletions remain authoritative.
- The shipped Vault remains canonical and is synchronized on startup to the physical AppData mirror
  `%APPDATA%\ParadigmEve\docs\vault`.
- The local Archive is first-class durable evidence: append-only semantic events plus SHA-256 retained
  blobs are canonical; search/memory/static HTML are rebuildable projections. Provider-only or missing
  bytes stay explicit. A historical interrupted assistant snapshot may be preserved once a later user
  turn proves it is no longer the live frontier, allowing later stable evidence to remain visible
  while the session still reports partial capture.

## Dynamic Skills

- Skills are reusable procedures selected by semantic relevance from a compact installed catalog;
  they are not slash commands and are not a replacement for Threads, Pins or Quilts.
- Ordinary user language is sufficient. Eve shortlists Skills that plausibly fit, loads the
  `SKILL.md` of each selected Skill on demand, and loads support files only when required.
- The current authored user request remains higher authority than a Skill. Explicit Thread prompts
  also remain durable authored context rather than being silently rewritten by a Skill.
- Imported/external Skills are readable but not silently rewritten. Eve-owned Skills may be revised
  and versioned through the Skills owner surface.
- The prompt carries compact metadata only. Full procedures remain lazy so a growing installed skill
  library does not consume the normal conversation budget.
- Availability depends on actually installed Skill packages and a model/client
  with the `skills` tool; an empty or filtered catalog does not establish that
  any particular request used a Skill. Source implements list/view and controlled
  Eve-owned create/update, not unrestricted rewriting of imported procedures.

## File-format broker and optional editors

- Fresh Core tool instructions direct document (DOCX), spreadsheet (XLSX), PDF
  and slide (PPTX) requests to built-in `file_action` discovery first. Local
  `inspect`/`read` works on bounded approved files without installing an editor;
  `providers` takes a **format only** when the file is a Library link or otherwise
  not available locally. It never fetches Library URLs.
- The registry advertises optional in-development **WordCraft**
  (`artcraft.wordcraft`, word documents) and **GridCraft**
  (`artcraft.gridcraft`, spreadsheets) by supported format. Discovery does not
  prove installed availability. The user must request installation and approve
  Eve's separate **native** confirmation; the official platform build is
  checked before use. Decline/Not now are honored.
- With an installed ready provider, `file_edit provider_tools` discovers
  supported operations; `edit` validates a **new copy**, and `open_visible`
  opens a copy only when a GUI and permitted Computer Use are available.
  Detected DOCX or XLSX/XLSM features that would be lost require an additional
  native feature-loss consent before broker editing. The original is never
  overwritten by this workflow.
- These contracts predate and are included in the locally installed Windows
  debug build. Provider opening observed during installed self-testing is
  narrower evidence than file-edit fidelity or a published release. See
  [MCP and tools](03-mcp-connectors-and-tools.md#file-broker-inspect-offer-edit-or-show).

## Local transcription and diarization

- The installed Windows x64 debug build includes the local transcription
  engine, embedded Python runtime and CPU/Vulkan `whisper.cpp` binaries;
  local verification matched the Vulkan binaries and probe to that package.
- First use may fetch pinned, verified FFmpeg and model payloads into the managed transcription
  runtime. After those are present, local transcription and speaker diarization run offline.
- GPU transcription is capability-driven, not assumed. `gpu-probe` distinguishes a compiled/usable
  backend from unavailable hardware/runtime state. When Vulkan is usable, local ASR may run on the
  selected GPU and records backend, device, GPU index and whether any fallback occurred.
- CPU remains a supported path. A claimed GPU run must never actually be CPU work with a GPU label.
- Speaker diarization stays local. Cloud ASR is an explicit provider choice and may upload audio;
  choosing cloud transcription does not move diarization to the cloud.
- Recording can preserve microphone and system audio as separate tracks. This matters when the user
  wears headphones: system audio is still captured even though it may never reach the room microphone.
  The two tracks are independent evidence sources and can be compared/aligned by timestamp instead of
  forcing one mixed waveform to be the only source of truth.
- A combined track can still be produced for compatibility, but production evidence fusion should
  prefer the clearer per-span source using ASR confidence, acoustic quality, timing agreement and
  diarization evidence rather than treating one track as globally authoritative.
- The Windows build's recorded source patch and GitHub `v2.4.0` tag provide a
  more specific first path: for a recorded `mix.wav` with audible mic + system
  tracks and automatic speaker count, it transcribes/diarizes each track
  independently, keeps track-specific speaker
  identities, flags simultaneous speech, and suppresses likely playback echo.
  Unit tests cover the merge contract; full automatic **three-voice overlap**
  and accurate speaker discovery in live recording remain **unverified**.
  The source-aware code was committed under the GitHub version tag after the
  Windows build, which already contained an earlier recorded patch; its installed
  pipeline/CLI/settings
  matched the tagged source on inspection, while the `sources.py` difference
  was confined to a comment. See
  [Dynamic Skills and local transcription](17-dynamic-skills-and-local-transcription.md#source-aware-pipeline-in-the-tagged-240-source).
- Completed transcript artifacts preserve local-processing/privacy and execution provenance. Native
  paths and credentials must not leak through renderer/browser-facing transcript metadata.

See [Dynamic Skills and local transcription](17-dynamic-skills-and-local-transcription.md) for the
full operating contract and current proof shape.

## Session, agent, and continuation identity

- One local session can span multiple ChatGPT conversations through Compact & Resume.
- Exact durable conversation/session identity, never a title or visible tab, decides ownership.
- The installation's configured human-facing agent identity, for example Eve or Eva, moves across
  the exact A→B continuation commit.
- Worker chats remain worker-owned conversations and are not silently converted into ordinary chats.
- A browser transport ACK is not semantic completion.

## Browser and restart recovery

- Bridge protocol 15 is the current browser/app contract.
- Recovery preserves and reuses the existing ChatGPT session when exact identity proves it.
- Recovery and connector-schema refresh are separate operations.
- A final repair claim is checked immediately before browser mutation so Block, Stop,
  supersession, or ownership changes can revoke stale work.
- Installer-driven restart uses the normal foreground recovery path. Windows login startup may
  remain intentionally quiet through its separate background registration.

## ChatGPT page evidence and attribution

See [Runtime, browser and recovery](02-runtime-browser-recovery.md#page-evidence-on-chatgpts-current-renderer-and-stream)
for the mechanics.

- Assistant replies are captured from ChatGPT's render items (`assistant-message`) by provider id;
  final only on `final_answer` + `completed` + a non-streaming context. No identity comes from text.
- Tool calls are attributed from the stream's request-id sighting. The bridge holds a pending sighting
  until local MCP admits the same id; the page re-offers its sightings on recorder reconnect after an app
  restart. Browser evidence alone never creates local traffic or overwrites a correlation.
- An unattributed-activity repair never reloads a streaming page.
- The running Companion must be the installed build: the folder is materialized before any browser
  launch, and a Companion loaded from another build reloads itself once, never under a running tool
  call, bridge command or busy ChatGPT page.
- A pending restart wake for the pinned agent conversation is delivered before automatic Compact &
  Resume may begin a new handoff. If a handoff is already in progress, queued input is fenced from the
  source chat and follows the durable session to the successor after commit.
- A silent install relaunches ParadigmEve only when it closed a running instance itself.
- A previous turn's final answer cannot close a newly submitted turn merely because ChatGPT remounts
  that old assistant section around Send; current-generation ownership must be proved first.

### Known gaps in the current line

- In 2.4.4 c2 dogfood, archive startup still performed a full index of 11,487
  documents across 35 sessions and reached approximately 921 MiB RSS. Static
  site-only refresh reused 34 chats and regenerated one, but full lifecycle
  indexing still needs resource optimization and installed acceptance.
- The 2.4.4 c3 failed-message action UI separates **Force Send** on an
  unclaimed pre-Send timeout from manual composer restoration on ambiguous
  delivery. It fixes overlapping controls, not the browser's underlying
  60-second pickup failure. Verify narrow windows and original-row identity
  in a running c3 installation before calling it accepted.
- Prime's exact request/page-evidence attribution and Request Trail Plan
  refreshes, and Brave's strict UIA browser-root compatibility, remain
  unresolved in this candidate line; do not claim source tests fix them.

- `usage.js` is not re-injected into ChatGPT tabs that stay open across a Companion update; such a tab
  keeps the previous stream reader until it is reloaded while idle.
- Replies backfilled from older exchanges carry no provider time on the render-item page and are timed
  when recorded, so they can appear after later user messages.
- Attribution recovery for a turn that spans an app restart is regression-tested but not yet proven in
  an installed self-test.
- Request Trail `running` is still written once at admission; nothing closes a finished Plan-creation
  request, so such records stay `running` (they no longer toast — see below).

## Plugins and connector behavior

- The connector/display name is per installation and may be Eve, Eva, or another user choice.
- Presentation names are not ownership evidence.
- Schema refresh only runs when the current declaration requires it; stale maintenance work must
  not reopen settings forever.
- Model/plugin helper maintenance yields to a durable input only when that maintenance pass actually
  spends browser placement/delivery authority for the input. A stale listed input whose elected
  document is gone must not starve an unrelated connector-schema refresh indefinitely.

## Current development gates

- A user who never chose a model chooses once before the first send (2.4.1); Eve must not
  invent a paid model identity, and a recommendation is never applied without the user's click. Provider-native
  Free/Go surfaces expose **ChatGPT Default** without a paid-model reasoning-effort slider. Where the
  exact native composer offers **Think** through ChatGPT's Tools menu, an explicit native Think request
  can be selected only after Eve observes and confirms the active Think control; otherwise selection
  fails closed. This is not a paid-model picker choice or permission to change the model silently.
- Connector request/discovery and recognized tool invocation are separate evidence. Durable onboarding
  requires both on every required non-optional surface; app self-tests, tunnel probes, and broker-owned
  local workers cannot satisfy the external ChatGPT first-tool proof.
- A safely refused recognized external tool call may prove routing for onboarding, but release self-test
  separately requires one harmless Eve tool to actually succeed.
- Fresh installs keep `roots=[]` and Computer Use off. Filesystem access requires an explicit approved
  root; screen/control/clipboard permissions remain explicit opt-ins.
- Windows Computer Use keeps exact native identity, reports zero/all-excluded discovery truthfully,
  retires stale observation authority on close/restart/permission transitions, and requires fresh
  observation before new input. There is no process-name fallback.
- ChatGPT Free/Eva is the primary provider acceptance baseline for this release. If the provider UI
  blocks the custom connector, record that exact provider boundary rather than substituting Plus.
- `%schedule` / `%evecron` availability, duration, editing, and overlap remain backend-truthful:
  unknown availability is not free and missing duration fails closed.
- Scheduled installation-agent work never reuses the active human chat. Started requires exact
  browser/session delivery evidence and Done requires task-specific durable verification; queue/claim,
  prose, elapsed time, browser state, Plans, Pins, and Threads are not completion authority.
- Accepted long-running `%requests` work gains one durable Request Trail from exact accepted Plan/user
  event identity, with restart-safe check-ins and exact origin/Thread/Plan/result/test/review links.
  A "Still working" check-in needs live proof, not the admission state: the origin session has not
  ended, its open turn's recorded start is within ChatGPT's per-turn ceiling, and the request is the
  newest from that session. The claim names that exact turn.
- When a Request Trail owns an exact Thread, the Plan Source opens that Thread. Historical source chat
  remains evidence/fallback and normal continuation starts a fresh Thread-context chat.
- Finishing the high-level Plan checklist means implementation complete / Ready to archive. The user
  remains the final high-level Plan signoffer; `update_plan` must not archive or manufacture signoff.
- Microsoft Copilot C6 chooses **Microsoft Edge** for all Eve-owned Copilot authorization,
  regardless of the ChatGPT/Eve Browser preference. The gateway launches installed Edge with
  one *gateway-owned private profile*, never imports another profile's cookies/tokens, and
  exposes only local loopback transport to Eve. Both first-run setup and the established chat
  model picker use this same authorization owner, and nothing else opens Edge: an account the
  gateway already holds opens no window. A successful browser launch is not a login
  receipt: wait for the gateway login process to finish and verify authenticated health before
  reporting ready or completing setup. A cancelled login remains retryable, and a slower model
  discovery check must not erase its error. The chat picker exposes Edge sign-in to existing
  installs that will never revisit onboarding. First-time unauthenticated Copilot sends retain
  the user's draft; known expired accounts may refresh inside the gateway. Do not mistake
  separate copilot.com browser chat content for synchronized Eve chat history.
  **Evidence as of November 4:** the C6 package was installed, and the user reported gateway
  `authenticated: true` after completing Microsoft login (the private Edge window then closed).
  The user also reported that rebuilding/reloading the local Archive after Copilot chat sync
  succeeded. Those observations support C6's gateway-authentication and archive-update paths;
  they do **not** prove arbitrary tool calling, Eve Plan execution, unattended login, or
  enterprise-policy compatibility. C7 source at `e0c2e637` adds the CopilotEve fork's
  `chromium_sandbox=True` Edge launch setting and a launch-argument regression test. The
  private Edge process flags, authentication, a fresh Copilot answer, error recovery and
  real managed-device policies must be rechecked **after C7 is installed**, rather than
  inherited from C6. The precise post-install checklist lives in [24 — Copilot and LAN
  twinning](24-copilot-and-lan-twinning.md#c7-installed-acceptance-checklist).

## Before packaging or installing

### 1. Establish one serialized build owner

```powershell
git status --short
git log -3 --oneline
Get-CimInstance Win32_Process | Where-Object {
  $_.CommandLine -match 'scripts/package\.mjs|electron-builder\\out\\cli|makensis'
}
```

Do not start a second builder if one is already using `release/`.

### 2. Reconfirm protocol readiness if installer or recovery code changed

Check `src/main/version.ts`, the self-reinstall controller, and the focused packaging/window/recovery
tests. Run the relevant focused test plus typecheck before packaging.

### 3. Build exactly once

Windows x64:

```powershell
npm.cmd run dist:x64 -- --flavor debug
```

Wait for a successful process exit and the final artifact timestamp. Do not infer completion from a
partially written installer appearing early.

### 4. Let the installer own shutdown and restart

Use the repo's self-reinstall controller with Eve and Chrome still running. Do not pre-close them as
an upgrade ritual.

### 5. Verify installed bytes and live behavior

Prove the installed package contains the current main/renderer bundle and packaged Vault, then self-test:

- Eve/Companion current-version handshake;
- View / Pins / Plans visible;
- Pin opens the mandatory Thread chooser;
- Pins → Create opens the local blank editor without creating a durable placeholder; Back leaves no
  new object, blank/duplicate names keep Save disabled, and content determines Concept/Instruction/Thread.
- Plans → Create resolves the durable Plans starter and opens a fresh conversational Plan-creation chat
  whose authored onboarding message is `Make me a 3 step plan to get started with %plans`.
- Prime `update_plan` appears under Plans, while worker/helper-origin
  `update_plan` projects under Eve activity. Confirm the worker's own checklist
  is visible there, and that only the matching delivered finish report can
  auto-archive a Ready worker Plan into Eve activity → Done.
- `%thread` and `#quilt` resolve according to the current model;
- pristine installs have the current starter Threads, and an eligible older custom-only Pins library
  receives the current starter generation without overwriting user Threads;
- the AppData Vault mirror exists and matches the installed shipped Markdown set;
- browser-backed ChatGPT can read a Workspace folder added in Settings through ParadigmEve MCP
  without Chrome receiving direct filesystem authority;
- `%how` starts from the user's question, consults the current packaged manual quietly when needed,
  uses local file tools without exposing their plumbing as the answer, and says what cannot be
  verified instead of guessing;
- `%how` can explain installed Skills and local transcription/diarization without requiring slash
  commands or stale chat memory;
- the Skills catalog remains metadata-only until a Skill is selected, and a large
  installed catalog stays bounded without truncating the authored request;
- a packaged transcription runtime reports its real CPU/GPU capability, and a GPU proof records the
  actual backend/device/fallback state rather than inferring it from CLI flags;
- one consented real local transcription proves Whisper actually used the
  requested backend and that the completed output reports the same backend;
- mic + system-audio recording preserves separate tracks, allowing headphone-safe capture and later
  per-span comparison/fusion before or instead of mixing;
- an automatic source-aware recording identifies three genuine speakers,
  retains overlapping voices, and distinguishes playback echo from a separate
  speaker in the merged, speaker-labelled transcript;
- `file_action` correctly inspects an approved local DOCX/XLSX or reports
  providers by format for a Library link; any WordCraft/GridCraft install gets
  native confirmation, any fidelity-risk edit gets a separate native decision,
  and edits/open-visible operate on copies;
- Pin → Unpin repaints immediately and removal survives restart;
- duplicate Pin protection;
- a multi-item Plan's progress survives restart;
- a completed human checklist stays Live until Archive;
- archived Plan lands in Done;
- no obsolete settings-refresh flow steals the active chat;
- exact recovery returns Chrome to the owed ChatGPT conversation.
- Archive rebuild/open succeeds without provider access; an old interrupted chat keeps its partial
  marker while later user/tool/final evidence remains visible, and locally retained generated-image
  bytes survive app restart/reboot/offline.
- on Eva/ChatGPT Free, the Eve model menu offers only ChatGPT Default with no thinking-effort slider,
  connector discovery is followed by one harmless successful Eve tool, and only then optional
  Computer Use is enabled for list → observe → input → close/relist/restart recovery checks.

### 6. Close Plans only from current evidence

Plans should reflect evidence, not optimism. Archive work only when current source/runtime proves it complete.

## Where to begin by problem type

| Symptom | Read first |
| --- | --- |
| “wrong chat got touched” | [Runtime/browser/recovery](02-runtime-browser-recovery.md), `bridge.ts`, request/session identity in `AGENTS.md` |
| “message duplicated/lost” | [Sessions/outbox](04-sessions-outbox-and-continuation.md), `session/input.ts` |
| “worker vanished / wrong worker” | [Workers](05-workers-and-multi-agent.md), `agents.ts` |
| “Plan went backward after restart” | [Pins/Threads/Quilts/Plans](06-pins-quilts-and-plans.md), `plans.ts` |
| “Pin points at wrong source chat” | [Pins/Threads/Quilts/Plans](06-pins-quilts-and-plans.md), `pin-provenance.ts` |
| “Plugins page keeps opening” | [Plugins/refresh](07-plugins-and-connector-refresh.md), `plugin-refresh.ts` |
| “installer succeeded but controller says recovery failed” | this page + [Runtime/browser/recovery](02-runtime-browser-recovery.md) |
| “relative path uses wrong project” | [Persistence/filesystem](08-persistence-security-and-filesystem.md), `workspace.ts` |

For a fuller evidence-first checklist, see [Debugging playbooks](11-debugging-playbooks.md).

## Current design decisions to preserve

- Chat is a harvesting/review surface, not the durable home of Plans.
- Every Pin chooses one Thread destination.
- Human/Prime Plans remain Live until explicit archive; a verified worker
  finish-report delivery can archive the matching Ready Eve activity Plan.
- Browser visibility is not ownership.
- Transport ACK is not semantic completion.
- Compact & Resume moves one durable session; it does not create a new job.
- A worker tab closing is not proof its turn ended.
- Connector schema refresh and Companion extension refresh are separate operations.
- Let the installer close/restart Eve during upgrades; the external controller is designed around that.
- Fix the earliest wrong authority instead of layering another watcher/fallback over it.

---

> **Implementation contracts.** The sections below moved here unchanged from the former single-file
> `AGENTS.md` map. Their § numbers are kept so references such as “§14” still resolve; the
> [Vault index](README.md#former-agentsmd-sections) lists where each section lives.

## 3. Intent, current source and evidence

For **what should happen**, use the current user request, these product contracts and the
load-bearing reasons in implementation comments. For **what happens now**, use current code with
a reproducible test or live observation. A test that encodes an obsolete invariant is evidence
of the old behavior, not permission to restore it.

Current declarations (`mcp/surfaces.ts`, `mcp/tools-*.ts`, `shared/*.ts`, package/version/manifest)
define the tool/config/wire contract. README and worklogs are secondary and can describe old code.

### Checked baseline

| Setting | Fresh installation | Migration / runtime rule |
| --- | --- | --- |
| Roots | None. | Root-requiring capabilities cannot be published usefully until a root is approved. |
| Tool capabilities | Current `defaultConfig()` starts all Core capability flags on, including `saveArtifact`; read-only off. | Omitted legacy flags use conservative `DEFAULT_CAPABILITIES`. Malformed existing config is conservative recovery, not fresh consent. |
| Recording | On, 30-day retention. | Explicit Off stays Off; retention still applies to old history. |
| Context / compaction | Debug self-testing: advisory 300,000; limit 400,000 (advisory × 4/3). Dev/shipping: advisory 369,000; limit 492,000. Auto-compaction on at advisory. | Estimated local units. Automatic execution additionally requires live work, current ownership and eligible model/role. Exact untouched prior defaults migrate; explicit custom thresholds stay exact. |
| Multi-agent | On, 2 simultaneous slot-holding workers **per family**, configured hard max 8. | Legacy absent enabled/allow-unattributed fields remain false. Existing choices stay exact. |
| Unattributed allowance | Off on first launch. | Powerful work stays available, but a caller that cannot prove its exact chat/session identity fails closed instead of guessing an owner. Existing explicit choices stay exact. |
| Recover ordinary/agent tabs | Off. | Goal/Loop can independently justify recovery; history alone cannot. |
| Goal / Loop | Off, preferred mode Goal. Both decision backends default to ChatGPT, helper `gpt-5.6-sol` High. | API uses the configured OpenRouter/custom endpoint and stored model. These defaults are not account-availability proof. |
| Desktop | Computer Use off on fresh installs; Privacy screenshots on; Windows/macOS can be enabled explicitly (macOS also needs OS consent); Linux unavailable. | Unsupported platforms mask live capabilities without erasing stored choices. Windows Window2 observation is always exact-window/owned-popup capture with no monitor-pixel fallback; on backends that can otherwise choose, Privacy screenshots prefers the active window. Eve self-window control remains a separate Advanced authority. |
| Shell/UI | Dark theme; no login startup, automatic connector connection or keep-running-in-tray on fresh installs. Ongoing plugin auto-refresh and background chat placement remain on. | Plugin refresh maintains connector schemas and does not itself call a model; optional browser/finish/plan choices are resolved by current config and their consumer, not invented from absent fields. |
| Plugin auto-refresh | On. | Connector/schema maintenance stays current by default; it does not itself invoke a model. Existing explicit saved On/Off remains exact. |
| Background chats | On. | Omitted legacy settings use On; explicit saved On/Off remains exact. Cold Windows startup requests a minimized browser window. |
| Starter Threads | Empty pinned `%how`, `%appdata%`, `%expenses` and `%organize` Threads, each with a Thread-owned standing prompt and no Pins. `%how` and `%appdata%` start grouped under `#Eve`; `%how` starts from the user's actual question and quietly consults the packaged current manual as needed. | A durable starter ledger follows each shipped starter by concrete Thread id and shipped-prompt fingerprint. Missing/deleted shipped starters are recreated; untouched shipped prompts upgrade in place; an explicitly saved prompt becomes user-owned and is never overwritten. User renames/regrouping remain attached to the same starter id. An untouched app-created legacy `%organizer` row may migrate in place to `%organize`, preserving its durable id and Pins. Settings navigation is opt-in from the stable starter definition: only a starter with an explicit real `settingsSurface` is shown under `% Threads`; today that is `%expenses`. Ordinary/archived Threads and starters without a settings surface are not projected into Settings, and a user rename does not change eligibility because the durable starter id still owns the concrete Thread id. |
| Skills | Compact metadata catalog; full bodies lazy. | Natural-language selection only. Metadata is bounded separately from the 96k browser delivery limit; do not raise the transport ceiling to fit Skill bodies. Imported packages remain external/read-only; Eve-owned revisions retain history. |
| Local transcription | Local first, GPU only when probe proves a usable backend/device; CPU fallback stays explicit. | First-use pinned FFmpeg/models may download into the managed runtime. Mic/system tracks can be preserved separately. Cloud ASR uploads only when explicitly selected; diarization remains local. |

Keep evidence levels separate in all reports: **source → tests → build → package → installed
payload → live browser/device/provider behavior**. Passing one level does not prove the next.
For a shipped-version question inspect the immutable tag and installed bytes; a dirty tree with
the same package version is not equivalent.

## 21. Known implementation gaps — not intended behavior

These are source-level discrepancies checked for this map, not new live reproductions or
permission for an unsolicited rewrite. Recheck current code/tests before acting; another
shared-tree change may already have addressed them.

- **Startup opening:** `index.ts` still calls `startChatModelDiscovery(true)` on window show
  when the catalog is unknown. Desired policy requires a concrete operation to own any new
  browser document; app opening alone must not become a fallback opener.
- **Goal publication:** explicit switch writes serialize, but mutate shared memory before
  the awaited durable write; synchronous clear/move paths and objective/reply mutations do not
  all share the same semantic transaction. Intent is durable commit before visible state, with
  rollback unable to overwrite a newer accepted change.
- **Goal retirement scope:** master/config/secret changes cross separate ledgers, and
  `retireGoalDrafts()` marks reply debt handled while cancelling attempts. Recording Off also
  lacks a uniform runtime gate for retained per-chat overrides. Invalidating a provider attempt
  must preserve any still-owed eligible continuation and respect effective current settings.
- **Provisional Goal restart:** live exact `turn:<id>` debt can begin with `eventSeq=0`, while
  reply restore rejects sequences below 1. The accepted identity should survive until durable
  turn evidence strengthens it, without losing or duplicating the obligation on restart.
- **Resume projections and Goal debt:** normal commit and restored committed-B projection
  still duplicate parts of the repair path. Objective/switch move, but source reply-ledger
  disposition is absent. Current watchdog checks already fence superseded A; do not claim the
  old historical-A reopening bug is unconditionally present. Intent is one idempotent committed
  projection and explicit supersession of A's debt, never treating it as B's completed turn.
- **ChatGPT alternate "app shell" layout (upstream 2.1.15–2.1.17):** the Companion reads classic
  sections and the September `[data-turn-key]`/`data-chatgpt-search-unit-key` layout, but not the
  A/B `[data-app-shell-main-surface]` shell with `data-content-search-unit-key` units and typed Fiber
  `entry.turn.items` (Chat On Steroids `80d2b5a`, `62f940c`, `bbd1390`). Upstream's image-only
  answer completion (`45c9efe`, `generated-image` items ending a turn) depends on it and is not ported.
- **Self-pruned tabs read as closes:** `/closed` carries no "the Companion removed this tab itself"
  fact, so a managed prune of a prime tab ends its run like a user close. Upstream separates the two
  with durable removal receipts (Chat On Steroids `48cee02`). Decided 2026-09-28: the Companion's own
  tidying must not count as the user ending the run; implement and test that distinction before
  claiming it.

Do not restore obsolete claims while investigating: two MCP surfaces, one global prime run,
fresh `saveArtifact=false`, three browser command kinds, fixed 60s Unattributed repair, tab-query
failure as “no tabs”, missing all-repair handout, no maintenance single-flight, or no final
browser-repair action claim. The checked tree has changed those contracts. Comments/worklogs can
lag even when nearby code is current.

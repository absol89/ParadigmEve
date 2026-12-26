# 26 — Gemini API workers through Google Antigravity ACP

Back to [vault index](README.md). See [worker broker](05-workers-and-multi-agent.md),
[build/install](09-build-install-update-release.md), and
[2.4.8 development notes](../release-notes/v2.4.8.md).

**Design and gates:** [Native Gemini ACP coding workers and Gemini orchestrator implementation specification](../gemini-acp-native-coding-and-orchestration-spec-2.4.8.md).
Gates 2–5 are implemented in source with offline tests (see below); none
of it is in installed C6 or C7, and no live Gemini coding run has been made.

## What this is

The private 2.4.8 Windows **debug** experiment can execute one one-shot worker through
Google's official `agy.exe` Agent Client Protocol (ACP) server. The user chooses
**Google Antigravity ACP (API key, experimental)** under **Settings → Agents &
automation → Worker execution**. Prime stays with the configured ChatGPT executor;
Gemini is a worker backend only, not a silent switch of Prime, provider, account,
model, reasoning mode or existing worker conversations. New worker assignments
use the selected backend; selection does not move existing workers.

This is a real, externally billed Gemini API route, not an integration with a
consumer Google AI Pro/Ultra / Antigravity subscription's included usage allowance.
The official CLI authenticates in **Gemini API-key mode**, never via the user's
consumer OAuth session. Google Cloud project billing, API key and API model quota
govern requests made on this route. An HTTP 200 from a separate direct API
test does not itself establish that an ACP worker can answer.

## Setup on each Windows computer

1. Use a **private 2.4.8 Windows x64 debug candidate** containing the ACP
   implementation; a public/stable build or another platform is not evidence
   of this feature. Install the **official Google Antigravity CLI separately**.
   The CLI is **not** bundled or auto-installed by ParadigmEve. To inspect it
   without relying on the shell PATH, use PowerShell:

   ~~~powershell
   $agy = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'
   Test-Path -LiteralPath $agy
   & $agy --version
   & $agy acp --help
   (Get-AuthenticodeSignature -LiteralPath $agy).Status
   ~~~

   `agy --version` failing with "not recognized" only establishes a PATH
   lookup failure, **not** a missing executable. Run the **configured full
   executable path** before changing installation or credentials. The file
   must be a regular non-reparse `agy.exe` with a valid **Google LLC
   Authenticode signature** and a supported version (1.5.10 or newer).

2. Open [Google AI Studio API keys](https://aistudio.google.com/api-keys).
   Identify or create an API key associated with the **intended Google
   Cloud project**. Google AI Studio / Google Cloud Billing must have
   active Gemini API quota for the model Eve selects through ACP. To enable
   Paid Tier if required, link the **same key's project** to a billing
   account through [Google Cloud Billing](https://console.cloud.google.com/billing)
   or AI Studio's billing setup. Billing is separate from a Google AI /
   Antigravity consumer subscription, and requests can incur API charges.
   Check [API rate limits](https://aistudio.google.com/rate-limit)
   and project spending/billing status. Do not assume that a Cloud
   account's free usage for other services pays Gemini API charges.

3. In **Settings → Agents & automation**, choose **Worker execution →
   Google Antigravity ACP (API key, experimental)**. The app's
   `multiAgent.workerRuntime` becomes `antigravity`, with
   `multiAgent.experimentalApiWorkers.enabled` true and provider
   `antigravity`. This is distinct from the **Heartbeat behavior**
   setting. Configure **Official Antigravity CLI** to the exact full
   executable path, including `agy.exe`. On **C7 source and later**,
   Windows defaults this to `%LOCALAPPDATA%\agy\bin\agy.exe` for the
   currently signed-in Windows user. C7 also repairs an empty path or
   the earlier default **directory-only** value; explicit custom
   executable paths remain unchanged. Check the actual field and save
   settings; do not copy one PC's `C:\Users\...` path to another PC.
   C6 may require setting the full executable explicitly.

4. Paste the project's **Gemini API key for Antigravity ACP workers** into
   its dedicated password field and save. This is **not** Eve's tunnel
   key, OpenAI key or general Goal/Loop key. The app stores it in the
   OS-backed encrypted `secrets.bin` store (`antigravityGeminiApiKey`),
   not in `config.json` or Git. Each **separate installation** needs
   its own configuration and securely stored key, even if both machines
   use the same Google Cloud project. Do not display, echo, log, commit,
   copy into a chat, or retrieve the actual secret for diagnosis.

5. For a controlled first check, request **one read-only worker** with a
   short task that requires no tools (for example, "Reply with exactly
   GEMINI_ACP_WORKER_READY"). Observe that the worker transitions from
   `invited` to `active` and returns that **exact** reply through the
   broker. A spawned invitation, `agy acp --help`, configured key or
   direct Gemini HTTP 200 is narrower evidence and not sufficient.
   Inspect `agents(status)` and redacted `%APPDATA%\ParadigmEve\app.log`
   for worker-specific lifecycle/failure markers. Never retry an
   uncertain external request merely because it has not yet reported.

## Current execution contract and limitations

Installed C6/C7 contain only the read-only text pilot. Everything below
marked **source** is in the branch after C7, covered by offline tests
(`test/antigravity-coding-worker.test.ts`, `test/gemini-orchestrator.test.ts`,
`test/antigravity-acp.test.ts`) and not yet proven by a live Gemini run.

- **Platforms.** Windows, macOS and Linux (source). The CLI must be the
  official `agy.exe` (Windows: Google LLC Authenticode) or `agy`
  (macOS: Google Developer ID team `EQHXZ8M8AV`; Linux: no vendor
  signature exists, so the file must be owned by root or the user and
  writable by nobody else). The staged copy's SHA-256 must match before
  the key is injected. One active Antigravity worker maximum. In current
  source, a worker may ask for any model the Antigravity catalog advertises.
  Without a request it uses Neon, then Helium, then Hydrogen. Eve confirms the
  selected route before sending the prompt instead of trusting the CLI
  account default. The rule only applies to Antigravity workers.
- **Text-only pilot (installed).** Without a project the worker runs in an
  empty disposable folder, advertises no filesystem/terminal capability,
  declines every permission request and may not edit or run anything.
- **Project grant (source).** A new Gemini worker gets the project Prime
  is working in — the chat's learned workspace or durable session
  project — if it lies inside an approved root. The broker freezes the
  grant (root, canonical project folder, access) at spawn in
  `src/main/agents.ts` (`acpGrantForWorker`); it is never shown to models
  and never persisted, because an interrupted worker is failed, not
  resumed. Read & write without a project fails with
  `ANTIGRAVITY_PROJECT_REQUIRED` and creates nothing. Before work starts
  the grant is revalidated: the root must still be approved at the same
  place (`ANTIGRAVITY_PROJECT_GRANT_REVOKED` otherwise); global
  read-only or a disabled Edit capability narrows it to read-only.
- **Explicit scopes (source, after C10).** A Gemini worker is either
  `project` (default) or `text-only` (`workers[].scope`). A project worker,
  read-only or read & write, needs Prime's approved project before dispatch and
  is otherwise refused with `ANTIGRAVITY_PROJECT_REQUIRED`; no file scope is ever
  inferred from task wording. A text-only worker gets no files: Eve declines every
  native request (`ACP_NO_PROJECT_GRANT`) and still delivers Gemini's answer. Each
  report keeps Gemini's words first, then Eve's own lines such as
  `native edit requested (edit: src/a.ts) → denied: ACP_WORKER_READ_ONLY`; with no
  final answer it says so. app.log records every decision as
  `ACP permission kind=… decision=… grant=… phase=prompt`, without paths or tokens.
- **Native editing (source).** ACP `cwd` is the canonical project; the
  key-bearing profile and staged CLI stay in a temporary run folder
  outside it. The session is forced into the ACP `default` mode, which
  asks before every edit and command (`accept-edits` is never used, and a
  CLI without `default` is refused before the prompt). Each
  `session/request_permission` is bound to the live child and exact
  session, answered once per request id, and decided by
  `src/main/antigravity-acp-permissions.ts`: every candidate path is
  resolved through the shared `resolvePath` against the grant, so
  outside paths, links that leave the project, prefix siblings, `..`,
  relative, UNC/device, ADS and reserved names are refused, as are
  `.git` internals, the project folder itself, pathless, malformed,
  unknown-kind and network requests. An approval is always the
  single-use `allow_once` option. Each approved write is admitted as a
  durable worker receipt (`antigravity_native_<kind>`) before approval
  and settled from the provider's tool status; an unreported outcome
  becomes `unknown`, never retried. For ordinary and Teamwork workers,
  before permission selection, after any command confirmation, and after
  durable admission, Eve rechecks current worker authority, the exact approved
  root mapping and applicable read/search/edit/command limits. A previously
  selected unsandboxed host route still needs its host permission; a command
  that skipped confirmation still needs the applicable auto-approval. These
  checks do not invalidate requests because of unrelated settings changes
  such as the theme. A request revoked meanwhile is cancelled as
  `ANTIGRAVITY_AUTHORITY_REVOKED` and its receipt settled `refused`. If that
  settlement cannot be saved, the request stays cancelled and the receipt stays
  `admitted`, which a restart turns into `unknown`. An allow already sent
  to the provider cannot be recalled by this policy check.
- **Change check (source).** `src/main/antigravity-change-inventory.ts`
  hashes the project before and after the turn (dependency/build folders
  are listed as not inventoried; `.git` config and hooks are watched).
  Any change not covered by an approved edit fails the task with
  `ANTIGRAVITY_UNAPPROVED_CHANGE_OBSERVED`; nothing is reverted. The
  report lists changed files, refused actions and incomplete coverage.
- **What is and is not enforced.** Approved-folder editing is *policy
  control*: Eve refuses what the CLI asks to do outside the project and
  detects unapproved changes inside it. An edit the CLI performs outside
  the project **without asking** is not independently prevented by Eve's
  permission-response adapter. Do not describe Gemini editing as OS-contained.
- **Project commands (2.5.3 source).** A read-write worker may run recognised project
  commands (tests, builds, git status/diff) only while Workspace Run programs is on.
  Linux and macOS wrap the CLI in bubblewrap or sandbox-exec after a probe; Windows
  needs Run programs (unsandboxed) and runs them with your account. Each command asks
  in a native dialog unless the Run programs auto-approve is on, the same setting
  `provider_cli` follows. Other commands are refused. Not proven by a live run.
- **ACP client text reads (source).** Project-scoped workers now advertise
  `fs.readTextFile: true` and implement ACP `fs/read_text_file` through Eve's
  existing approved-root and canonical project validation, independent of
  native terminal permission. The request must identify the active ACP session
  and a **native absolute path** under that project; `line` and `limit` are
  optional and bounded, as are response size (64 KiB of selected lines),
  file size (1 MiB) and concurrent/total requests. The reader decides the
  path, opens one handle (`O_NOFOLLOW` on macOS/Linux), decides the path
  again and reads only when the second decision names the same device and
  inode as the handle, never more than 1 MiB + 1 bytes. A directory swapped
  for a link between the checks, a dangling or looping link, a hard-linked
  file (`nlink > 1`, also on Windows) and `.git/config`, `config.worktree`,
  `credentials` and any `.git-credentials` are refused; native read/search
  requests naming those credential files are refused too, while the rest of
  `.git` stays readable natively. A missing file answers JSON-RPC `-32002`
  (ACP resource not found), so checking existence needs no `Test-Path`
  command; a file over 1 MiB answers `-32003` "File too large for this
  reader"; every other refusal answers `-32003` with one generic message
  that leaks no path or content. Refusals other than not-found are listed
  by code in the worker's refused-actions report. Read decisions revalidate
  the live project grant; worker liveness, Teamwork authority and the approved
  root are checked again before any text is returned. A turn that ends while a read is outstanding fails
  `ANTIGRAVITY_FILE_READ_STILL_PENDING` (permissions keep
  `ANTIGRAVITY_PERMISSION_STILL_PENDING`), and a JSON-RPC id may be used by
  only one client request of either method.
  Text-only workers advertise no file access; every worker still advertises
  `fs.writeTextFile: false` and `terminal: false`. Native edits remain gated
  through `session/request_permission`; nothing adds a Windows shell adapter.
  Worker instructions direct file discovery to this approved reader or
  native file tools, not PowerShell. A rejected shell request can be followed
  by another permitted read in the **same** turn. An ACP `end_turn` with no
  assistant text still fails with an actionable diagnostic and is **never**
  automatically retried or replayed, avoiding unapproved extra API use.
- **Gemini in Eve's chat (source).** The composer's **Gemini** choice
  answers each turn with one ACP session in the chat's project
  (read-only for Gemini itself) using either the user's explicit
  **Google OAuth sign-in (`oauth-personal`)** or the **Gemini API key**
  saved in Settings (`config.agentRuntime.antigravity.authMode`).
  - **Model & thinking effort picker (source):** Zero-cost ACP discovery
    (`initialize` → `authenticate` → `session/new`, no prompt) populates a
    dropdown of the models advertised by the installed `agy.exe` and a
    4-position thinking effort slider (`Low`, `Medium`, `High`, `Extra` /
    `xhigh`) matching ChatGPT's effort slider aesthetic. Steps not offered
    for the chosen model or unverified account (such as `Extra` before
    account sign-in, or `Medium`/`Extra` on `Gemini 3.1 Pro`) render locked
    and cannot be selected. Before `session/prompt`, `src/main/antigravity-acp.ts`
    applies the requested model and `thought_level` via
    `session/set_config_option` and confirms the returned `configOptions`
    match (`ANTIGRAVITY_MODEL_UNAVAILABLE`, `ANTIGRAVITY_MODEL_UNCONFIRMED`,
    `ANTIGRAVITY_EFFORT_UNAVAILABLE`, `ANTIGRAVITY_EFFORT_UNCONFIRMED` on
    mismatch; no silent downgrade). New chats retain the last explicit Eve
    model choice when its provider is enabled. With no explicit choice,
    Gemini Orchestrator is the default only when Antigravity is enabled and
    ChatGPT is disabled. A saved Copilot configuration is not a model choice.
  - **Setup onboarding (source):** Setup → **Choose your first AI** offers
    **Use Google Gemini (Antigravity)** beside ChatGPT and Copilot. It
    requires at least one approved Eve folder (same prerequisite as ChatGPT),
    verifies official Google LLC-signed `agy.exe` (offering the PowerShell
    install command `irm https://antigravity.google/cli/install.ps1 | iex`
    with Copy and an explicit Windows PowerShell launch button if missing),
    runs `agy.exe acp --login` in an Eve-managed persistent profile
    (`%APPDATA%\ParadigmEve\antigravity-oauth-profile`) using the user's
    default browser so no Google Cloud project, billing or API key is needed
    just for chat, then proves the session with a zero-cost `session/new`
    probe in the approved folder before marking onboarding complete.
  - **Auth separation & delegation (source):** `oauth-personal` is restricted
    to interactive main Gemini chat (`orchestrator`) and never injects
    `GEMINI_API_KEY`; delegated coding workers remain strictly on
    `gemini-api-key` (`ANTIGRAVITY_API_KEY_AUTH_ONLY`). Gemini delegates tool
    work through a per-turn stdio MCP shim started with Eve's own Node; it
    forwards `delegate_worker` over a local pipe guarded by a random token
    to the chat's existing broker tool, so the worker's parent is this exact
    chat and its result returns here. The bridge closes when the turn ends.
    Delegation targets Gemini workers only
    (`GEMINI_ORCHESTRATOR_GEMINI_WORKERS_ONLY` otherwise) and refuses when on
    `oauth-personal` with no Gemini API key configured
    (`ANTIGRAVITY_EXPLICIT_API_KEY_REQUIRED`). Attachments are refused for
    Gemini turns. Eve approves only a call naming `delegate_worker` on the
    `paradigmeve` server with exactly its arguments.
- **Not Windows-account isolation.** The subprocess still runs under the
  signed-in account. A disposable profile is not an OS security
  principal; the CLI may reach the same Credential Manager or keychain.
- **Echo planner.** `src/main/antigravity-ready.ts` keeps one started and
  signed-in CLI waiting for Echo's next step, for at most 150 seconds and only
  while an Echo session is open. Each run still answers one prompt in its own
  session, and a prompt that was sent is never sent twice. The prewarm identity
  binds the executable, auth mode, exact model, authorization generation and
  verified login or key identity. `src/main/gemini-authorization.ts` revokes
  pending/idle authorization on relevant settings and login changes; a new
  generation is required even if preferences are later restored. OAuth sign-out
  does not silently select API-key billing. A credential or provider change
  blocks that request and requires a newly authorized route; a prewarm or
  selected model is not independent proof of a real provider answer.
- **Protocol.** `src/main/antigravity-acp.ts` performs ACP v1
  `initialize` (supported version and advertised `gemini-api-key` or
  `oauth-personal`), `authenticate`, `session/new`, optional
  `session/set_mode`, optional `session/set_config_option` (`model` and
  `thought_level` with exact confirmation), and `session/prompt`; final text
  comes from `agent_message_chunk` with a completed `end_turn`. Google API
  errors in that text (invalid key, quota, HTTP error JSON) fail the task
  instead of finishing it. Initialization requests allow 120 s, a worker
  prompt 180 s, a Gemini chat turn 15 minutes (it may wait for a delegated
  worker). No prompt replay, silent auth fallback, provider retry or silent
  model switch.
- **Lifecycle.** Workers report through a broker-issued, run-scoped
  local execution principal. An in-flight task interrupted by app
  restart is failed with `ANTIGRAVITY_RESTART_REQUIRES_NEW_ASSIGNMENT`,
  rather than replayed.
- **Observed without cost (1 Dec 2026, Windows, CLI 1.5.21).** With a
  dummy key and no prompt, `session/new` advertises modes (`default`,
  `accept-edits`, `plan`), `configOptions` (`model` with 8 Gemini models and
  `thought_level`), and `models.availableModels` per-model effort pairs;
  `session/set_config_option` for `model` updates `thought_level` options
  and confirms `currentValue`. Live `oauth-personal` sign-in and paid model
  turns remain separate live acceptance checks.

## Troubleshooting decision path

| Symptom | Check and response |
| --- | --- |
| `ANTIGRAVITY_PROJECT_REQUIRED` | Read & write Gemini needs Prime's project: read or open a file in the project inside an approved folder (or set the session project), then spawn again. |
| `ANTIGRAVITY_PROJECT_GRANT_REVOKED` | The approved folder was removed or moved after spawn. Re-approve it and create a new assignment. |
| `ANTIGRAVITY_UNAPPROVED_CHANGE_OBSERVED` | The CLI changed project files Eve did not approve. Review the listed files; nothing was reverted. |
| `ANTIGRAVITY_REQUIRED_MODE_UNAVAILABLE` | This CLI version does not offer the asking `default` mode. Use a CLI that does; Eve never runs coding sessions in `accept-edits`. |
| Commands refused | Expected until a runner is qualified. Use ACP project file tools for file discovery. |
| `agy` not recognized in PowerShell | Check `%LOCALAPPDATA%\agy\bin\agy.exe` by full path; fix PATH only if desired. |
| `ANTIGRAVITY_OFFICIAL_CLI_PATH_REQUIRED` | Verify that the saved path ends in `agy.exe`, not the `bin` directory; C7 migration can repair the old default. |
| `ANTIGRAVITY_CLI_NOT_INSTALLED`, trust or version error | Confirm real file, non-reparse path, Google LLC signature and CLI version; never disable signature checks to get a green test. |
| `ANTIGRAVITY_EXPLICIT_API_KEY_REQUIRED` | Enter the Gemini key in the **Antigravity worker** secret field and save; avoid putting it in config or process-wide environment. |
| Provider HTTP 400 `API_KEY_INVALID` | The CLI/API request rejects the stored key. Check that the intended key and correct project are saved. A different direct API call succeeding is not proof that the worker used the same secret. |
| Provider HTTP 429 `RESOURCE_EXHAUSTED` | Inspect the model and project quota. A previous live trial reported **0 Free Tier requests/tokens** for `gemini-3.1-pro`; link the key's project to an eligible Gemini API Paid Tier/billing account if the user chooses. Check rate limits; do not promise that waiting resets a zero quota. |
| Invited worker with no ready reply | Inspect exact run id and worker state, then `app.log`; do not declare pass, change models or spawn duplicates from invitation alone. |
| Worker `finished` with a provider error in its text | **Known C6/C7 limitation:** ACP can return a Google error message as final text while the broker marks the worker `finished`. Treat it as **failure of the user task**, and evaluate the actual result. A code fix to classify provider errors is not yet implemented. |

Do not collect or publish the raw key, `secrets.bin`, entire provider
stderr, inherited environment, or personal Windows-account paths.
The debug log's bounded lifecycle markers and `ANTIGRAVITY_*` codes
are safer diagnostic evidence.

## What was live-verified

On 28 November 2026, a private **installed C6** Windows x64 debug
candidate completed a real read-only ACP prompt and returned exactly
`GEMINI_ACP_WORKER_READY` through its Antigravity executor, following
two earlier Google errors (invalid API key and zero Free Tier quota).
The paid Gemini API project solved the quota blocker. This is not
proof of general tool capabilities, other platforms or a different
installation. The separate **C7** default-CLI-path candidate was built
and verified but **not installed** for that test. The live sequence,
source and installer identities, diagnostic gap and remaining acceptance
boundaries belong in [2.4.8 development notes](../release-notes/v2.4.8.md).

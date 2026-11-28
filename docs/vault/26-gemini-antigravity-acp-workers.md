# 26 — Gemini API workers through Google Antigravity ACP

Back to [vault index](README.md). See [worker broker](05-workers-and-multi-agent.md),
[build/install](09-build-install-update-release.md), and
[2.4.8 development notes](../release-notes/v2.4.8.md).

**Future design only:** [Native Gemini ACP coding workers and Gemini orchestrator implementation specification](../gemini-acp-native-coding-and-orchestration-spec-2.4.8.md)
contains the proposed review gates, folder/shell security contract and
test matrix. It is **not** a capability present in installed C6 or C7.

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
   Authenticode signature** and a supported version (1.5.1 or newer).

2. Open [Google AI Studio API keys](https://aistudio.google.com/api-keys).
   Identify or create an API key associated with the **intended Google
   Cloud project**. Google AI Studio / Google Cloud Billing must have
   active Gemini API quota for the model selected by the CLI. To enable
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

- **Windows debug only; one active Antigravity worker maximum.** No
  user-selectable ACP model/reasoning override in this candidate. The
  CLI chooses its default Gemini model. A worker model or reasoning override
  is rejected, not silently mapped to another model or provider.
- **One-shot, read-only pilot.** Tasks must not require file edits, command
  execution, browsers, other tools, subagents or slash commands. The ACP
  client advertises no filesystem/terminal capabilities, supplies no
  Eve MCP servers, denies permission requests and fails rather than
  approving a privileged action. A terminal state cannot be revived.
- **Worker file access (later source, not installed):** A new
  **Worker file access** setting can select **Read-only** (default)
  or **Read & write** for newly assigned ordinary workers. The
  permission is frozen at spawn, in addition to existing approved
  folders, global capabilities and tool approvals. GPT Chat,
  Ollama and OpenRouter use the central broker enforcement.
  Heartbeat workers remain read-only. **Gemini ACP still has no
  write-capable file or terminal bridge**: selecting Read & write
  for Gemini is refused before spawning a worker, rather than
  granting fictitious access. This is not installed in C6 or C7.
- **Launch boundary.** `src/main/antigravity-worker-executor.ts` verifies
  the original signed CLI, copies it into a temporary workspace and
  verifies the staged copy's signature and SHA-256 before injecting
  the key. `src/main/antigravity-acp-policy.ts` starts
  `agy.exe acp --sandbox --disable-telemetry` with shell disabled;
  an isolated *application-data profile* gets the key through its
  child-process environment, not command-line arguments. The parent
  does not inherit user OAuth/cloud tokens into that child.
- **Not Windows-account isolation.** The subprocess still runs under
  the signed-in Windows account. A disposable profile/sandbox flag is
  not an OS security principal; Google notes that the CLI may access
  the same Windows Credential Manager. Do not promise that this
  prevents all host-level or credential access.
- **Protocol.** `src/main/antigravity-acp.ts` performs ACP v1
  `initialize`, checks a supported CLI agent version and advertised
  `gemini-api-key` method, then `authenticate`, `session/new` and
  `session/prompt`. The final text comes from `session/update`
  `agent_message_chunk` events with a completed `end_turn`.
  Initialization/auth/session requests each allow up to 120 seconds;
  the prompt request up to 180 seconds. No automatic prompt replay,
  OAuth fallback, cross-provider retry or model switch.
- **Lifecycle.** Workers report through a broker-issued, run-scoped
  local execution principal. An in-flight task interrupted by app
  restart is failed with `ANTIGRAVITY_RESTART_REQUIRES_NEW_ASSIGNMENT`,
  rather than replayed. Completion does not imply a durable reusable
  ChatGPT worker chat.

## Troubleshooting decision path

| Symptom | Check and response |
| --- | --- |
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

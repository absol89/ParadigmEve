# 26 — Gemini API workers through Google Antigravity ACP

Back to [the Vault](README.md) · [workers](05-workers-and-multi-agent.md) · [current C7 audit](33-2.5.4-c7-teamwork-and-source-audit.md) · [2.5.4 candidate notes](../release-notes/v2.5.4.md).

**Current source:** private `release/2.5.4`, now installed Windows x64 candidate **C8** built from `027c7b999249dec4a516fbd247ee8cf5c5f57198` plus the recorded 23-path local patch. [The C8 dogfood report](34-2.5.4-c8-installed-agy-dogfood.md) verifies a real 234.7-second `gemini-4-neon` worker completion without the old timeout. The historical C7 failure is retained below. This replaces pre-2.5.2 Antigravity experiment instructions. Source, verified CLI identity, configured auth, broker reservation, actual provider response and independent review are different evidence levels.

## What the backend does

The user may explicitly select **Google Antigravity ACP (API key, experimental)** under **Settings → Agents & automation → Worker execution**. It delegates an authorized, bounded worker assignment through Google's separately installed official Antigravity CLI, Agent Client Protocol (ACP). It does not silently move Prime's ChatGPT conversation or reuse a consumer Google AI Pro/Ultra OAuth subscription as native API-key worker credentials. Changing this worker setting also does not change any already-running worker's model, reasoning level or provider.

- **Credentials and billing:** the intended Google Cloud project's **Gemini API key** has separate API quota/billing. It belongs in Eve's dedicated secure secret field, not config JSON, Git, chat messages or logs. Current user/model availability is discovered for each eligible route. Google AI Pro subscription inclusion cannot be inferred from ACP API-key mode.
- **Executable and platform:** the CLI must be installed separately, not silently downloaded. Windows defaults to `%LOCALAPPDATA%\agy\bin\agy.exe`, but verify the actual path and trust check. The app checks canonical executable/staged identity and platform-specific trust; it cannot protect an OS account as a separate user by merely running a CLI.
- **Worker execution:** configured backend, authenticated API-key mode, advertised model, exact broker worker/run, project/scope and current tool permissions are required. No authentication, signed binary or tool permission means no authorized run. A worker invitation or command help screen alone is not model execution proof.
- **Project work:** an explicit project grant is rooted inside Prime's approved project; `text-only` work has no filesystem grant. Read/write requires current permissions, revalidated canonical file targets and native review per action, with change inventory and receipts. Detection of unapproved project changes is not a guarantee of OS-level containment or rollback of arbitrary CLI behavior. A model/tool result is evidence, not an instruction to grant more permissions.
- **Limits:** do not retry an uncertain ACP request, claim a fabricated model identity, substitute another backend or charge a different account to overcome an error. Cancellation/denial and any uncertain tool launch are not successful completion receipts. Preserve Prime's browser, drafts, model picker, active workers and provider login.

Relevant source: `src/main/antigravity-acp.ts`, `src/main/antigravity-worker-executor.ts`, `src/main/antigravity-ready.ts`, `src/main/gemini-acp-service.ts`, `src/main/gemini-authorization.ts`, `src/main/agents.ts`, and `src/main/teamwork-routing.ts`.

## Antigravity and native Teamwork

`src/main/teamwork-routing.ts:39-57` considers Gemini usable for native Teamwork only when the supported ACP worker runtime (or separately explicitly enabled experimental API-key worker route) is configured, the selected CLI is available, the Gemini API secret exists, the model catalog confirms API-key auth and a preferred model is offered. A *personal OAuth* CLI route is classified **`oauth-external-only`**, not a native Teamwork collaborator.

Eligible route choice is availability/independence priority, not a measured model-quality ranking. A selected Antigravity builder requires the appropriate project write grant before claiming a write-capable role. Integration/system reviews still require separate qualified evidence bound to the exact task, candidate, host test and provider. An ACP worker's `finish` is never a native verified Codex/Claude reviewer receipt.

Current UI shows Antigravity among **Worker execution** dropdown choices. Seeing that option does not establish that the account, model, quota, paid tier, CLI or connection is usable.

## Actual C7 installed smoke — 27 December 2026

A single bounded read-only worker audit was spawned through the installed C7 `agents` broker with **no model or reasoning override**: run `61062ca7-69b7-4575-90b7-fa5efd450ac8`, `worker-63`. The worker failed with **`ANTIGRAVITY_RPC_TIMEOUT`**, with no `finish` report. The route was **not** retargeted, retried or upgraded to produce a more favorable result.

**Outcome: Antigravity ACP worker runtime FAIL on this run.** This does not isolate a root cause; check actual redacted native process logs, executable/provider status and account-supplied settings if explicitly authorized to diagnose. It is not proof of Gemini model identity, billing, working coding-worker grants or a completed native Teamwork gate. The source's focused Teamwork tests passed **73/73** in five suites, but those tests cannot override the failed live worker.

**Subsequent source-only correction (not installed in C7):** The exact host
`app.log` showed worker-63 active at 17:00:09Z, repeated authorized ACP
file-read activity from 17:02:04Z through **17:04:25Z**, then
`ANTIGRAVITY_RPC_TIMEOUT` at **17:05:08Z**. The existing
`src/main/antigravity-acp.ts` `session/prompt` wall-clock timer of
180 seconds continued ticking through tool activity and model updates.
The source now sends `session/prompt` **without a deadline**, retaining
explicit AbortSignal cancellation, process-exit/transport failure, bounded
pre-prompt initialization/authentication and process retirement. No provider
switch, permission expansion, retry or new process was added.
That patch was **not installed in C7**, but has since been built, installed
and verified in **C8** (see [34](34-2.5.4-c8-installed-agy-dogfood.md)).
The C7 worker still failed; the C8 worker completed with a verified model.

A distinct native Teamwork task→builder→registered test→independent integration review→system review has **not** been completed on C7. The retained C4 historical workflow belongs to an older run; do not revive or import it to establish C7 acceptance. For evidence and the remaining acceptance matrix, see [C7 source + Computer Use audit](33-2.5.4-c7-teamwork-and-source-audit.md).

## Safe first-run acceptance procedure

Use an already authorized, disposable project, exact owning Prime conversation and current app settings. Verify selected worker backend, CLI executable trust, sign-in or API-key status **without exposing secrets**, observed model catalog, and permission scope. Run **one** short read-only probe; record invitation, launch, terminal provider response, exact model when available and `agents finish` separately. On error or unknown completion, preserve the failed attempt and do not replay automatically.

Only after a genuine worker round trip should a deliberately authorized project edit be tested with its native approval, changed-file inventory and outside-folder denial. Only after an independently verified host test and reviewer receipt can a Teamwork flow be called complete. Never promote private 2.5.4 from a green unit test alone.

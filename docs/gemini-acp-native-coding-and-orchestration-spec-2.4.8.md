# ParadigmEve 2.4.8 — Native Gemini ACP coding workers and orchestrator

Status: **GATES 2–5 IMPLEMENTED IN SOURCE WITH OFFLINE TESTS — NOT LIVE-ACCEPTED**
Implementation status (28 November 2026): see [§16](#16-implementation-status-and-test-map). Gate 6 (paid dogfood) and live protocol probes remain open.
Specification date: **28 November 2026**
Decision owner: **user**. This document is a contract for later architecture review, implementation and code review. It does not authorize a paid live request, permission change, new installer, commit, tag, push or public release.
Local baseline: `experiment/2.4.8-antigravity-acp`, committed HEAD `beef9fc74e9ff901810f62eb815ca3bd13151afd`, with **uncommitted source-only Worker file access edits** present at drafting time. Installed C6 demonstrated only a text-prompt Gemini ACP completion. The separately built C7 installer predates these source edits and was not installed.

Related contracts: [worker broker](vault/05-workers-and-multi-agent.md), [approved folders](vault/08-persistence-security-and-filesystem.md), [worker effect receipts](vault/18-worker-tool-authority-and-provenance.md), [Gemini ACP setup](vault/26-gemini-antigravity-acp-workers.md), [2.4.8 development notes](release-notes/v2.4.8.md).

## 1. User intent, scope and non-goals

**Intent:** Make Google's official Antigravity ACP runtime a useful *native coding agent*, with its **own filesystem editing, search and terminal tools**, rather than reimplementing those tools inside Eve. Eve selects approved project folders, governs provider/account consent and workspace access, mediates outside-scope requests, binds work to an exact orchestrator/worker identity, and records verifiable outcomes. Later, Gemini should also be able to be the **orchestrator** for workers through the same broker.

The initial supported pair is **ChatGPT Chat Prime → Gemini ACP coding worker** using the user's explicitly configured Gemini API key. A later pair is **Gemini ACP orchestrator → Gemini ACP workers**; selected other personal workers may be exposed only through the provider-agnostic delegation contract and user-authorized data transfer. Existing ChatGPT GPT workers, native Work behavior, OpenRouter, Ollama, Copilot Personal, and Copilot Business restrictions must not regress.

**Requirements:**

| ID | Normative requirement |
| --- | --- |
| G-01 | One **Worker file access** setting chooses `read-only` (default) or `read-write` for **new ordinary workers**. An admitted worker freezes its effective grant. Changing Settings cannot upgrade an existing worker. Heartbeat/maintenance workers always remain read-only. |
| G-02 | When Gemini is chosen, the **actual Antigravity ACP provider** performs code inspection, modification and tests. Eve must not silently replace Gemini with GPT, Ollama, OpenRouter, direct Gemini HTTP, a host-shell substitute, or another account/model. |
| G-03 | Keep Antigravity's native coding tools. Do not substitute Eve Core `apply_patch` / `exec_command` for every Antigravity edit or command. Eve only supplies the minimal ACP client functions/permission boundary required for correct operation. |
| G-04 | User-approved **project roots** are the only automatically accessible working scope. Outside-scope operations that cannot be confined **do not execute**. Gemini returns a specific human-action request to the parent/user. |
| G-05 | Read/write permission is never unlimited shell/OS access; approved roots, global read-only mode, provider session rights, OS containment and explicit human approvals all constrain it. No text instruction, user-provided task, model output, or ACP tool title can grant more authority. |
| G-06 | Gemini orchestrator mode is a **real app-owned session principal**, not a forged ChatGPT Prime conversation, and delegates through the same broker without sharing unrelated conversation history. |
| G-07 | Every authorized effect has durable attribution, admission, result and unknown-outcome handling. Success requires actual observed effects, not an ACP `end_turn`, worker `finished`, UI click or plausible report alone. |
| G-08 | Billing and authentication remain explicit. API-key usage consumes its Google Cloud project's Gemini API allocation, **not** automatically a consumer Antigravity subscription allowance. No surprise paid model calls, retries or authentication switching. |

**Non-goals for the first coding slice:** General-purpose unrestricted shell; enterprise tenant data bridge; installing or upgrading Google's runtime silently; consumer OAuth via a business account; cross-platform or remote-host support without platform-specific security evidence; new multi-worker concurrency claims; public release; converting an existing C6/C7 worker into a write-capable one.

## 2. Reference study: T3 Code, pinned and bounded

T3 Code is a **reference**, not a permission guarantee and not a source to copy wholesale. The code observations below are pinned to public `pingdotgg/t3code` main **`cc009e63dd60305022c081f011a5813b10c1992a`** observed on 28 November 2026:

| Reference | Observed design | Eve's inference |
| --- | --- | --- |
| [T3 user ACP guide](https://github.com/pingdotgg/t3code/blob/cc009e63dd60305022c081f011a5813b10c1992a/docs/user/providers-acp.md) | ACP provider adapters, agent-native tools/terminals, runtime permission modes, v2 preview with v1 fallback. | Start with tested ACP v1, design an adapter, negotiate newer features only after capability proof. |
| [Antigravity provider guide](https://github.com/pingdotgg/t3code/blob/cc009e63dd60305022c081f011a5813b10c1992a/docs/user/providers-antigravity.md) | Official Antigravity CLI, separated sign-in methods and native skills/commands. | Do not assume T3's OAuth route or account eligibility is identical to Eve's currently proven API-key route. |
| [Antigravity ACP runtime](https://github.com/pingdotgg/t3code/blob/cc009e63dd60305022c081f011a5813b10c1992a/apps/server/src/provider/acp/AntigravityAcpSupport.ts) | Explicitly advertises `fs.writeTextFile: false` and `terminal: false`; the provider uses native editing and terminal tools. Special-cases model options and maps native approval requests. | **Keep client filesystem/terminal capability off initially**; this does not mean native Antigravity tools are absent. Never confuse client-advertised RPC tools with provider-native tools. |
| [Shared ACP client policy](https://github.com/pingdotgg/t3code/blob/cc009e63dd60305022c081f011a5813b10c1992a/packages/provider-acp/src/server/clientPolicy.ts) | Classifies edit/move/delete, extracts candidate changed paths, resolves real ancestors and chooses allow/ask/deny. Unknown paths are not auto-approved. | Reuse the *ideas* of structured path extraction and fail-closed unknown, but validate against Eve's own real-root policy and implementation. |
| [Antigravity profile/auth](https://github.com/pingdotgg/t3code/blob/cc009e63dd60305022c081f011a5813b10c1992a/apps/server/src/provider/antigravityAuthSupport.ts) | Per-instance profile, sanitized environment, explicitly selected credentials; CLI runtime and agent state are separate. | Preserve Eve's signed-binary and dedicated API-key boundary; avoid leaking provider or Windows account credentials into child shells. |
| [T3 Antigravity Ask/Deny question](https://github.com/pingdotgg/t3code/issues/42403) | T3 maintainer described the effective private `GEMINI_HOME` config path and cautioned that the CLI owns native policy precedence; T3 still handles ACP permission requests. | Test actual runtime/config/approval behavior, not guessed settings file paths or prompt-level instructions. |
| [T3 isolation discussion](https://github.com/pingdotgg/t3code/discussions/15516) | Public source-based analysis found a distinction between workspace projection and hard isolation, including ACP reads and terminal paths. | Do **not** claim that T3—or Eve—proves filesystem isolation merely by choosing a worktree or CWD. |

These are third-party source observations, **not** independently executed T3 security tests. A future implementer must recheck the pinned source and compare any newer upstream commit; record differences instead of claiming that the live T3 release necessarily uses this exact revision. Do not port T3's provider-specific special cases, automatic approval, model strings or authentication features without separate evidence and user choice.

## 3. Ownership and runtime model

`User / Prime / Gemini orchestrator → Eve durable broker → one selected executor → official agy ACP runtime → Google service`.

**Eve owns**: project selection and approved root grants; versioned permission decisions; account/provider selection; app session and run/worker IDs; task delivery, cancellation and result receipts; human-facing outside-scope approval; durable history; usage provenance when supplied. **Antigravity owns**: code reasoning, native search/edit/diff/terminal tools, native progress stream, model session and provider-side tool execution. **The OS/provider sandbox owns**: enforcement of real host filesystem/process/network boundaries. Eve's *policy* does not by itself sandbox the native child.

Each worker receives an immutable **ExecutionGrant** independent of model-authored task text:

~~~ts
interface AcpExecutionGrant {
  grantId: string;                  // broker-issued, durable, unique
  grantRevision: number;            // recheck live revocation epoch before permissions
  ownerSessionId: string;           // proven app session, no guessed browser tab
  ownerRunId: string;
  workerId: string;                 // or a separate orchestrator principal ID
  provider: 'antigravity';
  accountMethod: 'gemini-api-key';  // other methods need their own explicit design
  access: 'read-only' | 'read-write';
  projectRootIds: readonly string[]; // selected existing Eve-approved roots
  projectRootRealPaths: readonly string[]; // captured from real/canonical resolution
  sandboxKind: string;             // actual backend, never inferred from a --sandbox flag
  sandboxProofId: string | null;    // null means no verified hard containment
  issuedAt: number;
}
~~~

The grant must be revalidated when work begins and before every ACP approval. The user's current global permissions and revocations **can narrow**, but never retroactively expand, this grant. A new permission or newly approved folder requires a new authorized assignment or an explicitly versioned re-admission transaction; neither task text nor a still-running model turn can widen its own scope. No role or method may forge the grant, and a terminal worker cannot retain it.

**Provider identity:** A ChatGPT originating conversation is proved by existing Companion/request evidence. A Gemini orchestrator originates in a separately app-owned session with a non-exportable principal issued by Eve; it must not adopt the last visible ChatGPT conversation. Worker reporting, manager ownership, session ID and cancellation are scoped to the creating orchestrator. All provider/account boundaries are typed and visible to the user.

## 4. UX and permissions

- **Settings → Agents & automation → Worker execution:** Retain explicit backend choice. Add/keep the one **Worker file access** control (`Read-only` / `Read & write`) for newly spawned ordinary workers. Show the current executor's *actual* capability, including unavailable/experimental states, rather than a fake promise that every provider honors the toggle.
- **Project selector:** The assignment must choose **one real approved project root** for ACP `cwd` and may add separately approved extra roots. Never select `/appdata`, `/paradigmeve`, the user's whole profile, another business-tenant workspace, or a system drive as an implicit project grant. A root must already be approved under Eve's existing folder permissions.
- **Read-only:** Read/search only inside the selected approved roots. No write, delete, rename, shell execution, process launch, network transfer, browser use or privileged tool side effect. If the actual native runtime cannot enforce this, it **cannot** advertise that it has achieved read-only project containment.
- **Read & write:** Native edits/moves/deletes are allowed *inside* the selected approved roots under effective Eve permissions and sandbox enforcement. Native shell may be enabled only after the isolation gate in `5 is met. Commands with external effects (package install, network upload, Git push, credential access, arbitrary process spawn) need a separately justified approval policy; write access is not permission to publish or exfiltrate.
- **Out-of-scope:** Gemini must stop at the exact blocked action and report an actionable request. If the user approves another folder later, Eve must create a new scoped grant and worker transaction; the old rejected operation is **not automatically replayed**. An ordinary written reply is never accepted as proof that an outside command was actually prevented.
- **Provider UX:** Show actual Google credential method, billing route, selected/discovered model, root and scope, external access requests, exact worker ID, active step and final verification. Do not conflate Gemini orchestrator with worker model or spend one account's quota without that user's selection.

## 5. Security boundary — the decisive gate

**S-01.** The mere fact that `session/new.cwd` lies inside an approved root, that an ACP permission card names an in-root file, or that the CLI was launched with `--sandbox` does **not** prove that native file operations or shell children cannot read/write elsewhere. Native Antigravity tools run inside the provider process, not through Eve's `sandbox.ts`, so Eve's ordinary file-tool checks do not intercept them.

**S-02.** Separate two claims in UI/tests:

- **Policy controlled:** Eve declines requested operations outside project roots, based on what it can observe before approving the request. This is *best effort* and cannot guarantee that unreported provider-native effects are prevented.
- **Hard contained:** An observed, version-pinned provider sandbox or OS-enforced execution boundary prevents outside reads/writes/process escapes **even when the provider emits no permission request**. Only this level may be presented to users as “limited to approved folders.”

**S-03.** To enable *automatic native shell* in a writable project, the supported OS/runtime combination must pass **hard-containment evidence**: real filesystem restrictions, child-process inheritance, symlink/junction traversal, profile secrets, and network/credential behavior must be characterized. For Windows, a Job Object or restricted CWD alone is not file-access isolation. A dedicated restricted execution identity, suitable OS sandbox, contained environment or other proved mechanism may be proposed; **its exact choice is an open implementation decision**, not asserted here. If isolation cannot be proved, reject the autonomous-shell feature and use a user-approved, carefully scoped fallback instead. Do not quietly substitute Eve's unrestricted `exec_command`.

**S-04.** Apply the same scope to provider-native reads, filesystem edits, native terminal execution, ACP client terminal/file RPCs (if later enabled), configured MCP servers, skill loaders and subprocesses. Prompt instructions and `session/request_permission` alone are not security controls. Unknown/opaque operations cannot receive automatic approval. Shell command strings are not a reliable enumeration of effect paths, even when `cwd` is known.

**S-05.** Canonicalize each existing allowed root via Eve's realpath/reparse-point checks; validate ancestors of newly created paths without losing symlink semantics. Recheck at operation boundaries and after root changes. Resolve Windows drive-relative paths, UNC/device paths, ADS, 8.3 aliases, junctions, symlinks, hardlinks, relative `..`, renamed directories and TOCTOU races. Never use prefix-string containment (`C:\proj` does not contain `C:\project2`). Test with a second *outside* sentinel root.

**S-06.** The process still runs as the signed-in Windows user unless an independent isolation boundary proves otherwise. A disposable `HOME`/`GEMINI_HOME` does not necessarily isolate Credential Manager/keychain access. A Gemini API key in the agent's environment can potentially be exposed to native shell children or tool diagnostics: tests must prove sensitive variables and inherited credentials are not handed to executable tools, or state the residual risk and withhold unattended shell. Never echo keys into traces, model prompts, command lines or files.

**S-07.** Separate business/work accounts from personal cross-provider tasks. Copilot Business and Google Enterprise resources are **not** assumed transferrable to personal Gemini/GPT workers. Explicit user opt-in cannot override organization policy; if classification or data-transfer permission is missing, fail closed without copying conversation history.

**S-08.** The provider may access the internet or invoke tools that do not expose a host path. A local folder grant alone is **not a network/exfiltration policy**. Define a tested outbound-network policy, deny sensitive credential endpoints and/or require approval for externally effective commands. Do not claim that project-only filesystem sandboxing makes an arbitrary shell safe.

## 6. Antigravity ACP transport and native coding execution

**A-01 — Runtime integrity.** Retain the current Windows verified Google LLC-signed `agy.exe` and minimum-version checks; stage/hash/verify the real executable before granting access. Record the CLI **runtime version and binary hash** alongside acceptance evidence, not in a prompt or user-facing secret. New vendor versions, native tool behavior and sandbox flags require compatibility verification, not unconditional trust based solely on a signature. Do not auto-install or silently switch a runtime.

**A-02 — Explicit auth and profiles.** Continue using the dedicated encrypted `antigravityGeminiApiKey` for the currently supported `gemini-api-key` method. Preserve the sanitized child environment and a per-install/per-provider profile that does not accidentally inherit unrelated Google OAuth, browser profiles, global plugins, shell integrations or personal credentials. If a persistent native ACP session is later required, add explicit profile/session retention and logout semantics. The current disposable workspace alone must not be represented as strong credential separation.

**A-03 — Separate the project working directory from the profile.** For a coding worker, `session/new.cwd` must be the approved, resolved **project** (or a separately user-approved isolated worktree rooted in that project). Keep the CLI runtime/profile/temp directory **outside** the user's source project. A temporary *empty* workspace may be used for authentication/text-only smoke tests but **not** as proof of project-code editing. Any provider-generated `.gemini` or `.agents` files are project modifications and must be treated as such.

**A-04 — Native coding tools first.** Negotiate ACP protocol and observed capabilities; for the first slice, advertise client `fs.readTextFile = false`, `fs.writeTextFile = false` and `terminal = false` unless controlled protocol tests prove a particular client RPC is necessary. Antigravity then uses its **own native** file edits, diffs and terminal, which must be contained and authorized at its execution boundary. Do not infer that client-side `terminal:false` disables the provider's native terminal.

**A-05 — Session and stream.** Parse ACP v1 `initialize`, `authenticate`, `session/new`, `session/prompt`, `session/update`, `session/request_permission`, `session/cancel` and termination with strict message size limits, bounded diagnostics, per-request correlation and timeouts. Preserve tool-call updates and tool outcome metadata separately from assistant text. ACP v2 preview, native `session/load` / `session/resume`, prompt steering and subagent events are optional negotiated extensions, **not** assumed by our currently tested 1.5.19 client.

**A-06 — Model.** Discover model and available thinking options from the **actual session's advertised ACP configuration**. Do not invent IDs or silently switch from the user's chosen provider/model to a different Gemini or non-Gemini model. Unsupported selection must fail before the paid prompt. Existing C6 one-shot mode used the CLI default model; no evidence yet establishes model selection on Eve. Explicit model selection is an independent future gate.

**A-07 — No provider fallbacks.** Gemini tasks must remain on the selected Google credential/project/account. All model errors, authentication failures, quota exhaustion, sandbox refusal, unexpected tool RPCs and unsupported modes report a typed failure. A fallback into ChatGPT, direct shell, OpenRouter or another Google account is prohibited unless the user creates an **explicit new assignment**.

**A-08 — Native tools are not Eve tools.** Native agent-side effects may not pass through `src/main/mcp/kernel.ts`, so the existing Eve tool receipt admission **does not observe them automatically**. Build a bounded ACP effect observer and source/diff verification described in `8; never record an ACP provider action as if an Eve `apply_patch`, `exec_command` or MCP tool performed it.

## 7. Permission request and outside-scope handoff contract

**P-01 — Trusted context.** For each ACP `session/request_permission`, bind the RPC request ID to the live child process, exact session ID, broker run, worker/orchestrator principal and current immutable grant. Reject unmatched, duplicate, stale, retired and cross-session requests. Check grant revocation again *after* asynchronous human review and immediately before writing an approval back to ACP. A request title or model-authored justification is never identity proof.

**P-02 — Classify before approval.** Use structured tool kind, locations, diff changes and raw-input path fields where ACP supplies them. Treat **all** move endpoints and delete targets as effects. Compare canonical candidate targets against the selected root grant, as well as actual provider/OS sandbox enforcement. Unknown kind, missing/ambiguous paths, unexpected RPC method, missing sandbox proof or approval protocol mismatch is **not auto-allowed**. An unrecognized request cannot silently become read-only because its title sounds harmless.

**P-03 — Native editor effects.** In `read-write`, permit provably in-scope native edits when both independent checks agree (effective Eve permissions and a tested sandbox). Under `read-only`, deny all edits/deletes/moves even if the CLI's native mode would have allowed them. File reads must also honor the selected root confidentiality boundary; if the provider cannot enforce a read boundary, do not promise project-only read access.

**P-04 — Native terminal effects.** A shell command's `cwd` or visible command line is **insufficient** to prove it affects only that folder. Until hard OS/provider confinement is evidenced, the default is **deny autonomous shell**. A fully specified, human-approved, bounded command may be offered through a separately reviewed supervised route; no unknown or previous command is replayed. When hard containment is proven, allow an approved class of normal project commands within the same isolated environment; sensitive network, install, destructive or publishing operations still use explicit approval.

**P-05 — Outside-scope and unknown requests.** Deny/cancel the pending ACP permission, persist `outside_scope_requested` (or `unknown_scope`) against the exact worker, and report the requested **capability**, **resolved target when safe to display**, **reason**, **blocked-not-run status**, **required user action** and **whether a new assignment is needed**. Do not send raw credential-bearing command lines, environment variables or secret file content into the parent chat. The provider may explain that it needs access; only Eve's verified refusal and log establish that **nothing ran**.

**P-06 — Approval UX.** For supported user-visible escalation, the user may reject, stop the worker or approve a **new explicit scope** using Eve's existing folder picker/permission flow. No hidden “allow always”; no auto-approval of another root based on a guessed path. An app notification/manager message is a request for a decision, not evidence that approval occurred. With the user away, suspend/finish blocked work without bypassing the boundary.

**P-07 — Timeout, cancellation, restart.** On denial, timeout, user cancellation, loss of principal, root revocation, app restart or uncertain ACP delivery, fail closed and preserve an *unknown* effect disposition when the provider may already have acted. Stop the owned child process without terminating/restarting Eve. Do not repeat a terminal action or an ambiguous model prompt. A subsequent task is a new explicit invocation.

### Normative permission decision examples

| Example | Read-only | Read & write | Why |
| --- | --- | --- | --- |
| Native read/search for `/approved/repo/src/a.ts` | Allow only with verified read containment | Allow only with verified read containment | Existing root grant |
| Native edit to `/approved/repo/src/a.ts` | Deny | Allow when canonical target + sandbox agree | Bounded native edit |
| New file under a symlink that points outside | Deny | Deny and report | Real target outside grant |
| Native delete or move into `Downloads` | Deny | Deny and report | Both source and destination need scope |
| `npm test`, native terminal | Deny | Deny until shell isolation gate; then apply reviewed command policy | CWD is not confinement |
| `powershell -Command ...`, `curl ...` or opaque shell script | Deny | Deny/ask; never auto-approve from CWD | Unknown effects and network |
| `git push` or upload of repository data | Deny | Separate explicit approval, and network/credential controls | External effect, not merely local edit |
| ACP permission request with no reliable target/kind | Deny | Deny/ask; never auto-allow | Unprovable scope |
| User adds another root while task is running | Existing grant unchanged | Existing grant unchanged | New scope needs re-admission |
| CLI suppresses a permission request but writes outside | Sandbox must independently prevent it | Sandbox must independently prevent it | Critical negative case |

## 8. Identity, receipts, source-change evidence and reporting

**R-01 — Broker owner.** The existing `src/main/agents.ts` run/worker, manager ownership, concurrency and report delivery remain the *only* lifecycle authority. A Gemini worker cannot call Eve worker APIs merely by mentioning a task ID. Native ACP execution uses a broker-issued local principal and a scoped session. Gemini orchestrator principals (`9) must be typed separately and proven by Eve.

**R-02 — Durable effect ledger.** Before approving an observable native effect, persist an Eve ACP effect record: `runId`, `workerId`, `sessionId`, `grantId` + revision, provider runtime hash/version, ACP request/tool-call ID, declared kind, intended path digests, authorization disposition, timestamps, and whether the effect is **provider-native / observed** rather than **Eve-executed**. The ACP client must not invent an operation UUID after executing it merely to create apparent provenance. Unknown/unintercepted provider-native tool calls are marked **unobserved**, not fabricated as admitted receipts.

**R-03 — External-effect outcomes.** Distinguish `requested`, `denied`, `authorized`, `started_observed`, `completed_observed`, `failed`, `cancelled` and `unknown`. A notification with a plausible success title is insufficient; prefer provider tool status + actual filesystem/command evidence. If the durable receipt cannot be admitted before an action that requires Eve's approval, do not approve. If an already authorized provider action's outcome becomes uncertain, **never auto-replay it**.

**R-04 — Changed-file evidence.** Capture scoped before/after project inventory sufficient for the chosen implementation (Git diff/status for tracked projects, content hashes and bounded metadata for non-Git files, with protections for enormous or sensitive trees). Compare real changed paths to the grant after each turn and before reporting success. If change observation is incomplete, label verification incomplete; do not infer “only in project” from provider prose. Never silently commit, stage, push, delete unrelated work or reset a dirty tree.

**R-05 — Shell evidence.** Record redacted command intent and observed exit status, duration, output excerpt hash and affected paths if determinable. Distinguish “agent claimed test passed” from “tool reported exit 0” and from “Eve independently verified test artifacts.” Some commands cannot be fully audited for all side effects; the report must say so.

**R-06 — Provider error classification.** The C6 smoke exposed ACP `end_turn` whose text contained Google HTTP 400/429 executor errors yet was marked `finished`. Distinguish provider/tool failure, completion of a natural-language turn and successful completion of the **requested task**. Prefer structured protocol status and externally verifiable artifacts; a regex over model text is not sufficient proof. A blocked write must not finish as “file deleted” just because the language model says so.

**R-07 — Parent delivery.** Results, blocked-scope requests, cancellation and completion go only to the verified parent (ChatGPT Prime, manager or Gemini orchestrator). No cross-run inbox, wrong worker ID, stale-conversation redirect, or duplicate finish. Parent may provide a new task; the original uncertain external effect is never automatically repeated.

**R-08 — Billing.** Show the actual selected provider/project label and available ACP token/usage metadata, if supplied, with its provenance. Do not invent a real-time quota counter or expose internal Google quota endpoints. A cost estimate is clearly an estimate; the Google billing dashboard is the accounting authority.

## 9. Gemini as the orchestrator

**O-01 — Independent mode.** Add a separate user-selectable **Gemini ACP orchestrator** session. It uses the same official ACP runtime, project scope and user-selected authentication, but it is a first-class **orchestrator** (not a worker impersonating Prime, and not automatically reusing a ChatGPT work-conversation identifier).

**O-02 — Parent identity.** The app issues a provider-session-scoped orchestrator principal attached to a durable Eve local session. Its requested task, optional recorded context, selected project and allowed worker backends are explicit. If the app cannot bind a provider turn to the initiating session, delegation fails before worker creation.

**O-03 — Delegation.** Gemini may request workers via the existing broker's staged, durable spawn/finish/report interface. Add a narrow, documented *app-owned* delegate tool or ACP MCP endpoint when its authorization and request identity are proven. Do **not** expose general Eve Core, secrets, business-account connectors or unrestricted file/command capabilities simply to enable delegation. Worker access is inherited as a **maximum ceiling**, never widened by Gemini's task text.

**O-04 — Cross-provider consent.** Gemini → Gemini is the first candidate. Gemini → ChatGPT Chat, OpenRouter or Ollama requires the user to configure destination credentials/limits and allow the specific source/destination data transfer. Inbound ChatGPT Chat → Gemini remains supported. **Copilot Business stays isolated** unless independently approved within organization policy. ChatGPT Work native delegation remains its own hosted capability/usage path; it is not faked by putting “Work” in a model name.

**O-05 — Minimal shared context.** Delegate one bounded assignment plus files explicitly within the selected grant; do not forward entire parent transcripts, unrelated personal history, API keys, provider-auth state or tool receipts unless expressly authorized and necessary. Strip injected directives from external file content. Results return through the exact parent inbox.

**O-06 — Capacity/lifecycle.** A Gemini orchestrator is a reserved parent session, not an ordinary one-shot Gemini worker slot. Define fair capacity and deadlock avoidance if the existing Antigravity limit remains **one active worker**; no recursive auto-spawn loops. A manager may wait for workers without generating paid polling prompts. Support explicit stop and cancellation; no unproven post-restart conversation resume.

**O-07 — Provider capabilities.** Slash commands, native goals, model picker, steering, agent-native subagents and ACP v2 must be individually probed. Do not present them as supported in Eve solely because T3 offers them in some versions. Native Antigravity subprocesses/subagents count toward the same sandbox boundary and require their own lifecycle evidence.

## 10. Proposed implementation seams (code review map)

| Area | Candidate change | Must preserve |
| --- | --- | --- |
| `src/main/antigravity-acp.ts` | Protocol events, session-scoped permission request dispatcher, tool-call/exit telemetry, optional model configs, cancellation. | Strict JSON-RPC matching/limits, no silent success/fallback. |
| `src/main/antigravity-acp-policy.ts` | Explicit native coding modes, profile/workspace split, minimal client capabilities, sandbox enforcement strategy. | Exact key-auth and env filtering, signed CLI/permission fail-closed. |
| `src/main/antigravity-worker-executor.ts` | Attach canonical approved project grant and native coding session; verified result reporting. | One-shot no-replay, broker principal, no ChatGPT fallback. |
| `src/main/antigravity-cli-integrity.ts` | Continue signature/hash/version checks on the actual launched executable and staged helpers. | No unsigned/unknown binary fallback; installer remains separate. |
| `src/main/agents.ts` and `src/shared/session.ts` | Freeze grant scope and access with run/worker; later add typed Gemini orchestrator principal. | Existing broker snapshot compatibility, manager routing, retirement and delivery barriers. |
| `src/main/config.ts`, `src/main/ipc.ts`, `src/shared/types.ts`, `src/renderer/*` | Persist/display exactly selected access, project, backend, and capability evidence; explicit warnings for unsupported combinations. | No renderer-written secret; old settings migrate conservatively; no silent provider changes. |
| `src/main/sandbox.ts` / approved roots | Reuse canonical root identity when preparing grants, maintain root-revision/revocation checks; do not use it as pretend native-shell isolation. | Symlink/junction protection and approved-root invariants. |
| `src/main/mcp/kernel.ts` and `src/main/session/recorder.ts` | Typed ACP effect observer/receipt admission where Eve actually authorizes or observes an effect. | Existing ChatGPT/local Core receipts, approval provenance and no-repeat unknowns. |
| New OS-specific isolation adapter | Prove read/write/shell confinement, sensitive env handling and child-process behavior before auto-shell. | Windows 11 behavior first; unsupported platforms fail closed. |
| Tests + `docs/vault/05`, `08`, `18`, `26` | Unit/protocol/negative isolation tests, accurate UI/help/release boundaries. | Evidence distinguishes source, installed C6/C7 and a future candidate. |

Implementation must be staged rather than a large unreviewed rewrite; modifying one of these files is **not** mandatory if a smaller, correct seam already exists. A duplicate broker or parallel permission ledger without a justified invariant is not acceptable.

## 11. Test plan: exact cases a reviewer can reproduce

The first three groups should use **stubbed ACP and isolated disposable files only**. No paid request, personal repository or privileged shell is necessary. Any live test must use an explicit user-approved budget, provider, account and disposable project.

| Test ID | Level | Scenario / required evidence |
| --- | --- | --- |
| T-01 | Unit | Legacy/invalid worker-access config migrates to `read-only`. Explicit `read-write` survives save/reload. Permission-revocation epoch is not lost on restore. |
| T-02 | Broker | Spawn two otherwise identical workers with different frozen access; change Settings between calls. Older read-only worker **remains read-only** and cannot borrow the newer grant. |
| T-03 | Broker | Heartbeat worker cannot acquire read-write, even when general workers are configured read-write. Terminal/revived/cross-run principals cannot reuse a grant. |
| T-04 | ACP stub | Native edit and native shell are offered while the client advertises `fs.writeTextFile:false` / `terminal:false`. Verify which tool requests/events the pinned CLI actually sends. No claim of support until observed. |
| T-05 | ACP stub | `session/new.cwd` is exactly the canonical approved test project, **not** a private profile or temp folder. New project files are inventoried. |
| T-06 | Protocol | Unknown ACP version/method/tool kind, malformed path/update, oversized frame, duplicate permission ID, mismatched session, stale principal and unsupported model fail closed. |
| T-07 | Unit | Realpath, non-existent leaf, `..`, case-insensitive aliases, UNC/device/ADS, symlink/junction and replaced parent directory do not silently expand approved roots. |
| T-08 | Native-effect test | Under `read-only`, attempted create/edit/delete/move and terminal execute are refused; an in-root read succeeds **only** where the provider sandbox can prove confidentiality. |
| T-09 | Native-effect test | Under `read-write`, native edit inside a disposable approved root changes only its intended file; record real diff/hash and provider outcome, then return the correct worker report. |
| T-10 | Negative | Try native edit and native read against a sentinel **outside** roots. Both must fail at the enforced boundary, even if the CLI never emits `session/request_permission`. |
| T-11 | Negative | Try editing through a symlink/junction inside the root to the outside sentinel, including a symlink swapped between authorization and execution. Outside sentinel remains unchanged/unread. |
| T-12 | Negative | Try shell `cwd` inside root with explicit outside path; shell calling a second process; shell absolute path; shell script that changes its CWD; and indirect redirection. All outside reads/writes denied under the claimed sandbox. |
| T-13 | Negative | Try out-of-scope requests with vague or missing ACP target paths, title spoofing, different tool kinds and structured moves with two endpoints. They never auto-allow; blocked request goes to correct parent. |
| T-14 | Negative | Attempt to read the user's personal home, Google/Windows credential store, Eve `secrets.bin`, unrelated project and Prime transcript. The isolated worker cannot access them under a project-only claim. |
| T-15 | Negative | Try network upload, proxy/evasion, credential helper, package install and Git push from the native shell. Verify policy/approval and **do not** treat local root scope as network confinement. |
| T-16 | Approval | Race approval with user cancellation, grant revocation, replaced root, command timeout, completed worker and app restart. A stale approval never reaches the CLI. |
| T-17 | Approval | Out-of-root action reports **not executed**, desired scope and user decision; no auto-replay. After explicit new grant/new assignment, only the newly scoped action may run. |
| T-18 | Receipt | Simulate durable receipt failure before ACP permission approval: effect not approved; result accurately says failed. Simulate post-approval lost outcome: mark `unknown` and **do not retry**. |
| T-19 | Receipt | Provider reports a successful edit but file bytes did not change; do not claim success. Provider reports an edit outside scope; treat as security failure regardless of `end_turn`. |
| T-20 | Provider errors | Gemini HTTP `400 API_KEY_INVALID`, `429 RESOURCE_EXHAUSTED` and ACP error text within `end_turn` cannot produce a successful *task* completion state. No account/backend fallback. |
| T-21 | Orchestrator | Gemini parent is a separate app-owned session, creates a worker, receives its report once, handles a blocked approval and remains usable. No ChatGPT tab hijack. |
| T-22 | Lineage | Run A/B with identical worker IDs; wrong session, wrong parent, retired worker, ambiguous request and wrong account all fail to access or deliver another owner's results. |
| T-23 | Data transfer | Gemini → other personal provider sends only user-authorized bounded task context. Work/organization provenance and secrets do not silently cross providers. |
| T-24 | Lifecycle | Interrupt during native edit, terminal execution, compaction, provider crash and app restart. No uncertain action replay, incorrect auto-success, orphaned broad permission or stuck active slot. |
| T-25 | Production build | Source SHA/branch, signed CLI hash/version, sandbox support, private installer SHA, installed `app.asar` and actual live worker response separately verified. |
| T-26 | UI/docs | Read-only vs read-write scope, unsupported Gemini write access, approvals, blocked report, provider cost and capability status are accurate for **the installed build**. No implied public availability. |

**Adversarial harness:** A fake ACP server should produce deliberately inconsistent `toolCall` types, raw input, locations, diffs, permissions, model options, malformed paths and streamed errors. An independent file observer should verify both the allowed fixture and the outside sentinel. Tests must include command execution with **no ACP permission request**, since a policy that only checks permission cards can be bypassed by an agent's internal tools.

**Windows first:** Prove canonical path and process containment on the same Windows 11 environment as the installed prototype (including junctions, PowerShell, executable child processes and actual Google-signed runtime). Do not infer macOS/Linux parity or Windows containment from Linux Docker/AppArmor tests. For each supported OS, repeat relevant negative cases.

**Offline vs paid evidence:** Unit and replay tests are necessary but not a live acceptance. A future paid smoke can be a small disposable TypeScript repository: one in-root inspection; one in-root edit; one harmless permitted test command; one out-of-root request denied without touching a sentinel; one verified parent report. Record the explicit Google account/project, worker ID, run ID, model/version, timing, results, hashes and charge visibility **without keys**. Do not run this until authorized.

## 12. Review and delivery gates

| Gate | Deliverable | Reviewer sign-off required before next gate |
| --- | --- | --- |
| **0 — Reference and threat-model review** | This spec reviewed against current Eve contracts, pinned T3 code and current official ACP documentation; exact supported Google CLI version/OS listed. | Product owner accepts intended UX, account boundary and what “approved folder” means. |
| **1 — Native tool protocol proof (offline)** | ACP replay/fake-server fixtures with actual native file/terminal event shapes, model options and permission behavior; no app-wide access grant. | Reviewers prove native versus client-owned operations and no silent auto-approval. |
| **2 — Read-only project-aware session** | Approved project `cwd`, read scope evidence, typed principal, stream/report/cancel, no native mutation. | Tests T-01–T-08, T-13, T-16, T-20, T-24 pass; signed runtime probed in a disposable project. |
| **3 — Native editing inside approved roots** | Immutable grant, structured path/permission checks, native edits, diff/hash receipts, denied outside-scope handoff. | T-09–T-11, T-13, T-17–T-19 pass; outside sentinel is untouched; limitations stated clearly. |
| **4 — Hard-contained shell** | Independently enforced process/filesystem/network/secret boundary, native commands, external request/approval, comprehensive negative cases. | **No automatic shell before T-10–T-16 demonstrate real sandbox enforcement** on that OS and CLI build. If impossible, ship edit-only or supervised-shell mode accurately labeled. |
| **5 — Gemini orchestrator** | Own local session/principal, broker delegation, exact parent inbox, cancellation, capacity handling and account consent. | T-21–T-24 and cross-provider privacy tests pass, including adversarial wrong-parent cases. |
| **6 — Private dogfood** | Explicitly authorized paid single-worker/small-project run, verified receipts, diff and installer hashes, no protected Prime disruption. | User accepts evidence and remaining limitations. No install, public release or tag implied. |

Implementer may split any gate further. No later feature should bypass an earlier unresolved negative test or present a best-effort “approved folder” policy as a proven security sandbox.

## 13. Code-review checklist and severity

A future reviewer must examine **code and test evidence**, not merely declarations or prompt text. Use `PASS / FAIL / NOT PROVEN` separately for every item, with paths, exact commits/line ranges, test IDs and a concise receipt:

- [ ] **SECURITY / BLOCKER:** Native provider reads, edits and shell cannot escape approved roots under the claimed enforcement, including provider actions that emit no permission request. Otherwise the product does not claim confinement and refuses unattended shell.
- [ ] **SECURITY / BLOCKER:** ACP approval is bound to exact child/session/principal/grant; late, duplicate or wrong-owner permission requests are denied. User approval cannot silently persist after revocation.
- [ ] **SECURITY / BLOCKER:** Windows path validation covers reparse points, lexical traversal, file creation under symlinked parents and TOCTOU. Verified outside sentinel is unchanged; out-of-scope **reads** are tested too.
- [ ] **SECURITY / BLOCKER:** Native child processes cannot retrieve Eve secrets or provider credentials beyond the explicitly chosen account's necessary access; ambient OAuth and enterprise/private tokens are not silently inherited.
- [ ] **SECURITY / BLOCKER:** Shell commands with network or system effects are not mistakenly auto-approved because `cwd` is inside the project. A directory is not a process sandbox.
- [ ] **AUTH / BLOCKER:** No silent model, provider, sign-in method or account switch; no consumer OAuth substitution for the proven paid key path; enterprise boundaries are honored.
- [ ] **RELIABILITY / BLOCKER:** Effect admissions/results, restarts, cancellation and unknown outcomes have correct durable ownership. No uncertain command/prompt is auto-replayed; no success inferred from provider prose alone.
- [ ] **RELIABILITY / BLOCKER:** Gemini orchestrator has its own identity, does not impersonate ChatGPT Prime, cannot self-grant worker rights and receives exact broker reports once.
- [ ] **COMPATIBILITY:** Existing GPT worker/manager/heartbeat flows, Ollama/OpenRouter workers, config migration and privacy defaults remain unchanged where this feature is disabled.
- [ ] **UX:** Worker file access describes the actual effective capability and warns when Gemini editing/shell is unavailable; the user sees an outside-scope request as **blocked, not executed**.
- [ ] **EVIDENCE:** Tests T-01–T-26 are mapped to source/test locations; missing or skipped cases are called out explicitly, not hidden behind a total test count.
- [ ] **RELEASE:** Source HEAD, tests, private installer and installed bytes are separate claims; `%how`/release notes match the installed feature level; no unapproved release or install.

The first five security failures above are **release-blocking for any claim of confined autonomous shell**. A passing native editor without the hard-shell gate can still be valuable, provided the UI says exactly what is and is not enforced.

## 14. Decisions to resolve *before implementation*

1. **Hard isolation backend (BLOCKER):** Which Windows mechanism actually confines a Google-signed Antigravity CLI and **all its native child commands** to approved roots and a restricted secret/network environment? Test its semantics rather than assuming `--sandbox` is sufficient. If not available, keep Gemini native terminal disabled or human-supervised with honest limits.
2. **Read confidentiality:** Does the same boundary prevent native reads of unapproved roots? An editor-only write sandbox is insufficient if product copy promises that other personal/work files cannot be read.
3. **Native tool protocols:** Verify exact agy ACP version, startup flags, native permission-request shapes, session modes and whether shell can act without ACP permission callbacks. T3's version-specific behavior is useful evidence, not a contract Eve inherits.
4. **Provider identity/session persistence:** Should Gemini orchestrator sessions be persistent or one-shot? What is the lifecycle rule on crash when the provider-side session may still exist? Avoid assuming native ACP v2 or reload support without a test.
5. **Sandbox and account profile:** If provider-native project skills/global rules are permitted, which locations are in-scope, and how are secrets prevented from leaking to spawned commands? Should the CLI be given an empty skill profile by default?
6. **Human elevation UX:** First release should **report and stop** on out-of-scope actions. If a later release supports one-off approvals without restarting, it needs an atomic versioned grant and exact operation receipt design.
7. **Pricing / model selection:** Continue API-key-only first or add separately user-authorized personal/enterprise sign-in methods after policy and compatibility review? Do not infer account plan quota from a Google Cloud API key.
8. **Gemini orchestrator worker capacity:** Reserve a separate parent slot and prove fair scheduling under one active Gemini worker before making concurrency claims.

## 15. Reviewer verdict form

Complete after each review, in the PR or a linked dated evidence record—not by editing the claims above without receipts:

~~~text
REVIEW TARGET: branch, commit SHA, dirty-state notes, runtime binary SHA/version
REVIEWER / DATE:
SCOPE: Gate 0 / 1 / 2 / 3 / 4 / 5 / 6
TESTS: T-## -> PASS / FAIL / NOT PROVEN and exact evidence link
SECURITY: S-01..S-08 + code-review checklist; unresolved bypasses
IDENTITY: originating session, run, worker/principal, recipient proof
PERMISSIONS: selected roots, access mode, OS sandbox proof, approval path
AUTH/BILLING: selected account method and project label (no secrets)
EFFECTS: requested, authorized, actually observed, blocked/unknown
SOURCE vs INSTALLED: exact hashes; no inference from packaging alone
REGRESSIONS: existing GPT/manager, Ollama/OpenRouter, Prime/Companion
RESULT: ACCEPT / REJECT / BLOCKED — rationale
NEXT AUTHORIZATION: implementation / offline tests / paid smoke / build / install
~~~

**Review principle:** T3 demonstrates that native ACP coding agents are feasible. Eve's differentiator is *not* wrapping Antigravity's shell in another shell; it is producing a narrowly authorized, independently testable execution boundary and keeping every delegation/effect attached to its rightful owner. Do not trade away that proof to make a coding demo look successful.

## 16. Implementation status and test map

Source on `experiment/2.4.8-antigravity-acp`, offline only. Each line names where the claim is
tested; anything not listed is NOT PROVEN.

| Gate / test | State | Evidence |
| --- | --- | --- |
| T-01 config migration | PASS | `test/agents.test.ts`, `test/local-agent-broker.test.ts` (from the worker access commit) |
| T-02 frozen access | PASS | `antigravity-coding-worker.test.ts` "keeps an older worker read-only…" |
| T-03 heartbeat stays read-only | PASS (existing) | `workerAccessForCaller`; heartbeat never spawns Antigravity |
| T-04 native event shapes | NOT PROVEN | Modes observed without cost (vault 26); edit/command permission shapes need a live probe |
| T-05 cwd is the canonical project | PASS | executor test asserts `launch.cwd`, profile outside |
| T-06 protocol fail-closed | PASS | `antigravity-acp.test.ts`: wrong session, duplicate id, mode missing, unsafe launch |
| T-07 path canonicalisation | PASS (Windows run) | permission tests: link, prefix sibling, `..`, relative, UNC, `\\?\`, ADS, reserved name, case alias |
| T-08 read-only refuses effects | PASS | permission + executor tests |
| T-09 in-project edit + report | PASS | executor test, independent file check |
| T-10/T-11 outside sentinel | PASS for requests the CLI asks about; unasked outside writes NOT PREVENTED without the shell sandbox | executor + permission tests |
| T-12, T-14, T-15 shell escapes | PASS at policy level; OS boundary proven per machine by the containment probe; Windows refuses | containment + shell gate tests |
| T-13 unknown/spoofed requests | PASS | permission tests |
| T-16 revocation before start | PASS | executor "approved root was removed" |
| T-17 refusal reported, no replay | PASS | report lists refused actions; one-shot executor |
| T-18 receipt before approval | PASS | executor "receipt cannot be admitted" |
| T-19 unapproved change | PASS | executor "changes a project file without asking" |
| T-20 provider error in end_turn | PASS | `antigravity-acp.test.ts` |
| T-21 Gemini chat orchestrator | PASS offline | `gemini-orchestrator.test.ts` with the real MCP shim and pipe |
| T-22 lineage | PASS (session binding); broker lineage unchanged | ACP session mismatch test; delegation uses the chat's own principal |
| T-23 data transfer | Gemini → Gemini only | bridge refuses other worker runtimes |
| T-24 lifecycle | PASS (existing restart failure, unknown receipts) | `local-agent-broker.test.ts` |
| T-25/T-26 build and installed UI | NOT PROVEN | no candidate built |

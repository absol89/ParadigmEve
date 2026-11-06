# 25 — C16 code review, installed evidence and product opportunity

Back to [Vault index](README.md). This is a **6 November 2026 local review dossier** for
ParadigmEve **2.4.7 C16**. It complements, rather than replaces, the enduring contracts in
[Copilot and LAN twinning](24-copilot-and-lan-twinning.md),
[languages and aliases](16-languages-localization-and-aliases.md) and
[build/install/release](09-build-install-update-release.md).

**Scope and ownership:** Claude and OpenClaw/Terra Max reviewed the C16 work before it was built;
this review inspects the resulting source and pinned CopilotEve fork. It does **not** establish
which reviewer authored each line or independently reproduce their earlier review transcripts.
The source changes remain **uncommitted in the shared working tree**, so preserve them as
another contributor's work. No push, tag, publication, account migration or provider change
is authorized by this review.

## Evidence ledger — do not collapse these levels

| Level | 6 November 2026 evidence | Conclusion |
| --- | --- | --- |
| Development source | `release/2.4.7` at `9aecb481c49698646aabf64e27186157bf1fdd5d` **plus** 25 dirty source/test/release paths captured by C16's `COMMIT.txt` and `uncommitted.patch` | C16 was built from a **working-tree snapshot**, not HEAD alone. A later commit is not automatically byte-identical. |
| Source gates | Candidate manifest records `npm run verify:ci` **PASS (545 s)** and Windows x64 package **PASS (234 s)** | Build-time report. Not a Microsoft live reply, managed-device sign-in or release publication. |
| Independent focused regression rerun | On 6 November, seven Copilot/identity/packaging/EVE-Al/Ollama provider test files: **98 tests PASS** in Vitest 4.1.10 (19.28 s). | Confirms these source-level test expectations only. No Microsoft browser or account was contacted. |
| Candidate | `C:\Projects\ParadigmEve-installers\2.4.7\c16\ParadigmEve-Windows-x64-debug.exe`; installer SHA-256 `386FA656BD180CF3D0AE8A7D5F23A4DA4B364B499CDD16FD71B14826607942D8` | Exact local debug installer, not a public asset. |
| Installed Eve on Prime PC | Installed `resources/app.asar` SHA-256 `3FC2F772694FC94C3E4FC948659156153CE6A0F812CD885D3330F452A5F491EA`, equal to the candidate's packaged `app.asar`. Silent installer controller reported success, the current-generation Companion resumed, and packaged-runtime component smoke passed. | **Installed payload/runtime smoke PASS** on this Windows x64 PC; this is not Copilot send acceptance. |
| Installed gateway provenance | `build-provenance.json`: source `absol89/windows-copilot-api` at `222204c16b0e48ffaec29281176649aa6338c779`, `gateway_build=c16`, executable SHA-256 `c5b84902ed9e08a27ef286befb78417a699cf275857c9ca77ebf830082cf17eb`, payload-tree SHA-256 `56763be4d7dac2e68dd79bd337c09623e8a2b665308763a5a8295bc8cfe6a4a8` (all staged files **except the manifest itself**, with relative paths). | The exact installed manifest and packaged runtime were checked. A local manifest's `pinned:true` is still a provenance **assertion**; CI's fetch/build receipt adds independent provenance. |
| Eva on another PC | User installed **C16 on Eva** and reported that the **organizational-account issue is gone**. | Valuable first-hand acceptance of the prior symptom, but the exact reply, upstream UUID, tool receipts, managed Edge flags and Eva's installed hashes have not been supplied here. |
| C16 live Copilot account/tool test | No independent C16 first-turn+follow-up tool receipt or actual gateway-owned Edge process-command-line capture in this review. | **NOT PROVEN**; do not transfer C11's six real suite reads or a separate personal-account test to C16. |
| Release | No GitHub push, tag or public release. | **Local dogfood only.** |

The candidate's `COMMIT.txt` still says “Not installed” because it was written
**at build time**; the later installed hash/controller evidence supersedes that line only for this PC.
Do not edit the historic candidate manifest to make it look as though it knew the future.

## C16 change map — authority, safeguard and residual boundary

| Subsystem | Reviewed implementation | What the safeguard establishes / does not establish |
| --- | --- | --- |
| Local gateway authentication | `src/main/copilot-client.ts`, `copilot-gateway.ts`, `secrets.ts`; pinned fork `server/auth.py` | A per-installation random key is saved with OS-protected Eve secrets. Requests bind method, path, timestamp, nonce and body hash by HMAC; replies bind nonce, status and body hash. Gateway rejects absent, stale, invalid or reused signatures. The login child does not receive the key. This authenticates the loopback protocol, **not Microsoft login or the entire local OS**. |
| Listener lifecycle | `copilotHealth()` before prompt dispatch, `REQUIRED_GATEWAY_BUILD='c16'`, private loopback port 8000 | Eve refuses a known foreign/old listener rather than sending through it or spawning over it. Every tool-driving response must carry valid proof. A preflight and subsequent POST are separate requests; see **R2** below. |
| Microsoft account route | Pinned `copilot/client.py` and `server/api.py` | Account fingerprint is compared before upstream; the work-account route requires an observed tenant, license and scenario. A named model that contradicts those observations fails **before upstream**; there is no consumer-Free fallback. An observed route does not guarantee that Microsoft will answer. |
| Microsoft conversation ledger | `copilot-conversations.ts`, `session/ollama-chat.ts`, `copilot-agent-runtime.ts` | One Eve session owns one upstream UUID under an opaque account hash. Rebind must match the same session's `chatIds` lineage. A staged `sentThroughInputId` fences ambiguous dispatch; a proven pre-dispatch refusal can undo the stage. An old C11 chat with no saved upstream ID cannot be reconstructed. |
| Ordered sends and tool rounds | `deliverLocalInput()` chains turns by session; `createCopilotAgentModelRuntime()` stages after prompt validation | Normal same-session local turns are queued rather than intentionally run concurrently. Subsequent Microsoft requests carry the known conversation ID and only new tool/result delta. Do not confuse a queued turn, upstream acceptance and a final reply. |
| Eve Core tool boundary | `localChatCoreTools()`, `COPILOT_TOOL_NAMES`, app-owned `runLocalAgent` | The remote model can **request** only a bounded Core subset (`work_context`, `read`, `find`, `view_image`, `apply_patch`, `exec_command`, `write_stdin`, `update_plan`, `file_action`, `pins`). The local principal, approved roots, permissions and tool receipts remain Eve-owned. Microsoft-native actions and chat prose are not Eve tool receipts. |
| EVE-Al path disclosure | `openingContext()`, `translateEvealRunPaths()`, `mcp/tools-core.ts` | Copilot's initial suite/run instructions use virtual `/paradigmeve-eveal` and `/eveal-run` spellings; Eve translates eligible command paths locally and retains traversal checks. **Tool results and explicit commands can still reveal native paths to Microsoft**. Do not promise zero path disclosure. |
| Artifact provenance | `scripts/copilot-gateway-pin.json`, `build-copilot-gateway.mjs`, `prepare-copilot-gateway.mjs`, `copilot-gateway-tree.mjs`, packaged smoke | Windows x64 CI fetches a specific gateway commit and pinned dependencies, bundles its PyInstaller onedir runtime plus license, records executable/tree hashes, and checks them in the package. Local staging can supply its own claimed source; verify independently. Windows ARM64 intentionally omits this x64-only gateway. |
| UI language | Canonical [chapter 16](16-languages-localization-and-aliases.md) and `docs/release-notes/v2.4.7.md` | The 13 choices are **English, complete Swedish and Latin American Spanish, plus ten partial catalogs** (German, French, Brazilian Portuguese, Japanese, Korean, Simplified/Traditional Chinese, Russian, Turkish, Vietnamese). Missing Eve-specific strings stay English. This is coverage, not proof of native-language Copilot answer quality or polished per-language onboarding. |
| Eve/Eva LAN | Canonical [chapter 24](24-copilot-and-lan-twinning.md) | Authenticated peer presence and bounded knowledge packets are distinct from Copilot gateway accounts and Core tool authority. Automatic read-only Twin Query and remote execution are **not** implied by installing C16 on both machines. |

The gateway speaks text; the **Eve-owned JSON decision adapter** can still carry real Core
tool calls. Since C11 there is some installed personal-account tool evidence, but not a
general guarantee of model compliance, rate-limit availability or organizational tool use.
The model can request up to eight calls in one decision; local runtime and permissions
remain the final gate. For EVE-Al, a first-turn success requires a **real read of
`EVEAL.md`**, not merely a model saying it completed an evaluation.

### Delivery and refusal semantics

- **Before Microsoft dispatch:** local size/schema validation and signed health check can
  refuse; signed gateway responses with HTTP `400`, `401`, `409`, `422` or `429`
  are classified as `CopilotNotDispatchedError`, and the local stage is undone.
  The user can retry the preserved input.
- **Unknown after attempted dispatch:** transport loss, timeout, unsigned response,
  missing/changed upstream ID, upstream `502` or post-send account/stream errors must
  **not** be re-sent automatically. A pending first thread is fenced; an established
  thread retains its dispatch boundary. No invisible “try again in a new chat.”
- **Successful tool round:** commit/validate the returned Microsoft UUID **before**
  interpreting another JSON decision or invoking more Eve tools. Persist only evidence
  that a tool actually ran. User-facing final text is supposed to be prose; test that
  separately, because the first upstream Microsoft message may expose protocol JSON.
- **Cancellation or restart:** a local abort does not prove that Microsoft never saw the
  prompt. Distinguish an intact archived draft, an attempted send and an accepted upstream
  answer using exact request/turn/UUID records; never infer delivery from a sidebar title.

## Review findings and release-risk triage

| Ref | Severity / status | Finding and evidence | Acceptance or corrective action (separate change) |
| --- | --- | --- | --- |
| **R1 — Edge automation flags** | **High for managed-device claims; SOURCE-CONFIRMED** | The pinned gateway fork's `copilot/browser.py` still sets `chromium_sandbox=True` **and** `args=["--disable-blink-features=AutomationControlled"]` plus `ignore_default_args=["--enable-automation"]`. The user explicitly requested removal of the automation-masking flag after observing it in C14. C16 packaging did not remove it in source. | Remove unnecessary automation-masking launch overrides in a future reviewed gateway commit, repin/rebuild a new candidate, then inspect the **actual gateway-owned Edge process**. Confirm `--no-sandbox` and other unexpected security-weakening flags are absent. A consumer login cannot certify enterprise/group-policy compatibility. |
| **R2 — listener proof wording** | **Medium; untested timing gap** | `copilot-client.ts` proves `/health` and then sends the complete plaintext prompt in a distinct signed `/v1/chat/completions` HTTP request. An already-unproven port listener is refused and its answer cannot pass HMAC, but the preflight alone does **not** mathematically exclude an address/port takeover between those two requests from seeing the outbound body. Existing tests exercise a foreign listener already at health, not a midflight takeover. | Narrow security copy to the actual guarantee; add an adversarial midflight swap test and consider connection/process identity binding if that threat is in scope. HMAC signs the body; it does **not** encrypt it. Same-Windows-user adversaries were already outside the advertised trust boundary. |
| **R3 — staging destination** | **Medium for CI/operator safety; SOURCE-CONFIRMED guard omission** | `prepare-copilot-gateway.mjs` calls recursive `rm(target)` using the optional `COPILOT_GATEWAY_STAGE_DIR` without a demonstrated containment check. The default generated path is narrow and expected, but a mistaken explicit override could delete unrelated local contents. `build-copilot-gateway.mjs --out` only rejects an existing `.git` directory, not other nonempty directories. | Verify a target under the intended generated staging root or require a marker/empty directory before deletion/build; add an explicit unsafe-target rejection test. **Do not exercise a destructive target in this review.** |
| **R4 — manifest semantics** | **Medium documentation/provenance caution** | Local staging sets `pinned:true` when the **supplied** `COPILOT_GATEWAY_SOURCE_COMMIT` equals the pin. That alone does not independently prove the supplied binary was built from it. CI fetch/build with a verified exact commit strengthens this claim. Full staged-tree SHA protects packaged bytes against mutation relative to the manifest but is not external attestation. | Keep source, supplier statement, bundle hashes, installed hashes and CI build receipts separate. Consider build-script-issued immutable provenance rather than trusting a local environment variable. |
| **R5 — concurrency rollback defense** | **Low / negative test missing** | The ledger's `unstageCopilotSend()` restores a previous boundary without comparing its currently staged input. The normal `deliverLocalInput()` session chain prevents overlapping turns in the ordinary path, so this is **not a demonstrated production race**. A direct/exceptional concurrent caller could invalidate a newer stage. | Add overlapping-stage/rollback tests or compare-and-swap by staged input ID if new callers ever bypass the normal per-session queue. |
| **R6 — clearance guidance** | **Medium UX / route confusion** | Pinned `server/api.py` still tells the user to open `copilot.com` in their browser for a human challenge. A normal browser session is **not** the private gateway-owned Edge authorization; the user already found that distinction confusing. | Point recovery toward Eve's explicit private Edge gateway sign-in and human-owned challenge. Never scrape cookies, automate “are you human,” or silently switch accounts. |
| **R7 — large gateway responses** | **Low / robustness test gap** | Gateway ASGI auth middleware buffers an entire successful response, including SSE chunks, to sign its hash; Eve bounds its parsed chat reply to 2 MiB **after receiving it**. No gateway-side response cap or large-stream test was identified in this review. | Bound gateway buffering or document operational cap; test slow/oversized stream and cancellation without a browser session. |
| **R8 — old status text** | **Documentation-only, confirmed stale** | C16 candidate/release notes written before install say it is not installed. The later local installed hash and smoke now exist. | Preserve build-time manifest verbatim; date a later installed-evidence addendum instead of backdating the earlier claim. |

The high-value positive review finding is **defense in layers**: strict account route,
account-bound upstream UUID, pre-dispatch/ambiguous-send separation, Core principal
validation, signed loopback protocol, and package-tree hashes target different failure
classes. Do not turn those source-level defenses into “enterprise certified” or “all
Copilot models can operate tools.”

## Bounded post-install acceptance, in the right order

Use a disposable new Copilot Eve chat and the **intended signed-in account**; do not disturb
Prime's ChatGPT tab, existing drafts, or a high-value Microsoft conversation.

1. **Identity:** compare candidate/install `app.asar`, bundled gateway executable and
   tree to C16 manifest; record device, timestamp and no credentials. Recheck after any update.
2. **Passive health:** model list, signed `/health`, `gateway_build=c16`, account type,
   opaque account fingerprint and actual organizational license/scenario. A green check
   alone is not a model answer.
3. **Gateway-owned Edge, only on deliberate sign-in:** capture sanitized command-line
   flags and policy result, human does MFA/challenge. Do not confuse daily Edge/Chrome
   auth with gateway auth. R1 is open until actual flags have been examined.
4. **One tool of each supported type, within a harmless approved test root:** verify
   local Core receipt, permissions/refusals, output and no fabricated success. For
   personal work use the minimal one-call-per-type protocol, **not a full EVE-Al scoring
   run**; a separate authorized org test is necessary.
5. **Follow-up on the same Eve and upstream Microsoft conversation:** ask a plain-English
   second question requiring a prior answer/tool result in context. Check the exact
   upstream UUID is stable across any intermediate tool rounds and after an approved
   restart. No duplicate new sidebar chats or silent provider fallback.
6. **Failure/durability:** pre-dispatch 409 or 429 preserves retryable input; ambiguous
   502/timeouts fence it and explain why it cannot be resent automatically. Archive
   refresh/restart must retain user input, answer and receipts without duplication.
7. **Eva organizational account:** ask precisely whether C16 fixed sign-in, first
   real Microsoft response, later same-ID follow-up and/or Eve tool execution;
   record each result independently. Do not copy Prime's app identity, AppData or
   Microsoft credentials to Eva.
8. **Managed enterprise device:** only with organization permission, test real Edge
   and egress policy. An authorized personal test plus Eva's report still leaves
   managed deployment **NOT PROVEN**.

Record `PASS`, `FAIL` or `NOT PROVEN`, the installed candidate/manifest hashes,
sanitized diagnostic ID and exact account route; do not preserve access tokens,
cookies, company text or raw personal IDs in the Vault. Link the resulting dated
acceptance note here and update [chapter 24](24-copilot-and-lan-twinning.md) only
when the fact has actually crossed from source to installed observation.

## Commercial hypothesis — localized Eve + bring-your-own Copilot

**This is Eric's strategic idea under consideration, not a decided price,
license tier, public promise, enterprise readiness claim or permission to publish.**

- **Job to be done:** a personal or small-team owner wants a useful local desktop
  assistant in their language, with durable context, visible tool receipts, and
  the ability to use an account/model they already legitimately have. “Talk with
  Eve” is more approachable than asking them to register for a beta API and
  operate a gateway manually.
- **Differentiation to test:** 13 discoverable language choices, three complete UI
  languages, explicit optional Microsoft Edge authorization, durable conversation
  identity, and a *locally permissioned* tool/continuity layer over provider text.
  The independent Copilot account is **BYO account**; its entitlements, quotas,
  terms and organizational policy are not for Eve to bypass or resell.
- **First audience hypothesis:** multilingual Windows hobbyists, students,
  independent professionals and small teams that value local control. An
  enterprise/government claim is premature without policy/security acceptance
  and a supported provider agreement.
- **Possible revenue shape, not an implementation directive:** keep trust,
  safe baseline and honest language fallbacks visible; investigate paid
  convenience/support, packaged onboarding, durable workflow bundles or
  team-oriented features. Decide pricing and gating **only after user interviews,
  explicit commercial authorization and relevant licensing/privacy review**.
  Do not impose a surprise subscription or charge for an external Microsoft
  entitlement merely because Eve offers a route to it.
- **Test the value proposition with evidence:** compare successful first
  Copilot-only setup, authorized fresh-chat reply, same-thread follow-up,
  tool-receipt rate, recovery from provider refusal and per-language setup
  comprehension. Segment by personal/work route and complete/partial UI locale.
  Track qualitative trust (“I can tell which account answered”) and repeated
  voluntary use before assuming willingness to pay.
- **Keep the marketing claim small:** “Eve can help you work in more languages
  and connect to an independently authorized Copilot account on supported
  Windows x64 builds” is a testable direction. Do **not** say every language is
  complete, enterprise data is available, Microsoft approves a beta client,
  C16 fixes all work-account routes, or remote peers execute one another's tools.

This page and the supporting review remain **local**. A later product/release
decision must explicitly authorize any public copy, marketing experiment that
contacts external users, GitHub push/tag, or monetization change.

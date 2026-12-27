# 10 — Current state and acceptance

Back to [Vault index](README.md) · [C7 source + Computer Use audit](33-2.5.4-c7-teamwork-and-source-audit.md) · [2.5.4 private candidate notes](../release-notes/v2.5.4.md).

**Newest installed candidate (27 December 2026): private 2.5.4 C8.** C8's installer and installed EXE/ASAR match staged hashes, its Companion recovered, and a real Antigravity `gemini-4-neon` worker finished a read-only audit in 234,654 ms. From first confirmed prompt-phase file read to completion, **180.849 seconds** elapsed without the former timeout. The worker's exact provider/model and report were verified. This is **PASS for C8's ACP timeout repair**, **not** full Assisted Teamwork acceptance. The C8 build deliberately skipped full verification because an unrelated unfinished `test/project-sandbox.test.ts:288` test does not typecheck; do not commit or certify that test as passing. Full exact receipts and gaps: [34 — C8 installed dogfood](34-2.5.4-c8-installed-agy-dogfood.md). The C7 matrix below is preserved as historical contrast, not the current install status.

**Current development line:** ParadigmEve / Companion **2.5.4**, bridge protocol **15**, branch `release/2.5.4`. Public **2.5.3** is a distinct shipping baseline, not a reason to downgrade the Eve laptop. The private development line includes the public 2.5.3 ancestor. A source change, CI pass, installer archive, installed hash, actual UI action, provider result and final product acceptance are *different* receipts. Check the exact machine and immutable commit each time.

This is the **current operating manual**. Old pre-2.5.2 candidate stories, abandoned implementation plans and dated checklists have been removed from this page; consult the tagged release notes only when investigating *historical provenance*, not to operate today's app.

## 3. Intent, current source and evidence

The product is a desktop companion with a durable local session, model-facing Core tools, an optional browser bridge, human-approved file/program/desktop powers, independent workers, optional providers and local-first persistence. These have distinct identities and permission fences:

- **Owner:** the exact installed Companion + owning Prime conversation and local session, not a window title, latest tab, blue dot or a replayed message.
- **Authority:** authenticated user input and narrowly scoped, current permissions; an assistant's draft/plan, worker report, provider answer or stale setting is not equivalent to consent.
- **Receipt:** identify the action and what actually happened. An accepted send is not a finished response; a test command's exit is not an independent review; a source test is not an installed-app smoke.
- **Safety:** preserve active Chrome tabs, unsent drafts, Voice, provider/model picker and running workers. Never reload or retarget Prime to perform a smoke test. Never duplicate a send or replay an ambiguous host command.

Entry points: [system map](01-system-map.md), [sessions/outbox](04-sessions-outbox-and-continuation.md), [MCP permissions](03-mcp-connectors-and-tools.md), [workers](05-workers-and-multi-agent.md), [filesystem grants](08-persistence-security-and-filesystem.md), [packaging](09-build-install-update-release.md).

## C7 Windows x64 installed build (27 December 2026)

| Gate | Exact evidence | Status |
| --- | --- | --- |
| Source checkpoint | `release/2.5.4` at `027c7b999249dec4a516fbd247ee8cf5c5f57198`, after published `2.5.3` | **Confirmed source** |
| Build manifest | `C:\Projects\ParadigmEve-installers\2.5.4\c7\COMMIT.txt`; CI verified, package built | **Pass, build** |
| Installer integrity | SHA-256 `FCE21E7768779969A925887D3D7A7925EBA150A963DFF81F49A3EEF038DFFE44` | **Pass, artifact hash** |
| Installed EXE | SHA-256 `4021403CC2859892A82360A73A76BF4D116DBBB394BEEFAEDBD6C9D14B9690D5` | **Matches staged C7** |
| Installed app.asar | SHA-256 `FF5412CD3A09261C1DF1FAE2A86F39E19808810D661F92D2201E6E9BAC9DD35A` | **Matches staged C7** |
| Computer Use | Live Eve window → Settings → Workspace → Agents & automation → search → Back to chat; app remained connected | **Pass, bounded UI smoke** |
| Focused Teamwork source suites | Five Vitest files: `teamwork-role-routing` (32), `teamwork-assisted` (13), `teamwork-status` (6), `renderer-teamwork` (18), `teamwork-desktop-turn` (4) | **73/73 pass** |
| Live read-only worker broker | `agents spawn` → `worker-63` → `ANTIGRAVITY_RPC_TIMEOUT`, no finished worker report | **FAIL; runtime route not qualified** |
| Strict 33-language locale preflight | `node scripts/audit-locales.mjs --strict`: 33 languages, 2,661 keys, 142 FreeFall messages | **PASS source preflight**, not visual QA |
| Real native Teamwork end-to-end | No new admitted task, qualified test/review imports or native final review in this C7 audit | **NOT TESTED** |
| Genuine Gemini/Claude/Codex role execution | No model-verified C7 end-to-end triple-provider workflow in this audit | **NOT TESTED** |
| Windows contained/host denial/approval | No new C7 native denial, changed-file, repair or cancellation acceptance | **NOT TESTED** |
| Echo final-transcript-to-Prime and voice | Source contains human-review receiver; upstream standalone Echo adapter/live approval not established here | **NOT TESTED** |
| Mac/Linux installed builds; 33-language visual QA | Only Windows C7 source/package and narrow live UI observed | **NOT TESTED** |

The manifest's “Not installed” line was written at packaging time; installed hashes and actual UI observations supersede it. The checkout already had **four unrelated dirty changes before this audit**: `src/main/session/local-recovery-packet.ts`, `src/main/session/local-recovery-source.ts`, `src/main/session/store.ts`, and `test/project-sandbox.test.ts`. Preserve them. They are *not* in immutable C7 package evidence.

## New or materially changed since public 2.5.3

1. **Assisted Teamwork**, with one exact chat opt-in beside Prime's microphone and settings gear, authenticated user-turn admission, durable task/project binding, approval/revision fences, frozen role routes, a registered and hashed host test, independent integration/system reviews, bounded repairs, separate independent check of a reported finding and explicit manual adjudication. Source: `src/main/teamwork-desktop-turn.ts`, `src/main/teamwork-service.ts`, `src/main/teamwork-routing.ts`, `src/main/teamwork-review-receipt.ts`, `src/main/mcp/teamwork-status.ts`, [ADR 0015](../adr/0015-exact-prime-draft-and-teamwork-admission.md). New settings save alone is not a new task. **Old Settings Teamwork master is retired.**
2. **Worker routing and report custody.** Ordinary workers report to Prime; task-manager workers may message only their own managed workers, whose reports return to that manager. A worker report or a Prime-supplied Knowledge quote does not create a native Teamwork test/review receipt. Source: `src/main/agents.ts`, `src/main/agent-handoff.ts`. See [05](05-workers-and-multi-agent.md).
3. **Project-scoped provider Fix and reviewed sandbox changes.** Durable per-project/per-provider human grants, baseline/identity rechecks, a bounded verified diff preview, optional separately authorized provider review and human approval; no blanket CLI filesystem editing. Source: `src/main/codex/provider-fix-grants.ts`, `src/main/codex/provider-fix-envelope.ts`, `src/main/codex/project-change-preview.ts`, `src/main/codex/project-agent-review-flow.ts`.
4. **Capped-chat recovery previews.** Local, redacted, bounded, provenance-checked historical evidence; an outbox state is never a Send replay order, and local history does not prove a provider account. Source: `src/main/session/local-recovery-packet.ts` and `src/main/session/local-recovery-source.ts`. Some source files are being actively edited, so this is not a claim that their dirty contents shipped in C7.
5. **Local morning brief.** Summarizes evidence-backed Schedule/Plans/session progress in a bounded local history; a UI badge does not prove task completion. Source: `src/main/morning-brief.ts`, `src/shared/morning-brief.ts`, `src/renderer/morning-brief.ts`.
6. **Echo and provider custody.** Locally prepared, stable-ID final transcript *drafts* require review before a Prime Send; standalone Echo C32 remains independently pinned. Gemini authorization generation, local model response completeness and image-context accounting received private guards. Source: `src/main/echo-prime-handoff.ts`, `src/main/gemini-authorization.ts`, `src/main/llamacpp-client.ts`, `src/main/ollama-agent-runtime.ts`.
7. **Localization.** Source changes to the 32 translated catalogs plus English controls include Teamwork, provider review and voice/cancellation messages. Automated catalog coverage does not demonstrate a visual 33-language installed-app pass.

See [33 — C7 audit](33-2.5.4-c7-teamwork-and-source-audit.md) for precise file paths, line spans, observed UI and failure boundaries.

## Workers and Teamwork: current acceptance rules

- Workers enabled and consent in one exact Prime chat are prerequisites. A normal worker `agents spawn` smoke tests the worker broker, not the native Task→Builder→Test→Independent Review→Final System Review chain.
- Read `agents status` in the exact owner conversation before every native Teamwork step. Its `next_action`, workflow ID/revision, frozen task and role receipts govern what happens next. Do not revive the historical C4 workflow as C7 acceptance.
- Use only an authenticated, original user task. A recovered tab, search, accepted draft without Send, queued worker report or checkbox flip is not task admission. Duplicate sends must not be manufactured.
- Register actual ordered project files and test mode; run the exact registered contained script or host command once, with normal operating-system approvals, then verify the receipt. No host test or output claims coverage of undeclared dependencies.
- For independent review, verify specific provider run/model/exit, bounded full candidate and scope digests, task/test identity, requested-versus-reported reasoning evidence and reviewer independence. No free-text “PASS”, ACP finish or external model screenshot is a qualified import.
- Require an independent check or explicit human adjudication of disputed REPAIR findings. A repair that drops previously declared inputs or replaces the test requires a **new owner-authorized workflow**, not a silent trim.
- Changes to permissions, role runtime, consent generation or ownership revoke execution rights; restoring a toggle must not resurrect old permission. Unknown/still-running processes are not safe-to-retry.
- **Do not** change the user's configured models, billing route, CLI login, browser tab or developer install to make a smoke test appear successful.

## Package, release and update gates

1. Inventory all worktrees, staged/untracked/dirty edits and other agents' changes before a release. Freeze a clean exact commit and matching app/Companion versions, protocol and pinned native payloads. Do not overwrite another worker's work or use a dirty developer build as published provenance.
2. Run current source/locale/security/release-contract verification. Build the target packages from that commit; record installer hashes. A green CI job is not installed-app acceptance.
3. Independently install a candidate through the authorized self-reinstall controller; protect Prime Chrome tabs and recover the same Companion identity. Check installed EXE and `app.asar` against staged bytes, then dogfood native approvals, file/desktop permissions, FreeFall, Parakeet, Echo safety, restart/Compact & Resume and user-facing language states relevant to the release.
4. Use platform-specific host verification for macOS Intel/Apple Silicon, Linux x64/arm64 and Windows targets. Publishing configuration supports selecting platforms and adding missing artifacts later; never silently promise a Mac download or imply Mac support from a Windows check.
5. Tag, push, publish and promote **only after explicit release authorization and the exact gates pass**. Preserve separate public 2.5.3 and private 2.5.4 tracks. The current Eve laptop remains on private 2.5.4 unless specifically authorized to install another candidate.

See [09 — Build/install/release](09-build-install-update-release.md) and [release notes](../release-notes/v2.5.4.md). The user already assigned public 2.5.3 release coordination to Claude; this documentation task does not publish or reinstall anything.

## 21. Known implementation gaps — not intended behavior

- No C7 native Teamwork final PASS or authenticated multi-provider completion was established by this documentation and bounded GUI session; manual/CLI review credentials must not be invented.
- The C7 read-only worker-broker smoke actually **failed** with `ANTIGRAVITY_RPC_TIMEOUT`. The current broker has no active native C7 workflow; an older C4 attempt remains only in historical status (revision 5, blocked). No provider/model/backend setting was changed to conceal that failure.
- A **post-C7, uninstalled source fix** removes the active Gemini ACP `session/prompt` 180-second cutoff, which had continued running during approved file reads. Startup RPCs, manual stop, permissions and process cleanup remain guarded. This does **not** retroactively pass C7 or authorize an installer. See [the audit's post-C7 repair](33-2.5.4-c7-teamwork-and-source-audit.md#post-c7-source-repair-preserve-active-acp-progress).
- Settings search for “Teamwork” returns no entry; the old settings master was deliberately retired. Prime chat composer opt-in itself still needs its own visual/action gate.
- The standalone Echo executable's final-transcript handoff adapter, full end-to-end approval and speech behavior are separate from an implemented host-side receiver.
- UI strings in the locale catalogs do not prove good visual layout, accessibility, or accurate translations in all 33 languages.
- Capped-chat recovery and project Fix changes may be actively in progress in the dirty tree; source and current installed evidence cannot be interchanged.
- A restart, installer, archived worker result or broker's `historical_workflow` object must never be treated as an active execution permission.

**Source priority:** exact current code and installed receipts → current Vault contracts → current release candidate notes. Older release notes may establish dated history only; this live operating page intentionally contains **no pre-2.5.2 execution instructions**.

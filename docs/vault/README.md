# ParadigmEve engineering vault

> Not in an engineering mood? Start with the local [Eve HTML tour](../readme/index.html):
> human problems first, tiny interactive demos, technical details only when you ask for them.

> **Current development source/manual line:** `release/2.5.4`, app/Chromium Companion 2.5.4, bridge protocol 15. The **installed private C8** passed a genuine 234.7-second Antigravity worker dogfood; begin with the [C8 acceptance report](34-2.5.4-c8-installed-agy-dogfood.md), [current acceptance](10-current-state-and-acceptance.md), and [2.5.4 candidate notes](../release-notes/v2.5.4.md). The [C7 audit](33-2.5.4-c7-teamwork-and-source-audit.md) preserves the failure and source-change baseline.
> **Bridge protocol:** 15
> **Evidence boundary:** Source tests, source+patch manifests, built packages, installed bytes and real provider replies are different receipts. Historical 2.4.7, 2.4.8 and 2.5.1 acceptance results are not proof of the current 2.5.4 candidate. No source branch or private numbered candidate is a public release; only actual [GitHub Releases](https://github.com/absol89/ParadigmEve/releases) assets are public downloads. Do not claim live Echo runs, live Google image/video generation, full Mac/Linux acceptance or cross-provider tool parity without their own receipts.

This folder is the fast, linked operational manual for how the current ParadigmEve source fits together. It is
the current manual, not a changelog or nomenclature history. Rewrite it when the product changes so
the Vault always teaches the behavior, names and operating model that are true now.

The [2.5.4 candidate notes](../release-notes/v2.5.4.md),
[current state and acceptance](10-current-state-and-acceptance.md), and
[C8 installed-worker acceptance](34-2.5.4-c8-installed-agy-dogfood.md)
describe this development line. Historical release notes outside the Vault
are provenance records, **not** current operating instructions. Verify the
exact installed candidate before attributing source changes to the live app.
The current pre-Send pickup timeout recovery is
**Force Send only when the original user outbox row is provably untouched**;
an ambiguous browser claim offers manual composer restoration instead.
Neither path permits automatic duplicate Send. Startup full archive indexing
and Prime page-evidence/Request Trail attribution remain open reliability work.

Current source/tests and first-hand runtime evidence remain authoritative for what exists today; the
Vault is the canonical human-readable operational manual and holds the implementation contracts; the short
[`AGENTS.md`](../../AGENTS.md) is only the agent/developer bootstrap that routes here. These notes explain **who owns what, how data moves, where
state lives, and what to check when something breaks**. See [Self-reliant AI and the manual](12-self-reliant-ai-and-the-manual.md).

## Current ownership boundaries

- **Plans versus Eve activity:** `src/main/plans.ts` projects Plans from an ordinary/main Prime conversation into **Plans**, even when Eve authored them. A Plan whose source traces to a **worker/helper** session (including Compact & Resume ancestry) appears under **Eve activity**. Both show Live and Done, and checklist completion is distinct from archiving. A worker reporting or handing off to Prime is lifecycle evidence, not a Plan step. See [Pins, Threads, Quilts and Plans](06-pins-quilts-and-plans.md) and [Workers](05-workers-and-multi-agent.md).
- **Heartbeat:** the 22-minute semantic review is assigned to an app-owned, **read/review-only worker**. It checks locally recorded session requests and at most four Live Plans per review batch, follows exact provenance, and acknowledges reviewed Plans using the current key/revisions. It must **not** inspect ChatGPT browser history, execute user tasks, change other Plans, delegate, or treat browser delivery as semantic completion. Prime owns execution and receives findings; missing identity, stale review keys, and foreign worker lineage fail closed. See [heartbeat implementation](../chat-review-heartbeat-implementation.md).
- **Transcription and speakers:** `Settings → Transcription` offers CPU/local speech recognition, Vulkan GPU only after a usable engine/device compute probe, and explicitly selected Groq or OpenAI cloud ASR. Diarization runs locally, including after cloud speech recognition; cloud ASR uploads audio. Local-first capture can preserve microphone and system audio separately. First use can download verified models and tools. A tagged source with GPU support does **not** imply every packaged build includes the Vulkan engine; default/CI packaging can be CPU-only. Read [Dynamic Skills and local transcription](17-dynamic-skills-and-local-transcription.md).
- **File broker:** Core's `file_action` can inspect/read approved local DOCX/XLSX/PDF/PPTX files and discover provider offers without opening a file. `file_edit` handles consented provider installs and copy-based edits/open-visible workflows. **WordCraft** (`artcraft.wordcraft`) and **GridCraft** (`artcraft.gridcraft`) are separately installed, in-development providers; real format-fidelity risks and native approval matter. A ChatGPT Library URL is not an approved local file. Automatic fresh-chat broker guidance predates the installed Windows self-test build; its presence does not prove that a given provider is installed or an edit succeeded. Read [MCP and file broker](03-mcp-connectors-and-tools.md).
- **Private Knowledge:** `/knowledge` is a persistent user-owned AppData folder distinct from the engineering Vault and the Git checkout. The Core `knowledge` tool can locate collections or copy approved source folders into source-named collections such as `/knowledge/RoboNuggets/`. For LLM-readable wiki imports, create an index, a source manifest and page-cited Markdown companions; raw PDF imports do not automatically extract text or create embeddings. See [Knowledge import and filesystem boundary](08-persistence-security-and-filesystem.md#private-knowledge-distinct-from-the-vault).

## Start here

1. Read [System map](01-system-map.md) for the whole architecture in one pass.
2. Read [Current state and acceptance](10-current-state-and-acceptance.md) before changing anything.
3. Open the subsystem page for the work you are about to touch.
4. Read the page's implementation contracts and the corresponding source file before editing.
5. Preserve the central rule: **repair the earliest wrong identity / ownership / durability boundary instead of adding a second authority.**

## Vault map

| Note | What it answers |
| --- | --- |
| [01 — System map](01-system-map.md) | What are the major processes and how do they communicate? |
| [02 — Runtime, browser and recovery](02-runtime-browser-recovery.md) | How does Eve start, pair with Chrome, recover tabs, and survive restart/update? |
| [03 — MCP, connectors and tools](03-mcp-connectors-and-tools.md) | How does ChatGPT discover tools, what is Core vs Plugins, and where is tool authority checked? |
| [04 — Sessions, outbox and Compact & Resume](04-sessions-outbox-and-continuation.md) | What is the durable session, how are messages/inputs recorded, and how does chat A become chat B? |
| [05 — Workers and multi-agent](05-workers-and-multi-agent.md) | How does the configured agent use her worker garden, sleeping reuse, durable messaging and revival? See also the [native-subagent eight-lane evidence and experimental mode decision](../native-subagents-evidence-2026-10-26.md). |
| [06 — Pins, Threads, Quilts and Plans](06-pins-quilts-and-plans.md) | What is the knowledge/work model and what are its persistence rules? |
| [07 — Plugins and connector refresh](07-plugins-and-connector-refresh.md) | How do external MCP integrations run and how does ChatGPT schema refresh stay safe? |
| [08 — Persistence, security and filesystem](08-persistence-security-and-filesystem.md) | Where does state live, how does the durable chat archive work, what is encrypted, and how are filesystem/tool boundaries enforced? |
| [09 — Build, install, update and release](09-build-install-update-release.md) | How does a source tree become a package and how is a private build applied? |
| [10 — Current state and acceptance](10-current-state-and-acceptance.md) | What must be verified before treating tagged source, a candidate or published package as accepted? Recheck dated statements against source and live evidence. |
| [11 — Debugging playbooks](11-debugging-playbooks.md) | What evidence should be collected first for the recurring hard failure classes? |
| [12 — Self-reliant AI and the manual](12-self-reliant-ai-and-the-manual.md) | How should Eve use the manual and current evidence without exposing internal documentation mechanics unless they help? |
| [13 — Schedule workspace and Eve routines](13-schedules-and-routines.md) | How do Schedule, `#schedule`, `#myweek`, `#routines`, `%schedule`, `%evecron` and evidence-backed Started/Done fit together? |
| [14 — Coding skills](14-coding-skills.md) | Which checklist should Eve open for a code review, a bug, a refactor, security, performance, a dependency upgrade, docs, accessibility or SQL? |
| [15 — Desktop pets and Eve avatars](15-desktop-pets-and-avatars.md) | How does Eve make a desktop pet or a human avatar of herself that the user can import on the Pets page? |
| [16 — Languages, localization and aliases](16-languages-localization-and-aliases.md) | How do the 33 selectable app languages, translation catalogs, setup guide and localized `%`/`#` names work, and what still needs visual/native-speaker verification? |
| [17 — Dynamic Skills and local transcription](17-dynamic-skills-and-local-transcription.md) | How are reusable Skills selected, and how do local CPU/GPU or cloud speech recognition, microphone/system capture and local diarization work? |
| [18 — Worker tool authority and provenance](18-worker-tool-authority-and-provenance.md) | How will durable Eve-local grants, independent worker tools, exact chat attribution and approval-block recovery be implemented and tested? This is an implementation spec, not an installed feature. |
| [22 — Native Desktop control](22-native-desktop-control.md) | How do Windows and macOS desktop tools observe and act on native apps, and what keeps that control safe? |
| [23 — `%eveal`: the EVE-Al Quick reveal](23-eveal-quick-reveal.md) | How does `%eveal` run a short offline agent check from the read-only `/paradigmeve-eveal` suite, and why do its answer keys never ship? |
| [24 — Copilot and LAN twinning](24-copilot-and-lan-twinning.md) | How do `%copilot`, its guarded Eve Core tool requests, account routes and exact upstream conversation binding work? How is `%twinning` with authenticated Eve/Eva LAN peers distinct from a Microsoft provider second opinion? Includes source/installed evidence and historical C7 acceptance. |
| [26 — Gemini API workers through Antigravity ACP](26-gemini-antigravity-acp-workers.md) | How do users set up a Google Cloud Gemini API key, Paid Tier, the official Windows agy.exe, experimental worker settings and a live smoke test? What are the security, cost, model-selection and failure boundaries? |
| [27 — Claude Code and Codex CLI](27-claude-and-codex-cli.md) | How do Eve's installed coding CLIs launch, authenticate separately from desktop apps, respect model/thread identity and provide verified read-only review routes for `%claude`, `%codex` and `%twinning`? |
| [28 — Gemini and local-model onboarding](28-gemini-and-local-model-onboarding.md) | How do generation-nine `%gemini` and `%local` Threads guide secure Gemini/Nano Banana setup, cross-platform hardware assessment, verified Hugging Face quants, and consented local/private endpoints without claiming unsupported integrations? |
| [30 — Provider-neutral video via AndrewFrames](30-provider-neutral-video-andrewframes.md) | How can direct-tool models create and preview local motion graphics and conditionally render graphics-only MP4, and what are the licensing/dependency constraints? |
| [31 — #videos and video creation pathways](31-video-creation-pathways.md) | How do ChatGPT, connected plugins, HeyGen, Runway, CapCut, Claude, FFmpeg, Nano Banana images and locally built AndrewFrames fit together without false provider or licensing claims? |
| [32 — Freefall external voice setup](32-freefall-external-voice-setup.md) | How does the optional Windows/Linux voice-control test download the latest independent Freefall package and a licensed, pinned Parakeet v3 model without installing or running it from Eve? |
| [33 — Installed C7 Teamwork and source delta](33-2.5.4-c7-teamwork-and-source-audit.md) | What changed since public 2.5.3, what did native C7 Computer Use and tests actually verify, and which user/provider gates are still open? |
| [34 — Installed C8 Antigravity dogfood](34-2.5.4-c8-installed-agy-dogfood.md) | What exactly shipped in installed private C8, how did the real Gemini Neon worker survive the old timeout, and what remains unverified? |
| [Full feature maturity and copy-best-bits audit spec](../best-bits-audit-spec.md) | How do four concurrent read-only auditors compare every CoS/Eve feature without orphaning Plans, Schedule, the archive, the file broker or localized onboarding? |
| [26 October 2026 comparison ledger and phased plan](../best-bits-audit-ledger-2026-10-26.md) | Which source-backed features are stronger in CoS or Eve, what is worth adapting, and what remains unverified before any implementation? |
| [Native ChatGPT subagents: supported boundary and Eve design](../native-chatgpt-subagents-design-2026-10-26.md) | What can Eve genuinely control in hosted Work subagents, what remains Prime-mediated, and what prevents an unsafe c17-derived install? |
| [Release-visual design and evaluation](release-visual-design.md) | How can Eve or any connected model make an accessible, actionable release explainer rather than an overloaded infographic, and evaluate candidates without inventing a feature? |
| [Glossary](glossary.md) | Exact meanings of session, conversation, turn, worker, Thread, Quilt, Plan, repair, etc. |

## Former AGENTS.md sections

The single-file `AGENTS.md` map was split into these pages with its section numbers kept, so a
reference such as “§14” in a page, task note or commit still points somewhere:

| § | Section | Page |
| --- | --- | --- |
| 1–2 | Product purpose, vocabulary, invariants; runtime model and identities | [01](01-system-map.md) |
| 3, 21 | Intent, evidence and checked baseline; known implementation gaps | [10](10-current-state-and-acceptance.md) |
| 4, 8, 9 | Ownership map; filesystem permissions; projects and project instructions | [08](08-persistence-security-and-filesystem.md) |
| 5, 13, 14 | Startup and shutdown; extension, models and browser; bridge and recovery | [02](02-runtime-browser-recovery.md) |
| 6, 10 | MCP surfaces and code mode; files, terminal, patches and images | [03](03-mcp-connectors-and-tools.md) |
| 7 | One tool call: identity, execution and delivery | [18](18-worker-tool-authority-and-provenance.md) |
| 11, 12, 15 | Input queue, attachments and Astra finish; recording and usage; Compact & Resume | [04](04-sessions-outbox-and-continuation.md) |
| 11 (generated workflow) | Generated workflow vs the agent's displayed plan | [06](06-pins-quilts-and-plans.md) |
| 16 | Multiple prime families and reusable workers | [05](05-workers-and-multi-agent.md) |
| 17 | Goal and Loop | [13](13-schedules-and-routines.md) |
| 18 | Renderer and IPC → [01](01-system-map.md); plugins, file broker, connections → [07](07-plugins-and-connector-refresh.md); Native Desktop → [22](22-native-desktop-control.md) | |
| 19 | Debugging, tests and working here | [11](11-debugging-playbooks.md) |
| 20 | Build, installation, updater and release | [09](09-build-install-update-release.md) |
| 22 | Completion and maintenance | root [`AGENTS.md`](../../AGENTS.md) |

## Existing deep references

Do not duplicate these when they already answer the narrow question well:

- [`docs/tool-surface.md`](../tool-surface.md) — model-facing tool surface and permission behavior.
- [`docs/plugins.md`](../plugins.md) — external MCP plugin usage and lifecycle.
- [`docs/chat-review-heartbeat-implementation.md`](../chat-review-heartbeat-implementation.md) — 22-minute semantic review owner.
- [`docs/quilt-discovery-tutorials.md`](../quilt-discovery-tutorials.md) — product acceptance shape for the first Thread/Quilt experiences.
- [`docs/product/feature-spec-template.md`](../product/feature-spec-template.md) — generic template-project authority, retention, provenance and external-context questions.
- [`docs/product/expenses.md`](../product/expenses.md) — Expenses local self-testing contract for recurring intake, canonical structured data and optional raw evidence.
- [`docs/release-notes/v2.5.3.md`](../release-notes/v2.5.3.md) — the public baseline inherited by the current private development line.
- [`docs/release-notes/v2.5.4.md`](../release-notes/v2.5.4.md) — current private development scope and acceptance boundaries.
- [`docs/product/README.md`](../product/README.md) — product direction and human goals.

## Reading convention

Each subsystem note uses three labels:

- **Authority** — the module/data that is allowed to decide the fact.
- **Projection** — UI/cache/transport state derived from that authority.
- **Fail closed** — what happens when exact identity or durable evidence is missing.

That vocabulary matters because most hard ParadigmEve bugs come from a projection being mistaken for authority: a visible tab used as ownership, a browser ACK used as semantic completion, imported Plan state used as newer Plan truth, or a connector presentation label used as proof of the current schema.

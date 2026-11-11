<p align="center">
  <img src="https://github.com/user-attachments/assets/257a650d-d31c-42dd-80e4-2a622e518970" width="960" alt="Eve and her helpers working together" />
</p>

<h1 align="center">ParadigmEve</h1>

<p align="center"><strong>Make AI useful for work beyond a single chat.</strong><br />
Eve connects supported ChatGPT conversations to real files, local tools, durable Plans and ongoing work on your computer. You can also choose an independent local Microsoft Copilot gateway for text conversations—with different capabilities and authorization.</p>

<p align="center">
  <a href="https://github.com/absol89/ParadigmEve/releases"><strong>Downloads</strong></a>
  &nbsp;·&nbsp;
  <a href="docs/release-notes/v2.4.7.md">2.4.7 development notes</a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a>
  &nbsp;·&nbsp;
  <a href="docs/setup.md">Setup guide</a>
</p>

> **Open-source beta.** Download only packages actually listed on [GitHub Releases](https://github.com/absol89/ParadigmEve/releases). Source branches, Git tags, installed test builds, and published installers are not interchangeable. Packages may be unsigned.

## Why Eve instead of only chatgpt.com?

ChatGPT already offers memory, projects, apps, and other useful features. ParadigmEve adds **a desktop execution and continuity layer** for people whose work lives outside the conversation.

| Your work | What Eve adds |
| --- | --- |
| Editing a real project | Permission-scoped local files, patches, commands, builds, and test results in the same workflow. |
| Working past one chat | Durable local sessions and Plans, reusable helper chats, recovery after restart, and **Compact & Resume** handoffs. |
| Repeating work | Locally backed schedules, routines, saved context, and reviewable progress instead of relying on a chat reply as proof. |
| Doing work on your own hardware | Local file operations, tests, and supported audio processing can run on your computer rather than invoking a separately billed cloud model for every operation. |
| Using desktop software | Optional, separately permissioned screen, control, and clipboard tools, plus a broker for inspecting office formats and discovering available editors. |

**What “unmetered local work” means:** reading files, running a local test, or doing local processing does not *itself* consume a separately metered OpenAI API inference call. Asking ChatGPT to plan, invoke tools, analyze results, or continue a conversation **still uses your actual ChatGPT account access and limits**. API-based services may charge separately, and local models consume your own hardware resources. Eve does not unlock unlimited ChatGPT messages, reasoning, context windows, models, or rate-limit exemptions.

### Does it feel more reliable?

In our hands-on use, **GPT-5.6 Sol Medium and GPT-6 High workflows have seemed more reliable through Eve than the basic ChatGPT Plus browser experience**. This is a subjective, end-to-end observation, **not** a controlled model benchmark. The likely advantage is Eve's recoverable work state, exact tool evidence, Plans, workers, and handoffs—not a claim that Eve makes the underlying models smarter or increases their quotas. Available models and reasoning levels remain controlled by your ChatGPT account and your own model-picker choice.

## What can you do with it?

- **Finish software and file work:** inspect and edit approved project files, run terminal commands and tests, coordinate steps through Plans, and audit the actual results.
- **Keep complicated tasks moving:** delegate separate pieces to reusable helper chats, preserve the main Eve conversation as coordinator, and pick up after a restart or a long-chat handoff.
- **Choose how helpers work:** **ChatGPT workers** keep individually reviewable helper chats; **Native subagents** work inside an active ChatGPT Work conversation and return to its parent without a separate Eve worker chat; **OpenRouter** and **Ollama** use an explicitly configured provider/model. Native subagents have not yet been proven as an unattended Eve worker/heartbeat executor, so Eve must hold such work for a verified parent instead of silently switching modes or claiming it finished.
- **Choose Microsoft Copilot separately:** Windows x64 development builds offer an optional CopilotEve gateway. Eve starts it on demand; the human signs in through its **private Microsoft Edge profile**. A normal `copilot.com` login is not gateway authorization. The picker offers **Copilot - Auto / Quick / Think**. Copilot can request permitted Eve Core tools through a bounded protocol; exact tool access depends on Eve permissions and the signed-in Microsoft account, and the historical C11 six-`read` experiment did not complete `%eveal`. Later candidates durably bind one Eve conversation to its Microsoft conversation ID. In the installed **C24** personal-account test, a previously blocked follow-up completed inside the original Microsoft chat without replacing its account binding. A natural token refresh, Eve restart, different-account refusal and organizational route remain separate acceptance gates.
- **Notice when ChatGPT itself needs you:** the Companion can detect a current-turn tool approval card even when ChatGPT has collapsed it under **Previous activity**, record the wait, and surface a native notification. Eve does not click or auto-approve the provider card, and disappearance alone is not proof of approval.
- **Remember useful context on purpose:** save Pins in Threads, create reusable prompts in the `%instructions` category (invoke an individual one by its exact `%name`), group Threads into Quilts (`#name`), and review locally recorded conversation evidence.
- **Run local and scheduled workflows:** set up routines, use a bounded read-only heartbeat to review recorded requests and Plans, and optionally enable Goal/Loop continuation. The heartbeat reviews; it does **not** autonomously execute discoveries.
- **Transcribe and work with documents:** supported Windows x64 builds can use local Whisper transcription and speaker diarization, with optional explicitly selected cloud speech recognition. DOCX, XLSX, PDF, and PPTX inspection uses the built-in file broker; editing depends on an available provider and consent. WordCraft and GridCraft are separate developing apps, not bundled full-fidelity editors.
- **Help across desktop apps:** explicitly enable Computer use for screen inspection, mouse/keyboard interaction, or clipboard access when needed.

None of these capabilities require you to enable *every* permission.

## Get started

1. Choose an available package on [GitHub Releases](https://github.com/absol89/ParadigmEve/releases) and open ParadigmEve.
2. In **Settings → Workspace → Folders → Add**, approve a folder for Eve to work in; review **Permissions**, especially **Run commands**.
3. In **Settings → Setup**, choose the provider you intend to use. **ChatGPT:** configure its connection and pair the Companion. **Copilot (Windows development builds):** choose **Use Microsoft Copilot in Edge**, complete the human-owned sign-in in the gateway's separate Edge profile and wait for verified gateway authentication; no ChatGPT connection is required for Copilot-only text chat.
4. For **ChatGPT tool calling**, at [chatgpt.com/plugins](https://chatgpt.com/plugins), choose **Add → Add custom MCP server** and connect Eve; review its ChatGPT action permissions. Your account must support custom MCP apps. Copilot's separate Eve Core tool path uses its own gateway, not this ChatGPT connection.
5. Give Eve a concrete job within your chosen provider's capabilities. Select your preferred model explicitly; Eve must not silently switch it.

See the [setup reference](docs/setup.md) for detailed connection and platform instructions, or [2.4.7 notes](docs/release-notes/v2.4.7.md) for the current development source and acceptance limitations.

## Privacy, permissions, and limits

**Local chat recording is on by default** to support continuity, review, and auditability. You can turn it off in **Workspace → Permissions** or beside **Rebuild archive** and **Open Archive Browser**; Setup and Settings also point to this control. With recording off, Eve stops storing **new** local session messages and tool history, and recording-dependent features such as Goal/Loop are unavailable. It **does not erase** earlier sessions, archive copies, Pins, Plans, app logs, separate outputs, or ChatGPT's own history. Local storage is not a blanket privacy guarantee; review what you save. [Archive and retention details](docs/vault/08-persistence-security-and-filesystem.md).

Files require approved folders, and Computer use is opt-in. **Run commands is enabled by default** but executes under your operating-system user account, **not** inside a sandbox restricted to approved folders. Disable it in Workspace permissions until needed if you want a narrower starting point. Protect important files with backups and read tool receipts instead of trusting an assistant's assertion alone. [Security details](SECURITY.md).

The **ChatGPT Companion workflow** requires an eligible ChatGPT account and a supported Chrome/Chromium, Edge, or Brave browser. Optional **Copilot text conversations with guarded Eve Core tool requests** use separate Microsoft account authorization through the Windows CopilotEve gateway, not ChatGPT's connector. Supported desktop targets include Windows 10/11, macOS 13+, and current Linux; Windows x64 has the most live installed test coverage. Copilot packaging, platform support, GPU availability, editing tools, and account features vary.

## Release status

**2.4.7 local development (November 9, 2026):** the `release/2.4.7` line builds on 2.4.6 with partial multilingual UI expansion, Goal/Loop and plugin-refresh hardening, accessible Thread controls, and an optional Windows CopilotEve provider with guarded Eve Core tool requests. The locally installed **C24** gateway matched its packaged hash, and a new personal-account follow-up completed in the original Microsoft conversation after a C23 false account-mismatch refusal. The durable account owner and Microsoft UUID were retained; this is a **first live continuity acceptance**, not proof of a later token refresh, restart, different-account refusal, complete `%eveal` run or organizational tool capability. Generic Microsoft browser chat titles derived from Eve's opening protocol prompt remain a usability limitation; match exact conversation identities rather than titles. The ten new language catalogs remain partial and fall back to English; guided setup is localized in English, Swedish and Spanish. See [2.4.7 development notes](docs/release-notes/v2.4.7.md) and the [Copilot acceptance guide](docs/vault/24-copilot-and-lan-twinning.md) for precise boundaries. Public 2.4.6 remains the preceding release until separately approved for publication.

## Build and contribute

Start with [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md), and the [engineering vault](docs/vault/README.md).

```sh
npm ci
npm run dev
npm run verify
```

ParadigmEve builds on the open-source [Chat-on-Steroids](https://github.com/totec448-spec/chat-on-steroids) project. Thanks to the contributors and testers who uncover difficult continuity and recovery cases.

**[Downloads](https://github.com/absol89/ParadigmEve/releases)** · **[Changelog](CHANGELOG.md)** · **[Security](SECURITY.md)** · **[MIT License](LICENSE)**

<p align="center"><sub>ParadigmEve is not affiliated with or endorsed by OpenAI. ChatGPT and Codex are OpenAI trademarks.</sub></p>

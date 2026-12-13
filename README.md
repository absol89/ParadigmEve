<p align="center">
  <img src="https://github.com/user-attachments/assets/257a650d-d31c-42dd-80e4-2a622e518970" width="960" alt="Eve and her helpers working together" />
</p>

<h1 align="center">ParadigmEve</h1>

<p align="center"><strong>Make AI useful for work beyond a single chat.</strong><br />
Eve connects AI conversations to approved local files, tools, durable Plans and ongoing work on your computer. Choose supported ChatGPT workflows, a separately authorized Microsoft Copilot gateway, or Google Gemini via the official Antigravity ACP CLI, subject to provider and platform capabilities.</p>

<p align="center">
  <a href="https://github.com/absol89/ParadigmEve/releases"><strong>Downloads</strong></a>
  &nbsp;·&nbsp;
  <a href="docs/release-notes/v2.5.0.md">2.5.0 release notes</a>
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

### Eve's names, in everyday language

Eve uses short feature names in the app, but each one solves a familiar problem: saving information, organizing context, tracking tasks, or continuing an AI conversation without losing the work around it.

| Eve feature | What it means in practice |
| --- | --- |
| **Pins** | Bookmarks for useful prompts, AI answers, Plans, and local tool results, saved with their source instead of buried in chat history. |
| **Threads** | Topic-based collections of Pins and reusable context, like folders for a project or a set of instructions. |
| **Quilts** | A named layer *above Threads*: thematic groups of related Threads that connect separate areas of your saved knowledge. The name **Quilts** is intentional. |
| **Plans** | Persistent task checklists for AI-assisted work, with status you can revisit outside the original conversation. |
| **Archive** | A local browser for reviewing saved conversations, messages, and tool evidence; recording and retention remain under your control. |
| **Compact & Resume** | A long-chat handoff that links a fresh ChatGPT conversation to the existing durable work session rather than treating it as unrelated work. |
| **Workers** | Delegated AI helper chats or separately configured model runtimes that take bounded tasks and report results to the coordinating conversation. |
| **Schedule** | Local reminders and routines for recurring work, with recorded outcomes and missed-run handling. |

These are existing product concepts, not promises of universal search, automatic decision extraction, selective file rollback, or other proposed 2.5.0 features. See [Pins, Threads, Quilts and Plans](docs/vault/06-pins-quilts-and-plans.md) for the precise current behavior.

### Does it feel more reliable?

In our hands-on use, **GPT-5.6 Sol Medium and GPT-6 High workflows have seemed more reliable through Eve than the basic ChatGPT Plus browser experience**. This is a subjective, end-to-end observation, **not** a controlled model benchmark. The likely advantage is Eve's recoverable work state, exact tool evidence, Plans, workers, and handoffs—not a claim that Eve makes the underlying models smarter or increases their quotas. Available models and reasoning levels remain controlled by your ChatGPT account and your own model-picker choice.

## What can you do with it?

- **Finish software and file work:** inspect and edit approved project files, run terminal commands and tests, coordinate steps through Plans, and audit the actual results.
- **Keep complicated tasks moving:** delegate separate pieces to reusable helper chats, preserve the main Eve conversation as coordinator, and pick up after a restart or a long-chat handoff.
- **Choose how helpers work:** **ChatGPT workers** keep separately reviewable chats; **Native subagents** belong to an active ChatGPT Work parent. **OpenRouter**, **Ollama**, local **llama.cpp**, and experimental **Google Antigravity ACP** workers use explicitly configured runtimes and permissions. Task-scoped managers coordinate their own workers and return one report. Available workers depend on the chosen account and platform; unattended Native subagent execution is not generally accepted.
- **Use an Ollama server across your tailnet:** Connect Eve's **Ollama endpoint** setting to a self-hosted server, discover the models it actually advertises, and choose one in the normal chat picker. Remote self-hosted inference is labeled separately from local Ollama and Ollama Cloud; changing servers requires fresh model selection and, where needed, conversation-history consent. This setting is different from the custom primary/fallback models for Goal/Loop.
- **Use Microsoft Copilot separately:** Private Windows x64 development builds offer a CopilotEve gateway with its own **Microsoft Edge authorization profile**, Copilot Auto / Quick / Think choices, guarded Eve Core tool requests, and exact account/conversation continuity. Ordinary browser sign-in is not gateway authorization. Personal and work/school Microsoft accounts have different policies: classified work accounts may delegate only to locally configured Ollama or llama.cpp workers while the chat stays in Copilot (moved to another provider, it regains every worker), and unclassified accounts cannot delegate. The tested personal-account follow-up does not prove complete organizational support or every renewal scenario.
- **Try Gemini through Google's official CLI:** The private 2.4.8 line adds **Google Antigravity `agy` ACP**, configured separately from ChatGPT and Copilot. Interactive Gemini chat offers a user-chosen Google OAuth sign-in or Gemini API key, advertised model choices and verified thinking effort. Delegated Gemini coding workers instead require their **own Gemini API key**; these API calls may incur Google Cloud charges, separate from consumer subscriptions. Project editing requires approved folders and explicit permissions. Windows Gemini shell commands remain blocked without proven OS containment; Gemini OAuth and coding paths still need broader installed acceptance.
- **Notice when ChatGPT itself needs you:** the Companion can detect a current-turn tool approval card even when ChatGPT has collapsed it under **Previous activity**, record the wait, and surface a native notification. Eve does not click or auto-approve the provider card, and disappearance alone is not proof of approval.
- **Remember useful context on purpose:** save Pins in Threads, create reusable prompts in the `%instructions` category (invoke an individual one by its exact `%name`), group Threads into Quilts (`#name`), and review locally recorded conversation evidence.
- **Run local and scheduled workflows:** set up routines, use a bounded read-only heartbeat to review recorded requests and Plans, and optionally enable Goal/Loop continuation. Routines run once or weekly at any minute; one that could not start within 15 minutes (for example while the PC slept) is recorded as missed, never run late. Repeats every N minutes or seconds are not supported yet. The heartbeat reviews; it does **not** autonomously execute discoveries.
- **Speak to the model already selected in Eve chat:** The composer microphone supports click-to-toggle and hold-to-talk. Local Whisper transcription appends speech to the **unsent draft in that same chat**; you review it and press Send normally. Neither the experimental Local Voice Lab nor its small LFM model gets unrestricted tool authority. The implementation targets configurations with roughly 4–8 GB available GPU VRAM, but GPU availability and transcription speed vary; macOS ARM live microphone acceptance is still pending.
- **Transcribe and work with documents:** supported Windows x64 builds can also use local Whisper transcription and speaker diarization, with optional explicitly selected cloud speech recognition. DOCX, XLSX, PDF, and PPTX inspection uses the built-in file broker; editing depends on an available provider and consent. WordCraft and GridCraft are separate developing apps, not bundled full-fidelity editors.
- **Help across desktop apps:** explicitly enable Computer use for screen inspection, mouse/keyboard interaction, or clipboard access when needed.

None of these capabilities require you to enable *every* permission.

## Get started

1. Choose an available package on [GitHub Releases](https://github.com/absol89/ParadigmEve/releases) and open ParadigmEve.
2. In **Settings → Workspace → Folders → Add**, approve a folder for Eve to work in; review **Permissions**, especially **Run commands**.
3. In **Settings → Setup**, select your provider: **ChatGPT** pairs the browser Companion; **Microsoft Copilot** uses separate human sign-in through the Windows gateway's Edge profile; **Google Gemini (Antigravity)** checks for the separately installed official `agy` CLI and guides user-owned Google sign-in. An **OpenRouter first-chat setup** is in the 2.5.0 source; it saves and verifies the API key without a ChatGPT account. It is **not part of the published 2.4.8 DMG or any installed release yet**. Gemini API-key workers require a separately configured key and eligible project quota.
4. For **ChatGPT tool calling**, at [chatgpt.com/plugins](https://chatgpt.com/plugins), choose **Add → Add custom MCP server** and connect Eve; review action permissions. Your account must support custom MCP apps. Copilot's guarded tool path and Gemini's ACP path use their own authorization, not the ChatGPT connection.
5. Give Eve a concrete job within your chosen provider's capabilities. Select your preferred model explicitly; Eve must not silently switch it.

**Ollama chat without ChatGPT onboarding:** Keep **Local chat archive / Session recording** on. In **Settings → Agents & automation → Ollama**, leave the endpoint blank for this machine, or enter your own server URL (for example `http://100.77.88.99:11434` on a verified Tailscale peer, or an HTTPS server URL). From the 2.5.0 source on, plain HTTP also works on MagicDNS names (`machine.tailnet.ts.net`) and private VPN/LAN addresses (10.x, 172.16–31.x, 192.168.x, IPv6 `fc00::/7`); the history consent marks such a server **(unencrypted remote)**. Self-hosted HTTPS servers behind bearer-authentication proxies are not supported, and the Ollama API key is sent only to `https://ollama.com`. Then choose **Ollama** in the regular chat picker, turn off **Local only** for a remote server, refresh the model list and select its exact model ID. Never expose an unauthenticated Ollama server directly to the public Internet; a Tailscale-range IP address alone does not verify peer identity. The Custom endpoint's primary and fallback models under **Goal and Loop** do not affect normal chat.

**OpenRouter in the currently published 2.4.8 build:** Enter the API key under **Settings → Agents & automation → Other providers for Goal and Loop → OpenRouter API key** and leave that field to save, then choose **OpenRouter** and an exact model in the regular chat's composer picker. Model catalog discovery is public and does not verify the key. If OpenRouter reports HTTP 401, check the saved key and whether a network proxy or VPN is altering the authorization header; do not assume selecting a free model removes the key requirement. OpenRouter inference runs in Eve, independent of Opera or a ChatGPT browser, but 2.4.8's first-run wizard does not yet offer an OpenRouter-only completion path. Generic **Custom endpoint** in Goal/Loop is not a primary-chat provider.

See the [setup reference](docs/setup.md) for connection instructions and [2.5.0 release notes](docs/release-notes/v2.5.0.md) for platform limitations and validation.

## Privacy, permissions, and limits

**Local chat recording is on by default** to support continuity, review, and auditability. You can turn it off in **Workspace → Permissions** or beside **Rebuild archive** and **Open Archive Browser**; Setup and Settings also point to this control. With recording off, Eve stops storing **new** local session messages and tool history, and recording-dependent features such as Goal/Loop are unavailable. It **does not erase** earlier sessions, archive copies, Pins, Plans, app logs, separate outputs, or ChatGPT's own history. Local storage is not a blanket privacy guarantee; review what you save. [Archive and retention details](docs/vault/08-persistence-security-and-filesystem.md).

Files require approved folders, and Computer use is opt-in. **Run commands is enabled by default** but executes under your operating-system user account, **not** inside a sandbox restricted to approved folders. Disable it in Workspace permissions until needed if you want a narrower starting point. Protect important files with backups and read tool receipts instead of trusting an assistant's assertion alone. [Security details](SECURITY.md).

The **ChatGPT Companion workflow** requires an eligible ChatGPT account and supported Chrome/Chromium, Edge, or Brave browser. **Copilot** uses its own Microsoft account and Windows gateway, never ChatGPT credentials; personal and organizational routes have different worker limits. **Gemini** uses the official third-party CLI, with separate interactive Google OAuth and Gemini API-key worker paths. Worker file grants do **not** make approved folders an operating-system sandbox, and the CLI runs as your OS user. Provider rules, quotas and feature availability apply independently; the code uses official supported interfaces but is **not certified or endorsed** by Google or Microsoft. Windows x64 has the most installed validation; other platforms have narrower evidence.

## Release status

**2.5.0 release source (`release/2.5.0`, December 14, 2026, not tagged):** app and Companion 2.5.0. Gemini (Antigravity) workers read project files through Eve's checked ACP reader instead of PowerShell, remote and VPN Ollama tool chats work, Plans and checklists get Find on page with optional source-chat search, Ctrl/Cmd+K searches chats, and the Chat On Steroids C1–C6 fixes are in. The Companion changed, so reload the matching 2.5.0 Companion after a manual update. The product website moved EVE-Al to `/agent-arena/`, and the macOS icon follows Apple's grid. See [the 2.5.0 notes](docs/release-notes/v2.5.0.md).

**2.4.9 release source (December 12, 2026):** includes composer voice dictation, remote self-hosted Ollama/Tailscale chat discovery and Antigravity ACP lifecycle cleanup. Voice dictation uses the currently selected chat provider but **never auto-sends**. 2.4.8 was publicly released after the 2.4.6–2.4.8 development cycle. A 2.4.9 source tag is distinct from successful cross-platform packages, installed hardware acceptance or a GitHub release. See [the 2.4.9 notes](docs/release-notes/v2.4.9.md) for the separate evidence and remaining limits.

## Build and contribute

Start with [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md), and the [engineering vault](docs/vault/README.md).

```sh
npm ci
npm run dev
npm run verify
```

ParadigmEve builds on the open-source [Chat-on-Steroids](https://github.com/totec448-spec/chat-on-steroids) project. Thanks to the contributors and testers who uncover difficult continuity and recovery cases.

**[Downloads](https://github.com/absol89/ParadigmEve/releases)** · **[Changelog](CHANGELOG.md)** · **[Security](SECURITY.md)** · **[MIT License](LICENSE)**

<p align="center"><sub>ParadigmEve is independent and is not affiliated with or endorsed by OpenAI, Microsoft or Google. ChatGPT, Copilot, Gemini and Antigravity are trademarks of their respective owners.</sub></p>

# Features and limits in detail

[Back to the overview](../README.md)

## What's new in 2.5.3

- **An opt-in terminal:** with **Run unsandboxed** on, Eve and her workers can run shell commands, builds and Git on Windows, macOS and Linux. Commands run with your account's permissions and can reach files outside the folder they start in. With it off, Windows 11 x64 offers an offline sandbox whose changes you review first.
- **Echo, an optional desktop helper (Windows x64, beta):** ask Echo to do something and it uses your mouse and keyboard. Simple tasks in Calculator, Notepad and files work on a PC with an 8 GB GTX 1070, on either screen, at about 20 seconds a step. Hold AltGr+Space to talk, or tap it to type. Echo can ask for your permission and waits 60 seconds for an answer. Echo shows its answers as text. An optional voice, a separate download with its own licence, can read them aloud.
- **GPT-6:** it takes over from GPT-5.6, at the same reasoning level.
- **Steadier chats:** Eve recognises finished answers in new ChatGPT chats, wakes sleeping chat pages, and saves a copy of leftover drafts before she clears them on restart.
- **Codex CLI and Claude Code:** choose a model for each under **Settings → Agents & automation**, see whether you are signed in, and start the CLI's own sign-in from there. The runs started through Eve's built-in CLI launcher are read-only, not every route in Eve. See [which route can edit](#which-route-can-edit-my-project).
- **Plugins on Intel Macs:** Web Fetch and Blender install again.
- **33 interface languages:** the new texts are translated by machine. Corrections from native speakers are welcome.

**What Echo sends:** a plain question goes to the AI provider you chose without your screen or the names of your windows, unless the provider says that Echo has to look. When Echo does something for you, it tells that provider before each plan which programs are open, together with a screenshot or a text description of the screen. The title of the window in front always goes along. The title of any other window goes along only when your request names that program or a word in the title. Password managers are left out of the list.

See the [2.5.3 release notes](release-notes/v2.5.3.md) and the [Changelog](../CHANGELOG.md) for the details and for what has been tried. The newest published version is always the one on [GitHub Releases](https://github.com/absol89/ParadigmEve/releases).

## Morning brief (in development for 2.5.4)

Open **Schedule**, then **Morning brief**. The built-in summary is enabled by
default for 08:00 in the Schedule time zone. Change the time and Save, Pause
or Resume, or Remove it (Restore is an explicit choice). The summary is
produced on the first eligible daily maintenance pass; if Eve slept past
the scheduled time, it catches up once on that local date. It does not replay
a series of missed mornings.

The brief keeps the most recent 14 dated snapshots. It separates verified
scheduled completions, failures, the latest observed completed turn per chat,
delivered worker reports, archived completed checklists and outstanding Plans
(including next steps and verified requests for input). A finished chat turn
or a marked-complete checklist is not proof that its underlying task succeeded.
Each section shows its count and up to 24 entries, with available local source
links. Only evidence recorded in this installation's local profile is included;
missing receipts cannot prove completion. No model request, browser chat,
email or desktop notification is sent. See the [Schedule guide](vault/13-schedules-and-routines.md#local-morning-brief)
for the implementation boundaries. This describes the private development
branch, not the older published 2.5.3 installer.

## Why Eve instead of only a chat app?

Eve is a **local-first project partner**. Ask her to review a change in an approved folder, keep the next action in a Plan, and pick it up in a later chat. Plans, saved context and recorded history live on your computer. An external provider can still receive the content you authorize.

| Your work | What Eve adds |
| --- | --- |
| Editing a real project | Permission-scoped local files and patches; qualified Windows x64 builds can run declared Node programs against isolated copies, with separate approval. Shell commands, builds and Git need the opt-in **Run unsandboxed** terminal. |
| Working past one chat | Durable local sessions and Plans, reusable helper chats, recovery after restart, and **Compact & Resume** handoffs. |
| Repeating work | Locally backed schedules, routines, saved context, and reviewable progress instead of relying on a chat reply as proof. |
| Doing work on your own hardware | Local file operations, tests, and supported audio processing can run on your computer rather than invoking a separately billed cloud model for every operation. |
| Using desktop software | Optional, separately permissioned screen, control, and clipboard tools, plus a broker for inspecting office formats and discovering available editors. |

**What “unmetered local work” means:** reading approved files, or running separately authorized local processing where supported, does not *itself* consume a separately metered OpenAI API inference call. A qualified Windows x64 contained `run_program` supports only explicitly listed Node scripts and inputs, not an unrestricted shell, npm installation or implicit network access. Asking ChatGPT to plan, invoke tools, analyze results, or continue a conversation **still uses your actual ChatGPT account access and limits**. API-based services may charge separately, and local models consume your own hardware resources. Eve does not unlock unlimited ChatGPT messages, reasoning, context windows, models, or rate-limit exemptions.

## Pins, Threads and Plans keep your context together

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

See [Pins, Threads, Quilts and Plans](vault/06-pins-quilts-and-plans.md) for the precise current behavior.

### Starter Threads

Eve comes with twelve ready-made instruction Threads. Type the exact `%name` in a chat to use one. If you edit a Thread, an update keeps your version.

| For | Threads |
| --- | --- |
| Using and maintaining Eve | `%how`, `%appdata%`, `%eveal`, `%twinning` |
| Everyday work | `%plans`, `%organize`, `%expenses` |
| Connecting an AI | `%claude`, `%codex`, `%copilot`, `%gemini`, `%local` |

These Threads give guidance. They do not install models, start subscriptions or change settings by themselves. The [workflow and self-test matrix](vault/29-2.5.1-workflows-and-self-tests.md) lists what was tried for 2.5.1.

**No server needed:** Eve runs on the computer you already use. Closing a laptop stops or suspends its local work, but does not cancel cloud tasks a provider has already accepted.

### Does it feel more reliable?

In our hands-on use, **GPT-5.6 Sol Medium and GPT-6 High workflows have seemed more reliable through Eve than the basic ChatGPT Plus browser experience**. This is a subjective, end-to-end observation, **not** a controlled model benchmark. The likely advantage is Eve's recoverable work state, exact tool evidence, Plans, workers, and handoffs—not a claim that Eve makes the underlying models smarter or increases their quotas. Available models and reasoning levels remain controlled by your ChatGPT account and your own model-picker choice.

## What can you do with it?

- **Finish software and file work:** inspect and patch files under approved Workspace folders, coordinate steps through Plans, and review results. Qualified Windows x64 installs offer a separate, approved, offline `run_program` sandbox for declared Node files; optional `keep` outputs require Create permission and never overwrite existing files. For shells, builds and Git, turn on **Run unsandboxed** in **Settings → Workspace**: Eve then has a full terminal that asks first outside approved folders, and inside them unless you enable auto-approve. Those commands are not confined to the folder.
- **Keep complicated tasks moving:** delegate separate pieces to reusable helper chats, preserve the main Eve conversation as coordinator, and pick up after a restart or a long-chat handoff.
- **Choose how helpers work:** **ChatGPT workers** keep separately reviewable chats; **Native subagents** belong to an active ChatGPT Work parent. **OpenRouter**, **Ollama**, local **llama.cpp**, and experimental **Google Antigravity ACP** workers use explicitly configured runtimes and permissions. Task-scoped managers coordinate their own workers and return one report. Available workers depend on the chosen account and platform; unattended Native subagent execution is not generally accepted.
- **Use an Ollama server across your tailnet:** Connect Eve's **Ollama endpoint** setting to a self-hosted server, discover the models it actually advertises, and choose one in the normal chat picker. Remote self-hosted inference is labeled separately from local Ollama and Ollama Cloud; changing servers requires fresh model selection and, where needed, conversation-history consent. This setting is different from the custom primary/fallback models for Goal/Loop.
- **Use Microsoft Copilot separately:** Windows x64 builds offer a CopilotEve gateway with its own **Microsoft Edge authorization profile**, Copilot Auto / Quick / Think choices, guarded Eve Core tool requests, and exact account/conversation continuity. Ordinary browser sign-in is not gateway authorization. Personal and work/school Microsoft accounts have different policies: classified work accounts may delegate only to locally configured Ollama or llama.cpp workers while the chat stays in Copilot (moved to another provider, it regains every worker), and unclassified accounts cannot delegate. Eve has been tested with personal and business accounts.
- **Explore video routes without silently changing AI models:** `#videos` is a saved Concept for comparing storyboards, still-image assets, verified external video services and local motion graphics. Core's `video routes` tool is available to supported tool-capable orchestrators; an image-only model cannot run that tool by itself. Eve does not include a video renderer or FFmpeg. See [video pathways](vault/31-video-creation-pathways.md).
- **Try Gemini through Google's official CLI:** Eve supports **Google Antigravity `agy` ACP**, configured separately from ChatGPT and Copilot. Interactive Gemini chat offers a user-chosen Google OAuth sign-in or Gemini API key, advertised model choices and verified thinking effort. Delegated Gemini coding workers instead require their **own Gemini API key**; these API calls may incur Google Cloud charges, separate from consumer subscriptions. Project editing requires approved folders and explicit permissions. Windows Gemini shell commands remain blocked without proven OS containment; Gemini OAuth and coding paths still need broader installed acceptance.
- **Notice when ChatGPT itself needs you:** the Companion can detect a current-turn tool approval card even when ChatGPT has collapsed it under **Previous activity**, record the wait, and surface a native notification. Eve does not click or auto-approve the provider card, and disappearance alone is not proof of approval.
- **Remember useful context on purpose:** save Pins in Threads, create reusable prompts in the `%instructions` category (invoke an individual one by its exact `%name`), group Threads into Quilts (`#name`), and review locally recorded conversation evidence.
- **Run local and scheduled workflows:** set up routines, use a bounded read-only heartbeat to review recorded requests and Plans, and optionally enable Goal/Loop continuation. Routines run once or weekly at any minute; one that could not start within 15 minutes (for example while the PC slept) is recorded as missed, never run late. Repeats every N minutes or seconds are not supported yet. The heartbeat reviews; it does **not** autonomously execute discoveries.
- **Transcribe and work with documents:** supported Windows x64 builds can also use local Whisper transcription and speaker diarization, with optional explicitly selected cloud speech recognition. DOCX, XLSX, PDF, and PPTX inspection uses the built-in file broker; editing depends on an available provider and consent. WordCraft and GridCraft are separate developing apps, not bundled full-fidelity editors.
- **Help across desktop apps:** explicitly enable Computer use for screen inspection, mouse/keyboard interaction, or clipboard access when needed.

None of these capabilities require you to enable *every* permission.

## Your language, your voice

| Voice option | What it does | Where |
| --- | --- | --- |
| **Composer microphone** | Turns speech into an unsent draft with local Whisper | In Eve's chat |
| **FreeFall** | Separate app for speech recognition, spoken replies and optional desktop control; its Parakeet model recognizes 25 languages | Windows and Linux |
| **Echo** | Uses your mouse and keyboard when you ask; an optional voice reads answers aloud in 31 languages | Windows x64, beta |

- **Speak to the model already selected in Eve chat:** The composer microphone supports click-to-toggle and hold-to-talk. Local Whisper transcription appends speech to the **unsent draft in that same chat**; you review it and press Send normally. Neither the retained legacy voice diagnostics nor its small LFM model gets unrestricted tool authority. The implementation targets configurations with roughly 4–8 GB available GPU VRAM, but GPU availability and transcription speed vary; macOS ARM live microphone acceptance is still pending.
- **Talk to your computer on Windows (optional, beta):** press **Echo / FreeFall** in the top bar. It takes you step by step through downloading Echo Vision 1, setting up Echo, allowing the mouse and keyboard, and starting it. Echo needs Windows x64 and works best with a graphics card that has 8 GB of its own memory. FreeFall on Windows is a preview below it.
- **Set up FreeFall voice control on Windows and Linux:** [Freefall](https://github.com/walidboulanouar/freefall) is an independent open-source app for local speech recognition, optional spoken replies, and optional desktop control. Eve's **FreeFall** tab checks readiness and offers verified downloads of the official installer and a separate Parakeet v3 model. Eve installers do not include the model. The FreeFall tab checks for a verified cache and offers a separate one-time download or offline ZIP import. You still choose whether to install Freefall and what to permit. Eve's composer microphone is unchanged, and the previous local voice experiments sit under **Advanced**. FreeFall's Eve interface is localized in all **33** selectable app languages; the model recognizes **25** speech languages. [Setup and privacy details](vault/32-freefall-external-voice-setup.md).

### Help proofread the new translations

We especially welcome native-speaker review for Bulgarian (`bg-BG`), Croatian (`hr-HR`), Czech (`cs-CZ`), Danish (`da-DK`), Dutch (`nl-NL`), Estonian (`et-EE`), Finnish (`fi-FI`), Greek (`el-GR`), Hungarian (`hu-HU`), Italian (`it-IT`), Latvian (`lv-LV`), Lithuanian (`lt-LT`), Maltese (`mt-MT`), Polish (`pl-PL`), Portuguese (Portugal, `pt-PT`), Romanian (`ro-RO`), Slovak (`sk-SK`), Slovenian (`sl-SI`), Spanish (Spain, `es-ES`), and Ukrainian (`uk-UA`).

Switch the app language in Settings and try onboarding, the FreeFall tab, and Workspace permission prompts. Look for unnatural wording, mistranslated permissions, or labels that clip or wrap badly. In a [GitHub issue](https://github.com/absol89/ParadigmEve/issues), include the version, locale code, screen, current wording, and suggested correction. A cropped screenshot is helpful; leave out private content. Fixes can also be proposed in [the locale catalogs](../src/renderer/locales/).

## Get started

1. Choose an available package on [GitHub Releases](https://github.com/absol89/ParadigmEve/releases) and open ParadigmEve.
2. In **Settings → Workspace → Folders → Add**, approve a folder for Eve to work in and review **Permissions**.
3. In **Settings → Setup**, select your provider: **ChatGPT** pairs the browser Companion; **Microsoft Copilot** uses separate human sign-in through the Windows gateway's Edge profile; **Google Gemini (Antigravity)** checks for the separately installed official `agy` CLI and guides user-owned Google sign-in. The **OpenRouter first-chat setup** saves and verifies your API key without a ChatGPT account. Gemini API-key workers require a separately configured key and eligible project quota.
4. For **ChatGPT tool calling**, at [chatgpt.com/plugins](https://chatgpt.com/plugins), choose **Add → Add custom MCP server** and connect Eve; review action permissions. Your account must support custom MCP apps. Copilot's guarded tool path and Gemini's ACP path use their own authorization, not the ChatGPT connection.
5. Give Eve a concrete job within your chosen provider's capabilities. Select your preferred model explicitly; Eve must not silently switch it.

**Ollama chat without ChatGPT onboarding:** Keep **Local chat archive / Session recording** on. In **Settings → Agents & automation → Ollama**, leave the endpoint blank for this machine, or enter your own server URL (for example `http://100.77.88.99:11434` on a verified Tailscale peer, or an HTTPS server URL). Plain HTTP also works on MagicDNS names (`machine.tailnet.ts.net`) and private VPN/LAN addresses (10.x, 172.16–31.x, 192.168.x, IPv6 `fc00::/7`); the history consent marks such a server **(unencrypted remote)**. Self-hosted HTTPS servers behind bearer-authentication proxies are not supported, and the Ollama API key is sent only to `https://ollama.com`. Then choose **Ollama** in the regular chat picker, turn off **Local only** for a remote server, refresh the model list and select its exact model ID. Never expose an unauthenticated Ollama server directly to the public Internet; a Tailscale-range IP address alone does not verify peer identity. The Custom endpoint's primary and fallback models under **Goal and Loop** do not affect normal chat.

**OpenRouter:** To add the key later, enter the API key under **Settings → Agents & automation → Other providers for Goal and Loop → OpenRouter API key** and leave that field to save, then choose **OpenRouter** and an exact model in the regular chat's composer picker. Model catalog discovery is public and does not verify the key. If OpenRouter reports HTTP 401, check the saved key and whether a network proxy or VPN is altering the authorization header; do not assume selecting a free model removes the key requirement. OpenRouter inference runs in Eve, independent of a ChatGPT browser. Generic **Custom endpoint** in Goal/Loop is not a primary-chat provider.

See the [setup reference](setup.md) for connection instructions and [2.5.0 release notes](release-notes/v2.5.0.md) for platform limitations and validation.

## Privacy, permissions, and limits

**Local chat recording is on by default** to support continuity, review, and auditability. You can turn it off in **Workspace → Permissions** or beside **Rebuild archive** and **Open Archive Browser**; Setup and Settings also point to this control. With recording off, Eve stops storing **new** local session messages and tool history, and recording-dependent features such as Goal/Loop are unavailable. It **does not erase** earlier sessions, archive copies, Pins, Plans, app logs, separate outputs, or ChatGPT's own history. Local storage is not a blanket privacy guarantee; review what you save. [Archive and retention details](vault/08-persistence-security-and-filesystem.md).

Files require approved folders, and Computer Use is a separate, desktop-wide opt-in. Separately installed agents and external plugins have their own permissions. [Security details](../SECURITY.md).

### Which route can edit my project?

| Route | What it can change |
| --- | --- |
| **Managed Codex CLI / Claude Code** | Neither edits the project. Codex uses a read-only sandbox on new and resumed runs; Claude gets only `Read`, `Grep` and `Glob`. They can propose changes for a separately authorized editor. The host terminal toggle does not widen these launches. |
| **Host terminal** (`exec_command`) | Prime and eligible workers can run builds and scripts as your OS user on Windows, macOS and Linux. It requires **Run unsandboxed**, read-only mode off and at least one approved folder. Auto-approval applies only to commands *starting* in an approved folder. Otherwise an eligible launch needs **Run once**; denying it launches nothing. An outside folder must be an eligible native directory, and a one-time approval does not grant that folder. The process is not confined to its starting folder. |
| **Antigravity project worker (ACP)** | Project edits need that worker's explicit read-write grant and the live file permissions for its approved project. A read-only grant cannot edit. This does not grant a general shell. |
| **Echo** | An optional screen and input helper, not a code-review launcher. Selecting Claude as Echo's planner uses a separate Anthropic API key, not the managed Claude CLI's tools or permissions. |
| **Eve Teamwork (private 2.5.4)** | Coordinates existing routes; checking Teamwork does not grant writes. A CLI builder can return a proposed patch; an eligible project worker can edit under its own grant. A review verdict is not approval to apply or publish. |

These are source contracts, not proof of a live provider run on each OS. See the [tool reference](tool-surface.md#exec_command) and [Teamwork candidate notes](release-notes/v2.5.4.md).

**Run programs (sandboxed):** With Run unsandboxed off, use `run_program`. It is a typed tool for a JavaScript file and explicitly listed inputs in an approved child folder. A qualified Windows x64 sandbox runs an offline copy and does not write back to the original files. **Run programs** and **Auto-approve in approved folders** are separate opt-ins. Direct project chats using Ollama, llama.cpp, tool-capable OpenRouter models, or Copilot gateway always require exact native approval.

**Provider support:** C11-r2 passed the live auto-approval smoke test on Windows x64 for Prime ChatGPT through the paired Companion. That proof is tied to the exact request and conversation. Gemini Orchestrator, Copilot, OpenRouter, Ollama/llama.cpp, delegated workers, and Goal/Loop are not covered by this result. A provider must expose the typed tool and prove its own active caller and approved scope before it can run anything; if it cannot, the request stays blocked. Eve does not switch providers or silently fall back to a shell.

The **ChatGPT Companion workflow** requires an eligible ChatGPT account and supported Chrome/Chromium, Edge, or Brave browser. **Copilot** uses its own Microsoft account and Windows gateway, never ChatGPT credentials; personal and organizational routes have different worker limits. **Gemini** uses the official third-party CLI, with separate interactive Google OAuth and Gemini API-key worker paths. Worker file grants do **not** make approved folders an operating-system sandbox, and the CLI runs as your OS user. Provider rules, quotas and feature availability apply independently; the code uses official supported interfaces but is **not certified or endorsed** by Google or Microsoft. Windows x64 has the most installed validation; other platforms have narrower evidence.

## Release status

**2.5.4 private candidate:** app and Chromium Companion source versions are 2.5.4; bridge protocol 15 and the separately pinned Windows x64 Copilot gateway C28 remain unchanged. The feature descriptions below include the inherited 2.5.3 public source. The [2.5.4 candidate notes](release-notes/v2.5.4.md) describe the Teamwork experiment and separate acceptance gates.

**2.5.3:** the app and the Chromium Companion are both **2.5.3**, and **bridge protocol 15** is unchanged. Eve's loopback bridge moves to **18765–18769**, leaving 8765–8769 to Chat-on-Steroids. If you load the Companion by hand, reload it once and accept its new permissions, but do not reload the ChatGPT page Eve is working in. Windows x64 has been tried in installed test builds; macOS and Linux have automated tests only. The program sandbox and Echo are Windows x64 only. See the [2.5.3 release notes](release-notes/v2.5.3.md).

The optional **Windows x64 CopilotEve gateway has its own version, C28**, pinned to source commit `7e5509054d90ec1260325cb262605cd20c51be84`. It does not change with 2.5.3 and uses a separate Edge sign-in.

A Git tag, a passed check, an installer and a tried installation are different things. The [2.5.2 release notes](release-notes/v2.5.2.md) describe the version before this one.

Older versions: [2.5.1](release-notes/v2.5.1.md) · [2.5.0](release-notes/v2.5.0.md) · [2.4.9](release-notes/v2.4.9.md) · [Changelog](../CHANGELOG.md)

<p align="center">
  <img src="https://github.com/user-attachments/assets/257a650d-d31c-42dd-80e4-2a622e518970" width="960" alt="Eve and her helpers working together" />
</p>

<h1 align="center">ParadigmEve</h1>

<p align="center"><strong>Your goals live here. Your AI is your choice.</strong><br />
Eve gives your AI work a home on the computer you already use: visible Plans, saved context, local tools and conversations you can return to. Choose supported ChatGPT, Gemini, OpenRouter, Copilot or local-model routes without starting over whenever a provider changes. Actual features, quotas and permissions depend on the chosen route.</p>

<p align="center">
  <a href="https://absol89.github.io/ParadigmEve/"><strong>Website</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/absol89/ParadigmEve/releases"><strong>Downloads</strong></a>
  &nbsp;·&nbsp;
  <a href="docs/release-notes/v2.5.2.md">2.5.2 release notes</a>
  &nbsp;·&nbsp;
  <a href="docs/release-notes/v2.5.3.md">2.5.3 release notes</a>
  &nbsp;·&nbsp;
  <a href="docs/release-notes/v2.5.4.md">2.5.4 candidate notes</a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a>
  &nbsp;·&nbsp;
  <a href="docs/setup.md">Setup guide</a>
</p>

> **Open-source beta.** Download only packages actually listed on [GitHub Releases](https://github.com/absol89/ParadigmEve/releases). Source branches, Git tags, installed test builds, and published installers are not interchangeable. Packages may be unsigned.

## What's being prepared for 2.5.4

**Eve Teamwork** is an opt-in, assisted experiment on the private 2.5.4 candidate line, off by default. Enable it in Worker settings and select the Eve Teamwork checkbox beside the microphone in the current Prime chat. The Agents panel shows the current workflow stage and review history. An existing Eve chat builds a change (or accepts an explicit external handoff), Prime tests the candidate using the execution mode you chose, and you import independent integration and system reviews. C3 supports both a contained test and, with **Run unsandboxed** on, a command on your computer under the normal approval rules. Teamwork never changes that setting. Eve tracks the evidence and can send a change back for repair; it does not automatically launch the external reviewers or promote the result. See the [candidate notes](docs/release-notes/v2.5.4.md) for the workflow and what still needs testing.

### Inherited from the 2.5.3 source line

- **Safer continuity:** recovery for finished answers after Compact & Resume, plus a saved copy of stale unsent text before Eve clears her own chat drafts on restart. These fixes have source tests; their installed-app restart and compaction behavior still needs acceptance testing.
- **An opt-in terminal:** `exec_command` and `write_stdin` for approved local work when **Run unsandboxed** is explicitly enabled. Commands run with your operating-system account's permissions and may access resources outside their starting folder. Windows 11 x64 also offers a separately approved, offline `sandbox_project` review-and-apply path when unsandboxed execution is off.
- **Codex CLI and Claude Code integration:** choose an explicit CLI model under **Settings → Agents & automation**, see whether the signed executable is logged in, and use **Sign in** when needed. Sign-in is user-initiated through the CLI's own browser flow, not an Eve password prompt; delegated CLI runs are read-only and follow your **Run programs** approval setting.
- **33 interface languages:** English plus 32 catalogs. The new CLI sign-in states and buttons are translated across all catalogs, alongside Echo and FreeFall setup. Automated audits check source keys and placeholders; fluency still needs native-speaker review.
- **Optional local features:** separated Eve Companion ports and FreeFall/Parakeet setup guidance.
- **Echo, an optional desktop helper (Windows x64, experimental):** ask Echo to do something and it uses your mouse and keyboard. Simple tasks in Calculator, Notepad and files work on a PC with an 8 GB GTX 1070, on either screen, at about 20 seconds a step. Hold AltGr+Space to talk, or tap it to type. Echo shows its answers as text. An optional voice, a separate download with its own licence, can read them aloud.
- **GPT-6:** it takes over from GPT-5.6, at the same reasoning level.
- **Plugins on Intel Macs:** Web Fetch and Blender install again.
- Earlier Windows desktop trials covered some Echo controls, including English and Swedish speech with the optional C28 voice. Newer document/form operations and other provider routes still need live checks. See the [2.5.3 evidence and privacy notes](docs/release-notes/v2.5.3.md).

**What Echo sends:** the planning provider receives a screenshot or local text description and a list of up to 12 open windows before each plan. The front window title is included; other titles are disclosed only when the request names the program or a title word. Password managers are excluded and private browser windows not in front are listed without a title. See the [2.5.3 notes](docs/release-notes/v2.5.3.md) and [Changelog](CHANGELOG.md) for the earlier line’s scope and verification record.

## Why Eve instead of only a chat app?

ChatGPT, the Gemini app, Copilot and other AI assistants already do impressive work. ParadigmEve adds **a local-first execution and continuity layer** for people whose goals live outside any one conversation or subscription. Your approved Plans, Threads, Quilts and recorded history live in Eve rather than requiring you to manage a VPS or keep every detail in a provider's hosted chat. A selected remote AI can still receive authorized content, and provider-side tasks have their own stop/cancel rules.

| Your work | What Eve adds |
| --- | --- |
| Editing a real project | Permission-scoped local files and patches; qualified Windows x64 builds can run declared Node programs against isolated copies, with separate approval. Arbitrary shell commands are not granted by this permission. |
| Working past one chat | Durable local sessions and Plans, reusable helper chats, recovery after restart, and **Compact & Resume** handoffs. |
| Repeating work | Locally backed schedules, routines, saved context, and reviewable progress instead of relying on a chat reply as proof. |
| Doing work on your own hardware | Local file operations, tests, and supported audio processing can run on your computer rather than invoking a separately billed cloud model for every operation. |
| Using desktop software | Optional, separately permissioned screen, control, and clipboard tools, plus a broker for inspecting office formats and discovering available editors. |

**What “unmetered local work” means:** reading approved files, or running separately authorized local processing where supported, does not *itself* consume a separately metered OpenAI API inference call. A qualified Windows x64 contained `run_program` supports only explicitly listed Node scripts and inputs, not an unrestricted shell, npm installation or implicit network access. Asking ChatGPT to plan, invoke tools, analyze results, or continue a conversation **still uses your actual ChatGPT account access and limits**. API-based services may charge separately, and local models consume your own hardware resources. Eve does not unlock unlimited ChatGPT messages, reasoning, context windows, models, or rate-limit exemptions.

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

### Practical workflows checked for the 2.5.1 development line

| Start with a need | Use in Eve | What's actually verified |
| --- | --- | --- |
| Get a goal moving | **Plans → Create** for a short checklist; mark individual items done, review Live versus Done, and archive deliberately. | Durable Plan/Thread state and source tests; a completed checkbox is not automatically an archived Plan. |
| Return to the same work | **Archive**, local session recording, saved Pins and **Compact & Resume** when a supported long chat needs a fresh conversation. | Prior Windows use and continuation self-tests; current source-only no-refresh handoff repairs still need a live installed acceptance. |
| Reuse helpful instructions | **Pins**, named **Threads**, and **Quilts** that group related Threads. Exact `%name` activates a Thread's standing prompt. | Generation-nine source tests create **12** defaults and protect personalized prompts; see the starter directory below. |
| Work on your computer | Share folders through the existing Workspace picker, approve file tools, optionally enable native **Computer use**, and review actual file changes. | Eve Core file tools exercised on Windows; C9 model-launched commands are disabled until physical process-tree containment is qualified. macOS Desktop is conditional; Linux native Desktop tools are unavailable. |
| Plan a video or animate a scene | Use the promptless **`#videos` Concept** and Core `video routes` to discover choices, then create an approved `.af` scene or provide images from the explicitly chosen model. | A first-party Windows AF-compatible *source prototype* rendered and decoded 1920×1080 at 24, 30 and requested 60 fps. It is not bundled, not AI footage generation, and cannot be launched by models under C9. Actual video-provider/API access requires separate verification and authorization. |
| Use the AI service you already have | Explicitly select a supported **ChatGPT**, **Gemini**, **OpenRouter**, **Copilot**, **Ollama**, or **llama.cpp** route. | Source tests exercise selection and permissions; provider identity, tools, entitlements and real replies must be checked per route. |
| Talk, transcribe and return later | Use the composer microphone to put Whisper text in an **unsent draft**, or set a supported once/weekly **Schedule** routine. | Voice, scheduler and continuation self-tests; sleep/missed-run behavior is not a promise of 24/7 work. |

The [2.5.1 Vault workflow and self-test matrix](docs/vault/29-2.5.1-workflows-and-self-tests.md) documents exact suites, live-vs-source evidence, limitations and the path to repeat each check. A source test is **not** a public release or a real-provider benchmark.

### Twelve default instruction Threads (2.5.1 generation nine)

In the new source catalog: `%how` (help), `%appdata%` (app maintenance),
`%expenses` (receipts/budgets), `%organize` (shared folders), `%plans`
(durable goals), `%claude` (Claude CLI or app), `%codex` (Codex CLI),
`%eveal` (agent reveal), `%twinning` (Eve-to-Eve coordination),
`%copilot` (Copilot), `%gemini` (Google onboarding) and
`%local` (hardware-aware local model guidance). The relevant assistant
and provider starters belong to `#Eve` where their definitions specify
that Quilt membership; the expense, organization and Plan starters do not.
An upgraded user's edited Thread keeps its saved identity and prompt.

`%gemini` guides secure Gemini/Antigravity credentials and checks whether
the selected Eve build truly supports the requested multimodal, Nano Banana
or video route. `%local` inspects the actual host using authorized read-only
tools, checks a suitable Hugging Face model and quant before recommending it,
then asks the user to choose Ollama, llama.cpp, LM Studio or a private-network
endpoint **before** changing settings or downloading anything. These are
**guidance Threads**, not automatic media-generation APIs, model installers
or subscription upgrades. Two such live Threads were created separately in
the development Eve catalog; source defaults require a new installed build.

**Local-first, not VPS-first:** run Eve on the computer you already use and
return to its saved Plans when you have time. A VPS/remote host is an
optional advanced deployment with extra cost, setup, backups and remote
security responsibilities—not required for an ordinary user's first goal.
Closing a laptop stops or suspends its **local** work; it does not cancel
independently accepted cloud tasks. See
[product positioning](docs/product/marketing-positioning.md).

### Does it feel more reliable?

In our hands-on use, **GPT-5.6 Sol Medium and GPT-6 High workflows have seemed more reliable through Eve than the basic ChatGPT Plus browser experience**. This is a subjective, end-to-end observation, **not** a controlled model benchmark. The likely advantage is Eve's recoverable work state, exact tool evidence, Plans, workers, and handoffs—not a claim that Eve makes the underlying models smarter or increases their quotas. Available models and reasoning levels remain controlled by your ChatGPT account and your own model-picker choice.

## What can you do with it?

- **Finish software and file work:** inspect and patch files under approved Workspace folders, coordinate steps through Plans, and review results. Qualified Windows x64 installs offer a separate, approved, offline `run_program` sandbox for declared Node files; in the 2.5.3 source, optional `keep` outputs require Create permission and never overwrite existing files. For shells, builds and Git, turn on **Run unsandboxed** in **Settings → Workspace**: Eve then has a full terminal that asks first outside approved folders, and inside them unless you enable auto-approve. Those commands are not confined to the folder.
- **Keep complicated tasks moving:** delegate separate pieces to reusable helper chats, preserve the main Eve conversation as coordinator, and pick up after a restart or a long-chat handoff.
- **Choose how helpers work:** **ChatGPT workers** keep separately reviewable chats; **Native subagents** belong to an active ChatGPT Work parent. **OpenRouter**, **Ollama**, local **llama.cpp**, and experimental **Google Antigravity ACP** workers use explicitly configured runtimes and permissions. Task-scoped managers coordinate their own workers and return one report. Available workers depend on the chosen account and platform; unattended Native subagent execution is not generally accepted.
- **Use an Ollama server across your tailnet:** Connect Eve's **Ollama endpoint** setting to a self-hosted server, discover the models it actually advertises, and choose one in the normal chat picker. Remote self-hosted inference is labeled separately from local Ollama and Ollama Cloud; changing servers requires fresh model selection and, where needed, conversation-history consent. This setting is different from the custom primary/fallback models for Goal/Loop.
- **Use Microsoft Copilot separately:** Private Windows x64 development builds offer a CopilotEve gateway with its own **Microsoft Edge authorization profile**, Copilot Auto / Quick / Think choices, guarded Eve Core tool requests, and exact account/conversation continuity. Ordinary browser sign-in is not gateway authorization. Personal and work/school Microsoft accounts have different policies: classified work accounts may delegate only to locally configured Ollama or llama.cpp workers while the chat stays in Copilot (moved to another provider, it regains every worker), and unclassified accounts cannot delegate. The tested personal-account follow-up does not prove complete organizational support or every renewal scenario.
- **Explore video routes without silently changing AI models:** `#videos` is a saved Concept for comparing storyboards, still-image assets, verified external video services and local motion graphics. Core's `video routes` tool is available to supported tool-capable orchestrators; an image-only model cannot run that tool by itself. A separate Windows AF-compatible renderer source has verified Full HD test output at **24/30/60 fps**, but no renderer/FFmpeg is packaged, and C9 prevents Eve from launching it. See [video pathways](docs/vault/31-video-creation-pathways.md).
- **Try Gemini through Google's official CLI:** The private 2.4.8 line adds **Google Antigravity `agy` ACP**, configured separately from ChatGPT and Copilot. Interactive Gemini chat offers a user-chosen Google OAuth sign-in or Gemini API key, advertised model choices and verified thinking effort. Delegated Gemini coding workers instead require their **own Gemini API key**; these API calls may incur Google Cloud charges, separate from consumer subscriptions. Project editing requires approved folders and explicit permissions. Windows Gemini shell commands remain blocked without proven OS containment; Gemini OAuth and coding paths still need broader installed acceptance.
- **Notice when ChatGPT itself needs you:** the Companion can detect a current-turn tool approval card even when ChatGPT has collapsed it under **Previous activity**, record the wait, and surface a native notification. Eve does not click or auto-approve the provider card, and disappearance alone is not proof of approval.
- **Remember useful context on purpose:** save Pins in Threads, create reusable prompts in the `%instructions` category (invoke an individual one by its exact `%name`), group Threads into Quilts (`#name`), and review locally recorded conversation evidence.
- **Run local and scheduled workflows:** set up routines, use a bounded read-only heartbeat to review recorded requests and Plans, and optionally enable Goal/Loop continuation. Routines run once or weekly at any minute; one that could not start within 15 minutes (for example while the PC slept) is recorded as missed, never run late. Repeats every N minutes or seconds are not supported yet. The heartbeat reviews; it does **not** autonomously execute discoveries.
- **Speak to the model already selected in Eve chat:** The composer microphone supports click-to-toggle and hold-to-talk. Local Whisper transcription appends speech to the **unsent draft in that same chat**; you review it and press Send normally. Neither the retained legacy voice diagnostics nor its small LFM model gets unrestricted tool authority. The implementation targets configurations with roughly 4–8 GB available GPU VRAM, but GPU availability and transcription speed vary; macOS ARM live microphone acceptance is still pending.
- **Talk to your computer on Windows (optional, experimental):** press **Echo / FreeFall** in the top bar. It takes you step by step through downloading Echo Vision 1, setting up Echo, allowing the mouse and keyboard, and starting it. Echo needs Windows x64 and works best with a graphics card that has 8 GB of its own memory. FreeFall on Windows is a preview below it.
- **Set up FreeFall voice control on Windows and Linux:** [Freefall](https://github.com/walidboulanouar/freefall) is an independent open-source app for local speech recognition, optional spoken replies, and optional desktop control. Eve's **FreeFall** tab checks readiness and offers verified downloads of the official installer and a separate Parakeet v3 model. Eve installers do not include the model. The FreeFall tab checks for a verified cache and offers a separate one-time download or offline ZIP import. You still choose whether to install Freefall and what to permit. Eve's composer microphone is unchanged, and the previous local voice experiments sit under **Advanced**. FreeFall's Eve interface is localized in all **33** selectable app languages; the model recognizes **25** speech languages. [Setup and privacy details](docs/vault/32-freefall-external-voice-setup.md).
- **Transcribe and work with documents:** supported Windows x64 builds can also use local Whisper transcription and speaker diarization, with optional explicitly selected cloud speech recognition. DOCX, XLSX, PDF, and PPTX inspection uses the built-in file broker; editing depends on an available provider and consent. WordCraft and GridCraft are separate developing apps, not bundled full-fidelity editors.
- **Help across desktop apps:** explicitly enable Computer use for screen inspection, mouse/keyboard interaction, or clipboard access when needed.

None of these capabilities require you to enable *every* permission.

## New in 2.5.1

FreeFall voice setup and 20 new interface translations are joined by private per-source Knowledge wikis (see `%how`), sturdier Compact & Resume handoffs, verified Gemini model selection and localized Antigravity setup, and `%gemini` and `%local` starter Threads. `#videos` helps choose a production route or turn a source guide into Markdown. Eve’s model-managed program execution remains off until approved-folder containment is qualified, and the independent Windows video renderer is source-only. The release also hardens developer-server defaults and checks locale coverage, Companion and Copilot compatibility, and installer outputs earlier. See the [complete changelog](CHANGELOG.md#251---freefall-voice-setup-33-interface-languages-and-private-knowledge-2026-12-19).

### Help proofread the new translations

We especially welcome native-speaker review for Bulgarian (`bg-BG`), Croatian (`hr-HR`), Czech (`cs-CZ`), Danish (`da-DK`), Dutch (`nl-NL`), Estonian (`et-EE`), Finnish (`fi-FI`), Greek (`el-GR`), Hungarian (`hu-HU`), Italian (`it-IT`), Latvian (`lv-LV`), Lithuanian (`lt-LT`), Maltese (`mt-MT`), Polish (`pl-PL`), Portuguese (Portugal, `pt-PT`), Romanian (`ro-RO`), Slovak (`sk-SK`), Slovenian (`sl-SI`), Spanish (Spain, `es-ES`), and Ukrainian (`uk-UA`).

Switch the app language in Settings and try onboarding, the FreeFall tab, and Workspace permission prompts. Look for unnatural wording, mistranslated permissions, or labels that clip or wrap badly. In a [GitHub issue](https://github.com/absol89/ParadigmEve/issues), include the version, locale code, screen, current wording, and suggested correction. A cropped screenshot is helpful; leave out private content. Fixes can also be proposed in [the locale catalogs](src/renderer/locales/).

## Get started

1. Choose an available package on [GitHub Releases](https://github.com/absol89/ParadigmEve/releases) and open ParadigmEve.
2. In **Settings → Workspace → Folders → Add**, approve a folder for Eve to work in and review **Permissions**.
3. In **Settings → Setup**, select your provider: **ChatGPT** pairs the browser Companion; **Microsoft Copilot** uses separate human sign-in through the Windows gateway's Edge profile; **Google Gemini (Antigravity)** checks for the separately installed official `agy` CLI and guides user-owned Google sign-in. An **OpenRouter first-chat setup** is in the 2.5.0 source; it saves and verifies the API key without a ChatGPT account. It is **not part of the published 2.4.8 DMG or any installed release yet**. Gemini API-key workers require a separately configured key and eligible project quota.
4. For **ChatGPT tool calling**, at [chatgpt.com/plugins](https://chatgpt.com/plugins), choose **Add → Add custom MCP server** and connect Eve; review action permissions. Your account must support custom MCP apps. Copilot's guarded tool path and Gemini's ACP path use their own authorization, not the ChatGPT connection.
5. Give Eve a concrete job within your chosen provider's capabilities. Select your preferred model explicitly; Eve must not silently switch it.

**Ollama chat without ChatGPT onboarding:** Keep **Local chat archive / Session recording** on. In **Settings → Agents & automation → Ollama**, leave the endpoint blank for this machine, or enter your own server URL (for example `http://100.77.88.99:11434` on a verified Tailscale peer, or an HTTPS server URL). From the 2.5.0 source on, plain HTTP also works on MagicDNS names (`machine.tailnet.ts.net`) and private VPN/LAN addresses (10.x, 172.16–31.x, 192.168.x, IPv6 `fc00::/7`); the history consent marks such a server **(unencrypted remote)**. Self-hosted HTTPS servers behind bearer-authentication proxies are not supported, and the Ollama API key is sent only to `https://ollama.com`. Then choose **Ollama** in the regular chat picker, turn off **Local only** for a remote server, refresh the model list and select its exact model ID. Never expose an unauthenticated Ollama server directly to the public Internet; a Tailscale-range IP address alone does not verify peer identity. The Custom endpoint's primary and fallback models under **Goal and Loop** do not affect normal chat.

**OpenRouter in the currently published 2.4.8 build:** Enter the API key under **Settings → Agents & automation → Other providers for Goal and Loop → OpenRouter API key** and leave that field to save, then choose **OpenRouter** and an exact model in the regular chat's composer picker. Model catalog discovery is public and does not verify the key. If OpenRouter reports HTTP 401, check the saved key and whether a network proxy or VPN is altering the authorization header; do not assume selecting a free model removes the key requirement. OpenRouter inference runs in Eve, independent of Opera or a ChatGPT browser, but 2.4.8's first-run wizard does not yet offer an OpenRouter-only completion path. Generic **Custom endpoint** in Goal/Loop is not a primary-chat provider.

See the [setup reference](docs/setup.md) for connection instructions and [2.5.0 release notes](docs/release-notes/v2.5.0.md) for platform limitations and validation.

## Privacy, permissions, and limits

**Local chat recording is on by default** to support continuity, review, and auditability. You can turn it off in **Workspace → Permissions** or beside **Rebuild archive** and **Open Archive Browser**; Setup and Settings also point to this control. With recording off, Eve stops storing **new** local session messages and tool history, and recording-dependent features such as Goal/Loop are unavailable. It **does not erase** earlier sessions, archive copies, Pins, Plans, app logs, separate outputs, or ChatGPT's own history. Local storage is not a blanket privacy guarantee; review what you save. [Archive and retention details](docs/vault/08-persistence-security-and-filesystem.md).

Files require approved folders, and Computer Use is a separate, desktop-wide opt-in. Separately installed agents and external plugins have their own permissions. [Security details](SECURITY.md).

**Terminal:** Turn on **Run unsandboxed** to give Eve and her workers a full terminal on Windows, macOS and Linux: shell commands, builds, scripts, interactive sessions and long-running jobs. With **Auto-approve in approved folders**, commands that start in an approved folder run without a prompt; without it, each command asks Run once. Commands outside approved folders always ask. Commands run as your user account and are not confined to the folder they start in.

**Run programs (sandboxed):** With Run unsandboxed off, use `run_program`. It is a typed tool for a JavaScript file and explicitly listed inputs in an approved child folder. A qualified Windows x64 sandbox runs an offline copy and does not write back to the original files. **Run programs** and **Auto-approve in approved folders** are separate opt-ins. Direct project chats using Ollama, llama.cpp, tool-capable OpenRouter models, or Copilot gateway always require exact native approval.

**Provider support:** C11-r2 passed the live auto-approval smoke test on Windows x64 for Prime ChatGPT through the paired Companion. That proof is tied to the exact request and conversation. Gemini Orchestrator, Copilot, OpenRouter, Ollama/llama.cpp, delegated workers, and Goal/Loop are not covered by this result. A provider must expose the typed tool and prove its own active caller and approved scope before it can run anything; if it cannot, the request stays blocked. Eve does not switch providers or silently fall back to a shell.

The **ChatGPT Companion workflow** requires an eligible ChatGPT account and supported Chrome/Chromium, Edge, or Brave browser. **Copilot** uses its own Microsoft account and Windows gateway, never ChatGPT credentials; personal and organizational routes have different worker limits. **Gemini** uses the official third-party CLI, with separate interactive Google OAuth and Gemini API-key worker paths. Worker file grants do **not** make approved folders an operating-system sandbox, and the CLI runs as your OS user. Provider rules, quotas and feature availability apply independently; the code uses official supported interfaces but is **not certified or endorsed** by Google or Microsoft. Windows x64 has the most installed validation; other platforms have narrower evidence.

## Release status

**2.5.3 historical source line:** the app and Chromium Companion were both **2.5.3**, with **bridge protocol 15** unchanged. Eve's loopback bridge moves to **18765–18769**, leaving 8765–8769 to Chat-on-Steroids. If you load the Companion by hand, reload it once and accept its new permissions, but do not reload the ChatGPT page Eve is working in. Windows x64 has been tried in installed test builds; macOS and Linux have automated tests only. The program sandbox and Echo are Windows x64 only. See the [2.5.3 release notes](docs/release-notes/v2.5.3.md).

**2.5.4 is a candidate, not a published release.** The app and Chromium
Companion source versions are **2.5.4**, and **bridge protocol 15** remains
unchanged. Since the 2.5.3 line, Eve's loopback bridge uses **18765–18769**, leaving 8765–8769
to Chat-on-Steroids; a manually maintained unpacked Companion may require an
extension Reload and permission confirmation for the new host permissions.
Never reload the active ChatGPT Prime tab as a migration shortcut. The 2.5.3
source adds optional permission-gated `run_program keep` for newly created
sandbox output files, verified read-only provider CLI delegation, and improved
FreeFall setup guidance. These are source changes pending local candidate and
installed acceptance; macOS/Linux do not yet have a qualified contained runner.

The 2.5.3 source also restores the 2.5.0 terminal behind the **Run unsandboxed** opt-in, with Run once approval outside approved folders.
It also adds the optional, experimental Echo Vision 1 model and, on Windows x64, the Echo app for voice control of the mouse and keyboard, reached through **Echo / FreeFall** in the top bar; both are off by default. Some Windows ChatGPT-assisted tasks, including the longer approval interval and optional local voice, have been reported as tried on the preceding 2.5.3 line. Other provider routes and complete installed acceptance require their own checks.

The optional **Windows x64 CopilotEve gateway is separately versioned C28**,
pinned to source commit `7e5509054d90ec1260325cb262605cd20c51be84`.
Eve's `REQUIRED_GATEWAY_BUILD` and the pin both require C28; incrementing Eve
to 2.5.4 does not increment the Copilot gateway. Windows candidate packaging
must still verify that exact gateway bundle and installed behavior, including
the gateway's separate Edge authorization. See
[2.5.4 candidate and release gates](docs/release-notes/v2.5.4.md).
A Git tag, CI pass, installer artifact and installed acceptance are distinct.

The [2.5.2 release notes](docs/release-notes/v2.5.2.md) describe the earlier version.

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

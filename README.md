<p align="center">
  <img src="https://github.com/user-attachments/assets/257a650d-d31c-42dd-80e4-2a622e518970" width="960" alt="Eve and her helpers working together" />
</p>

<h1 align="center">ParadigmEve</h1>

<p align="center"><strong>Your goals live here. Your AI is your choice.</strong><br />
Eve is a free app that helps you finish things on your own computer. Tell her what you want done. She works on it with the AI you pick, in the folders you choose.</p>

<p align="center">
  <a href="https://github.com/absol89/ParadigmEve/releases"><strong>Download</strong></a>
  &nbsp;·&nbsp;
  <a href="https://absol89.github.io/ParadigmEve/"><strong>Website</strong></a>
  &nbsp;·&nbsp;
  <a href="docs/setup.md">Setup guide</a>
  &nbsp;·&nbsp;
  <a href="docs/release-notes/v2.5.4.md">2.5.4 notes</a>
  &nbsp;·&nbsp;
  <a href="docs/release-notes/v2.5.3.md">2.5.3 release notes</a>
</p>

<p align="center"><sub>For Windows, macOS and Linux. Open-source beta.</sub></p>

## Version 2.5.4 — release preparation

**The 2.5.4 source is being prepared for `main`; a tag or passing source test is not a published installer.** The app and Chromium Companion source versions are **2.5.4**, with bridge protocol **15**. This includes published 2.5.3, subsequent C32 Echo changes and experimental opt-in Teamwork. Download only files actually attached to a [GitHub Release](https://github.com/absol89/ParadigmEve/releases), and check platform-specific notes before installing.

**Eve Teamwork** is an opt-in experimental capability in 2.5.4, not a promise of fully qualified multi-provider automation. Check **Eve Teamwork** beside the microphone in your Prime chat, then send the task. Ordinary workers must be enabled, but there is no second Teamwork setting. Eve can start with no existing workers. She chooses an assessor/builder, an integration checker and a final reviewer using available configured routes, not measured model rankings. Prime tests the scoped candidate under your permissions. A qualified CLI review requesting changes needs an independent finding check before repair; disagreement stays visible for your decision. A repair cannot silently discard the original criteria, declared files or test. See the [2.5.4 notes](docs/release-notes/v2.5.4.md) for remaining live acceptance gates.

The optional **Windows x64 CopilotEve gateway is separately versioned C28**, pinned to source `7e5509054d90ec1260325cb262605cd20c51be84`. Candidate packaging must verify that gateway and its separate Edge authorization. A source change, installer, CI pass and installed acceptance are separate; see the [2.5.4 candidate and release gates](docs/release-notes/v2.5.4.md).

**Echo C32 (optional integration):** Echo can carry an evolving spoken request through its steps and display what it understood. The Antigravity planner can prepare its next independent session in advance. In Eve's own Prime chat, use the microphone with an empty composer to dictate, review the target and text, then Send, Edit or Cancel. Sending with Teamwork enabled uses the same native workflow as a typed task. The separate Echo C32 download still needs an upstream final-transcript handoff adapter; it does not silently send speech into Prime. No live speedup or installed handoff is claimed. The published 2.5.3 build used the earlier C31 helper.

## From a messy folder to a finished job

Say you have a folder full of receipts and a budget you never get around to.

**1. Say what you want.** "Go through my receipts and show me where the money goes." Ask for a Plan, and you get a checklist that you can both follow.

**2. Choose the folder.** Eve reads the files you share and can save the result next to them. No copying and pasting.

**3. Let her get help.** She can split a bigger job between AI helpers, who each do a part and report back.

**4. Take a break.** Close Eve and come back tomorrow. Your Plan and your saved chats are still there.

**5. Make it a habit.** Schedule it every week. Eve does it while she is open and your computer is awake.

It works the same way for a school project, a house move, a website or a pile of notes.

## Keep the good answers

<p align="center">
  <img src="https://github.com/user-attachments/assets/52033f61-858c-451f-b281-8db8416daa23" width="860" alt="A useful reply in a conversation is pinned and appears in the Saved Pins list" />
</p>

A great answer is easy to lose in a long chat. **Pin** it, and you can find it again.

Put Pins about the same topic in a **Thread**, such as "Kitchen renovation". Next time, give Eve the Thread and she has the background. You don't have to explain it all again. When you have many Threads, group them in a **Quilt**.

## Your language, your voice

<p align="center">
  <img src="https://github.com/user-attachments/assets/f4413df8-3d76-4305-82a1-f94102c99d25" width="860" alt="Eve's Plans list next to the language menu, with 30 languages in 33 options" />
</p>

Choose from **33 interface languages** (English plus 32 translation catalogs). Don't feel like typing? Speak, check the text, and send it.

**Echo** (beta) goes a step further on Windows. Ask, and this optional helper uses the mouse and keyboard for you, for example to open a file or type a note. Echo can ask for your permission and waits 60 seconds for an answer.

## Your AI, your computer

Use **ChatGPT**, **Gemini**, **Microsoft Copilot** or **OpenRouter**, or run a model on your own computer with **Ollama** or **llama.cpp**. If you switch, your Plans and Pins stay.

### Which plan do I need?

Eve is free. Your AI service sets its own prices and limits. One of the first five is enough to start:

| Service | We recommend | Good for |
| --- | --- | --- |
| **ChatGPT** | Plus or better | The full Eve experience. A Free account is enough for a small Echo demo. |
| **Google** | Google AI Pro or better | Chatting with Gemini through Google's Antigravity, signed in with your Google account. |
| **OpenRouter** | Pay as you go | The quickest start, with many models behind one key. |
| **Ollama** | Ollama Cloud, or free on your own computer or custom endpoint | Open models. Your own computer needs enough memory for them. |
| **Microsoft Copilot** | A personal or business account (restrictions may apply) | Copilot chat inside Eve on Windows, with Auto, Quick and Think. |
| **Claude** | Pro or better, as an extra | A second opinion from Claude Code, based on settings. |

Pick a recent model that can use tools. If you're unsure, start with the one your service suggests. Letting Claude steer Echo needs a separate Anthropic API key, which is billed by use.

### What works on my computer?

| | Windows | macOS | Linux |
| --- | :---: | :---: | :---: |
| Chats, files, Plans, Pins and schedules | ✓ | ✓ | ✓ |
| Terminal for code, builds and Git | ✓ | ✓ | ✓ |
| Eve can use the mouse and keyboard | ✓ | ✓ | – |
| Microsoft Copilot | ✓ | – | – |
| Echo (beta), with an 8 GB graphics card | ✓ | – | – |

Copilot and Echo need a regular (x64) Windows PC. Echo's screen model is for non-commercial use. So far, Eve has been used most on Windows.

## You stay in control

- **Your folders:** Eve's file tools open only the folders you approve.
- **Your permission:** mouse and keyboard control and the terminal are off until you turn them on. Terminal commands can reach beyond your folders.
- **Your history:** chats, Plans and Pins are saved on your computer. You can turn chat recording off.
- **What leaves your computer:** your messages and the files Eve needs go to the AI service you chose. Echo can also send a picture or description of your screen. A model on your own computer keeps your chats there.
- **Optional extras:** Echo / FreeFall and speech models install separately, and do not activate unless you complete a setup.

[Privacy and security](SECURITY.md)

## Get started

1. **[Download Eve](https://github.com/absol89/ParadigmEve/releases)** for your computer. It may show a warning, because the installers are not signed yet.
2. **Pick your AI.** OpenRouter is the quickest: create a key on its website and paste it in. ChatGPT takes a few more steps, with a browser extension and an account that allows custom apps. Eve guides you.
3. **Choose a folder** under **Settings → Workspace**.
4. **Try a first message:** "Look through this folder and suggest a 3-step plan to tidy it up. Don't change anything yet."

Stuck? See the [setup guide](docs/setup.md) or [ask a question](https://github.com/absol89/ParadigmEve/issues).

## For developers

Eve can edit code, run builds and Git, split work between helpers and connect to MCP tools such as Playwright and Blender. The app is open source under the [MIT License](LICENSE).

[Features and limits in detail](docs/features-and-limits.md) · [Changelog](CHANGELOG.md) · [Improve a translation](docs/features-and-limits.md#help-proofread-the-new-translations) · [Contribute](CONTRIBUTING.md)

ParadigmEve builds on the open-source [Chat-on-Steroids](https://github.com/totec448-spec/chat-on-steroids) project. Thank you to everyone who tests and contributes.

<p align="center"><sub>ParadigmEve is independent and is not affiliated with or endorsed by OpenAI, Microsoft or Google. ChatGPT, Copilot, Gemini and Antigravity are trademarks of their respective owners.</sub></p>

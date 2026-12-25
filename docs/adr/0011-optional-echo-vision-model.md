# 0011: Echo Vision 1 is an optional download that Eve drives itself

Status: accepted, experimental

## Decision

Eve can run Echo Vision 1 on the user's own computer, to describe an image or find something in it.
It is off until the user accepts a notice and presses Download in **Settings → Echo Vision 1**.

- **Weights stay outside Eve.** They are downloaded from Hugging Face to the user's data folder. Eve never bundles
  or re-hosts them. Eve treats them as research and non-commercial use only, whatever the model page says at the
  time, because the terms of some training data are unclear.
- **Everything is pinned.** `src/main/echo-vision-manifest.json` fixes the Hugging Face revision, the llama.cpp
  release and the size and SHA-256 of every file. Accepting the notice counts only for that revision. A file that
  does not match is deleted. An interrupted download continues from its `.part` file.
- **Eve's own code drives the model.** The prompt, the 1280-pixel image width and the 0–999 answer grid follow the
  MIT-licensed `eve` branch of `absol89/echo`. No Echo updater or installer is included or started.
- **The server is private.** Upstream `llama-server` listens on a random `127.0.0.1` port with a random key for each
  start, in offline mode and without its web page. Eve stops it on Stop and when Eve quits.
- **Eve's own panel only looks.** It returns text or a position. It does not click or type, and no chat or worker
  uses it yet. Clicking and typing belong to the Echo app below.

## The Echo app

Talking to Echo while it uses the mouse and keyboard is the point of Echo, so the `eve` branch keeps that on by
default. Risky steps ask first and Esc twice stops it. The user shares the PC with Echo: their mouse and keyboard never
pause a task. Echo borrows the pointer for a click and puts it back, moved on by what the user's hand did meanwhile, and
first waits until the user finished typing two seconds ago. Echo keeps to its own window: when the user has another one in
front, it brings its window forward in such a pause, does the step and gives the user's window back. If the user typed or
clicked in Echo's window after the picture a typed step was planned on, Echo looks again. Known limit: a key pressed at the
moment Echo's window is in front can land there. Eve treats Echo like FreeFall:
a separate app with its own process and safety stops, not code inside Eve.

- `scripts/build-echo-app.py` assembles one archive from the pinned `eve` commit, a locked Rust build, the python.org
  embeddable Python and the packages in `scripts/echo-app-python.lock`. It runs no installer and changes no registry
  or `PATH`. It also copies Echo's licence texts and `docs/licenses/echo-app`: lxml's Windows build contains libiconv
  (LGPL 2.1), and its own package names that licence without the text.
- The archive is a pre-release on `absol89/echo`. The manifest pins its release tag, size and SHA-256. Eve downloads
  that exact asset, or takes the same file from disk, accepts no other file, unpacks it into the user's data folder
  and starts `Echo.exe` directly. A new `eve` commit needs a new build, a new release and a new pin.
- Eve starts Echo only when the user ticks the control notice and presses Start, and passes it none of the keys in
  Eve's own environment. Echo still reads keys that the user saved in Echo or in their Windows user environment.
- Echo gets a hard link to the model and a copy of the llama.cpp runtime that Eve already downloaded, and shares the
  Parakeet speech model with FreeFall.
- Eve's own panel and Echo each load the model, and an 8 GB card holds it once. Starting Echo therefore stops the panel's
  server first.
- Echo always uses the first graphics card in llama.cpp's list, which on some laptops is the processor's own graphics. Eve
  then sets `GGML_VK_VISIBLE_DEVICES` for Echo, after checking that only the chosen card stays visible. If the check fails,
  Eve sets nothing.
- Echo's live screen stream needs its own cache on the card. On a card with less than 10,000 MiB Eve starts Echo with
  `ECHO_LIVE_STREAM=0`, which measured about 650 MB less on an 8 GB GTX 1070 (6,962 to 6,308 MB for the model server).
  It also sets `GGML_VK_ENABLE_MEMORY_PRIORITY=1`, which asks the driver to move other programs' memory off the card first.
  This is a request: neither Windows nor Linux lets a program reserve graphics memory.
- Only the user opens the microphone: by holding AltGr+Space, which listens for at most 60 seconds, with the microphone
  button, or with Live, which listens all the time. A short tap on AltGr+Space opens the box to type in, and a typed request
  never opens the microphone. The pinned Echo has no code that turns Live on by itself, however it is started, and
  Live stays off when its brain restarts. Eve still sets `ECHO_BAR_NO_AUTO_LISTEN`, which older builds need.
- A second `Echo.exe` hands over to the first and exits. The first may belong to an earlier run of Eve and hold a dead
  planner address, so Eve waits two seconds and reports an early exit instead of saying that Echo was started.
- Echo shows its answers as text. With its voice installed it also reads them aloud; see below.

## Echo's voice

Echo reads its answers aloud with Supertonic 3, in the language of the answer. The words are on the screen first, and Echo
stays silent in a language the model does not speak, such as Maltese or Chinese. Its older Kokoro voice needs a GPL
phonemizer package and stays left out.

- **Optional, after the licence.** The guide and **Settings → Echo** offer the voice once Echo is set up. Nothing is
  downloaded until the user accepts the licence, BigScience Open RAIL-M. It allows passing the model on, also commercially,
  if its rules for use bind every user and the licence and notice come along, so both files are part of the download.
- **Fixed files.** Supertone ended the project, so the files are kept in release `voice-supertonic-3` of `absol89/echo`,
  unchanged from the pinned revision. `src/main/echo-vision-manifest.json` fixes the size and SHA-256 of each one. Eve fetches only
  voice F1, about 400 MB, into `local-models/echo-voice` in user data. "Remove Echo" removes it too.
- **Handed over at start.** Eve passes the folder and her own language to Echo (`ECHO_VOICE_DIR`, `ECHO_VOICE_LANG`). The
  language decides only where the words of an answer do not. An Echo that is already running gets its voice at the next start.
- **On the computer.** The model runs on the processor inside Echo's speech service, about 0.5 GB of memory. Text never leaves the
  computer for it. "Speak answers" in Echo's menu turns it off and on, also during Live.
- **Platforms.** The Echo app is Windows x64 only, so the voice is offered only there. The model, ONNX Runtime and the
  `supertonic` package also run on macOS and Linux.

## Where the user finds it

FreeFall on Windows has no voice or approval prompts yet, so on Windows x64 its top bar button leads to Echo until it does.

- The button reads **Echo / FreeFall**. The dialog opens on Echo, and FreeFall's own steps are in a collapsed preview section
  below. FreeFall's files are checked only when that section is opened. Elsewhere the FreeFall button and dialog are unchanged,
  apart from one line saying that Echo is Windows-only.
- One button does the next needed step: download the model, set up Echo, allow the mouse and keyboard, start Echo. The order comes
  from what is on disk, so a half-finished setup continues where it stopped.
- The notice and the permission are never ticked for the user, and the permission is asked again each time the dialog opens.
  Pressing the button too early moves the focus to the missing tick instead of doing nothing.
- The graphics card can only be read with the small llama.cpp program, which is downloaded first. If the card is too small, the
  large model download stops there until the user ticks a second box.
- **Settings → Echo** keeps every separate control and links to the same dialog.

## Planning through Eve

Echo needs a language model to choose each next step. Eve already has signed-in chat providers, so Echo asks Eve
instead of a paid API. An API key of the user's own stays possible in Echo's menu.

- The planner only chooses steps. Echo Vision finds the spot on the screen, and Echo moves the mouse and types.
- `src/main/echo-planner.ts` listens on a random `127.0.0.1` port. Each start of Echo gets its own random token in its
  environment, compared in constant time and dropped when that `Echo.exe` exits. Requests with another `Host` or any
  `Origin` header are refused.
- Eve accepts four kinds of request: plan, interpret speech, answer a question, and check whether a task is done. Each
  answer must match a strict JSON schema. A malformed answer is asked for once more, then Echo stops with a message. Eve
  never guesses and never switches to another provider. Both tries share one deadline, and Eve cancels when Echo does.
- ChatGPT uses the existing Temporary Chat lane with the Goal helper's model and reasoning. Echo never lowers them by
  itself, because a model change needs the user's consent. Screenshots are kept in memory only until the answer arrives.
- Before asking ChatGPT, Eve checks that the browser extension is connected. With the Eve browser open she waits up to
  20 seconds for it and opens no tab; with the browser closed, or on systems where Eve cannot see the window, she opens it
  and waits up to a minute. Then Echo gets a message that names the extension page. An extension without permission for
  Eve's ports can never report its version, so the app can only judge by the open window and the missing connection.
- Until ChatGPT has listed the account's models, the planner sends no model or reasoning choice. A new or Free account may
  not offer the configured one, and the request would fail on it.
- A Temporary Chat is proved by the toolbar's visible icon, never by its label or the address. ChatGPT has used three:
  `chat-temp-checked`, a drawn four-path icon and `codex-icon-incognito-fill`. The same icon without `fill` means off.
  It is checked only before sending: afterwards ChatGPT shows "Save chat" in its place.
- Screenshots go into the message box's one photo field that is not the camera (`capture`). With more than one left, Eve
  refuses. Labels are translated and ids are generated, so neither is used.
- A Free account may upload only a few pictures a day. Eve treats an account without a readable model picker as Free and
  answers `text_mode_required`, so Echo Vision describes the screen instead. If a paid account does not take a screenshot,
  the same answer makes Echo repeat that step as text, and Eve tries pictures again after an hour.
- The code block around an answer may carry any label. The JSON inside is checked in full.
- ChatGPT stores a sent message as Markdown: `https\://…`, or `[address](address)`. For the exact new message, Eve accepts the
  stored text with those undone. The text shown on the page never overrides what ChatGPT stored. A link whose label and address differ is not undone.
  Backslashes are left out of this comparison on both sides: ChatGPT adds them as escapes, and a Windows path such as
  `D:\` at the end of a line cannot be told apart from an escaped line break.
- In a Temporary Chat that Eve opened for a plan, a message box whose text, editor or files look changed no longer stops
  her before Send. That check stopped real plans on a Free account although nobody had touched the box. The tab is Eve's
  own, so there is no draft of the user's to protect, but text typed into that box is sent along. Eve still requires the
  same page, chat and Temporary Chat address, checked in the extension without a model, and she still recognises the sent
  message before she reads an answer. The log names what looked changed, with counts only. Ordinary chats keep the check.
- ChatGPT moves a sent Temporary Chat to its own address, before or after the message appears. The plan follows the first
  address and is given up at a second one.
- Echo itself adds the last five requests to each request, for at most 30 minutes and only from its memory, so "write this"
  works with every planner and Eve stores no history. Eve passes the text on whole, up to 60,000 characters plus 60,000 of
  instructions, refuses more instead of cutting it, and never logs it.
- Every request gets a new Temporary Chat, and Eve closes its tab once the request has ended: answered, failed, cancelled or
  timed out. Reusing one chat would carry earlier steps along. The extension keeps the tab it opened for a request, and the
  address ChatGPT gave that chat, until the tab is closed; only that record allows closing, never an address alone. The page
  must agree: at most the one message, no answer still being written, no text or files that Eve did not put there, and no
  click or key press from the user in that page. The record outlives an extension restart. A failure reaches the app's
  log before its page may close. If it is the last tab of the browser's only window, Eve first opens an
  empty tab there, because closing it would close the browser she needs for the next plan.
- Claude Sonnet 5.6 plans through Anthropic's API with the user's own key, and only when the user picks it. It gets
  screenshots. Anthropic does not let other apps route requests through a Claude plan, so Eve does not use the Claude
  Code sign-in here. The key lives in the OS credential storage and goes only to `api.anthropic.com`; an address or token
  in the environment is ignored. A refusal, a cut-off answer or an empty balance stops Echo with a message. Anthropic's
  server-side fallback stays off, because another model would plan without the user's choice. Echo's instructions are
  marked for caching, and the log shows the token counts of each step, never the key or the content.
- OpenRouter plans with the key already saved in Eve for its other uses, and only after the user picks OpenRouter and a
  model for Echo, because each step spends that credit. Eve chooses no model. Sonnet 5.6 is listed first, batch models are
  left out, and models under `anthropic/` get the caching mark that OpenRouter passes on. Both paid routes stay: some
  Claude plans include API credit, and OpenRouter needs no second account for people who already use it.
- ChatGPT, Claude, and Ollama or OpenRouter models that report `vision` get screenshots. Antigravity, Copilot, llama.cpp and other Ollama models
  get a text description that Echo Vision writes on the computer, because Eve's paths to them carry text only.
- The user can choose how Echo shows the screen: automatically (the rules above), as screenshots, or as a text description
  that keeps pictures on the computer. The choice is stored with the planner and absent means automatic. Screenshots on a
  Free account are tried despite the few uploads; a failed one still means an hour of text, and picking screenshots again
  ends that hour. A provider or model that takes no pictures never gets one, whatever is chosen.
- Eve accepts only the command names Echo 1.0.5 knows, in their exact form. Anything else counts as a malformed answer.
  Eve does not decide what is risky. Echo sorts the steps into three groups:
  - Asked once, when Echo starts, and valid until it closes: reading and finding files, scripts that only look but can read
    files, and closing programs. There is one question per start, because asking at every file interrupts the work and
    never asking sends file contents to a provider unnoticed. Echo keeps the answer in memory only. After "Ask each time", or
    no answer within 2 minutes, it asks at every such step.
  - Never asked: the text of web pages and of the window Echo works in, public web pages, the file names in a folder,
    information about the PC, which windows are open, and scripts that only calculate.
  - Always asked, also after a yes: passwords, cards, signatures, payments, sending, deleting, making or changing files,
    scripts that write, closing something with unsaved work, and shutting down.
- A `menu` line becomes ordinary clicks, which pass Echo's normal check. A new command may be added to Eve only after
  checking that Echo asks where it should.
- Echo's `read` command takes the text of the page or document in front, including parts that are not visible, and sends
  it to the chosen provider with the next step. `file.list` does the same with the file names of a folder. Echo also reads
  a web page by itself, at most once per request, before it answers with a figure from a page it has not read since its
  last action. `file.read`, `file.find` and `web.read` send what they read in the same way. The settings and the guide say
  what is read without a question and what the question at the start covers, before the user allows control.
- Echo goes by the window the request names, on any screen, because the window in front is often another one. Before each
  plan it lists up to 12 open windows as text: program, screen, minimized or mostly covered. A title can be private, so apart from the front window's it goes
  along only when the request names that program or a word in the title. Password managers are left out, and private browser
  windows and windows that keep out of pictures are listed without a title. The picture still shows one screen.
- A line holds at most 2,000 characters. Lines that carry a script, a file's text or a list of clips may hold 14,000,
  because Echo takes scripts of up to 12,000. Line breaks inside them are escaped, so no second command can hide there.
  The request text may be 60,000: four page readings, notes and a screen description came to about 53,000. "Continue"
  after the user took over adds a summary of the steps before the pause. Eve's branch of Echo keeps that to 12,000,
  because upstream's version grew past the limit.
- Antigravity runs without a project, without tools and with every permission request declined.
- Echo's check of each single click stays offline. Only the check that a whole task is done goes through Eve.
- Typed requests and push to talk work with Live off. Echo then plans on the same path as Live with the microphone closed.
  The older path without Live asks the planner for pixel positions, which chat models get wrong, so Echo never uses it with Eve.

## When Windows starts Echo

Echo's menu has its own "Start with Windows". Started that way, Echo does not get the address it plans through. Eve
cannot change that from outside, so it warns in the guide and in Settings. The entry may also point to an older Echo,
which can turn the microphone on by itself. Eve tells them apart by the folder, named after the pinned archive's hash, and
mentions the microphone only for an older one. It only reads the `Echo` entry in the user's own startup list and whether Task Manager has turned it off.
It never changes or removes the entry, because the user may have made that choice on purpose. The warning disappears
once the entry is off.

## When Echo outlives Eve

Echo runs on when Eve closes, but its planning address belongs to the Eve that started it. At startup, and when Start Echo
finds a running one, Eve looks for programs in the Echo folder she set up. If she did not start them, a bar at the top
offers Restart Echo. She never closes Echo by herself: it may be working, or plan with its own key.

Restart asks Echo's window to close, as its taskbar button does. What still runs in that folder after 15 seconds is ended,
because a leftover brain would hand its old address to the new Echo. An Echo installed elsewhere is not found or touched.
Once Eve is closing, she no longer starts Echo. A later Echo could pick up a new address by itself.

## Platforms

| Computer | What is offered |
| --- | --- |
| Windows x64 | Vulkan build |
| Linux x64 (Debian, Ubuntu) | Vulkan build; the user installs the driver, Eve never runs `sudo` |
| Mac with Apple silicon | Metal build, not yet tested on a Mac |
| Intel Mac, Windows or Linux on ARM | Not offered |

The Echo app, with voice, mouse and keyboard control, is Windows x64 only. Elsewhere the panel says so.

The Q4 model needs a graphics card with 8 GB of its own memory. Memory shared with the processor does not count,
although Vulkan reports it. With less, the user must tick a second box, and llama.cpp decides what fits on the card.

## Taking a new version

Nothing follows a branch. When Echo's `main` moves, review the difference, merge it into the `eve` branch by hand,
and then change the pinned commit in the manifest. A new model revision gets the same treatment: read its licence and
files, then update the revision, sizes and hashes together.

## Limits

- If Eve is killed rather than closed, `llama-server` can keep running until the user ends it.
- After download, starting the model checks file sizes, not the full 5 GB hash. Download checks the hash.
- The panels are localized in every language Eve offers. The translations are machine-made and have not been reviewed by
  native speakers.
- Echo's own window and menu are in English, so the translations keep "Live conversation" and "Start with Windows" as they
  appear there. Messages Eve sends to Echo while it plans, and details a provider reports, are also in English.
- `test/echo-vision.test.ts` covers pins, verification, consent, platforms and answer parsing. It does not load the model.
- `test/echo-planner.test.ts` and `test/echo-planner-providers.test.ts` use fake providers. No real provider, no upload to a
  Temporary Chat and no real step time has been measured.

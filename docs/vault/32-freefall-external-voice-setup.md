# 32 — FreeFall tab: independent external voice setup, 2.5.3

Back to [Vault index](README.md).

## On Windows x64, Echo comes first

The top-bar button reads **Echo / FreeFall** there, and its dialog opens on Echo's guided setup. The FreeFall steps
described on this page are in a collapsed preview section below it, and are checked only when that section is opened.
On Linux and macOS the button and dialog are still FreeFall's, with one line saying that Echo is Windows-only for now.
See [ADR 0011](../adr/0011-optional-echo-vision-model.md).

## Separation of authority

Eve's top-bar **FreeFall** tab supersedes the former **Local Voice (test)** tab.
Its primary purpose is setting up an already-specialized independent application,
not recreating voice chat, speakback or desktop control in Eve. The older
Whisper → local Ollama/llama.cpp → Supertonic experiment is retained only
behind a collapsed **Older local voice experiments (advanced)** disclosure;
opening FreeFall checks external setup, not the old local Ollama/voice servers.
Eve's separate chat microphone button remains unchanged. Freefall is a separate
third-party application, **not an Eve tool/worker, embedded runtime or provider**.
The FreeFall setup controls are an optional assistant on Windows x64/Linux x64:
they can check for executables on PATH. The explicit verified installer download
button is available for the latest stable **Windows x64 MSI** only; Linux shows
the upstream AppImage guide without an unverified binary or client preview.
On direct human clicks, supported systems may still download or import the
independently verified Parakeet model files. The setup never
executes, installs, silently updates or configures Freefall, starts desktop
control, approves a shell command, or grants microphone, screen and computer
permissions. The user manually installs Freefall and selects its providers,
speech recognition and speak-back options inside Freefall. Freefall itself may
send screenshots/voice to the model providers it has configured; model
selection and disclosure belong to Freefall's separate setup.

## Guided setup and operating limits (2.5.3)

The renderer provides up to four numbered stages: **planner
credentials**, **installation/OS guide**, **optional downloads/model import** and
**typed dry-run preview** (Windows only). Each visible stage retains its latest result or error,
including actionable recovery text, and offers an explicit Copy result button.
Copy operations do not erase earlier results. Check, download and import still
serialize existing main-process operations. Closing the dialog explicitly
cancels an active download; the Settings buttons are disabled during a download
to prevent opening Settings from silently invoking that cancellation.
Nothing runs Freefall or requests desktop/audio permission.

Step 1 uses the existing `state:get` response's **presence-only** `hasGoalKey`
field. It displays no key bytes and links into Eve's existing **Settings →
Agents & automation → API provider** input. The saved OpenRouter key remains
encrypted in Eve's own secret store and never reaches the FreeFall renderer,
Freefall config or child-process environment through this feature. Actual
credential injection into a **verified, user-owned** Freefall brain requires
a separately designed consent-bound, process-only launch implementation; none
is currently authorized or implemented. An encrypted Eve key being present is
not proof that Freefall itself has planner credentials.

Step 2 exposes the pinned official upstream Windows client README at
`https://github.com/walidboulanouar/freefall/blob/v0.3.0/clients/windows/README.md`
only after `freefall:status` confirms `win32` as the supported OS. For Linux,
it links the official v0.3.0 project README, which contains Linux AppImage
instructions; there is no verified standalone `clients/linux/README.md` at that
revision. Linux does not display a Windows or invented Linux executable command
or the verified-Windows-MSI button. Unsupported, failed, or rejected status
rechecks clear the previously exposed guide and client preview, including its
Copy command affordance.

Step 4 is available only after a successful Windows status check, with
`ws://127.0.0.1:8766/v1/session` as its sole client loopback template; 8765 is
reserved by Chat-on-Steroids in this environment and is never offered. The
pinned Freefall v0.3.0 Windows client README (**Packaging**, **Started by hand**,
**The brain proves it is ours**) documents that an installed `freefall-windows`
client starts **and verifies ownership of its bundled brain** when its `--brain`
address has no listener. Starting `freefall-brain.cmd` manually in advance
bypasses that ownership check and the upstream named-hosted-only defaults;
therefore the normal setup must not recommend prestarting a brain. Before
using the Windows preview, the human must leave port 8766 free, stopping any
existing service on that port (including optional Freefall **HTTP MCP**).
Eve does not probe, launch or stop either service. The sole copyable manual
terminal entry point is the existing typed Windows dry-run command:
`freefall-windows --brain ws://127.0.0.1:8766/v1/session --mode dry-run --private notepad --text "Describe what is visible"`
after the user opens Notepad, to limit the eventual capture scope. This is
user-run terminal text, never an Eve action. It must not be represented as
running, or as proof of a functioning voice hotkey. Linux users
receive the pinned official AppImage instructions only; no invented
`freefall-linux` command, Notepad preview, or unverified binary.

The verified pinned Parakeet cache is independent of Freefall's speech runtime.
`freefall:status` checks the four model files by size/hash, not Python/ONNX
runtime health. A ready cache therefore **never** enables or claims a working
STT session. The renderer explains that the user must verify Freefall's own
`speech-model status` and explicitly select `--stt parakeet:v3` in a separate
Freefall session (or a supported upstream Voice UI) *only once both the model
and runtime are ready*. The 2.5.3 setup does not edit Freefall's installed
files or `config.toml`, hand off a key, or launch Freefall. A future integrated
STT selector requires an upstream-supported readiness check and proven runtime
before it could be safely enabled.

The guided setup audits 21 currently used message and copy-feedback keys in
every existing non-English locale catalog (32 catalogs in addition to the
English source), including the Windows client-owned 8766 brain explanation.
Review with native speakers before shipping; the machine-authored translations
are subject to the same full catalog and placeholder checks as all other strings.
Focused renderer cases live in `test/freefall-parakeet-renderer.test.ts`, and a
read-only, offline locale/source contract check lives in
`test/freefall-ui-contract.cjs`. These checks do not replace TypeScript, Vitest,
the strict locale audit or live acceptance on the target OS.

This boundary is important under C9: the default **Run programs** switch remains
Off, no process-tree containment is qualified, and an external installer
must never become an approval-bypassing model-originated command. Eve's
existing Workspace picker is the only project folder authority; this feature
does not add another project-folder picker. Model downloads are a narrow,
explicit app-owned user cache operation and not general filesystem tool access.

## Verified downloads, licensing and language scope

- Freefall repository: https://github.com/walidboulanouar/freefall (MIT, 2026
  contributors). The Windows-only **Download latest Freefall** UI action reads
  the GitHub **latest stable release**, requires the Windows x64 MSI,
  validates the release version, canonical asset URL, expected size and GitHub
  published SHA-256 digest, and streams bytes into
  `<Eve userData>/external-setup/freefall/<version>/`. Existing matching
  downloads are reused. Files are never launched automatically. A release
  with no proper digest is refused, rather than silently accepting a newer,
  unverified package. Linux users are directed to the official v0.3.0 AppImage
  README, and Eve does not offer a Linux binary download through this UI.
- Parakeet TDT 0.6B v3 is a 25-European-language local speech recognition
  model by NVIDIA, **CC BY 4.0**. Original:
  https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3 . INT8 ONNX conversion:
  https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx .
  The model's source is pinned to the historical immutable revision
  `676e7dfc730a954fba4463b3c03611ab513fa273`, matching the expected
  four sizes and SHA-256s in Freefall 0.3.0. This avoids Freefall's 0.3.0
  broken `36f28...` revision (404 on December 18, 2026) without forking
  or redistributing its program. Eve application installers never include the
  weights or fetch them during installation or startup. On supported setup
  targets (Windows x64 and Linux x64), FreeFall first checks for a verified
  existing cache at `~/.freefall/models/parakeet-tdt-0.6b-v3-int8/`. If valid,
  it is reused without fetching or importing the archive again.
- To populate or recover the cache, users explicitly choose either the FreeFall
  tab's model download or offline ZIP import. The independent asset is
  [parakeet-tdt-0.6b-v3-int8-676e7dfc.zip](https://github.com/absol89/ParadigmEve/releases/download/v2.5.1/parakeet-tdt-0.6b-v3-int8-676e7dfc.zip),
  expected on the v2.5.1 release page once uploaded. An offline user can
  transfer the ZIP and select it through Eve's file picker. Do not manually
  extract it into the cache. Both routes require the exact 670,482,185-byte
  archive with SHA-256
  `cf183266c1eb4e30ffc95fb1137b802fa50cc3e8c3e3d0455faf9415fc6af19a` and
  validate the four pinned files (670,480,073 bytes in total). The manifest
  records each file's size and hash. An unavailable or mismatched asset does
  not justify trusting another download or overwriting conflicting cache files.
- The model pack contains attribution to NVIDIA and the ONNX converter with
  [CC BY 4.0 license terms](https://creativecommons.org/licenses/by/4.0/legalcode),
  retained alongside verified cache files. It does not install, execute or
  configure Freefall, select a provider, or grant microphone/screen/computer
  permissions. No model binaries are committed to Git.
- Parakeet is an optional **Freefall speech-to-text** setup, not a new
  direct Eve voice transcriber. The two apps' voice capture, providers,
  TTS and permissions do not become shared. Freefall's Windows/Linux desktop
  control remains upstream preview functionality, not a supported Eve
  automation backend.
- Cancellation aborts active network requests and incomplete temporary
  files; verified earlier files are kept for a resumable retry.

Evidence and limits: package smoke checks the loose resources and app archive
for absence of Parakeet on every target, without removing the native
transcription runtime. Download/archive/cache checks and package smoke are
separate. Until a candidate build and smoke have completed, these are
source-level requirements, not installed proof.
Model audio accuracy, Windows Freefall interoperability and desktop control,
and Linux Wayland/X11 behavior require separate target-platform acceptance.

## Speech languages and UI localization

NVIDIA's [Parakeet v3 model card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
names 25 ASR languages: Bulgarian, Croatian, Czech, Danish, Dutch, English,
Estonian, Finnish, French, German, Greek, Hungarian, Italian, Latvian, Lithuanian,
Maltese, Polish, Portuguese, Romanian, Slovak, Slovenian, Spanish, Swedish,
Russian and Ukrainian. The exact speech-to-UI locale mapping is tracked in
`src/shared/parakeet-ui-locales.json`.
Eve maps all 25 supported Parakeet speech languages to selectable UI locales.
The app has 33 selectable UI languages in total, including English and all
regional variants. European Portuguese and Spanish remain distinct from the
Brazilian and Latin American catalogs.

The FreeFall setup and legacy voice dialog use the existing Eve i18n catalog
for static text, accessibility labels, permission notices and runtime messages.
Paths, model names, transcripts, responses and external diagnostics remain data
and are not translated. Changing language refreshes visible UI messages without
restarting a download, changing settings or accessing the microphone.

Run `npm run audit:parakeet-locales` to validate all UI catalogs, picker
entries, placeholders and the FreeFall source string inventory. Candidate
preflight runs the same check through `npm run audit:locales -- --strict`.

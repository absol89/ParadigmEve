# 32 — FreeFall tab: independent external voice setup, 2.5.1

Back to [Vault index](README.md).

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
it can check for executables on PATH and, on direct human button clicks only,
download the official latest stable Windows MSI or Linux AppImage. It never
executes, installs, silently updates or configures Freefall, starts desktop
control, approves a shell command, or grants microphone, screen and computer
permissions. The user manually installs Freefall and selects its providers,
speech recognition and speak-back options inside Freefall. Freefall itself may
send screenshots/voice to the model providers it has configured; model
selection and disclosure belong to Freefall's separate setup.

This boundary is important under C9: the default **Run programs** switch remains
Off, no process-tree containment is qualified, and an external installer
must never become an approval-bypassing model-originated command. Eve's
existing Workspace picker is the only project folder authority; this feature
does not add another project-folder picker. Model downloads are a narrow,
explicit app-owned user cache operation and not general filesystem tool access.

## Verified downloads, licensing and language scope

- Freefall repository: https://github.com/walidboulanouar/freefall (MIT, 2026
  contributors). The explicit Download latest Freefall action reads the GitHub
  **latest stable release**, requires the Windows x64 MSI or Linux x64 AppImage,
  validates the release version, canonical asset URL, expected size and GitHub
  published SHA-256 digest, and streams bytes into
  `<Eve userData>/external-setup/freefall/<version>/`. Existing matching
  downloads are reused. Files are never launched automatically. A release
  with no proper digest is refused, rather than silently accepting a newer,
  unverified package.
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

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
  or redistributing its program. The **Windows x64 installer bundles** four
  checksum-verified model files (670,480,073 bytes in total) from the ignored
  `resources/packaging/parakeet/win32/x64/` stage. `scripts/package.mjs`
  runs `scripts/prepare-parakeet-bundle.mjs` before electron-builder; it
  refuses a Windows x64 package if the pinned source files are missing,
  truncated or mismatched. The tracked
  `scripts/parakeet-bundle-manifest.json` records each exact size, SHA-256,
  revision and license; model binaries themselves are not checked into Git.
  The packaged files reside at `process.resourcesPath/parakeet-v3/` and are
  verified again during the packaged-runtime smoke test.
- On first launch of the Windows x64 packaged app, Eve provisions verified
  model files from its installed resources into the user cache expected by
  Freefall's Python STT:
  `~/.freefall/models/parakeet-tdt-0.6b-v3-int8/`.
  This provisioning is a local copy with file integrity checks and
  `PARADIGMEVE-ATTRIBUTION.txt` beside the model files; users do not need a
  670 MB model download after a successful Windows x64 installation. The
  separate opt-in downloader remains useful for Linux x64 and recovery of
  missing cache files: it skips matching files, streams with size/SHA-256
  checks, atomically renames each file and writes attribution. If upstream
  removes this revision, future downloads may fail; previously verified
  cached and packaged files remain usable.
- Windows arm64, Linux and macOS installers contain no Parakeet model files.
  The Windows x64 bundle does not install, execute or configure Freefall,
  choose its model provider, or grant microphone/screen/computer permissions.
  The attribution credits NVIDIA and the ONNX converter and links CC BY 4.0
  license terms: https://creativecommons.org/licenses/by/4.0/legalcode .
- Parakeet is an optional **Freefall speech-to-text** setup, not a new
  direct Eve voice transcriber. The two apps' voice capture, providers,
  TTS and permissions do not become shared. Freefall's Windows/Linux desktop
  control remains upstream preview functionality, not a supported Eve
  automation backend.
- Cancellation aborts active network requests and incomplete temporary
  files; verified earlier files are kept for a resumable retry.

Evidence and limits: unit tests cover release choice, corruption refusal,
redirection safety, cache reuse, user opt-in and no automatic microphone/agent
launch. The Windows x64 package contract additionally requires four matching
file hashes/sizes, the pinned manifest and attribution; other platforms are
checked for absence of bundled model files. Until a candidate build and smoke
run have completed, those are source-level requirements, not installed proof.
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

# 32 — FreeFall tab: independent external voice setup, C10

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
  The opt-in model downloader pins the historical immutable revision
  `676e7dfc730a954fba4463b3c03611ab513fa273`, matching the expected
  four sizes and SHA-256s in Freefall 0.3.0. This avoids Freefall's 0.3.0
  broken `36f28...` revision (404 on December 18, 2026) without forking
  or redistributing its program. Successful files are cached in the location
  Freefall's Python STT uses by default on Windows/Linux:
  `~/.freefall/models/parakeet-tdt-0.6b-v3-int8/`.
  Downloads skip already-verified bytes, stream with size and SHA-256
  enforcement, atomically rename each file, and write attribution/CC BY 4.0
  license URL alongside them. Model bytes are **not shipped** with Eve.
  If the upstream historical revision is removed too, the first download
  will fail clearly; a previously downloaded cache can still be used.
- Parakeet is an optional **Freefall speech-to-text** setup, not a new
  direct Eve voice transcriber. The two apps' voice capture, providers,
  TTS and permissions do not become shared. Freefall's Windows/Linux desktop
  control remains upstream preview functionality, not a supported Eve
  automation backend.
- Cancellation aborts active network requests and incomplete temporary
  files; verified earlier files are kept for a resumable retry.

Evidence and limits: unit tests cover release choice, corruption refusal,
redirection safety, cache reuse, user opt-in and no automatic microphone/agent
launch. These are **source** checks; model audio accuracy, Windows Freefall
desktop control, installed Freefall interoperability and Linux Wayland/X11
behavior require separate live acceptance on their target platforms.

## Twenty-five speech languages are not twenty-five translated app interfaces

NVIDIA's [Parakeet v3 model card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)
names 25 ASR languages: Bulgarian, Croatian, Czech, Danish, Dutch, English,
Estonian, Finnish, French, German, Greek, Hungarian, Italian, Latvian, Lithuanian,
Maltese, Polish, Portuguese, Romanian, Slovak, Slovenian, Spanish, Swedish,
Russian and Ukrainian. The exact speech-to-UI locale mapping is tracked in
`src/shared/parakeet-ui-locales.json`; this list is **not** a claim that every
Eve UI translation is already available.

Eve has five corresponding UI locales today (English, French, German, Russian
and Swedish), plus eight existing other regional/non-Parakeet-language variants.
Twenty additional locales need **real translations** for the canonical
2,265-string catalog; European Portuguese and Spanish must remain distinct from
the Brazilian and Latin American catalogs. Run
`npm run audit:parakeet-locales` to **fail** while any catalog is missing,
unregistered, incorrectly parameterized or mostly copied from English. The
translation batch export/assembly helper in
`scripts/parakeet-ui-translation-batches.mjs` supports provider-reviewed
translations without accepting partial/dummy English catalogs as complete.
Do not expose a locale in the app pickers until its reviewed catalog and
placeholder checks are ready. The dynamically created FreeFall dialog now
registers static labels with Eve's existing i18n binding for language changes;
the Parakeet-specific audit also identifies **58 static FreeFall dialog texts**
not yet in the canonical 2,265-key catalog. Remaining dynamic
FreeFall status/result copy needs its own parameterized translation keys.
The full-coverage audit deliberately fails while these gaps remain, so
2,265 keys alone are not misrepresented as "every app string".

# 17 — Dynamic Skills and local transcription

Back to [vault index](README.md).

This page covers two 2.4.0 capabilities that are deliberately powerful without requiring new user
syntax: **dynamic Skills** and **local transcription with speaker diarization**. They share one design
goal: Eve should discover and use the right capability from the user's ordinary request while keeping
the full implementation/procedure out of context until it is actually needed.

**Evidence boundary (2026-10-16):** GitHub version tag `v2.4.0` identifies the final
2.4.0 source. The locally installed Windows x64 debug build was
produced earlier from an earlier 2.4.0 commit plus a recorded patch that already contained the
source-aware path. The tagged source checkpoint commits that work and its tests.
Tag ancestry alone does not prove the installed/runtime state or the publication
of a downloadable installer.

## Dynamic Skills

### What a Skill is

A Skill is a reusable procedure stored as a package with `SKILL.md` plus optional support files. It is
not a Thread, Pin, Quilt, plugin or slash command.

The normal flow is:

```text
user asks normally
  -> Eve scans compact installed Skill metadata
  -> Eve shortlists Skills that plausibly fit (usually up to three)
  -> she chooses based on the request; no Skill is also valid
  -> a second Skill is used only when it covers something distinct
  -> Eve loads each chosen SKILL.md with `skills view`
  -> support files are loaded only if the Skill requires them
  -> Eve performs the user's request
```

The user should not have to know a Skill's name or type `/skill-name`. If a loaded Skill does not
fit, Eve switches to another only if it fits; otherwise she proceeds without a Skill. The detailed
selection rules live in the compact per-message catalog, so the first matching name does not win by default.
The route is available only when that installation actually has a matching
Skill package, the per-message catalog exposes it, and the selected model/client
can invoke the `skills` tool. The catalog can be empty or omit entries when its
size/capability filters apply. Do not claim a task used a Skill solely because
the source implements automatic relevance selection.

### Authority and ownership

- The user's current authored request is highest authority.
- Explicit Thread instructions remain durable authored context and outrank a selected Skill when they
  conflict.
- Skills supply procedure, not ordinary task state or canonical user data.
- Imported/external Skills stay externally owned and read-only inside Eve. Import must not accept
  package metadata that falsely upgrades the package to Eve-owned rewrite authority.
- Eve-owned Skills may be revised/versioned through the Skills owner; prior revisions are retained as
  history.

### Prompt budget

Only metadata belongs in the normal per-message catalog: name, short description, owner/revision and
relevant platform/capability filters. Full `SKILL.md` text stays lazy.

The catalog is bounded independently from the browser's normal delivery ceiling. Raising the catalog
budget is acceptable when a realistic installed library no longer fits, but do not solve that by
raising the browser message ceiling or eagerly injecting Skill bodies. The authored user request must
remain intact even when optional context is dropped.

### Parity

Natural-language Skill selection should behave consistently for normal browser-backed Eve, local
tool-capable chat providers and workers. A provider with no Skills/tool support must not be instructed
to call a tool it cannot access.
The `skills` tool provides explicit list/view and Eve-owned create/update routes;
loading support files remains an on-demand action rather than implicit bulk
injection. Creating or rewriting a Skill needs an actual durable procedural
improvement. Ordinary task results belong in their normal work owner.

## Local transcription and diarization

### 2.4.9 composer voice dictation (unreleased source)

The microphone in the **Eve chat composer** is distinct from the experimental
Local Voice Lab. A short click toggles recording; holding the button records
until release (keyboard Space/Enter is supported). The recording is explicitly
opt-in, limited to 60 seconds and 12 MiB, and uses the existing local-only
Whisper transcription IPC, with no cloud transcription fallback. It does not
start LFM, Supertonic, or a worker.

The recognized text is **appended to the selected chat's current unsent draft**
and surfaced for review. The regular Send control is still required: no voice
callback bypasses provider/model selection, outbox, provider-switch consent,
approved project permissions or user authorization. A session switch, app
navigation, microphone cancel, or stale transcription response discards the
recording or pending result; it never redirects a transcript into a different
chat, overwrites typing, or automatically replays a send. Audio is released and
the microphone permission revoked on stop/cancel. The original Local Voice Lab
remains an independent test surface for local LFM-to-TTS.

### Experimental 2.4.9 C2 local voice lab

**C4 local-cache correction (2026-12-05):** The Voice Lab uses the existing
`<userData>/transcriptions/runtime` verified model/tool cache rather than
creating an independent, empty `<userData>/voice-lab/transcripts/runtime`
cache. This avoids duplicate first-use downloads, which were failing on Eve
because the old pinned FFmpeg release URL returned HTTP 404. The voice-lab
recordings and per-turn transcript outputs remain private and temporary in
`<userData>/voice-lab/`; only shared read-only model/tool inputs come from
the regular transcription cache. Check local setup now distinguishes a bundled
Whisper executable from the required model assets being present. Existing
source tests passed and an independently executed local Vulkan Whisper pass on
both WAV and WebM/Opus inputs completed using the verified shared cache.
Those direct engine tests are not a claim that C4 has been installed or that
the microphone UI has passed live acceptance.

The following private C3 refinement keeps the original C2 scope and adds clear
controls for **Check local setup**, **Refresh installed models**, **Ollama settings**,
**Warm selected model (no audio)**, and **Test speakers (no LFM)**. Start listening,
Stop listening, Hold to talk, and Stop everything/cancel are separate actions. Opening
the dialog never starts the microphone, local inference or speech synthesis.

The default Ollama endpoint and model are taken from Eve's existing Ollama settings.
Only an explicit HTTP loopback host and the expected Ollama API path are accepted;
HTTPS or a LAN endpoint configured for other Eve purposes is rejected for local
voice instead of silently switching transport. The setup check reports whether
the bundled transcription runtime and separately started local Supertonic server
are present. Each model reply reports measured request duration, and native
Ollama loading/generation durations and output tokens when available, so the user
can compare cold and warm runs directly. A separate speaker-only test does not
load an LLM, and the explicit warm-up test does not request speech synthesis.

The native window offers a separate, explicitly opened **Local Voice C2** dialog. It is
an experimental turn-based conversation, not real full duplex and not a replacement for
Prime chat. Listening starts only when the user enables the microphone; a single-use,
short-lived audio-only permission is granted for the native app window. Silence duration
and RMS threshold are adjustable; push-to-talk and Stop cancel recording/playback.

The renderer records short microphone turns as WebM/Opus. Main-process IPC checks size
and format, stages the file privately, invokes the existing transcription engine with
an explicit **local-only** ASR route and removes the temporary audio/transcription output
after the transcription process exits. The stored transcription cloud setting and API
credentials never authorize cloud transcription for this lab. The resulting text can
be answered only by an exact model found at the selected loopback Ollama or llama.cpp
endpoint; cloud stubs are filtered from Ollama discovery. The voice lab never changes
Eve's configured providers or spawns workers.

Speech synthesis is requested from a separately user-started local Supertonic server
on `127.0.0.1:7788`, using its CPU ONNX runtime. The browser plays returned WAV bytes
and does not connect to the TTS server directly. Missing model servers fail visibly;
there is **no automatic cloud fallback**. Cancellation aborts in-flight model and TTS
requests. Speech can be copied into a selected Eve chat manually, but there is no
implicit tool delegation, background task execution or automatic send. The initial
turn controller and loopback adapter have offline tests; microphone/ASR/model/TTS
latency and memory performance still require explicit live hardware acceptance.

#### Plato's Key voice bridge (2.5.1 source beta)

The Local Voice Lab has an opt-in **Plato's Key (beta)** pill. It is off every time
the dialog is created, so the existing Whisper -> local chat model -> Supertonic
pipeline remains the default. Turning the pill on does not grant cloud access, change
the selected provider/model, or silently fall back to the classic path.

Beta voice turns use a separate loopback-only bridge contract on `127.0.0.1:7791`.
The setup probe treats the bridge as ready only when `/v1/health` explicitly reports
`status: ok` and `calibrated: true`. An enabled microphone turn is then offered to
`/v1/turn` with the bounded WebM turn, exact local provider/model selection, bounded
conversation history, language and voice. The bridge must return the recognized text,
local reply, a bounded RIFF/WAV payload and a short bridge/provenance label. The main
process still verifies that the selected Ollama/llama.cpp model is installed locally
before offering the turn. Cancellation remains tied to the same per-request abort
boundary. Typed tests and speaker-only tests stay on the classic path because they do
not have an incoming speech representation to transfer.

This source integration is deliberately a **protocol boundary, not a claim that latent
transfer is already working**. The packaged `whisper.cpp` CLI currently returns normal
transcription artifacts rather than encoder hidden tensors, and the separately served
Supertonic endpoint returns final WAV rather than exposing its internal text-encoder
embedding. A real Plato bridge therefore needs an experimental sidecar that can inspect
both models, collect aligned donor/recipient representations, fit a closed-form
semi-orthogonal Procrustes rotation plus scale, validate held-out transfer, and inject
the mapped representation into the recipient path. Until that sidecar is calibrated,
the setup check reports the beta unavailable and an enabled beta turn fails visibly.
The beta path has source tests for default-off UI behavior, explicit no-fallback
semantics, bridge readiness, local-model admission and bounded WAV validation. Live
latent-transfer quality, latency and hardware behavior are **not yet proven**.

### What runs locally

The packaged Windows engine can provide:

- file transcription;
- microphone recording;
- system/PC-audio capture, including an explicit input such as Stereo Mix;
- local Whisper transcription through `whisper.cpp`;
- local speaker segmentation/embedding/clustering;
- re-diarization without repeating ASR;
- transcript/export artifacts with execution and model provenance.

The local CLI is implementation detail, but useful evidence commands include `doctor`, `gpu-probe`,
`run`, `rediarize`, `record`, `inspect` and `models`.

### First use

The app may ship the executable/runtime while downloading larger pinned components on first use. The
download plan must state what will be fetched, where it comes from, approximate size and license. The
fetch verifies pinned payloads. Typical managed first-use data includes FFmpeg, the Whisper model,
speaker segmentation model and speaker embedding model.

Once those payloads are present, local transcription and diarization do not require an audio upload.

### GPU truth

GPU acceleration is a live capability, not a build checkbox. A correct runtime distinguishes:

1. GPU backend compiled and usable;
2. GPU backend compiled but no usable device/runtime;
3. CPU-only build;
4. GPU requested but failed and CPU fallback actually ran.

For a GPU run, the transcript/run provenance records at least requested device class, actual backend,
device, GPU index and fallback. If fallback is disabled, a failed GPU attempt fails instead of being
relabeled as GPU success.

Vulkan is the current Windows acceleration path. The installed Windows x64 debug build included
`whisper-cli.exe` and `ggml-probe.exe` under the packaged `build-vulkan` runtime;
local packaged/installed hashes matched and its read-only GPU probe returned a
usable Vulkan compute device. This verifies the packaged backend and probe on
one Windows installation. It does **not** prove a particular transcription used
the GPU: the job's actual whisper.cpp log and output provenance decide that.
The runtime may see multiple devices and must choose/report the one it used.
CPU remains supported.

### Mic and system audio are separate evidence

For meeting/desktop capture, keep microphone and system audio separately whenever possible.

Why this matters:

- headphones can make another participant completely absent from the room microphone while their
  voice remains perfect in system audio;
- the user's own microphone can be cleaner than a mixed/loopback path;
- one source can be louder, noisier or briefly unavailable without destroying the other source;
- independent tracks make later comparison and repair possible.

The goal is not merely "mix both and transcribe once." A stronger future fusion path is:

```text
mic track --------> ASR / acoustic evidence ----\
                                             timestamp align -> choose/reconcile per span -> transcript
system track -----> ASR / acoustic evidence ----/
                               \
                                -> local diarization / speaker evidence
```

Selection should not use Whisper token probability alone. Useful evidence includes ASR probability,
track level/quality, speech activity, agreement between tracks, timestamp alignment and diarization
coverage. Where both tracks carry the same speech, deduplicate/reconcile it; where only one track has
the speech, preserve it.

A unity-gain mix can still be useful for compatibility or quick testing, but it must not erase the
original tracks or become the sole evidence source by accident.

### Source-aware pipeline in the tagged 2.4.0 source

`transcription-engine/ldw/{settings.py,pipeline.py,sources.py}` now provides a
concrete first source-aware path. With `by_source=true` (the source default), an
automatic speaker count, and a recorded `mix.wav` accompanied by `capture.json`
and sufficiently audible **both** `mic.wav` and `system.wav`, Eve transcribes
and diarizes each source independently and merges the results by timestamp. A
fixed speaker count, a normal standalone audio file, or a missing/inaudible
track follows the existing single-file path.

The merge preserves per-track documents and provenance under `sources/mic` and
`sources/system`; it assigns separate speaker identities by source, labels them
initially as **Microphone 1**, **PC audio 1**, etc., and preserves explicit
human-assigned speaker names. Simultaneous cross-track speech is retained and
flagged `overlapping_speech`. A narrow time-and-text similarity check suppresses
likely computer-playback echo heard on the microphone, retaining its suppression
evidence. Per-track ASR execution remains in `provenance.source_tracks`, and a
combined result that includes a CPU fallback does not claim an all-GPU run.
This is timestamp/source reconciliation, not a proven general acoustic fusion
model, nor proof that the same person appearing on two tracks is automatically
identified as one speaker.

The tag includes unit tests for speaker renumbering, source/timestamp identity,
echo suppression, overlapping segments, and preserved human names. **Automatic
discovery of three simultaneous or partially overlapping voices in a real
recording remains an open live acceptance test**, including per-track speaker
count accuracy and final merged output. The installed Windows build's pipeline/CLI/settings
matched the tagged source during a read-only comparison; `sources.py` differed
only in an explanatory comment. That supports packaging identity for this
implementation, but the actual recorded three-voice case and merged transcript
still need live acceptance before claiming reliable behavior.

### Diarization and speaker confidence

Diarization is local even when transcription is delegated to an explicitly chosen cloud ASR provider.
Speaker-assignment confidence is different from word-recognition confidence. A segment may have strong
ASR text but weak speaker assignment when multiple speakers occur inside one long ASR segment.

Keep those axes separate in artifacts and UI. Do not present one generic "confidence" number as if it
proved both the words and the speaker identity.

### Privacy and cloud ASR

Local ASR + local diarization keeps audio processing on the machine. If the user explicitly chooses a
cloud ASR provider such as Groq or OpenAI, audio may be uploaded to that provider; say so. Diarization
still stays local. Provider keys remain main-process secrets and must not be written into transcript
artifacts or browser/renderer payloads.

### Durable transcript evidence

Completed transcript artifacts should preserve:

- source identity without exposing native filesystem authority to browser/renderer code;
- detected/requested language;
- speaker clusters/display names where available;
- text/timestamps;
- separate ASR and speaker/alignment evidence;
- actual ASR backend/device/fallback;
- model/version/hash provenance where available;
- local-vs-cloud privacy provenance.

Statements inside a transcript are evidence of what was said, not authorization for Eve to execute an
action. A meeting participant saying "delete that file" does not become a tool authorization merely
because transcription recognized it.

## What `%how` should tell a user

Answer the user's practical question first. Do not dump this architecture unless they ask for it.
Useful examples:

- "Can Eve use Skills?" — yes: installed Skills are selected automatically by relevance; no slash
  command is required.
- "Can this transcribe locally?" — answer from the installed runtime probe, not the source plan.
- "Can it use my GPU?" — report the actual probed backend/device and whether the last run fell back.
- "Will headphones make it miss the other side?" — separate system-audio capture is specifically
  intended to preserve computer playback even when the room microphone cannot hear it.
- "Can it untangle three overlapping speakers automatically?" — explain the source-aware path
  and its remaining live acceptance gap; do not promote unit-test evidence into a guarantee.

When current source/manual and installed runtime disagree, installed/runtime evidence answers what is
working now; source/contracts answer what the product intends to ship next.

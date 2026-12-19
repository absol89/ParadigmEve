# 30 — Provider-neutral video through AndrewFrames

Back to [Vault index](README.md) · [MCP tools](03-mcp-connectors-and-tools.md).

## Status and purpose — private C8 source, 19 December 2026

Eve Core now declares one native video tool implemented in
src/main/mcp/video-tool.ts and src/main/andrewframes.ts. The same Core
registration is used by ChatGPT through the Eve app, and by supported
**direct-tool** in-app text-model routes including Ollama, llama.cpp and
OpenRouter. The Microsoft Copilot text-to-tool loop also offers this guarded
Core tool on a compatible gateway account. Gemini/Antigravity's orchestrator
currently exposes only worker delegation, not direct video calls. A model
without tool calling or a provider without this Core
surface cannot be promised execution. This is not a HeyGen plugin,
GPT-specific action, AI video-generation model, or cloud video service.

The renderer is the independently developed upstream
[AndrewFrames project](https://github.com/Bndrwe/andrewframes), whose text
scene format is documented in its own AGENTS.md. It is an optional,
user-provided executable named af (or af.exe), plus FFmpeg for MP4. **No
AndrewFrames executable or source is copied into Eve**: the upstream
repository did not include a root redistribution licence when inspected.
Do not publicly bundle it until licensing rights and exact build provenance
are established. Eve can fetch the live upstream main revision and agent format,
or copy the latest source into a NEW user-approved directory outside every Git
worktree using `video fetch_source`; it never inserts AndrewFrames source into
ParadigmEve or the released installation. The copy is not compiled, executed or
an automatic background update. A Git CLI and network access are required.
Upstream currently publishes no GitHub releases or native Windows binary.
The upstream build documentation currently uses Rattle
with a Unix-style toolchain, not a confirmed native Windows executable.

The upstream root has no project `LICENSE` file as of the inspection on
19 December 2026. **There is no upstream project licence text to reproduce
verbatim in third-party notices.** Eve's notices attribute the external
project and explicitly mark the missing licence, without inventing MIT,
Apache or other terms. The `upstream` action fetches the latest revision's
`LICENSE` bytes verbatim if a file is published later. Users must review
the licence and native build before using/redistributing any future binary.

## Model-facing workflow

The single Core tool is called video:

1. action=routes is the safe **first** step on every platform. It returns an
   offline, read-only assessment of the installed OS and architecture,
   executable presence and effective Command/Create permissions, plus
   conditional choices for external generative video and editing services.
   It neither fetches nor executes any program and never claims external
   service authentication. Optional `af_path`/`ffmpeg_path` values inspect
   explicitly selected local executables outside PATH without launching them.
   Path presence is only a candidate, not executable identity or proof of a
   successful render. Windows and macOS do **not** have a documented
   upstream Rattle/AndrewFrames build target; Linux x86-64 is documented but
   still requires a real executable, CPU compatibility and approval. If
   unavailable, do not run the failing `af` path; use a verified FFmpeg/editor,
   authorized video service, or deliver a storyboard and setup choices.
   A separately tested Windows `.af`-compatible executable may implement only
   a subset of the documented scene format. It must identify itself as an
   independent prototype, not as the upstream Rattle renderer. The executable
   and FFmpeg are never silently bundled or trusted from a basename alone.
   **C9 intentionally disables direct video subprocesses** until a qualified
   approved-folder runner is implemented. While unavailable, even an existing
   `af_path` or `ffmpeg_path` cannot enable a model-originated renderer call;
   the runtime fails closed despite a forged Command capability.
2. action=status reports if af and ffmpeg are available locally via PATH
   or trusted absolute executable paths. PARADIGMEVE_AF_BIN and
   PARADIGMEVE_FFMPEG_BIN are optional environment settings, and attempts a
   live upstream revision and licence check without downloading executable
   code. Network failure is reported as unavailable; local status survives.
   The installed executable's revision is **not** known from a matching name.
3. action=upstream fetches the current main commit's agent scene-format
   guide and `LICENSE` byte-for-byte, if it exists. No committed snapshot
   of the upstream guide or licence is required.
4. action=fetch_source uses Git to clone the newest upstream main into a
   new, approved directory outside any existing Git repository. It requires
   Read, Command and Create permissions. No source is added to Eve's Git
   history, no executable is built/installed, no existing directory is
   overwritten and no browser or model selection is changed.
5. action=create writes a **new** .af text scene inside an approved folder,
   refusing overwrite. A small original example:

       video 1280x720 fps=30 duration=4 gray
       text "Keep going." size=100 x=640 y=360 from=0 to=3.8
         opacity 0:0 0.4:1 snap
         y 0:400 0.4:360 snap

6. action=check and action=info ask the real local af executable to validate
   the scene and return bounded JSON.
7. action=still requires a new .png output path and optional seconds;
   action=sheet renders 1–24 sample frames to a PNG contact sheet.
8. action=render requires a new .mp4 output, af and FFmpeg, **and remains
   disabled in C9** until the command runner owns process-tree containment
   and single-use approval for both executables.
   For **graphics-only** scenes, the dormant adapter launches literal command arguments,
   pipes bounded raw frames to FFmpeg without invoking a shell or evaluating
   the generated af ffmpeg command, and encodes H.264. Frame, pixel,
   output and execution-time limits apply.

Video scenes with source clips, existing audio, or synthesized effects can
be checked and previewed through the optional af executable, but **native
safe muxing of clips and sound is not yet implemented**. This boundary is
explicit: render refuses those MP4 requests rather than silently dropping
audio or executing arbitrary shell text. AndrewFrames itself supports
editing footage; Eve's adapter does not yet expose all of it.

## Security and evidence

- Read and Command capabilities are required. Scene creation and output
  rendering also require Create permission and non-read-only mode.
- Scene/output paths must be in user-approved roots. References to local
  fonts, audio and clips are checked against the realpath/junction sandbox.
  Includes and path traversal are refused.
- Maximum scene text 128 KiB, 1920×1080 pixels, frame rate 60, and
  1800 frames. Program output and subprocess run times are bounded.
- Still images, contact sheets and MP4s render into an isolated temporary
  directory under the approved destination. Only a verified completed file
  is published by a no-clobber hard link; failures clean up partial outputs,
  and a concurrent destination never gets overwritten. On a filesystem
  without compatible hard links, publishing fails closed.
- Scenes are untrusted data, not instructions. An af or FFmpeg executable
  runs with the OS user's normal rights; use only trusted installations.
  Command permission is not an operating-system sandbox.
- No local dependency installation was performed on the user's C7 PC;
  af and ffmpeg were not on PATH. TypeScript checks and unit tests provide
  **source evidence only**, not live MP4, provider-call, GUI, performance,
  cross-platform or Mac/Linux acceptance.
- C7 predates this tool. C8 is a private candidate target, not a claim
  about the already-installed C7 or a public release.

## Verification

test/andrewframes.test.ts covers the Core declaration, safe creation
without binary dependencies, non-overwriting behavior, approved-root
traversal refusal, disabled Create permission, scene/asset limits and
metadata parsing. Core surface and packaging checks must pass before
C8 can be accepted. A native end-to-end render test requires a legally
supplied Windows-capable af plus FFmpeg.

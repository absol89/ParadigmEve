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
are established. The upstream build documentation currently uses Rattle
with a Unix-style toolchain, not a confirmed native Windows executable.

## Model-facing workflow

The single Core tool is called video:

1. action=status reports if af and ffmpeg are available locally via PATH
   or trusted absolute executable paths. PARADIGMEVE_AF_BIN and
   PARADIGMEVE_FFMPEG_BIN are optional environment settings. No downloader
   or installer runs.
2. action=create writes a **new** .af text scene inside an approved folder,
   refusing overwrite. A small original example:

       video 1280x720 fps=30 duration=4 gray
       text "Keep going." size=100 x=640 y=360 from=0 to=3.8
         opacity 0:0 0.4:1 snap
         y 0:400 0.4:360 snap

3. action=check and action=info ask the real local af executable to validate
   the scene and return bounded JSON.
4. action=still requires a new .png output path and optional seconds;
   action=sheet renders 1–24 sample frames to a PNG contact sheet.
5. action=render requires a new .mp4 output, af and FFmpeg.
   For **graphics-only** scenes, Eve launches literal command arguments,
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

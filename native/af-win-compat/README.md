# Windows AF-compatible renderer (first-party source, not bundled)

This is **our independent Windows/.NET Framework implementation of a deliberately limited subset of the documented `.af` scene grammar**. It is not the upstream AndrewFrames Rattle compiler, a full implementation of AndrewFrames, a cloud AI text-to-video model or a macOS/Linux renderer. We do not copy any upstream AndrewFrames source. Confirm upstream distribution terms before asserting compatibility or public release rights; this code is independently authored for ParadigmEve.

Supported: `video 1920x1080 fps=24 duration=...`, `fps=30`, and `fps=60` **when the user explicitly requests 60**. Portrait `1080x1920` also respects the same bounded pixel limit. Core scene limits are a maximum 1920×1080 pixels, maximum 60 fps and maximum 1800 frames (for example 30 seconds at 60 fps); larger output requires separate qualification. Frames stream as raw `rgb24` to a separate verified FFmpeg encoder producing H.264 MP4. Actual throughput depends on CPU and graphical complexity; accepting the scene rate does not guarantee real-time rendering speed.

The supported subset is circle/ring/rectangle/text with selected keyframes and easings. Unsupported elements such as clips, soundtrack, custom fonts, particles, blur and gradient overlays are intentionally rejected rather than silently removed. Run `af.exe --about` to distinguish it from upstream AndrewFrames.

## Private Windows build and acceptance

Use the approved developer workstation, not an Eve model-facing shell. Make a separate approved output folder, and build there; no generated `.exe` or GPL FFmpeg binary belongs in the git repository:

```powershell
New-Item -ItemType Directory -Force 'C:\Users\user\Desktop\Projects\video-c9-acceptance' | Out-Null
node .\native\af-win-compat\build.mjs 'C:\Users\user\Desktop\Projects\video-c9-acceptance'
node .\native\af-win-compat\acceptance.mjs 'C:\Users\user\Desktop\Projects\video-c9-acceptance' 'C:\Users\user\Desktop\Projects\andrewframes-win-prototype\ffmpeg.exe'
```

The acceptance invokes the compiled Windows `af.exe` and separately supplied FFmpeg with literal arguments. It checks a full-HD one-second clip at **24, 30, and 60 fps**, correct raw frame bytes, playable encoded output, frame counts, duration and a still frame. A production-ready candidate additionally needs longer clips, crash/fuzz testing, layout/font fidelity, qualified Windows permission boundaries, third-party notices and installer verification. Do not silently include or distribute the example GPL-enabled FFmpeg binary.

For a longer 1920×1080/60 fps endurance sample, pass `--extended` as the fourth argument when running acceptance in a **fresh output folder**; this adds a three-second/180-frame scene without overwriting existing clips.

## C9 command-permission integration

**Do not turn this executable into an exception to C9's shell sandbox.** A model-originated video rendering request launches a process which can inherit the user's ambient filesystem authority. Even a fixed binary cannot be launched through `spawn` or `video.render` until the qualified approved-folder runner can prove process-tree containment, revalidated granted roots, executable identity and single-use approval for both the renderer and FFmpeg encoder. The native source may be reviewed, tested and committed now; shipping/activating it requires C9's future runner and explicit packaging checks. The existing Workspace folder picker remains the only approved-root store. A provider-side ChatGPT/mobile approval by itself is insufficient.

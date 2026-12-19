# ParadigmEve 2.5.1 C5 — MolmoWeb2 and `%local` browser-agent pilot

**Date:** 2026-12-19, Stockholm. **Host:** `DESKTOP-VPDKK7G`. **Branch:** `release/2.5.1` at `dcaf12044`. **Scope:** private, locally tested feasibility; no ParadigmEve build or production browser adapter.

## Verified outcome

- Official [Ollama v0.40.24 GitHub release](https://github.com/ollama/ollama/releases/tag/v0.40.24) is already installed. `ollama --version` returned `0.40.24`, the executable's Windows Authenticode signature verified as **Ollama Inc.**, and the local Ollama server was running. There was no reason to reinstall Ollama or disturb existing models/services.
- The host has 16 GB physical RAM (about 5 GB free during inspection), NVIDIA Quadro P600 with 4,096 MiB VRAM (4,008 MiB initially free), and 41.5 GB free on C:. The generic `molmoweb2:9b` recommendation requires substantially more than this GPU's VRAM (Ollama model page lists 6.6–9.8 GB model variants), so this experiment selected the smaller model.
- `ollama pull molmoweb2:2b` completed with SHA-256 digest verification. `ollama show molmoweb2:2b` reports **1.9B**, `Q4_K_M`, **vision**, Qwen3.5, `requires 0.40.24`, `renderer molmoweb2`, and `num_ctx 65536`. `ollama list` reports roughly 2.0 GB on disk. During inference `ollama ps` reported **100% GPU**, with approximately 2.5 GiB VRAM in use.
- Ai2's [official MolmoWeb repository](https://github.com/allenai/molmoweb) was cloned outside the release repository at commit `f51da237f01a9ebac64f0c3f55baeb9cf3b939ec`. Its minimal Python dependencies were installed into a private `.venv`; no system-wide Python packages were changed. The host has Python 3.14.7; Ai2 officially describes Python 3.10–3.12 for the whole repository. Only the narrow agent-server path was smoke-tested successfully on 3.14, not its complete benchmark/development stack.
- The official `extension/server/agent_server.py` successfully served `GET /health` at `127.0.0.1:8001`, pointing at Ollama's `http://127.0.0.1:11434/v1` OpenAI-compatible API and enumerating the selected model. The server accepted three synthetic browser screenshots through `/step` and returned valid `mouse_click` actions without executing any mouse input.

## Actual model measurements — same 1280×720 synthetic UI

| Run | Screenshot | Total wall | Returned click | Expected rectangle | Result |
| --- | --- | ---: | --- | --- | --- |
| Cold | Original | 130.693 s | (649, 339) | x=480–815, y=300–380 | PASS |
| Warm | Identical original | 3.638 s | (649, 339) | x=480–815, y=300–380 | PASS |
| Changed layout | New screenshot hash, button at lower right | 10.560 s | (1001, 468) | x=830–1170, y=430–510 | PASS |

The changed-layout result establishes screenshot-sensitive grounding, beyond merely repeating the original click. **No live website navigation, Chrome extension control or end-to-end autonomous browsing was claimed.** Warm-cache effects and model initialization explain some of the first/second run difference, but no causal latency breakdown was recorded; three tiny tasks are not a reliability benchmark.

Sanitized per-run receipts, source snapshots, generated test images and the reproducible `c5-visual-smoke.py` are saved outside the repo in:

`%USERPROFILE%\Desktop\Projects\ParadigmEve-experiments\molmoweb-c5-2026-12-19`

Files: `c5-visual-result.json`, `c5-visual-result-warm.json`, `c5-visual-result-shift.json`, `c5-visual-test.png`, `c5-visual-test-shift.png`.

## Proposed C5 product boundary for `%local`

`%local` is already a live, pinned instructional Thread and default Thread definition; it can perform hardware diagnosis and guide model installation through permitted tools. It is **not** presently a browser-model orchestration bridge. A MolmoWeb2 model in the Ollama picker alone does not give it browser actions or Ai2's trained action/history protocol.

Add this optional branch to `%local` once the concurrent owner of `src/shared/default-threads.ts` and Vault 28 has reconciled their uncommitted changes (do not overwrite the current shared draft):

> If the user asks for visual web automation, first distinguish ordinary local chat/agent workers from a screenshot-driven **browser agent**. When the hardware and backend support it, present the open Ai2 MolmoWeb2 family (2B/4B/9B/27B), current Ollama version, verified quant, VRAM and full-context cost. Explain that Ai2's separately installed Python agent server and Chrome extension are needed for actual browser actions: an Ollama model alone and an Eve `%local` Thread are insufficient. Obtain consent for any downloads, server start, extension installation and web actions; use a dedicated Chrome test profile, never Prime. The human must accept Ai2's extension terms. Keep the agent server on `127.0.0.1`, respect the extension site allowlist and explicit task scope, and verify a local health/model receipt and a bounded screenshot-action test. Never pipe model-generated raw clicks directly into Eve's privileged Computer Use or treat a guessed action as approval. Do not claim native Eve browser integration until source and end-to-end security tests prove it.

An initial C5 deliverable can be a **guided setup and validation path** in `%local`: show detected hardware and available Ollama models, offer `molmoweb2:2b` on memory-constrained devices, show manual Ai2 extension installation steps, and test the local model/server without taking over any current ChatGPT tab.

Direct integration into Eve's Browser would be a separate feature requiring typed action mapping, fresh window ownership, exact approvals, local-only controls, site/data boundary checks, stop and recovery behavior, and tests for draft/Voice/Prime preservation, duplicate sends and compaction. Ai2's extension itself requests `debugger`, `tabs`, `scripting` and `<all_urls>` permissions; it controls its own Chrome tab, independent of Eve's protected browser tool authority. Its agent server accepts cross-origin requests and does not provide authentication, making the loopback binding mandatory for this pilot. Ai2's extension asks the human to accept its Terms of Use; no acceptance or browser installation occurred in this pilot.

## Reproduce / rollback

From the experiment directory, with existing Ollama still serving locally:

```powershell
.\.venv\Scripts\python.exe extension/server/agent_server.py --vllm http://127.0.0.1:11434 --model-name molmoweb2:2b --host 127.0.0.1 --port 8001 --temperature 0 --top-p 1
```

In a second terminal only after confirming the isolated server is ready:

```powershell
.\.venv\Scripts\python.exe c5-visual-smoke.py shift
```

The test never clicks in a browser. The agent server was stopped afterward and port 8001 was verified no longer listening; Ollama and its other models were left intact. The optional downloaded model can later be removed explicitly with `ollama rm molmoweb2:2b`. The Ai2 clone/venv is a private experiment and does not belong to an installer. No commit, push, publication, profile/plugin installation or ParadigmEve provider switch happened. The full browser-loop and shipping-C5 verification remain **not proven**.

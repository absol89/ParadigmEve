# Plato's Key (beta) — Local Voice Latent-Transfer Architecture Note

Status: Source beta architecture; default local voice behavior remains unchanged.

## 1. Current Local Voice Implementation

The default Local Voice Lab is a three-stage text-mediated chain:

| Stage | Runtime | Boundary |
| --- | --- | --- |
| Mic / STT | Renderer WebM/Opus -> local `whisper.cpp` transcription | `voiceTranscribe` |
| Reply | Local Ollama or llama.cpp chat model | `voiceReply` |
| Speech | Local Supertonic 3 ONNX server | `voiceSynthesize` |

The classic path remains the default. It does not expose hidden tensors across those process boundaries.

## 2. Hidden-State Accessibility

- The packaged `whisper.cpp` path is invoked as a CLI and returns transcript artifacts, not encoder hidden states.
- Ollama and llama.cpp chat HTTP endpoints used by the lab return text/timing, not hidden-state tensors.
- The current Supertonic service accepts text/language/voice and returns WAV. Its HTTP contract does not expose the internal `text_encoder.onnx` output.

Supertonic itself is useful for a Plato experiment because its open pipeline has a distinct text encoder whose `text_emb` output is consumed by the vector estimator. A beta-only sidecar can intercept that representation without changing the existing Supertonic server.

## 3. Eve Beta Boundary

The Local Voice Lab now has an opt-in **Plato's Key (beta)** pill. It is Off when the dialog is created.

- Off: the existing `voiceTranscribe -> voiceReply -> voiceSynthesize` path runs unchanged.
- On: microphone turns are sent to a separate loopback-only bridge on `127.0.0.1:7791`.
- There is no cloud route and no silent fallback to the classic path.
- Typed tests and speaker-only tests remain classic because they have no incoming speech representation to transfer.

`GET /v1/health` is considered ready only when it returns `status: ok` and `calibrated: true`.

`POST /v1/turn` receives bounded local data:

`{ audio_webm_base64, provider, model, history, language, voice }`

and must return:

`{ transcript, reply, wav_base64, bridge }`

The main process still verifies that the selected Ollama/llama.cpp model is installed locally. Returned WAV must be bounded and begin with `RIFF`.

## 4. Correct Plato Experiment Design

Plato's Key requires aligned representations of the **same underlying information**. The user's incoming semantic state must not be injected directly into the TTS embedding of Eve's different reply.

Two valid experiments are:

1. **Prosody/style bridge.** Extract acoustic/prosodic information from the user's audio and align it to a TTS style-conditioning space. Reply text continues to control semantics.
2. **Reply-semantic bridge.** Expose a hidden state from the local reply model for Eve's generated reply, and align it with Supertonic's `text_encoder.onnx` output for that **same reply text**. This is the cleaner semantic Plato's Key experiment, but it requires a local reply runtime that exposes hidden states rather than the current Ollama/llama.cpp HTTP chat surface.

For either experiment, fit a centered semi-orthogonal Procrustes rotation plus one global scale on aligned donor/recipient samples. Cross-width maps are valid. Keep calibration and held-out evaluation separate. The bridge must report `calibrated: false` until a validated key is loaded.

## 5. Guardrails and Proof Boundary

- The beta path is explicitly opt-in and per-dialog.
- Beta failure is visible. The user returns to the proven path by turning the pill Off.
- No provider/model selection is changed by the beta toggle.
- Cancellation remains tied to the same per-request abort boundary.
- `test/local-voice-lab.test.ts` covers the separate Plato health probe, calibrated readiness, local-model admission, bounded WebM input, strict beta response shape and RIFF/WAV validation.
- `test/local-voice-lab-renderer.test.ts` proves the pill is Off by default and requires an explicit click to enable.
- No real latent sidecar or calibrated key is committed yet. Live hidden-state extraction, mapped Supertonic embeddings, prosody preservation, latency improvement and audio quality are **not yet proven**.

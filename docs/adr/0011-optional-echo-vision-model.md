# 0011: Echo Vision 1 is an optional download that Eve drives itself

Status: accepted, experimental

## Decision

Eve can run Echo Vision 1 on the user's own computer, to describe an image or find something in it.
It is off until the user accepts a notice and presses Download in **Settings → Echo Vision 1**.

- **Weights stay outside Eve.** They are downloaded from Hugging Face to the user's data folder. Eve never bundles
  or re-hosts them. Eve treats them as research and non-commercial use only, whatever the model page says at the
  time, because the terms of some training data are unclear.
- **Everything is pinned.** `src/main/echo-vision-manifest.json` fixes the Hugging Face revision, the llama.cpp
  release and the size and SHA-256 of every file. Accepting the notice counts only for that revision. A file that
  does not match is deleted. An interrupted download continues from its `.part` file.
- **Eve's own code drives the model.** The prompt, the 1280-pixel image width and the 0–999 answer grid follow the
  MIT-licensed `eve` branch of `absol89/echo`. No Echo program, updater or installer is included or started.
- **The server is private.** Upstream `llama-server` listens on a random `127.0.0.1` port with a random key for each
  start, in offline mode and without its web page. Eve stops it on Stop and when Eve quits.
- **This first step only looks.** Eve's panel returns text or a position. It does not click or type, and no chat or
  worker uses it yet. Talking to Echo while it uses the mouse and keyboard is what the Echo app does. The `eve` branch
  keeps that on by default: risky steps ask first, Esc twice stops it, and the user's own input takes over.

## Platforms

| Computer | What is offered |
| --- | --- |
| Windows x64 | Vulkan build |
| Linux x64 (Debian, Ubuntu) | Vulkan build; the user installs the driver, Eve never runs `sudo` |
| Mac with Apple silicon | Metal build, not yet tested on a Mac |
| Intel Mac, Windows or Linux on ARM | Not offered |

The Echo app, with voice, mouse and keyboard control, is Windows-only. Eve does not build, install or start it yet.

The Q4 model needs a graphics card with 8 GB of its own memory. Memory shared with the processor does not count,
although Vulkan reports it. With less, the user must tick a second box, and llama.cpp decides what fits on the card.

## Taking a new version

Nothing follows a branch. When Echo's `main` moves, review the difference, merge it into the `eve` branch by hand,
and then change the pinned commit in the manifest. A new model revision gets the same treatment: read its licence and
files, then update the revision, sizes and hashes together.

## Limits

- If Eve is killed rather than closed, `llama-server` can keep running until the user ends it.
- After download, starting the model checks file sizes, not the full 5 GB hash. Download checks the hash.
- The panel is in English only while the feature is experimental.
- `test/echo-vision.test.ts` covers pins, verification, consent, platforms and answer parsing. It does not load the model.

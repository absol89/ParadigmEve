# 09 — Build, install, update and release

Back to [vault index](README.md).

## Version authorities

For a build to be coherent, these declarations must agree:

- `package.json`
- `src/main/version.ts::APP_VERSION`
- `extension/manifest.json`

Tests enforce agreement.

The 2.5.2 line is released. The current primary development checkout is
`release/2.5.3`, preparing app and Companion version **2.5.3**, with
bridge protocol **15**. The Copilot Windows x64 gateway remains independently
pinned to **C28** (`scripts/copilot-gateway-pin.json`) and must match
`REQUIRED_GATEWAY_BUILD`. The private C16 Windows x64 candidate has passed verification,
but it predates the CLI sign-in UI and the Echo update. No 2.5.3 tag, publication or final installed
acceptance is implied by candidate or source tests. See [2.5.3 preparation notes](../release-notes/v2.5.3.md)
and [2.5.1 source/workflow evidence](29-2.5.1-workflows-and-self-tests.md).
Historical 2.4.8
C6/C7 records are not current installed 2.5.1 evidence. The earlier
**App + Companion 2.2.2** Angel checkpoint remains part of release history,
and the current bridge protocol is **15**. A package is not coherent
until all three version declarations above agree. App version and bridge protocol are separate
authorities and must not be inferred from each other. Tagged *source* is not itself a published
installer or proof of live operation on every target platform.

Historically, the 2.4.4 c2 Windows x64 debug candidate was installed locally and its
installed app bundle hash matched the packaged c2 source. Its incremental
static-site refresh reused 34 of 35 chats, but a full startup archive index
scan still reached about 921 MiB RSS. Candidate 3 adds the delivery-icon and
recovery-action-state source fix; its installer and installed acceptance are
separate evidence, never inferred from the c2 hash. Read
[2.4.4 candidate notes](../release-notes/v2.4.4.md) for the exact scope.

## Git provenance for cumulative release lines

The `v2.4.0` tag marks the final 2.4.0 head shared by public `main` and
`release/2.4.0`. The GitHub CI matrices for both branches run Windows x64, macOS
arm64, Linux x64, and Linux with Swedish locale; check the run for the tagged
commit rather than trusting a hash written here. This is source verification; it does **not** build and publish
the release assets or prove real installation on all those platforms. The public
GitHub Release/publish workflow is separately and manually dispatched at a tag.

Installed **Windows x64 debug self-testing** confirmed heartbeat, Compact & Resume,
wake, transcription/diarization, WordCraft/GridCraft opening, and controlled
Force Send on that local build. Its recorded build manifest (`COMMIT.txt`) and
source patch (`uncommitted.patch`) show that the track-separated transcription
and responsive Pins changes were **included in the installed artifact**. Reliable
automatic multi-speaker/overlapping-voice behavior still requires specific live
acceptance; packaging evidence alone cannot establish that. Later worker/heartbeat
Plan prompt edits were checkpointed under GitHub source tag `v2.4.0` after that
Windows build was packaged; a newer installer is needed before those changes can
be claimed as installed. See [2.4.0 release notes](../release-notes/v2.4.0.md).

Version metadata is not ancestry proof. For a cumulative candidate such as 2.2.2 carrying the full
2.2.1 baseline, inspect the current branch, working-tree status, recent history and tracked release
notes before packaging. The settled cumulative source must be committed on the target-version branch
before the installer is treated as a release candidate. Required release-note files must be tracked in
that checkpoint. Do not branch from stale HEAD and leave the real cumulative release only as dirty
working-tree state. If accepted source changes after packaging, checkpoint again and rebuild so the
artifact can be tied to one exact commit.

During active integration a shared dirty tree is normal. Describe it as work in progress rather than
immutable release provenance. Release evidence should name the exact checkpoint commit, then layer
package hashes, installed bytes and live-runtime acceptance on top of it.

`scripts/package.mjs` checks this boundary before doing packaging work. By default it requires a clean
Git tree, a branch whose name carries the package version (or a detached exact `vX.Y.Z` tag), and the
current `docs/release-notes/vX.Y.Z.md` tracked by Git. `--allow-uncheckpointed` exists only for an
explicit development package. Its warning is part of the contract: that artifact is not a release
candidate and must not be used as immutable provenance.

## Packaging pipeline

`scripts/package.mjs` is the build owner used by `npm run dist:*`.

For each target it:

1. regenerates third-party notices;
2. generates app/extension icons from `artwork/icon.png` (`build/icon-macos.png` is inset on Apple's
   824/1024 grid with a transparent margin; Windows, Linux and the Companion use the unscaled artwork);
3. generates Windows installer artwork when applicable;
4. builds Electron main/preload/renderer with electron-vite;
5. fetches and checksum-verifies pinned tunnel client;
6. fetches and checksum-verifies pinned ripgrep;
7. prepares exact target native dependencies;
8. prepares macOS desktop helper where applicable;
9. runs electron-builder with publishing disabled.

### Local candidate preflight

Run `npm run test:candidate-contracts` after changing locale, Companion, Copilot
or packaging code. It checks a short, explicit list of build contracts without
installing or packaging the app. A normal candidate runs these tests before
Electron preparation and the full verification suite; they do not replace it.
`--skip-verify` skips the contract tests and full suite, but the live gateway,
Companion and strict-locale checks still run.

Before an agent runs a real local candidate build, verify the app and Chromium Companion version:
`package.json`, both package-lock versions, `src/main/version.ts` (`APP_VERSION`) and
`extension/manifest.json` must agree (`node scripts/verify-companion-build.mjs`). Check the source locale catalogs with
`node scripts/audit-locales.mjs --strict`. Fix missing or invalid values, mismatched placeholders,
and untranslated guided setup templates before compiling. Identical translated terms can be proper
names and are advisory. The standalone locale audit stays advisory. CI and packaging use strict mode and check source versions; every packaged-runtime smoke test compares the complete Companion payload against source.

On Windows x64, do not treat an existing staged gateway under `build/` as proof of
where it came from. In particular, if the preflight says the staged gateway has
unverified provenance, do not copy the pin into the environment for those old bytes.
Use a previously verified bundle or build a fresh one from the pin.

**Eve laptop, Windows Git Bash (C28):** From the ParadigmEve repository root,
source the local helper in the **same shell** as the candidate command:

```bash
source build/copilot-c28.env.sh && npm run candidate -- c1
```

Replace `c1` with the next requested candidate number. To check inputs without
building, run `source build/copilot-c28.env.sh` alone. The helper is an ignored
local file, not shipped or available in a clean clone. It checks the current
gateway pin and the saved full-tree SHA-256 of the known-good bundle, runs the
gateway preflight, and makes PowerShell 7 (`pwsh`) available to that shell if
needed. It then exports the bundle path, exact source commit, and
`COPILOT_GATEWAY_LOCAL_CHANGES=0`. It does not rebuild Copilot or modify global PATH.
Do not start the candidate in another shell and expect those variables to follow.
From Prime Eve on a candidate with the approved project-shell route, call
`run_project_command` directly: set `program` to `bash`, use the approved project
folder, and supply the complete line above as the only element of `args` (use
the requested candidate number). Review the native Run once prompt. Do not send
this through Code Mode. If the tool connection times out, check the candidate
receipt or running job before considering another build.

**New checkout, missing helper, or changed pin:** Read
`scripts/copilot-gateway-pin.json`. Build from that pin using
`node scripts/build-copilot-gateway.mjs --out <new-empty-directory>`. This checks
out the exact pinned revision and builds with its pinned dependencies. In Git Bash,
make sure `pwsh` (PowerShell 7) is on PATH, then export
`COPILOT_GATEWAY_BUNDLE_DIR` and `COPILOT_GATEWAY_SOURCE_COMMIT` from the build
output, plus `COPILOT_GATEWAY_LOCAL_CHANGES=0`. Quote the bundle path and use a
Windows path that Node can resolve. Before caching for reuse, record the
source SHA and the full bundle-tree SHA-256 using `copilotGatewayTreeSha256`
from `scripts/copilot-gateway-tree.mjs`; only reuse when both still match.
Run `node scripts/prepare-copilot-gateway.mjs --arch x64 --check` and require
`pinned=true` before building. The flag checks the declared input against the pin;
it does not independently prove who built the supplied bytes. The local debug
exception below does not qualify as pinned release provenance.

The numbered local candidate runs the gateway, Companion, and strict-locale
preflights before Electron preparation, full verification, or packaging, even with
`--skip-verify`. Before delivering the candidate, it also compares the unpacked
packaged Chromium Companion payload against the exact source bytes so a stale
same-version extension cannot pass. A `--dry-run` only describes the checkout and
output, not whether the candidate can build. Never use a preflight result as proof
of a shipped or installed build.

Windows x64 packaging also requires the CopilotEve PyInstaller onedir gateway, named by
COPILOT_GATEWAY_BUNDLE_DIR and COPILOT_GATEWAY_SOURCE_COMMIT (its exact 40-character SHA). The
release workflow gets both from `scripts/build-copilot-gateway.mjs`, which builds the commit in
`scripts/copilot-gateway-pin.json` with that commit's `requirements-release.txt` and spec, and
refuses a pin whose gateway build is not the one Eve requires. In CI, packaging refuses any
other commit. A local candidate may supply its own build; its manifest then says `pinned: false`,
which is not build provenance. Packaging stages the executable, `_internal`, MIT license and a
manifest whose `treeSha256` covers every staged file; the packaged runtime smoke recomputes it.
Missing inputs fail the build. Changing the gateway means committing and pushing it, updating the
pin, and raising `REQUIRED_GATEWAY_BUILD`. Windows arm64 ships without the gateway and without
Microsoft Copilot; the smoke test fails if an x64 gateway reaches that package.

A local, explicitly uncommitted **C20–C22 debug** build may instead stage the gateway
with `COPILOT_GATEWAY_LOCAL_CHANGES=1`; its manifest has `pinned:false`,
`localChanges:true` and the actual package-tree digest. CI rejects that override.
This permits private cross-machine diagnosis without pretending an unpublished
working-tree snapshot is the remote pinned gateway commit or a releasable build.

After an explicit Copilot choice Eve starts the gateway only on 127.0.0.1:8000, with
its own app-data session directory, without opening a sign-in browser. The separate
**Authorize local Copilot gateway** button launches interactive authorization only
on request. Opening the ordinary selected Edge/Chrome/Brave browser at copilot.com
does not expose its daily profile cookies to the gateway. A company-account model
catalog and successful live reply remain separate acceptance requirements.

`electron-builder.yml` controls packaging. The output directory is `release/`.

Important policy: generated native/resources are outputs. Change their source/pin/script and regenerate; do not hand-edit staged binaries.

## Windows package

Windows uses assisted NSIS (`oneClick: false`, per-user by default). The installer includes app/extension/native runtime resources.

Private Antigravity C7 evaluation builds from a committed experiment
checkpoint with `scripts/build-candidate.mjs c7` on Windows x64 debug.
The official Google-signed CLI is installed separately: on Windows the
default executable path resolves `%LOCALAPPDATA%\agy\bin\agy.exe` for
each installation's own account. Legacy empty and default CLI-directory
settings adopt that executable path; an explicit custom executable path
remains unchanged. Packaging never installs the CLI, stores an API key,
authorizes a provider or installs Eva or Eve itself. Source and installer
hashes must be recorded before any later controlled installation.
For the separate Gemini API Paid Tier/project/key prerequisites,
full-path CLI checks, and the installed C6 versus uninstalled C7
acceptance distinction, see
[26 — Gemini API workers](26-gemini-antigravity-acp-workers.md).

The current engineering Vault is part of that installer payload as `resources\docs\vault\*.md` under the chosen installation directory. `scripts/smoke-packaged-runtime.mjs` compares the packaged Markdown page set and every page's bytes against the source `docs/vault/*.md` before a candidate is accepted. On first and later app startup, `syncVaultManualMirror()` then mirrors that installed canonical set to `%APPDATA%\ParadigmEve\docs\vault`, replacing current Markdown byte-for-byte and removing stale managed Markdown without touching unrelated neighboring files.

The installer is designed to handle a running Eve. For an upgrade, **do not manually close Eve/Chrome first** just to help it. The external self-reinstall controller exists specifically so the installer may close/restart the app while the controller survives.

### Who starts the installed app afterwards

The launch decision lives in `scripts/windows-installer-acl.nsh` (`customInit` / `customInstall`):

- An **interactive** install always launches the installed app from the installer's own shortcut,
  then auto-closes its completion page. An update launch passes `--recover-companion-browser`
  (plus `--updated` for the private updater); a fresh install passes nothing, so it follows the
  saved auto-connect preference.
- A **silent** install (`/S`, for example run by Eve from inside the app) launches the installed app
  only if **it closed a running ParadigmEve itself**: `customInit` records whether the exact installed
  executable was running before `CHECK_APP_RUNNING` closed it. Without that, an agent-run silent
  reinstall killed its own caller and nothing brought the app back.
- A silent install never launches for the private updater's quit-and-install handoff (`--updated`),
  which already decided whether to relaunch, and leaves `--force-run` to electron-builder's own path,
  so the app is never started twice.

## Self-reinstall flow

`scripts/windows-self-reinstall.ps1`:

1. launches the assisted installer visibly by default; a specifically requested
   `-SilentNoFocus` update instead runs signed-off NSIS `/S` with no wizard,
   preserving the user's active ChatGPT window focus;
2. accepts only known forward/default actions;
3. accepts the installer's “ParadigmEve is running” request and lets it close the app;
4. has a bounded force-stop fallback only if the requested close never retires the app;
5. finishes the installer;
6. resolves the executable from `%APPDATA%\ParadigmEve\install-path.txt`, which the NSIS install
   writes from its final `$INSTDIR`; an older install with no marker may fall back once to the
   historical `%LOCALAPPDATA%\Programs\ParadigmEve\ParadigmEve.exe` location;
7. for 2.4.5 c3 updates, starts/signals Eve in the background with one-shot
   connection and `--preserve-chatgpt-tabs`, leaving the user's foreground work alone;
8. materializes the packaged Companion into the stable unpacked-extension folder.
   Chrome's running extension refreshes itself at its existing idle fence, without
   a browser-profile or ChatGPT-tab restart;
9. preserves drafts, Voice, streaming, selected model and existing tab/window
   state while the extension's in-place recorder re-injection is pending;
10. polls `/recovery` for a current-generation protocol-15 Companion document.
    If an active page prevents immediate refresh, the install may complete with
    Companion proof explicitly deferred, never by forcibly reloading that page.

ParadigmEve installs in one place only: `%LOCALAPPDATA%\Programs\ParadigmEve`. The wizard offers no
folder choice, and the installer overrides `/D=` and any remembered custom path, so updates and
candidate builds always replace the same install instead of leaving copies behind. Because the
uninstaller deletes its whole install folder, both sides refuse a folder that is, contains or sits
inside the data folder `%APPDATA%\paradigmeve`, or that holds `state`, `sessions` or `archive`: the
installer forgets such an old registration (its stray files stay, nothing is deleted) and the
uninstaller quits without removing anything. The install-path marker records the executable path
only; AppData remains a separate state/config location.

The controller's recovery readiness fence is regression-tested against the current bridge protocol
so a successful modern reconnect is not misreported as a failed reinstall.

For a local debug self-test build, pass the suffixed installer explicitly; the controller's no-argument default deliberately remains the canonical shipping filename:

```powershell
npm.cmd run dist:x64 -- --flavor debug

powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows-self-reinstall.ps1 `
  -InstallerPath .\release\ParadigmEve-Windows-x64-debug.exe -SilentNoFocus
```

Do not rename a debug artifact to the canonical shipping filename just to satisfy the default. Artifact identity is part of the build-flavor safety boundary.

### One canonical debug artifact per version

A local self-test build is published once per version as
`ParadigmEve-<version>-windows-x64-debug.exe` in that version's folder of the local installer
directory, with a `.sha` (SHA-256) and `.blockmap` beside it. Self-testing runs only that exact artifact,
never a repo `release/` output, a temp copy or an old install path. A fix to a version that has not
yet passed self-test replaces its artifact; once a version has passed, its artifact stays untouched and
new work goes to the next version. After installing, verify the running executable path and version and
the Companion `version_name` build before judging behaviour.

## “Build succeeded” is not live acceptance

`AGENTS.md` explicitly requires more for “install newest”:

- build the current authorized tree;
- compare installed payload hashes to the package where relevant;
- verify the installed runtime's actual feature flow.

An installer exit code or version label alone is insufficient.

For the current source line, live acceptance includes checks such as:

- View/Pins/Plans surfaces render;
- mandatory Thread chooser works;
- Pins → Create is local/non-conversational, persists nothing before Save, rejects blank/duplicate
  names, and classifies saved objects from Pins/prompt rather than Link/description;
- Plans → Create resolves the durable `plans` starter identity and starts a fresh conversational
  Plan-creation chat; an editable Plans Create form remains deferred beyond this source line;
- Pin/Unpin updates repaint and persist;
- duplicate Pins do not accumulate;
- first-class Plan progress survives restart;
- completed Plans remain Live until explicit archive;
- Archive rebuild/open works from the app-owned local archive, the static `file://` browser shows
  later stable evidence after a historical interrupted assistant row without pretending that row was
  complete, retained native/generated images do not depend on provider URLs after reboot/offline, and
  the static newer/older toggle preserves hash selection/search in English and Swedish;
- the desktop sidebar starts at the measured 188px default while the 205px narrow fallback and
  resize/reset persistence still work; the ParadigmEve brand opens the project GitHub through the safe
  external-link path, and View opens the static archive through the existing zero-payload action;
- `%schedule` availability and `%evecron` duration/edit/pause state survive restart without inventing
  shared-free time from unknown availability or missing duration;
- a due `%evecron` occurrence opens in a fresh schedule-owned chat, becomes Started only from the exact
  browser/session delivery evidence, and becomes Done only from durable task verification without
  duplicating admission or receipts after restart;
- accepted long-running `%requests` work preserves its exact originating request, owning Thread, Plan,
  result/tests, and review state across restart;
- an owning `%thread` is the Plan's primary Source when present, while the completed high-level Plan
  remains Ready to archive until the user explicitly archives it;
- no obsolete connector-maintenance page hijacks the active chat;
- Companion/browser reconnect proves the current build.

For a 2.4.4 c3 acceptance, also inspect a failed user-authored browser
pickup timeout: one **Force Send** action and one **Dismiss**, with no icon
overlap at the actual window width; a browser-claimed/possibly delivered row
must instead offer manual composer restoration, never Force Send. Exercise
guarded Force Send only on a fresh, intentionally created *provably unclaimed*
test message, preserving current human drafts, voice and tab focus. Confirm
no duplicate send and that the original durable row retains its identity.
Measure app memory/CPU and archive write activity across startup, shutdown,
dirty-chat refresh and Archive opening; note that full startup/shutdown
indexing is still a known issue. Check Prime attribution and Request Trail
on real tool calls before treating c3 as an acceptable main-branch candidate.

## Private Antigravity ACP experimental branch (not installed)

The local `experiment/2.4.8-antigravity-acp` branch adds a debug-only,
optional, API-key-backed worker adapter. This **does not** change the
currently installed C4 build or the release/update feed. The CLI executable
must be explicitly installed and configured; Eve does not download one.
The `antigravityGeminiApiKey` secret belongs in the OS-encrypted
`secrets.bin` store, never a Git commit, config JSON, tool response or
browser. Its separate worker runtime is limited to one concurrent task
and a disposable isolated workspace; all permissions are declined.
Only after an authorized private installer and live receipt review can this
experiment be called an installed integration. Do not publish it as 2.4.8
or promote a GitHub release from this experimental branch.

## Runtime updater

`src/main/update.ts` checks two bounded authorities and chooses the higher newer version; the
local feed wins a tie:

1. a local private feed:

```text
<private-update-root>/<version>/SHA256SUMS.txt
<private-update-root>/<version>/<fixed platform artifact>
```

2. the release marked **Latest** in the fixed public repository
   `absol89/ParadigmEve`. Drafts and pre-releases are never offered, and GitHub is checked at most
   every six hours. Publishing a pre-release therefore does not distribute it to installed apps;
   the maintainer's separate Latest promotion is the distribution gate.

The updater:

- accepts only direct version directories;
- rejects symlink/junction authority;
- chooses artifact candidates from current platform/arch/build flavor, never a remote manifest;
- on Windows, checks checksum authority for
  `ParadigmEve-Windows-<arch><flavor>.exe` first and the legacy
  `ParadigmEve-Setup-<arch><flavor>.exe` second. Since 2.3.0 the packages and public release use
  the `Windows` name; 2.2.9 was the bridge release that taught the updater it, so 2.2.8 and older
  installations must update through 2.2.9 or install 2.3.0 manually;
- verifies SHA-256 before staging;
- rehashes staged bytes before install handoff;
- never lets a missing/broken update replace the current app.

On packaged Windows, a staged private installer can be applied automatically at orderly quit. macOS/DEB use supported manual paths; AppImage can self-replace where applicable.

## Public release workflow

The repository's release pipeline builds/smokes supported OS/architecture targets and assembles
installers, the extension ZIP, checksums and native-source/legal artifacts. Public release additionally
uses privacy/history and “do not overwrite existing release” gates. Local laptop development and
current release CI both use the `debug` flavor explicitly, so public candidate filenames retain
`-debug`. macOS ZIPs may remain CI/test artifacts, but the public release and public
`SHA256SUMS.txt` expose the DMGs instead. `dev` still requires the build wrapper to prove a public
GitHub repository.

## Concurrency warning

Do not run two packagers against the same `release/` directory at once. electron-builder and the packaging preparation steps own shared output paths; overlapping builds can remove or replace each other's `win-unpacked`/installer state and leave an artifact whose provenance is unclear.

Before a coordinated package/install pass, check for existing `scripts/package.mjs` / electron-builder / makensis processes and serialize the build.

---

> **Implementation contracts.** The sections below moved here unchanged from the former single-file
> `AGENTS.md` map. Their § numbers are kept so references such as “§14” still resolve; the
> [Vault index](README.md#former-agentsmd-sections) lists where each section lives.

## 20. Build, installation, updater and release

Source, bundle, package, installed bytes and live behavior are separate gates (§3). The app id
is `com.paradigmeve.app`. Native release targets are Windows x64/arm64 NSIS, macOS x64/arm64
DMG+ZIP and Linux x64/arm64 AppImage+DEB. Windows is per-user-capable and `asInvoker`; replacing
the package preserves userData. Synchronize package/main/extension versions deliberately.

`electron-vite` builds main/preload/renderer into `out/`; extension files ship directly without
a bundler. `electron-builder.yml` puts executable tunnel/rg, extension and required native
payloads outside asar. `extension-path.ts` transactionally mirrors the packaged extension to
stable `userData/extension`, never an ephemeral AppImage mount.

Optional FreeFall Parakeet model weights are a separately distributed release asset.
Packaging does not fetch or stage them; packaged-runtime smoke rejects the
model in loose resources or app.asar on every target and flavor.
See [FreeFall model setup](32-freefall-external-voice-setup.md).

On Windows, every install, update and candidate goes to the one per-user folder
`%LOCALAPPDATA%\Programs\ParadigmEve`: the wizard has no folder page, and `customInit` overrides
`/D=` and a remembered custom path. Never install a candidate anywhere else. The stock uninstaller
deletes its whole install folder, so `ParadigmEveUnsafeDir` refuses any folder that is, contains or
sits inside `%APPDATA%\paradigmeve`, or that holds `state`, `sessions` or `archive`: the installer
forgets such an old registration instead of running its old uninstaller there, and the uninstaller
quits without removing anything (2026-10-12: an install that had landed in the data folder let a
2.3.9 candidate's update wipe archive, docs and attachments). NSIS still writes the executable path
to `%APPDATA%\ParadigmEve\install-path.txt`; the external self-reinstall controller reads and
validates that marker before relaunch, with the LocalAppData Programs path as the fallback for an
older install that has not yet written it.

Build flavor is compile-time product authority, not a runtime preference. Local `npm run dev`,
`npm run build` and `scripts/package.mjs` default to **debug**. A **dev** build is admitted only
after the build wrapper proves that at least one configured GitHub remote resolves anonymously to
a public repository; inherited proof is discarded and re-established for each invocation. Release
CI currently sets **debug** explicitly, so every published artifact carries the `-debug` suffix, and
`publish.yml` always creates the GitHub release as a **pre-release**; promoting one to Latest is a
manual maintainer step. Vite compiles the resulting flavor literal into main, preload and
renderer, so changing a runtime environment variable cannot unlock a driver excluded from an
installed build. Non-shipping packages append `-debug` or `-dev` to their artifact name; shipping
keeps the canonical public filenames used by release/update flows.

For the locally installed **2.4.0** Windows self-testing build, packaging used **x64 debug**
so the GPT Chat agent lane remains available. The public v2.4.0 source tag and green
cross-platform source CI do not mean downloadable installers have been published. Preserve
prior installed-build evidence. The locally installed Windows build's recorded source snapshot **did**
include track-separated transcription and responsive Pins files; inclusion is
not proof that their harder live multi-speaker/overlap cases were accepted.
Worker/heartbeat Plan-prompt edits made after that Windows build was packaged remain source-only.
A private Angel display copy may omit `-debug`
only when its filename remains visibly non-canonical (for example
`ParadigmEve-2.2.4-x64-Angel-<hash>.exe`) and its recorded provenance still says the compiled
flavor is debug. Never rename those bytes to the canonical shipping/update filename.
Public arm64 artifacts are a separate release workflow and must never be substituted for
the local debug artifact.

The **2.4.0 source checkpoint is cumulative over earlier public releases**. Git provenance
must say that plainly. Before packaging or claiming a 2.4.0 candidate, inspect
`git branch --show-current`, `git status`, recent history and the tracked release notes. A final
release checkpoint must contain the accepted cumulative 2.4.0 work over that ancestry; package/version
declarations or a stale directory name do not prove ancestry. Do not create/switch a release
branch from stale HEAD while leaving the real cumulative work only in the working tree.
`docs/release-notes/v2.4.0.md` belongs in that cumulative checkpoint. If source changes after a package is built, rebuild before calling the later artifact
current. A dirty worktree is allowed during active integration, but it is not immutable release
evidence and must be described honestly until checkpointed. `scripts/package.mjs` enforces this by
default: packaging requires a clean target-version branch (or exact version tag) and tracked current
release notes. `--allow-uncheckpointed` is an explicit escape hatch for a development package only;
an artifact built through that escape hatch must never be described as the current release candidate.

| Build flavor | Agent drivers included in the product surface |
| --- | --- |
| `debug` | GPT Chat, GPT Work, Ollama, custom OpenAI-compatible |
| `dev` | GPT Work, Ollama, custom OpenAI-compatible |
| `shipping` | GPT Work, Ollama |

Inclusion is not execution-readiness proof. GPT Chat remains the implemented orchestrator and
browser-backed worker executor. Ollama is implemented as a worker-only, one-shot executor: admission
requires an explicit valid endpoint and model, the broker issues exact run/worker authority, the
bounded model/tool loop uses only the authorized Core surface, and the final result returns to Prime.
Ollama workers are terminal after one bounded task and are not revived from a fabricated transcript
after completion or restart. GPT Work and custom remain unavailable as agent executors. Since 2.5.3 every build offers the same backends and
fresh config defaults Prime/Worker to GPT Chat. Only extra diagnostic logging and the LAN group stay debug-only.
The worker execution setting uses `multiAgent.workerRuntime` (`chatgpt` control or
`api`) and an explicitly enabled `experimentalApiWorkers` provider/model selection. An absent
mode retains the existing `execution.worker` setting for migrated installs. API mode reuses the
existing one-shot Ollama/OpenRouter execution principal, Core permissions and durable broker;
it never alters Prime's model or migrates active jobs. Missing explicit opt-in/model fails before
worker admission. A provider approval card seen in an exact delegated ChatGPT worker is recorded
in both that worker session and its owning Prime session, with the native notification directed
to Prime. The provider card itself cannot be moved or silently accepted. No uncertain call is
automatically replayed; these provider approvals still require live acceptance testing.
Recognized saved ids are preserved across build flavors for visibility and explicit repair rather
than rewritten to a fallback.

| Build owner | Contract |
| --- | --- |
| `scripts/build-flavor.mjs`, `scripts/build.mjs`, `src/shared/build-flavor.ts` | Validate/inject `debug | dev | shipping`; public-GitHub admission for dev; compile-time runtime projection. |
| `scripts/package.mjs` | Icons → bundle → explicit target resources/native staging → builder with publishing disabled. |
| `packaging-targets.mjs`, `packaging-versions.mjs` | Supported OS/arch vocabulary and pinned target checksums; fetchers share these authorities. |
| `prepare-packaging-native.mjs` | Exact target node-pty/Sharp/tree-sitter from verified package material; host leftovers cannot win. |
| `prepare-macos-desktop-helper.mjs` | Thin target Swift dylib + matching N-API addon; packaged in-process permission identity. |
| `smoke-packaged-runtime.mjs`, `smoke-macos-{bundle,gui}.mjs` | In-place resource/native-stack checks, Mac bundle/seal and real GUI startup evidence. |
| `generate-third-party-notices.mjs`, `package-native-sources.mjs` | Production notices and corresponding native source inventory/archive; exact lockfile/catalog provenance. |
| `verify-public-history.mjs`, `check-release-absent.mjs` | Public-history/privacy gate and positive proof that publishing will not overwrite a release. |

Generated resources are outputs; change their pin/source/script and regenerate instead of
hand-editing staged binaries. Native and editor dependencies need actual runtime proof. For
“install newest”, rebuild the current authorized tree, compare installed payload hashes to the
package, and verify that runtime's relevant flow. An installer exit code or version label is
insufficient. A dirty-tree snapshot request does not authorize exposing all local Git history.

`update.ts` checks immediately and every minute with one in-flight pass. It has two sources and
takes the higher version (the local feed keeps a tie): the private local feed
(`<userData>/private-updates` or an absolute `PARADIGMEVE_PRIVATE_UPDATE_DIR`), and the release
GitHub marks **Latest** in `absol89/ParadigmEve`, asked at most every six hours. That repository
is a compiled constant; never make it configurable or take it from a response. Pre-releases and
drafts are never offered, so a published release reaches installations only when the
maintainer promotes it to Latest. Asset URLs are built from the repository, a validated tag and
the artifact candidates of this build's own flavor (`-debug` builds take `-debug` artifacts), and a
redirect may land only on GitHub hosts. A Latest release without this flavor's artifact is
offered as its release page. A Latest release without any file for this platform and architecture
is not mentioned at all; versions up to 2.5.2 still announce it on macOS and to DEB installs. Download to a partial file, verify SHA-256 against the release's
`SHA256SUMS.txt` before staging/adoption, and rehash at ordinary quit before handing off. Windows NSIS/Linux AppImage can apply automatically; macOS/DEB present the supported manual
path, development does not stage. Explicit install may relaunch; ordinary quit does not force
relaunch. Failed checks never replace a verified staged candidate with unverified bytes.

**Windows installers are `ParadigmEve-Windows-<arch>-debug.exe` since 2.3.0.** 2.2.9 was the
filename bridge: it still published `ParadigmEve-Setup-<arch>-debug.exe`, but its updater accepts
both names and prefers `Windows` when both are checksum-authorized, so 2.2.9 updates to 2.3.0
automatically. 2.2.8 and older only know `Setup` and must go through 2.2.9 or a manual install.
The updater keeps accepting the legacy `Setup` name second.

`ci.yml` verifies Windows x64 and Linux x64 on every push and pull request. `macos.yml` runs the same
steps on macOS arm64 and x64 every four hours on `main` until the current commit passes on both, and can be
dispatched by hand at any ref (`gh workflow run macos.yml --ref <ref>`). It is separate because GitHub often has no
free Mac and a push would cancel a macOS job that had started. The two Macs come from separate pools, so an Intel
result can arrive while no Apple Silicon Mac is free. It never replaces the arm64 one. A release still needs macOS: `publish.yml`
builds through `release.yml`, whose macOS jobs run `verify:ci` on the exact tag before packaging.
Native `release.yml` builds/smokes all six targets, then
assembles installers, extension ZIP, native-sources archive and `SHA256SUMS.txt`. `publish.yml`
is dispatched **at the reviewed version tag**, calls that reusable build in the same run,
requires `docs/release-notes/vX.Y.Z.md`, rechecks versions/privacy/hashes and refuses an existing
release. A tag alone does not build/publish. To publish the exact files that were tested, build a
candidate first (`gh workflow run release.yml --ref <branch with the version in its name>`), tag the commit it
was built from, and dispatch `publish.yml` at the tag with `-f candidate_run=<run number>`. It then builds nothing:
it refuses a run that failed or built another commit, and checks every hash. GitHub keeps a candidate for 30 days. Do not
mix in artifacts from anywhere else.
`publish.yml` and `release.yml` build Windows, macOS and Linux unless one is switched off at dispatch
(`gh workflow run publish.yml --ref vX.Y.Z -f macos=false`). The release then opens with a line that says which
platform is missing, and its checksums list only the attached files. To add the missing files, dispatch again at
the same tag with `-f add_to_release=true` and only that platform on. This builds from the same tag, refuses
to replace files, extends `SHA256SUMS.txt` and removes the line. Promote a release without macOS to Latest only
knowingly: macOS installs up to 2.5.2 then announce an update that has no macOS file yet.
Current release CI sets **debug** explicitly. macOS ZIPs may remain candidate/test artifacts, but
the public release surface and public checksum file omit those ZIPs and retain the macOS DMGs.

`verify:notices` checks installed production dependencies against the lockfile and rejects
missing license material or mismatched reviewed catalog hashes. Custom package updates cannot
inherit an older license review. Notice completeness and native source/replacement obligations
are separate checks; inspect the actual assembled artifacts. Hooks installed with
`npm run hooks:install` help keep personal identities/session provenance out of public history.
Release completion requires every target, assembly/hash check, Publish and public artifact
inspection to pass, preserving the user's exact requested title/changelog.

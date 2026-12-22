# ADR 0006: Delegate launches use verified binaries and the Run programs approval

Status: Accepted, 20 December 2026 (release/2.5.3).

## Context

Eve delegates work to Codex CLI, Claude Code and Antigravity (Gemini) workers. Before 2.5.3 the
%codex and %claude Threads asked Eve to find and start the CLIs herself, which depended on PATH,
npm shims and the shell. Antigravity workers could not run project commands on any platform, and
their model choice used a fixed fallback list. Each route had its own approval idea, and the
user had to learn several of them.

## Decision

**One launcher for provider CLIs.** `provider_cli` (core tool, `src/main/mcp/provider-cli-tool.ts`)
starts only a native binary found in an official install location (`src/main/provider-cli.ts`),
never PATH, a shell alias or a script shim. The file must have a native header (PE, ELF or
Mach-O) and a signer from the publisher's exact set: Authenticode CN/O on Windows, Developer ID on
macOS, and on Linux the same ownership and write-permission check Eve uses for the Antigravity CLI.
Reparse points are refused on Windows; macOS and Linux follow the symlink and check its target.
The SHA-256 is checked again just before launch.

**Read-only, prompt on standard input.** Codex runs with `--sandbox read-only` (resume pins
`sandbox_mode="read-only"` through `-c`, because `exec resume` has no `--sandbox`), and
`--ignore-user-config` keeps the user's own config out while sign-in still works. Claude Code gets
`Read,Grep,Glob` only, `--strict-mcp-config` and no slash commands. The prompt never appears in
argv, so the approval dialog shows its length, digest and first 240 characters instead.

**The model is the user's explicit choice.** Settings > Workers holds one exact model id per CLI.
Empty turns runs off. Eve never fills it in, and a resumed session must match the provider, folder
and model it was started with.

**Sign-in is the CLI's own, on a click.** Settings shows whether each CLI is signed in and starts
`codex login` or `claude auth login` only when the user presses Sign in. Changing a model never starts
it, because that would open a browser page nobody asked for. Eve keeps no part of the sign-in and does
not offer it as a tool; the state is read again when the CLI exits, whatever its exit code.

**Success is the provider's verdict.** A run succeeds only when the provider reports it did, with a
session id, not on exit code 0. The observed model comes from the provider's own output, so a
substituted model shows as unverified.

**One approval setting for every delegate.** Provider CLI runs and Antigravity project commands
follow the Workspace Run programs setting (`src/main/delegate-approval.ts`). Without its
auto-approve, each run or command asks once in a native dialog. With it on, eligible runs start
without asking. App-chat turns always ask. A provider run counts as an unsandboxed launch (network
allowed), so it uses the coordinator's `explicit-unsandboxed-user-opt-in` scope.

**Antigravity project commands.** A read-write worker may run only recognised project commands
while Run programs is on. Linux and macOS wrap the CLI in bubblewrap or sandbox-exec after a probe.
Windows has no such runner, so commands need Run programs (unsandboxed) and run with the user's
account. The old `agentRuntime.antigravity.shell` opt-in stays retired.

**Antigravity models.** A worker may explicitly ask for any model advertised by the live
Antigravity catalog. Without an explicit request, Eve chooses Helium first, Neon second,
and Hydrogen only when neither of the first two is advertised. If none are available,
the worker fails closed instead of silently adopting the CLI default. Eve confirms the
selected model before the prompt is sent; ambiguous results are not retried on another model.

**Same worker routes in every build.** Debug, dev and shipping builds offer the same agent backends
and the Worker execution settings, and fresh config defaults to GPT Chat workers, the route that runs
without extra setup. Only extra diagnostic logging and the LAN group stay debug-only.

**Retained ChatGPT catalog (upstream #2251).** After a failed or pending refresh, Goal helper models
are passed to native picker confirmation instead of being dropped (`catalogDeniesUnlisted`). Worker
spawns keep Eve's stricter rule: retained choices refuse an unlisted model with a clear error, so a
model never changes silently.

## Consequences

The user sees one setting for delegate approvals instead of one per route. Auto-approve on Windows
lets Antigravity commands run unsandboxed without a prompt; that is the same trade the user already
accepts for Run programs (unsandboxed). Live Codex and Claude runs, the macOS and Linux signer
checks and live Antigravity command runs are covered only by offline tests so far.

Implementation: `src/main/provider-cli.ts`, `src/main/mcp/provider-cli-tool.ts`,
`src/main/provider-cli-app.ts`, `src/main/delegate-approval.ts`,
`src/main/antigravity-worker-executor.ts`, `src/main/antigravity-worker-model.ts`,
`src/shared/chat-models.ts`. Validation: `test/provider-cli.test.ts`,
`test/antigravity-coding-worker.test.ts`, `test/antigravity-acp.test.ts`,
`test/chat-models.test.ts`.

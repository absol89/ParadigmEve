# ADR 0008: Recover project execution without losing approval boundaries

Status: Proposed for release/2.5.3. This record defines the C3 gate; it does not
describe implemented or shipped behavior.

## Context

v2.5.0 Core could run shell text and scripts, batch work in one shell, poll
background commands, and send stdin to the same proven session. Its approved
starting folder was not OS confinement. v2.5.2 retired the general Core shell.
The current 2.5.3 Windows C3 source restores only one-shot host command execution.
Do not package or install C3 on the strength of that partial restoration.

The 12 MB aggregate input budget and four kept files in ADR 0007 are limits of
the existing small Node snapshot lane, not OS sandbox limits. Raising those
numbers in the current in-memory transport is not equivalent to project support.

## Required workflow and authority

| User choice and scope | Required result |
| --- | --- |
| Run programs off, read-only, unknown caller or missing backend | No execution, stdin or writeback; no fallback to another tool. |
| Approved project, auto-approve off | The OS approval shows the exact scope, command or input, execution mode and risk. Run once executes; Deny, dismissal and expiry do not. |
| Approved project, auto-approve on | General project workflows run without repeated prompts under an OS-enforced workspace policy, or through explicitly pre-approved operations whose scope is enforced. An approved starting directory alone is not enough. |
| Explicitly opted-in host execution | Restore general shell and script workflows with an exact native approval. Warn that the operating system does not confine the command or descendants to the working folder. Do not equate unrestricted host autostart with folder-only auto-approval. |
| Proposed work outside approved roots | Show the exact requested target and operation for one-time consent; do not silently create a permanent root. Denial or lack of a safe route means no execution. For a scoped runner a temporary grant changes only the approved target and expires. |
| Live interactive session | Bind output polling, input, cancellation and ownership to the same proven session and current grant. For an agent-controlled host terminal, starting the session does not pre-approve unknown future agent input. A user-opened native terminal is human-controlled, not an agent input bypass. |

Use the existing folder picker, authorization broker, native presenter and
host-runner interfaces. Discover and expose supported shells and execution modes
from the actual backend, not from assumptions about a provider or the host OS.
A worker or orchestrator with a proven, appropriately scoped grant must be able
to finish assigned work; a read-only worker must stay read-only.

Host execution cannot make an OS promise to prompt before arbitrary effects:
a package lifecycle hook, subcommand or program can access another path without
declaring that path to Eve. If a platform cannot enforce folder scope for the
automatic route, show that limitation and retain explicit Run once. Do not silently
substitute host execution for an unavailable sandbox.

## Project sandbox outputs

Provide a scoped working copy, with incremental disk-backed staging and a
bounded session budget. A write-capable worker should be able to submit a reviewed
change set with at least 100 nested files and 12,000,000 bytes per file, including
100 files of that size in a job (1,200,000,000 bytes of file content). Disk staging
and recovery overhead are separate from that content budget. Transfer by streaming
or staged artifacts, not by serializing all bytes into tool output or retaining
them in RAM. Preserve realistic input trees and explicitly qualify build toolchains;
do not infer full project build support from the ability to keep output files.

Capture added, edited, and removed files in a bounded manifest with before/after
identity, size and digest. The worker retains the context to adapt and submit its
own changes. Bind review and apply to the exact manifest, target root and worker
grant. Recheck for concurrent user edits, symlinks, path escapes and stale grants;
return conflicts with the staged result intact. Provide explicit receipts for
what applied, what did not, and any cleanup or cancellation. Never silently replace
a concurrently edited original or report a discarded output as delivered.

## Candidate gates

- Win10 and Win11: PowerShell, cmd and Git Bash; macOS: standard zsh/Bash;
  Linux: Bash/POSIX as discovered. Test from the installed Eve tool entry point,
  not just a unit-test launcher. Verify an actual build, Git, and a non-npm
  workflow on each supported platform, including environment setup in the same shell.
- Exercise manual Deny, Run once, approved-scope auto-approval, a temporary
  outside-folder approval and cancellation. Verify correct behavior from the
  tray/background, with neither unattended host fallback nor reused human approval.
- Exercise live output polling, same-session stdin, ownership change, process
  cleanup and recovery of a long build after transport timeout without a duplicate.
- Exercise a sandbox worker adding, editing and deleting files; stream through a
  representative large binary and the 100-by-12-MB capacity case. Verify review,
  exact apply, conflict preservation, revoked grants and no duplicate apply.
- Check every advertised provider and worker route independently. A Prime pass
  does not certify delegate routes. On unsupported platforms or modes, report
  what remains unavailable and keep the release gate open.

Do not claim an installed result until the candidate is built from the exact
verified commit and tested under the documented settings.

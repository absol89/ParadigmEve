# ADR 0007: Eve keeps named new files from the program sandbox

Status: Accepted, 20 December 2026 (release/2.5.3).

## Context

`run_program` runs a Node script against an offline copy of the files it lists, and the copy is deleted
when the run ends. Anything the program wrote was lost, so a script could report results but never
produce a file. A Codex-written patch from the 2.5.2 cycle published outputs by renaming them through a
new mode of the native Windows guard. It was Windows-only, changed a hash-pinned native helper, and
was never reviewed. Separate worktrees for adoption are ruled out: they broke the 2.5.1 release.

## Decision

- The caller names up to four new flat file names in `keep`, with the same extensions `run_program`
  accepts as inputs. Reserved device names and credential-like names are refused. The script writes
  them under `EVE_PROGRAM_SCRATCH`.
- Keeping files is a write to the user's folder, so it needs the Create permission and is refused for
  app chat turns and the unsandboxed Windows mode. A name that already exists in the working folder,
  or that repeats an input, stops the call before anything launches.
- The names are part of the approval: they go into the approval fingerprint and are shown in the
  native dialog. Auto-approve under Run programs covers them like any other contained run.
- The backend reads the files after a zero exit, before it deletes the snapshot. It takes only regular,
  single-link files, 2 MB each and 4 MB in total, and reports every other name with a reason. A
  failed run keeps nothing.
- The broker checks that the backend returned only requested names with matching SHA-256 digests,
  rechecks the grant before each file, and creates each file with an exclusive, no-follow create.
  An existing file is never replaced. The result lists `kept` and `notKept`.
- Adoption is plain Node file I/O in the broker, so it works unchanged on every platform that has a
  contained backend. No native helper changes.

## Consequences

Scripts can produce files without unsandboxed access. The Codex rename patch stays unapplied; its
notes remain in the 2.5.2 installer folder for reference only. macOS and Linux gain `keep` as soon as
they get a contained `run_program` backend, since only that backend's scratch read is
platform-specific.

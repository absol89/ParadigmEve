# ADR 0010: Sandbox edits return as a reviewed change set

Status: Accepted for release/2.5.3. Implements the project output section of
[ADR 0008](0008-project-execution-parity.md).

## Context

The snapshot sandbox could return four new files of 2 MB. It could not edit an existing file. Those
limits belonged to Eve, not to Windows.

## Decision

- `sandbox_project` runs a script in a writable copy. The original tree stays denied to the container.
- Eve compares the copy with its baseline after the process ends and stages changed content on disk.
  Up to 128 files, 12 MB each and 1.2 GB may change. Inputs may total 1.5 GB, so a full-size change set
  still fits beside its script.
- Running follows sandbox auto-approve. Applying always asks, because review is the point of this route.
- Apply is all or nothing for conflicts found before writing. A conflict keeps the proposal.
- `.git`, `.env` and `node_modules` never cross in either direction.

## Consequences

The container runs only the pinned Node executable, offline. It is for scripted edits and generation,
not for builds that need Git, npm installs or compilers; those use the terminal. macOS and Linux have no
qualified container, so this tool is absent there.

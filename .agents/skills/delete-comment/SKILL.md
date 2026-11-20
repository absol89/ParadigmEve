---
name: delete-comment
description: Audit and remove ParadigmEve comments in small evidence-backed batches, migrate decisions to ADRs and track workaround debt without breaking source behavior.
---

# /delete-comment

Use this repeatable review when the user asks for code comment cleanup. Read
AGENTS.md and the relevant Vault and nested AGENTS.md first. Work on the current
branch and preserve unrelated work; do not publish, tag, install or restart Eve.

1. Run `npm run audit:comments` to measure current first-party source comment
   debt. The private complete queue can be refreshed with
   `node scripts/comment-ratchet.mjs --inventory`. This writes to ignored
   `docs/evidence/comment-inventory.json`; it does not imply review completion.
2. Choose a bounded group of source files, inspect the enclosing functions,
   callers and tests, and assign exactly one category to each actual comment:
   **Tautology**, **Stale**, **Excuse**, **Decision Record**. Do not classify a
   safety fence as an Excuse merely because it mentions a workaround.
3. Delete tautological and demonstrably stale comments. For Excuse comments,
   record the design flaw and acceptance criteria in a **private, ignored local
   report under `docs/evidence/`**, not a GitHub issue or pull request.
   Never publish unpublished 2.4.6+ implementation details, especially
   Copilot code, in issue titles, descriptions, examples or review comments.
   Public issue #10 is a pre-existing demonstration and is not a precedent
   for creating further public comment-cleanup issues.
   For Decision Records, create or update one focused
   `docs/adr/NNNN-description.md` entry with context, choice, tradeoffs, and
   implementation/tests, then delete the relocated source comment.
   For TypeScript/JavaScript, use `node scripts/delete-comments.mjs --file <path>
   --lines <first-line,...> --category <category>` to preview, then add `--write`
   only for the reviewed span. Supply `--adr` for a decision or `--private-report`
   pointing to an existing ignored Markdown report for an excuse. The tool finds
   exact parser spans, distinguishes standalone and inline
   comments, applies edits in descending source offsets, and checks the resulting
   code tokens. Never delete a whole line that also contains executable code.
4. Preserve required copyright notices, license directives, shebangs,
   compiler/tool pragmas and machine-consumed annotations. If a removal would
   change behavior or tooling, stop and explain the exception rather than
   classify it as clutter.
5. Run `npm run lint:comments`. The frozen first-party comment baseline
   rejects new comment content or additional copies; do not regenerate it
   to silence a failure. Reduce the outstanding count by a reviewed slice
   and keep a clear record of unreviewed items for the next pass.
6. Run syntax/typechecks and relevant affected tests. Report exactly which
   comments were reviewed, which lines were removed, their ADR/issue paths,
   remaining inventory, and the conservative comment-only line upper bound.

This repository skill is a checked-in procedure; it does not install itself
into an existing Eve Skills library. An agent/client that supports repository
skills can discover it by name.

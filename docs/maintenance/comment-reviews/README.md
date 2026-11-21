# Comment review worker queue (read-only)

Source branch: `release/2.4.7`; source checkpoint: `6fc80e678dc621174a5916d34d30192b5940ef9b`.
The private complete comment inventory is `docs/evidence/comment-inventory.json`.
Each file must be independently reviewed; parser counts are not classifications.

## First batch — 20 November 2026

| Worker | File | Review output | Result |
| --- | --- | --- | --- |
| worker-8 | `scripts/build-candidate.mjs` | `build-candidate-mjs.md` | Failed to start: `selection_changed_after_close` |
| worker-9 | `scripts/eve-doctor.mjs` | `eve-doctor-mjs.md` | Failed to start: `selection_changed_after_close` |
| worker-10 | `scripts/harness.mjs` | `harness-mjs.md` | Failed to start: `selection_changed_after_close` |
| worker-11 | `scripts/afterpack-macos-adhoc-seal.mjs` | `afterpack-macos-adhoc-seal-mjs.md` | Failed to start: `selection_changed_after_close` |
| worker-12 | `scripts/audit-locales.mjs` | `audit-locales-mjs.md` | Failed to start: `selection_changed_after_close` |

**Do not mark these files reviewed.** The failures occurred before worker task
execution, so no comments were classified and no deletion lines were approved.
c52 (installed 2026-11-20) is the admission fix under dogfood: start one worker
first; once it reaches task delivery, resume the batch.

## Expected worker report

For each comment in the assigned file, record its original 1-based start line,
exact comment text or identifying excerpt, category (`Tautology`, `Stale`,
`Excuse`, `Decision Record`), reason, standalone-versus-inline layout and
recommended deletion span. For `Excuse`, propose an issue with acceptance
criteria; for `Decision Record`, propose an ADR. Preserve legal and
machine-consumed directives. A worker documents; **Prime reviews and alone
authorizes any code deletion**. Use descending source offsets after approval,
with token-preservation and relevant tests.

At most five workers may be active concurrently, one file per worker. Do not
count an invitation as a completed review. The first batch is blocked by
model selection, not by comment parsing or source access.

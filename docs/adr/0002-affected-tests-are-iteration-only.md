# ADR 0002: Affected tests accelerate iteration, not acceptance

Status: Accepted, 20 November 2026.

Context: Running every Vitest suite after every local change is expensive, and agents
can write tests that merely restate implementation logic. Vitest can discover tests
importing changed source, but its import graph does not cover filesystem reads of
extension scripts, generated assets, native code, shared setup or runner changes.

Decision: The local test:affected command compares the working tree with an explicit
Git commit (HEAD by default, an older base for committed changes). It uses Vitest
changed-file discovery for narrow source/test edits. Infrastructure, extension,
native or test-setup changes force the full Vitest suites, as do unmapped source
edits. The computer and mcp-shutdown suites remain in dedicated processes.
Full verify:ci, packaging checks and live installation gates remain required at
their respective acceptance boundaries.

Consequences: Safe fallback may still run all tests during extension or tool changes.
A green affected run is diagnostic feedback, not evidence of cross-platform packaging
or runtime correctness. Cloud agents must use an available Git comparison commit;
no cloud run may be described as validating unpublished local source by itself.

Implementation: scripts/test-affected.mjs; package.json; docs/vault/11-debugging-playbooks.md.

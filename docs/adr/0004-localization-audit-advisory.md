# ADR 0004: Keep localization audits advisory while detecting missing exact keys

Status: Accepted, 20 November 2026.

## Context

ParadigmEve's localized catalogs intentionally permit English fallback during
incremental translation. A missing translation or a string identical to the
English key is therefore not sufficient evidence of a broken release; proper
names may legitimately be the same across languages.

However, guided setup runs in the main process and forwards status strings to
the renderer for localization. The renderer performs an exact-key lookup; a
near-match in the main-process literal silently displays English despite
otherwise complete language catalogs.

## Decision

`scripts/audit-locales.mjs` reports missing/English-identical catalog entries
as advisory warnings and continues rather than failing a build. It separately
scans the main-process guided-setup source for literal status templates,
normalizes the connector-name interpolation, and warns when a template lacks
an exact Swedish-key catalog entry. This additional check remains advisory
under the same incremental-localization policy.

## Consequences

The audit can catch silent English fallback and key drift without blocking
private candidate builds while translations are incomplete. A successful
audit exit code means the script ran, not that all locales are fully translated;
its warnings and exact-key counts must be reviewed separately.

Implementation: `scripts/audit-locales.mjs`, `src/main/setup-assistant.ts`,
`src/renderer/locales/`. Validation: `npm run audit:locales` and current
localization tests.

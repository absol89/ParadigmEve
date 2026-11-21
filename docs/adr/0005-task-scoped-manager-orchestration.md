# ADR 0005: Task-scoped managers inside the existing worker broker

Status: Accepted for implementation, 21 November 2026. The first slice is implemented on
`release/2.4.8`. There is no live proof yet.

## Context

In 2.4.7 every worker report goes to Prime, the user-facing conversation, and Prime refills
worker slots itself. With many workers, Prime turns into a relay instead of staying available
to the user. Claude's coordinator, thread and subagent model, and OpenAI Symphony's
issue-scoped runs, both put a task-scoped owner between the user-facing agent and the workers.
That owner reviews results and surfaces only deliberate outcomes.

A review of the first draft spec against the 2.4.7 code found four gaps:

- Every worker chat that reaches a stable final is finished automatically, and its text is
  reported to Prime. A manager is a worker chat, so every manager turn end would reach Prime.
- A sleeping manager with its slot released could not be woken when its workers filled every
  slot (`NO_FREE_SLOT`).
- Prime's attention rows are a Prime-session input. Worker chats are woken through their broker
  inbox and the revival path, so reusing attention rows for a manager would put two writers on
  one chat.
- Slots are counted per backend class, and only GPT chat workers can be revived.

## Decision

1. **One broker, one Run, one hop.** A manager is an ordinary GPT chat worker marked
   `kind: 'manager'` with a broker-generated `taskId` and `taskState`. Its workers carry an
   immutable `reportsTo` and the same `taskId`. Only Prime spawns managers. Only an open,
   slot-holding manager spawns managed workers. Managed workers cannot spawn.
2. **One report recipient resolver.** Every lifecycle report about an agent goes to Prime for
   unmanaged workers and managers, and to the exact manager for managed workers. An unresolvable
   relationship fails closed and is never re-addressed to Prime.
3. **Routing table.** Prime talks to unmanaged workers and managers. A manager talks to Prime and
   to its own workers. A managed worker talks only to its manager.
4. **Quiet turn end.** While its task is open, a manager's implicit stop (stable final, silence)
   records its result and sleeps without reporting to Prime or creating a Prime attention turn.
5. **Reserved slot.** A sleeping manager with an open task keeps counting against its class
   limit, except when it is the one being woken, so a worker's report can always wake it.
6. **Wake through the worker path.** A managed worker's report wakes its sleeping manager through
   `stageQueuedWorkerRevivals` after the critical persist, never through a Prime attention row.
7. **Explicit close.** `agents action=finish` by a manager closes the task, and it is refused
   while any of its workers holds a slot. That report is the only manager output that creates a
   Prime attention turn. A decision request is a finish with `DECISION NEEDED`. A Prime message
   to a closed manager reopens the task and revives the same chat.

## Consequences

- The behavior of unmanaged workers is unchanged, and older snapshots restore without migration
  because the new fields are optional.
- Prime receives one consolidated report per task instead of one per worker.
- Managers cost one reserved slot for as long as their task is open, even while idle.
- Task stall timers, cancellation, per-worker path ownership, descendant-scoped status and live
  proof on Windows, macOS and Linux are still open (spec §8 Stage D and E). Vault pages 05 and
  18 change only after live proof.

Implementation: `src/main/agents.ts`, `src/main/mcp/tools-core.ts`, `src/main/bridge.ts`,
`src/shared/session.ts`. Validation: `test/agents-manager.test.ts`, the existing broker suites,
`npm run typecheck`. Design detail:
[task-scoped-manager-orchestration-spec-2.4.8](../task-scoped-manager-orchestration-spec-2.4.8.md).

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

## Amendment after the c1 Windows dogfood (21 November 2026)

In c1, the browser recorded none of the manager chat's turns, so the manager never reached a
stable final. The broker parked it when the first worker reported and queued a typed revival. That
revival needed the same page to become ready, timed out after 90 seconds, and the failure report
was silenced as quiet manager progress. Two worker reports stayed unread. The decision now adds
four rules:

8. **Managers wait in-band.** `agents action=wait` (managers only, at most 30 seconds) returns as
   soon as a report or message reaches the manager's inbox, and the kernel offers it on that same
   result. While a manager waits, the bridge never parks it for typed delivery. A typed revival
   remains the fallback when a manager ends its turn.
9. **A failed manager wake is critical.** It reaches Prime once, with the task ID and the number
   of unread inbox messages. Routine progress stays quiet.
10. **Fair share.** Each open manager may run at most
    `max(1, floor((class limit - open managers) / open managers))` workers at once. With six GPT
    slots and three managers that is one each, so three managers and three workers run together.
    A manager over its share gets `MANAGER_CHILD_LIMIT` and starts the rest after a report. The
    user's slot setting is never raised.
11. **Parked capacity.** The free-slot count of a parked family subtracts its sleeping open managers.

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

A worker's effect gets a durable receipt before it runs, and a tool error settles it as `unknown`, which blocks
the same action from then on. A finish, message or spawn that failed to save is different: the broker rolled it
back and told the caller to retry. Only the code that completed that rollback marks the call, the receipt then
settles as `refused`, and the same request may try again. Any other error, and a rollback that itself fails,
stays `unknown`.

# 2.4.8 — Task-scoped manager orchestration (technical design)

Status: **Accepted for implementation as ADR 0005; first slice implemented on `release/2.4.8`. No live proof yet.**  
Baseline: private annotated source tag **v2.4.7**.  
Branch/worktree: **release/2.4.8** / **ParadigmEve-2.4.8**.  
Decision record: [ADR 0005](adr/0005-task-scoped-manager-orchestration.md).  
Decision owner: the user. Build, install, tag and release each need separate authorization.

## 1. Problem and success criterion

An Eve-managed GPT worker can already run an authorized `apply_patch` under its own recorded identity. The remaining bottleneck is organizational. In the single-family star, every worker result goes to Prime, and the Prime conversation evaluates results and refills worker slots. A busy, user-facing Prime should not have to relay every routine review, retry or follow-up assignment.

**Goal:** Prime delegates one bounded task to one persistent manager chat. The manager starts and coordinates its own bounded workers, receives their exact results, reviews them, sends corrective nudges, and decides which verified outcomes Prime and the user need to see. Prime stays free for new user requests and approvals. The manager is not a new execution engine.

**Acceptance headline:** one manager and two test workers edit and verify two independent disposable files. Each worker reports to the manager, and the manager handles a follow-up without Prime doing any work. The originating Prime receives only a deliberate final report or escalation, with correct IDs and no duplicate sends. This must pass on Windows, macOS and Linux.

### Reference models

| Property | Claude (Projects threads, Code subagents) | OpenAI Symphony | This design |
| --- | --- | --- | --- |
| Unit of delegation | One thread or subagent per task | One tracker issue per run | One manager per task ID |
| Result channel | One explicit final report to the parent | Tracker state, PR and comments through tools | Explicit `finish` to Prime; turn ends stay quiet |
| Nesting | Coordinator, then thread, then subagents | Flat | Prime, then manager, then workers (one hop) |
| Capacity | Bounded parallel subagents | `agent.max_concurrent_agents` (global and per state) | Existing per-class slot limit, with manager reservation |
| Stall handling | Timeouts on the agent turn | `codex.stall_timeout_ms`, capped retry backoff | Existing detached-silence sleep; task stall timer in Stage D |
| Human handoff | Thread marked blocked or review-ready | Handoff state such as "Human Review" | Manager `finish` carrying DECISION NEEDED |
| Isolation | Separate context per agent | One workspace directory per issue | Per-worker declared paths (Stage D); shell remains unconfined |

## 2. Source facts (baseline v2.4.7)

- **src/main/agents.ts:** one durable broker owns Run, Agent, the run-incarnation ID, inboxes, staged spawn/message/finish barriers and status. `assertRoute` enforces the Prime↔worker star. `spawn`, `stageMessagesActive`, `planFinish`, `publishFinish` and `statusForCaller` are the modification seams.
- **Slots are per backend class** (`gpt`, `ollama-local`, `ollama-cloud`, `openrouter`, `custom`; `workerLimitForClass`), not one GPT pool. Only `invited`, `active`, `detached` and `waking` occupy a slot. `sleeping` does not.
- **Every worker chat that reaches a stable final is finished automatically** (`stageWorkerConversationFinish`, called from the bridge's observation handler). The worker sleeps, frees its slot, and its final text becomes a report pushed to Prime's queue, followed by a Prime attention turn (`queuePrimeWorkerAttention`). A manager is a worker chat, so without a new rule every manager turn end would reach Prime.
- **Report text is Prime-shaped:** `planFinish`, `sleepAgent`, `failAgent`, `failWorkerRevival`, the ceiling finish and the revival notice all address `PRIME_ID` directly.
- **Two delivery paths exist and must not be mixed.** Prime is woken by a Prime-session input row (`enqueueWorkerAttention` in `session/input.ts`). Worker chats are never typed into by that input lane (`goalWorkerChat`). They are woken through their broker inbox plus `stageQueuedWorkerRevivals` and `wakeQueuedStoppedWorkers`. **A manager is woken through the worker path, never through an attention row.**
- **Waking a sleeping worker needs a free slot in its class** (`NO_FREE_SLOT`). A sleeping manager whose workers fill every slot could not be woken by a worker's blocker message. That is a deadlock unless the manager's slot is reserved.
- Ollama, OpenRouter and custom workers are terminal when they finish. Only GPT chat workers can be revived.
- **src/main/mcp/kernel.ts:** exact worker identity and durable tool receipts come before any effectful call. Nothing in this design lets a manager claim a worker's execution identity.
- **src/main/mcp/tools-core.ts:** the `agents` tool handles spawn, message, status and finish. It is extended additively, with no parallel manager tool.
- Broker worker settings allow at most 8 workers per class. The 75-subagent load that triggered the c54 renderer fix ran through native ChatGPT Work subagents, outside this broker. It is still the scale the UI has to survive.

## 3. Model

**One broker and one durable Run per Prime family.** A task-scoped manager relationship is added inside that Run. There is no new agent manager, second database, second executor or new UI.

- A **manager** is an ordinary Eve-managed GPT chat worker with `kind: 'manager'`, a broker-generated `taskId` and `taskState: 'open' | 'closed'`. It keeps its exact worker, chat and session identity and its normal model and effort. Managers require the `gpt-chat` worker backend, because they must be revivable.
- A **managed worker** has an immutable, broker-assigned `reportsTo` (the manager's ID) and the manager's `taskId`. An unmanaged worker has neither field and reports to Prime exactly as in 2.4.7.
- Only Prime may spawn a manager (`workers[].kind = "manager"`). Only an open, slot-holding manager may spawn managed workers. Managed workers cannot spawn. **Depth limit: one manager hop.**
- A manager's authority is the user's existing grant. It gets no new approval power from its role.
- These fields live in the existing AgentInfo snapshot. User-authored task text is never a relationship credential. On restore, a broken relationship (unknown manager, mismatched task ID, manager with `reportsTo`, manager without a valid task) fails that row closed. It never silently redirects reports to Prime.

## 4. Routing

| From → To | Allowed? |
| --- | --- |
| Prime → unmanaged worker or manager | yes |
| Prime → managed worker | **no**: message its manager |
| Manager → Prime | yes (milestone; delivered in-band) |
| Manager → its own managed workers | yes |
| Managed worker → its manager | yes |
| Managed worker → Prime, a sibling or another manager | **no** |
| Unmanaged worker → Prime | yes (unchanged) |

Every lifecycle report about an agent (finish, sleep, failure, failed wake, ceiling finish, "awake again") is addressed by one **report recipient resolver**:

1. An unmanaged worker or a manager reports to Prime.
2. A managed worker reports to its exact manager (same owner map, `kind = manager`, same `taskId`).
3. Anything else has no recipient. The report is retained on the worker and logged as blocked. It is never re-addressed to Prime.

## 5. Manager lifecycle (the turn-end rule)

- **A manager's stable final or other implicit stop is quiet while its task is open.** The manager sleeps, its result is recorded durably, and **no report is queued for Prime and no Prime attention turn is created**.
- **An open manager keeps its slot reserved while sleeping.** Admission (`spawn`, revival, `freeWorkerSlots`) counts sleeping open managers in their class, except when the manager itself is the one being woken. A worker's report or message can therefore always wake its manager.
- **A managed worker's report wakes a sleeping manager through the worker revival path** (`stageQueuedWorkerRevivals`, after the critical persist). This happens from the bridge after a stable final and from the `agents finish` handler after an explicit finish.
- **Explicit `agents action=finish` by a manager closes the task.** It is refused while any of the manager's workers holds a slot. On commit, `taskState` becomes `closed`, the consolidated report goes to Prime's queue, and the stable final that follows produces exactly one Prime attention turn.
- **Escalation:** in the first slice, a manager that needs a user decision finishes with `DECISION NEEDED: <question>`. Prime answers by messaging the manager, which reopens the task (`taskState: open`) and revives the same chat. Milestones that need no answer are ordinary manager → Prime messages, delivered in-band on Prime's next tool call.
- Failures that Prime must know about are never quiet: a manager that fails, cannot be woken, or finishes for good at the context ceiling, reports to Prime.
- **Managers wait in-band (after the c1 dogfood).** While any of its workers runs, a manager calls `agents action=wait` (at most 30 seconds). It returns as soon as a report or message arrives, and the kernel offers it on that result. This avoids depending on the browser recording and typing into the manager page, which failed in c1. The bridge never parks a manager that is inside a wait. A typed revival remains the fallback.
- **Fair share:** each open manager may run `max(1, floor((class limit - open managers) / open managers))` workers at once. Six GPT slots with three managers gives three managers plus three workers. A manager over its share gets `MANAGER_CHILD_LIMIT` and starts the rest after a report.

## 6. Capacity

- Capacity is the existing per-class limit of the original family. A six-slot GPT setting allows, for example, one manager plus five workers.
- The reservation for open sleeping managers removes the wake deadlock described in §2.
- Managed workers may use any configured worker backend. Non-GPT managed workers are terminal on finish, so the manager cannot revive them. It spawns again instead.

## 7. Durability and delivery

- All new facts are fields in the existing broker snapshot. The staged finish overlay writes a non-quiet report into its resolved recipient's serialized queue, not always into Prime's.
- One stable final produces one report, and the existing keyed `enqueueWorkerAttention` deduplication is unchanged for Prime.
- Failed writes, unknown tool outcomes and uncertain Sends are never retried automatically, as before.
- Compact & Resume moves only the Prime binding. Manager and worker inboxes stay in the same family.

## 8. Implementation stages

**Stage A+B+C (first slice, implemented):** typed `kind`, `taskId`, `taskState` and `reportsTo`; restore validation; the routing table; manager spawn admission with depth one; per-class reservation; the report recipient resolver at every report site; the quiet turn-end rule; explicit-finish close and reopen-on-message; manager wake from the bridge and the finish handler; Prime attention suppressed for managed workers and open managers; status shows the relationships; manager and managed-worker briefs. Covered by pure broker tests.

**Stage D (next):**
- a task stall timer and a Prime `cancel` route that sleeps the manager and its workers
- per-worker declared paths enforced by `apply_patch` and `file_action`
- status scoped to descendants for managers
- an explicit `report` disposition, if the DECISION NEEDED convention proves too weak
- vault pages 05 and 18 updated once live proof exists

**Stage E (live proof, all three platforms):** one manager and two file-writing workers on disposable files. Compare broker receipts, exact model and effort, the worktree diff, manager and Prime inboxes and after-turn timing. Expand toward six GPT slots only if identity and delivery stay healthy. Include a renderer load check (Plans refresh folded, no full rebuild per worker update).

## 9. Acceptance matrix

| Case | Expected evidence |
| --- | --- |
| Unmanaged worker finishes | Identical 2.4.7 Prime report and attention |
| Prime starts one manager; manager spawns two workers | One run, one manager ID with a task ID, two workers with `reportsTo` = manager, within the class limit including the reservation |
| Both workers edit distinct disposable files | Each receipt and diff belongs to its own worker |
| Worker finishes or sends a blocker | Only the manager's inbox receives it; the sleeping manager is revived; Prime is untouched |
| Manager turn ends with its task open | Durable result, manager sleeping and still reserving its slot, no Prime report, no Prime attention |
| Workers fill every slot while the manager sleeps | A worker's message still wakes the manager (no `NO_FREE_SLOT`) |
| Manager finishes while a worker holds a slot | Refused before any change |
| Manager finishes | Exactly one consolidated Prime report and one attention turn; task closed |
| Prime messages a closed manager | Task reopens; the same chat is revived |
| Prime messages a managed worker, or a worker messages a sibling or Prime | Refused before any side effect |
| Manager spawns a manager, or a managed worker spawns | Refused |
| Snapshot with a broken relationship | That row fails closed; no report is re-addressed to Prime |
| Duplicate stable final or lost ACK | One effect, one report, no duplicate attention |
| Prime Compact & Resume; app restart | Relationships and reservations preserved |
| Heartbeat reviewer | Unchanged and read-only; never a manager |

## 10. Platform coverage

The broker change is platform-neutral TypeScript, and the unit tests run on every OS. Stage E must run the matrix on **Windows, macOS and Linux (Debian/Ubuntu)** and add:

- **Paths:** path ownership and approved-root checks must canonicalize case (Windows and default macOS volumes are case-insensitive, Linux is not), separators, and Windows junctions and symlinks before comparing declared paths.
- **Concurrent writes:** Windows file locks (EBUSY/EPERM, antivirus scanning) when two workers write at once must surface as a worker error, not as a silent retry.
- **Diff verification:** normalize line endings, because CRLF on Windows checkouts must not make a correct edit look wrong.
- **Shell:** `exec_command` runs PowerShell on Windows and bash or zsh on macOS and Linux. Task contracts must not assume one shell.
- **Wake timing:** macOS App Nap and Windows power throttling can delay timers in a backgrounded Electron app. Wakes are event-driven from durable state, and the stall timer must tolerate delayed ticks.

## 11. Non-goals and risks

- No new manager frontend, shadow daemon or replacement for native ChatGPT Work/Codex child execution, and no browser tab control to simulate a subagent.
- No OS-shell containment: `exec_command` runs with user privileges. Path ownership covers filesystem tools only.
- No auto-approval of user decisions. No silent change of model, reasoning or account.
- A worker is never made to "report upward" by rerunning its effects on the manager's or Prime's side.
- A version bump, package, install or public tag needs separate acceptance.

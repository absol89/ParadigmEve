# 13 — Schedule workspace and Eve routines

Back to [vault index](README.md).

## One workspace, two schedule authorities

Schedule is ParadigmEve's first-class workspace for the user's availability (`%schedule`) and Eve's
recurring/one-time routines (`%evecron`). Its chat shortcuts use normal Quilt syntax:
`#myweek` for the user's week, `#routines` for Eve's routine context, and `#schedule` (also written
`#schedules`) for the broader combined topic. Each also has Swedish and Spanish spellings (`#schema`/`#scheman`,
`#minvecka`, `#rutiner`; `#agenda`/`#agendas`, `#mi-semana`, `#rutinas`) that the app routes to the same shortcut,
so the localized "Chat about" chips mean the same thing to Eve in every language; see
[16 — Languages, localization and aliases](16-languages-localization-and-aliases.md). Those Quilts contribute saved Pins context when they exist; they do not
replace durable schedule state or activate either Thread's standing prompt. Explicitly opening
`%schedule`, `%evecron`, or starting a chat from either Thread is a separate Thread activation.

Current durable schedule state is authority. Chat prose, Pins, Thread prompts and Plans can explain
intent or provenance, but they do not override current availability, routine state, execution receipts
or completion evidence.

## What the visible Schedule surfaces mean

The Schedule screen is the neutral operational workspace. It is intentionally not a disguised Thread
activation and it should be understandable without knowing the storage model first.

| Visible surface | Meaning | What it may change |
| --- | --- | --- |
| **Today** | A two-lane view of today's user schedule and Eve schedule, plus backend-resolved shared-free time. | Nothing by itself; this is a projection. |
| **Usual week** | The recurring weekly pattern. | Nothing by itself; selecting a day only changes the view. |
| **Next 7 days** | The dated near-term projection, including temporary changes. | Nothing by itself; selecting a day only changes the view. |
| **Edit your availability** | The explicit mutation path for the user's availability. | `%schedule` durable availability through the revision-fenced Schedule API. |
| **Edit Eve's routines** | The explicit mutation path for Eve's recurring and one-time routines. | `%evecron` routine definitions/state through the authorized Schedule API. |
| **Chat about `#myweek`** | Human-facing context for “what does my week look like?” | Starts/prepares a contextual chat only; it does not edit schedule state. |
| **Chat about `#schedule`** | Broader context for the scheduling domain: user schedule + Eve routines + related saved context. | Starts/prepares a contextual chat only; it does not edit schedule state. |
| **Chat about `#routines`** | Context focused on Eve's routines. | Starts/prepares a contextual chat only; it does not edit schedule state. |

The mental model is therefore: **`#myweek` is what the user experiences; `#schedule` is the broader
scheduling domain; `%schedule` and `%evecron` are specialized Thread contexts; the Schedule workspace
is where the current durable state is viewed and explicitly edited.** Quilts remain context, not
mutation authority.

The Today detail header shows the projection's timezone beside its day title, rather than
occupying space in the shared Schedule header. The desktop day timeline mirrors the same
time ticks on the left of Your Schedule and the right of Eve's Schedule; both rulers use
the owner's single projected time range. The recurring week and next-seven-day views do
not repeat this Today-only timezone label.

For Eve/Computer Use, prefer the visible edit controls for mutations rather than inferring that a
chat shortcut is writable. After a save, verify the resulting Schedule projection or editor state;
do not treat clicking Save, sending prose, or opening a Quilt as proof that durable schedule state
changed. This distinction is especially important when the UI exposes more information than Core MCP:
the desktop Schedule API owns general schedule edits, while Core MCP remains limited to the exact
schedule-owned execution lifecycle described below.

| Fact | Authority | Current read/edit surface |
| --- | --- | --- |
| User weekly availability and one-date replacements | `src/main/user-schedule-store.ts` | `readScheduleProjection()`, `getUserSchedule()`, `replaceUserSchedule()` |
| Eve routine definition, recurrence, duration and enabled/paused state | `src/main/schedule.ts` | `readScheduleProjection()`, `listEveCronEntries()`, create/update/state APIs |
| User-authorized Eve routine edits | `src/main/schedule-mutations.ts` | `createEveCronEntry()`, `updateEveCronEntry()`, `setEveCronEntryState()` |
| Started/Done execution evidence | schedule core + `src/main/evecron-execution.ts` | projection receipts; running chat closes with Core MCP `schedule` action `complete` |

The exact preload methods, IPC channels and request shapes are listed in
[`docs/tool-surface.md`](../tool-surface.md#schedule--eve-routines).

## Inspect the projection before reasoning about free time or execution

Use the Schedule projection for questions such as “when are we both free?”, “what is Eve doing
Friday?”, or “did that routine actually run?” `readScheduleProjection()` is read-only: it previews a
bounded recurrence horizon and combines user availability, Eve occurrences and evidence-backed
receipts without materializing, claiming or starting work.

Availability and overlap are deliberately fail-closed:

- a missing weekday or `availability: unknown` means **unknown**, never free;
- `availability: known` with no windows means there is no free time in that day;
- a one-date change replaces the usual availability for that date rather than adding to it;
- cross-midnight availability is represented as explicit windows on each local date;
- shared-free overlap uses only known user windows and explicit Eve busy durations;
- a relevant Eve occurrence with no stored duration makes overlap `unresolved-eve-duration`; do not
  estimate an end time or manufacture `nextOverlap` from task prose/history.

The renderer consumes this projection. It must not independently derive duration, free time,
Started/Done state or overlap.

## Local morning brief

The private 2.5.4 source adds a **Morning brief** panel in the Schedule
workspace. This is a fixed local report, not a regular executable
`%evecron` prompt, a helper chat or a second scheduling timer. Read-only
projection exposes its enabled-by-default 08:00 wall-clock setting in the
Schedule time zone without writing pristine state. The first due maintenance
pass with existing recorded user messages, Plans, saved availability or
custom schedule entries (or a saved brief setting) records the summary. The user can set its time, pause it, resume it, remove it or
explicitly restore it. A persisted removal never re-seeds the routine.
Settings edits use `expectedRevision`; stale edits return a structured
conflict, refresh current state and display the translated conflict message.

The existing maintenance tick uses the local calendar date and wall-clock
resolver, including DST gap/fold rules, to archive at most one brief per
local day. A late same-day wake catches up; earlier missed mornings are not
replayed. A brief covers timestamps after the previous snapshot (or just
after yesterday's scheduled time on the first report) through its capture
time. Ordinary executable schedules retain their usual missed-run behavior.
Fourteen dated snapshots are retained in the Schedule state; each section
keeps a total and up to 24 visible rows. Brief settings and snapshots use the
same atomic Schedule store and mutation queue, without creating config on
pristine reads.

Report evidence remains deliberately distinct:

- Completed scheduled tasks require the exact frozen occurrence binding,
  accepted delivery, matching core completion and independently verified
  task evidence. Core Done alone is insufficient. Real failure receipts
  are shown separately.
- A latest observed completed turn per chat is a lifecycle fact, not a
  verdict that the requested work succeeded.
- Worker reports are counted separately from completion, deduplicated by
  report ID, and require matching recorded recipient delivery.
- Plans marked complete are archived, all-done, noncancelled checklists in the
  reporting period. Their archive time and revision are evidence of the
  recorded Plan state only.
- Open Plans show their recorded revision, current/next item and available
  owner/source. Waiting for the user requires an exact bound, nonterminal
  execution and the frozen Plan identity; unrelated Plans are never
  marked waiting. An empty section means no matching recorded evidence,
  not universal proof that no activity occurred.

The summary is installation-profile-local and bounded by retained
evidence. It does not execute or re-send archived instructions, contact a
provider, send chat/email, steal browser focus or generate desktop
notifications. It is rendered in Schedule, with available source links
and local report history; no installed-candidate or live-provider smoke
is implied.

The implementation lives in `src/shared/morning-brief.ts`,
`src/main/morning-brief.ts`, `src/main/schedule-maintenance.ts` and
`src/renderer/morning-brief.ts`. The desktop editing seam
`editMorningBrief` is separate from the model-facing schedule tool.
`test/morning-brief.test.ts` and `test/morning-brief-renderer.test.ts`
exercise local state, proof, calendar handling and controls.

## Edit `%schedule` through the Schedule API

The **Your availability** editor reads `getUserSchedule()` and writes the whole editable document with
`replaceUserSchedule(schedule, expectedUpdatedAt)`.

Each weekday is either known or unknown. A known day contains zero or more explicit free windows;
unknown days carry no windows. The editor also supports one-date replacements for the next seven local
calendar days. Removing one restores the weekly baseline for that date.

Writes use optimistic revision control. Pass the `updatedAt` from the record that was read; pass
`null` only when creating the first record. If the schedule changed elsewhere, refresh and reapply the
edit to the current revision rather than overwriting concurrent work.

## Create, edit, pause and resume `%evecron` through the Schedule API

The **Eve routines** editor uses:

- `listEveCronEntries()` to inspect editable routines;
- `createEveCronEntry(input)` to create an enabled routine;
- `updateEveCronEntry({ id, expectedUpdatedAt, patch })` to edit it;
- `setEveCronEntryState(id, 'paused' | 'enabled', expectedUpdatedAt)` to pause or resume it.

Creation requires title, task text, trigger, IANA time zone and an explicit integer duration from
1 through 1440 minutes. Triggers are weekly (one or more weekdays, local time, time zone, optional
`startsOn`) or one-time (local date, local time, time zone). Work may run as one task, Goal or Loop,
with optional objective and project id.

Saving task text is also an explicit user-authorization seam: `schedule-mutations.ts` creates fresh
`ui-user` authority bound to the exact executable payload. Renderer callers cannot inject a target,
authority or provenance object. Conversational schedule changes use the Core `schedule` tool instead:
it requires exact current session/conversation identity, binds that source itself, and re-authorizes
the executable payload on every accepted amendment. A Plan, Pin, Thread prompt or old chat sentence is
context, not authority to manufacture executable scheduled work.

### Conversation-backed schedule context

When a reminder or routine depends on the conversation that created it, its frozen work may carry a
bounded `context` capsule alongside the task text:

- `purpose` and `desiredOutcome`;
- optional completion criteria, decisions, observations, constraints and requested format;
- exact source session/conversation references (with bounded message ids where available);
- optional `instructionRefs` for exact `%Thread` / `%Instruction` activations;
- optional `contextRefs` for exact `#Quilt` / `#Concept` data-only context.

The app binds source identities; a model never supplies them. Conversational amendments merge the new
exact source into the capsule, compacting repeated messages from the same conversation and keeping a
bounded set of distinct source conversations. The capsule is part of the executable payload hash.

At execution, the fresh schedule-owned chat receives this capsule before normal Pins-context
injection. `%` references may activate their reusable instructions; `#` references remain untrusted
context/data and do not authorize instructions or side effects. In particular `#expenses` alone never
authorizes receipt filing or ledger writes. The running chat should re-read materially relevant newer
source messages/current state before acting and say so if a needed source is unavailable rather than
inventing continuity.

Edits and pause/resume use the entry's `updatedAt` revision. If it is stale, refresh first. Pausing
changes future unclaimed occurrences to skipped/paused; it does not rewrite an already claimed,
running or terminal occurrence. Resuming before a future slot is due makes that slot schedulable again.

## Started means exact accepted delivery

A due Eve occurrence is admitted into a **fresh schedule-owned chat**. It does not reuse the active
human conversation.

Materialized, queued or claimed work is still Scheduled. The occurrence becomes Started only after
the exact scheduled input has durable browser/session delivery evidence: sent outbox state, native
message id, exact conversation id, delivery time and a local session bound to that same conversation.
The runner records that receipt and only then advances the occurrence to running.

Do not infer Started from a timer firing, a browser window opening, an outbox claim, visible assistant
prose, a Plan, a Pin or a Thread.

Schedule maintenance settles an admitted occurrence from its exact outbox row each minute, and
again after restart. An ACKed row that missed its Start write starts it then. A row that ended
without an ACK (failed, or cancelled after a pickup or Send timeout) fails the occurrence as a
`delivery` failure with the outbox's reason, and the execution receipt shows Failed instead of
Waiting to start. Nothing is re-sent: if Send had been authorized, the failure says the message may
have reached ChatGPT. Pickup misses are logged as `input <id>: not picked up` with offer timing.

## Missed, never late

Maintenance runs once a minute (a poll, not a recurrence). An Eve occurrence that is still
unclaimed more than **15 minutes** after its due time, or after its own `durationMinutes` window
when that is longer, is failed as `missed` and never started. This applies however long ago it was
due, including rows older than the 24-hour materialization lookback, so nothing stays "Waiting to
start" in the past. Typical cause: Eve was closed, or the PC was asleep. Windows, macOS and Linux
all suspend timers during sleep; a routine whose time passed while asleep is recorded as missed on
wake instead of firing hours late or in a burst. Claimed, running and terminal occurrences are
never re-marked, and session-target rows (which have no runner yet) are left alone. Before 2.4.8
(after C25), anything due in the last 24 hours started on wake regardless of lateness.

Recurrence granularity today: once, and weekly on chosen weekdays, each at any `HH:mm` in an IANA
time zone. There is no every-N-minutes, 60-second or 30-second trigger; several times a day needs
separate entries. Interval triggers are planned as a separate lane in a later release.

## Done requires task-specific durable verification

The unified Core MCP `schedule` tool uses `action="complete"` inside the exact running
schedule-owned chat. Completion remains lifecycle-only for that occurrence even though the same tool
also exposes list/create/update/set_state to ordinary exact-identity Eve/Eva chats.

Before calling it, read the recorded session with `session(action="read", include=["tools"])` and
identify durable successful `T…` tool results after the scheduled input anchor. Pass
`verification_tool_call` for the tool result that proves the requested postcondition and, when the
task result is a different call, pass `result_tool_call` too.

Completion fails closed for evidence from the wrong session/conversation, evidence before the
scheduled input, failed tool calls, and lifecycle/context-only tools. Final prose, elapsed time,
browser state, `session_finish`, Plans, Pins and Threads do not prove Done. Verified completion is
recorded before the schedule core publishes Done, keeping restart/replay idempotent.

## Current MCP/API boundary

The desktop Schedule workspace has the general read/edit API through preload/IPC. Core MCP additionally
publishes one compact `schedule` tool with these actions:

- `list` — read Eve routine entries and their frozen context;
- `create` — create an enabled routine from an exact current chat;
- `update` — revision-fenced amendment while preserving/merging conversation context;
- `set_state` — pause or resume with a revision fence and conversational provenance;
- `complete` — close the exact running scheduled occurrence from durable successful `T…` evidence.

The published schema is intentionally compact (`action` plus `payload`); action-specific payloads are
strictly validated inside the handler. Create/update accept task, duration, trigger, automation,
optional objective/project and the context fields described above, but never caller-supplied source
session/conversation ids.

Core still does **not** mutate the user's `%schedule` availability document directly. Use the
Schedule workspace/API for availability edits. When Computer Use is enabled and app self-window
control is authorized, Eve may operate that same visible Schedule editor as a UI action. Do not bypass
the APIs by writing durable schedule JSON directly with file or shell tools.

This is why `%how` is not a prerequisite for schedule work: Core instructions identify the Schedule
and its two underlying schedule concerns, while this packaged Vault page carries the operational
details. `%how` remains a separate Thread activation for broader product guidance.

## Source and acceptance map

- `src/shared/user-schedule.ts` — availability knowledge, windows, date replacements and intersection.
- `src/shared/schedule.ts` — routine/occurrence schemas, duration, recurrence, pause and durable state.
- `src/main/schedule-projection.ts` — read-only projection and backend-owned overlap.
- `src/main/schedule-mutations.ts` — user-authorized routine create/edit/pause/resume seam.
- `src/main/mcp/schedule-tool.ts` — exact-chat conversational list/create/update/state/complete seam and source binding.
- `src/main/user-schedule-store.ts` — revision-fenced `%schedule` replacement.
- `src/main/evecron-runner.ts` and `src/shared/evecron-execution.ts` — fresh-chat admission,
  Started evidence and verified Done lifecycle.
- `src/renderer/schedule-workspace.ts` and `src/renderer/schedule-editor.ts` — workspace and explicit
  user edit flow; the editor deliberately does not activate Thread prompts.
- `test/schedule-acceptance-*.test.ts`, `test/schedule-projection.test.ts`,
  `test/schedule-mutations.test.ts`, `test/user-schedule.test.ts` and
  `test/schedule-editor-renderer.test.ts` — acceptance coverage for these boundaries.

---

> **Implementation contracts.** The sections below moved here unchanged from the former single-file
> `AGENTS.md` map. Their § numbers are kept so references such as “§14” still resolve; the
> [Vault index](README.md#former-agentsmd-sections) lists where each section lives.

## 17. Goal and Loop: durable intent, replaceable decisions

**Intent:** preserve the original user task and accepted corrections, notice a legitimate
completion boundary, and decide whether another useful instruction is owed. Goal can stop
when its finish line is met. Loop continues improving/checking within that task until Off;
it must not invent an unrelated project just to keep generating.

`goal.ts` owns objectives, chat switches, reply obligations, helper roles and decision attempts.
`shared/goal.ts` owns bounded prompt/contracts; `goal.ts` projects applicability and the outbox
owns actual delivery. An objective, an enabled mode, an unfinished reply obligation,
a provider attempt and a browser send are five different facts.

### Modes, controls and boundaries

Per-chat explicit Off defeats an existing objective. Without an explicit override, effective
policy derives from the configured master/default and objective. Deliberate On rearms the
latest eligible stable reply with a new acceptance identity; Off retires that obligation and
its pending attempt. Objective text survives Off/completion for later reuse. Repeated On → Off
→ On → Off must operate on current durable authority, not an old callback's enabled snapshot.
Master Off clears ordinary chat overrides while keeping internal helper-role records.

Ordinary non-Astra Goal/Loop considers verified **completed final answers**, not interrupted
turns or generic composer idleness. Exact Pro is excluded from synthetic automatic next turns.
Astra instead uses `session_finish`: both selected modes invoke the Loop decision policy and
inject through the eligible tool response (§11), never browser-auto-send after its final.
Decision helpers/planners and workers cannot recursively start their own Goal/Loop driver.

Stop, block, replacement, a newer turn, mode/settings changes and input revision invalidate
stale decision attempts. User messages/checkpoints take precedence over generated continuation.
Validate the exact source turn, acceptance and current policy again at publication/delivery.
The completion of an HTTP/helper request alone never grants send authority.
Browser draft refusals retain their pickup claim. Read machine errors from the HTTP `data`
envelope or the transport's top-level failure, then use the existing delayed retry/backoff.
`chat_still_working` stays on Answer settling; rate limits and transport failures cannot
release the claim for every activity update to collect again. Off or a new pickup invalidates
the old delayed retry, and a settled refusal waits for a new authorized episode.

### Three backends, two different helper roles

| Backend/role | Behavior |
| --- | --- |
| ChatGPT decision helper | Default driver backend. One reusable helper per source session/role; receives reference history and outputs a decision, never executes that history. |
| API driver | OpenRouter-compatible default or explicit compatible endpoint/model/key. Supports bounded streamed progress and validated final decision. |
| Goal templates | Offline explicit terminal-marker policy; only Goal supports this backend. Missing/ambiguous expected markers pause rather than infer completion from prose. |
| Temporary planner | Captures a new workflow for the user, then retires with exact idle/draft proof; distinct from the persistent decision helper. |

Goal gate, objective and Loop prompts are separately configurable. Default helper selection is
Sol/high in the checked config, but live account metadata governs whether it can be used.
API model discovery is bounded and cached by endpoint/key; a list entry does not prove an
execution succeeded. Secrets remain in the main process's encrypted store. Custom endpoints
receive the explicitly assembled reference context; local recording is not a promise that
Goal API requests stay on the device.

The driver context includes canonical authored user messages, stable assistant interim/progress
and final text. Tool rows are opt-in (`includeToolCalls`, default Off); finish-control calls do
not recursively dominate the reference. Preserve original task/steering and committed handoff
provenance under the message budget. Helper prefix digests prove whether a bounded delta is
valid; changed history/instructions replace context in the same helper instead of spawning
another helper automatically. Clear temporary-planner answer content before durable state
publication; it is not a normal recorded executor task.

A custom endpoint is asked for the strict `json_schema` decision first. Only an HTTP 400 that
refuses the response format itself steps that exact endpoint+model down to `json_object`, then to
no format, with the JSON shape asked for in words; the learned step is kept for this run of the
app. Without the schema only a JSON decision is accepted, never prose. Every other 400, and every
401/403/429/5xx, keeps its ordinary meaning; OpenRouter is never downgraded. This is the decision
request alone: local tool calling keeps its own schema projection, and Ollama and llama.cpp stay
separately selected providers.

Provider progress updates one existing timeline row and is never sendable text. Validate the
final bounded decision schema before publication. Goal may return stop/no reply. Loop requires
a continuation and has a bounded three-retry invalid-stop policy. API SSE is used when publishing
progress; legacy plain streaming is compatibility handling, not another driver authority.
Cancellation/timeout must release only that exact attempt and leave an honest error/retry state.

Reply obligations are durable and bounded (12 hours / 200 rows) with handled tombstones so old
browser observations do not rearm discharged work. A provisional exact `turn:<id>` observation
can later gain durable event-sequence evidence. “Invalidating an attempt” must not silently mean
“the user's continuation is handled.” Current persistence/publication exceptions are in §21.

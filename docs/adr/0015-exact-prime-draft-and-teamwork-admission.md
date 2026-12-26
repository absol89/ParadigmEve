# 0015: Exact Prime drafts and fresh Teamwork input admission

- Status: accepted (private release/2.5.4 source)
- Date: 2026-12-26

## Context

A human can dictate directly in Eve's Prime composer. A separate Echo helper may eventually
propose the same kind of draft. Neither a partial transcript, a model's interpretation, nor
a screenshot is authority to send. A normal message may be delivered through the browser or a
tool offer; those transports can claim a durable outbox row independently of the desktop
Send handler. Registering Teamwork only after the row is offered would let the turn finish
before the workflow existed. Returning an existing row on retry must not start a new workflow
for an earlier, ordinary message.

## Decision

**One reviewed, exact destination.** `src/main/echo-prime-handoff.ts` binds a draft to the
unique owning Prime conversation and local session, never to a worker, helper or another
provider's direct chat. The app microphone freezes the owner, provider/selected model and
consent when recording begins. A long-lived Echo launch fixes the destination at launch,
then freezes the relevant settings when a particular final instruction arrives.
The visible draft includes the destination and literal text. It cannot replace another
draft, and only explicit review followed by Send can enter the normal outbox.
Edit returns the text to an empty composer without sending it. A synthetic JavaScript click
does not count as confirmation (this does not independently establish a physical human click).
Only main stamps the exact confirmed Echo conversation on the outbox row. Unlike ordinary
queued inputs, this specific approval cannot follow compaction to a successor chat.
An exclusive-create, empty reservation file is a tombstone; it stores no speech, goal or
credentials. A prior reservation or crash never authorizes retransmission.

**Fresh admission in the existing outbox.** In `src/main/session/input.ts`,
`src/main/session/start-input.ts` and `src/main/teamwork-desktop-turn.ts`, only an actually
new, durable, foreground user turn with current exact-chat Teamwork opt-in is eligible.
Delivery and registration use the same immutable input ID and task text; repeating an
accepted ordinary input cannot start Teamwork retroactively. A checkbox, queue refresh,
suggested transcript or recovery event cannot create a synthetic task.
`ensureTeamworkRun` in `src/main/agents.ts` can create the real authorized Prime family
without spawning a placeholder worker. An unbound workflow can receive its first task only
if it was explicitly armed for that purpose.

The new row is committed with an app-owned pending admission marker before registration;
no browser/tool/local claim can take it while pending. Other chats are not held behind
this wait. After registration settles, main commits the real workflow ID and revision,
or its blocker, before releasing the ordinary delivery path. If registration is
interrupted, recovery preserves the authored row, records unconfirmed native admission,
and never re-registers automatically. The ordinary accepted message is not lost.
A durable native workflow ID is not a provider launch, passing test or verified review.

**Cancellation order.** The outbox and the workflow are separate durable stores. Cancelling
an input cannot silently retract its workflow, so cancellation is refused while admission
is pending or the exact input still owns an unfinished workflow in the active or dormant
broker. The UI directs the owner to cancel that workflow first. The ordinary queue action
then removes the message. An unrelated input or later workflow is never cancelled as a
side effect. The app must not convert this refusal into Stop of an unrelated active turn.

## Consequences and verification

Teamwork off preserves normal conversation sending; on, the next eligible authored task
can bind a native workflow with zero ordinary workers. Stale ownership or permission
changes do not authorize a new registration or retargeted send. Unavailable native routes
and ambiguous admission are explicit blockers rather than simulated success.

`test/echo-prime-handoff.test.ts`, `test/echo-planner.test.ts`, `test/echo-prime-draft-ui.test.ts`
and `test/chat-voice.test.ts` exercise exact targeting, stale consent, duplicate/cancelled
drafts, rejected non-human payloads, and inert UI buttons. The DOM fixture's synthetic clicks
are intentionally untrusted; it is not installed-app or hardware input proof.
`test/teamwork-desktop-turn.test.ts` creates an actual broker and durable outbox in a
disposable directory, with inert connector/browser startup. It checks zero-worker native
registration, repeated admissions, competing offers, crash recovery, exact
compaction refusal, cancellation ordering and continued unrelated input delivery. Independent
review reproduced the duplicate-admission and cancellation gaps before the fixes.

The pinned standalone Echo C32 producer does not yet emit a trustworthy complete final
human transcript with a stable input ID to the destination-bound draft endpoint.
The next upstream adapter must propose a complete explicit finalized command before the
rolling display truncates it; HTTP acceptance is a pending review, never a Send receipt.
No upstream binary change, installed-app handoff, physical microphone/click or live-provider
completion is established by these source-level tests.

See also [Vault 05: Assisted Teamwork](../vault/05-workers-and-multi-agent.md#assisted-teamwork-254-candidate),
[ADR 0003](0003-extension-popup-stage-ownership.md) and
[ADR 0005](0005-task-scoped-manager-orchestration.md).

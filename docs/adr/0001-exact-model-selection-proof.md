# ADR 0001: Prove the selected model after closing the native picker

Status: Accepted, 20 November 2026.

Context: ChatGPT's provider state, closed picker and native reasoning trigger can settle
at different times. An open menu can briefly report High while the closed native control
reverts to Medium. A worker Send made on that evidence could use a model the person did
not request. On a fresh page, the closed route-bound state may already prove the
requested model and effort without opening the picker. A Free/Go native-default
composer cannot be blocked by a saved paid model selection. Legacy Sol display
slugs are aliases only for the same observed provider family; arbitrary labels
cannot stand in for provider proof.

Decision: The worker may use a passive exact route-bound model/effort proof. Otherwise
it selects an actually available pair in the provider picker, proves the picker closed,
and requires the same version, family, execution slug and effort on the closed surface.
When the provider reports a route-owned native reasoning control, that control must
agree. The final exact match must remain stable for 200 ms within a bounded 1.5-second
window. A mismatch, changed page, ambiguous owner, absent picker or failed close
refuses Send. A failed opening Enter is not repeated.

Consequences: The browser may reject a legitimate selection if provider state never
stabilizes in the bounded interval. This is safer than submitting a worker message
under an unproven model. The logic must not introduce a retry that changes the
selection or steals focus from Prime.

A private C47 build was present in the installed Companion on 20 November but
live worker openings still refused after the bounded closed-picker check. The
app's original refusal string did not distinguish a stale provider snapshot
from an actual effort rollback or a mismatched native reasoning control.
The next candidate therefore records only a bounded, non-secret diagnostic
category and observation count on refusal. This is **not** permission to send,
silently downgrade High, reopen the picker or retry a possibly changed Send.

The C48 refusal `closed_picker=model_changed;samples=13` on a fresh GPT-6 High
worker did not prove any visible picker interaction. The local Chat-on-Steroids
implementation (`2d3e2d5ac`, 18 October 2026) established that fresh worker
URLs can carry a family selection which ChatGPT applies as a separate thinking
execution slug, and that opening the picker unnecessarily can strand a hidden
worker (#1086). C49 therefore first accepts the already selected, available
**account-evaluated** execution lane from a passive MAIN-world Fiber snapshot,
while the picker is absent, when its exact `id` or its provider-computed
`familyId` matches the worker request and its effort matches exactly. The
read is route/epoch-fenced; no model label, URL parameter by itself, provider
default or account catalog is sufficient. Missing, denied, wrong-model and
wrong-effort state still takes the existing guarded picker selection/refusal
path, including its post-close verification.

**C50 correction (private candidate, not yet installed/accepted):** Live C49
`selection_changed_after_close` failures continued with four concurrent workers
and a later single worker. Those diagnostics alone prove neither a visible
picker action nor a real model switch. For a fresh command-marked bootstrap,
the requested URL model/effort remains *intent only*: the extension now reads
fresh account-evaluated provider selections, waiting a bounded six seconds
for a stable exact model-family and effort match. It never focuses or opens the
native picker in that marked background tab. Unavailable, wrong-model,
wrong-effort, ambiguous and missing provider state fail closed as
`worker_model_unconfirmed`; route-stamped DOM markers alone are insufficient
because a React rerender can leave a previous selection stamped on the trigger.
The exact `gpt-6` family and `gpt-6-thinking` execution slug are aliases only
within that known provider family; reasoning effort remains an independent
exact check, including when the shell temporarily exposes only Thinking lanes.
Normal unmarked interactive model changes retain the guarded picker and
closed-state verification. Live C50 acceptance is separate from unit tests.

**C50 installed outcome / C51 correction:** C50 passed full CI and installed,
but a new fresh `gpt-6` / `high` worker-20 still failed *before task delivery*
with `worker_model_unconfirmed`; a previously retained worker-14 could be
revived and completed a separately assigned file without changing its model.
Thus passive-only proof and live worker-admission reliability are distinct.
C51 retains the six-second passive hydration grace period and refuses any
transiently matching-then-reverting state. Only if the latest provider snapshot
shows a single available exact **High** lane of the same GPT-6 family while
the selected lane is available at a lower effort, the freshly marked worker
may use the provider's native picker **once** to select that offered High
lane. It then closes the picker and requires exact stable provider execution
ID, family, version and High effort, with no Send before confirmation.
Unknown, wrong-family, unavailable, contradictory, denied or ambiguous state
never authorizes opening the picker; no selected model is silently substituted.
A bounded non-secret refusal category distinguishes an unreadable provider
state, unavailable High lane, unstable state and failed native confirmation.
The picker is never opened in Prime; the fresh worker's exact command/route
fence remains authoritative. Unit tests cannot substitute for live admission.

Discovery authority is separate from user choice: successful account model choices
can be persisted between starts, but an outstanding discovery request, browser-open
permission, and request nonce must not survive restart as fresh authority.

Implementation: extension/chatgpt-dom.js (selectModelSettings), extension/content.js
(bootstrap admission); test/model-picker-state.test.ts covers delayed updates,
stable matches, reverting reasoning controls and failure paths.

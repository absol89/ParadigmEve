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

Discovery authority is separate from user choice: successful account model choices
can be persisted between starts, but an outstanding discovery request, browser-open
permission, and request nonce must not survive restart as fresh authority.

Implementation: extension/chatgpt-dom.js (selectModelSettings), extension/content.js
(bootstrap admission); test/model-picker-state.test.ts covers delayed updates,
stable matches, reverting reasoning controls and failure paths.

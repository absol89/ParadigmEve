# ADR 0003: The extension popup reports three independent delivery stages

Status: Accepted, 20 November 2026.

Context: One generic Connected or Delivered indicator previously hid whether the
page was read, the service worker transported observations, or the desktop app
recorded them for this exact chat. In a historical browser blackout the page
read ChatGPT while the extension refused observations; the worker's pending count
could still be zero, yielding a false Delivered status. Aggregate counters also
mix unrelated tabs.

Decision: The popup reports page capture, service-worker delivery, and app session
receipt independently. An app session receipt proves only this chat's recording.
The UI distinguishes intentional disconnect from connecting and does not use
reachability or pairing as proof of recorder flow. It expands the diagnostic
panel on the first actual failure, shows a small number of useful fields, polls
while open, and provides explicit user-owned refresh/reload controls. Enabling
transcript overwrite immediately requests the update without another button.

Consequences: More evidence must be read to report success, but a silent link failure
cannot appear as a completed delivery. The popup stays concise and does not assume
that a successful network connection proves a durable event.

Implementation: extension/popup.js, extension/background.js, extension/content.js.
Tests: test/extension.test.ts and test/extension-popup.test.ts.

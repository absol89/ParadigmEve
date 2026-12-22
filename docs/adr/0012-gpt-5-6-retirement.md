# 0012: GPT-5.6 retirement moves saved choices to GPT-6

- Status: accepted
- Date: 2026-12-22

## Context

ChatGPT announced that GPT-5.6 Sol retires on 23 December 2026. The app ships Sol as a fixed picker
entry, so it would have stayed in the picker. After the cutoff the Companion also treated every new
chat as "use whatever ChatGPT preselected", even when the user had asked for GPT-6. On a Plus account
that gives GPT-6.2, and when ChatGPT still preselects GPT-5.6 the message is refused.

## Decision

- The cutoff is 2026-12-22 23:00 UTC, midnight in Stockholm. The app and the Companion carry the same
  date, and a test compares the two.
- From the cutoff, Sol is absent from the chat, worker and helper pickers, even while ChatGPT still
  lists it.
- A saved or queued GPT-5.6 choice is sent as GPT-6, not GPT-6.2. The owner chose GPT-6 as the Plus
  model. The reasoning level is kept.
- "Use the preselected model" now applies only to a request that still names GPT-5.6. Any other
  requested model is selected and confirmed explicitly, before and after the cutoff.
- Old chats and usage history keep the GPT-5.6 label, because that is the model that ran.
- Tests move the cutoff to 2100 through a build-time constant, so suites that use GPT-5.6 as an
  example do not start failing on the retirement date.

## Consequences

An account that offers neither model gets the existing "choice unavailable" message and picks another
model. If ChatGPT retires GPT-5.6 later than announced, the app still stops offering it at the cutoff.

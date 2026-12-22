# 0013: Read the committed page copy, and let a finished answer outrank a leftover notice

- Status: accepted
- Date: 2026-12-22

## Context

React keeps two copies of each page node and swaps them on every update. The pointer stored on a page
element can name the previous copy. In installed tests with new GPT-6 chats the Companion accepted
ChatGPT's turn record but kept counting zero answers after the answer was on screen. Reading the
committed copy did not change that: the record held one complete answer and the Companion refused it.
Its answer check was stricter than the turn check. It wanted every message id to agree, and it did not
know the temporary chat id (`local-chatgpt:` or `WEB:`) a new chat has before a reload. The app reloaded
the chat after two minutes. The reload then showed "This response couldn't load" for a moment, and the
turn was closed as failed although the finished answer was there.

## Decision

- The Companion resolves every page node through the root React has committed, as Chat On Steroids does.
  If a node cannot be tied to that root, it gives no evidence. React's own pointers are never changed.
- Resolved paths are cached for one scan only.
- An answer in a turn record that passed the turn's ownership checks is read by its own id, or by its
  latest id when it has none. Differing latest or source ids, or a temporary chat id, no longer refuse
  it. A real id of another chat, an unknown phase or a missing text still does. Items found outside the
  turn record keep the strict rules.
- The confirmed answer to a compaction's carried brief no longer blocks the check that ties a finished
  answer to the open turn. That check still needs the exact question, chat and answered calls, and it
  must find that same answer.
- After a reload, a recoverable load notice on the resumed turn waits eight seconds for ChatGPT's own
  record of a finished answer. A turn that closes as completed never gets that notice as an error. If no
  finished answer appears, the turn fails as before. Turns the page saw start are unaffected.
- The debug log counts the answers in ChatGPT's turn record and whether that record is complete, so a
  record that is out of date can be told from an answer the Companion refused. It also counts which
  answer check applied.

## Consequences

The installed test on Windows confirmed the cause: in a new GPT-6 chat the only answer check that applied
was the temporary chat id. The turn then closed as completed when ChatGPT finished, without a reload.
An earlier build with only the committed-copy change still missed the answer, so that change is a
safeguard and not the fix. macOS and Linux run the same Companion code but were not tested live.

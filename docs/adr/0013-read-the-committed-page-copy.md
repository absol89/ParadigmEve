# 0013: Read the committed page copy, and let a finished answer outrank a leftover notice

- Status: accepted
- Date: 2026-12-22

## Context

React keeps two copies of each page node and swaps them on every update. The pointer stored on a page
element can name the previous copy. In two installed tests with new GPT-6 chats the Companion accepted
ChatGPT's turn record but kept counting zero answers after the answer was on screen. The app reloaded
the chat after two minutes. The reload then showed "This response couldn't load" for a moment, and the
turn was closed as failed although the finished answer was there.

## Decision

- The Companion resolves every page node through the root React has committed, as Chat On Steroids does.
  If a node cannot be tied to that root, it gives no evidence. React's own pointers are never changed.
- Resolved paths are cached for one scan only.
- After a reload, a recoverable load notice on the resumed turn waits eight seconds for ChatGPT's own
  record of a finished answer. A turn that closes as completed never gets that notice as an error. If no
  finished answer appears, the turn fails as before. Turns the page saw start are unaffected.
- The debug log counts the answers in ChatGPT's turn record and whether that record is complete, so a
  record that is out of date can be told from an answer the Companion refused.

## Consequences

The outdated copy matches the logged counts, but the live page could not be inspected directly. The
installed test of a new GPT-6 chat is the proof, and the new counts show the cause if it fails.

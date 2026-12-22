# 0014: Restarting Eve clears leftover drafts in her own chats

- Status: accepted
- Date: 2026-12-22

## Context

Eve never sends over, or reloads, a page that holds unsent text. One stray character left in her main
chat therefore held up refreshes and app-sent messages for a whole day, with nobody at the computer to
delete it. The owner decided that a restart of Eve should cancel such drafts.

## Decision

- For ten minutes after the app starts, it offers the Companion the open chats that are Eve's own: her
  main chat, her workers and the chats she opened. Each chat is settled once per start. Other ChatGPT
  chats are never offered.
- The page refuses while Eve is typing or sending there, or while Voice is active, and is asked again.
- Text typed into that page after the app started is kept. So is a draft with an attachment, because
  the file could not be put back.
- The text is appended to `cleared-drafts.txt` in the app's data folder before the page clears it. If the
  copy cannot be saved, the draft stays. The page clears only the exact text that was saved. The log
  records the length and the chat, never the text.
- This runs before the restart's own wake message, which needs an empty message box.

## Consequences

A message the owner was still writing when Eve restarted is removed from the box and has to be copied
back from the file. A chat whose page does not answer within ten minutes keeps its draft until the next
restart. The owner asked for no dedicated test, so this rule has none; the existing suites were run.

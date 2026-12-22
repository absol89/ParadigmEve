# ADR 0009: Restore the host terminal behind the unsandboxed opt-in

Status: Accepted for release/2.5.3. Supersedes the host rows of [ADR 0008](0008-project-execution-parity.md).

## Context

v2.5.0 gave Eve and her workers `exec_command` and `write_stdin`: any shell command, batches in one
shell, live sessions with input and polling, on Windows, macOS and Linux. v2.5.2 forced the
`command` permission off in `config.ts`, so the tools were never registered, although their runtime
stayed in the source. The 2.5.3 replacement, `run_project_command`, covered only one-shot Windows
commands for Prime.

ADR 0008 asked for OS-enforced folder scope before automatic host runs. No supported platform offers
that for arbitrary shells and builds without breaking them. The owner's requirement is 2.5.0
capability in approved folders with auto-approve, and an approval prompt elsewhere.

## Decision

- **Run unsandboxed** turns the existing `exec_command`/`write_stdin` runtime back on for every
  Core caller and platform. The permission is derived from that setting, so there is one switch.
- Approval follows the working folder: automatic in approved folders with auto-approve on, native
  Run once otherwise, and always Run once outside approved folders. The prompt shows the complete
  command, shell, folder and the fact that the command is not confined.
- Terminal input asks again unless the session started automatically and auto-approve is still on.
  This keeps an approved interactive shell from becoming an unlimited grant.
- `run_program` and `run_project_command` are not offered while the terminal is available, so the
  model sees one execution route.

ChatGPT stops waiting for a tool after about a minute and sends the request again, while a popup stays open
for two. A call therefore answers "pending" after 20 seconds and leaves the popup open. The same call from
the same chat joins that popup. Only the newest call can use the decision, and it can use it once, so a
resent request cannot run a command twice. An unused decision is dropped after two minutes. `run_program`,
sandbox runs and applies use the same rule and keep their result for ten minutes.

Turning **Run unsandboxed** off or on swaps the terminal for the sandbox tools in what Eve advertises. Both
sets stay callable until Eve restarts, so a chat with either tool list gets an answer instead of "Tool not
found". Each tool still checks the current setting before it does anything.

## Consequences

Auto-approve in approved folders means "started there", not "confined there". The consent dialog,
prompt and tool results say so. A user who wants confinement leaves Run unsandboxed off and uses the
sandbox. `run_project_command` and its Windows host guard no longer have a live route and should be
removed once the terminal has passed installed acceptance.

A command often starts on provisional caller proof, and the page's direct proof arrives while it runs or
waits for approval. When the direct proof names the same conversation and session, the result is
delivered and recorded. It is withheld only when the owner actually changes. C3 withheld both cases,
which hid the first command of most turns from Eve.

When the page has not shown a message by the end of the wait, `work_context` reports the chat as `linked`,
without session or conversation ids, and tells the model to go on with the concrete tool. It used to refuse,
and Eve read that as the loss of Computer Use. Tools that need direct proof still refuse.

A message sent from another device, such as a phone, may not appear in this computer's ChatGPT page until
the answer is finished, so the request keeps only linked proof. When a tool that needs direct proof meets
such a request, the app waits a moment and then asks the Companion to refresh that one chat, once per
request. The refresh proves nothing itself: only the page naming the request does. It stays queued through
further linked calls and is dropped when the direct proof arrives. It holds for a draft, typing, an
attachment, Voice, an approval card or a visible running answer, and it runs only while **Restore missing
or unresponsive work chats** is on, because it reloads a page.

In C10 the first real phone message was refused: the page gave no answer to ten refresh offers, and nothing
said why. A page can be silent because Chrome unloaded it, because Chrome froze it, or because an update
replaced its Companion. For this recovery only, Eve reloads an unloaded tab, selects a frozen tab to wake it
(never in a window someone is using) and reconnects a disconnected page in place. The page must then answer
the usual draft, Voice and running-answer checks before a refresh. A page that stays silent is never
reloaded, because it may hold a draft, and the log names its state.

Turning Run unsandboxed off no longer removes the terminal from the list ChatGPT stores for as long as
Eve runs, nor the sandbox tools when it is turned on again. The handlers refuse by the live setting. A
stored list can only be replaced by a Refresh in ChatGPT, and when that failed after a switch Eve lost the
terminal without notice. When the automatic Refresh cannot read the plugin page it now logs why.
On 2026-12-22 the installed build found no connector on `/plugins/plugin_<app>`. The helper therefore opens
`/settings/plugins-settings/plugin_<app>`, as upstream does. ChatGPT has moved this page before, so when one
of the two cannot be read the helper tries the other once per request, then stays there and logs why. The
settings page can send an empty `description_model`; the plain description is used then.

# Architecture decision records

This directory owns non-obvious design decisions removed from implementation comments.
The source remains the authority for current behavior; a decision record explains why
the behavior was chosen, its limits, and the test or acceptance evidence.

| Record | Decision |
| --- | --- |
| [0001](0001-exact-model-selection-proof.md) | Exact provider model and effort proof before worker Send |
| [0002](0002-affected-tests-are-iteration-only.md) | Affected tests for feedback, full tests for acceptance |
| [0003](0003-extension-popup-stage-ownership.md) | Independently owned recording and delivery stages |
| [0004](0004-localization-audit-advisory.md) | Keep localization warnings advisory while detecting exact-key mismatches |
| [0005](0005-task-scoped-manager-orchestration.md) | Task-scoped managers inside the existing worker broker |
| [0006](0006-delegate-launch-and-approval.md) | Delegate launches use verified binaries and the Run programs approval |
| [0007](0007-keep-new-files-from-the-program-sandbox.md) | Eve keeps named new files from the program sandbox |
| [0008](0008-project-execution-parity.md) | Proposed release gate for full project execution and sandbox writeback |
| [0009](0009-host-terminal-under-opt-in.md) | Host terminal restored behind Run unsandboxed, approval by working folder |
| [0010](0010-sandbox-project-writeback.md) | Sandbox edits return as a reviewed change set |
| [0011](0011-optional-echo-vision-model.md) | Echo Vision 1 is an optional, pinned download that Eve drives itself |
| [0012](0012-gpt-5-6-retirement.md) | GPT-5.6 leaves the pickers at its retirement and saved choices move to GPT-6 |
| [0013](0013-read-the-committed-page-copy.md) | The Companion reads React's committed copy of the page, and a finished answer outranks a leftover load notice |
| [0014](0014-clear-leftover-drafts-on-restart.md) | Restarting Eve clears unsent text from her own chats and keeps a copy |
| [0015](0015-exact-prime-draft-and-teamwork-admission.md) | Exact reviewed Prime drafts and fresh durable Teamwork input admission |

New decision records belong here, not in growing source-code comment blocks.
Older unreviewed comments may remain until a bounded, tested cleanup pass relocates them.

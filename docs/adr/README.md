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

New decision records belong here, not in growing source-code comment blocks.
Older unreviewed comments may remain until a bounded, tested cleanup pass relocates them.

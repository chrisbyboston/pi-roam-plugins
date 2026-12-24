# Changelog

## [0.2.2]

- The model and folder come from `answer-actions`' `setupOf`, shared with `handoff-chat`. No change in what Fork does.

## [0.2.1]

- Fork under a subagent's answer forks the subagent's conversation, with its model and folder. It looked in the main conversation before, and failed or copied the wrong history.
- The TLA+ spec runs in `scripts/check` and passes: it stopped at a false deadlock once every fork was done. Mutants without the lock and without the cleanup must be refuted.

## [0.2.0]

- Moved `AnswerFoot` replacement out to `chrisbyboston.answer-actions` and registered the Fork button via `AnswerActions` so multiple plugins (e.g. Fork and Handoff) can coexist cleanly beside Copy.
- Extracted `runFork` orchestrator (`fork-orchestrator.ts`) with explicit logging for both fork errors and cleanup errors (no longer silently swallowed).
- Added unit tests covering partial-seed cleanup and cleanup-failure logging (`test/orchestrator.test.ts`) plus a real headless Chromium click test (`test/browser.test.ts`).

## [0.1.0]

- Added `AnswerFoot` fork icon (`CallSplitIcon`) beside Copy under finished answers.
- Creates a new session in the same parent workspace named `<Original Name> (1)` (incrementing `(2)`, `(3)`, etc.) with history copied up to and including the selected answer.
- Remaps `head` and `edits` entry IDs on compaction/handoff markers when appending copied entries.

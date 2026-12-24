# Fork Chat

Adds a fork icon (`CallSplitIcon`) directly beside **Copy** under every finished answer in Pi Roam.

Clicking it creates a new chat in the same workspace named `<Original Name> (1)` (incrementing to `(2)`, `(3)`, and so on) with the conversation history copied up to and including that answer, then opens the new chat.

## How it works

- **`web.tsx`** registers `ForkButton` (`CallSplitIcon`) with **`chrisbyboston.answer-actions`** (`AnswerActions` registry) instead of replacing `AnswerFoot` directly, so multiple plugins (e.g. Fork and Handoff) can coexist beside Copy.
- **`server.ts`** verifies the signed-in person can read the source session and create a session in its parent workspace, allocates `<base> (N)` under a per-parent lock, and delegates orchestration to `runFork` (`fork-orchestrator.ts`) with explicit error logging and cleanup on partial failure.
- **`worker.ts`** uses `OpenHarness.durable` to read fork-aware entries up to the clicked answer and append them into the new session's main conversation via `tx.appendEntry`, remapping `head` and `edits` entry IDs.

## Verification

From the repository root:

```sh
./scripts/check
```

Runs:
- `pi-roam plugin check` on both `plugins/answer-actions` and `plugins/fork-chat`
- Unit & seeded property-based tests (`compose.test.ts`, `naming.test.ts`, `entries.property.test.ts`, `orchestrator.test.ts` — including partial-seed cleanup and cleanup-error logging)
- Hermetic server E2E test (`e2e.test.ts`) against a real isolated Pi Roam `testServer` (cutoff, `head`/`edits` remapping, concurrent double-fork `(1)`/`(2)`/`(3)`, original unchanged, unauthorized caller, missing timestamp)
- Real headless Chromium UI E2E test (`browser.test.ts`) using Pi Roam's `openPage`, verifying `answer-actions` + `fork-chat` + a second plugin coexist beside Copy and clicking `[data-fork-chat]` creates and opens `<Original> (1)`
- Headless Chromium test (`subagent.browser.test.ts`): Fork under a subagent's answer copies that subagent's conversation and starts in its folder
- TLC over `spec/ForkChat.tla` (`scripts/check-tla`): concurrent forks never share a name, and a failed copy leaves no half-made chat. Two mutant configs, without the lock and without the cleanup, must be refuted

## Notes

- **Shared working folder:** The forked chat starts in the same working folder (`location`) as the original chat—conversation history forks, not files on disk.
- **Which conversation:** Pi Roam gives an answer's footer only a timestamp, no session, conversation or entry. `answer-actions` works out the session and, under a subagent's answer, the subagent's conversation; this plugin finds the answer there by its timestamp.
- **Forking a subagent's answer** makes an ordinary chat from the subagent's history, with its model and working folder.

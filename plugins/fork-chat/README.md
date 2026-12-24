# Fork Chat

Adds a fork icon (`CallSplitIcon`) directly beside **Copy** under every finished answer in Pi Roam.

Clicking it creates a new chat in the same workspace named `<Original Name> (1)` (incrementing to `(2)`, `(3)`, and so on) with the conversation history copied up to and including that answer, then opens the new chat.

## How it works

- **`web.tsx`** replaces `AnswerFoot` (`@earendil-works/pi-roam/v1/web/transcript`) to place a matching `CallSplitIcon` button right beside `copy`, inheriting Pi Roam's native action bar styling and touch targets.
- **`server.ts`** verifies the signed-in person can read the source session and create a session in its parent workspace, computes the next `<base> (N)` name from siblings, creates the new session (`nameFromFirstMessage: false`), and orchestrates paginated entry copying across workers.
- **`worker.ts`** uses `OpenHarness.durable` to read fork-aware entries up to the clicked answer and append them into the new session's main conversation via `tx.appendEntry`, remapping `head` and `edits` entry IDs.

## Notes

- **Shared working folder:** The forked chat starts in the same working folder (`location`) as the original chat—conversation history forks, not files on disk.
- **Timestamp lookup:** In Pi Roam 1.11.0, `AnswerFootProps` provides `answer.key` as `a:<timestamp>` rather than an `EntryId`, `session`, or `conversation`. This plugin derives `session` from the route and matches the assistant message timestamp on the session's main conversation.

# Handoff Chat

Adds a button (`↳`) beside **Copy** and **Fork** under every finished answer that starts a **sidequest** from there: a new chat beside yours, which begins with a summary of the chat up to that answer.

## Using it

1. **Press `↳` and write.** A tab opens beside your chat with the caret in it, quoting the answer you started from. Pick another model or thinking level below the text if you like.
2. **Send.** Pi sums up the chat to that answer, with your message in mind, and starts on it. Your chat stays as it is, and you can go on in it, go to another chat or close the page meanwhile. *Start without a message* makes the summary and waits for you.
3. **Go deeper.** An answer in a sidequest has the same button. Each sidequest is a tab: drag one to the edge of a pane to have them side by side, as many as fit.
4. **Find it again.** Sidequests are listed under their chat in Coding's sidebar, with the menu, status and time every chat has. A press opens one beside its chat; ⌘-click or *Open as a full chat* gives it the whole screen, where the title bar links back to the answer it came from. Under that answer, *2 sidequests* opens them too.
5. **Promote it** (its tab, or its row's menu) to make it a chat of its own, renamed or placed elsewhere if you like. It keeps the link to where it came from.

A sidequest goes with its chat: archiving or deleting the chat does the same to its sidequests and theirs, but stops at a promoted one. Moving a chat takes nothing along. A sidequest you move to another workspace is listed there, and still goes with its chat unless you promote it.

## Details

- A sidequest is a session in its parent's workspace, as private as its parent. It is called by the start of your message until the summary's title names it.
- The summary is written by the sidequest's model, with thinking at `low` at most and no tools, in Pi Roam's compaction format, from what the agent has in context at that answer. It is the new chat's first entry ("Context handed off").
- Under a subagent's answer the sidequest starts from the subagent's conversation, on its model and in its folder.
- A handoff runs on the server and needs no page. A page loaded again picks its own up: one press makes one sidequest, also over a restart, which finishes a half-made one when you come back to it. A refused message goes back into the composer, with why.
- What you write before sending is kept per answer, on this device.
- Sidequests are listed only to those who may read them. Promoting into another workspace asks what Pi Roam asks for any move: Move at both, and Share on the chat.
- Agents get no tools and no prompt from this plugin.

## How it is built

| File | What |
| --- | --- |
| `handoff-button.tsx`, `drafts.ts` | the button; a sidequest not started yet |
| `sidequest-pane.tsx` | the tab (`SessionParts`, one per sidequest), drawn with Pi Roam's own transcript and composer |
| `sidequest-rail.tsx` | the rows in the sidebar, drawn with the rail's own `RailRowView` |
| `server.ts`, `handoff-orchestrator.ts`, `worker.ts` | making a sidequest: the session, its lineage, the summary, the first message |
| `store.ts`, `lineage.ts`, `cascade.ts` | the lineage kept on the server, and what follows it: archive, delete, moves, renames |

The sidebar has no slot below a chat's row, so the rows are drawn into an element put after it, found by the rail's `data-coding-item` marks. `test/browser.test.ts` fails if a Pi Roam update drops those.

## Checks

```sh
./plugins/handoff-chat/spec/check.sh  # the TLA+ spec and its three mutants
./scripts/check                       # everything: unit, property, server and Chromium tests
./scripts/eval-handoff                # how good the summaries are, on real models
```

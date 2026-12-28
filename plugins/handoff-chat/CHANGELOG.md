# Changelog

## [0.5.1]

- Fixed: a sidequest longer than its tab couldn't be scrolled, and its composer was out of sight below.

## [0.5.0]

Sidequests use Pi Roam's own tabs, composer and sidebar rows in place of copies of them.

- Each sidequest is a tab beside the chat, to drag, split and resize like any other. The strip of columns cut every sidequest but the last in half, and put three rows of headers above it.
- The caret goes to the new sidequest when it opens. It stayed behind, and what you typed went nowhere or into the other chat.
- A draft has Pi's composer and quotes the answer it starts from. Reopened from the same answer, it has what you wrote. The message stays in place as the chat takes over.
- Sidequests in the sidebar have the ⋯ menu (rename, move, archive, delete, share, pin), status marks and unread state they lacked, fold under their chat, and follow it into Pinned.
- A sidequest on its own screen says where it came from, in the title bar. Nothing did.
- The summary goes on when the page is closed, loaded again or loses its connection, and the tab picks it up.
- **Change model…** in the command menu works in a sidequest not started yet.
- A sidequest is called by your message until it has a title, not "… (handoff 1)".
- The list and the count under an answer follow archives, restores, renames and moves. A tab once closed opens again from its row. The button works in a chat shown without tabs.
- Fixed: a handoff cut off after its summary lost your first message when tried again.
- Fixed: a failed or repeated handoff could delete a sidequest someone had already written in or promoted, or leave one behind with no record of it.
- Fixed: a sidequest could be promoted while it was still being made, and then deleted.
- Fixed: Promote moved a chat for people who may not move it (Pi Roam asks Share on the chat too).
- Fixed: deleting a chat failed for good if one of its sidequests had been moved and archived.
- Your message to start with may be as long as any message in Pi. It was cut at 4,000 characters.
- Tabs left open by 0.4.0 are gone; their sidequests are in the sidebar.

## [0.4.0]

- Replaced the blocking handoff popover with an instant vertical **Sidequests** pane to the right of your chat (stacked horizontal columns on desktop; single pane with prev/next switcher on a phone).
- Type your first prompt and pick a model/thinking level inside the new sidequest pane; summarization runs in that column after you send while your main chat and sibling sidequests remain interactive.
- Every live sidequest column scopes `answer-actions` to its own session so sidequests can spawn sidequests infinitely to the right.
- Persisted durable parent and root lineage (`parentSession`, `parentConversation`, `parentEntryId`, `parentTimestamp`, `parentSnippet`, `rootSession`, `rootConversation`, `rootEntryId`, `depth`, `promoted`) in Chord tables (`version: 1`) with per-caller authorization and `clientRequestId` idempotency.
- Added collapsible directory-tree nesting for unpromoted sidequests in Coding's sidebar (inheriting the parent workspace's sharing and permissions), `↳ N` answer chips to reopen closed panes, and **Promote** (rename + move workspace while keeping the origin link read-only).
- Added cascading archive and delete for unpromoted descendant sidequests, stopping strictly at promoted nodes; moving a parent workspace never cascades.

## [0.3.0]

- The new chat starts at once on what you type in the popover, sent as your first message there. Left empty, it waits for you as before.
- The popover picks the new chat's model and thinking level, from those of the conversation handed off.
- The new chat is named by a short title its summary's model writes. It keeps `<base> (handoff N)` where the model gives none.

## [0.2.0]

- A chat too long to send keeps its start: tool output is shortened first. Its beginning was cut before, and the rules set there with it.
- The model that summarizes has no tools. It had all of an agent's, and only its prompt told it not to use them.
- The tests run on real models, and an eval measures how good the summaries are.

## [0.1.1]

- Handoff under a subagent's answer hands off the subagent's conversation, with its model and folder. It looked in the main conversation before, and failed or summarized the wrong chat.

## [0.1.0]

- Registered `HandoffButton` on `AnswerActions` (`order: 20`, directly beside Fork).
- Opens a compact popover for an optional focus/intent line describing what to do in the new session.
- Summarizes the active context up to the clicked answer (reusing Pi Roam's structured compaction format, stripping system messages and thinking blocks) inside an unregistered helper conversation on the new session's worker.
- Starts the fresh session with a native `pi.reset` handoff marker (`main.reset(handoffText)`) named `<base> (handoff N)`.

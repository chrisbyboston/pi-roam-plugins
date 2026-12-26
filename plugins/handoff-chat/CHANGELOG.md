# Changelog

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

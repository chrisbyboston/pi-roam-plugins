# Changelog

## [0.1.1]

- Handoff under a subagent's answer hands off the subagent's conversation, with its model and folder. It looked in the main conversation before, and failed or summarized the wrong chat.

## [0.1.0]

- Registered `HandoffButton` on `AnswerActions` (`order: 20`, directly beside Fork).
- Opens a compact popover for an optional focus/intent line describing what to do in the new session.
- Summarizes the active context up to the clicked answer (reusing Pi Roam's structured compaction format, stripping system messages and thinking blocks) inside an unregistered helper conversation on the new session's worker.
- Starts the fresh session with a native `pi.reset` handoff marker (`main.reset(handoffText)`) named `<base> (handoff N)`.

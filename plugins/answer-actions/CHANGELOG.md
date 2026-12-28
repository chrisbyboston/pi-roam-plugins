# Changelog

## [0.3.1]

- Buttons in a pane that shows another session (a Learn lesson beside a chat) act on that session, not on the chat around it.
- `contract.worker.ts`: `answerAt` finds the answer a button names, `chatText` writes a chat as text in the room given. Fork and Handoff had their own.

## [0.3.0]

- `setupOf` (`contract.server.ts`): the model and folder of the conversation an answer is in, for actions that start a chat from it.

## [0.2.0]

- Buttons get `conversation`, the subagent's conversation under a subagent's answer. `session` now comes from where the answer is drawn, not only from the address.
- A button that throws no longer takes down the whole session view: it is reported and left out.

## [0.1.0]

- Initial `AnswerActions` registry and single `AnswerFoot` replacement.

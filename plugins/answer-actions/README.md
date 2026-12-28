# Answer Actions

Owns the single `AnswerFoot` replacement for Pi Roam and provides the `AnswerActions` registry so multiple plugins (such as `fork-chat` and `handoff-chat`) can add buttons directly beside **Copy** without conflicting.

## Adding a button from another plugin

```tsx
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { answerAction, type AnswerActionProps } from "@chrisbyboston/pi-roam-answer-actions/contract.web";

export default defineFacet((_host, self) => {
	answerAction(self, {
		id: "my.plugin.action",
		order: 20,
		component: MyButton,
	});
});

function MyButton({ session, conversation, timestamp }: AnswerActionProps) {
	// ...
}
```

`session` and `timestamp` name the answer in the session's main conversation. Under a subagent's answer `conversation` is set too: pass it on, or your action works on the wrong conversation. An action that starts a new chat gets the model and folder to start it with from `setupOf` (`contract.server.ts`); `answerAt` and `chatText` (`contract.worker.ts`) read the chat up to it on the session's worker.

## Composition rules

- Sorted by ascending `order`; ties preserve plugin order.
- Duplicate `id`s are reported as a registry conflict and the first in plugin order is kept.
- Note: a plugin that replaces `AnswerFoot` directly outside `answer-actions` will still conflict with `answer-actions`.
- A button that throws while rendering is reported and left out; Copy, the answer and the other buttons stay.

## How it finds the session and conversation

Pi Roam 1.11.0 passes `AnswerFoot` neither, so `place.ts` reads them from the attributes Pi Roam puts on the elements around a transcript. They are not a documented API; the browser tests fail if an update drops them.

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

function MyButton({ session, timestamp }: AnswerActionProps) {
	// ...
}
```

## Composition rules

- Sorted by ascending `order`; ties preserve plugin order.
- Duplicate `id`s are reported as a registry conflict and the first in plugin order is kept.
- Note: a plugin that replaces `AnswerFoot` directly outside `answer-actions` will still conflict with `answer-actions`.

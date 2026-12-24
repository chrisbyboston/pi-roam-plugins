// Public web contract for Answer Actions (`@chrisbyboston/pi-roam-answer-actions/contract.web`).
// Other plugins contribute buttons here instead of replacing `AnswerFoot` directly.

import type { FacetSelf, SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { AnswerFootProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { ComponentType } from "react";
import { answerActionsPlugin } from "./plugin.ts";

/** Props passed to every button registered in `AnswerActions`. */
export type AnswerActionProps = {
	readonly answer: AnswerFootProps["answer"];
	readonly time: AnswerFootProps["time"];
	readonly quote: AnswerFootProps["quote"];
	readonly arrived: AnswerFootProps["arrived"];
	/** The session the answer is in, or `undefined` where it can't be told. */
	readonly session: SessionId | undefined;
	/**
	 * The subagent's conversation when the answer is a subagent's, `undefined` for the session's main conversation. An
	 * action on the answer must pass it on: `timestamp` alone may name an answer in both.
	 */
	readonly conversation: ConversationKey | undefined;
	/** Parsed assistant message timestamp (`ms` since epoch) from `answer.key` (`a:<ms>`), or `undefined`. */
	readonly timestamp: number | undefined;
};

/** One plugin's action button placed beside Copy in the answer footer. */
export type AnswerAction = {
	/** Unique id (e.g. `<plugin>.<short>`). Duplicate ids are reported; the first in plugin order wins. */
	readonly id: string;
	/** Ascending sort order beside Copy (ties preserve plugin order). */
	readonly order: number;
	readonly component: ComponentType<AnswerActionProps>;
};

/**
 * Registry of buttons drawn directly beside Copy in every finished answer's footer.
 * Sorted by `order`, ties in plugin order; duplicate `id`s are reported and the first kept.
 */
export const AnswerActions = answerActionsPlugin.registry<readonly AnswerAction[], readonly AnswerAction[]>("actions", {
	version: 1,
});

/** Convenience helper to register an answer footer action button. */
export function answerAction(self: FacetSelf, entry: AnswerAction): void {
	self.contribute(AnswerActions, [entry]);
}

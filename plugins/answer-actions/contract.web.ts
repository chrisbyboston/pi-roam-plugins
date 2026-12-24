// Public web contract for Answer Actions (`@chrisbyboston/pi-roam-answer-actions/contract.web`).
// Other plugins contribute buttons here instead of replacing `AnswerFoot` directly.

import type { FacetSelf, SessionId } from "@earendil-works/pi-roam/v1";
import type { AnswerFootProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { ComponentType } from "react";
import { answerActionsPlugin } from "./plugin.ts";

/** Props passed to every button registered in `AnswerActions`. */
export type AnswerActionProps = {
	readonly answer: AnswerFootProps["answer"];
	readonly time: AnswerFootProps["time"];
	readonly quote: AnswerFootProps["quote"];
	readonly arrived: AnswerFootProps["arrived"];
	/** The current session workspace ID when derived from the route, or `undefined`. */
	readonly session: SessionId | undefined;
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

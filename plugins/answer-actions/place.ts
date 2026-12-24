// Which session and conversation an answer's foot is in. `AnswerFoot` is given neither, and the address names only the
// session on screen, never the subagent whose pane the answer is in. Pi Roam 1.11.0 marks both on the elements around a
// transcript, so they are read there. `test/` covers it in a browser: an update that drops a mark fails there.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

/** Where an answer is: its session (`undefined`: no mark), and its subagent's conversation (`undefined`: the main one). */
export type AnswerPlace = {
	readonly session: SessionId | undefined;
	readonly conversation: ConversationKey | undefined;
};

/** The place of `element`, inside an answer's foot. */
export function placeOf(element: Element): AnswerPlace {
	const marked = (name: string) => element.closest(`[${name}]`)?.getAttribute(name) ?? undefined;
	return {
		// The coding app's frame (also one another app places), else the session's own view.
		session: (marked("data-coding-session") ?? marked("data-transcript-session")) as SessionId | undefined,
		conversation: marked("data-subagents-pane") as ConversationKey | undefined,
	};
}

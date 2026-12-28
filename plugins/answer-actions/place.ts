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
	// The coding app's frame (also one another app places), or a session's own view. The nearest: a pane of the frame may
	// show another session (a lesson beside the chat it is about).
	const shown = element.closest("[data-coding-session], [data-transcript-session]");
	const session = shown?.getAttribute("data-transcript-session") ?? shown?.getAttribute("data-coding-session");
	const pane = element.closest("[data-subagents-pane]");
	// A pane around the session itself is another session's subagent.
	const own = pane !== null && (shown === null || shown.contains(pane));
	return {
		session: (session ?? undefined) as SessionId | undefined,
		conversation: ((own ? pane.getAttribute("data-subagents-pane") : null) ?? undefined) as
			| ConversationKey
			| undefined,
	};
}

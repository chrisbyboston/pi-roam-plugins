// What the chat has still to hear about its runs. A run writes it down in the commit that pauses or ends it, and it goes
// when the message is placed, in one commit too: a worker that dies in between leaves it to the next one, never twice.

import { type ConversationId, defineDoc } from "@earendil-works/pi-roam/v1/worker";
import type { RunNewsData } from "./contract.ts";
import { workflowsPlugin } from "./plugin.ts";

export const Unsaid = defineDoc<{ news: UnsaidNews[] }>({
	kind: workflowsPlugin.id("unsaid"),
	version: 1,
	scope: "session",
	checkpointWhen: () => false,
	initial: () => ({ news: [] }),
});
export type UnsaidNews = {
	/** The run's own key and its message's, so no two runs share one. */
	key: string;
	/** The conversation that started the run. */
	conversation: ConversationId;
	data: RunNewsData;
};

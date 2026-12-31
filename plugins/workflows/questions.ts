// The questions a session's runs have open in the Inbox, kept so that a worker that dies leaves them to the next one.

import { defineDoc } from "@earendil-works/pi-roam/v1/worker";
import { workflowsPlugin } from "./plugin.ts";

/** The questions in the Inbox that nobody has taken back yet, by run and turn. */
export const Questions = defineDoc<{ open: Record<string, Question> }>({
	kind: workflowsPlugin.id("questions"),
	version: 1,
	scope: "session",
	checkpointWhen: () => false,
	initial: () => ({ open: {} }),
});
export type Question = {
	run: string;
	turn: number;
	step: string;
	cause: string;
	reason: string;
	/** The conversation and tool call that started the run: with the turn, they make asking again find the same question. */
	conversation: string;
	call: string;
};

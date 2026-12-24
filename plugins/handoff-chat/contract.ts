// Shared contracts for Handoff Chat:
// - `HandoffWorker` runs on each session's worker (server-only): reads active context up to an answer,
//   and summarizes it into a native `pi.reset` handoff marker on the new session's main conversation.
// - `HandoffService` runs on the server (people-only): authorizes the handoff, creates the new session
//   with a `(handoff N)` name under a per-parent lock, and orchestrates source -> target.

import type { EntryId } from "@earendil-works/pi-durable";
import { int, method, nul, obj, opt, Server, Session, SessionId, str, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { handoffChatPlugin } from "./plugin.ts";

export const MAX_INSTRUCTIONS_LENGTH = 4_000;
export const MAX_TRANSCRIPT_LENGTH = 500_000;

export const ReadContextInput = obj({
	conversation: opt(ConversationKey),
	timestamp: int({ min: 0 }),
});

export const ReadContextResult = obj({
	cutoff: union([int<EntryId>({ min: 1 }), nul()]),
	transcriptText: str({ max: MAX_TRANSCRIPT_LENGTH }),
});

export const RunHandoffInput = obj({
	transcriptText: str({ min: 1, max: MAX_TRANSCRIPT_LENGTH }),
	instructions: opt(str({ max: MAX_INSTRUCTIONS_LENGTH })),
});

export const RunHandoffResult = obj({
	chars: int({ min: 1 }),
});

/** Worker-side object served on each session (server-only admission). */
export const HandoffWorker = handoffChatPlugin.remote("worker", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		readContextUpTo: method(ReadContextInput, ReadContextResult),
		runHandoff: method(RunHandoffInput, RunHandoffResult),
	},
});

export const HandoffRequest = obj({
	session: SessionId,
	timestamp: int({ min: 0 }),
	instructions: opt(str({ max: MAX_INSTRUCTIONS_LENGTH })),
	conversation: opt(ConversationKey),
});

export const HandoffResult = obj({
	session: SessionId,
	name: str(),
});

/** Server-side object invoked by a signed-in person to hand off a chat at an answer's timestamp. */
export const HandoffService = handoffChatPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		handoff: method(HandoffRequest, HandoffResult),
	},
});

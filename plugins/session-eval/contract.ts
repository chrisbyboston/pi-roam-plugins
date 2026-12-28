// Shared contracts for Session Eval:
// - `EvalWorker` runs on the evaluated session's worker (server-only): says where that session is stored.
// - `EvalService` runs on the server (people-only): makes the new session and sends it the prompt.

import { int, method, obj, opt, Server, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { sessionEvalPlugin } from "./plugin.ts";

export const MAX_PROMPT_LENGTH = 20_000;

export const Located = obj({
	/** The session's store, a SQLite file on the machine Pi Roam runs on. */
	store: str({ min: 1 }),
	conversation: ConversationKey,
	/** The conversation's newest entry now: what the evaluation goes up to. */
	newest: int({ min: 1 }),
});

export const EvalWorker = sessionEvalPlugin.remote("worker", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		/** Where `conversation` is stored (left out: the session's main one). */
		locate: method(obj({ conversation: opt(ConversationKey) }), Located),
	},
});

export const EvalRequest = obj({
	/** The session to evaluate, and its subagent's conversation (left out: the main one). */
	session: SessionId,
	conversation: opt(ConversationKey),
	prompt: str({ min: 1, max: MAX_PROMPT_LENGTH }),
	/** What runs the evaluation. */
	model: ModelChoice,
});

export const EvalService = sessionEvalPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		/** Evaluates a session in a new one, already at work when this answers. */
		evaluate: method(EvalRequest, obj({ session: SessionId })),
	},
});

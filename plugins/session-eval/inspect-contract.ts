// Three separate trust boundaries: the person opens their inspector, its worker asks the server for evidence,
// and the server alone reads the source worker. No tool request names a session or a person.
import {
	arr,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { MAX_PROMPT_LENGTH } from "./contract.ts";
import { sessionEvalPlugin as plugin } from "./plugin.ts";

export const Inspector = plugin.remote("inspector", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		find: method(obj({ source: SessionId }), union([SessionId, nul()])),
		ask: method(
			obj({
				source: SessionId,
				model: ModelChoice,
				text: str({ min: 1, max: MAX_PROMPT_LENGTH }),
				request: str({ min: 1, max: 80 }),
			}),
			SessionId,
		),
	},
});

const Entry = int({ min: 1 });
export const Query = obj({
	view: oneOf(
		"overview",
		"summary",
		"trace",
		"failures",
		"search",
		"around",
		"prompt",
		"context",
		"tasks",
		"data",
		"usage",
		"entry",
		"diff",
		"agent",
	),
	conversation: opt(ConversationKey),
	at: opt(Entry),
	from: opt(Entry),
	entries: opt(arr(Entry, { max: 50 })),
	before: opt(Entry),
	after: opt(Entry),
	text: opt(arr(str({ min: 1, max: 500 }), { max: 20 })),
	order: opt(oneOf("newest", "oldest")),
	limit: opt(int({ min: 1, max: 100 })),
	section: opt(str({ min: 1, max: 200 })),
	offset: opt(int({ min: 0 })),
});
export type Query = Static<typeof Query>;
/** The most of one result the model reads at a time (scripts get it whole). */
export const PAGE = 16_000;
/** A result as JSON, whole. */
const Evidence = str();
/** An archived session's work is frozen, its worker's Durable closed: the inspector reads a copy of its store itself. */
export const Answer = union([obj({ json: Evidence }), obj({ archived: SessionId })]);
export const Diagnostics = plugin.remote("diagnostics", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { read: method(Query, Answer) },
});
export const InspectWorker = plugin.remote("inspect-worker", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { prepare: method(obj({})), read: method(Query, Evidence) },
});

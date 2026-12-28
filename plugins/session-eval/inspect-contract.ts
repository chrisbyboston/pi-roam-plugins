// Three separate trust boundaries: the person opens their inspector, its worker asks the server for evidence,
// and the server alone reads the source worker. No tool request names a session or a person.
import {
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
		"trace",
		"failures",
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
	before: opt(Entry),
	limit: opt(int({ min: 1, max: 100 })),
	section: opt(str({ min: 1, max: 200 })),
	offset: opt(int({ min: 0 })),
});
export type Query = Static<typeof Query>;
export const PAGE = 16_000;
const Evidence = str({ max: PAGE + 256 });
export const Diagnostics = plugin.remote("diagnostics", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { read: method(Query, Evidence) },
});
export const InspectWorker = plugin.remote("inspect-worker", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { prepare: method(obj({})), read: method(Query, Evidence) },
});

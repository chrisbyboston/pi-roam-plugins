// Shared contracts for Fork Chat:
// - `ForkWorker` runs on each session's worker (server-only): reads entries up to a target answer and seeds copied entries into a new session.
// - `ForkService` runs on the server (people-only): authorizes the fork, computes `<base> (N)`, creates the new session, and copies entries across workers.

import type { EntryId } from "@earendil-works/pi-durable";
import {
	arr,
	bool,
	int,
	method,
	nul,
	obj,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { forkChatPlugin } from "./plugin.ts";

/** One serialized Durable entry copied from source conversation to target conversation. */
export const ForkEntry = obj({
	oldId: int<EntryId>({ min: 1 }),
	kind: str({ min: 1, max: 200 }),
	model: opt(unknown()),
	data: opt(unknown()),
	head: opt(int<EntryId>({ min: 1 })),
	edits: opt(arr(unknown())),
});

export type ForkEntry = Static<typeof ForkEntry>;

/** One entry-id mapping pair: `[oldEntryId, newEntryId]`. */
export const IdPair = obj({
	oldId: int<EntryId>({ min: 1 }),
	newId: int<EntryId>({ min: 1 }),
});

export type IdPair = Static<typeof IdPair>;

export const ReadPageInput = obj({
	conversation: opt(ConversationKey),
	/** Assistant message timestamp (`ms` since epoch) identifying the answer to fork after. */
	timestamp: opt(int({ min: 0 })),
	/** Known cutoff entry ID (returned by the first page). */
	cutoff: opt(int<EntryId>({ min: 1 })),
	/** Resume strictly after this entry ID when reading subsequent pages. */
	after: opt(int<EntryId>({ min: 1 })),
	limit: opt(int({ min: 1, max: 100 })),
});

export const ReadPageResult = obj({
	cutoff: union([int<EntryId>({ min: 1 }), nul()]),
	entries: arr(ForkEntry),
	lastId: union([int<EntryId>({ min: 1 }), nul()]),
	done: bool(),
});

export const SeedPageInput = obj({
	conversation: opt(ConversationKey),
	entries: arr(ForkEntry),
	idMap: arr(IdPair),
});

export const SeedPageResult = obj({
	added: arr(IdPair),
});

/** Worker-side object served on each session (server-only admission). */
export const ForkWorker = forkChatPlugin.remote("worker", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		readPage: method(ReadPageInput, ReadPageResult),
		seedPage: method(SeedPageInput, SeedPageResult),
	},
});

export const ForkRequest = obj({
	session: SessionId,
	timestamp: int({ min: 0 }),
	conversation: opt(ConversationKey),
});

export const ForkResult = obj({
	session: SessionId,
	name: str(),
});

/** Server-side object invoked by a signed-in person to fork a session at an answer's timestamp. */
export const ForkService = forkChatPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		fork: method(ForkRequest, ForkResult),
	},
});

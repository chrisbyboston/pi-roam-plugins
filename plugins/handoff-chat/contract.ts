// Shared contracts for Handoff Chat & Sidequests:
// - `HandoffWorker` runs on each session's worker (server-only): reads active context up to an answer
//   (returning its exact EntryId, resolved ConversationKey, and short snippet), and summarizes it into a
//   native `pi.reset` handoff marker on the new session's main conversation.
// - `HandoffService` runs on the server (people-only): authorizes the handoff, ensures idempotency by
//   `clientRequestId`, creates the new session in the source's parent workspace inheriting its sharing,
//   records lineage (`root*`, `parent*`, `depth`), runs summarization, renames by the summary's title,
//   starts it when asked, and removes both the partial session and lineage row on failure.
// - `SidequestView` runs on the server (people-only): reactive `version` counter, caller-filtered list of
//   sidequests, ancestor/child lineage queries, promote destinations, and `promote`.

import type { EntryId } from "@earendil-works/pi-durable";
import {
	arr,
	bool,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { handoffChatPlugin } from "./plugin.ts";

export const MAX_INSTRUCTIONS_LENGTH = 4_000;
export const MAX_TRANSCRIPT_LENGTH = 500_000;
export const MAX_SNIPPET_LENGTH = 160;
export const MAX_NAME_LENGTH = 200;
export const MAX_CLIENT_REQUEST_ID_LENGTH = 120;

export const SidequestStatus = oneOf("summarizing", "ready");
export const SessionStateKind = oneOf("live", "archived", "deleted", "unavailable");

export const ReadContextInput = obj({
	conversation: opt(ConversationKey),
	timestamp: int({ min: 0 }),
});

export const ReadContextResult = obj({
	cutoff: union([int<EntryId>({ min: 1 }), nul()]),
	/** The concrete conversation key read (main or subagent). */
	conversation: opt(ConversationKey),
	/** Short single-line excerpt of the source assistant answer for origin breadcrumbs/tooltips. */
	snippet: opt(str({ max: MAX_SNIPPET_LENGTH })),
	transcriptText: str({ max: MAX_TRANSCRIPT_LENGTH }),
});

export const RunHandoffInput = obj({
	transcriptText: str({ min: 1, max: MAX_TRANSCRIPT_LENGTH }),
	instructions: opt(str({ max: MAX_INSTRUCTIONS_LENGTH })),
});

export const RunHandoffResult = obj({
	chars: int({ min: 1 }),
	/** What the summary's model called the new chat; `null`: it gave no usable title. */
	title: union([str({ min: 1 }), nul()]),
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
		/** Positive check whether the main conversation already holds a handoff reset, input, or answer. */
		hasCommittedWork: method(obj({}), bool()),
	},
});

export const SidequestRow = obj({
	session: SessionId,
	name: str(),
	parentWorkspace: WorkspaceId,
	parentSession: SessionId,
	parentConversation: ConversationKey,
	parentEntryId: int<EntryId>({ min: 1 }),
	parentTimestamp: int({ min: 0 }),
	parentSnippet: opt(str({ max: MAX_SNIPPET_LENGTH })),
	rootSession: SessionId,
	rootConversation: ConversationKey,
	rootEntryId: int<EntryId>({ min: 1 }),
	depth: int({ min: 1 }),
	promoted: bool(),
	promotedAt: union([int({ min: 0 }), nul()]),
	status: SidequestStatus,
	createdAt: int({ min: 0 }),
	parentState: SessionStateKind,
	parentName: union([str(), nul()]),
	canPromote: bool(),
});

export type SidequestRow = {
	readonly session: SessionId;
	readonly name: string;
	readonly parentWorkspace: WorkspaceId;
	readonly parentSession: SessionId;
	readonly parentConversation: ConversationKey;
	readonly parentEntryId: EntryId;
	readonly parentTimestamp: number;
	readonly parentSnippet?: string | undefined;
	readonly rootSession: SessionId;
	readonly rootConversation: ConversationKey;
	readonly rootEntryId: EntryId;
	readonly depth: number;
	readonly promoted: boolean;
	readonly promotedAt: number | null;
	readonly status: "summarizing" | "ready";
	readonly createdAt: number;
	readonly parentState: "live" | "archived" | "deleted" | "unavailable";
	readonly parentName: string | null;
	readonly canPromote: boolean;
};

export const LineageNode = obj({
	session: SessionId,
	name: union([str(), nul()]),
	accessible: bool(),
	state: SessionStateKind,
	/** Source conversation & entry on this node that spawned the next child in the chain (if known & readable). */
	conversation: opt(ConversationKey),
	entryId: opt(int<EntryId>({ min: 1 })),
	timestamp: opt(int({ min: 0 })),
	snippet: opt(str({ max: MAX_SNIPPET_LENGTH })),
	promoted: bool(),
	status: opt(SidequestStatus),
	depth: int({ min: 0 }),
});

export const LineageResult = obj({
	session: SessionId,
	isSidequest: bool(),
	/** Ordered from original root down to this session (empty when not a sidequest). */
	chain: arr(LineageNode),
	/** Direct live/summarizing child sidequests spawned from this session, oldest first. */
	children: arr(SidequestRow),
	/** This session's own sidequest row, when it is a sidequest (promoted or not). */
	self: union([SidequestRow, nul()]),
});

export const DestinationRow = obj({
	workspace: WorkspaceId,
	name: str(),
	kind: str(),
	isRoot: bool(),
	depth: int({ min: 0 }),
});

export const PromoteRequest = obj({
	session: SessionId,
	workspace: opt(WorkspaceId),
	name: opt(str({ min: 1, max: MAX_NAME_LENGTH })),
});

export const PromoteResult = obj({
	session: SessionId,
	workspace: WorkspaceId,
	name: str(),
	sidequest: SidequestRow,
});

export const HandoffRequest = obj({
	session: SessionId,
	timestamp: int({ min: 0 }),
	instructions: opt(str({ max: MAX_INSTRUCTIONS_LENGTH })),
	conversation: opt(ConversationKey),
	/** What the new chat runs on, its summary too; left out: what the conversation handed off runs on. */
	model: opt(ModelChoice),
	/** The new chat starts working on `instructions` at once, as the person's first message in it. */
	start: opt(bool()),
	/** Optional client-generated key making retries/double-clicks idempotent per signed-in person. */
	clientRequestId: opt(str({ min: 1, max: MAX_CLIENT_REQUEST_ID_LENGTH })),
});

export const HandoffResult = obj({
	session: SessionId,
	name: str(),
	sidequest: opt(SidequestRow),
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

/** Server-side object exposing reactive sidequest lineage, tree, destinations, and promote. */
export const SidequestView = handoffChatPlugin.remote("sidequests", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		version: int({ min: 0 }),
	},
	methods: {
		list: method(obj({}), arr(SidequestRow)),
		lineage: method(obj({ session: SessionId }), LineageResult),
		destinations: method(obj({}), arr(DestinationRow)),
		promote: method(PromoteRequest, PromoteResult),
	},
});

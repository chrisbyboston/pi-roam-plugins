// Worker facet for Fork Chat: reads fork-aware transcript entries up to a target answer
// and appends them into a new session's main conversation with remapped `head` and `edits` IDs.

import type { ContextEdit, EntryDraft, EntryId, EntryRecord } from "@earendil-works/pi-durable";
import {
	type Admission,
	type Admit,
	allow,
	AssistantEntry,
	type Context,
	constant,
	defineFacet,
	deny,
	invalid,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { Conversation } from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { type ForkEntry, ForkWorker, type IdPair } from "./contract.ts";

const DEFAULT_PAGE = 25;
const MAX_PAGE_BYTES = 512 * 1024;
const FIND_SCAN_PAGE = 64;

const SERVER: Admission<Record<string, never>> = allow({});
const NOT_SERVER: Admission<never> = deny("fork-chat: worker endpoint takes server only");

const serverOnly: Admit<typeof ForkWorker, PiRoamPrincipal> = (_params, principal) =>
	constant(principal.kind === "server" ? SERVER : NOT_SERVER);

export default defineFacet((host) => {
	host.serve(
		ForkWorker,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const settings = self.registry(SessionSettings);

			const open = async (ctx: Context): Promise<OpenHarness> => {
				const opened = (await until(harness, (value) => value !== undefined, ctx))!;
				if (opened.closing) throw invalid("args", "fork-chat: session work has ended");
				return opened;
			};

			const keyOf = async (asked: ConversationKey | undefined, ctx: Context): Promise<ConversationKey> => {
				if (asked !== undefined) return asked;
				const known = await until(settings, (value) => value !== undefined, ctx);
				if (known === null || known === undefined) throw invalid("args", "fork-chat: no session settings here");
				if (!known.known || known.ended) throw invalid("args", "fork-chat: session work has ended");
				return known.main;
			};

			const conversationOf = async (opened: OpenHarness, key: ConversationKey, ctx: Context): Promise<Conversation> => {
				const found = await opened.durable.conversation(conversationId(key), ctx);
				if (found === undefined) throw invalid("args", `fork-chat: conversation ${key} does not exist`);
				return found;
			};

			return {
				readPage: async ({ conversation, timestamp, cutoff, after, limit }, ctx) => {
					const opened = await open(ctx);
					const key = await keyOf(conversation, ctx);
					const target = await conversationOf(opened, key, ctx);

					let resolvedCutoff = cutoff;
					if (resolvedCutoff === undefined) {
						resolvedCutoff =
							timestamp === undefined
								? await latestEntryId(target, ctx)
								: await findAnswerByTimestamp(target, timestamp, ctx);
						if (resolvedCutoff === undefined) {
							throw invalid("args", "fork-chat: could not find that answer in this conversation");
						}
					}

					const minEntryId = after === undefined ? undefined : ((after + 1) as EntryId);
					if (minEntryId !== undefined && minEntryId > resolvedCutoff) {
						return { cutoff: resolvedCutoff, entries: [], lastId: after ?? null, done: true };
					}

					const pageSize = limit ?? DEFAULT_PAGE;
					const page = await target.entries(
						{
							order: "ascending",
							maxEntryId: resolvedCutoff,
							...(minEntryId === undefined ? {} : { minEntryId }),
						},
						pageSize,
						undefined,
						ctx,
					);

					const entries: ForkEntry[] = [];
					let bytes = 0;
					let truncatedBySize = false;
					let lastId: EntryId | null = after ?? null;

					for (const record of page.items) {
						const serialized = serializeEntry(record);
						const size = JSON.stringify(serialized).length;
						if (entries.length > 0 && bytes + size > MAX_PAGE_BYTES) {
							truncatedBySize = true;
							break;
						}
						entries.push(serialized);
						bytes += size;
						lastId = record.id;
					}

					const done = !truncatedBySize && page.next === undefined;
					return { cutoff: resolvedCutoff, entries, lastId, done };
				},

				seedPage: async ({ conversation, entries, idMap }, ctx) => {
					const opened = await open(ctx);
					const key = await keyOf(conversation, ctx);
					const target = await conversationOf(opened, key, ctx);
					if (entries.length === 0) return { added: [] };

					return target.commit(async (tx) => {
						const map = new Map<number, EntryId>();
						for (const pair of idMap) map.set(pair.oldId, pair.newId);
						const added: IdPair[] = [];

						for (const item of entries) {
							const draft = toEntryDraft(item, map);
							const appended = await tx.appendEntry(target.id, draft);
							map.set(item.oldId, appended.id);
							added.push({ oldId: item.oldId, newId: appended.id });
						}

						return { added };
					}, ctx);
				},
			};
		},
		{ admit: serverOnly },
	);
});

async function latestEntryId(conversation: Conversation, ctx: Context): Promise<EntryId | undefined> {
	const page = await conversation.entries({ order: "descending" }, 1, undefined, ctx);
	return page.items[0]?.id;
}

async function findAnswerByTimestamp(
	conversation: Conversation,
	timestamp: number,
	ctx: Context,
): Promise<EntryId | undefined> {
	let cursor: Parameters<Conversation["entries"]>[2];
	while (true) {
		const page = await conversation.entries({ order: "descending" }, FIND_SCAN_PAGE, cursor, ctx);
		for (const entry of page.items) {
			if (!AssistantEntry.is(entry)) continue;
			const message = entry.model?.[0];
			if (message?.role === "assistant" && message.timestamp === timestamp) {
				return entry.id;
			}
		}
		if (page.next === undefined) return undefined;
		cursor = page.next;
	}
}

function serializeEntry(record: EntryRecord): ForkEntry {
	return {
		oldId: record.id,
		kind: record.kind,
		...(record.model === undefined ? {} : { model: record.model }),
		...(record.data === undefined ? {} : { data: record.data }),
		...(record.head === undefined ? {} : { head: record.head }),
		...(record.edits === undefined ? {} : { edits: record.edits }),
	};
}

function toEntryDraft(item: ForkEntry, map: ReadonlyMap<number, EntryId>): EntryDraft {
	let head: EntryId | "self" | undefined;
	if (item.head !== undefined) {
		if (item.head === item.oldId) head = "self";
		else head = map.get(item.head);
	}

	let edits: ContextEdit[] | undefined;
	if (item.edits !== undefined && item.edits.length > 0) {
		const remapped: ContextEdit[] = [];
		for (const raw of item.edits as readonly ContextEdit[]) {
			const mappedTarget = map.get(raw.target);
			if (mappedTarget === undefined) continue;
			if (raw.action === "omit") remapped.push({ target: mappedTarget, action: "omit" });
			else remapped.push({ target: mappedTarget, action: "replace", messages: raw.messages });
		}
		if (remapped.length > 0) edits = remapped;
	}

	return {
		kind: item.kind,
		...(item.model === undefined ? {} : { model: item.model as EntryDraft["model"] }),
		...(item.data === undefined ? {} : { data: item.data as EntryDraft["data"] }),
		...(head === undefined ? {} : { head }),
		...(edits === undefined ? {} : { edits }),
	};
}

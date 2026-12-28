// Pure entry serialization, `head`/`edits` ID remapping, timestamp lookup, and size-bounded pagination.

import type { ContextEdit, EntryDraft, EntryId, EntryRecord } from "@earendil-works/pi-durable";
import type { ForkEntry } from "./contract.ts";

/** Serialize a Durable `EntryRecord` into a wire-safe `ForkEntry` (drops `conversationId` and `byTaskId`). */
export function serializeEntry(record: EntryRecord): ForkEntry {
	return {
		oldId: record.id,
		kind: record.kind,
		...(record.model === undefined ? {} : { model: record.model }),
		...(record.data === undefined ? {} : { data: record.data }),
		...(record.head === undefined ? {} : { head: record.head }),
		...(record.edits === undefined ? {} : { edits: [...record.edits] }),
	};
}

/**
 * Convert a serialized `ForkEntry` into an `EntryDraft`, remapping `head` and `edits[].target`
 * through `idMap` (`oldEntryId -> newEntryId`). Self-referencing `head === oldId` becomes `"self"`.
 * References pointing outside `idMap` are dropped rather than left dangling.
 */
export function toEntryDraft(item: ForkEntry, idMap: ReadonlyMap<number, EntryId>): EntryDraft {
	let head: EntryId | "self" | undefined;
	if (item.head !== undefined) {
		if (item.head === item.oldId) head = "self";
		else head = idMap.get(item.head);
	}

	let edits: ContextEdit[] | undefined;
	if (item.edits !== undefined && item.edits.length > 0) {
		const remapped: ContextEdit[] = [];
		for (const raw of item.edits as readonly ContextEdit[]) {
			const mappedTarget = idMap.get(raw.target);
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

/**
 * Take a size-bounded prefix of serialized entries from `records`.
 * Always takes at least one entry when `records` is non-empty so pagination always makes progress.
 */
export function takeBoundedPage(
	records: readonly EntryRecord[],
	maxBytes: number,
	afterId: EntryId | undefined,
): { readonly entries: ForkEntry[]; readonly lastId: EntryId | null; readonly truncatedBySize: boolean } {
	const entries: ForkEntry[] = [];
	let bytes = 0;
	let truncatedBySize = false;
	let lastId: EntryId | null = afterId ?? null;

	for (const record of records) {
		const serialized = serializeEntry(record);
		const size = JSON.stringify(serialized).length;
		if (entries.length > 0 && bytes + size > maxBytes) {
			truncatedBySize = true;
			break;
		}
		entries.push(serialized);
		bytes += size;
		lastId = record.id;
	}

	return { entries, lastId, truncatedBySize };
}

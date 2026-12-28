import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContextEdit, ConversationId, EntryId, EntryRecord, TaskId } from "@earendil-works/pi-durable";
import { serializeEntry, takeBoundedPage, toEntryDraft } from "../entries.ts";

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randomInt(rng: () => number, min: number, max: number): number {
	return min + Math.floor(rng() * (max - min + 1));
}

function generateRecords(rng: () => number, count: number): EntryRecord[] {
	const records: EntryRecord[] = [];
	let nextId = 100;
	for (let i = 0; i < count; i += 1) {
		nextId += randomInt(rng, 1, 5); // Simulate entry-ID gaps (like forked/multi-conversation sessions).
		const id = nextId as EntryId;
		const roll = rng();
		let head: EntryId | undefined;
		if (roll < 0.15)
			head = id; // self-compaction marker
		else if (roll < 0.3 && records.length > 0) head = records[randomInt(rng, 0, records.length - 1)]!.id;
		else if (roll < 0.4) head = 1 as EntryId; // dangling pre-window ref

		const edits: ContextEdit[] = [];
		if (rng() < 0.35) {
			const editCount = randomInt(rng, 1, 3);
			for (let e = 0; e < editCount; e += 1) {
				const target =
					records.length > 0 && rng() < 0.7 ? records[randomInt(rng, 0, records.length - 1)]!.id : (2 as EntryId); // dangling target
				if (rng() < 0.5) edits.push({ target, action: "omit" });
				else edits.push({ target, action: "replace", messages: [] });
			}
		}

		const payload = "x".repeat(randomInt(rng, 1, 180));
		records.push({
			id,
			conversationId: 1 as ConversationId,
			kind: i % 3 === 0 ? "pi.user" : i % 3 === 1 ? "pi.assistant" : "pi.compaction",
			data: { index: i, payload },
			model: [],
			...(head === undefined ? {} : { head }),
			...(edits.length === 0 ? {} : { edits }),
			byTaskId: 999 as TaskId,
		});
	}
	return records;
}

test("property: serializeEntry + toEntryDraft preserve order, drop foreign metadata, remap head/edits, drop dangling refs", () => {
	const rng = mulberry32(0x5eed_e217);
	for (let trial = 0; trial < 200; trial += 1) {
		const records = generateRecords(rng, randomInt(rng, 0, 20));
		const idMap = new Map<number, EntryId>();
		let minted = 5000;

		for (const original of records) {
			const wire = serializeEntry(original);
			assert.equal("conversationId" in wire, false);
			assert.equal("byTaskId" in wire, false);
			assert.equal(wire.oldId, original.id);
			assert.equal(wire.kind, original.kind);
			assert.deepEqual(wire.data, original.data);

			const draft = toEntryDraft(wire, idMap);
			assert.equal(draft.kind, original.kind);
			assert.deepEqual(draft.data, original.data);

			if (original.head === original.id) {
				assert.equal(draft.head, "self");
			} else if (original.head !== undefined && idMap.has(original.head)) {
				assert.equal(draft.head, idMap.get(original.head));
			} else {
				assert.equal(draft.head, undefined);
			}

			const expectedEdits = (original.edits ?? [])
				.filter((edit) => idMap.has(edit.target))
				.map((edit) =>
					edit.action === "omit"
						? { target: idMap.get(edit.target)!, action: "omit" as const }
						: { target: idMap.get(edit.target)!, action: "replace" as const, messages: edit.messages },
				);
			if (expectedEdits.length === 0) assert.equal(draft.edits, undefined);
			else assert.deepEqual(draft.edits, expectedEdits);

			minted += 1;
			idMap.set(original.id, minted as EntryId);
		}
	}
});

test("property: takeBoundedPage always makes progress and reassembles exact ordered stream", () => {
	const rng = mulberry32(0x9a6e_b007);
	for (let trial = 0; trial < 150; trial += 1) {
		const records = generateRecords(rng, randomInt(rng, 0, 35));
		const maxBytes = randomInt(rng, 1, 1000); // Deliberately smaller than some single entries.
		const collected: number[] = [];
		let remaining = records;
		let after: EntryId | undefined;
		let steps = 0;

		while (remaining.length > 0) {
			steps += 1;
			assert.ok(steps <= records.length + 1, "pagination failed to make progress");
			const page = takeBoundedPage(remaining, maxBytes, after);
			assert.ok(page.entries.length >= 1, "must take at least 1 entry when records remain");
			for (const entry of page.entries) collected.push(entry.oldId);
			after = page.lastId ?? undefined;
			remaining = remaining.slice(page.entries.length);
		}

		assert.deepEqual(
			collected,
			records.map((r) => r.id),
		);
	}
});

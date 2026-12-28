import assert from "node:assert/strict";
import { test } from "node:test";
import type { EntryId } from "@earendil-works/pi-durable";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ForkEntry, IdPair } from "../contract.ts";
import { runFork } from "../fork-orchestrator.ts";

const e = (id: number): ForkEntry => ({ oldId: id as EntryId, kind: "pi.user", data: { id } });

test("runFork copies multiple pages with cumulative idMap and never calls removeSession on success", async () => {
	const removed: string[] = [];
	const logs: { msg: string; details: Record<string, unknown> }[] = [];
	const seenIdMaps: IdPair[][] = [];

	const result = await runFork(
		{
			readFirstPage: async () => ({ cutoff: 2 as EntryId, entries: [e(1)], lastId: 1 as EntryId, done: false }),
			readNextPage: async (cutoff, after) => {
				assert.equal(cutoff, 2);
				assert.equal(after, 1);
				return { cutoff, entries: [e(2)], lastId: 2 as EntryId, done: true };
			},
			createSession: async () => ({ session: "s-new" as SessionId, name: "Chat (1)" }),
			seedPage: async (_session, entries, idMap) => {
				seenIdMaps.push([...idMap]);
				return entries.map((item) => ({ oldId: item.oldId, newId: (item.oldId + 100) as EntryId }));
			},
			removeSession: async (session) => {
				removed.push(session);
			},
			logError: (msg, details) => {
				logs.push({ msg, details });
			},
			invalidCutoffError: () => new Error("bad cutoff"),
		},
		{ session: "s-src" },
	);

	assert.deepEqual(result, { session: "s-new", name: "Chat (1)" });
	assert.deepEqual(seenIdMaps, [[], [{ oldId: 1, newId: 101 }]]);
	assert.deepEqual(removed, []);
	assert.deepEqual(logs, []);
});

test("runFork never creates a session when first page fails or has null cutoff", async () => {
	let created = false;
	const logs: string[] = [];

	await assert.rejects(
		() =>
			runFork(
				{
					readFirstPage: async () => ({ cutoff: null, entries: [], lastId: null, done: true }),
					readNextPage: async () => {
						throw new Error("unreachable");
					},
					createSession: async () => {
						created = true;
						return { session: "s-new" as SessionId, name: "Chat (1)" };
					},
					seedPage: async () => [],
					removeSession: async () => {
						throw new Error("unreachable");
					},
					logError: (msg) => {
						logs.push(msg);
					},
					invalidCutoffError: () => new Error("bad cutoff"),
				},
				{ session: "s-src" },
			),
		/bad cutoff/,
	);

	assert.equal(created, false);
	assert.equal(logs.length, 1);
	assert.match(logs[0]!, /fork failed/);
});

test("runFork removes half-made session when seeding fails on page 2 and logs the error", async () => {
	const removed: string[] = [];
	const logs: { msg: string; details: Record<string, unknown> }[] = [];
	let seedCall = 0;

	await assert.rejects(
		() =>
			runFork(
				{
					readFirstPage: async () => ({
						cutoff: 2 as EntryId,
						entries: [e(1)],
						lastId: 1 as EntryId,
						done: false,
					}),
					readNextPage: async (cutoff) => ({ cutoff, entries: [e(2)], lastId: 2 as EntryId, done: true }),
					createSession: async () => ({ session: "s-partial" as SessionId, name: "Chat (1)" }),
					seedPage: async () => {
						seedCall += 1;
						if (seedCall === 2) throw new Error("disk full on page 2");
						return [{ oldId: 1 as EntryId, newId: 101 as EntryId }];
					},
					removeSession: async (session) => {
						removed.push(session);
					},
					logError: (msg, details) => {
						logs.push({ msg, details });
					},
					invalidCutoffError: () => new Error("bad cutoff"),
				},
				{ session: "s-src" },
			),
		/disk full on page 2/,
	);

	assert.deepEqual(removed, ["s-partial"]);
	assert.equal(logs.length, 1);
	assert.match(logs[0]!.msg, /fork failed/);
	assert.equal(logs[0]!.details.newSession, "s-partial");
});

test("runFork logs cleanup failures instead of swallowing them and still rethrows the primary error", async () => {
	const logs: { msg: string; details: Record<string, unknown> }[] = [];

	await assert.rejects(
		() =>
			runFork(
				{
					readFirstPage: async () => ({ cutoff: 1 as EntryId, entries: [e(1)], lastId: 1 as EntryId, done: true }),
					readNextPage: async () => {
						throw new Error("unreachable");
					},
					createSession: async () => ({ session: "s-orphan" as SessionId, name: "Chat (1)" }),
					seedPage: async () => {
						throw new Error("primary seed error");
					},
					removeSession: async () => {
						throw new Error("cleanup boom");
					},
					logError: (msg, details) => {
						logs.push({ msg, details });
					},
					invalidCutoffError: () => new Error("bad cutoff"),
				},
				{ session: "s-src" },
			),
		/primary seed error/,
	);

	assert.equal(logs.length, 2);
	assert.match(logs[0]!.msg, /cleanup failed/);
	assert.equal(logs[0]!.details.newSession, "s-orphan");
	assert.match(String(logs[0]!.details.cleanupError), /cleanup boom/);
	assert.match(logs[1]!.msg, /fork failed/);
});

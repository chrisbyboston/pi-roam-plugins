// Hermetic E2E test against a real Pi Roam test server with `chrisbyboston.fork-chat` loaded.
// Verifies: authorization, concurrent (1)/(2) naming without duplicates, exact entry cutoff
// (excluding later turns), `head`/`edits` remapping, original session unchanged, and no orphan on failure.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import type { ContextEdit, EntryId } from "@earendil-works/pi-durable";
import {
	BACKGROUND_CONTEXT,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import { ForkService, ForkWorker } from "../contract.ts";

const ANSWER_ACTIONS_DIR = resolve(import.meta.dirname, "..", "..", "answer-actions");
const PLUGIN_DIR = resolve(import.meta.dirname, "..");

function assistantMessage(text: string, timestamp: number) {
	return {
		role: "assistant" as const,
		content: [{ type: "text" as const, text }],
		api: "anthropic-messages" as const,
		provider: "anthropic" as const,
		model: "test",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop" as const,
		timestamp,
	};
}

test("e2e: ForkService handles cutoff, head/edits remap, concurrent forks, missing timestamp, and unauthorized caller", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const server = await testServer({ plugins: [ANSWER_ACTIONS_DIR, PLUGIN_DIR] }, ctx);
	try {
		const { owner, viewer, rootWorkspace, sourceSession } = await server.host.root(async (root) => {
			const things = await root.get(Things, {});
			try {
				const ownerId = (await things.owner({}, root)) as PersonId;
				const pi = await root.get(Workspace, { workspace: "" as never });
				try {
					const rootId = pi.info.value.workspace;
					const viewerId = "00000000-0000-4000-8000-000000000001" as PersonId;
					const made = await makeWorkspace(
						things,
						SessionWorkspace,
						{
							workspace: rootId,
							name: "Fork Target",
							input: {
								shared: true,
								model: null,
								location: null,
								nameFromFirstMessage: false,
							},
							by: { kind: "person", person: ownerId },
						},
						root,
					);
					return {
						owner: ownerId,
						viewer: viewerId,
						rootWorkspace: rootId,
						sourceSession: sessionOf(made.workspace),
					};
				} finally {
					pi.release();
				}
			} finally {
				things.release();
			}
		}, ctx);

		const t1 = 1_700_000_001_000;
		const t2 = 1_700_000_002_000;

		// Seed entries including a self-head marker and an omit edit targeting entry 1.
		const seededPairs = await server.host.root(async (root) => {
			const worker = await root.get(ForkWorker, { session: sourceSession });
			try {
				const res = await worker.seedPage(
					{
						entries: [
							{
								oldId: 1 as EntryId,
								kind: "pi.user",
								model: [
									{ role: "user", content: [{ type: "text", text: "first question" }], timestamp: t1 - 500 },
								],
								data: { note: "u1" },
							},
							{
								oldId: 2 as EntryId,
								kind: "pi.compaction",
								head: 2 as EntryId, // self-compaction marker
								edits: [{ target: 1 as EntryId, action: "omit" }],
								data: { note: "c1" },
							},
							{
								oldId: 3 as EntryId,
								kind: "pi.assistant",
								model: [assistantMessage("first answer", t1)],
								data: { note: "a1" },
							},
							{
								oldId: 4 as EntryId,
								kind: "pi.user",
								model: [
									{ role: "user", content: [{ type: "text", text: "later question" }], timestamp: t2 - 500 },
								],
								data: { note: "u2" },
							},
							{
								oldId: 5 as EntryId,
								kind: "pi.assistant",
								model: [assistantMessage("later answer", t2)],
								data: { note: "a2" },
							},
						],
						idMap: [],
					},
					root,
				);
				return res.added;
			} finally {
				worker.release();
			}
		}, ctx);
		assert.equal(seededPairs.length, 5);

		// 1. Unauthorized caller (no access to source session) is refused.
		const viewerClient = await server.client({ kind: "person", person: viewer, name: "Viewer" }, ctx);
		await viewerClient.root(async (c) => {
			const forkService = await c.get(ForkService, {});
			try {
				await assert.rejects(() => forkService.fork({ session: sourceSession, timestamp: t1 }, c));
			} finally {
				forkService.release();
			}
		}, ctx);

		// 2. Concurrent double-fork as owner produces distinct (1) and (2) names.
		const ownerPrincipal: PiRoamPrincipal = { kind: "person", person: owner, name: "Owner" };
		const ownerClient = await server.client(ownerPrincipal, ctx);
		let forkA!: { session: SessionId; name: string };
		let forkB!: { session: SessionId; name: string };
		await ownerClient.root(async (c) => {
			const forkService = await c.get(ForkService, {});
			try {
				[forkA, forkB] = await Promise.all([
					forkService.fork({ session: sourceSession, timestamp: t1 }, c),
					forkService.fork({ session: sourceSession, timestamp: t1 }, c),
				]);
				assert.deepEqual([forkA.name, forkB.name].sort(), ["Fork Target (1)", "Fork Target (2)"]);
				assert.notEqual(forkA.session, forkB.session);

				// Forking a "(1)" chat yields "(3)" (since (1) and (2) are taken).
				const forkC = await forkService.fork({ session: forkA.session, timestamp: t1 }, c);
				assert.equal(forkC.name, "Fork Target (3)");

				// Non-existent timestamp fails cleanly.
				await assert.rejects(() => forkService.fork({ session: sourceSession, timestamp: 999 }, c));
			} finally {
				forkService.release();
			}
		}, ctx);

		// 3. Multi-point state verification.
		await server.host.root(async (root) => {
			const parentRef = await root.get(Workspace, { workspace: rootWorkspace });
			try {
				const watch = await parentRef.children.watch(root);
				await watch.stop();
				const names = watch.value.rows.map((r) => r.name);
				assert.deepEqual(names.filter((n) => n.startsWith("Fork Target")).sort(), [
					"Fork Target",
					"Fork Target (1)",
					"Fork Target (2)",
					"Fork Target (3)",
				]);
			} finally {
				parentRef.release();
			}

			// Forked session contains ONLY entries up to t1 (u1, c1, a1), with head/edits remapped to its own IDs.
			const forkedWorker = await root.get(ForkWorker, { session: forkA.session });
			try {
				const page = await forkedWorker.readPage({ limit: 50 }, root);
				assert.deepEqual(
					page.entries.map((e) => (e.data as { note: string }).note),
					["u1", "c1", "a1"],
				);
				const [u1, c1] = page.entries;
				assert.equal(c1!.head, c1!.oldId, "self-head marker must point to the forked entry's own ID");
				assert.deepEqual(c1!.edits as readonly ContextEdit[], [{ target: u1!.oldId, action: "omit" }]);
			} finally {
				forkedWorker.release();
			}

			// Original session is untouched (still has all 5 entries).
			const srcWorker = await root.get(ForkWorker, { session: sourceSession });
			try {
				const page = await srcWorker.readPage({ limit: 50 }, root);
				assert.deepEqual(
					page.entries.map((e) => (e.data as { note: string }).note),
					["u1", "c1", "a1", "u2", "a2"],
				);
			} finally {
				srcWorker.release();
			}
		}, ctx);

		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(ctx);
	}
});

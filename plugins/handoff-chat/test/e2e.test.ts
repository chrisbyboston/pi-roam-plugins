// Hermetic server E2E test against a real Pi Roam testServer + TEST_MODEL_PROVIDER (`faux-1`).
// Verifies:
// - Active context up to cutoff omits thinking blocks and excludes later turns.
// - Helper conversation runs summarization using the new session's configured model.
// - Fresh session gets a native `pi.reset` handoff marker named `<base> (handoff 1)`.
// - Original session is untouched, unauthorized callers are refused, and bad timestamps leave no orphans.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import type { EntryId } from "@earendil-works/pi-durable";
import {
	BACKGROUND_CONTEXT,
	type PersonId,
	type SessionId,
	sessionOf,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { TEST_MODEL_PROVIDER, testModelProvider, testServer } from "@earendil-works/pi-roam/v1/testing";
import { ForkWorker } from "../../fork-chat/contract.ts";
import { HandoffService, HandoffWorker } from "../contract.ts";

const ANSWER_ACTIONS_DIR = resolve(import.meta.dirname, "..", "..", "answer-actions");
const FORK_CHAT_DIR = resolve(import.meta.dirname, "..", "..", "fork-chat");
const HANDOFF_CHAT_DIR = resolve(import.meta.dirname, "..");

const SCRIPTED_SUMMARY = "## Goal\nFinish auth migration.\n\n## Next Steps\n1. Update login callback.";

function assistantMessage(text: string, timestamp: number, thinking?: string) {
	return {
		role: "assistant" as const,
		content: [
			...(thinking === undefined ? [] : [{ type: "thinking" as const, thinking }]),
			{ type: "text" as const, text },
		],
		api: "faux",
		provider: "faux",
		model: "faux-1",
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

test("e2e: HandoffService summarizes active context up to target answer into a fresh session with pi.reset", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const server = await testServer(
		{ plugins: [TEST_MODEL_PROVIDER, ANSWER_ACTIONS_DIR, FORK_CHAT_DIR, HANDOFF_CHAT_DIR] },
		ctx,
	);
	try {
		const { owner, rootWorkspace } = await server.host.root(async (root) => {
			const things = await root.get(Things, {});
			try {
				const ownerId = (await things.owner({}, root)) as PersonId;
				const pi = await root.get(Workspace, { workspace: "" as never });
				try {
					return { owner: ownerId, rootWorkspace: pi.info.value.workspace };
				} finally {
					pi.release();
				}
			} finally {
				things.release();
			}
		}, ctx);

		const providerId = await testModelProvider(
			server,
			{ workspace: rootWorkspace, by: { kind: "person", person: owner }, script: [SCRIPTED_SUMMARY, SCRIPTED_SUMMARY] },
			ctx,
		);

		const viewer = "00000000-0000-4000-8000-000000000002" as PersonId;
		const sourceSession = await server.host.root(async (root) => {
			const things = await root.get(Things, {});
			try {
				const made = await makeWorkspace(
					things,
					SessionWorkspace,
					{
						workspace: rootWorkspace,
						name: "Handoff Source",
						input: {
							shared: true,
							model: { provider: providerId, model: "faux-1" as ModelId, thinking: "off" },
							location: null,
							nameFromFirstMessage: false,
						},
						by: { kind: "person", person: owner },
					},
					root,
				);
				return sessionOf(made.workspace);
			} finally {
				things.release();
			}
		}, ctx);

		const t1 = 1_700_000_100_000;
		const t2 = 1_700_000_200_000;

		// Seed source entries via ForkWorker: includes hidden thinking block and a later turn AFTER t1.
		await server.host.root(async (root) => {
			const worker = await root.get(ForkWorker, { session: sourceSession });
			try {
				await worker.seedPage(
					{
						entries: [
							{
								oldId: 1 as EntryId,
								kind: "pi.user",
								model: [{ role: "user", content: [{ type: "text", text: "We need to migrate auth" }], timestamp: t1 - 500 }],
								data: { note: "u1" },
							},
							{
								oldId: 2 as EntryId,
								kind: "pi.assistant",
								model: [assistantMessage("First step is OAuth callback", t1, "SECRET_THOUGHT_DO_NOT_LEAK")],
								data: { note: "a1" },
							},
							{
								oldId: 3 as EntryId,
								kind: "pi.user",
								model: [{ role: "user", content: [{ type: "text", text: "UNRELATED_LATER_TURN" }], timestamp: t2 - 500 }],
								data: { note: "u2" },
							},
							{
								oldId: 4 as EntryId,
								kind: "pi.assistant",
								model: [assistantMessage("UNRELATED_LATER_ANSWER", t2)],
								data: { note: "a2" },
							},
						],
						idMap: [],
					},
					root,
				);
			} finally {
				worker.release();
			}
		}, ctx);

		// Verify readContextUpTo omits thinking blocks and excludes t2.
		await server.host.root(async (root) => {
			const worker = await root.get(HandoffWorker, { session: sourceSession });
			try {
				const res = await worker.readContextUpTo({ timestamp: t1 }, root);
				assert.ok(res.cutoff !== null);
				assert.ok(res.transcriptText.includes("We need to migrate auth"));
				assert.ok(res.transcriptText.includes("First step is OAuth callback"));
				assert.equal(res.transcriptText.includes("SECRET_THOUGHT_DO_NOT_LEAK"), false);
				assert.equal(res.transcriptText.includes("UNRELATED_LATER_TURN"), false);
			} finally {
				worker.release();
			}
		}, ctx);

		// Unauthorized caller is refused.
		const viewerClient = await server.client({ kind: "person", person: viewer }, ctx);
		await viewerClient.root(async (c) => {
			const service = await c.get(HandoffService, {});
			try {
				await assert.rejects(() => service.handoff({ session: sourceSession, timestamp: t1 }, c));
			} finally {
				service.release();
			}
		}, ctx);

		// Owner runs handoff with an intent line, and invalid timestamp leaves no orphan.
		const ownerClient = await server.client({ kind: "person", person: owner }, ctx);
		let handoffSession!: { session: SessionId; name: string };
		await ownerClient.root(async (c) => {
			const service = await c.get(HandoffService, {});
			try {
				handoffSession = await service.handoff(
					{ session: sourceSession, timestamp: t1, instructions: "Focus on auth migration" },
					c,
				);
				assert.equal(handoffSession.name, "Handoff Source (handoff 1)");
				assert.notEqual(handoffSession.session, sourceSession);

				await assert.rejects(() => service.handoff({ session: sourceSession, timestamp: 999 }, c));
			} finally {
				service.release();
			}
		}, ctx);

		// Multi-point state verification.
		await server.host.root(async (root) => {
			// 1. Parent workspace contains original + (handoff 1), no orphan.
			const parentRef = await root.get(Workspace, { workspace: rootWorkspace });
			try {
				const watch = await parentRef.children.watch(root);
				await watch.stop();
				const names = watch.value.rows.map((r) => r.name);
				assert.deepEqual(
					names.filter((n) => n.startsWith("Handoff Source")).sort(),
					["Handoff Source", "Handoff Source (handoff 1)"],
				);
			} finally {
				parentRef.release();
			}

			// 2. Fresh session main conversation has the native `pi.reset` marker holding the summary.
			const targetFork = await root.get(ForkWorker, { session: handoffSession.session });
			try {
				const page = await targetFork.readPage({ limit: 50 }, root);
				assert.equal(page.entries.length, 1);
				assert.equal(page.entries[0]!.kind, "pi.reset");
				const modelMsg = (page.entries[0]!.model as readonly { role: string; content: string | readonly { type: string; text: string }[] }[])[0]!;
				assert.equal(modelMsg.role, "user");
				const text = typeof modelMsg.content === "string" ? modelMsg.content : modelMsg.content[0]!.text;
				assert.equal(text, SCRIPTED_SUMMARY);
			} finally {
				targetFork.release();
			}

			// 3. Original session is completely untouched (still has all 4 entries).
			const srcFork = await root.get(ForkWorker, { session: sourceSession });
			try {
				const page = await srcFork.readPage({ limit: 50 }, root);
				assert.deepEqual(
					page.entries.map((e) => (e.data as { note: string }).note),
					["u1", "a1", "u2", "a2"],
				);
			} finally {
				srcFork.release();
			}
		}, ctx);

		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(ctx);
	}
});

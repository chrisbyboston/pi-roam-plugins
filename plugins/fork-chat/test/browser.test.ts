// Real headless Chromium UI test using Pi Roam's `openPage` helper.
// Proves:
// 1. `answer-actions` + `fork-chat` + a second plugin registering on `AnswerActions` all load with ZERO conflicts.
// 2. Both action buttons render side-by-side beside Copy under a finished answer.
// 3. Actually clicking `[data-fork-chat]` in Chromium creates `<Original> (1)`, navigates to it,
//    copies entries up to the clicked answer (excluding later turns), and leaves the original unchanged.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { EntryId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT, type PersonId, sessionOf, Workspace } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import { ForkWorker } from "../contract.ts";

const ANSWER_ACTIONS_DIR = resolve(import.meta.dirname, "..", "..", "answer-actions");
const FORK_CHAT_DIR = resolve(import.meta.dirname, "..");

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

test("browser e2e: two AnswerActions plugins coexist and clicking Fork in Chromium creates and opens (1)", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const tempRoot = await mkdtemp(join(tmpdir(), "pi-roam-second-action-"));
	const secondDir = join(tempRoot, "second-action");
	const { mkdir } = await import("node:fs/promises");
	await mkdir(secondDir, { recursive: true });
	await writeFile(
		join(secondDir, "plugin.json"),
		JSON.stringify({
			name: "chrisbyboston.test-second-action",
			version: "0.1.0",
			title: "Test Second Action",
			description: "Registers a second button on AnswerActions to prove multiple plugins coexist.",
			requires: ["chrisbyboston.answer-actions"],
		}),
	);
	await writeFile(
		join(secondDir, "web.tsx"),
		`import { defineFacet } from "@earendil-works/pi-roam/v1";
import { answerAction } from ${JSON.stringify(join(ANSWER_ACTIONS_DIR, "contract.web.ts"))};

export default defineFacet((_host, self) => {
	answerAction(self, {
		id: "chrisbyboston.test-second-action.button",
		order: 20,
		component: () => (
			<button type="button" data-test-second-action="" aria-label="Second test action">
				2nd
			</button>
		),
	});
});
`,
	);

	let opened: Awaited<ReturnType<typeof openPage>> | undefined;
	try {
		opened = await openPage(
			{
				plugins: [ANSWER_ACTIONS_DIR, FORK_CHAT_DIR, secondDir],
				as: async (server, c) =>
					server.host.root(async (root) => {
						const things = await root.get(Things, {});
						try {
							const owner = (await things.owner({}, root)) as PersonId;
							return { kind: "person", person: owner, name: "Owner" };
						} finally {
							things.release();
						}
					}, c),
				viewport: { width: 1280, height: 800, phone: false },
			},
			ctx,
		);

		const ownerId = opened.as.person;
		const { rootWorkspace, sourceSession } = await opened.server.host.root(async (root) => {
			const things = await root.get(Things, {});
			try {
				const pi = await root.get(Workspace, { workspace: "" as never });
				try {
					const rootId = pi.info.value.workspace;
					const made = await makeWorkspace(
						things,
						SessionWorkspace,
						{
							workspace: rootId,
							name: "Browser Fork",
							input: { shared: true, model: null, location: null, nameFromFirstMessage: false },
							by: { kind: "person", person: ownerId },
						},
						root,
					);
					return { rootWorkspace: rootId, sourceSession: sessionOf(made.workspace) };
				} finally {
					pi.release();
				}
			} finally {
				things.release();
			}
		}, ctx);

		const t1 = 1_700_000_010_000;
		const t2 = 1_700_000_020_000;

		await opened.server.host.root(async (root) => {
			const worker = await root.get(ForkWorker, { session: sourceSession });
			try {
				await worker.seedPage(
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
								kind: "pi.assistant",
								model: [assistantMessage("first answer marker", t1)],
								data: { note: "a1" },
							},
							{
								oldId: 3 as EntryId,
								kind: "pi.user",
								model: [
									{ role: "user", content: [{ type: "text", text: "second question" }], timestamp: t2 - 500 },
								],
								data: { note: "u2" },
							},
							{
								oldId: 4 as EntryId,
								kind: "pi.assistant",
								model: [assistantMessage("second answer marker", t2)],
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

		// Open the session in the Coding app.
		await opened.open(`/w/${rootWorkspace}/${sourceSession}?app=pi.coding.app`);

		// Both Fork and the second plugin's button render beside Copy with zero conflicts.
		await opened.browser.wait(`document.querySelectorAll("[data-fork-chat]").length === 2`);
		await opened.browser.wait(`document.querySelectorAll("[data-test-second-action]").length === 2`);

		// Click the FIRST answer's Fork button (should exclude the second turn!).
		await opened.browser.click(`[data-fork-chat]`);

		// Wait until Chromium navigates to a different session ID.
		await opened.browser.wait(
			`!location.pathname.includes(${JSON.stringify(sourceSession)}) && location.pathname.includes("/w/")`,
		);

		const history = await opened.browser.history();
		const currentUrl = new URL(history.urls[history.index]!);
		const parts = currentUrl.pathname.split("/").filter(Boolean);
		const forkedSession = parts.at(-1)!;
		assert.notEqual(forkedSession, sourceSession);

		// Verify workspace name and exact entries in the database.
		await opened.server.host.root(async (root) => {
			const parentRef = await root.get(Workspace, { workspace: rootWorkspace });
			try {
				const watch = await parentRef.children.watch(root);
				await watch.stop();
				const names = watch.value.rows.map((r) => r.name);
				assert.ok(names.includes("Browser Fork (1)"), `expected Browser Fork (1) in ${names}`);
			} finally {
				parentRef.release();
			}

			const forkedWorker = await root.get(ForkWorker, { session: forkedSession as never });
			try {
				const page = await forkedWorker.readPage({ limit: 50 }, root);
				assert.deepEqual(
					page.entries.map((e) => (e.data as { note: string }).note),
					["u1", "a1"],
				);
			} finally {
				forkedWorker.release();
			}

			const srcWorker = await root.get(ForkWorker, { session: sourceSession });
			try {
				const page = await srcWorker.readPage({ limit: 50 }, root);
				assert.deepEqual(
					page.entries.map((e) => (e.data as { note: string }).note),
					["u1", "a1", "u2", "a2"],
				);
			} finally {
				srcWorker.release();
			}
		}, ctx);

		assert.deepEqual(opened.server.errors, []);
		assert.deepEqual(opened.server.pageErrors, []);
	} finally {
		await opened?.close(ctx);
		await rm(tempRoot, { recursive: true, force: true });
	}
});

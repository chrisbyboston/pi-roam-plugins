// Real headless Chromium UI E2E test using Pi Roam's `openPage` + `TEST_MODEL_PROVIDER`.
// Proves:
// 1. `answer-actions`, `fork-chat`, and `handoff-chat` all coexist with ZERO `AnswerFoot` conflicts.
// 2. Clicking Handoff opens the popover, lets the user enter a focus line, submits, creates
//    `<Original> (handoff 1)`, navigates to it, and displays the native "Context handed off" marker.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import type { EntryId } from "@earendil-works/pi-durable";
import {
	BACKGROUND_CONTEXT,
	type PersonId,
	sessionOf,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { openPage, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";
import { ForkWorker } from "../../fork-chat/contract.ts";

const ANSWER_ACTIONS_DIR = resolve(import.meta.dirname, "..", "..", "answer-actions");
const FORK_CHAT_DIR = resolve(import.meta.dirname, "..", "..", "fork-chat");
const HANDOFF_CHAT_DIR = resolve(import.meta.dirname, "..");

const SCRIPTED_SUMMARY = "## Goal\nBrowser handoff complete.\n\n## Next Steps\n1. Ship it.";

function assistantMessage(text: string, timestamp: number) {
	return {
		role: "assistant" as const,
		content: [{ type: "text" as const, text }],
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

test("browser e2e: Fork and Handoff coexist beside Copy; submitting Handoff popover opens fresh handoff session", async () => {
	const ctx = BACKGROUND_CONTEXT;
	let opened: Awaited<ReturnType<typeof openPage>> | undefined;
	try {
		opened = await openPage(
			{
				plugins: [TEST_MODEL_PROVIDER, ANSWER_ACTIONS_DIR, FORK_CHAT_DIR, HANDOFF_CHAT_DIR],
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
		const rootWorkspace = await opened.server.host.root(async (root) => {
			const pi = await root.get(Workspace, { workspace: "" as never });
			try {
				return pi.info.value.workspace;
			} finally {
				pi.release();
			}
		}, ctx);

		const providerId = await testModelProvider(
			opened.server,
			{ workspace: rootWorkspace, by: { kind: "person", person: ownerId }, script: [SCRIPTED_SUMMARY] },
			ctx,
		);

		const sourceSession = await opened.server.host.root(async (root) => {
			const things = await root.get(Things, {});
			try {
				const made = await makeWorkspace(
					things,
					SessionWorkspace,
					{
						workspace: rootWorkspace,
						name: "Handoff UI",
						input: {
							shared: true,
							model: { provider: providerId, model: "faux-1" as ModelId, thinking: "off" },
							location: null,
							nameFromFirstMessage: false,
						},
						by: { kind: "person", person: ownerId },
					},
					root,
				);
				return sessionOf(made.workspace);
			} finally {
				things.release();
			}
		}, ctx);

		const t1 = 1_700_000_300_000;
		const t2 = 1_700_000_400_000;

		await opened.server.host.root(async (root) => {
			const worker = await root.get(ForkWorker, { session: sourceSession });
			try {
				await worker.seedPage(
					{
						entries: [
							{
								oldId: 1 as EntryId,
								kind: "pi.user",
								model: [{ role: "user", content: [{ type: "text", text: "Start auth plan" }], timestamp: t1 - 500 }],
								data: { note: "u1" },
							},
							{
								oldId: 2 as EntryId,
								kind: "pi.assistant",
								model: [assistantMessage("Auth plan ready", t1)],
								data: { note: "a1" },
							},
							{
								oldId: 3 as EntryId,
								kind: "pi.user",
								model: [{ role: "user", content: [{ type: "text", text: "Later unrelated question" }], timestamp: t2 - 500 }],
								data: { note: "u2" },
							},
							{
								oldId: 4 as EntryId,
								kind: "pi.assistant",
								model: [assistantMessage("Later unrelated answer", t2)],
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

		await opened.open(`/w/${rootWorkspace}/${sourceSession}?app=pi.coding.app`);

		// Both Fork and Handoff buttons render beside Copy under both finished answers.
		await opened.browser.wait(`document.querySelectorAll("[data-fork-chat]").length === 2`);
		await opened.browser.wait(`document.querySelectorAll("[data-handoff-chat]").length === 2`);

		// Open the Handoff popover on the first answer, verify textarea + opaque popup, enter an intent, and submit.
		await opened.browser.click(`[data-handoff-chat]`);
		await opened.browser.wait(`document.querySelector("[data-handoff-popover]") !== null`);
		const popoverCheck = await opened.browser.evaluate<{ tag: string; bg: string }>(`(() => {
			const input = document.querySelector("[data-handoff-intent]");
			const popup = document.querySelector("[data-handoff-popover]");
			return {
				tag: input ? input.tagName : "",
				bg: popup ? getComputedStyle(popup).backgroundColor : "",
			};
		})()`);
		assert.equal(popoverCheck.tag, "TEXTAREA");
		assert.notEqual(popoverCheck.bg, "rgba(0, 0, 0, 0)");
		assert.notEqual(popoverCheck.bg, "transparent");
		await opened.browser.type(`[data-handoff-intent]`, "Focus on auth migration");
		await opened.browser.click(`[data-handoff-submit]`);

		// Wait for Chromium to navigate to the fresh session URL.
		await opened.browser.wait(
			`!location.pathname.includes(${JSON.stringify(sourceSession)}) && location.pathname.includes("/w/")`,
		);

		const history = await opened.browser.history();
		const currentUrl = new URL(history.urls[history.index]!);
		const parts = currentUrl.pathname.split("/").filter(Boolean);
		const newSession = parts.at(-1)!;
		assert.notEqual(newSession, sourceSession);

		// Verify native "Context handed off" marker renders in the UI.
		await opened.browser.wait(`document.body.innerText.includes("Context handed off")`);

		// Verify DB state: exact name and single pi.reset entry holding summary.
		await opened.server.host.root(async (root) => {
			const parentRef = await root.get(Workspace, { workspace: rootWorkspace });
			try {
				const watch = await parentRef.children.watch(root);
				await watch.stop();
				const names = watch.value.rows.map((r) => r.name);
				assert.ok(names.includes("Handoff UI (handoff 1)"), `expected Handoff UI (handoff 1) in ${names}`);
			} finally {
				parentRef.release();
			}

			const targetFork = await root.get(ForkWorker, { session: newSession as never });
			try {
				const page = await targetFork.readPage({ limit: 50 }, root);
				assert.equal(page.entries.length, 1);
				assert.equal(page.entries[0]!.kind, "pi.reset");
			} finally {
				targetFork.release();
			}
		}, ctx);

		assert.deepEqual(opened.server.errors, []);
		assert.deepEqual(opened.server.pageErrors, []);
	} finally {
		await opened?.close(ctx);
	}
});

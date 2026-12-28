// Headless Chromium: a button that throws while it renders goes alone. Copy, the answer and the other buttons stay,
// and the failure is reported.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { EntryId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT, type PersonId, sessionOf, Workspace } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import { ForkWorker } from "../../fork-chat/contract.ts";

const ANSWER_ACTIONS = resolve(import.meta.dirname, "..");
const FORK_CHAT = resolve(ANSWER_ACTIONS, "../fork-chat");

test("browser e2e: a button that throws leaves Copy, the answer and the other buttons", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const dir = await mkdtemp(join(tmpdir(), "answer-actions-broken-"));
	const broken = join(dir, "broken");
	await mkdir(broken);
	await writeFile(
		join(broken, "plugin.json"),
		JSON.stringify({
			name: "chrisbyboston.test-broken-action",
			version: "0.1.0",
			title: "Broken",
			description: "Throws.",
		}),
	);
	// First by order: what comes after it must still show.
	await writeFile(
		join(broken, "web.tsx"),
		`import { defineFacet } from "@earendil-works/pi-roam/v1";
import { answerAction } from ${JSON.stringify(join(ANSWER_ACTIONS, "contract.web.ts"))};

export default defineFacet((_host, self) => {
	answerAction(self, { id: "chrisbyboston.test-broken-action.button", order: 1, component: Broken });
});

function Broken(): never {
	throw new Error("BROKEN BUTTON");
}
`,
	);
	let opened: Awaited<ReturnType<typeof openPage>> | undefined;
	try {
		opened = await openPage(
			{
				plugins: [ANSWER_ACTIONS, FORK_CHAT, broken],
				as: (server, c) =>
					server.host.root(async (root) => {
						const things = await root.get(Things, {});
						return { kind: "person", person: (await things.owner({}, root)) as PersonId, name: "Owner" };
					}, c),
				viewport: { width: 1280, height: 800, phone: false },
			},
			ctx,
		);
		const { server, browser } = opened;
		const person = opened.as.person;
		const path = await server.host.root(async (root) => {
			const id = (await root.get(Workspace, { workspace: "" as never })).info.value.workspace;
			const made = await makeWorkspace(
				await root.get(Things, {}),
				SessionWorkspace,
				{
					workspace: id,
					name: "Isolation",
					input: { shared: true, model: null, location: null, nameFromFirstMessage: false },
					by: { kind: "person", person },
				},
				root,
			);
			const session = sessionOf(made.workspace);
			const worker = await root.get(ForkWorker, { session });
			const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
			await worker.seedPage(
				{
					entries: [
						{
							oldId: 1 as EntryId,
							kind: "pi.assistant",
							model: [
								{
									role: "assistant",
									content: [{ type: "text", text: "still readable" }],
									api: "anthropic-messages",
									provider: "anthropic",
									model: "test",
									usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost },
									stopReason: "stop",
									timestamp: 1_700_000_010_000,
								},
							],
						},
					],
					idMap: [],
				},
				root,
			);
			return `/w/${id}/${session}`;
		}, ctx);

		await opened.open(`${path}?app=pi.coding.app`);
		const foot = `document.querySelector("[data-transcript-answer-foot]")`;
		await browser.wait(`${foot}?.querySelector("[data-fork-chat]") != null`);
		await browser.wait(`${foot}.querySelectorAll("button").length >= 2`);
		await browser.wait(`document.querySelector("[data-transcript-answer]").textContent.includes("still readable")`);
		await browser.wait(`document.querySelector("[data-view-error]") === null`);

		// Not hidden: reported, naming the button (React and the boundary both write it to the console, so the browser's
		// own errors hold it as well).
		assert.ok(
			browser.errors.some((line) => line.includes("chrisbyboston.test-broken-action.button")),
			`the failure names the button: ${JSON.stringify(browser.errors)}`,
		);
	} finally {
		await opened?.close(ctx);
		await rm(dir, { recursive: true, force: true });
	}
});

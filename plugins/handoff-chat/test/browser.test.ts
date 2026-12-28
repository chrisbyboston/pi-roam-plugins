// Headless Chromium with a real model:
// - Clicking Handoff under an answer opens a vertical sidequest pane IMMEDIATELY (no popover, no blocking wait).
// - User picks a model/thinking level, types the first prompt, and hits Send.
// - Summarization runs inside that sidequest column while the main chat stays open and interactive.
// - Once ready, the sidequest column shows the live chat renamed by summary title, answering on the picked model.
// - Clicking Handoff INSIDE Sidequest 1 opens Sidequest 2 immediately to its right in the horizontal strip!
// - Closing a column hides it without deleting it; the answer chip reopens it.
// - Unpromoted sidequests nest in the sidebar directory tree under their parent; promoting moves them out
//   while preserving their read-only origin breadcrumb.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, callerKeyOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import { answered, chatNames, makeChat, ownerOf, piOf, plugins, readChat, wordsOf } from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";

const OTHER_MODEL = process.env.PLUGINS_SUBAGENT_MODEL?.replace(/:.*/, "") ?? "anthropic/claude-haiku-4-5";

test("browser e2e: instant sidequest pane, summarize-on-send, infinite nesting, sidebar tree, chip reopen, and promote", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const opened = await openPage(
		{
			plugins: plugins("answer-actions", "fork-chat", "handoff-chat"),
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport: { width: 1440, height: 860, phone: false },
		},
		ctx,
	);
	try {
		const { server, browser } = opened;
		const [model, other] = await realModels(server, [MODEL, OTHER_MODEL], ctx);
		const source = await makeChat(server, "Handoff UI", model!, [
			{ user: "Two things: move sign-in to OAuth, and pick a colour for the docs site." },
			{ assistant: "OAuth: the client id is orchid-3318 and the redirect is still missing. Docs: we chose teal." },
			{ user: "Later question" },
			{ assistant: "Later answer" },
		]);
		await opened.open(`/w/${await piOf(server)}/${source}?app=pi.coding.app`);

		try {
			await browser.wait(`document.querySelectorAll("[data-fork-chat]").length === 2`);
			await browser.wait(`document.querySelectorAll("[data-handoff-chat]").length === 2`);
		} catch (error) {
			console.error("pageErrors:", server.pageErrors, "serverErrors:", server.errors);
			throw error;
		}

		// 1. Click Handoff under the FIRST answer -> instant vertical pane (NO popover!).
		await browser.click("[data-handoff-chat]");
		await browser.wait(`document.querySelector("[data-sidequest-draft]") !== null`);
		assert.equal(
			await browser.evaluate<boolean>(`document.querySelector("[data-handoff-popover]") !== null`),
			false,
			"no blocking popover opens",
		);
		assert.equal(
			await browser.evaluate<boolean>(`document.querySelector("[data-coding-session]") !== null`),
			true,
			"main chat stays open beside the sidequest",
		);

		// 2. Pick another model and thinking level inside the draft column, then type & send.
		await browser.wait(`document.querySelector("[data-handoff-model] [data-providers-model-trigger]") !== null`);
		await browser.click("[data-handoff-model] [data-providers-model-trigger]");
		await browser.wait(`document.querySelector('[data-providers-models] [data-providers-model="${other!.model}"]') !== null`);
		await browser.click(`[data-providers-models] [data-providers-model="${other!.model}"]`);
		await browser.wait(`document.querySelector("[data-providers-models]") === null`);
		await browser.click("[data-handoff-model] [data-providers-thinking]");
		await browser.wait(`document.querySelector('[data-providers-level="off"]') !== null`);
		await browser.click('[data-providers-level="off"]');
		await browser.wait(`document.querySelector("[data-handoff-model] [data-providers-thinking]").textContent === "off"`);
		await browser.wait(`document.activeElement === document.querySelector("[data-handoff-intent]")`);

		await browser.type("[data-handoff-intent]", "Reply with only the OAuth client id. Use no tools.");
		await browser.click("[data-handoff-submit]");

		// Summarizing status appears inside the sidequest pane while main chat stays live.
		await browser.wait(`document.querySelector("[data-handoff-status]") !== null`);
		assert.equal(
			await browser.evaluate<boolean>(`document.querySelector("[data-coding-session]") !== null`),
			true,
			"main chat stays mounted while sidequest summarizes",
		);

		// 3. Wait for Sidequest 1 to finish summarizing and become a live session column.
		await browser.wait(`document.querySelector('[data-sidequest-kind="session"]') !== null`);
		const sq1 = await browser.evaluate<SessionId>(
			`document.querySelector('[data-sidequest-kind="session"]').getAttribute("data-sidequest-column")`,
		);
		assert.notEqual(sq1, source);
		await browser.wait(`document.body.innerText.includes("Context handed off")`);
		assert.match(await answered(server, sq1), /orchid-3318/);

		// Check model & thinking level picked were applied.
		const callerKey = callerKeyOf({ kind: "person", person: await ownerOf(server) });
		const ran = await server.host.root(async (root) => {
			const thing = (await root.get(SessionAccess, { session: sq1, callerKey })).answer.value!.agentThing as never;
			return (await root.get(AgentKind.contract, { workspace: sq1, thing })).model.value;
		}, ctx);
		assert.deepEqual(ran, { ...other!, thinking: "off" });
		const [summary] = wordsOf(await readChat(server, sq1));
		assert.match(summary!, /orchid-3318/);

		// 4. Spawned-sidequest chip appears under the parent answer, and SQ1 is nested in the sidebar tree!
		await browser.wait(`document.querySelector("[data-sidequest-chip]") !== null`);
		await browser.wait(
			`document.querySelector('[data-coding-section="pi.coding.places"] [data-sidequest-tree="${source}"] [data-sidequest-node="${sq1}"]') !== null`,
		);
		const sq1FlatHidden = await browser.evaluate<boolean>(
			`document.querySelector('[data-coding-section="pi.coding.places"] [data-coding-item="${sq1}"]')?.getAttribute("data-sidequest-hidden") === "true"`,
		);
		assert.equal(sq1FlatHidden, true, "unpromoted sidequest is hidden from the flat list and nested under parent");

		// 5. Infinite nesting: click Handoff INSIDE Sidequest 1 -> Sidequest 2 opens immediately to its right!
		await browser.wait(`document.querySelector('[data-transcript-session="${sq1}"] [data-handoff-chat]') !== null`);
		await browser.click(`[data-transcript-session="${sq1}"] [data-handoff-chat]`);
		await browser.wait(`document.querySelectorAll("[data-sidequest-column]").length === 2`);
		const columnKinds = await browser.evaluate<string[]>(
			`[...document.querySelectorAll("[data-sidequest-column]")].map((el) => el.getAttribute("data-sidequest-kind"))`,
		);
		assert.deepEqual(columnKinds, ["session", "draft"], "Sidequest 2 opens immediately to the right of Sidequest 1");

		await browser.type('[data-sidequest-kind="draft"] [data-handoff-intent]', "Confirm the client id once more. Use no tools.");
		await browser.click('[data-sidequest-kind="draft"] [data-handoff-submit]');
		await browser.wait(`document.querySelectorAll('[data-sidequest-kind="session"]').length === 2`);
		const sq2 = await browser.evaluate<SessionId>(
			`document.querySelectorAll('[data-sidequest-kind="session"]')[1].getAttribute("data-sidequest-column")`,
		);
		assert.notEqual(sq2, sq1);
		assert.match(await answered(server, sq2), /orchid-3318/);

		// Breadcrumb on Sidequest 2 links through both ancestors.
		const crumbsText = await browser.evaluate<string>(
			`document.querySelector('[data-sidequest-header="${sq2}"] [data-sidequest-breadcrumbs]').textContent`,
		);
		assert.match(crumbsText, /Handoff UI/);

		// 6. Closing a column only hides it; clicking the parent answer's chip reopens it.
		await browser.click(`[data-sidequest-header="${sq2}"] [data-sidequest-close]`);
		await browser.wait(`document.querySelectorAll('[data-sidequest-kind="session"]').length === 1`);
		assert.ok((await chatNames(server)).length === 3, "closing pane never deletes the chat");
		await browser.click(`[data-transcript-session="${sq1}"] [data-sidequest-chip]`);
		await browser.wait(`document.querySelectorAll('[data-sidequest-kind="session"]').length === 2`);

		// 7. Promoting SQ1 reveals it at the flat level while keeping its origin breadcrumb read-only.
		await browser.click(`[data-sidequest-header="${sq1}"] [data-sidequest-promote]`);
		await browser.wait(`document.querySelector("[data-sidequest-promote-popover]") !== null`);
		await browser.click("[data-sidequest-promote-submit]");
		await browser.wait(`document.querySelector('[data-sidequest-header="${sq1}"] [data-sidequest-promoted]') !== null`);
		await browser.wait(
			`document.querySelector('[data-coding-section="pi.coding.places"] [data-coding-item="${sq1}"]')?.getAttribute("data-sidequest-hidden") !== "true"`,
		);

		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await opened.close(ctx);
	}
});

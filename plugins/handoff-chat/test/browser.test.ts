// Headless Chromium with a real model: Handoff beside Fork and Copy, its popover, the wait shown while the model writes,
// and the new chat opened on its summary, which follows the focus typed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, type SessionId } from "@earendil-works/pi-roam/v1";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import { chatNames, makeChat, ownerOf, piOf, plugins, readChat, wordsOf } from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";

test("browser e2e: Handoff asks for a focus, shows it is working, and opens the new chat on its summary", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const opened = await openPage(
		{
			plugins: plugins("answer-actions", "fork-chat", "handoff-chat"),
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport: { width: 1280, height: 800, phone: false },
		},
		ctx,
	);
	try {
		const { server, browser } = opened;
		const [model] = await realModels(server, [MODEL], ctx);
		const source = await makeChat(server, "Handoff UI", model!, [
			{ user: "Two things: move sign-in to OAuth, and pick a colour for the docs site." },
			{ assistant: "OAuth: the client id is orchid-3318 and the redirect is still missing. Docs: we chose teal." },
			{ user: "Later question" },
			{ assistant: "Later answer" },
		]);
		await opened.open(`/w/${await piOf(server)}/${source}?app=pi.coding.app`);

		// Both buttons under both answers.
		await browser.wait(`document.querySelectorAll("[data-fork-chat]").length === 2`);
		await browser.wait(`document.querySelectorAll("[data-handoff-chat]").length === 2`);

		await browser.click("[data-handoff-chat]");
		await browser.wait(`document.querySelector("[data-handoff-popover]") !== null`);
		const popover = await browser.evaluate<{ tag: string; background: string }>(`({
			tag: document.querySelector("[data-handoff-intent]").tagName,
			background: getComputedStyle(document.querySelector("[data-handoff-popover]")).backgroundColor,
		})`);
		assert.equal(popover.tag, "TEXTAREA");
		assert.ok(!["rgba(0, 0, 0, 0)", "transparent"].includes(popover.background), "the chat doesn't show through");
		await browser.type("[data-handoff-intent]", "Finish the OAuth sign-in");
		await browser.click("[data-handoff-submit]");
		await browser.wait(`document.querySelector("[data-handoff-status]") !== null`);

		await browser.wait(
			`!location.pathname.includes(${JSON.stringify(source)}) || document.querySelector("[data-handoff-popover] [role=alert]") !== null`,
		);
		const { index, urls } = await browser.history();
		const made = new URL(urls[index]!).pathname.split("/").filter(Boolean).at(-1) as SessionId;
		assert.notEqual(made, source, "a new chat opened");
		await browser.wait(`document.body.innerText.includes("Context handed off")`);
		assert.deepEqual(await chatNames(server), ["Handoff UI", "Handoff UI (handoff 1)"]);
		const [summary] = wordsOf(await readChat(server, made));
		assert.match(summary!, /orchid-3318/);
		assert.match(summary!, /redirect/i);

		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await opened.close(ctx);
	}
});

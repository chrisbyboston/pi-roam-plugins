// Headless Chromium with a real model: Handoff beside Fork and Copy, its popover with the model and thinking level to
// pick, the wait shown while the model writes, and the new chat opened under its own title, at work on what was typed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, callerKeyOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import { answered, chatNames, makeChat, ownerOf, piOf, plugins, readChat, wordsOf } from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";

/** The model picked in the popover: another than the chat's. */
const OTHER_MODEL = process.env.PLUGINS_SUBAGENT_MODEL?.replace(/:.*/, "") ?? "anthropic/claude-haiku-4-5";

test("browser e2e: Handoff takes what to do, a model and a thinking level, and opens the new chat at work on it", async () => {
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
		const [model, other] = await realModels(server, [MODEL, OTHER_MODEL], ctx);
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
		// It starts on the chat's own model; another is picked, and a level.
		const shown = () => browser.evaluate<string>(`document.querySelector("[data-handoff-model]").textContent`);
		await browser.wait(`document.querySelector("[data-handoff-model] [data-providers-model-trigger]") !== null`);
		assert.match(await shown(), /low/);
		await browser.click("[data-handoff-model] [data-providers-model-trigger]");
		await browser.wait(`document.querySelector('[data-providers-models] [data-providers-model="${other!.model}"]') !== null`);
		await browser.click(`[data-providers-models] [data-providers-model="${other!.model}"]`);
		await browser.wait(`document.querySelector("[data-providers-models]") === null`);
		await browser.click("[data-handoff-model] [data-providers-thinking]");
		await browser.wait(`document.querySelector('[data-providers-level="off"]') !== null`);
		await browser.click('[data-providers-level="off"]');
		await browser.wait(`document.querySelector("[data-handoff-model] [data-providers-thinking]").textContent === "off"`);
		// Back to typing, the popover still open.
		await browser.wait(`document.activeElement === document.querySelector("[data-handoff-intent]")`);

		const hint = () => browser.evaluate<string>(`document.querySelector("[data-handoff-hint]").textContent`);
		assert.match(await hint(), /waits/);
		await browser.type("[data-handoff-intent]", "Reply with only the OAuth client id. Use no tools.");
		await browser.wait(`document.querySelector("[data-handoff-hint]").textContent.includes("right away")`);
		await browser.click("[data-handoff-submit]");
		await browser.wait(`document.querySelector("[data-handoff-status]") !== null`);

		await browser.wait(
			`!location.pathname.includes(${JSON.stringify(source)}) || document.querySelector("[data-handoff-popover] [role=alert]") !== null`,
		);
		const { index, urls } = await browser.history();
		const made = new URL(urls[index]!).pathname.split("/").filter(Boolean).at(-1) as SessionId;
		assert.notEqual(made, source, "a new chat opened");
		await browser.wait(`document.body.innerText.includes("Context handed off")`);
		const names = await chatNames(server);
		assert.equal(names.length, 2);
		const title = names.find((name) => name !== "Handoff UI")!;
		assert.doesNotMatch(title, /Handoff UI|handoff \d/);
		await browser.wait(`document.body.innerText.includes(${JSON.stringify(title)})`);

		// At work with nothing more pressed, on the model and level picked.
		assert.match(await answered(server, made), /orchid-3318/);
		await browser.wait(`document.body.innerText.includes("Reply with only the OAuth client id")`);
		const callerKey = callerKeyOf({ kind: "person", person: await ownerOf(server) });
		const ran = await server.host.root(async (root) => {
			const thing = (await root.get(SessionAccess, { session: made, callerKey })).answer.value!.agentThing as never;
			return (await root.get(AgentKind.contract, { workspace: made, thing })).model.value;
		}, ctx);
		assert.deepEqual(ran, { ...other!, thinking: "off" });
		const [summary] = wordsOf(await readChat(server, made));
		assert.match(summary!, /orchid-3318/);

		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await opened.close(ctx);
	}
});

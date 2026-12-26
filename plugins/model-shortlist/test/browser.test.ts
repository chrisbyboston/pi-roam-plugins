// Headless Chromium: the models ticked in the person's settings are the ones the composer's picker and the menu's
// Change model… list, also after a reload, with the model in use kept; so does Handoff's. With none ticked they list
// every model. The providers are stand-ins no request is sent to.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, until, withTicks, Workspace } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { openPage, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { makeChat, ownerOf, piOf, plugins } from "../../../test-support/chats.ts";

const ctx = BACKGROUND_CONTEXT;
const OFFERED = { north: ["n-large", "n-medium", "n-small"], south: ["s-large", "s-small"] };
const ALL = Object.values(OFFERED).flat().sort();

/** Gives `server` the stand-in providers, and answers `model` of `north` as a session's choice. */
async function standIns(server: TestServer, model: string): Promise<ModelChoice> {
	const providers = Object.fromEntries(
		Object.entries(OFFERED).map(([name, ids]) => [
			name,
			{ baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "none", models: ids.map((id) => ({ id })) },
		]),
	);
	await writeFile(join(server.dataDir, "models.json"), JSON.stringify({ providers }));
	return server.host.root(async (root) => {
		const workspace = (await root.get(Workspace, { workspace: "" as never })).info.value.workspace;
		const offered = await root.get(SessionModels, { workspace, agents: "new" });
		await until(offered.providers, (ids) => ids.length >= 2, root);
		await until(offered.complete, (complete) => complete, root);
		const rows = await withTicks(offered, "worker")!.list({}, root);
		const row = rows.find(({ models }) => models.some((one) => one.model === model))!;
		return { provider: row.provider, model, thinking: "off" } as ModelChoice;
	}, ctx);
}

test("browser e2e: the pickers list the models ticked in the person's settings, and all of them with none ticked", async () => {
	const opened = await openPage(
		{
			plugins: plugins("answer-actions", "fork-chat", "handoff-chat", "model-shortlist"),
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport: { width: 1280, height: 900, phone: false },
		},
		ctx,
	);
	try {
		const { server, browser } = opened;
		const chat = await makeChat(server, "Shortlist UI", await standIns(server, "n-small"), [{ user: "Hello" }, { assistant: "Hello." }]);
		const page = `/w/${await piOf(server)}/${chat}?app=pi.coding.app`;
		const settings = `${page}&modal=pi.chrome.me/models`;

		/** The models the picker in `where` lists, opened and closed again. */
		const picked = async (where = "[data-composer]") => {
			const trigger = `${where} [data-providers-model-trigger]`;
			await browser.wait(`document.querySelector(${JSON.stringify(trigger)}) !== null`);
			await browser.click(trigger);
			await browser.wait(`document.querySelector("[data-providers-models] [data-providers-model]") !== null`);
			const models = await browser.evaluate<string[]>(
				`[...document.querySelectorAll("[data-providers-models] [data-providers-model]")].map((one) => one.dataset.providersModel).sort()`,
			);
			await browser.click(trigger);
			await browser.wait(`document.querySelector("[data-providers-models]") === null`);
			return models;
		};
		const box = (model: string) => `[data-model-shortlist-model="${model}"]`;
		const note = (text: string) => browser.wait(`document.querySelector("[data-model-shortlist-note]")?.textContent.includes(${JSON.stringify(text)})`);

		await opened.open(page);
		assert.deepEqual(await picked(), ALL, "with nothing ticked, every model");

		await opened.open(settings);
		await note("list every model");
		for (const model of ["n-large", "s-small"]) await browser.click(box(model));
		await note("list 2 of 5 models");

		/** Opens the command menu and picks the command found first by `words`. */
		const run = async (words: string, title: string) => {
			await browser.click("[data-command-menu-button]");
			await browser.wait(`document.querySelector("[data-command-menu] input") !== null`);
			await browser.type("[data-command-menu] input", words);
			await browser.wait(`document.querySelector("[data-command-row]")?.textContent.includes(${JSON.stringify(title)})`);
			await browser.enter();
		};

		// Read back from the server by a page of its own; the chat's own model stays in its list.
		await opened.open(page);
		assert.deepEqual(await picked(), ["n-large", "n-small", "s-small"]);
		await browser.click("[data-handoff-chat]");
		assert.deepEqual(await picked("[data-handoff-model]"), ["n-large", "n-small", "s-small"]);
		await browser.escape();
		await browser.wait(`document.querySelector("[data-handoff-popover]") === null`);
		await run("change model", "Change model");
		await browser.wait(`document.querySelector("[data-command-menu]")?.textContent.includes("n-large")`);
		const menu = await browser.text("[data-command-menu]");
		assert.deepEqual(ALL.filter((model) => menu.includes(model)), ["n-large", "n-small", "s-small"]);
		await browser.escape();
		await browser.wait(`document.querySelector("[data-command-menu]") === null`);

		// Unticked one by one, and all at once, in the section the menu opens.
		await run("shortlist", "Choose models to pick from");
		await note("list 2 of 5 models");
		await browser.click(box("s-small"));
		await note("list 1 of 5 models");
		await browser.click("[data-model-shortlist-all]");
		await note("list every model");
		await opened.open(page);
		assert.deepEqual(await picked(), ALL);

		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await opened.close(ctx);
	}
});

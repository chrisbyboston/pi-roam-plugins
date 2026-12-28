// Headless Chromium: the models ticked in the person's settings are the ones the composer's picker and the menu's
// Change model… list, also after a reload, with the model in use kept; so does Handoff's. With none ticked they list
// every model. The section lists the models over every page, for whoever may use them. The providers are stand-ins no
// request is sent to.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT,
	type SessionId,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { type OpenedPage, openPage, person, type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import { makeChat, ownerOf, piOf, plugins } from "../../../test-support/chats.ts";

const ctx = BACKGROUND_CONTEXT;
const OFFERED = { north: ["n-large", "n-medium", "n-small"], south: ["s-large", "s-small"] };
const ALL = Object.values(OFFERED).flat().sort();

/** Gives `server` the stand-in providers, and answers `model` of `north` as a session's choice. */
async function standIns(server: TestServer, model: string): Promise<ModelChoice> {
	const providers = Object.fromEntries(
		Object.entries(OFFERED).map(([name, ids]) => [
			name,
			{
				baseUrl: "http://127.0.0.1:9/v1",
				api: "openai-completions",
				apiKey: "none",
				models: ids.map((id) => ({ id })),
			},
		]),
	);
	await writeFile(join(server.dataDir, "models.json"), JSON.stringify({ providers }));
	return server.host.root(async (root) => {
		const workspace = (await root.get(Workspace, { workspace: "" as never })).info.value.workspace;
		const offered = await root.get(SessionModels, { workspace, agents: "new" });
		await until(offered.providers, (ids) => ids.length >= 2, within("stand-in model providers to register", root));
		await until(offered.complete, (complete) => complete, within("stand-in model catalog to load", root));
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
		const chat = await makeChat(server, "Shortlist UI", await standIns(server, "n-small"), [
			{ user: "Hello" },
			{ assistant: "Hello." },
		]);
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
		const note = (text: string) =>
			browser.wait(
				`document.querySelector("[data-model-shortlist-note]")?.textContent.includes(${JSON.stringify(text)})`,
			);

		await opened.open(page);
		assert.deepEqual(await picked(), ALL, "with nothing ticked, every model");

		await opened.open(settings);
		await note("list every model");
		for (const model of ["n-large", "s-small"]) await browser.click(box(model));
		await note("list 2 of 5 models");

		/** Opens the command menu and picks the command found first by `words`. */
		const run = async (words: string, title: string) => {
			await browser.wait(`document.querySelector("[data-command-menu-button]") !== null`);
			await browser.click("[data-command-menu-button]");
			await browser.wait(`document.querySelector("[data-command-menu] input") !== null`);
			await browser.type("[data-command-menu] input", words);
			await browser.wait(
				`document.querySelector("[data-command-row]")?.textContent.includes(${JSON.stringify(title)})`,
			);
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
		assert.deepEqual(
			ALL.filter((model) => menu.includes(model)),
			["n-large", "n-small", "s-small"],
		);

		// Unticked one by one, and all at once, in the section the menu opens. A fresh page: 1.12's menu drops an Escape
		// pressed as it changes page.
		await opened.open(page);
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

/** The models the section lists at `address`, its first answer: an error shown before them fails. */
async function sectionAt({ open, browser }: OpenedPage, address: string): Promise<string[]> {
	await open(`${address}${address.includes("?") ? "&" : "?"}modal=pi.chrome.me/models`);
	const failed = `document.body.textContent.includes("can't be listed right now")`;
	await browser.wait(`document.querySelector("[data-model-shortlist-model]") !== null || ${failed}`);
	assert.equal(await browser.evaluate(failed), false, `${address}: the models can't be listed`);
	return browser.evaluate<string[]>(
		`[...document.querySelectorAll("[data-model-shortlist-model]")].map((one) => one.dataset.modelShortlistModel).sort()`,
	);
}

/** Makes a document in `workspace` as the owner, and answers its id. */
const makeDocument = (server: TestServer, workspace: WorkspaceId) =>
	ownerOf(server).then(async (owner) => {
		const client = await server.client({ kind: "person", person: owner, name: "Owner" }, ctx);
		return client.root(async (asOwner) => {
			const place = await asOwner.get(Workspace, { workspace });
			return (
				await place.makeThing!(
					{ kind: "pi.markdown-documents.document" as never, name: "Notes", input: {} },
					asOwner,
				)
			).thing;
		}, ctx);
	});

test("browser e2e: the person's settings list the models over a chat, Global, a thing in Global and Home alike", async () => {
	const opened = await openPage(
		{
			plugins: plugins("answer-actions", "fork-chat", "model-shortlist"),
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport: { width: 1280, height: 900, phone: false },
		},
		ctx,
	);
	try {
		const { server } = opened;
		const chat = await makeChat(server, "Shortlist places", await standIns(server, "n-small"), [{ user: "Hello" }]);
		const pi = await piOf(server);
		const notes = await makeDocument(server, pi);
		for (const address of [`/w/${pi}/${chat}`, `/w/${pi}`, `/w/${pi}/t/${notes}`, "/"])
			assert.deepEqual(await sectionAt(opened, address), ALL, address);
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await opened.close(ctx);
	}
});

test("browser e2e: someone let into one chat and not into Global gets that chat's models, over it and over a thing in it", async () => {
	let chat!: SessionId;
	const opened = await openPage(
		{
			plugins: plugins("answer-actions", "fork-chat", "model-shortlist"),
			as: async (server) => {
				chat = await makeChat(server, "Shortlist guest", await standIns(server, "n-small"), [{ user: "Hello" }]);
				return person(server, { name: "Guest", in: [chat] }, ctx);
			},
			viewport: { width: 1280, height: 900, phone: false },
		},
		ctx,
	);
	try {
		const { server, browser } = opened;
		const notes = await makeDocument(server, chat);
		for (const address of [`/at/w/${chat}`, `/at/w/${chat}/t/${notes}`])
			assert.deepEqual(await sectionAt(opened, address), ALL, address);
		// Home is no place of theirs with models: said so, never an empty page.
		await opened.open("/?modal=pi.chrome.me/models");
		await browser.wait(`document.body.textContent.includes("can't be listed right now")`);
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await opened.close(ctx);
	}
});

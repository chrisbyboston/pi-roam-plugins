// Headless Chromium on a real Pi: a guest of one project opens Learn and Todos from Coding's sidebar, each with lessons
// and todos of their own in that project from the first one on, and sees none of the owner's; nor does the owner's
// Learn or Todos list theirs.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, Workspace, type WorkspaceId, type WorkspaceKind } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, openPage, owner, person, SHOTS, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { standInProvider } from "../../../test-support/stand-in-provider.ts";
import { LearnLibrary } from "../../learn/contract.ts";
import { TodosPlace } from "../../todos/contract.ts";

const ctx = BACKGROUND_CONTEXT;
const CHAT = { shared: true, model: null, location: null, nameFromFirstMessage: false };

async function make(server: TestServer, workspace: WorkspaceId, kind: WorkspaceKind, name: string, input: object) {
	const by = { kind: "person", person: await ownerOf(server) } as const;
	return server.host.root(
		async (root) =>
			(await makeWorkspace(await root.get(Things, {}), kind, { workspace, name, input, by } as never, root))
				.workspace,
		ctx,
	);
}

const childrenOf = (server: TestServer, workspace: WorkspaceId) =>
	server.host.root(async (root) => {
		const children = await (await root.get(Workspace, { workspace })).children.watch(root);
		await children.stop();
		return children.value.rows;
	}, ctx);

/** What the place of `kind` in `workspace` holds; none is made there: `undefined`. */
async function within(server: TestServer, workspace: WorkspaceId, kind: WorkspaceKind) {
	const places = (await childrenOf(server, workspace)).filter((row) => row.kind === kind.name);
	assert.ok(places.length <= 1, `one ${kind.name} at most`);
	return places[0] && childrenOf(server, places[0].workspace);
}

/** A Pi with a lesson and a todo of the owner's in Global, and the project Robin, opened as `who`. */
async function pi(who: "owner" | "guest") {
	const model = await standInProvider("Because of Rayleigh scattering.");
	let project!: WorkspaceId;
	const opened = await openPage(
		{
			plugins: plugins("answer-actions", "guest-home", "learn", "todos"),
			leaveOut: ["onboarding"],
			as: async (server) => {
				const root = await piOf(server);
				await make(
					server,
					await make(server, root, LearnLibrary, "Learn", {}),
					SessionWorkspace,
					"Owner lesson",
					CHAT,
				);
				await make(server, await make(server, root, TodosPlace, "Todos", {}), SessionWorkspace, "Owner todo", CHAT);
				project = await make(server, root, Project, "Robin", { folder: server.dataDir });
				return who === "owner"
					? owner(server, ctx)
					: person(server, { name: "Robin", in: [project], role: "editor" }, ctx);
			},
			viewport: DESKTOP,
		},
		ctx,
	);
	await model.addTo(opened.server);
	const { browser } = opened;
	return {
		...opened,
		project,
		shows: (text: string) => browser.wait(`document.body.textContent.includes(${JSON.stringify(text)})`),
		lacks: async (text: string) =>
			assert.equal(
				await browser.evaluate(`document.body.textContent.includes(${JSON.stringify(text)})`),
				false,
				text,
			),
		write: async (within: string, text: string) => {
			await browser.wait(`document.querySelector('${within} [data-message]') !== null`);
			await browser.wait(`document.querySelector('${within}').textContent.includes("mock-model")`);
			await browser.type(`${within} [data-message]`, text);
			await browser.enter();
		},
		close: async () => {
			await opened.close(ctx);
			model.close();
		},
	};
}

test("a guest has a Learn and Todos of their own", async () => {
	const { server, browser, project, open, shows, lacks, write, close } = await pi("guest");
	try {
		await open("/");
		await browser.wait(`document.querySelectorAll("[data-guest-app]").length === 2`);
		await browser.screenshot(join(SHOTS, "guest-apps-rail.png"));

		// The first lesson makes the library and goes on in it.
		await browser.click(`[data-guest-app="chrisbyboston.learn.app"]`);
		await write("[data-learn-start]", "Why is the sky blue?");
		await browser.wait(`document.querySelector("[data-learn-sidebar] a") !== null`);
		await shows("Because of Rayleigh scattering.");
		await lacks("Owner lesson");
		await lacks("Unable to start");
		await browser.screenshot(join(SHOTS, "guest-apps-learn.png"));
		assert.equal((await within(server, project, LearnLibrary))?.length, 1);

		await open("/");
		await browser.wait(`document.querySelector('[data-guest-app="chrisbyboston.todos.app"]') !== null`);
		await browser.click(`[data-guest-app="chrisbyboston.todos.app"]`);
		await write("[data-todos-app]", "Find my cleats");
		await browser.wait(`document.querySelector("[data-todos-open]")?.dataset.todosOpen === "1"`);
		await lacks("Owner todo");
		assert.equal((await within(server, project, TodosPlace))?.length, 1);

		// Learn under an answer puts the lesson with their others.
		await browser.click("[data-todo]");
		await browser.wait(`document.querySelector("[data-learn-answer]") !== null`);
		await browser.screenshot(join(SHOTS, "guest-apps-todos.png"));
		await browser.click("[data-learn-answer]");
		await shows("Learn: Find my cleats");
		assert.equal((await within(server, project, LearnLibrary))?.length, 2);

		// The owner's are as they were.
		const root = await piOf(server);
		assert.deepEqual(
			(await within(server, root, LearnLibrary))?.map((row) => row.name),
			["Owner lesson"],
		);
		assert.deepEqual(
			(await within(server, root, TodosPlace))?.map((row) => row.name),
			["Owner todo"],
		);
		assert.deepEqual(browser.errors, []);
	} finally {
		await close();
	}
});

test("the owner's Learn and Todos stay in Global and list only theirs", async () => {
	const { server, browser, project, open, shows, lacks, close } = await pi("owner");
	try {
		const learn = await make(server, project, LearnLibrary, "Learn", {});
		await make(server, learn, SessionWorkspace, "Guest lesson", CHAT);
		const todos = await make(server, project, TodosPlace, "Todos", {});
		await make(server, todos, SessionWorkspace, "Guest todo", CHAT);
		await open("/?app=chrisbyboston.learn.app");
		await shows("Owner lesson");
		await lacks("Guest lesson");
		await open("/?app=chrisbyboston.todos.app");
		await shows("Owner todo");
		await lacks("Guest todo");
		await open("/?app=pi.coding.app");
		await shows("Robin");
		assert.equal(await browser.evaluate(`document.querySelector("[data-guest-app]") === null`), true);
		assert.deepEqual(browser.errors, []);
	} finally {
		await close();
	}
});

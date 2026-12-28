// Headless Chromium on a real Pi: a guest of one project lands in Coding there from Home, from Coding's own start and
// from its Home link, with somewhere to type; a guest of one chat lands in that chat; whoever has a role in Global keeps
// their Home.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, type WorkspaceId, type WorkspaceKind } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, openPage, owner, PHONE, person, SHOTS, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";

const ctx = BACKGROUND_CONTEXT;

async function place(server: TestServer, kind: WorkspaceKind, name: string, input: object): Promise<WorkspaceId> {
	const by = { kind: "person", person: await ownerOf(server) } as const;
	const workspace = await piOf(server);
	return server.host.root(
		async (root) =>
			(await makeWorkspace(await root.get(Things, {}), kind, { workspace, name, input, by } as never, root))
				.workspace,
		ctx,
	);
}

const project = (server: TestServer, name: string) => place(server, Project, name, { folder: server.dataDir });
const chat = (server: TestServer, name: string) =>
	place(server, SessionWorkspace, name, { shared: true, model: null, location: null, nameFromFirstMessage: false });

const at = (workspace: WorkspaceId) => `location.pathname.endsWith(${JSON.stringify(`/${workspace}`)})`;
const GUEST_HOME = `document.querySelector("[data-home-guest]") !== null`;

for (const phone of [false, true])
	test(`a guest of a project starts in Coding there${phone ? ", on a phone" : ""}`, async () => {
		let shared!: WorkspaceId;
		const opened = await openPage(
			{
				plugins: plugins("guest-home"),
				as: async (server) => {
					await project(server, "Another");
					shared = await project(server, "Robin");
					return person(server, { name: "Robin", in: [shared], role: "editor" }, ctx);
				},
				viewport: phone ? PHONE : DESKTOP,
			},
			ctx,
		);
		const { browser } = opened;
		const landed = async () => {
			await browser.wait(at(shared));
			await browser.wait(`document.querySelector("[data-coding-start-composer] [data-message]") !== null`);
			assert.match(await browser.evaluate<string>("location.search"), /app=pi\.coding\.app/);
			assert.equal(await browser.evaluate(GUEST_HOME), false);
			assert.equal(await browser.evaluate(`document.querySelector("[data-coding-start-denied]") === null`), true);
		};
		try {
			for (const path of ["/", "/?app=pi.home.app", "/?app=pi.coding.app"]) {
				await opened.open(path);
				await landed();
			}
			await browser.screenshot(join(SHOTS, `guest-home${phone ? "-phone" : ""}.png`));
			if (!phone) {
				await browser.click(`a[aria-label="Home"]`);
				await landed();
			}
		} finally {
			await opened.close(ctx);
		}
	});

test("a guest of one chat starts in it", async () => {
	let shared!: WorkspaceId;
	const opened = await openPage(
		{
			plugins: plugins("guest-home"),
			as: async (server) => {
				shared = await chat(server, "Trip");
				return person(server, { name: "Kim", in: [shared], role: "participant" }, ctx);
			},
			viewport: DESKTOP,
		},
		ctx,
	);
	try {
		await opened.open("/");
		await opened.browser.wait(at(shared));
	} finally {
		await opened.close(ctx);
	}
});

test("whoever has a role in Global keeps their Home, and Coding's start", async () => {
	const opened = await openPage(
		{
			plugins: plugins("guest-home"),
			as: async (server) => {
				await project(server, "Robin");
				return owner(server, ctx);
			},
			viewport: DESKTOP,
		},
		ctx,
	);
	const { browser } = opened;
	try {
		await opened.open("/?app=pi.coding.app");
		await browser.wait(`document.querySelector("[data-coding-start]") !== null`);
		await browser.wait(`document.body.textContent.includes("Robin")`);
		assert.equal(await browser.evaluate("location.pathname"), "/");
		await opened.open("/?app=pi.home.app");
		await browser.wait(`document.querySelector("[data-home-app]") !== null`);
		assert.equal(await browser.evaluate("location.pathname"), "/");
	} finally {
		await opened.close(ctx);
	}
});

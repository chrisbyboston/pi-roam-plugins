// Headless Chromium on a real Pi: a todo typed over Home reaches its agent with the place's instructions, shows in the
// list, opens as a chat, and is done and reopened by its checkbox; on a phone the app shows the list or the chat.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, Workspace, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { DESKTOP, openPage, PHONE, SHOTS, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { TodosPlace } from "../contract.ts";

const ctx = BACKGROUND_CONTEXT;

const childrenOf = (server: TestServer, workspace: WorkspaceId) =>
	server.host.root(async (root) => {
		const children = await (await root.get(Workspace, { workspace })).children.watch(root);
		await children.stop();
		return children.value.rows;
	}, ctx);

const placesIn = async (server: TestServer) =>
	(await childrenOf(server, await piOf(server))).filter((row) => row.kind === TodosPlace.name);

/** A model that answers everything with `answer`, and what it was asked. */
async function standInModel(answer: string) {
	const asked: string[] = [];
	const service = createServer(async (request, response) => {
		let body = "";
		for await (const part of request) body += part;
		asked.push(body);
		const chunk = {
			id: "1",
			object: "chat.completion.chunk",
			choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: "stop" }],
		};
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
	});
	await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`;
	return {
		asked,
		addTo: (server: TestServer) =>
			writeFile(
				join(server.dataDir, "models.json"),
				JSON.stringify({
					providers: {
						mock: {
							baseUrl,
							api: "openai-completions",
							apiKey: "none",
							models: [{ id: "mock-todos", input: ["text"] }],
						},
					},
				}),
			),
		close: () => service.close(),
	};
}

const QUICK = "[data-todos-quick]";
const FIELD = (within: string) => `${within} [data-message]`;

for (const phone of [false, true])
	test(`Chromium: a todo typed over Home is a chat in the list, done and reopened${phone ? ", on a phone" : ""}`, async () => {
		const model = await standInModel("Oat milk is on offer this week.");
		const opened = await openPage(
			{
				plugins: plugins("todos"),
				leaveOut: ["onboarding"],
				as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
				viewport: phone ? PHONE : DESKTOP,
			},
			ctx,
		);
		const { server, browser } = opened;
		const shot = (name: string) => browser.screenshot(join(SHOTS, `todos-${name}${phone ? "-phone" : ""}.png`));
		const pressKey = () =>
			browser.evaluate(
				`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "j", code: "KeyJ", ctrlKey: true, bubbles: true, cancelable: true }))`,
			);
		// On a phone Enter is a new line.
		const send = () => (phone ? browser.click(`${QUICK} [data-composer-send]`) : browser.enter());
		try {
			await model.addTo(server);
			await opened.open("/?app=pi.home.app");
			await browser.wait(`document.querySelector('[data-todos-chip="0"]') !== null`);
			await browser.wait(`document.body.textContent.includes("Todos")`);
			await shot("home");

			// The key opens the box and closes it; the button opens it too.
			await pressKey();
			await browser.wait(`document.querySelector('${FIELD(QUICK)}') !== null`);
			await pressKey();
			await browser.wait(`document.querySelector('${QUICK}') === null`);
			await browser.click("[data-todos-chip]");
			await browser.wait(`document.querySelector('${FIELD(QUICK)}') !== null`);
			await browser.wait(`document.activeElement?.closest('${QUICK}') !== null`);
			await browser.wait(`document.querySelector('${QUICK}').textContent.includes("mock-todos")`);
			assert.deepEqual(await placesIn(server), [], "nothing is made before the first todo");

			// Enter makes the place and the todo, and gives the page back.
			await browser.type(FIELD(QUICK), "Buy oat milk");
			await shot("quick");
			await send();
			await browser.wait(`document.querySelector('${QUICK}') === null`);
			await browser.wait(`document.querySelector('[data-todos-chip="1"]') !== null`);
			assert.match(await browser.evaluate<string>("location.search"), /app=pi\.home\.app/);
			await browser.wait(`document.querySelector('[data-todos-chip] [data-session-mark="unread"]') !== null`);
			const first = model.asked.find((body) => body.includes("Buy oat milk"));
			assert.ok(first?.includes("This chat is a todo."), "its agent has the place's instructions");
			const places = await placesIn(server);
			assert.equal(places.length, 1);

			// A second one goes into the same place, above the first.
			await browser.click("[data-todos-chip]");
			await browser.wait(`document.querySelector('${FIELD(QUICK)}') !== null`);
			await browser.type(FIELD(QUICK), "Call the dentist");
			await send();
			await browser.wait(`document.querySelector('[data-todos-chip="2"]') !== null`);
			assert.equal((await placesIn(server)).length, 1);

			// The list opens a todo as a chat in the app.
			await browser.click("[data-todos-chip]");
			await browser.wait(
				`[...document.querySelectorAll('${QUICK} [data-todo]')].map((one) => one.firstChild.textContent).join() === "Call the dentist,Buy oat milk"`,
			);
			await shot("list");
			await browser.evaluate(
				`[...document.querySelectorAll('${QUICK} [data-todo]')].at(-1).setAttribute("data-first", "")`,
			);
			await browser.click("[data-first]");
			await browser.wait(
				`document.querySelector("[data-todos-app] main")?.textContent.includes("Oat milk is on offer this week.")`,
			);
			await browser.wait(`document.querySelector('${QUICK}') === null`);
			assert.equal(
				await browser.evaluate(`document.querySelector("[data-todos-chip]") === null`),
				true,
				"the app needs no button to itself",
			);
			assert.equal(
				await browser.evaluate(
					`document.querySelector("[data-todos-app] [data-todo-box]").getBoundingClientRect().width > 0`,
				),
				!phone,
				"beside the chat, but for a phone",
			);
			await shot("chat");

			// Done with it: it leaves the list and its chat closes; under Done it comes back.
			if (phone) await browser.click("[data-todos-back]");
			const milk = await browser.evaluate<string>(
				`[...document.querySelectorAll("[data-todos-app] [data-todo]")].at(-1).dataset.todo`,
			);
			await browser.click(`[data-todo-check="${milk}"]`);
			await browser.wait(
				`document.querySelector("[data-todos-open]")?.dataset.todosOpen === "1" && document.querySelector("[data-todos-app] main") === null`,
			);
			if (!phone) {
				// Back at the window, the box takes what is typed.
				await browser.evaluate(`(document.activeElement.blur(), window.dispatchEvent(new Event("focus")))`);
				await browser.wait(`document.activeElement?.closest("[data-todo-box]") !== null`);
			}
			await browser.click("[data-todos-done]");
			await browser.wait(`document.querySelector('[data-todo-check="${milk}"][aria-checked="true"]') !== null`);
			await shot("done");
			await browser.click(`[data-todo-check="${milk}"]`);
			await browser.wait(`document.querySelector("[data-todos-open]")?.dataset.todosOpen === "2"`);

			assert.deepEqual(server.errors, []);
			assert.deepEqual(server.pageErrors, []);
			assert.deepEqual(browser.errors, []);
		} finally {
			await opened.close(ctx);
			model.close();
		}
	});

// The whole app in headless Chromium, with a stand-in provider: what a person does with a sidequest, from the button
// under an answer to a chat of its own. Full pages, since each rule here is about more than one part of the app: the
// tabs, the sidebar, the title bar, the caret going from one chat's composer to another's, WebSocket drops, and a page
// loaded again. Holds on the stand-in summarizer deterministically pause summarizing during drops, reloads, and moves.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, callerKeyOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { type OpenedPage, openPage } from "@earendil-works/pi-roam/v1/testing";
import {
	answered,
	chatNames,
	makeChat,
	ownerOf,
	piOf,
	plugins,
	readChat,
	wordsOf,
} from "../../../test-support/chats.ts";
import { standInProvider } from "../../../test-support/stand-in-provider.ts";

const ctx = BACKGROUND_CONTEXT;

/** A page expression: the elements `selector` matches that a person sees. */
const seen = (selector: string) =>
	`[...document.querySelectorAll(${JSON.stringify(selector)})].filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))`;
/** A page expression: the one sidequest or draft in sight. */
const DRAFT = `${seen("[data-sidequest-draft]")}[0]`;
/** The draft has the caret and can send: before it reached the server it refuses, and puts the words back. */
const DRAFT_OPEN = `${DRAFT}?.contains(document.activeElement) && ${DRAFT}.querySelector("[data-handoff-summarize]")?.disabled === false`;
const SHOWN = `${seen("[data-sidequest]")}[0]`;

const LONG_REPLY = Array.from(
	{ length: 24 },
	(_, index) => `Paragraph ${index + 1}: OAuth client orchid-3318 details for scrolling inside the sidequest tab.`,
).join("\n\n");

async function chatPage() {
	let n = 0;
	const provider = await standInProvider({
		models: [
			{ id: "mock-main", reasoning: true, thinking: "low" },
			{ id: "mock-picked", reasoning: true, thinking: "low" },
		],
		answer: (req) => {
			if (req.raw.includes("structured context checkpoint summary")) {
				n += 1;
				return `Title: OAuth flow ${n}\n\n## Goal\nMigrate OAuth sign-in.\n\n## Critical Context\nClient id orchid-3318.`;
			}
			return req.raw.includes("Confirm the client id once more") ? LONG_REPLY : "orchid-3318";
		},
	});
	const opened = await openPage(
		{
			plugins: plugins("answer-actions", "fork-chat", "handoff-chat"),
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport: { width: 1440, height: 860, phone: false },
		},
		ctx,
	);
	const close = async () => {
		await opened.close(ctx);
		provider.close();
	};
	try {
		const { server, browser } = opened;
		const [model, other] = await provider.addTo(server);
		const source = await makeChat(server, "Harbour plans", model!, [
			{ user: "Two things: move sign-in to OAuth, and pick a colour for the docs site." },
			{ assistant: "OAuth: the client id is orchid-3318 and the redirect is still missing. Docs: we chose teal." },
			{ user: "Later question" },
			{ assistant: "Later answer" },
		]);
		const elsewhere = await makeChat(server, "Another chat", model!, [
			{ user: "Hello" },
			{ assistant: "Over here." },
		]);
		const at = `/w/${await piOf(server)}/${source}?app=pi.coding.app`;
		const open = async () => {
			await opened.open(at);
			await browser.wait(`document.querySelectorAll("[data-handoff-chat]").length >= 2`);
		};
		await open();
		return {
			opened,
			server,
			browser,
			provider,
			source,
			elsewhere,
			other: other!,
			open,
			close,
		};
	} catch (error) {
		await close();
		throw error;
	}
}

const session = (page: OpenedPage) => page.browser.evaluate<SessionId>(`${SHOWN}.getAttribute("data-sidequest")`);
const tabs = (page: OpenedPage) =>
	page.browser.evaluate<string[]>(
		`[...document.querySelectorAll("[data-pane-tab]")].map((tab) => tab.innerText.trim())`,
	);
/** Types where the caret is, wherever that is: no focusing by the test. */
const typeHere = (page: OpenedPage, text: string) => page.browser.call("Input.insertText", { text });
/** The rows the sidebar shows, a sidequest's under its chat's: "Harbour plans", "> Its name". */
const rail = (page: OpenedPage) =>
	page.browser.evaluate<
		string[]
	>(`${seen("[data-coding-item-of=session], [data-coding-pinned-item], [data-sidequest-node]")}
		.map((row) => (row.matches("[data-sidequest-node]") ? "> " : "") + row.querySelector("[data-coding-row-name]").textContent)`);

/** A chat longer than its tab scrolls by the wheel there, its composer in sight, in a wide window and on a phone. */
async function scrollsInItsTab({ browser }: OpenedPage, id: SessionId) {
	const pane = `document.querySelector('[data-sidequest="${id}"]')`;
	const composer = `${pane}.querySelector("[data-composer]").getBoundingClientRect()`;
	const list = `[...${pane}.querySelectorAll("*")].find((el) => getComputedStyle(el).overflowY === "auto" && el.querySelector("article"))`;
	for (const width of [1440, 390]) {
		await browser.call("Emulation.setDeviceMetricsOverride", {
			width,
			height: 420,
			deviceScaleFactor: 1,
			mobile: false,
		});
		await browser.wait(`innerWidth === ${width} && ${pane}?.checkVisibility() && ${composer}.bottom <= innerHeight`);
		await browser.wait(`${list}.scrollHeight > ${list}.clientHeight && ${list}.scrollTop > 0`);
		const {
			x,
			y,
			width: across,
			height,
		} = await browser.evaluate<DOMRect>(`${list}.getBoundingClientRect().toJSON()`);
		const wheel = (deltaY: number) =>
			browser.call("Input.dispatchMouseEvent", {
				type: "mouseWheel",
				x: x + across / 2,
				y: y + height / 2,
				deltaX: 0,
				deltaY,
			});
		await wheel(-5000);
		await browser.wait(`${list}.scrollTop === 0`);
		await wheel(5000);
		await browser.wait(`${list}.scrollTop > 0`);
	}
	await browser.call("Emulation.setDeviceMetricsOverride", {
		width: 1440,
		height: 860,
		deviceScaleFactor: 1,
		mobile: false,
	});
	await browser.wait(`innerWidth === 1440`);
}

/** Picks `item` from the ⋯ menu of the row `row` matches. */
async function pick({ browser }: OpenedPage, row: string, item: string) {
	const { x, y, height } = await browser.box(`${row} [data-coding-row]`);
	await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + 20, y: y + height / 2 });
	await browser.click(`${row} button[aria-label^="Actions"]`);
	await browser.wait(`${seen("[role=menuitem]")}.some((el) => el.textContent === ${JSON.stringify(item)})`);
	await browser.evaluate(
		`${seen("[role=menuitem]")}.find((el) => el.textContent === ${JSON.stringify(item)}).click()`,
	);
	await browser.wait(`${seen("[role=menuitem]")}.length === 0`);
}

test("a sidequest: started where the caret goes with it, on the model picked, a tab of its own that starts others", async () => {
	const page = await chatPage();
	const { opened, server, browser, provider, source, other } = page;
	try {
		// The chat's composer has the caret, as while writing; the button leaves it there, and the draft takes it.
		await browser.evaluate(`document.querySelector("[data-composer] [role=textbox]").focus()`);
		await browser.click("[data-handoff-chat]");
		await browser.wait(DRAFT_OPEN);
		assert.match(
			await browser.evaluate(`${DRAFT}.innerText`),
			/From Harbour plans[\s\S]*OAuth: the client id is orchid-3318/,
		);
		assert.deepEqual(await tabs(opened), ["Chat", "New sidequest"]);

		await browser.click("[data-handoff-model] [data-providers-model-trigger]");
		await browser.wait(
			`document.querySelector('[data-providers-models] [data-providers-model="${other.model}"]') !== null`,
		);
		await browser.click(`[data-providers-models] [data-providers-model="${other.model}"]`);
		await browser.wait(`document.querySelector("[data-providers-models]") === null`);
		await browser.click("[data-handoff-model] [data-providers-thinking]");
		await browser.wait(`document.querySelector('[data-providers-level="off"]') !== null`);
		await browser.click('[data-providers-level="off"]');
		await browser.wait(
			`document.querySelector("[data-handoff-model] [data-providers-thinking]").textContent === "off"`,
		);

		await browser.evaluate(`${DRAFT}.querySelector("[role=textbox]").focus()`);
		const holdFirst = provider.hold((req) => req.raw.includes("structured context checkpoint summary"));
		try {
			await typeHere(opened, "Reply with only the OAuth client id. Use no tools.");
			await browser.enter();
			await holdFirst.entered;
			// What was sent shows at once, where the chat then has it; the chat it came from stays beside it.
			await browser.wait(`document.querySelector("[data-sidequest-sent] article") !== null`);
			const messageTop = (withinSelector: string) =>
				browser.evaluate<number>(
					`Math.round(document.querySelector("${withinSelector} article").getBoundingClientRect().top)`,
				);
			const before = await messageTop("[data-sidequest-sent]");
			holdFirst.release();
			await browser.wait(`${SHOWN}?.querySelector("article") != null`);
			assert.equal(
				await messageTop("[data-sidequest]"),
				before,
				"the message stays where it is as the chat takes over",
			);
		} finally {
			holdFirst.release();
		}
		const first = await session(opened);
		const name = await browser.evaluate<string>(
			`document.querySelector('[data-sidequest-node="${first}"] [data-coding-row-name]').textContent`,
		);
		await browser.wait(
			`${SHOWN}.querySelector("[data-composer]") !== null && ${SHOWN}.contains(document.activeElement)`,
		);
		assert.deepEqual(await tabs(opened), ["Chat", name], "the draft's tab became the sidequest's");
		await answered(server, first);

		// Verify captured requests: summarizer saw orchid-3318 without Later answer; started chat used picked model/off.
		const [sumReq, chatReq] = provider.requests;
		assert.match(sumReq!.raw, /orchid-3318/);
		assert.doesNotMatch(sumReq!.raw, /Later answer/);
		assert.equal(sumReq!.tools?.length ?? 0, 0);
		assert.equal(chatReq!.model, other.model);
		assert.equal(chatReq!.reasoning_effort, undefined);
		assert.match(wordsOf(await readChat(server, first))[0]!, /orchid-3318/);
		const callerKey = callerKeyOf({ kind: "person", person: await ownerOf(server) });
		const ran = await server.host.root(async (root) => {
			const thing = (await root.get(SessionAccess, { session: first, callerKey })).answer.value!.agentThing as never;
			return (await root.get(AgentKind.contract, { workspace: first, thing })).model.value;
		}, ctx);
		assert.deepEqual(ran, { ...other, thinking: "off" });

		// A sidequest of the sidequest, the caret in the first one's composer.
		await browser.wait(`${SHOWN}.querySelector("[data-handoff-chat]") !== null`);
		await browser.click(`[data-sidequest="${first}"] [data-handoff-chat]`);
		await browser.wait(DRAFT_OPEN);
		await typeHere(opened, "Confirm the client id once more. Use no tools.");
		await browser.enter();
		await browser.wait(`${SHOWN} !== undefined && ${SHOWN}.getAttribute("data-sidequest") !== "${first}"`);
		const second = await session(opened);
		await answered(server, second);
		assert.equal((await tabs(opened)).length, 3);
		await scrollsInItsTab(opened, second);
		await browser.wait(
			`document.querySelector('[data-sidequest-node="${first}"] [data-sidequest-node="${second}"]') !== null`,
		);

		// Its origin goes back to the tab of the first.
		await browser.click(`[data-sidequest="${second}"] [data-sidequest-origin="live"]`);
		await browser.wait(`${SHOWN}?.getAttribute("data-sidequest") === "${first}"`);
		// On its own screen the title bar says where it came from, down to the answer.
		await browser.click(`[data-sidequest="${first}"] [data-sidequest-open-full]`);
		await browser.wait(`document.querySelector('[data-coding-session="${first}"]') !== null`);
		await browser.wait(`document.querySelector('[data-sidequest-origin="live"]') !== null`);
		assert.match(
			await browser.evaluate(`document.querySelector('[data-sidequest-origin="live"]').getAttribute("href")`),
			new RegExp(`${source}.*~entry`),
		);
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await page.close();
	}
});

test("a connection that drops while the chat is summed up costs nothing: the tab becomes the sidequest once it is back", async () => {
	const page = await chatPage();
	const { opened, server, browser, provider, open } = page;
	try {
		await browser.call("Page.addScriptToEvaluateOnNewDocument", {
			source: `{ const Socket = WebSocket; window.sockets = []; window.WebSocket = class extends Socket { constructor(...a) { super(...a); sockets.push(this); } }; }`,
		});
		await open();
		const chats = (await chatNames(server)).length;
		const hold = provider.hold((req) => req.raw.includes("structured context checkpoint summary"));
		try {
			await browser.click("[data-handoff-chat]");
			await browser.wait(DRAFT_OPEN);
			await typeHere(opened, "Reply with one word: back. Use no tools.");
			await browser.enter();
			await hold.entered;
			await browser.wait(`document.querySelector("[data-sidequest-node]") !== null`);
			assert.equal(
				await browser.evaluate(`document.querySelector("[data-sidequest-sent]") !== null`),
				true,
				"still summing up",
			);
			// Twice, as a train does it.
			for (let time = 0; time < 2; time += 1) {
				const before = await browser.evaluate<number>("sockets.length");
				await browser.evaluate("sockets.forEach((socket) => socket.close())");
				await browser.wait(`sockets.length > ${before} && sockets.at(-1).readyState === 1`);
			}
			hold.release();
		} finally {
			hold.release();
		}
		await browser.wait(`document.querySelector("[data-sidequest-draft]") === null && ${SHOWN} !== undefined`);
		await answered(server, await session(opened));
		assert.equal((await chatNames(server)).length, chats + 1);
	} finally {
		await page.close();
	}
});

test("a sidequest goes on when its page doesn't, and its row has all that a chat's has", async () => {
	const page = await chatPage();
	const { opened, server, browser, provider, source, elsewhere, open } = page;
	try {
		const startHeld = async (words: string) => {
			const hold = provider.hold((req) => req.raw.includes("structured context checkpoint summary"));
			await browser.click("[data-handoff-chat]");
			await browser.wait(DRAFT_OPEN);
			await typeHere(opened, words);
			await browser.enter();
			await hold.entered;
			await browser.wait(`document.querySelector("[data-sidequest-sent]") !== null`);
			return hold;
		};
		const chats = (await chatNames(server)).length;
		const settled = `document.querySelector("[data-sidequest-draft]") === null && ${SHOWN} !== undefined`;

		// The page loaded again while the chat is summed up: the same sidequest, once.
		const holdFirst = await startHeld("Reply with one word: ready. Use no tools.");
		try {
			await browser.reload();
			holdFirst.release();
		} finally {
			holdFirst.release();
		}
		await browser.wait(settled);
		const first = await session(opened);
		assert.equal((await chatNames(server)).length, chats + 1);

		// Gone to another chat meanwhile, and back.
		const holdSecond = await startHeld("Reply with one word: done. Use no tools.");
		try {
			await browser.click(`[data-coding-row="${elsewhere}"]`);
			await browser.wait(`document.querySelector('[data-coding-session="${elsewhere}"]') !== null`);
			await browser.wait(`document.querySelectorAll("[data-sidequest-node]").length === 2`);
			holdSecond.release();
		} finally {
			holdSecond.release();
		}
		await browser.click(`[data-coding-row="${source}"]`);
		await browser.wait(settled);
		const second = await browser.evaluate<SessionId>(
			`[...document.querySelectorAll("[data-sidequest-node]")].map((el) => el.getAttribute("data-sidequest-node")).find((id) => id !== "${first}")`,
		);
		assert.equal((await chatNames(server)).length, chats + 2);
		await Promise.all([answered(server, first), answered(server, second)]);

		const node = (id: string) => `[data-sidequest-node="${id}"]`;
		const nameOf = (id: string) =>
			browser.evaluate<string>(`document.querySelector('${node(id)} [data-coding-row-name]').textContent`);
		const [one, two] = [await nameOf(first), await nameOf(second)];
		const shows = async (what: string, rows: string[]) => {
			await browser.wait(`document.querySelector("[data-coding-rail]") !== null`);
			for (const end = Date.now() + 10_000; Date.now() < end; )
				if (JSON.stringify(await rail(opened)) === JSON.stringify(rows)) return;
			assert.deepEqual(await rail(opened), rows, what);
		};
		await shows("below their chat, and nowhere else", ["Harbour plans", `> ${one}`, `> ${two}`, "Another chat"]);

		// Folded away, also after the page is loaded again.
		await browser.click(`[data-sidequest-fold="${source}"]`);
		await shows("folded", ["Harbour plans", "Another chat"]);
		await open();
		await shows("still folded", ["Harbour plans", "Another chat"]);
		await browser.click(`[data-sidequest-fold="${source}"]`);

		// A pinned chat takes them along.
		await pick(opened, `[data-coding-item="${source}"]`, "Pin");
		await shows("pinned", ["Harbour plans", `> ${one}`, `> ${two}`, "Another chat"]);
		assert.equal(
			await browser.evaluate(
				`document.querySelector('[data-coding-pinned-item="${source}"] ${node(first)}') !== null`,
			),
			true,
		);
		await pick(opened, `[data-coding-pinned-item="${source}"]`, "Unpin");

		// Pressed from another chat, a row opens beside the chat it came from. Its tab closed, the same press opens it again.
		await browser.click(`[data-coding-row="${elsewhere}"]`);
		await browser.wait(`document.querySelector('[data-coding-session="${elsewhere}"]') !== null`);
		for (let time = 0; time < 2; time += 1) {
			await browser.click(`${node(second)} [data-coding-row]`);
			await browser.wait(
				`document.querySelector('[data-coding-session="${source}"]') !== null && ${SHOWN}?.getAttribute("data-sidequest") === "${second}"`,
			);
			await browser.click(`[data-pane-tab$="/${second}"] button:not([role=tab])`);
			await browser.wait(`document.querySelector('[data-sidequest="${second}"]') === null`);
		}

		// Archived from its row, it is gone there and under the answer.
		await browser.wait(`document.querySelector("[data-sidequest-chip]").textContent === "2 sidequests"`);
		await pick(opened, node(first), "Archive");
		await browser.wait(`document.querySelector("[data-sidequest-chip]")?.textContent === "1 sidequest"`);
		await shows("archived", ["Harbour plans", `> ${two}`, "Another chat"]);

		// Promoted, it is a chat among the others.
		await pick(opened, node(second), "Promote sidequest");
		await browser.wait(`document.querySelector("[data-sidequest-node]") === null`);
		assert.deepEqual((await rail(opened)).toSorted(), ["Another chat", "Harbour plans", two].toSorted());
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await page.close();
	}
});

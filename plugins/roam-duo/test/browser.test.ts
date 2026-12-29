// Headless Chromium as Roam Duo's web view, folded and unfolded: the pages under Pi's plain title bar have one way Home
// that works, inside the bar and clear of the camera; Home and Coding get none; and a browser keeps Pi's own.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";

const ctx = BACKGROUND_CONTEXT;
const CAMERA = 60;
const FOLDED = { width: 390, height: 844, phone: true };
const UNFOLDED = { width: 940, height: 660, phone: true };
const HOME = "[data-roam-duo-home]";
const PLUGINS = "/?app=pi.chrome.plugins";

/** What Roam Duo gives the page: its message handlers, its style element, and its half of the host bridge. */
const ROAM_DUO = `
	const values = {
		titlebarArea: { x: 0, y: 0, width: 0, height: 0 },
		insets: { top: 0, right: ${CAMERA}, bottom: 0, left: 0 },
		regions: [],
	};
	window.webkit = { messageHandlers: { roamDuo: { postMessage() {} }, piHost: { postMessage(message) {
		if (message.kind !== "hello") return;
		const style = document.createElement("style");
		style.id = "roam-duo-native-overrides";
		document.head.append(style);
		queueMicrotask(() => window.dispatchEvent(new CustomEvent("pi-host", { detail: {
			kind: "hello", version: 1, sequence: 1, capabilities: [], values,
		} })));
	} } } };
`;

const open = () =>
	openPage(
		{
			plugins: plugins("roam-duo"),
			leaveOut: ["onboarding"],
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport: FOLDED,
		},
		ctx,
	);

test("browser e2e: in Roam Duo the Plugins page leads Home, folded and unfolded", async () => {
	const opened = await open();
	try {
		const { server, browser } = opened;
		await browser.call("Page.addScriptToEvaluateOnNewDocument", { source: ROAM_DUO });
		const hosted = `document.documentElement.style.getPropertyValue("--titlebar-area-width") === "0px"`;
		const account = `document.querySelector("[data-title-bar] [data-account]") !== null`;

		for (const size of [FOLDED, UNFOLDED]) {
			await browser.size(size);
			// The list, and one plugin's own page.
			for (const path of [PLUGINS, "/-/pi.chrome?app=pi.chrome.plugins"]) {
				await opened.open(path);
				await browser.wait(`${hosted} && ${account} && document.querySelector("${HOME}") !== null`);
				const [bar, home, end] = [
					await browser.box("[data-title-bar]"),
					await browser.box(HOME),
					await browser.box("[data-title-bar] [data-account]"),
				];
				// All of the bar but its border.
				assert.ok(home.width >= 44 && home.height >= 43, JSON.stringify(home));
				assert.ok(home.x >= 0 && home.x + home.width <= end.x, JSON.stringify({ home, end }));
				assert.ok(home.y >= bar.y && home.y + home.height <= bar.y + bar.height, JSON.stringify({ home, bar }));
				// Beside the camera, and no further from it: the reported width of nothing would push it into the middle.
				const gap = size.width - end.x - end.width;
				assert.ok(end.width > 0 && gap >= CAMERA && gap <= CAMERA + 8, `gap: ${gap}`);
				assert.equal(
					await browser.evaluate(`document.querySelector("${HOME}").getAttribute("aria-label")`),
					"Home",
				);
			}
			await browser.click(HOME);
			await browser.wait(`location.pathname === "/" && document.body.textContent.includes("Craft anything")`);
			await browser.wait(`document.querySelector("${HOME}") === null && ${account}`);

			// Coding's sidebar leads Home itself.
			await opened.open(`/w/${await piOf(server)}?app=pi.coding.app`);
			await browser.wait(`${hosted} && ${account}`);
			assert.equal(await browser.evaluate(`document.querySelector("${HOME}")`), null);
		}

		// A page that isn't there is no dead end.
		await opened.open("/w/nowhere/at/all");
		await browser.wait(`document.querySelector("${HOME}") !== null`);

		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await opened.close(ctx);
	}
});

test("browser e2e: a browser keeps Pi's own Home mark alone", async () => {
	const opened = await open();
	try {
		await opened.open(PLUGINS);
		await opened.browser.wait(`document.querySelector("[data-title-bar-home]") !== null`);
		assert.equal(await opened.browser.evaluate(`document.querySelector("${HOME}")`), null);
		assert.deepEqual(opened.server.pageErrors, []);
	} finally {
		await opened.close(ctx);
	}
});

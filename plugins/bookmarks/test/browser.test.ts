// Headless Chromium E2E: configure X app, sign in via OAuth 2.0 PKCE, render rich bookmarks (photo, quote, hydrated
// X Article), start a first chat in the private Bookmarks library, and verify the model receives the post + photo
// without making any second bookmarks call to X.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { DESKTOP, openPage, owner, person } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { resetFieldProbe } from "../x-client.ts";
import { signIn } from "./signed-in.ts";
import { CLIENT, OTHER, photo, saved, standInX } from "./stand-in-x.ts";

const home = "/?app=pi.home.app";
const tile = "[data-bookmarks-tile]";
/** Another plugin's own tile after Coding: 1.11 keys it "tile", 1.12 by its part's name. */
const otherTile = '[data-app-tile]:not([data-app-tile="coding"])';

test("Chromium: on first run Bookmarks stays clear of the Coding-to-provider connector", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const opened = await openPage({ plugins: plugins("bookmarks"), as: owner, viewport: DESKTOP }, ctx);
	try {
		const { browser } = opened;
		await opened.open(home);
		await browser.wait(
			`document.querySelector('${otherTile}') && document.querySelector('[data-slot]') && document.querySelector('${tile}')`,
		);
		assert.equal(
			await browser.evaluate(
				`document.querySelector('${tile}').getBoundingClientRect().top >= document.querySelector('[data-slot]').getBoundingClientRect().bottom`,
			),
			true,
			"the launcher follows the provider setup on first run",
		);
		assert.deepEqual(browser.errors, []);
	} finally {
		await opened.close(ctx);
	}
});

test("Chromium: a viewer sees Coding and Learn on Home but not the private Bookmarks tile", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const opened = await openPage(
		{
			plugins: plugins("answer-actions", "learn", "bookmarks"),
			leaveOut: ["onboarding"],
			as: async (server) => person(server, { name: "Reader", in: [await piOf(server)], role: "viewer" }, ctx),
			viewport: DESKTOP,
		},
		ctx,
	);
	try {
		const { browser } = opened;
		await opened.open(home);
		await browser.wait(`document.querySelector('${otherTile}')?.textContent.includes('Learn')`);
		assert.match(await browser.text('[data-app-tile="coding"]'), /Coding/);
		assert.equal(await browser.evaluate(`document.querySelector('${tile}') === null`), true);
		await opened.open("/?app=chrisbyboston.bookmarks.app");
		await browser.wait(`document.body.textContent.includes('Bookmarks are private to admins')`);
		assert.deepEqual(browser.errors, []);
	} finally {
		await opened.close(ctx);
	}
});

test("Chromium: Home → Bookmarks, OAuth setup, rich feed, attached post & photo reach the model without a second X bookmarks call", async () => {
	const ctx = BACKGROUND_CONTEXT;
	resetFieldProbe();
	const x = await standInX();
	process.env.BOOKMARKS_X_STAND_IN = x.origin;
	x.dropArticleBodyWithNoteTweet = true;
	x.saved = [
		saved(
			"500",
			"Check this benchmark https://t.co/story https://t.co/quoted",
			{
				entities: {
					urls: [
						{
							url: "https://t.co/story",
							unwound_url: "https://example.org/story",
							display_url: "example.org/story",
						},
						{
							url: "https://t.co/quoted",
							expanded_url: "https://x.com/finnco/status/499",
							display_url: "x.com/finnco/status/499",
						},
					],
				},
				attachments: { media_keys: ["img500"] },
				referenced_tweets: [{ type: "quoted", id: "499" }],
				article: {
					title: "Benchmark Notes",
					cover_media: "cover",
					preview_text: "Short preview",
					plain_text: "Full hydrated article prose.",
				},
			},
			{
				media: [photo("img500", { alt_text: "A garden chart" }), photo("cover"), photo("quoted")],
				tweets: [
					{
						id: "499",
						author_id: OTHER.id,
						created_at: "2026-12-19T10:00:00.000Z",
						text: "Original quoted claim",
						attachments: { media_keys: ["quoted"] },
					},
				],
			},
			"Full hydrated article prose.",
		),
		saved(
			"498",
			"Second bookmark",
			{ attachments: { media_keys: ["clip"] } },
			{
				media: [
					{
						media_key: "clip",
						type: "video",
						preview_image_url: "https://pbs.twimg.com/media/still.png",
						variants: [{ content_type: "video/mp4", url: "https://video.twimg.com/ext_tw_video/clip.mp4?tag=1" }],
					},
				],
			},
		),
	];

	const requests: string[] = [];
	const model = createServer(async (req, res) => {
		let body = "";
		for await (const part of req) body += part;
		requests.push(body);
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(
			`data: ${JSON.stringify({
				id: "1",
				object: "chat.completion.chunk",
				choices: [{ index: 0, delta: { role: "assistant", content: "Verified response" }, finish_reason: "stop" }],
			})}\n\ndata: [DONE]\n\n`,
		);
	});
	await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));

	const opened = await openPage(
		{
			plugins: plugins("answer-actions", "fork-chat", "learn", "bookmarks"),
			leaveOut: ["onboarding"],
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport: DESKTOP,
		},
		ctx,
	);
	const { browser, server } = opened;

	async function waitFor(expr: string, label = expr) {
		for (let i = 0; i < 120; i += 1) {
			if (await browser.evaluate(`Boolean(${expr})`)) return;
			await sleep(75);
		}
		assert.fail(
			`timed out waiting for ${label}; body=${(await browser.text("body")).slice(0, 600)} errors=${browser.errors.join(",")}`,
		);
	}

	// An element with a URL can still be a broken image. Ask Chromium to decode both avatars, the cover and both photos.
	async function checkPictures(selector: string) {
		await waitFor(`document.querySelectorAll('${selector} img[src]').length === 5`, `pictures in ${selector}`);
		const decoded =
			await browser.evaluate(`Promise.all([...document.querySelectorAll('${selector} img')].map(async img => {
			img.loading = 'eager';
			await img.decode().catch(() => {});
			return new URL(img.src).origin === location.origin && img.complete && img.naturalWidth === 12 && img.naturalHeight === 8;
		}))`);
		assert.deepEqual(decoded, [true, true, true, true, true], `decoded pictures in ${selector}`);
	}

	try {
		await writeFile(
			join(server.dataDir, "models.json"),
			JSON.stringify({
				providers: {
					mock: {
						baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
						api: "openai-completions",
						apiKey: "none",
						models: [{ id: "mock-bookmarks", input: ["text", "image"] }],
					},
				},
			}),
		);

		await opened.open(home);
		await waitFor(`document.querySelector('${otherTile}')?.textContent.includes('Learn')`, "Learn tile");
		await waitFor(`document.querySelector('${tile}')`, "Bookmarks tile alongside Coding and Learn");
		assert.deepEqual(
			await browser.evaluate(
				`Array.from(document.querySelector('[data-app-tile="coding"]').parentElement.children, el => el.textContent)`,
			),
			["Coding", "Learn", "Bookmarks"],
		);
		assert.equal(x.asked.length, 0, "Home does not ask X for bookmarks");
		await browser.click(tile);
		await waitFor(`document.querySelector('[data-bookmarks-connect="needsApp"]')`, "needsApp connect screen");

		// Callback URL is displayed and matches Pi's OAuth callback route.
		const callbackShown = await browser.evaluate(`document.querySelector('code')?.textContent ?? ''`);
		assert.match(String(callbackShown), /\/x\/pi\.auth\/callback$/);

		// Enter Client ID and Client secret, then save.
		await browser.type('[data-bookmarks-field="clientId"]', CLIENT.clientId);
		await browser.type('[data-bookmarks-field="secret"]', CLIENT.secret);
		await browser.click("[data-bookmarks-save-app]");
		await waitFor(`document.querySelector('[data-bookmarks-sign-in]')`, "Sign in button after saving app");

		// Intercept window.open so the headless test can capture the authorize URL and complete the redirect via fetch.
		await browser.evaluate(`(() => {
			window.__openedSignInUrl = "";
			window.open = () => ({
				set opener(_) {},
				close() {},
				location: { set href(u) { window.__openedSignInUrl = u; } }
			});
		})()`);
		await browser.click("[data-bookmarks-sign-in]");
		await waitFor(
			`window.__openedSignInUrl && window.__openedSignInUrl.includes('/i/oauth2/authorize')`,
			"OAuth authorize URL",
		);
		const authUrl = String(await browser.evaluate(`window.__openedSignInUrl`));
		const callbackRes = await fetch(authUrl);
		assert.equal(callbackRes.status, 200);

		// Feed loads automatically with both bookmarks, photo, quote, and hydrated article.
		await waitFor(`document.querySelectorAll('[data-bookmark]').length === 2`, "2 bookmarks in feed");
		await checkPictures('[data-bookmark="500"]');
		assert.ok(x.media.includes("/media/cover.png?name=medium"));
		assert.ok(x.media.includes("/media/img500.png?name=medium"));
		assert.ok(x.media.includes("/media/quoted.png?name=medium"));
		// A media element has no Authorization header. The sign-in for one file must not authorize a different one.
		assert.equal(
			await browser.evaluate(`(async () => {
			const [avatar, cover] = document.querySelectorAll('[data-bookmark="500"] img');
			const other = new URL(cover.src);
			other.search = new URL(avatar.src).search;
			return (await fetch(other)).status;
		})()`),
			401,
		);
		await waitFor(`document.querySelector('[data-bookmark="498"] video[src][poster]')`, "video and poster");
		assert.deepEqual(
			await browser.evaluate(`(async () => {
			const video = document.querySelector('[data-bookmark="498"] video');
			const poster = new Image();
			poster.src = video.poster;
			await poster.decode();
			const range = start => fetch(video.src, { headers: { Range: 'bytes=' + start + '-' + (start + 3) } });
			const first = await range(0), seek = await range(10);
			video.muted = true;
			const decoded = new Promise(resolve => video.requestVideoFrameCallback((_, frame) => resolve(frame)));
			await video.play();
			const frame = await decoded;
			video.pause();
			return [poster.naturalWidth, first.status, seek.status, frame.width, frame.height];
		})()`),
			[12, 206, 206, 64, 36],
		);
		const readsAfterSignIn = x.asked.filter((req) => req.includes("/bookmarks")).length;
		assert.equal(readsAfterSignIn, 1);

		// Returning to Home restores one launcher. Opening it again shows the cached feed.
		await browser.click('[data-bookmarks-feed] button[aria-label="Home"]');
		await waitFor(`document.querySelectorAll('${tile}').length === 1`, "one Bookmarks tile after returning Home");
		assert.equal(x.asked.filter((req) => req.includes("/bookmarks")).length, readsAfterSignIn);
		await browser.click(tile);
		await waitFor(`document.querySelectorAll('[data-bookmark]').length === 2`, "bookmarks after reopening from Home");

		// Open post 500 in right pane; mention chip is inserted automatically.
		await browser.click('[data-bookmark="500"] > a');
		await waitFor(
			`document.querySelector('[data-bookmarks-new-chat="500"] [data-message]')?.textContent.includes('Ada Quill')`,
			"pre-populated post mention chip",
		);
		await checkPictures('[data-whole-post="500"]');
		await waitFor(
			`document.querySelector('[data-providers-model-trigger]')?.textContent.includes('mock-bookmarks')`,
			"model selected",
		);

		await browser.type("[data-message]", "Please check this claim.");
		await browser.enter();

		for (let i = 0; i < 120 && requests.length === 0; i += 1) await sleep(75);
		assert.ok(requests.length > 0, `expected model request; body=${(await browser.text("body")).slice(0, 600)}`);
		const payload = requests.find(
			(r) => r.includes("Please check this claim.") && r.includes("https://x.com/adaquill/status/500"),
		);
		assert.ok(payload, "model request includes user prompt and post URL");
		assert.ok(payload.includes("https://example.org/story"), "includes expanded link");
		assert.ok(payload.includes("Original quoted claim"), "includes quoted post");
		assert.ok(payload.includes("Full hydrated article prose."), "includes hydrated X Article body");
		assert.ok(payload.includes("A garden chart"), "includes photo alt text");
		assert.ok(payload.includes("data:image/png;base64,"), "includes fetched photo bytes");

		// Chat badge updates on the feed item, and no second bookmarks API call was made.
		await waitFor(`document.querySelector('[data-bookmark="500"] [data-chats="1"]')`, "chat count badge on feed");
		assert.equal(
			x.asked.filter((req) => req.includes("/bookmarks")).length,
			readsAfterSignIn,
			"starting a chat never calls X bookmarks API again",
		);
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
		assert.deepEqual(browser.errors, []);
	} finally {
		await opened.close(ctx);
		model.close();
		await x.close();
		delete process.env.BOOKMARKS_X_STAND_IN;
	}
});

test("Chromium: Refresh returns to the latest saves, even when the latest save is an older post", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const x = await standInX();
	process.env.BOOKMARKS_X_STAND_IN = x.origin;
	x.saved = Array.from({ length: 50 }, (_, i) => saved(String(900 - i), `Post ${i}`));
	const opened = await openPage(
		{ plugins: plugins("bookmarks"), leaveOut: ["onboarding"], as: owner, viewport: DESKTOP },
		ctx,
	);
	const { browser, server } = opened;
	const feed = `document.querySelector('[data-bookmarks-feed]')`;
	const first = `document.querySelector('[data-bookmark]')`;
	try {
		await signIn(server);
		await opened.open("/?app=chrisbyboston.bookmarks.app");
		await browser.wait(`${first}?.dataset.bookmark === '900'`);
		await browser.evaluate(`document.querySelectorAll('[data-bookmark]')[8].scrollIntoView({ block: 'center' })`);
		await browser.wait(`${feed}.scrollTop > 100`);

		// Simulate saving a years-old post and moving a deep bookmark back to the top on X.
		const again = x.saved.splice(34, 1)[0]!;
		x.saved.unshift(saved("10", "Just saved", { created_at: "2018-01-03T12:00:00Z" }), again);
		await browser.click("[data-bookmarks-refresh]");
		await browser.wait(
			`${first}?.dataset.bookmark === '10' && !document.querySelector('[data-bookmarks-refresh]').disabled`,
		);
		const visible = await browser.evaluate<string[]>(
			`Array.from(document.querySelectorAll('[data-bookmark]'), row => row.dataset.bookmark)`,
		);
		assert.ok(visible.length >= 30);
		assert.deepEqual(
			visible,
			x.saved.slice(0, visible.length).map((item) => item.tweet.id),
		);
		assert.equal(
			await browser.evaluate(`${feed}.scrollTop`),
			0,
			"the latest bookmark is in view, not above the scroll position",
		);
		assert.match(await browser.text("[data-bookmarks-feed] header"), /Latest saves first/);
		assert.match(await browser.text('[data-bookmark="10"]'), /Posted .*2018/);
		assert.deepEqual(server.errors, []);
		assert.deepEqual(browser.errors, []);
	} finally {
		await opened.close(ctx);
		await x.close();
		delete process.env.BOOKMARKS_X_STAND_IN;
	}
});

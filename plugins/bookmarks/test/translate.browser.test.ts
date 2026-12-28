// Headless Chromium: a Japanese post reads in English as it comes near the screen, its original a press away; the rest
// of the feed is left alone, and a model that fails leaves the post readable.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { DESKTOP, openPage, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { STAND_IN_MODEL, standInModel } from "../../../test-support/stand-in-model.ts";
import { signIn } from "./signed-in.ts";
import { OTHER, saved, standInX } from "./stand-in-x.ts";

test("Chromium: posts in another language read in the reader's own, with the original a press away", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const [x, model] = [await standInX(), await standInModel()];
	process.env.BOOKMARKS_X_STAND_IN = x.origin;
	const quoted = {
		id: "60",
		author_id: OTHER.id,
		created_at: "2026-12-19T10:00:00.000Z",
		text: "그냥 프린터로 뽑아라",
	};
	x.saved = [
		saved("50", "猫が好き #猫", { lang: "ja", entities: { hashtags: [{ tag: "猫" }] } }),
		saved(
			"49",
			"The original is worth reading",
			{ lang: "en", referenced_tweets: [{ type: "quoted", id: "60" }] },
			{ tweets: [quoted] },
		),
		...Array.from({ length: 24 }, (_, at) => saved(String(48 - at), `Post ${at}\n\n\n\n\n\n\n\n`, { lang: "en" })),
		saved("20", "遠くの投稿", { lang: "ja" }),
	];
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let fails = true;
	model.answer = async (asked) => {
		if (asked.includes("프린터")) return fails ? undefined : "<from>ko</from><p1>Just print it</p1>";
		if (asked.includes("遠く")) return "<from>ja</from><p1>A far post</p1>";
		await held;
		return "<from>ja</from><p1>I like cats ⟦1⟧</p1>";
	};
	const opened = await openPage(
		{
			plugins: [...plugins("bookmarks"), TEST_MODEL_PROVIDER, STAND_IN_MODEL],
			leaveOut: ["onboarding"],
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport: DESKTOP,
		},
		ctx,
	);
	const { browser, server } = opened;
	const at = (selector: string) => `document.querySelector('${selector}')`;
	const own = '[data-bookmark="50"] [data-translation]';
	const inner = '[data-bookmark="49"] [data-inner-post] [data-translation]';
	const press = (selector: string) => browser.click(`${selector} button`);
	try {
		await signIn(server);
		await testModelProvider(
			server,
			{ workspace: await piOf(server), by: { kind: "person", person: await ownerOf(server), name: "Owner" } },
			ctx,
		);
		await opened.open("/?app=chrisbyboston.bookmarks.app");

		// The original stands until the translation is there.
		await browser.wait(`${at(own)}?.dataset.translation === 'slow'`);
		assert.match(await browser.text(own), /Translating…[\s\S]*猫が好き/);
		release();
		await browser.wait(`${at(own)}?.dataset.translation === 'translated'`);
		assert.match(await browser.text(own), /Translated from Japanese · Show original\s*I like cats #猫/);
		assert.equal(
			await browser.evaluate(`${at(`${own} a`)}.href`),
			`https://x.com/hashtag/${encodeURIComponent("猫")}`,
		);
		await press(own);
		assert.match(await browser.text(own), /Show translation\s*猫が好き #猫/);
		assert.equal(
			await browser.evaluate("location.pathname.includes('/post/')"),
			false,
			"the button is no press on the post",
		);
		await press(own);
		assert.match(await browser.text(own), /I like cats/);

		// A post around a foreign one stays; a failure says so, keeps the words, and can be tried again.
		await browser.wait(`${at(inner)}?.dataset.translation === 'failed'`);
		assert.match(await browser.text(inner), /Couldn’t translate this post\. · Try again\s*그냥 프린터로 뽑아라/);
		assert.equal(
			await browser.evaluate(`${at('[data-bookmark="49"] [data-translation]')}.dataset.translation`),
			"same",
		);
		fails = false;
		await press(inner);
		await browser.wait(`${at(inner)}?.dataset.translation === 'translated'`);
		assert.match(await browser.text(inner), /Translated from Korean[\s\S]*Just print it/);

		// Far down the feed nothing is asked before the reader comes near.
		assert.equal(
			model.asked.some((asked) => asked.includes("遠く")),
			false,
		);
		await browser.evaluate(`${at('[data-bookmark="20"]')}.scrollIntoView()`);
		await browser.wait(`${at('[data-bookmark="20"] [data-translation]')}?.dataset.translation === 'translated'`);

		// On its own page, from what is kept.
		const asked = model.asked.length;
		await browser.evaluate(`${at('[data-bookmark="50"]')}.scrollIntoView()`);
		await browser.click('[data-bookmark="50"] > a');
		await browser.wait(`${at('[data-whole-post="50"] [data-translation]')}?.dataset.translation === 'translated'`);
		assert.match(await browser.text('[data-whole-post="50"]'), /I like cats/);
		assert.equal(model.asked.length, asked);
		assert.deepEqual(server.pageErrors, []);
		assert.deepEqual(browser.errors, []);
	} finally {
		release();
		await opened.close(ctx);
		await x.close();
		await model.close();
		delete process.env.BOOKMARKS_X_STAND_IN;
	}
});

// Posts in the reader's language on a real Pi Roam server, X and the model played by the test: what is asked, once,
// what is kept, and who may ask.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, type PersonId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	person,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { STAND_IN_MODEL, standInModel } from "../../../test-support/stand-in-model.ts";
import { AccountKindV2, type TranslationQuestion } from "../contract.ts";
import { accountOf, signIn, withAccount, withStore } from "./signed-in.ts";
import { OTHER, type StandInX, saved, standInX } from "./stand-in-x.ts";

const ctx = BACKGROUND_CONTEXT;

type World = {
	readonly server: TestServer;
	readonly owner: PersonId;
	readonly x: StandInX;
	readonly model: Awaited<ReturnType<typeof standInModel>>;
	readonly translate: (post: string, more?: Partial<TranslationQuestion>) => Promise<unknown>;
	readonly addModel: () => Promise<unknown>;
};

async function withWorld(use: (world: World) => Promise<void>) {
	const [x, model] = [await standInX(), await standInModel()];
	process.env.BOOKMARKS_X_STAND_IN = x.origin;
	let server: TestServer | undefined;
	try {
		server = await testServer({ plugins: [...plugins("bookmarks"), TEST_MODEL_PROVIDER, STAND_IN_MODEL] }, ctx);
		const at = server;
		const owner = await ownerOf(at);
		const pi = await piOf(at);
		await use({
			...{ server: at, owner, x, model },
			translate: (post, more = {}) =>
				withAccount(at, owner, (account, root) =>
					account.translate!({ post, part: "post", whole: false, to: "en", ...more }, root),
				),
			addModel: () =>
				testModelProvider(at, { workspace: pi, by: { kind: "person", person: owner, name: "Owner" } }, ctx),
		});
	} finally {
		await server?.close(ctx);
		await x.close();
		await model.close();
		delete process.env.BOOKMARKS_X_STAND_IN;
	}
}

test("e2e: a post is translated once for all who ask, with its links; quoted posts and Latin ones by X's word", async () => {
	await withWorld(async ({ server, x, model, translate, addModel }) => {
		x.saved = [
			saved(
				"1",
				"詳しくは https://t.co/a #猫",
				{
					lang: "ja",
					entities: {
						urls: [
							{ url: "https://t.co/a", expanded_url: "https://example.org/a", display_url: "example.org/a" },
						],
						hashtags: [{ tag: "猫" }],
					},
					referenced_tweets: [{ type: "quoted", id: "9" }],
				},
				{
					tweets: [
						{
							id: "9",
							author_id: OTHER.id,
							created_at: "2026-12-19T10:00:00.000Z",
							lang: "es",
							text: "Una maravilla",
						},
					],
				},
			),
			saved("2", "Plain English words", { lang: "en" }),
			saved("3", "Figured it was time", { lang: "fr" }),
			...["und", "zxx", "not a language"].map((lang, at) => saved(`4${at}`, "Words X can't place", { lang })),
		];
		await signIn(server);
		assert.ok(
			x.asked.some((asked) => /fields=[^&]*lang/.test(decodeURIComponent(asked))),
			"X is asked for the languages",
		);

		// Without a model provider there is nothing to ask, and nothing is kept in the way of asking later.
		assert.deepEqual(await translate("1"), { kind: "noModel" });
		await addModel();

		model.answer = (asked) =>
			asked.includes("Una maravilla")
				? "<from>es</from><p1>A marvel</p1>"
				: asked.includes("Figured")
					? "<from>en</from>"
					: "<from>ja</from>\n<p1>⟦3⟧ Details at ⟦1⟧</p1>";
		const [one, two] = await Promise.all([translate("1"), translate("1", { whole: true })]);
		const link = { text: "example.org/a", href: "https://example.org/a" };
		const tag = { text: "#猫", href: "https://x.com/hashtag/%E7%8C%AB" };
		assert.deepEqual(one, {
			kind: "translated",
			translation: { from: "ja", text: [tag, { text: " Details at " }, link] },
		});
		assert.deepEqual(two, one);
		assert.deepEqual(
			await translate("1", { whole: true }),
			one,
			"without a long article its own page shows the same",
		);
		assert.equal(model.asked.length, 1);
		assert.match(model.asked[0]!, /into English \(en\)/);
		assert.match(model.asked[0]!, /<p1>詳しくは ⟦1:example\.org\/a⟧ ⟦3:#猫⟧<\/p1>/);

		assert.deepEqual(await translate("1", { part: "quoted" }), {
			kind: "translated",
			translation: { from: "es", text: [{ text: "A marvel" }] },
		});
		assert.deepEqual(await translate("2"), { kind: "same" });
		for (const id of ["40", "41", "42"]) assert.deepEqual(await translate(id), { kind: "same" });
		assert.equal(model.asked.length, 2, "nobody is asked about a post in the reader's language");
		// X takes a short English post for French: the model knows better, and is asked once.
		assert.deepEqual([await translate("3"), await translate("3")], [{ kind: "same" }, { kind: "same" }]);
		assert.equal(model.asked.length, 3);
		assert.deepEqual(
			[await translate("2", { part: "answers" }), await translate("404")],
			[{ kind: "same" }, { kind: "same" }],
		);

		// Another reader's language is another translation.
		await translate("2", { to: "de" });
		assert.match(model.asked[3]!, /into German \(de\)/);
		await assert.rejects(translate("1", { to: "zxx" }));
		await assert.rejects(translate("1", { to: "no language" }));
		assert.equal(model.asked.length, 4);
	});
});

test("e2e: a model that fails, or loses a piece, leaves the post as it was, and is asked again next time", async () => {
	await withWorld(async ({ server, x, model, translate, addModel }) => {
		x.saved = [saved("1", "猫が好きです", { article: { title: "題名", plain_text: "字".repeat(900) } })];
		await signIn(server);
		await addModel();
		assert.deepEqual(await translate("1"), { kind: "failed" });
		model.answer = () => "<from>ja</from><p1>I like cats</p1>";
		assert.deepEqual(await translate("1"), { kind: "failed" }, "the article's pieces are missing");
		model.answer = () => "<from>ja</from><p1>I like cats</p1><p2>A title</p2><p3>Its text</p3>";
		const want = {
			kind: "translated",
			translation: { from: "ja", text: [{ text: "I like cats" }], article: { title: "A title", text: "Its text" } },
		};
		assert.deepEqual(await translate("1"), want);
		assert.ok(model.asked.at(-1)!.length < 3000, "the feed asks for an article's start");
		assert.deepEqual(await translate("1", { whole: true }), want);
		assert.ok(model.asked.at(-1)!.includes("字".repeat(900)), "its own page for all of it");
		assert.equal(model.asked.length, 4);
	});
});

test("e2e: a link that leads elsewhere since is never kept in a translation", async () => {
	await withWorld(async ({ server, x, model, translate, addModel }) => {
		const to = (address: string) => {
			x.saved = [
				saved("1", "詳しくは https://t.co/a", {
					entities: { urls: [{ url: "https://t.co/a", expanded_url: address, display_url: "example.org/a" }] },
				}),
			];
		};
		to("https://example.org/one");
		await signIn(server);
		await addModel();
		model.answer = () => "<from>ja</from><p1>Details at ⟦1⟧</p1>";
		assert.match(JSON.stringify(await translate("1")), /example\.org\/one/);
		to("https://example.org/two");
		const thing = await accountOf(server);
		await withStore(server, (store, root) => store.refresh({ thing, now: true }, root));
		assert.match(JSON.stringify(await translate("1")), /example\.org\/two/);
	});
});

test("e2e: only those who may read the bookmarks may have them translated, and pages of 0.1.3 still read them", async () => {
	await withWorld(async ({ server, owner, x, model, addModel }) => {
		x.saved = [saved("1", "猫が好き")];
		await signIn(server);
		await addModel();
		const workspace = await piOf(server);
		const viewer = await person(server, { name: "Cal", in: [workspace], role: "viewer" }, ctx);
		await assert.rejects(
			withAccount(server, viewer.person, (account, root) =>
				account.translate!({ post: "1", part: "post", whole: false, to: "en" }, root),
			),
		);
		assert.equal(model.asked.length, 0);
		const thing = await accountOf(server);
		const client = await server.client({ kind: "person", person: owner, name: "Owner" }, ctx);
		await client.root(
			async (root) => {
				const old = await root.get(AccountKindV2.contract, { workspace, thing });
				assert.equal((await old.post!({ id: "1" }, root))?.text[0]?.text, "猫が好き");
				assert.ok(await old.mediaUrl);
			},
			withAbortSignal(AbortSignal.timeout(8000), ctx),
		);
	});
});

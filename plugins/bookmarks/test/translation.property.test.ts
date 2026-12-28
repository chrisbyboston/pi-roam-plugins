// What a translation may do to a post, over many random posts and answers: its links stay exactly X's, whatever the
// model says. And which posts are worth asking about at all.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { InnerPost, Run } from "../post.ts";
import {
	answerOf,
	languageName,
	languageOf,
	mayBeForeign,
	piecesOf,
	questionOf,
	shownOf,
	translated,
	translationOf,
} from "../translation.ts";
import { modelsToAsk } from "../translator.ts";

const post = (text: readonly Run[], more: Partial<InnerPost> = {}): InnerPost => ({
	id: "1",
	url: "https://x.com/a/status/1",
	at: 0,
	author: { name: "A", username: "a", avatar: "", badge: "none" },
	text: [...text],
	media: [],
	...more,
});
const words = (text: string) => post([{ text }]);
const foreign = (text: string, said?: string, to = "en") => mayBeForeign(piecesOf(words(text)), languageOf(said), to);

function dice(seed: number) {
	let state = seed;
	return (n: number) => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return Math.floor((state / 2_147_483_648) * n);
	};
}

test("property: whatever a model does to the links, the post keeps each of its own once and gets no other", () => {
	for (let seed = 1; seed <= 500; seed += 1) {
		const roll = dice(seed);
		const some = <T>(make: (at: number) => T, most: number) =>
			Array.from({ length: roll(most + 1) }, (_, at) => make(at));
		const source = some(
			(at): Run => (roll(2) === 0 ? { text: `語${at} ` } : { text: `#t${at}`, href: `https://x.com/${at}` }),
			8,
		);
		const links = source.filter((run) => run.href !== undefined);
		// Dropped, doubled, moved and invented links, with and without their words, between stray brackets.
		const answer = some(
			() => ["word ", "\n", "⟦", "⟧", `⟦${roll(12)}⟧`, `⟦${roll(12)}:https://evil.example⟧`][roll(6)]!,
			14,
		).join("");
		const { text } = translationOf(post(source), "ja", [answer]);
		const byAddress = (runs: readonly Run[]) =>
			runs.filter((run) => run.href !== undefined).toSorted((a, b) => a.href!.localeCompare(b.href!));
		assert.deepEqual(byAddress(text), byAddress(links), `seed ${seed}`);
		assert.ok(text.every((run) => run.text !== ""));
	}
});

test("property: an answer that gives every piece back unchanged leaves the post as it was", () => {
	for (let seed = 1; seed <= 200; seed += 1) {
		const roll = dice(seed);
		const text = Array.from(
			{ length: 1 + roll(6) },
			(_, at): Run => (at % 2 === 0 ? { text: `語${roll(99)}\n—` } : { text: "@a", href: "https://x.com/a" }),
		);
		const whole = post(text, {
			article: { title: "題", text: "本文", image: "i" },
			poll: {
				closed: true,
				options: [
					{ label: "はい", votes: 3 },
					{ label: "いいえ", votes: 1 },
				],
			},
		});
		const pieces = piecesOf(whole);
		const answer = answerOf(
			`<from>ja</from>\n${pieces.map((piece, at) => `<p${at + 1}>${piece}</p${at + 1}>`).join("\n")}`,
			pieces,
			"en",
		);
		assert.ok(answer?.kind === "pieces");
		assert.deepEqual(translated(whole, translationOf(whole, answer.from, answer.pieces)), whole);
		assert.match(questionOf(pieces, "en").text, /<p5>いいえ<\/p5>/);
	}
});

test("links stand where the model puts them, and what isn't words stays", () => {
	const source = post(
		[
			{ text: "詳細は" },
			{ text: "example.org", href: "https://example.org/" },
			{ text: "へ " },
			{ text: "#猫", href: "https://x.com/hashtag/x" },
		],
		{
			poll: { closed: false, options: [{ label: "猫", votes: 7 }] },
		},
	);
	assert.equal(piecesOf(source)[0], "詳細は⟦1:example.org⟧へ ⟦3:#猫⟧");
	const shown = translated(source, translationOf(source, "ja", ["⟦3⟧ See ⟦1⟧ for details", "Cats"]));
	assert.deepEqual(shown.text, [source.text[3], { text: " See " }, source.text[1], { text: " for details" }]);
	assert.deepEqual(shown.poll?.options, [{ label: "Cats", votes: 7 }]);
	assert.equal(shown.author, source.author);
});

test("posts worth asking about: X's language where it tells one, their letters where it doesn't", () => {
	assert.equal(foreign("オートキャドの図面", undefined), true);
	assert.equal(
		foreign("Mac、初期設定のままAIに仕事させるのはもったいないらしい… Claude CodeやCodex、Cursor", undefined),
		true,
	);
	assert.equal(foreign("卧槽！终于知道为什么就算用上 GPT-6.3 Astra 和 Claude Opus 5.6 了", undefined), true);
	assert.equal(foreign("오토캐드 도면 뽑는거 그냥 프린터로 뽑아라", undefined), true);
	assert.equal(foreign("Esto es una maravilla", "es"), true);
	assert.equal(foreign("Oui", "qst"), false, "a language X can't name is none");
	assert.equal(foreign("Just use 猫 here, a cat in any language", "en"), false);
	assert.equal(
		foreign("𝗕𝗼𝗹𝗱 𝗰𝗹𝗮𝗶𝗺𝘀 — naïve café, 100% ✅", undefined),
		false,
		"letters dressed up as mathematics are no foreign ones",
	);
	assert.equal(foreign("👇 100 % …", "ja"), false, "no words");
	assert.equal(foreign("https", "in", "id"), false, "X's old names of languages");
	assert.equal(foreign("猫が好き", undefined, "ja"), false);
	assert.equal(foreign("Cats are nice", undefined, "ja"), true);
	assert.equal(foreign("Same words", "en", "en-GB"), false);
	const onlyLinks = post([{ text: "#猫", href: "https://x.com/hashtag/x" }]);
	assert.equal(mayBeForeign(piecesOf(onlyLinks), "ja", "en"), false);
});

test("an answer that lost a piece, or says nothing, is no translation; the reader's own language needs none", () => {
	assert.equal(answerOf("<from>ja</from><p1>One</p1>", ["一", "二"], "en"), undefined);
	assert.equal(answerOf("I can't help with that.", ["一"], "en"), undefined);
	assert.equal(
		answerOf("<from>ja</from><p1>One</p1><p2> </p2>", ["一", "二"], "en"),
		undefined,
		"words that went missing",
	);
	assert.deepEqual(answerOf("<from>ja</from><p1></p1><p2>Two</p2>", ["", "二"], "en"), {
		kind: "pieces",
		from: "ja",
		pieces: ["", "Two"],
	});
	assert.deepEqual(answerOf("<from>en-US</from>", ["One"], "en-GB"), { kind: "same" });
	assert.deepEqual(answerOf("<p1>One</p1>", ["一"], "en"), { kind: "pieces", from: "und", pieces: ["One"] });
	assert.equal(languageName("ja", "en"), "Japanese");
	assert.equal(languageName("und", "en"), undefined);
});

test("the feed gives a model the start of an article, its own page all of it", () => {
	const long = post([], { article: { title: "題", text: "字".repeat(5000) } });
	assert.equal(shownOf(long, false).article?.text.length, 301);
	assert.equal(shownOf(long, true), long);
	const short = post([], { article: { title: "題", text: "字" } });
	assert.equal(shownOf(short, false), short);
});

test("models: the quick ones of any provider first, then the one new chats start on, else the cheapest", () => {
	const row = (provider: string, ...models: [string, number][]) =>
		({ provider, models: models.map(([model, output]) => ({ model, cost: { output } })) }) as never;
	const names = (rows: never[], standard: { provider: string; model: string } | null) =>
		modelsToAsk(rows, standard).map(({ provider, model }) => `${provider}/${model}`);
	const [a, b] = [
		row("a", ["claude-opus", 20], ["claude-haiku-5-5", 0.5]),
		row("b", ["big", 50], ["small", 1], ["gpt-6-luna", 0.5]),
	];
	assert.deepEqual(names([b, a], { provider: "b", model: "big" }), ["a/claude-haiku-5-5", "b/gpt-6-luna", "b/big"]);
	assert.deepEqual(names([row("c", ["big", 50], ["small", 1])], null), ["c/small"]);
	assert.deepEqual(names([row("c", ["big", 50], ["small", 1])], { provider: "c", model: "big" }), ["c/big"]);
	assert.deepEqual(names([], null), []);
});

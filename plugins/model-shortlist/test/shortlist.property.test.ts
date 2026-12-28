// What a picker lists, for any offer, shortlist and choice.

import assert from "node:assert/strict";
import { test } from "node:test";
import { found, gone, listed, shortlisted, toggled } from "../shortlist.ts";

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type Named = { readonly provider: string; readonly model: string };
type Row = { readonly provider: string; readonly name: string; readonly models: readonly { readonly model: string }[] };
const keyOf = ({ provider, model }: Named) => `${provider}/${model}`;
const keysOf = (rows: readonly Row[]) =>
	rows.flatMap(({ provider, models }) => models.map(({ model }) => keyOf({ provider, model })));

test("property: a picker lists the shortlisted models offered and the choice made, or everything when that is nothing", () => {
	const rng = mulberry32(20261226);
	const some = <T>(from: readonly T[], chance: number) => from.filter(() => rng() < chance);
	const providers = ["one", "two", "three"];
	// The same model ids at every provider: an entry names one provider's model, never another's.
	const ids = ["a", "b", "c", "d"];
	const every = providers.flatMap((provider) => ids.map((model) => ({ provider, model })));
	const seen = { all: 0, some: 0 };
	for (let i = 0; i < 2000; i += 1) {
		const rows: Row[] = some(providers, 0.8).map((provider) => ({
			provider,
			name: provider,
			models: some(ids, 0.7).map((model) => ({ model })),
		}));
		const shortlist = some(every, rng() * 0.5);
		const chosen = rng() < 0.3 ? null : every[Math.floor(rng() * every.length)]!;
		const offered = keysOf(rows);
		const wanted = new Set(shortlist.map(keyOf));
		const result = shortlisted(rows, shortlist, chosen);
		if (!offered.some((key) => wanted.has(key))) {
			assert.equal(result, rows, "the same rows: nothing to draw again");
			seen.all += 1;
			continue;
		}
		seen.some += 1;
		assert.deepEqual(
			keysOf(result),
			offered.filter((key) => wanted.has(key) || (chosen !== null && key === keyOf(chosen))),
		);
		assert.ok(
			result.every((row) => row.models.length > 0 && row.name === row.provider),
			"no empty provider, the rest of a row kept",
		);
		// What is on the shortlist is offered or gone, never both or neither.
		assert.equal(
			gone(rows, shortlist).length + shortlist.filter((one) => offered.includes(keyOf(one))).length,
			shortlist.length,
		);
	}
	assert.ok(seen.all > 100 && seen.some > 100, JSON.stringify(seen));
});

test("property: ticking puts a model on once, unticking takes it off, and the others stay in order", () => {
	const rng = mulberry32(7);
	const every = ["one", "two"].flatMap((provider) => ["a", "b", "c"].map((model) => ({ provider, model })));
	let list: ReturnType<typeof toggled> = [];
	for (let i = 0; i < 1000; i += 1) {
		const named = every[Math.floor(rng() * every.length)]!;
		const on = rng() < 0.5;
		const others = list.filter((one) => keyOf(one) !== keyOf(named));
		list = toggled(list, named, on);
		assert.equal(listed(list, named), on);
		assert.deepEqual(
			list.filter((one) => keyOf(one) !== keyOf(named)),
			others,
		);
		assert.equal(new Set(list.map(keyOf)).size, list.length);
	}
});

test("a search finds models by any words of their name, id and provider", () => {
	const texts = ["GPT-5.2 Codex", "gpt-5.2-codex", "OpenAI"];
	for (const query of ["", "gpt", "openai 5.2", "CODEX gpt"]) assert.ok(found(query, ...texts), query);
	for (const query of ["opus", "gpt opus"]) assert.ok(!found(query, ...texts), query);
});

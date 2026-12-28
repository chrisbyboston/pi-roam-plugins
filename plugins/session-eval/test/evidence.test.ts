// What of a result is shown, and how a model reads a large one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pager, toJson } from "../evidence.ts";
import { PAGE } from "../inspect-contract.ts";

test("nothing is left out silently: reasoning and every field stay, opaque bytes say what they were", () => {
	const shown = JSON.parse(
		toJson({
			model: [
				{ type: "thinking", thinking: "because of the port", thinkingSignature: "abcd" },
				{ type: "redacted_thinking", data: "abcdef" },
				{ type: "toolCall", arguments: { headers: "x-trace: 1", password: "asked for", signature: "v1" } },
				{ type: "image", mimeType: "image/png", data: "AAAA" },
			],
			thinking: "medium",
			seq: 7n,
		}),
	);
	assert.deepEqual(shown, {
		model: [
			{ type: "thinking", thinking: "because of the port", thinkingSignature: "[provider data: 4 characters]" },
			{ type: "redacted_thinking", data: "[provider data: 6 characters]" },
			{ type: "toolCall", arguments: { headers: "x-trace: 1", password: "asked for", signature: "v1" } },
			{ type: "image", mimeType: "image/png", data: "[image: 3 bytes]" },
		],
		thinking: "medium",
		seq: "7",
	});
});

test("a model's pages are all of one reading, a script gets the value", async () => {
	const page = pager();
	let readings = 0;
	// A running session: every reading differs, also in length.
	const read = async () =>
		toJson({ reading: ++readings, body: `${readings} "quoted" \n 🪶`.repeat(PAGE / 3 + readings) });
	let joined = "";
	for (let offset: number | null = 0; offset !== null; ) {
		const { text, value } = await page({ view: "trace" }, offset, "model", read);
		assert.ok(text.length <= PAGE);
		assert.deepEqual(JSON.parse(text), value);
		assert.ok(value.fragment.length > 0 && value.fragment.isWellFormed());
		joined += value.fragment;
		offset = value.nextOffset;
	}
	assert.equal(JSON.parse(joined).reading, 1);
	// From the start again is a new reading, and so is a script's.
	assert.match((await page({ view: "trace" }, 0, "model", read)).value.fragment, /^\{"reading":2/);
	assert.equal((await page({ view: "trace" }, 0, "tools", read)).value.reading, 3);
	// Other queries' results in between don't mix.
	assert.equal((await page({ view: "usage" }, 0, "model", async () => "[1]")).text, "[1]");
	assert.ok((await page({ view: "trace" }, 10, "model", read)).value.fragment);
	assert.equal(readings, 3);
});

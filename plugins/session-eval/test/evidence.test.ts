// What of a result is shown, and how a model reads a large one.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolResultMessage } from "@earendil-works/pi-roam/v1/worker";
import { pager, toJson } from "../evidence.ts";
import { PAGE } from "../inspect-contract.ts";
import { failureOf, textsOf } from "../steps.ts";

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
	// A page of a reading that is gone is refused: another reading's would join into nonsense.
	await assert.rejects(() => pager()({ view: "trace" }, 10, "model", read), /from the start/);
	assert.equal(readings, 3);
});

test("a nested call's arguments show, whichever way its tool recorded it", () => {
	const base = { role: "toolResult", toolCallId: "a", content: [], isError: false, timestamp: 1 } as const;
	const failed = { name: "read", status: "error", error: "not found" } as const;
	const results = [
		{ ...base, toolName: "codemode", details: { calls: [{ id: 1, ...failed, args: '{"path":"fig-204.md"}' }] } },
		{
			...base,
			toolName: "batch",
			nestedCalls: { complete: true, calls: [{ id: "a/1", ...failed, arguments: { path: "fig-204.md" } }] },
		},
	] as unknown as ToolResultMessage[];
	for (const result of results) {
		assert.match(failureOf(result)!.nested[0]!.args!, /fig-204/, result.toolName);
		assert.ok(
			textsOf(result).some(({ text }) => text.includes("fig-204")),
			result.toolName,
		);
	}
});

// The chat up to an answer: found by the answer's time across pages, and as text that never exceeds its room.

import assert from "node:assert/strict";
import { test } from "node:test";
import { answerAt, chatText } from "../contract.worker.ts";

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randomInt(rng: () => number, min: number, max: number): number {
	return min + Math.floor(rng() * (max - min + 1));
}

test("property: chatText omits system/thinking and preserves user/assistant/tool text", () => {
	const rng = mulberry32(0x5ec7_0123);
	for (let trial = 0; trial < 150; trial += 1) {
		const secretThinking = `SECRET_THINK_${trial}`;
		const secretSystem = `SECRET_SYS_${trial}`;
		const userText = `USER_MSG_${trial}_${randomInt(rng, 1, 999)}`;
		const assistantText = `ASST_MSG_${trial}_${randomInt(rng, 1, 999)}`;
		const toolText = `TOOL_OUT_${trial}_${randomInt(rng, 1, 999)}`;

		const text = chatText([
			{ model: [{ role: "system", content: secretSystem, timestamp: 1 }] as never },
			{ model: [{ role: "user", content: [{ type: "text", text: userText }], timestamp: 2 }] as never },
			{
				model: [
					{
						role: "assistant",
						content: [
							{ type: "thinking", thinking: secretThinking },
							{ type: "text", text: assistantText },
							{ type: "toolCall", id: "c1", name: "read", arguments: { path: "src/app.ts" } },
						],
						timestamp: 3,
					},
				] as never,
			},
			{
				model: [
					{
						role: "toolResult",
						toolCallId: "c1",
						toolName: "read",
						content: [{ type: "text", text: toolText }],
						isError: false,
						timestamp: 4,
					},
				] as never,
			},
		]);

		assert.equal(text.includes(secretThinking), false, "thinking block leaked into serialized handoff");
		assert.equal(text.includes(secretSystem), false, "system prompt leaked into serialized handoff");
		assert.ok(text.includes(`[User]: ${userText}`));
		assert.ok(text.includes(`[Assistant]: ${assistantText}`));
		assert.ok(text.includes("[Tool call: read("));
		assert.ok(text.includes(`[Tool result (read)]: ${toolText}`));
		assert.ok(text.indexOf(userText) < text.indexOf(assistantText));
		assert.ok(text.indexOf(assistantText) < text.indexOf(toolText));
	}
});

test("property: a chat too long to send keeps every word said, and gives up tool output first", () => {
	const rng = mulberry32(77);
	let shortenedChats = 0;
	for (let trial = 0; trial < 200; trial++) {
		const max = randomInt(rng, 6_000, 40_000);
		const said: string[] = [];
		const entries = Array.from({ length: randomInt(rng, 3, 12) }, (_, index) => {
			if (index % 3 === 1) {
				const content = [{ type: "text", text: "log ".repeat(randomInt(rng, 1, 9_000)) }];
				return { model: [{ role: "toolResult", toolName: "bash", content }] };
			}
			const words = `said-${trial}-${index} ${"word ".repeat(randomInt(rng, 0, 40))}`.trim();
			said.push(words);
			const call = { type: "toolCall", name: "write", arguments: { text: "x".repeat(randomInt(rng, 0, 30_000)) } };
			if (index % 3 === 2) return { model: [{ role: "assistant", content: [{ type: "text", text: words }, call] }] };
			return { model: [{ role: "user", content: words }] };
		}) as never;
		const whole = chatText(entries);
		const sent = chatText(entries, max);
		assert.ok(sent.length <= max, `trial ${trial}: ${sent.length} > ${max}`);
		for (const words of said) assert.ok(sent.includes(words), `trial ${trial} lost: ${words.slice(0, 30)}`);
		if (whole.length <= max) assert.equal(sent, whole, "nothing is left out of a chat that fits");
		else shortenedChats++;
	}
	assert.ok(shortenedChats > 50 && shortenedChats < 200, `${shortenedChats} shortened`);
});

test("words alone too long keep the start, where the rules are, and the end, where the work is", () => {
	const entries = Array.from({ length: 400 }, (_, index) => ({
		model: [{ role: "user", content: `turn ${index} ${"words ".repeat(20)}` }],
	})) as never;
	const sent = chatText(entries, 10_000);
	assert.ok(sent.length <= 10_000 && sent.length > 9_000);
	assert.ok(sent.startsWith("[User]: turn 0 ") && sent.includes("turn 399 ") && sent.includes("characters left out"));
});

test("property: answerAt finds the newest answer of that time, on whichever page, and only an answer", async () => {
	const rng = mulberry32(0x41);
	let found = 0;
	for (let trial = 0; trial < 200; trial++) {
		const entries = Array.from({ length: randomInt(rng, 0, 300) }, (_, id) => {
			const role = rng() < 0.5 ? "assistant" : "user";
			return {
				id,
				kind: role === "assistant" ? "pi.assistant" : "pi.user",
				model: [{ role, timestamp: randomInt(rng, 0, 60) }],
			};
		});
		const conversation = {
			entries: async (_query: unknown, size: number, cursor: number | undefined) => {
				const from = cursor ?? 0;
				const newestFirst = [...entries].reverse();
				return {
					items: newestFirst.slice(from, from + size),
					next: from + size < entries.length ? from + size : undefined,
				};
			},
		};
		const at = randomInt(rng, 0, 60);
		const expected = entries.findLast(({ kind, model }) => kind === "pi.assistant" && model[0]!.timestamp === at)?.id;
		assert.equal(await answerAt(conversation as never, at, undefined as never), expected);
		if (expected !== undefined) found++;
	}
	assert.ok(found > 50 && found < 200, `${found} found`);
});

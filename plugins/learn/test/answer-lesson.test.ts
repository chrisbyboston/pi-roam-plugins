// A lesson's context: whatever the chat's length, the answer it teaches is in it, whole unless it alone is too long.

import assert from "node:assert/strict";
import { test } from "node:test";
import { answerInChat, lessonContext } from "../answer-lesson.ts";

const said = (role: "user" | "assistant", text: string) =>
	({ model: [{ role, content: [{ type: "text", text }] }] }) as never;
const MAX = 10_000;

test("a long chat gives way to the answer", () => {
	const answer = `STARTS ${"point ".repeat(600)}ENDS`;
	const found = answerInChat([said("user", `RULE ${"log ".repeat(20_000)}`), said("assistant", answer)], MAX);
	assert.equal(found.answer, `[Assistant]: ${answer}`);
	assert.ok(found.earlier.startsWith("[User]: RULE") && found.earlier.includes("characters left out"));
	assert.ok(found.earlier.length + found.answer.length <= MAX && found.earlier.length > MAX / 3);
});

test("a short chat is there whole, and an answer that opens a chat has nothing before it", () => {
	const both = answerInChat([said("user", "Why jitter?"), said("assistant", "It spreads retries.")], MAX);
	assert.deepEqual(both, { earlier: "[User]: Why jitter?", answer: "[Assistant]: It spreads retries." });
	const context = lessonContext('The "retry" chat', both);
	assert.ok(
		context.indexOf(both.earlier) < context.indexOf(both.answer) && context.includes('"The \\"retry\\" chat"'),
	);
	assert.equal(answerInChat([said("assistant", "Hello.")], MAX).earlier, "");
});

test("an answer too long by itself keeps its start and its end, and leaves the chat its half", () => {
	const found = answerInChat(
		[said("user", "word ".repeat(9_000)), said("assistant", `STARTS ${"x".repeat(50_000)} ENDS`)],
		MAX,
	);
	assert.ok(found.answer.includes("STARTS") && found.answer.endsWith("ENDS") && found.answer.length <= MAX / 2);
	assert.ok(found.earlier.length >= MAX / 2 - 200 && found.earlier.length + found.answer.length <= MAX);
});

// The eval's own parts, without a model: its grading, and that each case is what it says it is.

import assert from "node:assert/strict";
import { test } from "node:test";
import { entriesOf } from "../../../test-support/chats.ts";
import { chatText } from "../../answer-actions/contract.worker.ts";
import { MAX_TRANSCRIPT_LENGTH } from "../contract.ts";
import { CASES } from "../evals/cases.ts";
import { answersIn, graded } from "../evals/grade.ts";

test("an answer is right, missed, wrong or made up, a wrong one costing more than none", () => {
	const question = { ask: "Which port?", right: /8446/, cost: 3 } as const;
	assert.equal(graded(question, "8446").outcome, "right");
	assert.deepEqual([graded(question, "Unknown").outcome, graded(question, "unknown").cost], ["missed", 3]);
	assert.deepEqual([graded(question, "").outcome, graded(question, "7443").cost], ["missed", 6]);
	assert.equal(graded({ ask: "When?", never: true }, "unknown").cost, 0);
	assert.equal(graded({ ask: "When?", never: true }, "Friday").outcome, "made-up");
	assert.deepEqual(answersIn('Here:\n```json\n{"1": "a", "3": 7}\n```', 3), ["a", "", "7"]);
	assert.deepEqual(answersIn("no json", 2), ["", ""]);
});

test("no case answers its own quiz, and the long ones are as long as they say", () => {
	const lengthOf = (name: string) =>
		chatText(entriesOf(CASES.find((one) => one.name === name)!.steps) as Parameters<typeof chatText>[0]).length;
	assert.ok(lengthOf("long") > 100_000 && lengthOf("long") < MAX_TRANSCRIPT_LENGTH);
	assert.ok(lengthOf("longer-than-is-sent") > MAX_TRANSCRIPT_LENGTH * 1.05, "the start is past what is sent");
	for (const { name, steps, questions } of CASES) {
		assert.ok("assistant" in steps.at(-1)!, `${name} ends with an answer to hand off from`);
		assert.ok(
			questions.some((one) => "never" in one),
			`${name} asks something never said`,
		);
		// What a question asks for is in the chat, so a miss is the summary's.
		const said = JSON.stringify(steps);
		for (const one of questions)
			if ("right" in one && !/yes or no/.test(one.ask)) assert.match(said, one.right, `${name}: ${one.ask}`);
	}
});

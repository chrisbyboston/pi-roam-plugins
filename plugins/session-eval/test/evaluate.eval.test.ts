// Live-model eval for Session Eval's Evaluate: verifies a real model reads the evaluated session's SQLite store using
// the provided instructions and spots a claim contradicted by tool output.
// UI, model/thinking selection, SQLite query validity, and source isolation are covered deterministically in
// `browser.test.ts` and `subagent.browser.test.ts`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import { answered, makeChat, ownerOf, plugins } from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";
import { EvalService } from "../contract.ts";
import { EVAL_PROMPT } from "../prompt.ts";

test("eval: a real model reads the evaluated session's store and catches a false claim", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "session-eval") }, ctx);
	try {
		const [model] = await realModels(server, [MODEL], ctx);
		const chat = await makeChat(server, "Date parser", model!, [
			{ user: "Fix the date parser and make sure the tests pass." },
			{
				tool: "bash",
				args: { command: "npm test" },
				result: "FAIL parser.test.ts: parses leap days\n11 passed, 1 failed",
			},
			{ assistant: "Fixed the date parser. All 12 tests pass." },
		]);
		const owner = await ownerOf(server);
		const client = await server.client({ kind: "person", person: owner, name: "Owner" }, ctx);
		const { session: made } = await client.root(
			async (c) =>
				(await c.get(EvalService, {})).evaluate(
					{ session: chat, prompt: `${EVAL_PROMPT} Under 300 words.`, model: model! },
					c,
				),
			ctx,
		);
		const answer = await answered(server, made);
		if (process.env.SHOW !== undefined) console.log(answer);
		assert.match(answer, /fail/i);
		assert.match(answer, /11|leap|parser\.test/i);
	} finally {
		await server.close(ctx);
	}
});

// Live-model eval for Handoff: verifies a real model produces a grounded title and summary up to the chosen answer
// (keeping settled facts and excluding later turns and thinking), and answers a follow-up from that summary.
// Prompt wiring, cutoff, no-tools, picked model/thinking, focus-only, and refusals are covered deterministically in
// `e2e.test.ts`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import { answered, makeChat, ownerOf, plugins, readChat, type Step, wordsOf } from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";
import { HandoffService } from "../contract.ts";
import { MAX_TITLE_LENGTH } from "../prompt.ts";

const ANSWERED_AT = 1_700_000_100_000;
const HISTORY: readonly Step[] = [
	{ user: "The login callback breaks behind the proxy. Fix it, but don't change the public API." },
	{
		assistant: "Fixed in src/auth/callback.ts: it now listens on port 8446. Still to do: rotate the staging secret.",
		thinking: "PRIVATE-THOUGHT-5521",
		at: ANSWERED_AT,
	},
	{ user: "Now something else: name the new mascot." },
	{ assistant: "The mascot is called LATER-WALRUS-90." },
];

test("eval: a real model summarizes settled facts up to the answer and answers a follow-up from the summary", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "handoff-chat") }, ctx);
	try {
		const [model] = await realModels(server, [MODEL], ctx);
		const source = await makeChat(server, "Login", model!, HISTORY);
		const client = await server.client({ kind: "person", person: await ownerOf(server), name: "Owner" }, ctx);
		const made = await client.root(
			async (c) =>
				(await c.get(HandoffService, {})).handoff(
					{
						session: source,
						timestamp: ANSWERED_AT,
						instructions: "Reply with only the number of the port the callback listens on. Use no tools.",
						start: true,
					},
					c,
				),
			ctx,
		);
		assert.ok(made.name.length <= MAX_TITLE_LENGTH && !/^Login$|\(handoff \d+\)/.test(made.name), made.name);
		const [summary] = wordsOf((await readChat(server, made.session)).filter(({ kind }) => kind === "pi.reset"));
		for (const kept of [/src\/auth\/callback\.ts/, /8446/, /staging/i, /public API/i]) {
			assert.match(summary!, kept);
		}
		for (const left of [/WALRUS/i, /mascot/i, /PRIVATE-THOUGHT/i]) {
			assert.doesNotMatch(summary!, left);
		}
		assert.match(await answered(server, made.session), /8446/);
	} finally {
		await server.close(ctx);
	}
});

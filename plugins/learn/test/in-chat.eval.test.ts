// Live-model eval for Learn beside a chat: verifies a real tutor model explains the chosen answer's topic.
// Layout, history cutoff, steps side-view, Fork, reuse, Learn app, and subagent wiring are covered deterministically
// in `in-chat.browser.test.ts`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import { answered, makeChat, ownerOf, plugins } from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";
import { LessonService } from "../contract.ts";

const AT = 1_700_000_010_000;

test("eval: a real tutor model teaches the chosen answer's topic", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "learn") }, ctx);
	try {
		const [model] = await realModels(server, [MODEL], ctx);
		const chat = await makeChat(server, "Retry storms", model!, [
			{ user: "Why did the queue melt down last night?" },
			{
				assistant: "Every worker of heron-6612 retried at once, so each wave hit the queue together. Add jitter.",
				at: AT,
			},
			{ user: "And the disk alert?" },
			{ assistant: "Unrelated: log rotation was off on osprey-9034.", at: AT + 5000 },
		]);
		const owner = await ownerOf(server);
		const client = await server.client({ kind: "person", person: owner, name: "Owner" }, ctx);
		const { lesson } = await client.root(
			async (c) => (await c.get(LessonService, {})).teach({ session: chat, timestamp: AT }, c),
			ctx,
		);
		const answer = await answered(server, lesson);
		assert.match(answer, /retr|jitter|queue/i);
	} finally {
		await server.close(ctx);
	}
});

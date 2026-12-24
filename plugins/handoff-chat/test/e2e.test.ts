// Handoff on a real Pi Roam server with a real model (`test-support/real-models.ts`): the new chat starts from a summary
// that holds what was settled, nothing said after the answer or thought in private, and the old chat stays as it was.
// How good summaries are is `evals/`' question; here only what any summary worth having gets right.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BACKGROUND_CONTEXT, type PersonId, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { chatNames, makeChat, ownerOf, plugins, readChat, type Step, wordsOf } from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";
import { HandoffService } from "../contract.ts";

const ctx = BACKGROUND_CONTEXT;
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

let server: TestServer;
let model: Awaited<ReturnType<typeof realModels>>[number];
let source: SessionId;

before(async () => {
	server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "handoff-chat") }, ctx);
	[model] = (await realModels(server, [MODEL], ctx)) as [typeof model];
	source = await makeChat(server, "Login", model, HISTORY);
});
after(() => server?.close(ctx));

/** Hands `source` off as `person`. */
async function handOff(person: PersonId, timestamp: number) {
	const client = await server.client({ kind: "person", person }, ctx);
	return client.root(async (c) => (await c.get(HandoffService, {})).handoff({ session: source, timestamp }, c), ctx);
}

test("e2e: a handoff starts a chat from what the old one settled up to that answer", async () => {
	const made = await handOff(await ownerOf(server), ANSWERED_AT);
	assert.equal(made.name, "Login (handoff 1)");

	const entries = await readChat(server, made.session);
	assert.deepEqual(entries.map(({ kind }) => kind), ["pi.reset"]);
	const [summary] = wordsOf(entries) as [string];
	for (const kept of [/src\/auth\/callback\.ts/, /8446/, /staging/i, /public API/i]) assert.match(summary, kept);
	for (const left of [/WALRUS/i, /mascot/i, /PRIVATE-THOUGHT/i]) assert.doesNotMatch(summary, left);

	// The summarizer had nothing to act with: no tools were ever described to it.
	const helpers = await Promise.all(
		Array.from({ length: 20 }, (_, key) => readChat(server, made.session, String(key + 1) as ConversationKey).catch(() => [])),
	);
	const [asked] = helpers.filter((read) => read.some(({ kind }) => kind === "pi.harness.input"));
	assert.ok(asked, "the summary's own conversation");
	assert.ok(!JSON.stringify(asked).includes("codemode"), "no tools offered");

	assert.deepEqual(wordsOf(await readChat(server, source)).length, HISTORY.length, "the old chat is as it was");
});

test("e2e: a refused handoff makes no chat", async () => {
	const before = await chatNames(server);
	await assert.rejects(() => handOff("00000000-0000-4000-8000-000000000002" as PersonId, ANSWERED_AT));
	const owner = await ownerOf(server);
	await assert.rejects(() => handOff(owner, 999), /could not find that answer/);
	assert.deepEqual(await chatNames(server), before);
	assert.deepEqual(server.errors, []);
});

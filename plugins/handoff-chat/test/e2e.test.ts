// Handoff on a real Pi Roam server with a real model (`test-support/real-models.ts`): the new chat starts from a summary
// that holds what was settled, nothing said after the answer or thought in private, under a title of its own, on the
// model picked and at work on what was asked, and the old chat stays as it was.
// How good summaries are is `evals/`' question; here only what any summary worth having gets right.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
	BACKGROUND_CONTEXT,
	callerKeyOf,
	type PersonId,
	type SessionId,
	type Static,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import {
	answered,
	chatNames,
	makeChat,
	ownerOf,
	plugins,
	readChat,
	type Step,
	wordsOf,
} from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";
import { type HandoffRequest, HandoffService } from "../contract.ts";
import { MAX_TITLE_LENGTH } from "../prompt.ts";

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

/** What a handoff takes besides the chat and the answer. */
type Asked = Omit<Static<typeof HandoffRequest>, "session" | "timestamp">;

/** Hands `source` off as `person`. */
async function handOff(person: PersonId, timestamp: number, asked: Asked = {}) {
	const client = await server.client({ kind: "person", person, name: "Owner" }, ctx);
	return client.root(
		async (c) => (await c.get(HandoffService, {})).handoff({ session: source, timestamp, ...asked }, c),
		ctx,
	);
}

/** The model `session` runs on. */
async function modelOf(session: SessionId) {
	const callerKey = callerKeyOf({ kind: "person", person: await ownerOf(server) });
	return server.host.root(async (root) => {
		const thing = (await root.get(SessionAccess, { session, callerKey })).answer.value!.agentThing;
		return (await root.get(AgentKind.contract, { workspace: session, thing: thing as never })).model.value;
	}, ctx);
}

test("e2e: a handoff starts a chat from what the old one settled up to that answer", async () => {
	const made = await handOff(await ownerOf(server), ANSWERED_AT);
	// Named by the summary's title, not after the chat it came from.
	assert.ok(made.name.length <= MAX_TITLE_LENGTH && !/^Login$|\(handoff \d+\)/.test(made.name), made.name);
	assert.ok((await chatNames(server)).includes(made.name), "the chat has the name answered");

	const entries = await readChat(server, made.session);
	assert.deepEqual(
		entries.map(({ kind }) => kind),
		["pi.reset"],
		"it waits for its first message",
	);
	assert.deepEqual(await modelOf(made.session), model, "it runs on the old chat's model");
	const [summary] = wordsOf(entries) as [string];
	assert.doesNotMatch(summary, /^\W*title\b/i, "the title is the chat's name, not in the summary");
	for (const kept of [/src\/auth\/callback\.ts/, /8446/, /staging/i, /public API/i]) assert.match(summary, kept);
	for (const left of [/WALRUS/i, /mascot/i, /PRIVATE-THOUGHT/i]) assert.doesNotMatch(summary, left);

	// The summarizer had nothing to act with: no tools were ever described to it.
	const helpers = await Promise.all(
		Array.from({ length: 20 }, (_, key) =>
			readChat(server, made.session, String(key + 1) as ConversationKey).catch(() => []),
		),
	);
	const [asked] = helpers.filter((read) => read.some(({ kind }) => kind === "pi.harness.input"));
	assert.ok(asked, "the summary's own conversation");
	assert.ok(!JSON.stringify(asked).includes("codemode"), "no tools offered");

	assert.deepEqual(wordsOf(await readChat(server, source)).length, HISTORY.length, "the old chat is as it was");
});

test("e2e: asked to start, the new chat works on what the person typed, on the model they picked", async () => {
	const instructions = "Reply with only the number of the port the callback listens on. Use no tools.";
	const picked = { ...model, thinking: "minimal" } as const;
	const { session } = await handOff(await ownerOf(server), ANSWERED_AT, { instructions, model: picked, start: true });
	assert.match(await answered(server, session), /8446/);
	const entries = await readChat(server, session);
	assert.equal(entries[0]!.kind, "pi.reset", "the summary comes first");
	assert.deepEqual(entries.filter(({ kind }) => kind === "pi.harness.input").length, 1, "asked once");
	assert.ok(JSON.stringify(entries).includes(instructions), "in the person's own words");
	assert.deepEqual(await modelOf(session), picked);
});

test("e2e: a focus alone shapes the summary, and the new chat waits", async () => {
	const { session } = await handOff(await ownerOf(server), ANSWERED_AT, { instructions: "Rotate the staging secret" });
	assert.deepEqual(
		(await readChat(server, session)).map(({ kind }) => kind),
		["pi.reset"],
	);
});

test("e2e: a refused handoff makes no chat", async () => {
	const before = await chatNames(server);
	await assert.rejects(() => handOff("00000000-0000-4000-8000-000000000002" as PersonId, ANSWERED_AT));
	const owner = await ownerOf(server);
	await assert.rejects(() => handOff(owner, 999), /could not find that answer/);
	const unknown = { ...model, model: "no-such-model" as typeof model.model };
	await assert.rejects(() => handOff(owner, ANSWERED_AT, { model: unknown }));
	assert.deepEqual(await chatNames(server), before);
	assert.deepEqual(server.errors, []);
});

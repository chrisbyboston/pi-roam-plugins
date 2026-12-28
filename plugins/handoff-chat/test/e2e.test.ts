// Deterministic server E2E tests for Handoff on a real Pi Roam testServer with a stand-in provider:
// verifies the exact prompt, history cutoff, thinking omission, no-tools summarizer constraint, title extraction,
// model & thinking selection, start vs wait modes, and refusals.
// Summary quality judgment on a real model lives in `e2e.eval.test.ts`.

import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import {
	BACKGROUND_CONTEXT,
	callerKeyOf,
	type PersonId,
	type SessionId,
	type Static,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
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
import { standInProvider } from "../../../test-support/stand-in-provider.ts";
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

const SUMMARY_REPLY = [
	"Title: Rotate staging callback secret",
	"",
	"## Goal",
	"Keep the public API intact while rotating the staging secret for the login callback.",
	"",
	"## Critical Context",
	"- Fixed in src/auth/callback.ts on port 8446.",
	"- Next step: rotate the staging secret.",
].join("\n");

let server: TestServer;
let provider: Awaited<ReturnType<typeof standInProvider>>;
let model: ModelChoice;
let other: ModelChoice;
let source: SessionId;

before(async () => {
	provider = await standInProvider({
		models: [
			{ id: "mock-primary", reasoning: true, thinking: "low" },
			{ id: "mock-secondary", reasoning: true, thinking: "low" },
		],
		answer: (req) =>
			req.raw.includes("structured context checkpoint summary") ? SUMMARY_REPLY : "Stand-in follow-up answer.",
	});
	server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "handoff-chat") }, ctx);
	[model, other] = (await provider.addTo(server)) as [ModelChoice, ModelChoice];
	source = await makeChat(server, "Login", model, HISTORY);
});
afterEach(() => {
	provider.requests.length = 0;
	provider.asked.length = 0;
});
after(async () => {
	await server?.close(ctx);
	provider?.close();
});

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

test("e2e: a handoff sends only history up to the chosen answer with no thinking or tools, and names the chat from Title", async () => {
	const made = await handOff(await ownerOf(server), ANSWERED_AT);
	assert.equal(made.name, "Rotate staging callback secret");
	assert.ok(made.name.length <= MAX_TITLE_LENGTH && !/^Login$|\(handoff \d+\)/.test(made.name), made.name);
	assert.ok((await chatNames(server)).includes(made.name), "the chat has the name answered");

	// Verify what was actually sent to the summarizer model.
	assert.equal(provider.requests.length, 1, "only the summarizer ran");
	const [summarizerReq] = provider.requests;
	assert.equal(summarizerReq!.model, model.model);
	assert.equal(summarizerReq!.tools?.length ?? 0, 0, "summarizer receives no tools");
	for (const kept of [/src\/auth\/callback\.ts/, /8446/, /staging/i, /public API/i]) {
		assert.match(summarizerReq!.raw, kept);
	}
	for (const excluded of [/WALRUS/i, /mascot/i, /PRIVATE-THOUGHT/i]) {
		assert.doesNotMatch(summarizerReq!.raw, excluded);
	}

	const entries = await readChat(server, made.session);
	assert.deepEqual(
		entries.map(({ kind }) => kind),
		["pi.reset"],
		"it waits for its first message",
	);
	assert.deepEqual(await modelOf(made.session), model, "it runs on the old chat's model");
	const [summary] = wordsOf(entries) as [string];
	assert.doesNotMatch(summary, /^\W*title\b/i, "the title is the chat's name, not in the summary");

	// The summarizer helper conversation had no tools described to it either.
	const helpers = await Promise.all(
		Array.from({ length: 20 }, (_, key) =>
			readChat(server, made.session, String(key + 1) as ConversationKey).catch(() => []),
		),
	);
	const [asked] = helpers.filter((read) => read.some(({ kind }) => kind === "pi.harness.input"));
	assert.ok(asked, "the summary's own conversation");
	assert.ok(!JSON.stringify(asked).includes("codemode"), "no tools offered");

	assert.equal(wordsOf(await readChat(server, source)).length, HISTORY.length, "the old chat is as it was");
});

test("e2e: asked to start, the new chat works on what the person typed, on the picked model and thinking level", async () => {
	const instructions = "Reply with only the number of the port the callback listens on. Use no tools.";
	const picked = { ...other, thinking: "minimal" } as const;
	const { session } = await handOff(await ownerOf(server), ANSWERED_AT, { instructions, model: picked, start: true });
	await answered(server, session);

	assert.equal(provider.requests.length, 2, "summarizer request plus started chat request");
	const [summarizerReq, chatReq] = provider.requests;
	assert.equal(summarizerReq!.tools?.length ?? 0, 0);
	assert.equal(chatReq!.model, other.model, "started chat runs on the picked model");
	assert.equal(chatReq!.reasoning_effort, "minimal", "started chat uses the picked thinking level");
	assert.ok(chatReq!.raw.includes(instructions), "started chat sent the person's instructions");
	assert.ok(chatReq!.raw.includes("8446"), "started chat carries the seeded summary in context");

	const entries = await readChat(server, session);
	assert.equal(entries[0]!.kind, "pi.reset", "the summary comes first");
	assert.equal(entries.filter(({ kind }) => kind === "pi.harness.input").length, 1, "asked once");
	assert.ok(JSON.stringify(entries).includes(instructions), "in the person's own words");
	assert.deepEqual(await modelOf(session), picked);
});

test("e2e: a focus alone is sent to the summarizer, and the new chat waits", async () => {
	const focus = "Rotate the staging secret";
	const { session } = await handOff(await ownerOf(server), ANSWERED_AT, { instructions: focus });
	assert.equal(provider.requests.length, 1, "only the summarizer ran");
	assert.ok(provider.requests[0]!.raw.includes(focus), "focus reached the summarizer prompt");
	assert.deepEqual(
		(await readChat(server, session)).map(({ kind }) => kind),
		["pi.reset"],
	);
});

test("e2e: a refused handoff makes no chat and calls no model", async () => {
	const before = await chatNames(server);
	await assert.rejects(() => handOff("00000000-0000-4000-8000-000000000002" as PersonId, ANSWERED_AT));
	const owner = await ownerOf(server);
	await assert.rejects(() => handOff(owner, 999), /could not find that answer/);
	const unknown = { ...model, model: "no-such-model" as typeof model.model };
	await assert.rejects(() => handOff(owner, ANSWERED_AT, { model: unknown }));
	assert.equal(provider.requests.length, 0, "refused handoffs never call the model");
	assert.deepEqual(await chatNames(server), before);
	assert.deepEqual(server.errors, []);
});

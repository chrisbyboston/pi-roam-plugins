// What the chat hears of a run it started, on a session's worker in this process: a pause is shown and wakes nobody, an
// end reaches the agent, and each is said once however often the worker starts again.

import assert from "node:assert/strict";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { WorkflowRuns, WorkflowsKind } from "../contract.ts";
import { Unsaid } from "../news.ts";
import { createRepoFixture, gitSync, ownerOf, PLUGIN_ROOT, writeHostProfiles } from "./e2e-support.ts";

/** A session whose agent works on a faux model, and whose repository has no checkout, so that every run pauses. */
async function setUp(t: TestContext) {
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	const server = await testServer({ plugins: [PLUGIN_ROOT, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const h = await testHarness(server, { plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => h.close(ctx));
	const checkout = join(fixture.root, "not-there");
	await writeHostProfiles(server, { app: { ...fixture.hostProfiles.app, checkout } });
	const by = { kind: "person" as const, person: await ownerOf(server) };
	const input = {
		repository: fixture.repoSettings,
		roles: [{ name: "coder", instructions: "", model: { provider: "p", model: "m", thinking: "off" }, tools: null }],
	} as never;
	const { thing } = await server.host.root(
		async (root) =>
			makeThing(await root.get(Things, {}), WorkflowsKind, { workspace: h.workspace, name: "W", input, by }, root),
		ctx,
	);
	await h.held(thing, ({ granted }) => granted.has("use"), ctx);
	return { h, clone: () => gitSync(fixture.root, "clone", "--quiet", fixture.origin, checkout) };
}

const main = async (h: TestHarness) => (await (await h.harness(ctx)).durable.conversation(ROOT_CONVERSATION_ID, ctx))!;

/** The transcript, oldest first. */
const entries = async (h: TestHarness) =>
	(await (await main(h)).entries({ order: "ascending" }, 200, undefined, ctx)).items;

const newsOf = async (h: TestHarness) =>
	(await entries(h))
		.filter(({ kind }) => kind === "chrisbyboston.workflows.news")
		.map((entry) => JSON.stringify(entry));

const answersOf = async (h: TestHarness) =>
	(await entries(h)).filter(({ model }) => model?.[0]?.role === "assistant").length;

/** Waits until the chat has `count` messages about runs. */
const heard = async (h: TestHarness, count: number) => {
	const { durable } = await h.harness(ctx);
	const enough = Promise.withResolvers<void>();
	const look = async () => void ((await newsOf(h)).length >= count && enough.resolve());
	const watching = durable.observeCommits({ advance: () => void look().catch(enough.reject), end: () => {} });
	await look();
	const timer = setTimeout(() => enough.reject(new Error(`the chat never heard ${count} messages`)), 10_000);
	try {
		await enough.promise;
	} finally {
		clearTimeout(timer);
		watching.detach();
	}
	return newsOf(h);
};

it("shows a pause without waking the agent, tells it of a stop, and says each once across restarts", async (t) => {
	const { h, clone } = await setUp(t);
	const definition = {
		description: "Change",
		workspace: "git",
		artifacts: { change: "git.commit" },
		steps: [{ code: { agent: "coder", produces: "change" } }],
	};
	const code = `return await tools.chrisbyboston__workflows__settings__start(${JSON.stringify({ definition, request: "Do it." })});`;
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Started.")]),
		fauxAssistantMessage([fauxText("It was stopped.")]),
	]);
	await h.ask("Go.", ctx);

	const [pause] = await heard(h, 1);
	assert.match(pause!, /code needs you/);
	await h.restart(ctx);
	await (await main(h)).waitForIdle(ctx);
	assert.equal((await newsOf(h)).length, 1, "a new worker does not repeat it");
	assert.equal(await answersOf(h), 2, "a pause is for the person, so the agent answers nothing");

	// A stop is told once the run has cleaned up, which needs the checkout.
	clone();
	await h.host.root(async (call) => {
		const { runs, stopRun } = withTicks(await call.get(WorkflowRuns, { session: h.session }), "stop", "read")!;
		await until(runs, ([run]) => run?.status === "paused", within("the paused run", call));
		await stopRun({ run: "r1" }, call);
	}, ctx);
	const [, stopped] = await heard(h, 2);
	assert.match(stopped!, /"what":"stopped"/);
	assert.match(stopped!, /"kind":"plugin"/, "it is the plugin that says so");
	await (await main(h)).waitForIdle(ctx);
	assert.equal(await answersOf(h), 3, "the agent hears of the stop and answers");
	await h.restart(ctx);
	await (await main(h)).waitForIdle(ctx);
	assert.equal((await newsOf(h)).length, 2);
});

it("says what a worker left unsaid when it went, once", async (t) => {
	const { h } = await setUp(t);
	const data = { run: "r1", what: "paused", text: "code needs you: Shall I?" } as const;
	const { durable } = await h.harness(ctx);
	// Written down as the worker goes: nothing of it is said before the next one starts.
	const written = durable.commit(
		async (tx) => void (await tx.doc(Unsaid)).news.push({ key: "k:e1", conversation: ROOT_CONVERSATION_ID, data }),
		ctx,
	);
	await Promise.all([written, h.restart(ctx)]);
	const [said] = await heard(h, 1);
	assert.match(said!, /Shall I/);
	await h.restart(ctx);
	assert.equal((await newsOf(h)).length, 1);
	assert.deepEqual((await (await h.harness(ctx)).durable.snapshot(Unsaid, ctx))?.news, []);
});

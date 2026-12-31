// A run whose task Pi Durable ended before the run was over: an abort that crosses into background work, on a session's
// worker in this process. Its cleanup fails at first, so only a new task can finish it.

import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, SessionRequestWrites, until, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { makeThing, RequestOutcomeOf, Things } from "@earendil-works/pi-roam/v1/server";
import { TEST_MODEL_PROVIDER, testHarness, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { WorkflowPauseRequest, WorkflowRuns, WorkflowsKind } from "../contract.ts";
import { Questions } from "../questions.ts";
import { createRepoFixture, gitSync, ownerOf, PLUGIN_ROOT, writeHostProfiles } from "./e2e-support.ts";

it("takes back a question that a worker left behind when it died", async (t) => {
	const server = await testServer({ plugins: [PLUGIN_ROOT, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const h = await testHarness(server, { plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => h.close(ctx));
	const conversation = conversationKey(ROOT_CONVERSATION_ID);
	const question = { run: "r1", turn: 1, step: "code", cause: "blocked", reason: "Shall I?", conversation, call: "7" };
	const { run, step, cause, reason } = question;
	const { request } = await h.host.root(
		async (call) =>
			(await call.get(SessionRequestWrites, { session: h.session })).raise(
				{
					type: WorkflowPauseRequest.name,
					input: { run, step, cause, reason },
					why: "It needs an answer.",
					origin: { conversation, toolCall: "workflow:r1:turn:1" },
					invocation: question.call,
				},
				call,
			),
		ctx,
	);
	await (await h.harness(ctx)).durable.commit(async (tx) => {
		(await tx.doc(Questions)).open["r1:turn:1"] = question;
	}, ctx);
	await h.restart(ctx);
	const outcome = await server.host.root(async (root) => {
		const asked = await root.get(RequestOutcomeOf, { request });
		return until(asked.outcome, ({ kind }) => kind !== "open", within("the question to end", root));
	}, ctx);
	assert.equal(outcome.kind, "closed");
});

it("gives a run a new task when an abort of its conversation ended the old one", async (t) => {
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	const server = await testServer({ plugins: [PLUGIN_ROOT, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const h = await testHarness(server, { plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => h.close(ctx));
	const checkout = join(fixture.root, "not-there-yet");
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
	]);
	await h.ask("Go.", ctx);

	await h.host.root(async (call) => {
		const { runs } = withTicks(await call.get(WorkflowRuns, { session: h.session }), "read")!;
		const see = (label: string, done: (run: (typeof runs.value)[number]) => boolean) =>
			until(runs, ([run]) => run !== undefined && done(run), within(label, call));
		await see("the run to pause without its checkout", ({ status }) => status === "paused");
		const conversation = await (await h.harness(ctx)).durable.conversation(ROOT_CONVERSATION_ID, ctx);
		await conversation!.abort(ctx, { background: true });
		// Pressed while the ended task is the only one there is, and again once a new one has finished.
		const stop = async () =>
			withTicks(await call.get(WorkflowRuns, { session: h.session }), "stop")!.stopRun({ run: "r1" }, call);
		assert.equal((await stop()).stopped, false, "the end of a task is not the end of the run");
		await see("the aborted run to stop, its cleanup failed", (run) => run.status === "stopped" && !run.cleaned);
		gitSync(fixture.root, "clone", "--quiet", fixture.origin, checkout);
		const [run] = await see("a new task to clean up", ({ cleaned }) => cleaned);
		assert.equal(run!.status, "stopped");
		assert.equal((await stop()).stopped, true);
	}, ctx);
});

// A run whose task Pi Durable ended before the run was over: an abort that crosses into background work, on a session's
// worker in this process. Its cleanup fails at first, so only a new task can finish it.

import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until, withTicks } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { TEST_MODEL_PROVIDER, testHarness, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { WorkflowRuns, WorkflowsKind } from "../contract.ts";
import { createRepoFixture, gitSync, ownerOf, PLUGIN_ROOT, writeHostProfiles } from "./e2e-support.ts";

it("gives a run a new task when an abort of its conversation ended the old one", async (t) => {
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	const server = await testServer({ plugins: [PLUGIN_ROOT, TEST_MODEL_PROVIDER] }, ctx);
	t.after(() => server.close(ctx));
	const h = await testHarness(server, { plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => h.close(ctx));
	await writeHostProfiles(server, fixture.hostProfiles);

	const checkout = join(fixture.root, "not-there-yet");
	const by = { kind: "person" as const, person: await ownerOf(server) };
	const input = {
		repository: { ...fixture.repoSettings, checkout },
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
		await see("the aborted run to stop, its cleanup failed", (run) => run.status === "stopped" && !run.cleaned);
		gitSync(fixture.root, "clone", "--quiet", fixture.origin, checkout);
		const [run] = await see("a new task to clean up", ({ cleaned }) => cleaned);
		assert.equal(run!.status, "stopped");
	}, ctx);
});

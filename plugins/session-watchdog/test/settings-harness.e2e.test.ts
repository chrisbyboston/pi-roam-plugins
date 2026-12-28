// The settings part in a real session worker (`testHarness`) with real `bash` and a scripted model:
// - off: prompt and bash calls are untouched;
// - on: a hanging bash command (model or nested from code mode) times out with its partial output and the run goes on;
// - an explicit longer timeout is respected; an invalid timeout is left for bash to refuse;
// - a nearer settings thing overrides Global (both defaultTimeout and QuietAfterHere);
// - a live configure change applies to the next call and updates QuietAfterHere.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { DEFAULT_QUIET_AFTER, type WatchdogChange, type WatchdogId, WatchdogKind } from "../contract.ts";
import { QuietAfterHere } from "../contract.worker.ts";
import { TIMEOUT_SECTION } from "../settings-worker.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const WORKER_PLUGINS = [
	ROOT,
	builtInPlugin("tools"),
	builtInPlugin("environments"),
	builtInPlugin("terminals"),
] as const;

let server: TestServer;
let harness: TestHarness;
let workDir: string;
let pi: WorkspaceId;
let globalWatchdog: WatchdogId;

before(async () => {
	workDir = await mkdtemp(join(tmpdir(), "watchdog-harness-"));
	server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	const setup = await server.host.root(async (ctx) => {
		const store = await thingsStore(server.host, ctx);
		const deviceOne = await ctx.get(OneThing, { kind: ThisDevice.name });
		const device = (await until(deviceOne.thing, (id) => id !== "", within("This device seeded", ctx))) as MachineId;
		const watchdogOne = await ctx.get(OneThing, { kind: WatchdogKind.name });
		const watchdog = (await until(
			watchdogOne.thing,
			(id) => id !== "",
			within("Global watchdog seeded", ctx),
		)) as WatchdogId;
		return { pi: store.pi, device, watchdog };
	}, context);
	pi = setup.pi;
	globalWatchdog = setup.watchdog;
	harness = await testHarness(
		server,
		{ plugins: WORKER_PLUGINS, location: { machine: setup.device, folder: workDir as FolderPath } },
		context,
	);
});

after(async () => {
	try {
		await harness?.close(context);
	} finally {
		try {
			await server?.close(context);
		} finally {
			if (workDir !== undefined) await rm(workDir, { recursive: true, force: true });
		}
	}
});

/** Configures settings thing `thing` in `workspace` as the machine's owner. */
async function configure(workspace: WorkspaceId, thing: WatchdogId, change: WatchdogChange): Promise<void> {
	const principal = await owner(server, context);
	await server.host.root(
		async (ctx) => {
			const ref = await ctx.get(WatchdogKind.contract, { workspace, thing });
			await ref.configure!(change, ctx);
		},
		context,
		{ principal },
	);
}

/** Waits until the worker holds `thing` with `defaultTimeout === expected`. */
async function waitForTimeout(thing: WatchdogId, expected: number | null): Promise<void> {
	const held = await harness.held(thing, (entry) => entry.granted.has("use"), within("hold watchdog", context));
	const use = withTicks(held.ref as never, "use") as unknown as {
		defaultTimeout: { value: number | null; watch: never };
	};
	await until(
		use.defaultTimeout as never,
		(value) => value === expected,
		within(`defaultTimeout ${expected}`, context),
	);
}

it("with default timeout off, leaves the prompt and bash calls untouched", async () => {
	await waitForTimeout(globalWatchdog, null);
	const quiet = await harness.host.registry(QuietAfterHere, context);
	assert.equal(quiet.value, DEFAULT_QUIET_AFTER);

	harness.respond([
		fauxAssistantMessage([fauxToolCall("bash", { command: "echo off-ok" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await harness.ask("Run echo.", context)).status, "done");
	assert.equal(harness.sections().has(TIMEOUT_SECTION), false, "no timeout prompt section while off");
	const result = harness.results().at(-1);
	assert.equal(result?.tool, "bash");
	assert.equal(result?.isError, false, result?.text);
	assert.match(result?.text ?? "", /off-ok/);
});

it("with default timeout on, adds the prompt section and times out a hanging bash call with partial output while the run goes on", async () => {
	await configure(pi, globalWatchdog, { defaultTimeout: 1 });
	await waitForTimeout(globalWatchdog, 1);

	harness.respond([
		fauxAssistantMessage([fauxToolCall("bash", { command: "echo partial-before-hang; sleep 30" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxText("Recovered after timeout.")]),
	]);
	assert.equal((await harness.ask("Run hanging command.", context)).status, "done");

	const section = harness.sections().get(TIMEOUT_SECTION);
	assert.ok(section !== undefined, "timeout prompt section present while on");
	assert.match(section, /1 second/, "mentions the configured duration");
	assert.match(section, /longer timeout/i, "tells agent to pass a longer timeout when needed");
	assert.match(section, /pi__terminals__tools__open/, "mentions terminals when terminal tools are available");

	const result = harness.results().at(-1);
	assert.equal(result?.tool, "bash");
	assert.equal(result?.isError, true);
	assert.match(result?.text ?? "", /partial-before-hang/, "partial output kept");
	assert.match(result?.text ?? "", /timed out after 1 second/i, "timed out after 1s");
});

it("also applies default timeout to nested bash calls made from code mode", async () => {
	await waitForTimeout(globalWatchdog, 1);

	harness.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code:
						'try { await tools.bash({ command: "echo nested-partial; sleep 30" }); return "no-error"; } ' +
						'catch (e) { return "caught: " + String(e); }',
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Nested timed out.")]),
	]);
	assert.equal((await harness.ask("Run nested bash.", context)).status, "done");
	const result = harness.results().at(-1);
	assert.equal(result?.tool, "codemode");
	assert.match(result?.text ?? "", /caught:.*timed out after 1 second/i, "nested bash timed out");
});

it("respects an explicit longer timeout and leaves an invalid timeout for bash to refuse", async () => {
	await waitForTimeout(globalWatchdog, 1);

	// Longer explicit timeout (10s) must not be clamped down to the 1s default.
	harness.respond([
		fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 2; echo explicit-ok", timeout: 10 })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxText("Finished.")]),
	]);
	assert.equal((await harness.ask("Run with explicit timeout.", context)).status, "done");
	const longResult = harness.results().at(-1);
	assert.equal(longResult?.isError, false, longResult?.text);
	assert.match(longResult?.text ?? "", /explicit-ok/);

	// Invalid timeout (0) must not be replaced with the default; bash itself refuses it.
	harness.respond([
		fauxAssistantMessage([fauxToolCall("bash", { command: "echo should-not-run", timeout: 0 })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxText("Refused.")]),
	]);
	assert.equal((await harness.ask("Run with zero timeout.", context)).status, "done");
	const badResult = harness.results().at(-1);
	assert.equal(badResult?.isError, true);
	assert.match(badResult?.text ?? "", /invalid timeout/i);
	assert.ok(!(badResult?.text ?? "").includes("should-not-run"));
});

it("a nearer settings thing overrides Global, and a live change applies to the next call", async () => {
	// Global still has defaultTimeout: 1. Create a nearer settings thing in the session workspace with it off and
	// quietAfter: 45.
	const principal = await owner(server, context);
	const nearer = await server.host.root(async (ctx) => {
		const store = await thingsStore(server.host, ctx);
		return store.make(
			{
				kind: WatchdogKind.name,
				workspace: harness.workspace,
				name: "Session override",
				input: { quietAfter: 45, defaultTimeout: null },
				by: { kind: "person", person: principal.person },
			},
			ctx,
		) as Promise<WatchdogId>;
	}, context);

	await waitForTimeout(nearer, null);
	const quiet = await harness.host.registry(QuietAfterHere, context);
	await until(quiet, (value) => value === 45, within("quietAfter 45 from nearer", context));

	// Because the nearer thing turned defaultTimeout off, a 2-second bash command without a timeout completes and the
	// prompt section is gone.
	harness.respond([
		fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 2; echo override-off-ok" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxText("Override worked.")]),
	]);
	assert.equal((await harness.ask("Run without timeout under override.", context)).status, "done");
	assert.equal(harness.sections().has(TIMEOUT_SECTION), false, "nearer thing removed prompt section");
	const overrideResult = harness.results().at(-1);
	assert.equal(overrideResult?.isError, false, overrideResult?.text);
	assert.match(overrideResult?.text ?? "", /override-off-ok/);

	// Now change the nearer thing live: turn defaultTimeout back on (1s) and quietAfter to 25s.
	await configure(harness.workspace, nearer, { defaultTimeout: 1, quietAfter: 25 });
	await waitForTimeout(nearer, 1);
	await until(quiet, (value) => value === 25, within("quietAfter 25 live", context));

	harness.respond([
		fauxAssistantMessage([fauxToolCall("bash", { command: "echo live-change; sleep 30" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxText("Live change applied.")]),
	]);
	assert.equal((await harness.ask("Run after live change.", context)).status, "done");
	assert.ok(harness.sections().has(TIMEOUT_SECTION), "prompt section returned after live change");
	const liveResult = harness.results().at(-1);
	assert.equal(liveResult?.isError, true);
	assert.match(liveResult?.text ?? "", /live-change/);
	assert.match(liveResult?.text ?? "", /timed out after 1 second/i);
});

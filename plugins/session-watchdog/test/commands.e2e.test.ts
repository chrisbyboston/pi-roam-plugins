// Agent E2E tests for Session Watchdog's worker commands part: real bash processes on a hermetic testServer +
// testHarness with a scripted model. Proves per-command interrupts, partial output and sibling preservation, child
// process cleanup, nested codemode bash calls, whole-run Stop distinction, trust boundaries, concurrent/racing
// interrupts, quiet warning + keepWaiting + live quietAfter changes (including with no page open), and Read-only
// access denial.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	method,
	type NativeWatchable,
	num,
	obj,
	plugin,
	until,
	uuidv7,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey, INPUT_ENTRY, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	builtInPlugin,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	InboxDoc,
	LiveDoc,
	ROOT_CONVERSATION_ID,
	ToolResultEntry,
} from "@earendil-works/pi-roam/v1/worker";
import { Commands, DEFAULT_QUIET_AFTER } from "../contract.ts";
import { InterruptsDoc, interruptCommand } from "../interrupt.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("../", import.meta.url));
const MAIN_KEY = conversationKey(ROOT_CONVERSATION_ID);
const WAIT_MS = 10_000;

/** Local test control contract served by the temporary `acme.short-quiet` plugin to adjust `QuietAfterHere` live. */
const ShortQuietControl = plugin("acme.short-quiet").local("control", {
	version: 1,
	params: {},
	members: {
		set: method(obj({ seconds: num() })),
	},
});

/** Writes a minimal temporary plugin whose name sorts before `chrisbyboston.session-watchdog` for live quiet testing. */
async function createShortQuietPlugin(rootDir: string): Promise<string> {
	const dir = join(rootDir, "acme-short-quiet");
	await mkdir(dir, { recursive: true });
	await writeFile(
		join(dir, "plugin.json"),
		JSON.stringify({
			name: "acme.short-quiet",
			version: "0.1.0",
			title: "Short Quiet Test",
			description: "Test-only controllable QuietAfterHere contributor.",
		}),
	);
	await writeFile(
		join(dir, "worker.ts"),
		`import { defineFacet, method, num, obj, plugin } from "@earendil-works/pi-roam/v1";
const QuietAfterHere = plugin("chrisbyboston.session-watchdog").registry<number, number>("quiet-after", { version: 1 });
const Control = plugin("acme.short-quiet").local("control", {
	version: 1,
	params: {},
	members: { set: method(obj({ seconds: num() })) },
});
export default defineFacet((host) => {
	host.serve(Control, (_params, self) => {
		const seconds = self.writable(${DEFAULT_QUIET_AFTER});
		self.contribute(QuietAfterHere, seconds);
		return {
			set: async ({ seconds: next }) => {
				seconds.set(next);
				return null;
			},
		};
	});
});
`,
	);
	return dir;
}

/** Shell snippet that waits for `file` to appear, bounded to ~15 seconds so a failed test never hangs forever. */
function waitFileShell(file: string): string {
	return `i=0; while [ ! -f ${JSON.stringify(file)} ] && [ $i -lt 750 ]; do sleep 0.02; i=$((i+1)); done`;
}

/** Bounded wait on a watchable that reports the last seen value, LiveDoc tools and errors on timeout. */
async function waitValue<T>(
	source: NativeWatchable<T>,
	done: (value: T) => boolean,
	label: string,
	h: TestHarness,
	server: TestServer,
): Promise<T> {
	const bounded = withAbortSignal(AbortSignal.timeout(WAIT_MS), ctx);
	try {
		return await until(source, done, bounded);
	} catch (error) {
		const open = await h.harness(ctx).catch(() => undefined);
		const live = await open?.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, ctx).catch(() => undefined);
		throw new Error(
			`Timed out waiting for "${label}" after ${WAIT_MS}ms.\n` +
				`lastValue=${JSON.stringify(source.value)}\n` +
				`liveTools=${JSON.stringify(live?.tools?.map((t) => ({ name: t.name, status: t.status, taskId: t.taskId })))}\n` +
				`liveNested=${JSON.stringify(live?.nestedTools?.map((t) => ({ name: t.name, status: t.status, taskId: t.taskId })))}\n` +
				`h.errors=${JSON.stringify(h.errors)}\n` +
				`server.errors=${JSON.stringify(server.errors)}`,
			{ cause: error },
		);
	}
}

/** Bounded polling helper for OS process state and filesystem markers where no watchable exists. */
async function eventually<T>(check: () => T | Promise<T>, label: string, timeoutMs = WAIT_MS): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let last: T | undefined;
	while (true) {
		last = await check();
		if (last) return last;
		if (Date.now() > deadline) {
			throw new Error(`eventually timed out after ${timeoutMs}ms: ${label} (last=${JSON.stringify(last)})`);
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

/** Whether OS process `pid` still exists. */
function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

/** Reads `path` as trimmed text if it exists and is non-empty, else `undefined`. */
async function readNonEmpty(path: string): Promise<string | undefined> {
	try {
		const text = (await readFile(path, "utf8")).trim();
		return text === "" ? undefined : text;
	} catch {
		return undefined;
	}
}

describe("session-watchdog commands worker E2E", () => {
	let tempRoot: string;
	let shortQuietDir: string;
	let server: TestServer;
	let machineId: MachineId;
	let ownerPrincipal: Awaited<ReturnType<typeof owner>>;

	let h: TestHarness;
	let workDir: string;
	let spawnedPids: number[];
	let releaseFiles: string[];

	before(async () => {
		tempRoot = await mkdtemp(join(tmpdir(), "pi-watchdog-e2e-"));
		shortQuietDir = await createShortQuietPlugin(tempRoot);
		server = await testServer({ plugins: [PLUGIN_ROOT, shortQuietDir, TEST_MODEL_PROVIDER] }, ctx);
		const store = await thingsStore(server.host, ctx);
		const thisDevice = (await store.placesIn(store.pi, ctx)).find((row) => row.kind === ThisDevice.name);
		assert.ok(thisDevice !== undefined, "seeded This device exists");
		machineId = thisDevice.thing as MachineId;
		ownerPrincipal = await owner(server, ctx);
	});

	after(async () => {
		try {
			await server?.close(ctx);
		} finally {
			await rm(tempRoot, { recursive: true, force: true });
		}
		assert.deepEqual(server.errors, []);
	});

	beforeEach(async () => {
		spawnedPids = [];
		releaseFiles = [];
		workDir = await mkdtemp(join(tempRoot, "case-"));
		h = await testHarness(
			server,
			{
				plugins: [PLUGIN_ROOT, shortQuietDir, builtInPlugin("tools"), builtInPlugin("environments")],
				location: { machine: machineId, folder: workDir as FolderPath },
			},
			ctx,
		);
	});

	afterEach(async () => {
		// Unblock any gate files and abort any active run before closing the harness so a failed wait never hangs.
		for (const file of releaseFiles) {
			await writeFile(file, "cleanup").catch(() => {});
		}
		try {
			const open = await h?.harness(withAbortSignal(AbortSignal.timeout(2_000), ctx)).catch(() => undefined);
			if (open !== undefined) {
				const live = await open.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, ctx).catch(() => undefined);
				if (live?.run !== undefined) {
					const root = await open.durable.conversation(ROOT_CONVERSATION_ID, ctx).catch(() => undefined);
					await root?.abort(withAbortSignal(AbortSignal.timeout(5_000), ctx)).catch(() => {});
				}
			}
		} finally {
			for (const pid of spawnedPids) {
				try {
					process.kill(pid, "SIGKILL");
				} catch {
					// Already gone.
				}
			}
			try {
				await h?.close(ctx);
			} finally {
				await rm(workDir, { recursive: true, force: true });
			}
		}
		assert.deepEqual(h.errors, []);
	});

	it("interrupts one of two parallel commands, keeps partial output and sibling result, kills child processes, and continues the run", async () => {
		const pidFile = join(workDir, "child.pid");
		const releaseSibling = join(workDir, "release-b");
		releaseFiles.push(releaseSibling);
		const cmdA = `sleep 60 & echo $! > ${JSON.stringify(pidFile)}; echo "partial-line-alpha"; wait`;
		const cmdB = `${waitFileShell(releaseSibling)}; echo "sibling-ok-beta"`;

		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall("bash", { command: cmdA }, { id: "call_a" }),
					fauxToolCall("bash", { command: cmdB }, { id: "call_b" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Recovered from interrupted command.")]),
		]);

		await h.host.root(
			async (c) => {
				const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
				const stop = withTicks(cmds, "stop");
				assert.ok(stop !== undefined, "owner holds stop tick");

				const run = h.ask("Run two commands in parallel.", ctx);

				const both = await waitValue(
					cmds.running!,
					(rows) => rows.length === 2,
					"both parallel commands running",
					h,
					server,
				);
				const rowA = both.find((r) => r.toolCall === "call_a");
				const rowB = both.find((r) => r.toolCall === "call_b");
				assert.ok(rowA !== undefined && rowB !== undefined, "both toolCalls listed");
				assert.equal(rowA.command, cmdA);
				assert.equal(rowB.command, cmdB);
				assert.equal(rowA.quietSince, null);
				assert.equal(rowB.quietSince, null);

				// Wait until child pid is written and partial output reached LiveDoc so durable partial output is deterministic.
				const pidText = await eventually(() => readNonEmpty(pidFile), "child pid file written");
				const childPid = Number(pidText);
				assert.ok(Number.isInteger(childPid) && childPid > 0, `valid pid: ${pidText}`);
				spawnedPids.push(childPid);
				assert.equal(processAlive(childPid), true, "child process alive before interrupt");

				const open = await h.harness(ctx);
				await eventually(async () => {
					const live = await open.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, ctx);
					const slot = live?.tools?.find((s) => s.taskId === rowA.task);
					return slot?.output?.includes("partial-line-alpha") ?? false;
				}, "partial output flushed to LiveDoc");

				// Interrupt only Command A.
				assert.deepEqual(await stop.interrupt({ task: rowA.task }, c), { interrupted: true });

				// Child process must be dead.
				await eventually(() => !processAlive(childPid), "interrupted command child process killed");

				// Command B must still be running while Command A is gone from running list.
				const remaining = await waitValue(
					cmds.running!,
					(rows) => rows.length === 1 && rows[0]!.task === rowB.task,
					"only sibling still running",
					h,
					server,
				);
				assert.equal(remaining[0]!.toolCall, "call_b");

				// Release sibling and wait for the run to complete cleanly.
				await writeFile(releaseSibling, "go");
				await waitValue(cmds.running!, (rows) => rows.length === 0, "no commands left running", h, server);
				const settled = await run;
				assert.equal(settled.status, "done");

				const results = h.results();
				assert.equal(results.length, 2);
				const resA = results[0]!;
				const resB = results[1]!;
				assert.equal(resA.tool, "bash");
				assert.equal(resA.isError, true);
				assert.match(resA.text, /partial-line-alpha/);
				assert.match(resA.text, /A person interrupted this command after it ran/i);
				assert.match(resA.text, /printed nothing for/i);
				assert.match(resA.text, /Only this command was stopped; your run goes on/i);
				assert.match(resA.text, /Use the output above and do not just run the same command again/i);
				assert.match(resA.text, /timeout/i);
				assert.doesNotMatch(resA.text, /Tool bash was aborted/);

				assert.equal(resB.tool, "bash");
				assert.equal(resB.isError, false);
				assert.match(resB.text, /sibling-ok-beta/);
				assert.doesNotMatch(resB.text, /interrupted this command/i);
			},
			ctx,
			{ principal: ownerPrincipal },
		);
	});

	it("tracks and interrupts a nested bash call inside a codemode script", async () => {
		const readyFile = join(workDir, "nested-ready");
		const nestedCmd = `echo "ready" > ${JSON.stringify(readyFile)}; sleep 60`;
		const scriptCode = `
try {
	await tools.bash({ command: ${JSON.stringify(nestedCmd)} });
	return "completed-unexpectedly";
} catch (error) {
	return "caught: " + error.message;
}
`;
		h.respond([
			fauxAssistantMessage([fauxToolCall("codemode", { code: scriptCode }, { id: "call_script_1" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxText("Handled nested interrupt.")]),
		]);

		await h.host.root(
			async (c) => {
				const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
				const stop = withTicks(cmds, "stop")!;

				const run = h.ask("Run nested bash in script.", ctx);
				const running = await waitValue(
					cmds.running!,
					(rows) => rows.length === 1,
					"nested bash running",
					h,
					server,
				);
				const nestedRow = running[0]!;
				assert.equal(nestedRow.toolCall, "call_script_1");
				assert.equal(nestedRow.command, nestedCmd);

				await eventually(() => readNonEmpty(readyFile), "nested bash started");
				assert.deepEqual(await stop.interrupt({ task: nestedRow.task }, c), { interrupted: true });

				await waitValue(cmds.running!, (rows) => rows.length === 0, "nested bash ended", h, server);
				assert.equal((await run).status, "done");

				const lastResult = h.results().at(-1)!;
				assert.equal(lastResult.tool, "codemode");
				assert.equal(lastResult.isError, false);
				assert.match(lastResult.text, /caught: A person interrupted this command after it ran/i);
				assert.match(lastResult.text, /Only this command was stopped/i);
			},
			ctx,
			{ principal: ownerPrincipal },
		);
	});

	it("leaves a whole-run Stop without any interruption diagnostic", async () => {
		const readyFile = join(workDir, "stop-ready");
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall(
						"bash",
						{ command: `echo "ready" > ${JSON.stringify(readyFile)}; sleep 60` },
						{ id: "call_stop" },
					),
				],
				{ stopReason: "toolUse" },
			),
		]);

		await h.host.root(
			async (c) => {
				const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
				const run = h.ask("Start a command we will Stop whole-run.", ctx);

				await waitValue(cmds.running!, (rows) => rows.length === 1, "command running before Stop", h, server);
				await eventually(() => readNonEmpty(readyFile), "stop command started");

				const open = await h.harness(ctx);
				const root = (await open.durable.conversation(ROOT_CONVERSATION_ID, ctx))!;
				await root.abort(ctx);

				const settled = await run;
				assert.equal(settled.status, "unanswered");
				assert.equal(settled.reason, "aborted");
				await waitValue(cmds.running!, (rows) => rows.length === 0, "running cleared after Stop", h, server);

				const page = await root.entries({ order: "descending" }, 10, undefined, ctx);
				const toolEntry = page.items.find(
					(e) =>
						ToolResultEntry.is(e) &&
						(e.model?.[0] as { toolCallId?: string } | undefined)?.toolCallId === "call_stop",
				);
				assert.ok(toolEntry !== undefined && ToolResultEntry.is(toolEntry), "aborted tool result entry exists");
				const diagnostics = toolEntry.data.diagnostics;
				assert.ok(
					diagnostics.some((d) => d.code === "aborted"),
					"generic aborted diagnostic kept",
				);
				assert.ok(
					!diagnostics.some((d) => /person interrupted this command/i.test(d.message)),
					"no person-interrupted diagnostic on whole-run Stop",
				);
			},
			ctx,
			{ principal: ownerPrincipal },
		);
	});

	it("refuses tasks outside this conversation's running commands (other conversation, non-bash, ended, unknown)", async () => {
		const open = await h.harness(ctx);
		const otherConv = await open.durable.createConversation({ ownership: { kind: "ownerless" } }, ctx);
		const otherKey = conversationKey(otherConv.id);

		const otherReady = join(workDir, "other-conv-ready");
		const scriptReady = join(workDir, "non-bash-ready");
		const scriptRelease = join(workDir, "non-bash-release");
		releaseFiles.push(scriptRelease);

		// Ensure the root agent's model & cwd are ready before configuring the second conversation.
		h.respond([
			fauxAssistantMessage([fauxToolCall("bash", { command: "echo init-ok" }, { id: "call_init" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxText("Init done.")]),
		]);
		assert.equal((await h.ask("Init.", ctx)).status, "done");

		const rootAgent = await (await open.durable.conversation(ROOT_CONVERSATION_ID, ctx))!.agent(ctx);
		await otherConv.configure({ model: rootAgent.model ?? null, cwd: rootAgent.cwd ?? null }, ctx);

		await h.host.root(
			async (c) => {
				const mainCmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
				const otherCmds = await c.get(Commands, { session: h.session, conversation: otherKey });
				const mainStop = withTicks(mainCmds, "stop")!;
				const otherStop = withTicks(otherCmds, "stop")!;

				// Nonexistent task id -> false.
				assert.deepEqual(await mainStop.interrupt({ task: 999_999 }, c), { interrupted: false });

				// Start a hanging bash command in OTHER conversation.
				h.respond([
					fauxAssistantMessage(
						[
							fauxToolCall(
								"bash",
								{ command: `echo r > ${JSON.stringify(otherReady)}; sleep 60` },
								{ id: "call_other" },
							),
						],
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage([fauxText("Other answered.")]),
				]);
				const otherSub = await otherConv.submit({ type: "input", content: "Run in other." }, ctx);
				try {
					const otherRunning = await waitValue(
						otherCmds.running!,
						(rows) => rows.length === 1,
						"other conversation bash running",
						h,
						server,
					);
					await eventually(() => readNonEmpty(otherReady), "other conversation bash started");
					const otherTask = otherRunning[0]!.task;

					// Start a codemode script (non-bash task) in MAIN.
					const mainScriptCode = `
await tools.bash({ command: ${JSON.stringify(`echo ok > ${JSON.stringify(scriptReady)}; ${waitFileShell(scriptRelease)}`)} });
return "script-finished";
`;
					h.respond([
						fauxAssistantMessage([fauxToolCall("codemode", { code: mainScriptCode }, { id: "call_non_bash" })], {
							stopReason: "toolUse",
						}),
						fauxAssistantMessage([fauxText("Main script done.")]),
					]);
					const mainRun = h.ask("Run script in main.", ctx);
					const mainRunning = await waitValue(
						mainCmds.running!,
						(rows) => rows.length === 1,
						"main nested bash running",
						h,
						server,
					);
					await eventually(() => readNonEmpty(scriptReady), "main script started");

					const mainLive = await open.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, ctx);
					const codemodeTask = mainLive?.tools?.find((s) => s.name === "codemode")?.taskId;
					assert.ok(codemodeTask !== undefined, "codemode task id found");

					// 1) Other conversation's bash task via MAIN's Commands must fail and leave it running.
					assert.deepEqual(await mainStop.interrupt({ task: otherTask }, c), { interrupted: false });
					assert.equal(otherCmds.running!.value.length, 1, "other conversation command untouched");

					// 2) Non-bash codemode task must fail and leave it running.
					assert.deepEqual(await mainStop.interrupt({ task: codemodeTask }, c), { interrupted: false });
					assert.equal(mainCmds.running!.value.length, 1, "codemode script untouched");

					// 3) Finish MAIN's nested bash cleanly, then interrupting that ended task id must return false.
					const endedNestedTask = mainRunning[0]!.task;
					await writeFile(scriptRelease, "go");
					await waitValue(mainCmds.running!, (rows) => rows.length === 0, "main script finished", h, server);
					assert.equal((await mainRun).status, "done");
					assert.deepEqual(await mainStop.interrupt({ task: endedNestedTask }, c), { interrupted: false });

					// Clean up OTHER conversation via its own Commands handle.
					assert.deepEqual(await otherStop.interrupt({ task: otherTask }, c), { interrupted: true });
					await waitValue(otherCmds.running!, (rows) => rows.length === 0, "other command ended", h, server);
					await otherSub.wait(ctx);
				} finally {
					await otherConv.abort(withAbortSignal(AbortSignal.timeout(5_000), ctx)).catch(() => {});
				}
			},
			ctx,
			{ principal: ownerPrincipal },
		);
	});

	it("handles concurrent double-interrupts without duplicates and handles racing a command's own end", async () => {
		const readyFile = join(workDir, "double-ready");
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall(
						"bash",
						{ command: `echo r > ${JSON.stringify(readyFile)}; sleep 60` },
						{ id: "call_double" },
					),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("After double interrupt.")]),
		]);

		await h.host.root(
			async (c) => {
				const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
				const stop = withTicks(cmds, "stop")!;

				const run = h.ask("Run command for double interrupt.", ctx);
				const rows = await waitValue(
					cmds.running!,
					(r) => r.length === 1,
					"double-interrupt command running",
					h,
					server,
				);
				const task = rows[0]!.task;
				await eventually(() => readNonEmpty(readyFile), "double-interrupt command started");

				// Two people pressing Interrupt at once: safe, no throw, at least one returns interrupted: true.
				const [r1, r2] = await Promise.all([stop.interrupt({ task }, c), stop.interrupt({ task }, c)]);
				assert.ok(r1.interrupted || r2.interrupted, "at least one concurrent interrupt succeeded");

				await waitValue(cmds.running!, (r) => r.length === 0, "command cleared after double interrupt", h, server);
				assert.equal((await run).status, "done");

				// Repeating after end returns false.
				assert.deepEqual(await stop.interrupt({ task }, c), { interrupted: false });

				// InterruptsDoc must have recorded this task exactly once.
				const open = await h.harness(ctx);
				const doc = await open.durable.snapshot(InterruptsDoc, ROOT_CONVERSATION_ID, ctx);
				assert.equal(
					doc?.items.filter((item) => item.task === task).length,
					1,
					"InterruptsDoc has exactly one record for the task",
				);

				// Race an interrupt against a command exiting on its own.
				const raceReady = join(workDir, "race-ready");
				const raceDone = join(workDir, "race-done");
				releaseFiles.push(raceDone);
				h.respond([
					fauxAssistantMessage(
						[
							fauxToolCall(
								"bash",
								{
									command: `echo r > ${JSON.stringify(raceReady)}; ${waitFileShell(raceDone)}; echo "race-finished-cleanly"`,
								},
								{ id: "call_race" },
							),
						],
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage([fauxText("After race.")]),
				]);

				const raceRun = h.ask("Run racing command.", ctx);
				const raceRows = await waitValue(cmds.running!, (r) => r.length === 1, "racing command running", h, server);
				const raceTask = raceRows[0]!.task;
				await eventually(() => readNonEmpty(raceReady), "racing command started");

				const [, raceOutcome] = await Promise.all([
					writeFile(raceDone, "go"),
					stop.interrupt({ task: raceTask }, c),
				]);
				assert.equal((await raceRun).status, "done");
				const raceResult = h.results().at(-1)!;
				if (raceOutcome.interrupted) {
					assert.equal(raceResult.isError, true);
					assert.match(raceResult.text, /A person interrupted this command/i);
				} else {
					assert.equal(raceResult.isError, false);
					assert.match(raceResult.text, /race-finished-cleanly/);
					assert.doesNotMatch(raceResult.text, /A person interrupted this command/i);
				}
			},
			ctx,
			{ principal: ownerPrincipal },
		);
	});

	it("marks a silent command quiet after quietAfter (also when opened after output), clears on keepWaiting and new output, and applies live quietAfter changes", async () => {
		const firstPrinted = join(workDir, "quiet-first-printed");
		const emitMore = join(workDir, "quiet-emit-more");
		const finishFile = join(workDir, "quiet-finish");
		releaseFiles.push(emitMore, finishFile);
		const cmd = `echo "line-1"; echo ok > ${JSON.stringify(firstPrinted)}; ${waitFileShell(emitMore)}; echo "line-2"; ${waitFileShell(finishFile)}`;

		const control = await h.host.get(ShortQuietControl, {}, ctx);
		await control.set({ seconds: 0.3 }, ctx);

		h.respond([
			fauxAssistantMessage([fauxToolCall("bash", { command: cmd }, { id: "call_quiet" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxText("Quiet test finished.")]),
		]);

		// Start the command with NO Commands viewer open yet so we also prove silence is tracked without a page open.
		const run = h.ask("Run command that pauses between outputs.", ctx);
		await eventually(() => readNonEmpty(firstPrinted), "first output printed while no viewer open");

		await h.host.root(
			async (c) => {
				const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
				const stop = withTicks(cmds, "stop")!;

				const becameQuiet = await waitValue(
					cmds.running!,
					(rows) => rows.length === 1 && rows[0]!.quietSince !== null,
					"command becomes quiet",
					h,
					server,
				);
				const task = becameQuiet[0]!.task;
				const firstQuietSince = becameQuiet[0]!.quietSince!;
				assert.ok(firstQuietSince >= becameQuiet[0]!.startedAt);

				// keepWaiting clears the quiet warning immediately, then it returns after quietAfter again.
				await stop.keepWaiting({ task }, c);
				await waitValue(
					cmds.running!,
					(rows) => rows.length === 1 && rows[0]!.quietSince === null,
					"quiet cleared by keepWaiting",
					h,
					server,
				);
				const quietAgain = await waitValue(
					cmds.running!,
					(rows) => rows.length === 1 && rows[0]!.quietSince !== null,
					"quiet returns after keepWaiting window",
					h,
					server,
				);
				assert.equal(quietAgain[0]!.quietSince, firstQuietSince, "quietSince still points to real last output");

				// New output clears quiet and advances lastOutputAt.
				await writeFile(emitMore, "more");
				await waitValue(
					cmds.running!,
					(rows) => rows.length === 1 && rows[0]!.quietSince === null,
					"quiet cleared by new output",
					h,
					server,
				);
				const quietAfterSecond = await waitValue(
					cmds.running!,
					(rows) => rows.length === 1 && rows[0]!.quietSince !== null,
					"quiet returns after second output",
					h,
					server,
				);
				assert.ok(
					quietAfterSecond[0]!.quietSince! > firstQuietSince,
					"quietSince advanced to the newer output timestamp",
				);

				// Raising quietAfter live immediately clears the warning on the running command.
				await control.set({ seconds: 600 }, ctx);
				await waitValue(
					cmds.running!,
					(rows) => rows.length === 1 && rows[0]!.quietSince === null,
					"live quietAfter increase clears quiet",
					h,
					server,
				);

				await writeFile(finishFile, "done");
				await waitValue(cmds.running!, (rows) => rows.length === 0, "quiet command done", h, server);
				assert.equal((await run).status, "done");
			},
			ctx,
			{ principal: ownerPrincipal },
		);
	});

	it("allows a Read-only viewer to watch running commands, refuses interrupt/keepWaiting, and denies an outsider", async () => {
		const reader = await person(server, { name: "Reader", in: [h.workspace], role: "viewer" }, ctx);
		const outsider = await person(server, { name: "Outsider" }, ctx);
		const readyFile = join(workDir, "acl-ready");
		h.respond([
			fauxAssistantMessage(
				[fauxToolCall("bash", { command: `echo r > ${JSON.stringify(readyFile)}; sleep 60` }, { id: "call_acl" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("ACL done.")]),
		]);

		const run = h.ask("Run command for ACL test.", ctx);
		let task = 0;

		// Outsider has no access to this session at all.
		await h.host.root(
			async (oc) => {
				await assert.rejects(
					() => oc.get(Commands, { session: h.session, conversation: MAIN_KEY }),
					(err: { code?: string }) => err.code === "forbidden",
				);
			},
			ctx,
			{ principal: outsider },
		);

		// Viewer holds Read (sees running commands live), not Stop (cannot interrupt or keepWaiting).
		await h.host.root(
			async (rc) => {
				const readerCmds = await rc.get(Commands, { session: h.session, conversation: MAIN_KEY });
				const rows = await waitValue(
					readerCmds.running!,
					(r) => r.length === 1,
					"viewer sees running command",
					h,
					server,
				);
				task = rows[0]!.task;
				await eventually(() => readNonEmpty(readyFile), "ACL command started");

				assert.equal(withTicks(readerCmds, "stop"), undefined, "viewer does not hold stop tick");
				assert.equal(withTicks(readerCmds, "send"), undefined, "viewer does not hold send tick");
				assert.equal(readerCmds.interrupt, undefined, "interrupt is not offered without stop tick");
				assert.equal(readerCmds.guide, undefined, "guide is not offered without send tick");
				assert.equal(readerCmds.keepWaiting, undefined, "keepWaiting is not offered without stop tick");
				assert.equal(readerCmds.running!.value.length, 1, "command still running after viewer check");
			},
			ctx,
			{ principal: reader },
		);

		// Owner interrupts to finish the test cleanly.
		await h.host.root(
			async (oc) => {
				const ownerCmds = await oc.get(Commands, { session: h.session, conversation: MAIN_KEY });
				assert.deepEqual(await withTicks(ownerCmds, "stop")!.interrupt({ task }, oc), { interrupted: true });
				await waitValue(ownerCmds.running!, (r) => r.length === 0, "ACL command ended", h, server);
			},
			ctx,
			{ principal: ownerPrincipal },
		);
		assert.equal((await run).status, "done");
	});

	it("preserves our interruption diagnostic across a worker restart after the abort mark is stored and before afterTool runs", async () => {
		const open1 = await h.harness(ctx);
		h.respond([
			fauxAssistantMessage(
				[fauxToolCall("bash", { command: `echo "before-restart-out"; sleep 60` }, { id: "call_restart" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Recovered after restart.")]),
		]);

		const subId = await open1.submit(
			undefined,
			{
				text: "Run command that gets interrupted right before a worker restart.",
				requestId: uuidv7(),
				author: { kind: "person", person: ownerPrincipal.person, name: ownerPrincipal.name },
			},
			ctx,
		);

		let task = 0;
		let toolResultOnWorker1 = false;
		let restartPromise: Promise<void> | undefined;

		await h.host
			.root(
				async (c) => {
					const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
					const stop = withTicks(cmds, "stop")!;
					const rows = await waitValue(cmds.running!, (r) => r.length === 1, "restart command running", h, server);
					task = rows[0]!.task;

					await eventually(async () => {
						const live = await open1.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, ctx);
						const slot = live?.tools?.find((s) => s.taskId === task);
						return slot?.output?.includes("before-restart-out") ?? false;
					}, "partial output flushed before restart");

					// Trigger a worker restart as soon as the abortRequested commit lands (while bash is still exiting and before
					// ToolTask.abort / afterTool can run on worker 1).
					const commitObs = open1.durable.observeCommits({
						advance: (pub) => {
							for (const change of pub.changes) {
								if (change.type === "entry" && change.value.kind === ToolResultEntry.kind) {
									toolResultOnWorker1 = true;
								}
								if (change.type === "task" && change.value.id === task && change.value.abortRequested) {
									restartPromise ??= h.restart(ctx);
								}
							}
						},
						end: () => {},
					});
					try {
						await stop.interrupt({ task }, c).catch(() => undefined);
					} finally {
						commitObs.detach();
					}
				},
				ctx,
				{ principal: ownerPrincipal },
			)
			.catch((error: { code?: string }) => {
				// Worker 1's host closes while `root` is open because `h.restart` started inside `observeCommits`.
				if (error?.code !== "released") throw error;
			});

		assert.ok(restartPromise !== undefined, "abortRequested commit triggered worker restart");
		await restartPromise;
		assert.equal(toolResultOnWorker1, false, "worker 1 exited before ToolTask.abort / afterTool wrote a result");

		// Worker 2 opens on the same SQLite store, runs ToolTask.abort + afterTool, and finishes the run.
		const open2 = await h.harness(ctx);
		const sub2 = await open2.durable.submission(subId, ctx);
		assert.ok(sub2 !== undefined, "submission present on worker 2");
		const settled = await sub2.wait(withAbortSignal(AbortSignal.timeout(WAIT_MS), ctx));
		assert.equal(settled.status, "done");

		const results = h.results();
		const res = results.at(-1)!;
		assert.equal(res.tool, "bash");
		assert.equal(res.isError, true);
		assert.match(res.text, /before-restart-out/);
		assert.match(res.text, /A person interrupted this command after it ran/i);
		assert.match(res.text, /Only this command was stopped; your run goes on/i);
		assert.doesNotMatch(res.text, /Tool bash was aborted/);
	});

	it("guides a running command into the same run, deduplicates retries, refuses non-persons, and never starts a new run after the command ends", async () => {
		const readyFile = join(workDir, "guide-ready");
		const guidanceText = "Skip that loop and summarize what you found.";
		const guideRequestId = "req-guide-1";

		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall(
						"bash",
						{ command: `echo "ready" > ${JSON.stringify(readyFile)}; echo "guide-partial"; sleep 60` },
						{ id: "call_guide" },
					),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Followed your guidance.")]),
		]);

		const open = await h.harness(ctx);
		const root = (await open.durable.conversation(ROOT_CONVERSATION_ID, ctx))!;
		let guidedTask = 0;

		await h.host.root(
			async (c) => {
				const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
				const stop = withTicks(cmds, "stop")!;
				const send = withTicks(cmds, "send")!;

				const run = h.ask("Start the check.", ctx);
				const rows = await waitValue(cmds.running!, (r) => r.length === 1, "guided command running", h, server);
				guidedTask = rows[0]!.task;
				await eventually(() => readNonEmpty(readyFile), "guided command started");

				// Guide while running, then retry with the exact same requestId: sends once.
				assert.deepEqual(await send.guide({ task: guidedTask, text: guidanceText, requestId: guideRequestId }, c), {
					sent: true,
				});
				assert.deepEqual(await send.guide({ task: guidedTask, text: guidanceText, requestId: guideRequestId }, c), {
					sent: true,
				});

				// Interrupt and verify the same run continues and completes with the guidance as a person's message.
				assert.deepEqual(await stop.interrupt({ task: guidedTask }, c), { interrupted: true });
				await waitValue(cmds.running!, (r) => r.length === 0, "guided command cleared", h, server);
				assert.equal((await run).status, "done");

				const entries = (await root.entries({ order: "ascending" }, 50, undefined, ctx)).items;
				const guideEntries = entries.filter(
					(e) => e.kind === INPUT_ENTRY && JSON.stringify(e.model ?? []).includes(guidanceText),
				);
				assert.equal(guideEntries.length, 1, "guidance stored exactly once despite retry");
				const author = inputAuthor(guideEntries[0]);
				assert.deepEqual(author, { kind: "person", person: ownerPrincipal.person, name: ownerPrincipal.name });
				assert.match(JSON.stringify(guideEntries[0]!.model), /<sender kind=\\"person\\"/);

				// Retry of the already-sent requestId AFTER command and run ended answers sent: true and starts NO new run.
				assert.deepEqual(await send.guide({ task: guidedTask, text: guidanceText, requestId: guideRequestId }, c), {
					sent: true,
				});

				// Fresh guidance AFTER the command and run ended MUST answer sent: false, start NO new run, and queue NOTHING.
				const entriesBefore = (await root.entries({ order: "ascending" }, 50, undefined, ctx)).items.length;
				assert.deepEqual(
					await send.guide(
						{ task: guidedTask, text: "Late guidance must not wake agent.", requestId: "req-late-2" },
						c,
					),
					{ sent: false },
				);
				const inspected = await open.durable.inspect(ctx);
				assert.equal(inspected.tasks.length, 0, "no new run task started");
				assert.equal(inspected.submissions.length, 0, "no submission queued or active");
				const liveAfter = await open.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, ctx);
				assert.equal(liveAfter?.run, undefined, "conversation remains idle");
				const inboxAfter = await open.durable.snapshot(InboxDoc, ROOT_CONVERSATION_ID, ctx);
				assert.equal(inboxAfter?.items.length ?? 0, 0, "nothing queued in inbox");
				const entriesAfter = (await root.entries({ order: "ascending" }, 50, undefined, ctx)).items.length;
				assert.equal(entriesAfter, entriesBefore, "no new entry appended");
			},
			ctx,
			{ principal: ownerPrincipal },
		);

		// Non-person principal (worker/server) cannot guide even though it has all ticks.
		await h.host.root(async (c) => {
			const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
			const send = withTicks(cmds, "send")!;
			await assert.rejects(
				() => send.guide({ task: guidedTask, text: "Worker cannot guide", requestId: "req-worker" }, c),
				(err: { code?: string }) => err.code === "forbidden",
			);
		}, ctx);
	});

	it("omits our interruption diagnostic when a whole-run Stop wins either before our abortTask or while the command is still ending", async () => {
		const open = await h.harness(ctx);
		const root = (await open.durable.conversation(ROOT_CONVERSATION_ID, ctx))!;

		// Interleaving 1: InterruptsDoc commits, then Stop wins BEFORE our abortTask runs.
		{
			const readyFile = join(workDir, "race-stop-1-ready");
			h.respond([
				fauxAssistantMessage(
					[
						fauxToolCall(
							"bash",
							{ command: `echo r > ${JSON.stringify(readyFile)}; sleep 60` },
							{ id: "call_stop_win" },
						),
					],
					{ stopReason: "toolUse" },
				),
			]);
			const run = h.ask("Run for Stop-wins-first interleaving.", ctx);
			let task = 0;
			await h.host.root(
				async (c) => {
					const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
					const rows = await waitValue(cmds.running!, (r) => r.length === 1, "interleaving 1 running", h, server);
					task = rows[0]!.task;
				},
				ctx,
				{ principal: ownerPrincipal },
			);
			await eventually(() => readNonEmpty(readyFile), "interleaving 1 bash started");

			// Hold right between our InterruptsDoc commit and our abortTask, letting a whole-run Stop complete first.
			const outcome = await interruptCommand(open, MAIN_KEY, task, ownerPrincipal.name, undefined, ctx, async () => {
				await root.abort(ctx);
			});
			assert.deepEqual(outcome, { interrupted: false }, "Stop won before our abortTask");
			const settled = await run;
			assert.equal(settled.status, "unanswered");
			assert.equal(settled.reason, "aborted");

			const page = await root.entries({ order: "descending" }, 10, undefined, ctx);
			const toolEntry = page.items.find(
				(e) =>
					ToolResultEntry.is(e) &&
					(e.model?.[0] as { toolCallId?: string } | undefined)?.toolCallId === "call_stop_win",
			);
			assert.ok(toolEntry !== undefined && ToolResultEntry.is(toolEntry), "aborted tool result entry exists");
			assert.ok(
				toolEntry.data.diagnostics.some((d) => d.code === "aborted"),
				"generic aborted diagnostic kept when Stop wins before abortTask",
			);
			assert.ok(
				!toolEntry.data.diagnostics.some((d) =>
					/your run goes on|person interrupted this command/i.test(d.message),
				),
				"must not claim 'your run goes on' when Stop won before abortTask",
			);
		}

		// Interleaving 2: our interrupt marks the command FIRST, then Stop lands right after while the command is still ending.
		{
			const readyFile = join(workDir, "race-stop-2-ready");
			h.respond([
				fauxAssistantMessage(
					[
						fauxToolCall(
							"bash",
							{
								command: `trap 'sleep 0.15; exit 1' TERM; echo r > ${JSON.stringify(readyFile)}; sleep 60`,
							},
							{ id: "call_stop_after" },
						),
					],
					{ stopReason: "toolUse" },
				),
			]);
			const run = h.ask("Run for interrupt-then-Stop interleaving.", ctx);
			let task = 0;
			let runTaskId = 0;
			await h.host.root(
				async (c) => {
					const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
					const rows = await waitValue(cmds.running!, (r) => r.length === 1, "interleaving 2 running", h, server);
					task = rows[0]!.task;
				},
				ctx,
				{ principal: ownerPrincipal },
			);
			await eventually(() => readNonEmpty(readyFile), "interleaving 2 bash started");
			const liveBefore = await open.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, ctx);
			runTaskId = liveBefore?.run?.taskId ?? 0;
			assert.ok(runTaskId > 0, "active run generation task id known");

			let taskAbortSeq: number | undefined;
			let runAbortSeq: number | undefined;
			let toolResultSeq: number | undefined;
			let stopPromise: Promise<unknown> | undefined;

			const obs = open.durable.observeCommits({
				advance: (pub) => {
					for (const change of pub.changes) {
						if (change.type === "task" && change.value.id === task && change.value.abortRequested) {
							taskAbortSeq ??= pub.seq;
							stopPromise ??= root.abort(ctx);
						}
						if (change.type === "task" && change.value.id === runTaskId && change.value.abortRequested) {
							runAbortSeq ??= pub.seq;
						}
						if (change.type === "entry" && change.value.kind === ToolResultEntry.kind) {
							const callId = (change.value.model?.[0] as { toolCallId?: string } | undefined)?.toolCallId;
							if (callId === "call_stop_after") toolResultSeq ??= pub.seq;
						}
					}
				},
				end: () => {},
			});
			try {
				await h.host.root(
					async (c) => {
						const cmds = await c.get(Commands, { session: h.session, conversation: MAIN_KEY });
						await withTicks(cmds, "stop")!.interrupt({ task }, c);
					},
					ctx,
					{ principal: ownerPrincipal },
				);
				assert.ok(stopPromise !== undefined, "Stop triggered right after our interrupt marked task");
				await stopPromise;
			} finally {
				obs.detach();
			}

			const settled = await run;
			assert.equal(settled.status, "unanswered");
			assert.equal(settled.reason, "aborted");
			assert.ok(
				taskAbortSeq !== undefined &&
					runAbortSeq !== undefined &&
					toolResultSeq !== undefined &&
					taskAbortSeq < runAbortSeq &&
					runAbortSeq < toolResultSeq,
				`expected taskAbort (${taskAbortSeq}) < runAbort (${runAbortSeq}) < toolResult (${toolResultSeq})`,
			);

			const page = await root.entries({ order: "descending" }, 10, undefined, ctx);
			const toolEntry = page.items.find(
				(e) =>
					ToolResultEntry.is(e) &&
					(e.model?.[0] as { toolCallId?: string } | undefined)?.toolCallId === "call_stop_after",
			);
			assert.ok(toolEntry !== undefined && ToolResultEntry.is(toolEntry), "aborted tool result entry exists");
			assert.ok(
				toolEntry.data.diagnostics.some((d) => d.code === "aborted"),
				"generic aborted diagnostic kept when Stop arrives while command is ending",
			);
			assert.ok(
				!toolEntry.data.diagnostics.some((d) =>
					/your run goes on|person interrupted this command/i.test(d.message),
				),
				"must not claim 'your run goes on' when Stop arrived before afterTool",
			);
		}
	});
});

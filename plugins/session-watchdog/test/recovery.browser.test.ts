// Full-path browser E2E test for Session Watchdog (docs/testing.md "Which test" 5): real server with the plugin,
// real separate session worker process, real Chromium page (`openPage`), real `bash` processes, and real Global
// `WatchdogKind.configure`; only the model endpoint is scripted via a local OpenAI-completions SSE server.
//
// Proves:
// 1. Full recovery journey: Global `quietAfter: 10`, person sends a message, model runs two parallel bash commands
//    (one prints a line then hangs, sibling finishes), warning appears in the page, person interrupts with guidance,
//    warning clears, hung child process is killed, same run continues without stopping, and the next model request
//    carries partial output, our interruption diagnostic, the sibling result, and the person's guidance.
// 2. Reload while a command is quiet: warning returns immediately on the reloaded page (silence lives on the worker).

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, sessionOf, until, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type ModelId, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Browser,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	type TestServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { type WatchdogId, WatchdogKind } from "../contract.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("../", import.meta.url));
const MAIN_KEY = conversationKey(ROOT_CONVERSATION_ID);
const SHOT_PATH = "/tmp/session-watchdog-shots/real-warning.png";

type OpenAIMessage = {
	readonly role: string;
	readonly content?: string | readonly { readonly type: string; readonly text?: string }[] | null;
	readonly tool_call_id?: string;
	readonly tool_calls?: readonly {
		readonly id: string;
		readonly function: { readonly name: string; readonly arguments: string };
	}[];
};

type OpenAIRequest = {
	readonly model: string;
	readonly messages: readonly OpenAIMessage[];
};

type ScriptStep =
	| {
			readonly kind: "tool_calls";
			readonly calls: readonly {
				readonly id: string;
				readonly name: string;
				readonly arguments: Record<string, unknown>;
			}[];
	  }
	| { readonly kind: "text"; readonly text: string };

/** Local OpenAI-completions SSE server wired into `server.dataDir/models.json`, recording every full request. */
async function startScriptedModel(steps: readonly ScriptStep[]) {
	const requests: OpenAIRequest[] = [];
	const service: Server = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		const parsed = JSON.parse(body) as OpenAIRequest;
		const index = requests.length;
		requests.push(parsed);
		const step = steps[Math.min(index, steps.length - 1)]!;

		response.writeHead(200, { "content-type": "text/event-stream" });
		const send = (payload: unknown) => response.write(`data: ${JSON.stringify(payload)}\n\n`);

		if (step.kind === "tool_calls") {
			send({
				id: `chatcmpl-${index + 1}`,
				object: "chat.completion.chunk",
				choices: [
					{
						index: 0,
						delta: {
							role: "assistant",
							tool_calls: step.calls.map((call, i) => ({
								index: i,
								id: call.id,
								type: "function",
								function: { name: call.name, arguments: JSON.stringify(call.arguments) },
							})),
						},
						finish_reason: null,
					},
				],
			});
			send({
				id: `chatcmpl-${index + 1}`,
				object: "chat.completion.chunk",
				choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
			});
		} else {
			send({
				id: `chatcmpl-${index + 1}`,
				object: "chat.completion.chunk",
				choices: [{ index: 0, delta: { role: "assistant", content: step.text }, finish_reason: "stop" }],
			});
		}
		response.end("data: [DONE]\n\n");
	});

	await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`;
	return {
		requests,
		addTo: async (server: TestServer) => {
			await writeFile(
				join(server.dataDir, "models.json"),
				JSON.stringify({
					providers: {
						mock: {
							baseUrl,
							api: "openai-completions",
							apiKey: "none",
							models: [{ id: "mock-model", input: ["text"] }],
						},
					},
				}),
			);
			const store = await thingsStore(server.host, ctx);
			return server.host.root(async (root) => {
				const offered = await root.get(SessionModels, { workspace: store.pi, agents: "new" });
				const bounded = withAbortSignal(AbortSignal.timeout(10_000), root);
				await until(offered.providers, (ids) => ids.length >= 1, bounded);
				await until(offered.complete, (complete) => complete, bounded);
				const rows = await withTicks(offered, "worker")!.list({}, root);
				const row = rows.find(({ models }) => models.some((one) => one.model === "mock-model"));
				assert.ok(row !== undefined, `mock-model offered in SessionModels: ${JSON.stringify(rows)}`);
				return {
					provider: row.provider as ProviderId,
					model: "mock-model" as ModelId,
					thinking: "off" as const,
				};
			}, ctx);
		},
		close: () => new Promise<void>((resolve) => service.close(() => resolve())),
	};
}

/** Extracts plain text from an OpenAI message's `content` (string or text-part array). */
function messageText(message: OpenAIMessage): string {
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	return message.content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("\n");
}

/** Bounded wait on a page expression, failing with page state and server/browser errors on timeout. */
async function waitPage(
	browser: Browser,
	server: TestServer,
	expression: string,
	label: string,
	timeoutMs = 25_000,
	extra?: () => Record<string, unknown>,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	let lastError: unknown;
	while (Date.now() < deadline) {
		try {
			if (await browser.evaluate<boolean>(`Boolean(${expression})`)) return;
		} catch (error) {
			lastError = error;
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	const snap = await browser
		.evaluate<Record<string, unknown>>(`({
			href: location.href,
			hasWarning: document.querySelector("[data-watchdog-warning]") !== null,
			warningText: document.querySelector("[data-watchdog-warning]")?.textContent ?? null,
			hasPopover: document.querySelector("[data-watchdog-popover]") !== null,
			hasMessage: document.querySelector("[data-message]") !== null,
			bodySnippet: (document.body?.textContent ?? "").slice(0, 800),
		})`)
		.catch((e) => ({ evalError: String(e) }));
	throw new Error(
		`Timed out waiting for "${label}" after ${timeoutMs}ms.\n` +
			`page=${JSON.stringify(snap)}\n` +
			`extra=${JSON.stringify(extra?.() ?? {})}\n` +
			`server.errors=${JSON.stringify(server.errors)}\n` +
			`server.pageErrors=${JSON.stringify(server.pageErrors)}\n` +
			`browser.errors=${JSON.stringify(browser.errors)}\n` +
			`lastError=${lastError === undefined ? "none" : String(lastError)}`,
	);
}

/** Bounded polling helper for OS process state and filesystem markers. */
async function eventually<T>(check: () => T | Promise<T>, label: string, timeoutMs = 15_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let last: T | undefined;
	while (true) {
		last = await check();
		if (last) return last;
		if (Date.now() > deadline) {
			throw new Error(`eventually timed out after ${timeoutMs}ms: ${label} (last=${JSON.stringify(last)})`);
		}
		await new Promise((resolve) => setTimeout(resolve, 50));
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

/** Configures the seeded Global `WatchdogKind` thing via its real `configure` method as `opened.as`. */
async function configureGlobalQuietAfter(opened: OpenedPage, quietAfter: number): Promise<void> {
	const store = await thingsStore(opened.server.host, ctx);
	const row = (await store.placesIn(store.pi, ctx)).find((place) => place.kind === WatchdogKind.name);
	assert.ok(row !== undefined, "Global WatchdogKind thing is seeded");

	await opened.server.host.root(
		async (root) => {
			const ref = await root.get(WatchdogKind.contract, {
				workspace: store.pi,
				thing: row.thing as WatchdogId,
			});
			const edit = withTicks(ref, "edit");
			assert.ok(edit !== undefined, "owner holds edit tick on Global Watchdog settings");
			await edit.configure({ quietAfter }, root);
			await until(
				ref.quietAfter!,
				(value) => value === quietAfter,
				withAbortSignal(AbortSignal.timeout(5_000), root),
			);
		},
		ctx,
		{ principal: opened.as },
	);
}

/** Creates a real session right below Pi and opens it in Coding. */
async function openNewSession(
	opened: OpenedPage,
	name: string,
	model: { readonly provider: ProviderId; readonly model: ModelId; readonly thinking: "off" },
) {
	const store = await thingsStore(opened.server.host, ctx);
	const pi = store.pi;
	const workspace = await opened.server.host.root(async (root) => {
		const things = await root.get(Things, {});
		return (
			await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: pi,
					name,
					input: { shared: true, model, location: null, nameFromFirstMessage: false },
					by: { kind: "person", person: opened.as.person },
				},
				root,
			)
		).workspace;
	}, ctx);
	const session = sessionOf(workspace);
	await opened.open(`/w/${pi}/${workspace}?app=pi.coding.app`);
	await waitPage(
		opened.browser,
		opened.server,
		`document.querySelector("[data-message]") !== null && document.body.textContent.includes("mock-model")`,
		"session composer ready with mock-model",
	);
	return { pi, workspace, session };
}

describe("session-watchdog full-path recovery (real server, separate worker, Chromium)", () => {
	it("warns after Global quietAfter=10s, interrupts with guidance in Chromium, kills child process, and continues the same run", async () => {
		const tempDir = await mkdtemp(join(tmpdir(), "pi-watchdog-browser-"));
		const pidFile = join(tempDir, "hung-child.pid");
		const hangCommand = `sleep 90 & echo $! > ${JSON.stringify(pidFile)}; echo "partial-marker-42"; wait`;
		const siblingCommand = `echo "sibling-marker-99"`;
		const guidanceText = "Skip the hung step and summarize using partial-marker-42.";
		const finalAnswer = "Recovered cleanly using partial-marker-42 and sibling-marker-99.";

		const model = await startScriptedModel([
			{
				kind: "tool_calls",
				calls: [
					{ id: "call_hang", name: "bash", arguments: { command: hangCommand } },
					{ id: "call_sibling", name: "bash", arguments: { command: siblingCommand } },
				],
			},
			{ kind: "text", text: finalAnswer },
		]);

		let opened: OpenedPage | undefined;
		let childPid: number | undefined;
		try {
			opened = await openPage(
				{
					plugins: [PLUGIN_ROOT],
					leaveOut: ["onboarding"],
					as: (server, c) => owner(server, c),
					viewport: DESKTOP,
					ownServer: "writes models.json for the scripted model provider",
				},
				ctx,
			);
			const modelChoice = await model.addTo(opened.server);
			await configureGlobalQuietAfter(opened, 10);

			const { session } = await openNewSession(opened, "Watchdog Recovery", modelChoice);
			const { browser, server } = opened;

			// Person sends a message in the real composer.
			await browser.type("[data-message]", "Run both checks now.");
			await browser.enter();

			// Verify the session runs in a real separate worker process and the hung bash child is alive.
			const pidText = await eventually(() => readNonEmpty(pidFile), "hung bash child pid written");
			childPid = Number(pidText);
			assert.ok(Number.isInteger(childPid) && childPid > 0, `valid child pid: ${pidText}`);
			assert.equal(processAlive(childPid), true, "hung child process is running");

			const workers = await server.workers(ctx);
			const workerInfo = workers[session];
			assert.ok(workerInfo !== undefined, "session has a live worker");
			assert.equal(workerInfo.status, "running");
			assert.notEqual(workerInfo.pid, process.pid, "session runs in its own separate worker process");

			// Wait for the real 10s quiet warning to appear visibly in Chromium.
			await waitPage(
				browser,
				server,
				`document.querySelector("[data-watchdog-warning]")?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) === true`,
				"quiet warning visible after 10s",
				25_000,
				() => ({ requests: model.requests.length }),
			);

			const warningText = await browser.evaluate<string>(
				`document.querySelector("[data-watchdog-warning]")?.textContent ?? ""`,
			);
			assert.match(warningText, /Command running for/i);
			assert.match(warningText, /No output for/i);
			assert.match(warningText, /partial-marker-42/);

			// Capture the requested screenshot of the warning in this real session.
			await mkdir("/tmp/session-watchdog-shots", { recursive: true });
			await browser.screenshot(SHOT_PATH);

			// Person clicks Interrupt command, types guidance, and clicks Interrupt.
			await browser.click("[data-watchdog-warning] [data-watchdog-interrupt]");
			await waitPage(
				browser,
				server,
				`document.querySelector("[data-watchdog-popover][data-open]") !== null && document.querySelector("[data-watchdog-guidance]") !== null`,
				"interrupt popover open with guidance field",
			);
			await browser.type("[data-watchdog-guidance]", guidanceText);
			await browser.click("[data-watchdog-confirm]");

			// Warning clears, popover closes, hung child process is gone, and the SAME run delivers its answer.
			await waitPage(
				browser,
				server,
				`document.querySelector("[data-watchdog-warning]") === null && document.querySelector("[data-watchdog-popover]") === null`,
				"warning and popover cleared after interrupt",
			);
			await eventually(() => !processAlive(childPid!), "hung child process killed");
			await waitPage(
				browser,
				server,
				`document.body.textContent.includes(${JSON.stringify(finalAnswer)})`,
				"final answer shown in transcript",
				20_000,
				() => ({ requests: model.requests.length }),
			);

			// Inspect what the model actually received on its next request in the same run.
			assert.equal(model.requests.length, 2, "same run continued directly to request #2");
			const nextMessages = model.requests[1]!.messages;

			const hangToolMsg = nextMessages.find((m) => m.role === "tool" && m.tool_call_id === "call_hang");
			assert.ok(hangToolMsg !== undefined, "model received tool result for call_hang");
			const hangText = messageText(hangToolMsg);
			assert.match(hangText, /partial-marker-42/, "partial output preserved");
			assert.match(hangText, /A person interrupted this command after it ran/i, "interruption diagnostic present");
			assert.match(hangText, /printed nothing for/i, "silence duration included in diagnostic");
			assert.match(hangText, /Only this command was stopped; your run goes on/i);
			assert.match(hangText, /Use the output above and do not just run the same command again/i);
			assert.match(hangText, /timeout/i);
			assert.doesNotMatch(hangText, /Tool bash was aborted/);

			const siblingToolMsg = nextMessages.find((m) => m.role === "tool" && m.tool_call_id === "call_sibling");
			assert.ok(siblingToolMsg !== undefined, "model received tool result for call_sibling");
			const siblingText = messageText(siblingToolMsg);
			assert.match(siblingText, /sibling-marker-99/, "sibling output preserved");
			assert.doesNotMatch(siblingText, /interrupted this command/i);

			const guidanceMsg = nextMessages.find((m) => m.role === "user" && messageText(m).includes(guidanceText));
			assert.ok(guidanceMsg !== undefined, "guidance arrived as a person's user message");
			assert.match(messageText(guidanceMsg), /<sender kind="person"/, "guidance attributed to person sender");

			// Verify the run was never stopped (no runFailure on live view and no "Stopped" banner).
			const runFailure = await server.host.root(
				async (root) => {
					const conv = await root.get(AgentConversation, { session, conversation: MAIN_KEY });
					const view = await until(
						conv.view!,
						(v) => v !== null,
						withAbortSignal(AbortSignal.timeout(5_000), root),
					);
					return (view as { docs?: { "pi.live"?: { runFailure?: unknown } } })?.docs?.["pi.live"]?.runFailure;
				},
				ctx,
				{ principal: opened.as },
			);
			assert.equal(runFailure, undefined, "run was never stopped or failed");

			assert.deepEqual(server.errors, []);
			assert.deepEqual(server.pageErrors, []);
			assert.deepEqual(browser.errors, []);
		} finally {
			if (childPid !== undefined) {
				try {
					process.kill(childPid, "SIGKILL");
				} catch {
					// Already gone.
				}
			}
			try {
				await opened?.close(ctx);
			} finally {
				await model.close();
				await rm(tempDir, { recursive: true, force: true });
			}
		}
	});

	it("shows the quiet warning immediately after a page reload while a command is quiet", async () => {
		const tempDir = await mkdtemp(join(tmpdir(), "pi-watchdog-reload-"));
		const pidFile = join(tempDir, "reload-child.pid");
		const hangCommand = `sleep 90 & echo $! > ${JSON.stringify(pidFile)}; echo "reload-marker-77"; wait`;
		const finalAnswer = "Done after reload interrupt.";

		const model = await startScriptedModel([
			{
				kind: "tool_calls",
				calls: [{ id: "call_reload", name: "bash", arguments: { command: hangCommand } }],
			},
			{ kind: "text", text: finalAnswer },
		]);

		let opened: OpenedPage | undefined;
		let childPid: number | undefined;
		try {
			opened = await openPage(
				{
					plugins: [PLUGIN_ROOT],
					leaveOut: ["onboarding"],
					as: (server, c) => owner(server, c),
					viewport: DESKTOP,
					ownServer: "writes models.json for the scripted model provider",
				},
				ctx,
			);
			const modelChoice = await model.addTo(opened.server);
			await configureGlobalQuietAfter(opened, 10);

			await openNewSession(opened, "Watchdog Reload", modelChoice);
			const { browser, server } = opened;

			await browser.type("[data-message]", "Start quiet command for reload.");
			await browser.enter();

			const pidText = await eventually(() => readNonEmpty(pidFile), "reload child pid written");
			childPid = Number(pidText);
			assert.equal(processAlive(childPid), true, "reload child process alive");

			// Wait for the warning to appear after 10s of silence.
			await waitPage(
				browser,
				server,
				`document.querySelector("[data-watchdog-warning]")?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) === true`,
				"quiet warning visible before reload",
				25_000,
			);

			// Reload the real Chromium page and assert the warning returns at once (well below 10s).
			const reloadStart = Date.now();
			await browser.reload();
			await waitPage(
				browser,
				server,
				`document.querySelector("[data-watchdog-warning]")?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) === true`,
				"quiet warning returns immediately after reload",
				6_000,
			);
			const elapsedMs = Date.now() - reloadStart;
			assert.ok(elapsedMs < 6_000, `warning returned in ${elapsedMs}ms (must not restart the 10s quiet timer)`);

			const warningText = await browser.evaluate<string>(
				`document.querySelector("[data-watchdog-warning]")?.textContent ?? ""`,
			);
			assert.match(warningText, /No output for/i);
			assert.match(warningText, /reload-marker-77/);

			// Cleanly interrupt through the UI so the run finishes and child exits before teardown.
			await browser.click("[data-watchdog-warning] [data-watchdog-interrupt]");
			await waitPage(
				browser,
				server,
				`document.querySelector("[data-watchdog-popover][data-open]") !== null`,
				"interrupt popover open after reload",
			);
			await browser.click("[data-watchdog-confirm]");
			await eventually(() => !processAlive(childPid!), "reload child process killed");
			await waitPage(
				browser,
				server,
				`document.body.textContent.includes(${JSON.stringify(finalAnswer)})`,
				"final answer shown after reload interrupt",
			);

			assert.deepEqual(server.errors, []);
			assert.deepEqual(server.pageErrors, []);
			assert.deepEqual(browser.errors, []);
		} finally {
			if (childPid !== undefined) {
				try {
					process.kill(childPid, "SIGKILL");
				} catch {
					// Already gone.
				}
			}
			try {
				await opened?.close(ctx);
			} finally {
				await model.close();
				await rm(tempDir, { recursive: true, force: true });
			}
		}
	});
});

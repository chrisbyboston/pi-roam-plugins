import assert from "node:assert/strict";
import { test } from "node:test";
import type { MachineProcess, MachineProcessOptions } from "@earendil-works/pi-roam/v1/worker/environments";
import { runAcp } from "../acp.ts";

const cwd = "/work/a folder";
const prompt = "line 1\nline 2";
const sessionId = "chat-1";
const encode = (s: string) => new TextEncoder().encode(s);
const frame = (data: object) => `${JSON.stringify({ jsonrpc: "2.0", ...data })}\n`;
const update = (data: object, id = sessionId) => ({
	method: "session/update",
	params: { sessionId: id, update: data },
});
const text = (value: string) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } });
const end = { id: 3, result: { stopReason: "end_turn" } };

async function machine(resume?: string, agyPin?: { model: string; thinking: string }) {
	const abort = new AbortController();
	const writes: unknown[] = [];
	const progress: string[] = [];
	const exit = Promise.withResolvers<number>();
	let closed = 0;
	let options!: MachineProcessOptions;
	const result = runAcp({
		cli: "agy",
		pin: agyPin,
		cwd,
		prompt,
		signal: abort.signal,
		sessionId: resume,
		onProgress: (s) => progress.push(s),
		start: async (opts) => {
			options = opts;
			return {
				write: (data) => {
					assert.equal(typeof data, "string");
					assert.match(String(data), /^[^\n]+\n$/);
					writes.push(JSON.parse(String(data)));
				},
				closeStdin() {},
				close() {
					closed++;
					exit.reject(new Error("closed"));
				},
				exited: exit.promise,
			};
		},
	});
	await Promise.resolve();
	assert.deepEqual(options.argv, ["agy", "acp"]);
	assert.deepEqual(writes.shift(), {
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: { protocolVersion: 1, clientCapabilities: {} },
	});
	const emit = (...packets: object[]) => options.onStdout(encode(packets.map(frame).join("")));
	emit({ id: 1, result: { protocolVersion: 1 } });
	assert.deepEqual(writes.shift(), {
		jsonrpc: "2.0",
		id: 2,
		method: resume ? "session/resume" : "session/new",
		params: { cwd, mcpServers: [], ...(resume ? { sessionId: resume } : {}) },
	});
	return { result, abort, writes, progress, emit, bytes: options.onStdout, exit, closed: () => closed };
}

test("new chat: only the current assistant's text survives mixed frames and split UTF-8", async () => {
	const m = await machine();
	m.emit({ id: 2, result: { sessionId } });
	assert.deepEqual(m.writes.shift(), {
		jsonrpc: "2.0",
		id: 3,
		method: "session/prompt",
		params: { sessionId, prompt: [{ type: "text", text: prompt }] },
	});
	m.emit(update(text("other"), "other"), update({ ...text("private"), sessionUpdate: "agent_thought_chunk" }));
	for (const byte of encode(frame(update(text("Hi 🌍"))))) m.bytes(Uint8Array.of(byte));
	m.emit(update(text("!")), end, update(text("late")));
	assert.deepEqual(await m.result, { sessionId, answer: "Hi 🌍!", stopReason: "end_turn", activity: [] });
	assert.equal(m.closed(), 1);
});

test("resume: ignore replay, deny even allow-only requests, reject unknown RPC, summarize tools", async () => {
	const m = await machine(sessionId);
	m.emit(update(text("history")), { id: 2, result: {} });
	m.writes.shift();
	const toolCall = { toolCallId: "t", title: "Read\nfile", rawInput: { secret: "private" } };
	m.emit(
		update({ sessionUpdate: "tool_call", ...toolCall }),
		{
			id: 3,
			method: "session/request_permission",
			params: { sessionId, toolCall, options: [{ kind: "allow_always", optionId: "yes" }] },
		},
		{ id: "other", method: "fs/write_text_file" },
		update({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "failed" }),
		update(text("Blocked")),
		end,
	);
	assert.deepEqual(m.writes, [
		{ jsonrpc: "2.0", id: 3, result: { outcome: { outcome: "cancelled" } } },
		{ jsonrpc: "2.0", id: "other", error: { code: -32601, message: "Method not supported" } },
	]);
	const result = await m.result;
	assert.equal(result.answer, "Blocked");
	assert.equal(result.sessionId, sessionId);
	assert.deepEqual(result.activity, ["Read file: started", "Permission denied: Read file", "Read file: failed"]);
	assert.deepEqual(m.progress, result.activity);
});

test("resume failure never silently starts another session", async () => {
	const m = await machine(sessionId);
	m.emit({ id: 2, error: { code: -1, message: "unknown session" } });
	await assert.rejects(m.result, /unknown session/);
	assert.deepEqual(m.writes, []);
	assert.equal(m.closed(), 1);
});

test("a different resumed session ID never receives the prompt", async () => {
	const m = await machine(sessionId);
	m.emit({ id: 2, result: { sessionId: "other-chat" } });
	await assert.rejects(m.result, /Invalid agy session ID/);
	assert.deepEqual(m.writes, []);
});

test("bounded activity retains a denial through a long tool run", async () => {
	const m = await machine();
	m.emit({ id: 2, result: { sessionId } }, { id: 0, method: "session/request_permission", params: { sessionId } });
	for (let i = 0; i < 120; i++) m.emit(update({ sessionUpdate: "tool_call", title: `Read ${i}` }));
	m.emit(end);
	const { activity } = await m.result;
	assert.equal(activity.length, 100);
	assert.equal(activity[0], "Permission denied: tool request");
	assert.equal(activity.at(-1), "Read 119: started");
});

test("malformed or oversized responses fail and close the process", async () => {
	const bad = await machine();
	bad.bytes(encode("not json\n"));
	await assert.rejects(bad.result, /Invalid agy ACP JSON/);
	assert.equal(bad.closed(), 1);
	const large = await machine();
	large.emit({ id: 2, result: { sessionId } }, update(text("x".repeat(1_000_001))), end);
	await assert.rejects(large.result, /answer too large/);
	assert.equal(large.closed(), 1);
	const unframed = await machine();
	unframed.bytes(new Uint8Array(8 * 1024 * 1024));
	await assert.rejects(unframed.result, /output too large/);
	assert.equal(unframed.closed(), 1);
});

test("abort, exit, lost machine and timeout all settle without a prompt response", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const m = await machine();
	m.abort.abort(new Error("user stopped"));
	await assert.rejects(m.result, /user stopped/);
	assert.equal(m.closed(), 1);
	const exited = await machine();
	exited.exit.resolve(7);
	await assert.rejects(exited.result, /exited early \(7\)/);
	const lost = await machine();
	lost.exit.reject(new Error("connection lost"));
	await assert.rejects(lost.result, /connection lost/);
	const slow = await machine();
	t.mock.timers.tick(600_000);
	await assert.rejects(slow.result, /timed out/);
	assert.equal(slow.closed(), 1);
});

test("abort while starting settles immediately and closes a late process without sending a prompt", async () => {
	const abort = new AbortController();
	const starting = Promise.withResolvers<MachineProcess>();
	const result = runAcp({ cli: "agy", cwd, prompt, signal: abort.signal, start: () => starting.promise });
	abort.abort();
	await assert.rejects(result, { name: "AbortError" });
	let closed = false;
	starting.resolve({
		write: () => assert.fail("wrote after abort"),
		closeStdin() {},
		close: () => {
			closed = true;
		},
		exited: Promise.resolve(0),
	});
	await Promise.resolve();
	assert.ok(closed);
});

const allowed = JSON.stringify({ reason: null, allowance: { tier: "maximum" } });
function meter(opts: MachineProcessOptions, raw = allowed, code = 0): MachineProcess {
	assert.deepEqual(opts.argv, ["muse", "usage", "--json"]);
	assert.equal(opts.env?.META_API_KEY, "");
	opts.onStdout(encode(raw));
	return {
		write: () => assert.fail("prompt sent to billing check"),
		closeStdin() {},
		close() {},
		exited: Promise.resolve(code),
	};
}

test("Muse refuses API keys, missing login and unknown billing before opening ACP", async () => {
	for (const [raw, code] of [
		[allowed, 1],
		["", 1],
		["not json", 0],
		['{"allowance":null,"reason":"api_key"}', 0],
		['{"allowance":{"tier":"maximum"},"reason":"api_key"}', 0],
		['{"allowance":{}}', 0],
		['{"allowance":true}', 0],
		[allowed + " ".repeat(65536), 0],
		["{}", 0],
	] as const) {
		let count = 0;
		await assert.rejects(
			runAcp({
				cli: "muse",
				cwd,
				prompt,
				signal: new AbortController().signal,
				start: async (opts) => {
					count++;
					return meter(opts, raw, code);
				},
			}),
			/muse login/,
		);
		assert.equal(count, 1);
	}
});

test("Muse starts and resumes via its CLI only after subscription verification, with explicit images", async () => {
	const image = { type: "image", mimeType: "image/png", data: "AA==" } as const;
	for (const resume of [undefined, sessionId]) {
		const writes: Record<string, unknown>[] = [];
		let count = 0;
		const result = await runAcp({
			cli: "muse",
			cwd,
			prompt,
			images: [image],
			sessionId: resume,
			signal: new AbortController().signal,
			start: async (opts) => {
				if (!count++) return meter(opts);
				assert.deepEqual(opts.argv, ["muse", "acp", "--provider", "meta"]);
				assert.equal(opts.env?.META_API_KEY, "");
				return {
					exited: new Promise<number>(() => {}),
					close() {},
					closeStdin() {},
					write(data) {
						const msg = JSON.parse(String(data));
						writes.push(msg);
						const reply =
							msg.id === 1
								? frame({
										id: 1,
										result: {
											protocolVersion: 1,
											agentCapabilities: { promptCapabilities: { image: true } },
										},
									})
								: msg.id === 2
									? frame({ id: 2, result: resume ? {} : { sessionId } })
									: frame(update(text("done"))) + frame(end);
						queueMicrotask(() => opts.onStdout(encode(reply)));
					},
				};
			},
		});
		assert.equal(result.answer, "done");
		assert.equal(result.sessionId, sessionId);
		assert.deepEqual(
			writes.map((w) => w.method),
			["initialize", resume ? "session/resume" : "session/new", "session/prompt"],
		);
		assert.deepEqual(writes[2]?.params, { sessionId, prompt: [{ type: "text", text: prompt }, image] });
	}
});

test("Muse pins use process-local overrides and validate ACP before sending any assignment", async () => {
	const model = "muse-ember-1.1";
	const choice = { id: "model", currentValue: model };
	const thinking = { id: "thought_level", currentValue: "low" };
	for (const resume of [undefined, sessionId]) {
		for (const [configOptions, expected] of [
			[[choice], "requested (CLI)"],
			[[choice, thinking], "confirmed"],
			[[], /did not confirm model/],
			[[{ ...choice, currentValue: "other" }], /did not confirm model/],
			[[choice, { ...thinking, currentValue: "medium" }], /did not confirm thinking/],
		] as const) {
			const methods: string[] = [];
			let starts = 0;
			const task = runAcp({
				cli: "muse",
				pin: { model, thinking: "low" },
				sessionId: resume,
				cwd,
				prompt,
				signal: new AbortController().signal,
				start: async (opts) => {
					if (!starts++) return meter(opts);
					assert.deepEqual(opts.argv, [
						"muse",
						"acp",
						"--provider",
						"meta",
						"--model",
						model,
						"-c",
						'reasoning_effort="low"',
					]);
					assert.equal(opts.env?.META_API_KEY, "");
					return {
						exited: new Promise<number>(() => {}),
						close() {},
						closeStdin() {},
						write(data) {
							const msg = JSON.parse(String(data));
							methods.push(msg.method);
							const reply =
								msg.id === 1
									? { id: 1, result: { protocolVersion: 1 } }
									: msg.id === 2
										? { id: 2, result: { ...(resume ? {} : { sessionId }), configOptions } }
										: end;
							queueMicrotask(() => opts.onStdout(encode(frame(reply))));
						},
					};
				},
			});
			const setup = ["initialize", resume ? "session/resume" : "session/new"];
			if (typeof expected === "string") {
				const result = await task;
				assert.deepEqual(methods, [...setup, "session/prompt"]);
				assert.deepEqual(result.activity, [`Muse: ${model} · low ${expected}`]);
			} else {
				await assert.rejects(task, expected);
				assert.deepEqual(methods, setup);
			}
			assert.equal(starts, 2);
		}
	}
});

test("invalid Muse pins never start ACP", async () => {
	for (const pin of [
		{ model: "muse-spark-1.2", thinking: "max" },
		{ model: "muse-ember-1.1", thinking: "invalid" },
		{ model: "other", thinking: "low" },
	]) {
		await assert.rejects(
			runAcp({
				cli: "muse",
				cwd,
				prompt,
				pin,
				signal: new AbortController().signal,
				start: async (opts) => meter(opts),
			}),
			/Unsupported Muse/,
		);
	}
});

test("a cancelled or timed-out subscription check never starts Muse ACP, even after a late success", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	for (const mode of ["late", "timeout", "abort"]) {
		const abort = new AbortController();
		const starting = Promise.withResolvers<MachineProcess>();
		const exit = Promise.withResolvers<number>();
		const ready = Promise.withResolvers<void>();
		let calls = 0,
			closed = 0;
		const task = runAcp({
			cli: "muse",
			cwd,
			prompt,
			signal: abort.signal,
			start: async (opts) => {
				calls++;
				const child = {
					...meter(opts),
					exited: exit.promise,
					closeStdin: () => ready.resolve(),
					close() {
						closed++;
					},
				};
				if (mode !== "late") starting.resolve(child);
				else ready.promise.then(() => starting.resolve(child));
				return starting.promise;
			},
		});
		if (mode !== "late") await ready.promise;
		if (mode === "abort") abort.abort();
		else t.mock.timers.tick(30000);
		await assert.rejects(task, mode === "abort" ? { name: "AbortError" } : /muse login/);
		ready.resolve();
		exit.resolve(0);
		await starting.promise;
		await new Promise<void>((resolve) => setImmediate(resolve));
		assert.equal(closed, 1);
		assert.equal(calls, 1);
	}
});

test("a CLI lacking image support gets neither session nor prompt", async () => {
	const writes: string[] = [];
	await assert.rejects(
		runAcp({
			cli: "agy",
			cwd,
			prompt,
			images: [{ type: "image", data: "AA==", mimeType: "image/png" }],
			signal: new AbortController().signal,
			start: async (opts) => ({
				exited: new Promise<number>(() => {}),
				close() {},
				closeStdin() {},
				write(data) {
					writes.push(JSON.parse(String(data)).method);
					queueMicrotask(() => opts.onStdout(encode(frame({ id: 1, result: { protocolVersion: 1 } }))));
				},
			}),
		}),
		/does not support images/,
	);
	assert.deepEqual(writes, ["initialize"]);
});

const pin = { model: "gemini-4-carbon", thinking: "low" };
function settings(model: string, thinking: string, levels = ["high", "low"]) {
	return {
		configOptions: [
			{ id: "model", currentValue: model, options: [{ value: pin.model }] },
			{ id: "thought_level", currentValue: thinking, options: levels.map((value) => ({ value })) },
		],
	};
}
for (const resume of [undefined, sessionId]) {
	test(`AGY pin: ${resume ? "resume" : "new"} sets model first, then uses refreshed levels before sending prompt`, async () => {
		const m = await machine(resume, pin);
		m.emit({ id: 2, result: { sessionId, ...settings("neon", "high", ["high"]) } });
		assert.deepEqual(m.writes.shift(), {
			jsonrpc: "2.0",
			id: 3,
			method: "session/set_config_option",
			params: { sessionId, configId: "model", value: pin.model },
		});
		m.emit({ id: 3, result: settings(pin.model, "high") });
		assert.deepEqual(m.writes.shift(), {
			jsonrpc: "2.0",
			id: 4,
			method: "session/set_config_option",
			params: { sessionId, configId: "thought_level", value: "low" },
		});
		m.emit({ id: 4, result: settings(pin.model, "low") });
		assert.deepEqual(m.writes, [
			{
				jsonrpc: "2.0",
				id: 5,
				method: "session/prompt",
				params: { sessionId, prompt: [{ type: "text", text: prompt }] },
			},
		]);
		m.emit({ ...end, id: 5 });
		assert.deepEqual((await m.result).activity, ["AGY: gemini-4-carbon · low"]);
	});
}

test("AGY pin: do not send a prompt when settings are unavailable or not confirmed", async () => {
	for (const [start, ack, reason] of [
		[{}, null, /model .*unavailable/],
		[settings(pin.model, "high", ["high"]), null, /thought_level low unavailable/],
		[settings("neon", "high"), settings("neon", "low"), /did not confirm model/],
		[settings(pin.model, "high"), settings(pin.model, "high"), /did not confirm thinking/],
		[settings(pin.model, "high"), settings("neon", "low"), /did not confirm model/],
	] as const) {
		const m = await machine(undefined, pin);
		m.emit({ id: 2, result: { sessionId, ...start } });
		if (ack) m.emit({ id: 3, result: ack });
		await assert.rejects(m.result, reason);
		assert.doesNotMatch(JSON.stringify(m.writes), /session\/prompt/);
		assert.equal(m.closed(), 1);
	}
});

test("Muse closes and returns ACP before optional usage reporting, including an empty reset window", async () => {
	const empty = JSON.stringify({ schemaVersion: 1, reason: "server_sent_no_usage", allowance: null });
	for (const post of [allowed, empty, "not json"]) {
		let meters = 0;
		let closed = 0;
		let reported: unknown;
		let reporting: Promise<void> | undefined;
		const result = await runAcp({
			cli: "muse",
			cwd,
			prompt,
			signal: new AbortController().signal,
			onUsage: async (usage) => {
				reported = usage;
			},
			onUsageTask: (task) => {
				reporting = task;
			},
			start: async (opts) => {
				if (opts.argv?.[1] === "usage") {
					meters++;
					if (meters === 2) assert.equal(closed, 1, "ACP must close before the post-turn meter");
					return meter(opts, meters === 1 ? allowed : post, meters === 1 || post !== "not json" ? 0 : 1);
				}
				return {
					exited: new Promise<number>(() => {}),
					close() {
						closed++;
					},
					closeStdin() {},
					write(data) {
						const msg = JSON.parse(String(data));
						const reply =
							msg.id === 1
								? frame({ id: 1, result: { protocolVersion: 1 } })
								: msg.id === 2
									? frame({ id: 2, result: { sessionId } })
									: frame(update(text("done"))) + frame(end);
						queueMicrotask(() => opts.onStdout(encode(reply)));
					},
				};
			},
		});
		assert.equal(result.answer, "done");
		assert.ok(reporting);
		await reporting;
		assert.equal(meters, 2);
		assert.equal(closed, 1);
		if (post === "not json") assert.equal(reported, undefined);
		else assert.deepEqual(reported, JSON.parse(post));
	}
});

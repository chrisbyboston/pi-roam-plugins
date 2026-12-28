import assert from "node:assert/strict";
import { test } from "node:test";
import { type HandoffDeps, runHandoff } from "../handoff-orchestrator.ts";

test("runHandoff summarizes, names the new chat by the summary's title, then starts it", async () => {
	const calls: string[] = [];
	const logs: string[] = [];
	const result = await runHandoff({
		readContext: async () => {
			calls.push("readContext");
			return { cutoff: 42, transcriptText: "[User]: hello" };
		},
		createSession: async () => {
			calls.push("createSession");
			return { session: "sess-2", name: "Chat (handoff 1)" };
		},
		runHandoff: async (session, text) => {
			calls.push(`runHandoff:${session}:${text}`);
			return "Say hello";
		},
		nameSession: async (session, title, madeAs) => {
			calls.push(`nameSession:${session}:${madeAs}:${title}`);
			return title;
		},
		startSession: async (session) => {
			calls.push(`startSession:${session}`);
		},
		removeSession: async () => {
			calls.push("removeSession");
		},
		logError: (msg) => logs.push(msg),
	});

	assert.deepEqual(result, { session: "sess-2", name: "Say hello" });
	assert.deepEqual(calls, [
		"readContext",
		"createSession",
		"runHandoff:sess-2:[User]: hello",
		"nameSession:sess-2:Chat (handoff 1):Say hello",
		"startSession:sess-2",
	]);
	assert.deepEqual(logs, []);
});

test("runHandoff skips createSession when cutoff is null or transcript is blank", async () => {
	let created = 0;
	const logs: string[] = [];

	await assert.rejects(
		() =>
			runHandoff({
				readContext: async () => ({ cutoff: null, transcriptText: "[User]: hi" }),
				createSession: async () => {
					created += 1;
					return { session: "s", name: "n" };
				},
				runHandoff: async () => null,
				nameSession: async (_session, title) => title,
				removeSession: async () => {},
				logError: (msg) => logs.push(msg),
			}),
		/could not resolve handoff point/,
	);

	await assert.rejects(
		() =>
			runHandoff({
				readContext: async () => ({ cutoff: 1, transcriptText: "   " }),
				createSession: async () => {
					created += 1;
					return { session: "s", name: "n" };
				},
				runHandoff: async () => null,
				nameSession: async (_session, title) => title,
				removeSession: async () => {},
				logError: (msg) => logs.push(msg),
			}),
		/no text to hand off/,
	);

	assert.equal(created, 0);
	assert.equal(logs.length, 2);
});

test("runHandoff removes partial session on error and logs both primary and cleanup failures", async () => {
	const removed: string[] = [];
	const logs: string[] = [];
	const primary = new Error("summary provider offline");
	const cleanup = new Error("remove failed");

	await assert.rejects(
		() =>
			runHandoff(
				{
					readContext: async () => ({ cutoff: 10, transcriptText: "[User]: work" }),
					createSession: async () => ({ session: "partial-1", name: "Chat (handoff 1)" }),
					runHandoff: async () => {
						throw primary;
					},
					nameSession: async (_session, title) => title,
					removeSession: async (session) => {
						removed.push(session);
						throw cleanup;
					},
					logError: (msg) => logs.push(msg),
				},
				{ session: "src-1" },
			),
		(error) => error === primary,
	);

	assert.deepEqual(removed, ["partial-1"]);
	assert.equal(logs.length, 2);
	assert.ok(logs[0]!.includes("handoff failed"));
	assert.ok(logs[1]!.includes("cleanup failed for partial session"));
});

/** A handoff whose steps all work but those given, and what it did. */
function handoffWith(steps: Partial<HandoffDeps<string>>) {
	const did: string[] = [];
	const deps: HandoffDeps<string> = {
		readContext: async () => ({ cutoff: 1, transcriptText: "[User]: work" }),
		createSession: async () => ({ session: "new", name: "Chat (handoff 1)" }),
		runHandoff: async () => "A title",
		nameSession: async (_session, title) => title,
		startSession: async () => void did.push("start"),
		removeSession: async () => void did.push("remove"),
		logError: (message) => void did.push(message.includes("naming failed") ? "log naming" : "log"),
		...steps,
	};
	return { did, result: runHandoff(deps) };
}

test("a chat that can't be named, or got no title, keeps its first name and still starts", async () => {
	const unnamed = handoffWith({ nameSession: async () => Promise.reject(new Error("rename refused")) });
	assert.equal((await unnamed.result).name, "Chat (handoff 1)");
	assert.deepEqual(unnamed.did, ["log naming", "start"]);
	const untitled = handoffWith({
		runHandoff: async () => null,
		nameSession: async () => assert.fail("nothing to name it"),
	});
	assert.equal((await untitled.result).name, "Chat (handoff 1)");
	assert.deepEqual(untitled.did, ["start"]);
});

test("a chat that can't start is removed: the person still has their words to try again", async () => {
	const stuck = handoffWith({ startSession: async () => Promise.reject(new Error("no worker")) });
	await assert.rejects(() => stuck.result, /no worker/);
	assert.deepEqual(stuck.did, ["log", "remove"]);
});

test("runHandoff invokes onCreated before summarizing and onReady after starting, cleaning up on onCreated/summary failure", async () => {
	const order: string[] = [];
	await runHandoff({
		readContext: async () => {
			order.push("read");
			return { cutoff: 7, transcriptText: "[User]: hi", conversation: "1", snippet: "hi" };
		},
		createSession: async () => {
			order.push("create");
			return { session: "sq-1", name: "Chat (handoff 1)" };
		},
		onCreated: async (session, madeAs, ctx) => {
			order.push(`created:${session}:${madeAs}:${ctx.cutoff}`);
		},
		runHandoff: async () => {
			order.push("summarize");
			return "Sidequest title";
		},
		nameSession: async (_session, title) => {
			order.push(`name:${title}`);
			return title;
		},
		startSession: async () => {
			order.push("start");
		},
		onReady: async (session, name) => {
			order.push(`ready:${session}:${name}`);
		},
		removeSession: async () => {
			order.push("remove");
		},
	});
	assert.deepEqual(order, [
		"read",
		"create",
		"created:sq-1:Chat (handoff 1):7",
		"summarize",
		"name:Sidequest title",
		"start",
		"ready:sq-1:Sidequest title",
	]);

	const failedOrder: string[] = [];
	await assert.rejects(
		() =>
			runHandoff({
				readContext: async () => ({ cutoff: 7, transcriptText: "[User]: hi" }),
				createSession: async () => ({ session: "sq-bad", name: "Chat (handoff 1)" }),
				onCreated: async () => {
					failedOrder.push("created");
					throw new Error("lineage store error");
				},
				runHandoff: async () => {
					failedOrder.push("summarize");
					return null;
				},
				nameSession: async (_s, t) => t,
				onReady: async () => {
					failedOrder.push("ready");
				},
				removeSession: async (session) => {
					failedOrder.push(`remove:${session}`);
				},
				logError: () => {},
			}),
		/lineage store error/,
	);
	assert.deepEqual(failedOrder, ["created", "remove:sq-bad"]);
});

test("runHandoff preserves the active session when onReady fails after startSession", async () => {
	const events: string[] = [];
	const logs: string[] = [];
	const result = await runHandoff({
		readContext: async () => ({ cutoff: 9, transcriptText: "[User]: hi" }),
		createSession: async () => ({ session: "sq-active", name: "Chat (handoff 1)" }),
		onCreated: async () => {
			events.push("created");
		},
		runHandoff: async () => {
			events.push("summarize");
			return "Active sidequest";
		},
		nameSession: async (_s, title) => {
			events.push(`name:${title}`);
			return title;
		},
		startSession: async () => {
			events.push("start");
		},
		onReady: async () => {
			events.push("ready-attempt");
			throw new Error("transient store write failure");
		},
		removeSession: async () => {
			events.push("remove");
		},
		logError: (msg) => logs.push(msg),
	});
	assert.deepEqual(result, { session: "sq-active", name: "Active sidequest" });
	assert.deepEqual(events, ["created", "summarize", "name:Active sidequest", "start", "ready-attempt"]);
	assert.equal(logs.length, 1);
	assert.match(logs[0]!, /preserved/);
});

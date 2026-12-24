import assert from "node:assert/strict";
import { test } from "node:test";
import { runHandoff } from "../handoff-orchestrator.ts";

test("runHandoff passes transcript to target session and returns session/name", async () => {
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
		},
		removeSession: async () => {
			calls.push("removeSession");
		},
		logError: (msg) => logs.push(msg),
	});

	assert.deepEqual(result, { session: "sess-2", name: "Chat (handoff 1)" });
	assert.deepEqual(calls, ["readContext", "createSession", "runHandoff:sess-2:[User]: hello"]);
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
				runHandoff: async () => {},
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
				runHandoff: async () => {},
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

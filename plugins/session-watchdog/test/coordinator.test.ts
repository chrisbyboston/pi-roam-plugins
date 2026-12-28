// Pure unit tests for CommandsCoordinator review fixes: recovery after failed/undefined observeDoc without retry loops,
// monotonic timestamps across obs.value and queued updates, pruning metadata of finished commands while a long command
// stays active, and using BACKGROUND_CONTEXT for inspect inside setHarness.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-roam/v1";
import type { ConversationId, LiveState, Observation, Observer, TaskId } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { CommandsCoordinator } from "../commands-worker.ts";
import { COMMAND_TOOL, type RunningCommand } from "../contract.ts";

const CONV_ID = 1 as ConversationId;

/** Drains several microtask turns so async coordinator continuations settle deterministically. */
async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

type FakeHarnessHandlers = {
	inspect?: (context: Context) => Promise<{
		readonly tasks: readonly {
			readonly record: { readonly kind: string; readonly conversationId: ConversationId };
		}[];
	}>;
	snapshot?: (token: unknown, id: ConversationId, context: Context) => Promise<Readonly<LiveState> | undefined>;
	observeDoc?: (
		token: unknown,
		id: ConversationId,
		observer: Observer<Readonly<LiveState>>,
		context: Context,
	) => Promise<Observation<Readonly<LiveState>> | undefined>;
	getTask?: (
		id: TaskId,
		context: Context,
	) => Promise<{ readonly state: { readonly status: string }; readonly startedAt?: number } | undefined>;
};

function fakeHarness(handlers: FakeHarnessHandlers): OpenHarness {
	return {
		closing: false,
		durable: {
			inspect: handlers.inspect ?? (async () => ({ tasks: [] })),
			snapshot: handlers.snapshot ?? (async () => undefined),
			observeDoc: handlers.observeDoc ?? (async () => undefined),
			getTask: handlers.getTask ?? (async () => undefined),
		},
	} as unknown as OpenHarness;
}

describe("CommandsCoordinator review fixes", () => {
	it("recovers on next viewer subscribe or next command after observeDoc rejects or returns undefined with a pending start, without a retry loop", async () => {
		const liveRunning: LiveState = {
			tools: [{ callId: "c1", name: COMMAND_TOOL, status: "running", taskId: 1 as TaskId }],
		};

		// Case A: observeDoc rejects on first attempt, succeeds once a viewer subscribes later.
		{
			let observeCalls = 0;
			let shouldFail = true;
			const coordinator = new CommandsCoordinator();
			try {
				const open = fakeHarness({
					snapshot: async () => liveRunning,
					observeDoc: async () => {
						observeCalls += 1;
						if (shouldFail) throw new Error("transient observe failure");
						return { value: liveRunning, detach: () => {} };
					},
					getTask: async () => ({ state: { status: "running" }, startedAt: 1000 }),
				});
				coordinator.setHarness(open);
				await flushMicrotasks();

				coordinator.noteStarting(CONV_ID, 1, "sleep 60", 1000);
				await flushMicrotasks();
				assert.equal(observeCalls, 1, "no background retry loop after failure");

				shouldFail = false;
				let seen: readonly RunningCommand[] = [];
				const unsub = coordinator.subscribe(CONV_ID, (rows) => {
					seen = rows;
				});
				await flushMicrotasks();
				assert.equal(observeCalls, 2, "viewer subscribe triggers recovery after rejection");
				assert.equal(seen.length, 1, "viewer receives running command after recovery");
				assert.equal(seen[0]!.task, 1);
				unsub();
			} finally {
				coordinator.close();
			}
		}

		// Case B: observeDoc returns undefined while a pending start is live, then recovers on next viewer or next command.
		for (const trigger of ["viewer", "command"] as const) {
			let observeCalls = 0;
			let docExists = false;
			const coordinator = new CommandsCoordinator();
			try {
				const open = fakeHarness({
					snapshot: async () => (docExists ? liveRunning : undefined),
					observeDoc: async () => {
						observeCalls += 1;
						if (!docExists) return undefined;
						return { value: liveRunning, detach: () => {} };
					},
					getTask: async () => ({ state: { status: "running" }, startedAt: 1000 }),
				});
				coordinator.setHarness(open);
				await flushMicrotasks();

				coordinator.noteStarting(CONV_ID, 1, "sleep 60", 1000);
				await flushMicrotasks();
				assert.equal(observeCalls, 1, "no background retry loop after undefined observeDoc");

				docExists = true;
				let seen: readonly RunningCommand[] = [];
				if (trigger === "viewer") {
					const unsub = coordinator.subscribe(CONV_ID, (rows) => {
						seen = rows;
					});
					await flushMicrotasks();
					assert.equal(observeCalls, 2, "viewer subscribe triggers recovery after undefined observeDoc");
					assert.equal(seen.length, 1);
					unsub();
				} else {
					coordinator.noteStarting(CONV_ID, 2, "echo next", 2000);
					await flushMicrotasks();
					assert.equal(observeCalls, 2, "next command triggers recovery after undefined observeDoc");
					assert.ok(coordinator.timingOf(CONV_ID, 1) !== undefined);
				}
			} finally {
				coordinator.close();
			}
		}
	});

	it("keeps timestamps non-decreasing when advance fires before observeDoc resolves", async () => {
		const realNow = Date.now;
		let clock = 10_000;
		Date.now = () => clock;
		const coordinator = new CommandsCoordinator();
		try {
			const deferred = Promise.withResolvers<Observation<Readonly<LiveState>> | undefined>();
			let capturedObserver: Observer<Readonly<LiveState>> | undefined;
			const open = fakeHarness({
				observeDoc: async (_token, _id, observer) => {
					capturedObserver = observer;
					return deferred.promise;
				},
			});
			coordinator.setHarness(open);
			await flushMicrotasks();

			coordinator.noteStarting(CONV_ID, 1, "cmd-1", 10_000);
			coordinator.noteStarting(CONV_ID, 2, "cmd-2", 10_000);
			await flushMicrotasks();
			assert.ok(capturedObserver !== undefined, "observeDoc called");

			const initialLive: LiveState = {
				tools: [
					{ callId: "c1", name: COMMAND_TOOL, status: "running", taskId: 1 as TaskId, output: "a" },
					{ callId: "c2", name: COMMAND_TOOL, status: "running", taskId: 2 as TaskId, output: "x" },
				],
			};

			// Queued update arrives at t=10_010 updating cmd-1 (leaving cmd-2 unchanged), BEFORE observeDoc resolves at t=10_050.
			clock = 10_010;
			const queuedLive: LiveState = {
				tools: [
					{ callId: "c1", name: COMMAND_TOOL, status: "running", taskId: 1 as TaskId, output: "ab" },
					{ callId: "c2", name: COMMAND_TOOL, status: "running", taskId: 2 as TaskId, output: "x" },
				],
			};
			capturedObserver.advance({ kind: "value", value: queuedLive, ops: [], retired: false }, BACKGROUND_CONTEXT);

			clock = 10_050;
			deferred.resolve({ value: initialLive, detach: () => {} });
			await flushMicrotasks();

			const timing1 = coordinator.timingOf(CONV_ID, 1)!;
			const timing2 = coordinator.timingOf(CONV_ID, 2)!;
			assert.ok(
				timing1.lastOutputAt! >= timing2.lastOutputAt!,
				`expected cmd-1 lastOutputAt (${timing1.lastOutputAt}) >= cmd-2 lastOutputAt (${timing2.lastOutputAt})`,
			);
			assert.ok(
				timing2.lastOutputAt! <= 10_010,
				`expected initialLive output timestamp (${timing2.lastOutputAt}) <= queued update timestamp (10010)`,
			);
		} finally {
			Date.now = realNow;
			coordinator.close();
		}
	});

	it("prunes meta and fetchingMeta of finished commands while a long-running command keeps the conversation active", async () => {
		const coordinator = new CommandsCoordinator();
		try {
			let observer: Observer<Readonly<LiveState>> | undefined;
			const pendingBackfill = Promise.withResolvers<
				{ readonly state: { readonly status: string }; readonly startedAt?: number } | undefined
			>();
			const longSlot = { callId: "c1", name: COMMAND_TOOL, status: "running" as const, taskId: 1 as TaskId };
			const open = fakeHarness({
				observeDoc: async (_token, _id, obs) => {
					observer = obs;
					return { value: { tools: [longSlot] }, detach: () => {} };
				},
				getTask: async () => pendingBackfill.promise,
			});
			coordinator.setHarness(open);
			await flushMicrotasks();

			coordinator.noteStarting(CONV_ID, 1, "long-cmd", 1000);
			await flushMicrotasks();
			assert.ok(observer !== undefined);

			// Run 30 short commands beside the long command, plus one (task 99) that triggers a slow backfill and finishes first.
			for (let task = 2; task <= 31; task += 1) {
				coordinator.noteStarting(CONV_ID, task, `short-${task}`, 1000 + task);
				observer.advance(
					{
						kind: "value",
						value: {
							tools: [
								longSlot,
								{ callId: `c${task}`, name: COMMAND_TOOL, status: "running", taskId: task as TaskId },
							],
						},
						ops: [],
						retired: false,
					},
					BACKGROUND_CONTEXT,
				);
				await flushMicrotasks();

				observer.advance(
					{
						kind: "value",
						value: {
							tools: [
								longSlot,
								{ callId: `c${task}`, name: COMMAND_TOOL, status: "done", taskId: task as TaskId },
							],
						},
						ops: [],
						retired: false,
					},
					BACKGROUND_CONTEXT,
				);
				await flushMicrotasks();
			}

			// Task 99 appears without prior noteStarting (triggers #backfillMeta), finishes before backfill resolves.
			observer.advance(
				{
					kind: "value",
					value: {
						tools: [longSlot, { callId: "c99", name: COMMAND_TOOL, status: "running", taskId: 99 as TaskId }],
					},
					ops: [],
					retired: false,
				},
				BACKGROUND_CONTEXT,
			);
			await flushMicrotasks();
			observer.advance(
				{
					kind: "value",
					value: {
						tools: [longSlot, { callId: "c99", name: COMMAND_TOOL, status: "done", taskId: 99 as TaskId }],
					},
					ops: [],
					retired: false,
				},
				BACKGROUND_CONTEXT,
			);
			await flushMicrotasks();
			pendingBackfill.resolve({ state: { status: "terminal" }, startedAt: 1099 });
			await flushMicrotasks();

			assert.ok(coordinator.timingOf(CONV_ID, 1) !== undefined, "long command still tracked");
			for (let task = 2; task <= 31; task += 1) {
				assert.equal(coordinator.timingOf(CONV_ID, task), undefined, `finished command ${task} pruned from meta`);
			}
			assert.equal(
				coordinator.timingOf(CONV_ID, 99),
				undefined,
				"late backfill does not re-insert finished command",
			);
		} finally {
			coordinator.close();
		}
	});

	it("uses BACKGROUND_CONTEXT for inspect in setHarness", async () => {
		const coordinator = new CommandsCoordinator();
		try {
			const inspectContexts: Context[] = [];
			const liveRunning: LiveState = {
				tools: [{ callId: "c1", name: COMMAND_TOOL, status: "running", taskId: 1 as TaskId }],
			};
			const open = fakeHarness({
				inspect: async (inspectCtx) => {
					inspectContexts.push(inspectCtx);
					return { tasks: [{ record: { kind: "pi.tool", conversationId: CONV_ID } }] };
				},
				snapshot: async () => liveRunning,
				observeDoc: async () => ({ value: liveRunning, detach: () => {} }),
				getTask: async () => ({ state: { status: "running" }, startedAt: 5000 }),
			});

			coordinator.setHarness(open);
			await flushMicrotasks();

			assert.equal(inspectContexts.length, 1);
			assert.equal(inspectContexts[0], BACKGROUND_CONTEXT, "inspect must run under BACKGROUND_CONTEXT");
			assert.ok(coordinator.timingOf(CONV_ID, 1) !== undefined, "already-running command picked up by inspect");
		} finally {
			coordinator.close();
		}
	});
});

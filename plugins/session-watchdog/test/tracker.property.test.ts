// Property and unit tests for the pure command tracker reducer and interruption diagnostic formatting.
// Pure tier: no server or harness needed; seeded random traces verify every silence, timer, ordering and
// publish-suppression invariant.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LiveState, NestedToolSlot, TaskId, ToolSlot } from "@earendil-works/pi-roam/v1/worker";
import { COMMAND_MAX, COMMAND_TOOL } from "../contract.ts";
import { formatDuration, interruptDiagnosticMessage } from "../interrupt.ts";
import {
	type CommandMeta,
	commandOf,
	EMPTY_TRACKER,
	findRunningCommandSlot,
	hasActiveCommandSlot,
	keepWaitingInTracker,
	reduceTracker,
	refreshTracker,
	truncateCommand,
} from "../tracker.ts";

/** Deterministic PRNG (Mulberry32) so every failure reproduces with the same seed. */
function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

type SimCommand = {
	readonly task: number;
	readonly kind: "model" | "nested1" | "nested2";
	readonly rootCallId: string;
	readonly callId: string;
	readonly parentTaskId?: number;
	readonly parentCallId?: string;
	readonly name: string;
	readonly rawCommand: string;
	status: "pending" | "running" | "sleeping" | "waiting" | "done";
	output: string;
	droppedBytes: number;
	/** Reference expectations once running. */
	startedAt?: number;
	lastOutputAt?: number;
	acknowledgedAt?: number;
	hadOutput?: boolean;
	metaKnown: boolean;
};

describe("tracker reducer properties", () => {
	it("holds silence, quietSince, ordering, publish-suppression and nextWakeAt invariants across seeded traces", () => {
		const rand = mulberry32(20260417);
		const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));

		for (let trace = 0; trace < 250; trace += 1) {
			let now = 1_700_000_000_000 + int(0, 100_000);
			let quietAfter = int(10, 120);
			let nextTask = 1;
			const commands = new Map<number, SimCommand>();
			const meta = new Map<number, CommandMeta>();
			let tracker = EMPTY_TRACKER;

			// Parent script slot for nested calls.
			const scriptTask = 900_000 + trace;
			const scriptCallId = `call_script_${trace}`;
			const nestedParentTask = 950_000 + trace;

			const buildLive = (): LiveState => {
				const tools: ToolSlot[] = [
					{
						callId: scriptCallId,
						name: "codemode",
						status: "running",
						taskId: scriptTask as TaskId,
					},
				];
				const nestedTools: NestedToolSlot[] = [
					{
						callId: `${scriptCallId}/helper`,
						parentCallId: scriptCallId,
						parentTaskId: scriptTask as TaskId,
						name: "read",
						taskId: nestedParentTask as TaskId,
						arguments: { path: "a.ts" },
						status: "running",
					},
				];
				for (const cmd of commands.values()) {
					if (cmd.kind === "model") {
						tools.push({
							callId: cmd.callId,
							name: cmd.name,
							status: cmd.status,
							taskId: cmd.task as TaskId,
							...(cmd.output === "" ? {} : { output: cmd.output }),
							...(cmd.droppedBytes === 0 ? {} : { droppedBytes: cmd.droppedBytes }),
						});
					} else {
						nestedTools.push({
							callId: cmd.callId,
							parentCallId: cmd.parentCallId!,
							parentTaskId: cmd.parentTaskId! as TaskId,
							name: cmd.name,
							taskId: cmd.task as TaskId,
							arguments: { command: cmd.rawCommand },
							status: cmd.status,
							...(cmd.output === "" ? {} : { output: cmd.output }),
							...(cmd.droppedBytes === 0 ? {} : { droppedBytes: cmd.droppedBytes }),
						});
					}
				}
				return { tools, nestedTools };
			};

			const verify = (prevRows: typeof tracker.rows, changed: boolean, label: string) => {
				const expectedRunning = [...commands.values()]
					.filter((c) => c.name === COMMAND_TOOL && c.status === "running")
					.sort((a, b) => a.startedAt! - b.startedAt! || a.task - b.task);

				assert.equal(tracker.rows.length, expectedRunning.length, `${label}: row count`);
				assert.equal(tracker.byTask.size, expectedRunning.length, `${label}: byTask size`);

				const quietAfterMs = quietAfter * 1000;
				let expectedNextWake: number | null = null;

				for (let i = 0; i < expectedRunning.length; i += 1) {
					const sim = expectedRunning[i]!;
					const row = tracker.rows[i]!;
					assert.equal(row.task, sim.task, `${label}: task order at ${i}`);
					assert.equal(row.toolCall, sim.rootCallId, `${label}: root toolCall`);
					assert.ok(row.command.length <= COMMAND_MAX, `${label}: command length bound`);
					assert.ok(row.command.isWellFormed(), `${label}: command UTF-16 well-formed`);
					assert.equal(row.startedAt, sim.startedAt, `${label}: startedAt`);

					const expectedCommand = sim.kind !== "model" || sim.metaKnown ? truncateCommand(sim.rawCommand) : "";
					assert.equal(row.command, expectedCommand, `${label}: command text`);

					const waitingSince = Math.max(sim.lastOutputAt!, sim.acknowledgedAt ?? sim.startedAt!);
					const quietAt = waitingSince + quietAfterMs;
					const shouldBeQuiet = now >= quietAt;
					assert.equal(
						row.quietSince,
						shouldBeQuiet ? sim.lastOutputAt! : null,
						`${label}: quietSince for task ${sim.task}`,
					);
					if (row.quietSince !== null) {
						assert.ok(row.quietSince >= row.startedAt, `${label}: quietSince >= startedAt`);
						assert.ok(row.quietSince <= now, `${label}: quietSince <= now`);
					} else if (expectedNextWake === null || quietAt < expectedNextWake) {
						expectedNextWake = quietAt;
					}
				}

				assert.equal(tracker.nextWakeAt, expectedNextWake, `${label}: nextWakeAt`);

				if (!changed) {
					assert.equal(tracker.rows, prevRows, `${label}: unchanged step preserves rows reference`);
				}

				// Timer invariant: if nextWakeAt is set, 1ms earlier changes nothing; at nextWakeAt a row becomes quiet.
				if (tracker.nextWakeAt !== null) {
					assert.ok(tracker.nextWakeAt > now, `${label}: nextWakeAt strictly in the future`);
					const before = refreshTracker(tracker, tracker.nextWakeAt - 1, quietAfter);
					assert.equal(before.changed, false, `${label}: 1ms before nextWakeAt does not flip quiet`);
					const atWake = refreshTracker(tracker, tracker.nextWakeAt, quietAfter);
					assert.equal(atWake.changed, true, `${label}: at nextWakeAt flips at least one command to quiet`);
				}
			};

			for (let step = 0; step < 35; step += 1) {
				now += int(0, 40_000);
				const op = int(0, 8);
				const runningCmds = [...commands.values()].filter((c) => c.status === "running");
				const allCmds = [...commands.values()];

				if (op === 0 || (op === 1 && allCmds.length < 2)) {
					// Add a new tool call (model bash, nested bash, 2-level nested bash, or non-bash).
					const task = nextTask++;
					const roll = int(0, 3);
					const kind: SimCommand["kind"] =
						roll === 0 ? "model" : roll === 1 ? "nested1" : roll === 2 ? "nested2" : "model";
					const isBash = roll !== 3;
					const rawCommand = `${"echo ".repeat(int(1, 130))}${task}`;
					const rootCallId = kind === "model" ? `call_${task}` : scriptCallId;
					const callId =
						kind === "model"
							? rootCallId
							: kind === "nested1"
								? `${scriptCallId}/${task}`
								: `${scriptCallId}/helper/${task}`;
					const startRunning = rand() < 0.7;
					const metaKnown = kind !== "model" || rand() < 0.8;
					const startedAt = now;
					const cmd: SimCommand = {
						task,
						kind,
						rootCallId,
						callId,
						...(kind === "nested1" ? { parentTaskId: scriptTask, parentCallId: scriptCallId } : {}),
						...(kind === "nested2"
							? { parentTaskId: nestedParentTask, parentCallId: `${scriptCallId}/helper` }
							: {}),
						name: isBash ? COMMAND_TOOL : "read",
						rawCommand,
						status: startRunning ? "running" : "pending",
						output: "",
						droppedBytes: 0,
						metaKnown,
						...(startRunning && isBash ? { startedAt, lastOutputAt: startedAt, hadOutput: false } : {}),
					};
					commands.set(task, cmd);
					if (metaKnown) {
						meta.set(task, { command: rawCommand, startedAt });
					}
					const prevRows = tracker.rows;
					const res = reduceTracker(tracker, buildLive(), now, quietAfter, meta);
					tracker = res.state;
					verify(prevRows, res.changed, `t${trace}/s${step}/add`);
				} else if (op === 2 && allCmds.length > 0) {
					// Transition status of an existing command.
					const cmd = allCmds[int(0, allCmds.length - 1)]!;
					const statuses: SimCommand["status"][] = ["pending", "running", "sleeping", "waiting", "done"];
					const nextStatus = statuses[int(0, statuses.length - 1)]!;
					const wasRunning = cmd.status === "running";
					cmd.status = nextStatus;
					if (cmd.name === COMMAND_TOOL && !wasRunning && nextStatus === "running") {
						const known = meta.get(cmd.task);
						cmd.startedAt = known?.startedAt ?? now;
						const hasOut = cmd.output !== "" || cmd.droppedBytes > 0;
						cmd.hadOutput = hasOut;
						cmd.lastOutputAt = hasOut ? Math.max(cmd.startedAt, now) : cmd.startedAt;
						cmd.acknowledgedAt = undefined;
					} else if (nextStatus !== "running") {
						cmd.acknowledgedAt = undefined;
					}
					const prevRows = tracker.rows;
					const res = reduceTracker(tracker, buildLive(), now, quietAfter, meta);
					tracker = res.state;
					verify(prevRows, res.changed, `t${trace}/s${step}/status`);
				} else if ((op === 3 || op === 4) && runningCmds.length > 0) {
					// Emit output: either append text or bump droppedBytes with identical text.
					const cmd = runningCmds[int(0, runningCmds.length - 1)]!;
					const wasQuiet =
						cmd.name === COMMAND_TOOL && tracker.rows.find((r) => r.task === cmd.task)?.quietSince !== null;
					if (rand() < 0.5) {
						cmd.output += `line-${step}\n`;
					} else {
						cmd.droppedBytes += int(1, 512);
					}
					if (cmd.name === COMMAND_TOOL) {
						cmd.lastOutputAt = Math.max(cmd.startedAt!, now);
						cmd.hadOutput = true;
						cmd.acknowledgedAt = undefined;
					}
					const prevRows = tracker.rows;
					const res = reduceTracker(tracker, buildLive(), now, quietAfter, meta);
					tracker = res.state;
					if (cmd.name === COMMAND_TOOL && !wasQuiet) {
						// Output on a non-quiet command must never publish unless another command just crossed quietAfter.
						const otherFlipped = res.state.rows.some(
							(r) => r.task !== cmd.task && prevRows.find((p) => p.task === r.task)?.quietSince !== r.quietSince,
						);
						if (!otherFlipped) {
							assert.equal(
								res.changed,
								false,
								`t${trace}/s${step}: output on non-quiet command did not publish`,
							);
						}
					}
					verify(prevRows, res.changed, `t${trace}/s${step}/output`);
				} else if (op === 5 && runningCmds.length > 0) {
					// Keep waiting on a running command, or verify an unknown task id is a pure no-op.
					const bashRunning = runningCmds.filter((c) => c.name === COMMAND_TOOL);
					if (bashRunning.length > 0 && rand() < 0.85) {
						const target = bashRunning[int(0, bashRunning.length - 1)]!;
						target.acknowledgedAt = Math.max(now, target.lastOutputAt!);
						const prevRows = tracker.rows;
						const res = keepWaitingInTracker(tracker, target.task, now, quietAfter);
						tracker = res.state;
						verify(prevRows, res.changed, `t${trace}/s${step}/keepWaiting`);
					} else {
						const noop = keepWaitingInTracker(tracker, 999_999, now, quietAfter);
						assert.equal(noop.state, tracker, `t${trace}/s${step}: unknown keepWaiting returns same state`);
						assert.equal(noop.changed, false, `t${trace}/s${step}: unknown keepWaiting changed=false`);
					}
				} else if (op === 6) {
					// Change quietAfter live.
					quietAfter = int(10, 120);
					const prevRows = tracker.rows;
					const res = refreshTracker(tracker, now, quietAfter);
					tracker = res.state;
					verify(prevRows, res.changed, `t${trace}/s${step}/quietAfter`);
				} else if (op === 7 && tracker.nextWakeAt !== null) {
					// Jump directly to nextWakeAt as the armed timer would.
					now = tracker.nextWakeAt;
					const prevRows = tracker.rows;
					const res = refreshTracker(tracker, now, quietAfter);
					tracker = res.state;
					verify(prevRows, res.changed, `t${trace}/s${step}/timerWake`);
				} else if (op === 8) {
					// Backfill missing metadata for a running model command.
					const missing = runningCmds.find((c) => c.kind === "model" && !c.metaKnown);
					if (missing !== undefined && missing.name === COMMAND_TOOL) {
						missing.metaKnown = true;
						const realStart = missing.startedAt! - int(0, 5000);
						meta.set(missing.task, { command: missing.rawCommand, startedAt: realStart });
						missing.startedAt = realStart;
						if (!missing.hadOutput) missing.lastOutputAt = realStart;
						const prevRows = tracker.rows;
						const res = reduceTracker(tracker, buildLive(), now, quietAfter, meta);
						tracker = res.state;
						verify(prevRows, res.changed, `t${trace}/s${step}/backfill`);
					}
				}
			}

			// Clearing LiveDoc drops everything cleanly.
			const cleared = reduceTracker(tracker, undefined, now + 1000, quietAfter, meta);
			assert.equal(cleared.state.byTask.size, 0);
			assert.deepEqual(cleared.state.rows, []);
			assert.equal(cleared.state.nextWakeAt, null);
		}
	});
});

describe("tracker edge cases and helpers", () => {
	it("treats droppedBytes increase as new output even when retained output text is unchanged", () => {
		const live1: LiveState = {
			tools: [
				{
					callId: "c1",
					name: COMMAND_TOOL,
					status: "running",
					taskId: 1 as TaskId,
					output: "same\n",
					droppedBytes: 100,
				},
			],
		};
		const meta = new Map<number, CommandMeta>([[1, { command: "yes same", startedAt: 1000 }]]);
		let step = reduceTracker(EMPTY_TRACKER, live1, 1000, 10, meta);
		// Becomes quiet at 11_000.
		step = refreshTracker(step.state, 11_000, 10);
		assert.equal(step.state.rows[0]?.quietSince, 1000);

		// Identical `output`, bumped `droppedBytes`: clears quietSince and moves lastOutputAt to 12_000.
		const live2: LiveState = {
			tools: [
				{
					callId: "c1",
					name: COMMAND_TOOL,
					status: "running",
					taskId: 1 as TaskId,
					output: "same\n",
					droppedBytes: 250,
				},
			],
		};
		step = reduceTracker(step.state, live2, 12_000, 10, meta);
		assert.equal(step.changed, true);
		assert.equal(step.state.rows[0]?.quietSince, null);
		assert.equal(step.state.nextWakeAt, 22_000);

		// Quiet again at 22_000, with quietSince pointing at 12_000 (the real last output).
		step = refreshTracker(step.state, 22_000, 10);
		assert.equal(step.state.rows[0]?.quietSince, 12_000);
	});

	it("truncates commands to COMMAND_MAX without splitting a surrogate pair", () => {
		const prefix = "a".repeat(COMMAND_MAX - 1);
		const emoji = "🚀"; // 2 UTF-16 code units
		const cut = truncateCommand(`${prefix}${emoji}tail`);
		assert.equal(cut.length, COMMAND_MAX - 1);
		assert.ok(cut.isWellFormed());
		assert.equal(commandOf({ command: "echo hi" }), "echo hi");
		assert.equal(commandOf({ command: 123 }), "");
		assert.equal(commandOf(null), "");
	});

	it("enforces the trust boundary in findRunningCommandSlot and active check in hasActiveCommandSlot", () => {
		const live: LiveState = {
			tools: [
				{ callId: "c1", name: COMMAND_TOOL, status: "pending", taskId: 1 as TaskId },
				{ callId: "c2", name: "read", status: "running", taskId: 2 as TaskId },
				{ callId: "c3", name: COMMAND_TOOL, status: "done", taskId: 3 as TaskId },
				{ callId: "c4", name: COMMAND_TOOL, status: "running", taskId: 4 as TaskId },
			],
			nestedTools: [
				{
					callId: "c2/1",
					parentCallId: "c2",
					parentTaskId: 2 as TaskId,
					name: COMMAND_TOOL,
					taskId: 5 as TaskId,
					arguments: { command: "sleep 60" },
					status: "running",
				},
			],
		};
		assert.equal(hasActiveCommandSlot(live), true);
		assert.equal(findRunningCommandSlot(live, 1), undefined);
		assert.equal(findRunningCommandSlot(live, 2), undefined);
		assert.equal(findRunningCommandSlot(live, 3), undefined);
		assert.equal(findRunningCommandSlot(live, 4)?.taskId, 4);
		assert.equal(findRunningCommandSlot(live, 5)?.taskId, 5);
		assert.equal(findRunningCommandSlot(live, 99), undefined);
		assert.equal(
			hasActiveCommandSlot({ tools: [{ callId: "c3", name: COMMAND_TOOL, status: "done", taskId: 3 as TaskId }] }),
			false,
		);
	});

	it("formats durations and interruption diagnostics clearly", () => {
		assert.equal(formatDuration(0), "less than a second");
		assert.equal(formatDuration(999), "less than a second");
		assert.equal(formatDuration(1_000), "1 second");
		assert.equal(formatDuration(45_000), "45 seconds");
		assert.equal(formatDuration(60_000), "1 minute");
		assert.equal(formatDuration(135_000), "2 minutes 15 seconds");
		assert.equal(formatDuration(3_600_000), "1 hour");
		assert.equal(formatDuration(3_900_000), "1 hour 5 minutes");

		const message = interruptDiagnosticMessage({
			task: 7,
			by: "Chris",
			why: "command_interrupted",
			at: 2_280_000,
			startedAt: 0,
			lastOutputAt: 1_080_000,
		});
		assert.match(message, /person interrupted this command after it ran 38 minutes/i);
		assert.match(message, /printed nothing for 20 minutes/i);
		assert.match(message, /only this command was interrupted/i);
		assert.match(message, /Only this command was interrupted/i);
		assert.match(message, /use the output above/i);
		assert.match(message, /timeout/i);
	});
});

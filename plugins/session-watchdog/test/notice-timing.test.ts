// Pure unit tests for running command visibility, ordering, capping, duration units and tick scheduling.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import {
	durationParts,
	isVisibleCommand,
	nextTickDelay,
	QUIET_LINE_AFTER_MS,
	singleLineCommand,
	visibleCommands,
} from "../command-timing.ts";
import type { RunningCommand } from "../contract.ts";

const NOW = 1_700_000_000_000;
const ts = (ms: number): EpochMs => ms as EpochMs;

function cmd(overrides: Partial<RunningCommand> & { task: number }): RunningCommand {
	return {
		toolCall: `call-${overrides.task}`,
		command: `echo ${overrides.task}`,
		startedAt: ts(NOW),
		quietSince: null,
		...overrides,
	};
}

describe("command-timing", () => {
	it("hides fresh commands under 60 s and shows at 60 s or when quiet", () => {
		assert.equal(isVisibleCommand(cmd({ task: 1, startedAt: ts(NOW - 59_999) }), NOW), false);
		assert.equal(isVisibleCommand(cmd({ task: 2, startedAt: ts(NOW - QUIET_LINE_AFTER_MS) }), NOW), true);
		assert.equal(
			isVisibleCommand(cmd({ task: 3, startedAt: ts(NOW - 15_000), quietSince: ts(NOW - 10_000) }), NOW),
			true,
		);
	});

	it("orders visible commands oldest first, always shows quiet commands, and folds only running lines", () => {
		const running = [
			cmd({ task: 4, startedAt: ts(NOW - 90_000) }),
			cmd({ task: 1, startedAt: ts(NOW - 300_000) }),
			cmd({ task: 5, startedAt: ts(NOW - 10_000) }), // fresh, hidden
			cmd({ task: 3, startedAt: ts(NOW - 180_000) }),
			cmd({ task: 2, startedAt: ts(NOW - 180_000) }), // same start as 3, smaller task wins
			cmd({ task: 6, startedAt: ts(NOW - 20_000), quietSince: ts(NOW - 10_000) }), // quiet 4th command: never folded
		];
		const folded = visibleCommands(running, NOW);
		assert.deepEqual(
			folded.shown.map((c) => c.task),
			[1, 2, 3, 6],
		);
		assert.equal(folded.more, 1);

		const expanded = visibleCommands(running, NOW, true);
		assert.deepEqual(
			expanded.shown.map((c) => c.task),
			[1, 2, 3, 4, 6],
		);
		assert.equal(expanded.more, 0);
		assert.equal(expanded.canFold, true);
	});

	it("breaks durations into seconds below a minute, minutes below an hour, then hours", () => {
		assert.deepEqual(durationParts(-5_000), { kind: "seconds", seconds: 0 });
		assert.deepEqual(durationParts(0), { kind: "seconds", seconds: 0 });
		assert.deepEqual(durationParts(59_999), { kind: "seconds", seconds: 59 });
		assert.deepEqual(durationParts(60_000), { kind: "minutes", minutes: 1 });
		assert.deepEqual(durationParts(12 * 60_000 + 30_000), { kind: "minutes", minutes: 12 });
		assert.deepEqual(durationParts(60 * 60_000), { kind: "hours", hours: 1, minutes: 0 });
		assert.deepEqual(durationParts(75 * 60_000), { kind: "hours", hours: 1, minutes: 15 });
	});

	it("schedules no timer when empty, wakes at 60 s for fresh, 1 s under a minute, 1 min at/above", () => {
		assert.equal(nextTickDelay([], NOW), undefined);
		assert.equal(nextTickDelay([cmd({ task: 1, startedAt: ts(NOW - 12_000) })], NOW), 48_000);
		assert.equal(nextTickDelay([cmd({ task: 1, startedAt: ts(NOW - 120_000) })], NOW), 60_000);
		assert.equal(nextTickDelay([cmd({ task: 1, startedAt: ts(NOW - 125_000) })], NOW), 55_000);
		assert.equal(
			nextTickDelay([cmd({ task: 1, startedAt: ts(NOW - 25_400), quietSince: ts(NOW - 10_400) })], NOW),
			600,
		);
	});

	it("collapses multi-line commands to a single trimmed line", () => {
		assert.equal(singleLineCommand("  npm run test\n\t-- --watch  \n"), "npm run test -- --watch");
	});
});

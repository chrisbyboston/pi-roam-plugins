// Pure timing, ordering and display helpers for running commands under the composer.

import type { RunningCommand } from "./contract.ts";

/** How long a command runs before its quiet line appears when it is still printing output. */
export const QUIET_LINE_AFTER_MS = 60_000;

/** How many running (non-quiet) lines draw before extra running lines fold into an expandable button. */
export const MAX_SHOWN_RUNNING_LINES = 3;

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Whether `command` should show at `now`: quiet, or running for at least a minute. */
export function isVisibleCommand(command: RunningCommand, now: number): boolean {
	return command.quietSince !== null || now - command.startedAt >= QUIET_LINE_AFTER_MS;
}

/**
 * The commands to draw at `now`, oldest first. Every quiet command always shows its warning; only non-quiet running
 * lines fold after `MAX_SHOWN_RUNNING_LINES` unless `expanded` is true.
 */
export function visibleCommands(
	running: readonly RunningCommand[],
	now: number,
	expanded = false,
): { readonly shown: readonly RunningCommand[]; readonly more: number; readonly canFold: boolean } {
	const visible = running
		.filter((command) => isVisibleCommand(command, now))
		.sort((a, b) => a.startedAt - b.startedAt || a.task - b.task);
	const quiet: RunningCommand[] = [];
	const printing: RunningCommand[] = [];
	for (const command of visible) {
		if (command.quietSince !== null) quiet.push(command);
		else printing.push(command);
	}
	const canFold = printing.length > MAX_SHOWN_RUNNING_LINES;
	const keptPrinting = expanded || !canFold ? printing : printing.slice(0, MAX_SHOWN_RUNNING_LINES);
	const more = printing.length - keptPrinting.length;
	const shown = [...quiet, ...keptPrinting].sort((a, b) => a.startedAt - b.startedAt || a.task - b.task);
	return { shown, more, canFold };
}

/** A duration broken into the unit to show: seconds below a minute, minutes below an hour, else hours and minutes. */
export type DurationParts =
	| { readonly kind: "seconds"; readonly seconds: number }
	| { readonly kind: "minutes"; readonly minutes: number }
	| { readonly kind: "hours"; readonly hours: number; readonly minutes: number };

/** Breaks `ms` into the display unit used for running and quiet durations. */
export function durationParts(ms: number): DurationParts {
	const clamped = Math.max(0, ms);
	if (clamped < MINUTE_MS) return { kind: "seconds", seconds: Math.floor(clamped / SECOND_MS) };
	if (clamped < HOUR_MS) return { kind: "minutes", minutes: Math.floor(clamped / MINUTE_MS) };
	const hours = Math.floor(clamped / HOUR_MS);
	const minutes = Math.floor((clamped % HOUR_MS) / MINUTE_MS);
	return { kind: "hours", hours, minutes };
}

/**
 * Milliseconds until the displayed state next changes: a fresh command reaching 60 s, or a shown duration crossing its
 * next second (below 1 min) or minute (at/above 1 min). `undefined` when nothing is running.
 */
export function nextTickDelay(running: readonly RunningCommand[], now: number, expanded = false): number | undefined {
	if (running.length === 0) return undefined;
	const { shown } = visibleCommands(running, now, expanded);
	const shownTasks = new Set(shown.map((command) => command.task));
	let earliest = Number.POSITIVE_INFINITY;
	const consider = (delay: number) => {
		const clamped = Math.max(1, delay);
		if (clamped < earliest) earliest = clamped;
	};
	for (const command of running) {
		if (!isVisibleCommand(command, now)) {
			consider(command.startedAt + QUIET_LINE_AFTER_MS - now);
			continue;
		}
		if (!shownTasks.has(command.task)) continue;
		consider(stepDelay(now - command.startedAt));
		if (command.quietSince !== null) consider(stepDelay(now - command.quietSince));
	}
	return Number.isFinite(earliest) ? earliest : undefined;
}

/** Milliseconds until `elapsedMs` advances its displayed second (under 1 min) or minute (1 min+). */
function stepDelay(elapsedMs: number): number {
	if (elapsedMs < 0) return -elapsedMs + SECOND_MS;
	const step = elapsedMs < MINUTE_MS ? SECOND_MS : MINUTE_MS;
	return step - (elapsedMs % step);
}

/** Collapses line breaks and repeated whitespace so a command fits cleanly on one line. */
export function singleLineCommand(command: string): string {
	return command.replace(/\s+/g, " ").trim();
}

// Pure reducer from Durable's `LiveDoc` slots, the current clock and `quietAfter` to `RunningCommand` rows.
// Kept free of I/O and timers so every transition, silence window and edge case is property-tested directly.

import { epochOf } from "@earendil-works/pi-roam/v1";
import type { LiveState, NestedToolSlot, ToolSlot } from "@earendil-works/pi-roam/v1/worker";
import { COMMAND_MAX, COMMAND_TOOL, type RunningCommand } from "./contract.ts";

/** Authoritative metadata known outside `LiveDoc` (from `beforeTool` or `getTask` + the assistant entry). */
export type CommandMeta = {
	readonly command?: string;
	readonly startedAt?: number;
};

/** Internal per-command tracking state kept only while the command is running. */
export type TrackedCommand = {
	readonly task: number;
	readonly toolCall: string;
	readonly command: string;
	readonly startedAt: number;
	/** Whether `startedAt` came from a hook or task record rather than first-seen `now`. */
	readonly startedAtKnown: boolean;
	/** Whether any output has been observed for this command. */
	readonly hadOutput: boolean;
	/** Epoch ms of the latest observed output (or `startedAt` when it has never printed). */
	readonly lastOutputAt: number;
	/** Epoch ms when Keep waiting was last pressed for this command, cleared on new output. */
	readonly acknowledgedAt?: number;
	/** Last observed `slot.output` (shared string reference with `LiveDoc`, dropped once ended). */
	readonly output: string;
	/** Last observed `slot.droppedBytes`. */
	readonly droppedBytes: number;
};

/** Complete reducer state for one conversation. */
export type TrackerState = {
	readonly byTask: ReadonlyMap<number, TrackedCommand>;
	readonly rows: readonly RunningCommand[];
	/** Earliest epoch ms when a non-quiet running command will become quiet; `null` if none. */
	readonly nextWakeAt: number | null;
};

/** What a reducer step produces: the new state and whether `rows` visibly changed for viewers. */
export type TrackerStep = {
	readonly state: TrackerState;
	readonly changed: boolean;
};

export const EMPTY_TRACKER: TrackerState = {
	byTask: new Map(),
	rows: [],
	nextWakeAt: null,
};

/** Cuts `raw` to at most `COMMAND_MAX` UTF-16 code units without splitting a surrogate pair. */
export function truncateCommand(raw: string): string {
	if (raw.length <= COMMAND_MAX) return raw;
	let end = COMMAND_MAX;
	const last = raw.charCodeAt(end - 1);
	if (last >= 0xd800 && last <= 0xdbff) end -= 1;
	return raw.slice(0, end);
}

/** Extracts the `command` string from a tool's arguments, truncated to `COMMAND_MAX`. */
export function commandOf(args: unknown): string {
	if (typeof args !== "object" || args === null) return "";
	const command = (args as Record<string, unknown>).command;
	return typeof command === "string" ? truncateCommand(command) : "";
}

/** Whether `live` holds any command slot that has not finished yet (keeps `observeDoc` attached). */
export function hasActiveCommandSlot(live: Readonly<LiveState> | undefined): boolean {
	if (live === undefined) return false;
	for (const slot of live.tools ?? []) {
		if (slot.name === COMMAND_TOOL && slot.status !== "done") return true;
	}
	for (const slot of live.nestedTools ?? []) {
		if (slot.name === COMMAND_TOOL && slot.status !== "done") return true;
	}
	return false;
}

/**
 * The running command slot for `task` in `live`, if `live` lists it as a running `COMMAND_TOOL` call (model or nested).
 * This lookup is the interrupt trust boundary for a conversation.
 */
export function findRunningCommandSlot(
	live: Readonly<LiveState> | undefined,
	task: number,
): Readonly<ToolSlot | NestedToolSlot> | undefined {
	if (live === undefined) return undefined;
	for (const slot of live.tools ?? []) {
		if (slot.name === COMMAND_TOOL && slot.status === "running" && slot.taskId === task) return slot;
	}
	for (const slot of live.nestedTools ?? []) {
		if (slot.name === COMMAND_TOOL && slot.status === "running" && slot.taskId === task) return slot;
	}
	return undefined;
}

/** Whether two `RunningCommand` lists are visibly identical for viewers. */
export function rowsEqual(a: readonly RunningCommand[], b: readonly RunningCommand[]): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		const left = a[i]!;
		const right = b[i]!;
		if (
			left.task !== right.task ||
			left.toolCall !== right.toolCall ||
			left.command !== right.command ||
			left.startedAt !== right.startedAt ||
			left.quietSince !== right.quietSince
		) {
			return false;
		}
	}
	return true;
}

/** The model-level tool call id a nested slot descends from (walking `parentTaskId` up through nested slots). */
export function rootToolCallOf(
	slot: Readonly<NestedToolSlot>,
	nestedByTask: ReadonlyMap<number, Readonly<NestedToolSlot>>,
): string {
	let current = slot;
	const seen = new Set<number>([current.taskId]);
	while (true) {
		const parent = nestedByTask.get(current.parentTaskId);
		if (parent === undefined || seen.has(parent.taskId)) break;
		seen.add(parent.taskId);
		current = parent;
	}
	if (current.parentCallId !== "") return current.parentCallId;
	const slash = slot.callId.indexOf("/");
	return slash >= 0 ? slot.callId.slice(0, slash) : slot.callId;
}

/**
 * Advances `prev` from `live` at `now` with threshold `quietAfterSeconds`.
 * Only `status === "running"` `COMMAND_TOOL` slots count. New output is any change in `output` or `droppedBytes`.
 */
export function reduceTracker(
	prev: TrackerState,
	live: Readonly<LiveState> | undefined,
	now: number,
	quietAfterSeconds: number,
	meta?: ReadonlyMap<number, CommandMeta>,
): TrackerStep {
	if (live === undefined) {
		if (prev.byTask.size === 0 && prev.rows.length === 0) return { state: prev, changed: false };
		return { state: EMPTY_TRACKER, changed: prev.rows.length > 0 };
	}

	const nextByTask = new Map<number, TrackedCommand>();
	const nestedSlots = live.nestedTools ?? [];
	const nestedByTask = nestedSlots.length > 0 ? new Map(nestedSlots.map((slot) => [slot.taskId, slot])) : undefined;

	const ingest = (
		task: number,
		toolCall: string,
		slot: Readonly<ToolSlot | NestedToolSlot>,
		slotCommand: string | undefined,
	): void => {
		const output = slot.output ?? "";
		const droppedBytes = slot.droppedBytes ?? 0;
		const slotHasOutput = output !== "" || droppedBytes > 0;
		const known = meta?.get(task);
		const existing = prev.byTask.get(task);

		if (existing === undefined) {
			const startedAtKnown = known?.startedAt !== undefined;
			const startedAt = known?.startedAt ?? now;
			// LiveDoc slots carry no output timestamps, so after a facet reload mid-command a command that already
			// printed starts its silence clock from when it is first observed here.
			const lastOutputAt = slotHasOutput ? Math.max(startedAt, now) : startedAt;
			const command =
				slotCommand !== undefined && slotCommand !== ""
					? slotCommand
					: known?.command !== undefined
						? truncateCommand(known.command)
						: "";
			nextByTask.set(task, {
				task,
				toolCall,
				command,
				startedAt,
				startedAtKnown,
				hadOutput: slotHasOutput,
				lastOutputAt,
				output,
				droppedBytes,
			});
			return;
		}

		const outputChanged = output !== existing.output || droppedBytes !== existing.droppedBytes;
		const startedAtBackfilled = !existing.startedAtKnown && known?.startedAt !== undefined;
		const startedAtKnown = existing.startedAtKnown || known?.startedAt !== undefined;
		const startedAt = startedAtBackfilled ? known!.startedAt! : existing.startedAt;
		const hadOutput = existing.hadOutput || outputChanged || slotHasOutput;
		const lastOutputAt = outputChanged
			? Math.max(startedAt, existing.lastOutputAt, now)
			: startedAtBackfilled && !existing.hadOutput
				? startedAt
				: Math.max(startedAt, existing.lastOutputAt);
		const acknowledgedAt = outputChanged
			? undefined
			: existing.acknowledgedAt === undefined
				? undefined
				: Math.max(startedAt, existing.acknowledgedAt);
		const command =
			slotCommand !== undefined && slotCommand !== ""
				? slotCommand
				: known?.command !== undefined && known.command !== ""
					? truncateCommand(known.command)
					: existing.command;

		nextByTask.set(task, {
			task,
			toolCall,
			command,
			startedAt,
			startedAtKnown,
			hadOutput,
			lastOutputAt,
			...(acknowledgedAt === undefined ? {} : { acknowledgedAt }),
			output,
			droppedBytes,
		});
	};

	for (const slot of live.tools ?? []) {
		if (slot.name === COMMAND_TOOL && slot.status === "running" && slot.taskId !== undefined) {
			ingest(slot.taskId, slot.callId, slot, undefined);
		}
	}
	for (const slot of nestedSlots) {
		if (slot.name === COMMAND_TOOL && slot.status === "running") {
			ingest(slot.taskId, rootToolCallOf(slot, nestedByTask!), slot, commandOf(slot.arguments));
		}
	}

	if (nextByTask.size === 0) {
		if (prev.byTask.size === 0 && prev.rows.length === 0) return { state: prev, changed: false };
		return { state: EMPTY_TRACKER, changed: prev.rows.length > 0 };
	}

	return projectRows(nextByTask, prev.rows, now, quietAfterSeconds);
}

/** Starts the quiet span anew for `task` at `now`, without altering its real `lastOutputAt`. */
export function keepWaitingInTracker(
	prev: TrackerState,
	task: number,
	now: number,
	quietAfterSeconds: number,
): TrackerStep {
	const existing = prev.byTask.get(task);
	if (existing === undefined) return { state: prev, changed: false };
	const nextByTask = new Map(prev.byTask);
	nextByTask.set(task, {
		...existing,
		acknowledgedAt: Math.max(now, existing.lastOutputAt),
	});
	return projectRows(nextByTask, prev.rows, now, quietAfterSeconds);
}

/** Re-evaluates quiet state and the next timer deadline at `now` (timer fire or live `quietAfter` change). */
export function refreshTracker(prev: TrackerState, now: number, quietAfterSeconds: number): TrackerStep {
	if (prev.byTask.size === 0) return { state: prev, changed: false };
	return projectRows(prev.byTask, prev.rows, now, quietAfterSeconds);
}

/** Projects `byTask` to oldest-first `RunningCommand[]` and computes the earliest next quiet deadline. */
function projectRows(
	byTask: ReadonlyMap<number, TrackedCommand>,
	prevRows: readonly RunningCommand[],
	now: number,
	quietAfterSeconds: number,
): TrackerStep {
	const quietAfterMs = Math.max(0, quietAfterSeconds * 1000);
	const ordered = [...byTask.values()].sort((a, b) => a.startedAt - b.startedAt || a.task - b.task);
	let nextWakeAt: number | null = null;
	const nextRows: RunningCommand[] = [];

	for (const item of ordered) {
		const waitingSince =
			item.acknowledgedAt !== undefined ? Math.max(item.lastOutputAt, item.acknowledgedAt) : item.lastOutputAt;
		const quietAt = waitingSince + quietAfterMs;
		const quiet = now >= quietAt;
		if (!quiet && (nextWakeAt === null || quietAt < nextWakeAt)) {
			nextWakeAt = quietAt;
		}
		nextRows.push({
			task: item.task,
			toolCall: item.toolCall,
			command: item.command,
			startedAt: epochOf(item.startedAt),
			quietSince: quiet ? epochOf(item.lastOutputAt) : null,
		});
	}

	const changed = !rowsEqual(prevRows, nextRows);
	return {
		state: {
			byTask,
			rows: changed ? nextRows : prevRows,
			nextWakeAt,
		},
		changed,
	};
}

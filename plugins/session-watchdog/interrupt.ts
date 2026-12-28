// Interrupting one running command of a conversation without stopping the run.
// Trust boundary: `abortTask` takes any task id of the whole session, so only a task listed in THIS conversation's
// `LiveDoc` as a running `COMMAND_TOOL` call (model or nested) may be aborted; anything else does nothing.
// The interrupt is recorded durably in `InterruptsDoc` before `abortTask` so `afterTool` tells our interrupt from a
// whole-run Stop, also when the worker restarts in between.

import {
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	epochNow,
	forbidden,
	reportError,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	defineDoc,
	type HookApi,
	LiveDoc,
	type TaskId,
	type ToolDiagnostic,
	type ToolExecutionResult,
	type ToolHookCall,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { COMMAND_TOOL } from "./contract.ts";
import { watchdogPlugin } from "./plugin.ts";
import { findRunningCommandSlot } from "./tracker.ts";

/** One command interruption recorded durably before `abortTask`. */
export type InterruptRecord = {
	readonly task: number;
	readonly by: string;
	readonly why: string;
	/** Epoch ms when the person interrupted the command. */
	readonly at: number;
	/** Epoch ms when the command started, if known. */
	readonly startedAt?: number;
	/** Epoch ms when the command last printed output (its start if never), if known. */
	readonly lastOutputAt?: number;
};

/** Maximum interrupt records retained per conversation so the document stays bounded. */
export const MAX_INTERRUPT_RECORDS = 64;

/**
 * Commands of a conversation interrupted by Session Watchdog, recorded before `abortTask` so `afterTool` distinguishes
 * them from a whole-run Stop even across a worker restart. A fork starts empty.
 */
export const InterruptsDoc = defineDoc<{ items: InterruptRecord[] }>({
	kind: watchdogPlugin.id("interrupts"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
	// Interrupts are rare and the list is bounded; checkpoint each write to avoid replaying old deltas.
	checkpointWhen: () => true,
});

/** Live timing captured by the tracker before an interrupt. */
export type CommandTiming = {
	readonly startedAt?: number;
	readonly lastOutputAt?: number;
};

/** Formats a nonnegative millisecond duration in plain English ("less than a second", "12 seconds", "3 minutes 5 seconds"). */
export function formatDuration(ms: number): string {
	const clamped = Math.max(0, ms);
	if (clamped < 1000) return "less than a second";
	const totalSeconds = Math.round(clamped / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
	if (hours > 0) {
		return minutes > 0 ? `${plural(hours, "hour")} ${plural(minutes, "minute")}` : plural(hours, "hour");
	}
	if (minutes > 0) {
		return seconds > 0 ? `${plural(minutes, "minute")} ${plural(seconds, "second")}` : plural(minutes, "minute");
	}
	return plural(seconds, "second");
}

/** Builds the plain-English diagnostic the agent sees when a person interrupts one command. */
export function interruptDiagnosticMessage(record: InterruptRecord): string {
	let lead = "A person interrupted this command";
	if (record.startedAt !== undefined) {
		const ran = formatDuration(record.at - record.startedAt);
		lead += ` after it ran ${ran}`;
		if (record.lastOutputAt !== undefined) {
			const quiet = formatDuration(record.at - record.lastOutputAt);
			lead += ` (it had printed nothing for ${quiet})`;
		}
	}
	return `${lead}. Only this command was stopped; your run goes on. Use the output above and do not just run the same command again. If it must run, give it a timeout or change it so it finishes.`;
}

/**
 * Interrupts running command `task` in `conversation` of `open`.
 * Waits for `open.ready` first and refuses once `open.closing`, as `stopConversation` does.
 * Safe to repeat and safe when two people press Interrupt at once.
 */
export async function interruptCommand(
	open: OpenHarness,
	conversation: ConversationKey,
	task: number,
	actor: string,
	timing: CommandTiming | undefined,
	context: Context,
): Promise<{ interrupted: boolean }> {
	await open.ready(context);
	context.abortSignal?.throwIfAborted();
	if (open.closing) throw workEnded();

	const id = conversationId(conversation);
	if ((await open.durable.conversation(id, context)) === undefined) return { interrupted: false };

	// Fast read-only trust boundary check avoids creating `LiveDoc` or `InterruptsDoc` for unknown/ended tasks.
	const live = await open.durable.snapshot(LiveDoc, id, context);
	if (findRunningCommandSlot(live, task) === undefined) return { interrupted: false };

	// Once past readiness and the initial check, finish the commit + abort even if the caller disconnects.
	const interrupting = runInterrupt(open, id, task, actor, timing, BACKGROUND_CONTEXT);
	interrupting.catch((error: unknown) => {
		if (context.abortSignal?.aborted === true) {
			reportError("session-watchdog: interrupt", error, BACKGROUND_CONTEXT);
		}
	});
	return awaitWithContext(interrupting, context);
}

/** Atomically re-checks the trust boundary, records the interrupt durably, and aborts the task. */
async function runInterrupt(
	open: OpenHarness,
	id: ConversationId,
	task: number,
	actor: string,
	timing: CommandTiming | undefined,
	context: Context,
): Promise<{ interrupted: boolean }> {
	let target: TaskId | undefined;
	await open.durable.commit(async (tx) => {
		const live = await tx.doc(LiveDoc, id);
		const slot = findRunningCommandSlot(live, task);
		if (slot === undefined || slot.taskId === undefined) return;
		const record = await tx.task(slot.taskId);
		if (record === undefined || record.conversationId !== id || record.state.status === "terminal") return;

		const interrupts = await tx.doc(InterruptsDoc, id);
		const alreadyRecorded = interrupts.items.some((item) => item.task === slot.taskId);
		if (!alreadyRecorded) {
			// Another abort (such as a whole-run Stop) already marked this task; do not attribute it to us.
			if (record.abortRequested) return;
			const startedAt = timing?.startedAt ?? record.startedAt;
			const lastOutputAt =
				timing?.lastOutputAt ??
				((slot.output ?? "") === "" && (slot.droppedBytes ?? 0) === 0 ? startedAt : undefined);
			interrupts.items.push({
				task: slot.taskId,
				by: actor,
				why: "command_interrupted",
				at: epochNow(),
				...(startedAt === undefined ? {} : { startedAt }),
				...(lastOutputAt === undefined ? {} : { lastOutputAt }),
			});
			if (interrupts.items.length > MAX_INTERRUPT_RECORDS) {
				interrupts.items.splice(0, interrupts.items.length - MAX_INTERRUPT_RECORDS);
			}
		}
		target = slot.taskId;
	}, context);

	if (target === undefined) return { interrupted: false };
	const outcome = await open.durable.abortTask(target, context);
	return { interrupted: outcome === "marked" };
}

/**
 * Replaces Durable's generic abort diagnostic when `call` was interrupted by `interruptCommand`, keeping partial
 * output, other diagnostics, `details` and `isError` intact. Leaves Stops, timeouts, exits and failures untouched.
 */
export async function applyInterruptDiagnostic(
	call: ToolHookCall,
	result: ToolExecutionResult,
	api: HookApi,
	context: Context,
): Promise<ToolExecutionResult | undefined> {
	if (call.name !== COMMAND_TOOL) return undefined;
	const diagnostics = result.diagnostics ?? [];
	const index = diagnostics.findLastIndex((d) => d.code === "aborted" || d.code === "abandoned");
	if (index === -1) return undefined;

	const interrupts = await api.snapshot(InterruptsDoc, api.conversationId, context);
	const record = interrupts?.items.find((item) => item.task === api.taskId);
	if (record === undefined) return undefined;

	const replaced: ToolDiagnostic = {
		severity: "error",
		code: "interrupted",
		message: interruptDiagnosticMessage(record),
	};
	return {
		...result,
		isError: result.isError ?? true,
		diagnostics: diagnostics.with(index, replaced),
	};
}

/** Refusal when the session's work has ended (archived or removed). */
function workEnded() {
	return forbidden("session-watchdog: this session's work ended");
}

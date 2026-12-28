// Interrupting and guiding one running command of a conversation without stopping the run.
// Trust boundary: `abortTask` takes any task id of the whole session, so only a task listed in THIS conversation's
// `LiveDoc` as a running `COMMAND_TOOL` call (model or nested) may be aborted or guided; anything else does nothing.
// The interrupt is recorded durably in `InterruptsDoc` before `abortTask` so `afterTool` tells our interrupt from a
// whole-run Stop, also when the worker restarts in between.

import {
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	epochNow,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	reportError,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, type InputAuthor, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	ConversationIdle,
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

/** Minimal task lookup needed by `applyInterruptDiagnostic` to check whether the run itself is being aborted. */
export type TaskLookup = (
	id: TaskId,
	context: Context,
) => Promise<{ readonly abortRequested: boolean; readonly state: { readonly status: string } } | undefined>;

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
	return `${lead}. Only this command was interrupted, so carry on with your task. Use the output above and do not just run the same command again. If it must run, give it a timeout or change it so it finishes.`;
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
	beforeAbort?: () => Promise<void>,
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
	const interrupting = runInterrupt(open, id, task, actor, timing, BACKGROUND_CONTEXT, beforeAbort);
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
	beforeAbort?: () => Promise<void>,
): Promise<{ interrupted: boolean }> {
	let target: TaskId | undefined;
	await open.durable.commit(async (tx) => {
		const live = await tx.doc(LiveDoc, id);
		const slot = findRunningCommandSlot(live, task);
		if (slot === undefined || slot.taskId === undefined || live.run === undefined) return;
		const [record, runRecord] = await Promise.all([tx.task(slot.taskId), tx.task(live.run.taskId)]);
		if (record === undefined || record.conversationId !== id || record.state.status === "terminal") return;
		if (runRecord === undefined || runRecord.state.status === "terminal" || runRecord.abortRequested) return;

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
	if (beforeAbort !== undefined) await beforeAbort();
	const outcome = await open.durable.abortTask(target, context);
	return { interrupted: outcome === "marked" };
}

/**
 * Sends a person's guidance message as a steer into the run currently executing `task`, never starting a new run.
 * Retries with the same `requestId` for the same person send once and answer `{ sent: true }` even if `task` ended since.
 */
export async function guideCommand(
	open: OpenHarness,
	conversation: ConversationKey,
	args: { readonly task: number; readonly text: string; readonly requestId: string },
	principal: PiRoamPrincipal | undefined,
	context: Context,
): Promise<{ sent: boolean }> {
	const author = personAuthorOf(principal);
	const text = args.text.trim();
	if (text === "") throw invalid("args", "session-watchdog: guidance must not be blank");

	await open.ready(context);
	context.abortSignal?.throwIfAborted();
	if (open.closing) throw workEnded();

	const id = conversationId(conversation);
	const target = await open.durable.conversation(id, context);
	if (target === undefined) return { sent: false };

	// A conversation with no LiveDoc has never started a run, so no command runs and no prior guide exists.
	if ((await open.durable.snapshot(LiveDoc, id, context)) === undefined) return { sent: false };

	const request = `${watchdogPlugin.name}:guide:${author.person}:${args.requestId}`;
	const draft = {
		...inputDraft(author, text, []),
		requestId: request,
		whenBusy: "steer" as const,
		whenIdle: "reject" as const,
	};

	return open.durable.commit(async (tx) => {
		// Retry of a guide already admitted: report sent without writing again, even if the command/run has ended since.
		if ((await tx.submissionByRequest(id, request)) !== undefined) return { sent: true };

		const live = await tx.doc(LiveDoc, id);
		const slot = findRunningCommandSlot(live, args.task);
		if (slot === undefined || slot.taskId === undefined || live.run === undefined) return { sent: false };

		const [taskRecord, runRecord] = await Promise.all([tx.task(slot.taskId), tx.task(live.run.taskId)]);
		if (
			taskRecord === undefined ||
			taskRecord.conversationId !== id ||
			taskRecord.state.status === "terminal" ||
			taskRecord.abortRequested
		) {
			return { sent: false };
		}
		if (runRecord === undefined || runRecord.state.status === "terminal" || runRecord.abortRequested) {
			return { sent: false };
		}

		// Durable could still place it in a later run after a queued `reset`; nothing in Pi Roam queues one.
		try {
			await target.admit(tx, draft);
			return { sent: true };
		} catch (error) {
			if (error instanceof ConversationIdle) return { sent: false };
			throw error;
		}
	}, context);
}

/**
 * Replaces Durable's generic abort diagnostic when `call` was interrupted by `interruptCommand`, keeping partial
 * output, other diagnostics, `details` and `isError` intact. Leaves Stops, timeouts, exits and failures untouched.
 */
export async function applyInterruptDiagnostic(
	call: ToolHookCall,
	result: ToolExecutionResult,
	api: HookApi,
	getTask: TaskLookup,
	context: Context,
): Promise<ToolExecutionResult | undefined> {
	if (call.name !== COMMAND_TOOL) return undefined;
	const diagnostics = result.diagnostics ?? [];
	const index = diagnostics.findLastIndex((d) => d.code === "aborted" || d.code === "abandoned");
	if (index === -1) return undefined;

	const interrupts = await api.snapshot(InterruptsDoc, api.conversationId, context);
	const record = interrupts?.items.find((item) => item.task === api.taskId);
	if (record === undefined) return undefined;

	// Durable's `Conversation.abort()` marks the run's generation task (`LiveDoc.run.taskId`) and every non-background
	// descendant tool task in one atomic commit, so a whole-run Stop marks the generation task no later than its tools.
	// A run being stopped keeps Durable's own words. A Stop may still land before this result commits, so the message
	// says what was interrupted and never that the run continues.
	const live = await api.snapshot(LiveDoc, api.conversationId, context);
	if (live?.run === undefined) return undefined;
	const runTask = await getTask(live.run.taskId, context);
	if (runTask === undefined || runTask.abortRequested || runTask.state.status === "terminal") return undefined;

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

/** Caller as a signed-in person (matches `authorOf` in `plugins/sessions/agent-conversation.ts`); refuses anyone else. */
function personAuthorOf(principal: PiRoamPrincipal | undefined): Extract<InputAuthor, { kind: "person" }> {
	if (principal?.kind !== "person") {
		throw forbidden(`session-watchdog: a ${principal?.kind ?? "unknown"} cannot guide a command`);
	}
	return { kind: "person", person: principal.person, name: principal.name };
}

/** Refusal when the session's work has ended (archived or removed). */
function workEnded() {
	return forbidden("session-watchdog: this session's work ended");
}

// Worker side of running commands: tracks live `bash` commands (model and nested) through Durable's `LiveDoc`,
// arms at most one timer per active conversation for the next quiet transition, handles per-command interrupts
// without stopping the run, and serves the `Commands` remote contract.

import {
	BACKGROUND_CONTEXT,
	contribute,
	epochNow,
	type FacetHost,
	type PiRoamPrincipal,
	reportError,
	until,
} from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import {
	admitBySessionAccess,
	type ConversationId,
	defineExtension,
	hook,
	LiveDoc,
	type LiveState,
	type Observation,
	type Observer,
	type TaskId,
	ToolTask,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { COMMAND_TOOL, Commands, DEFAULT_QUIET_AFTER, type RunningCommand } from "./contract.ts";
import { QuietAfterHere } from "./contract.worker.ts";
import { applyInterruptDiagnostic, type CommandTiming, guideCommand, interruptCommand } from "./interrupt.ts";
import { watchdogPlugin } from "./plugin.ts";
import {
	type CommandMeta,
	commandOf,
	EMPTY_TRACKER,
	hasActiveCommandSlot,
	keepWaitingInTracker,
	reduceTracker,
	refreshTracker,
	rowsEqual,
	type TrackerState,
	type TrackerStep,
} from "./tracker.ts";

/** One conversation actively observed while it has commands starting or running. */
type ActiveConversation = {
	readonly id: ConversationId;
	state: TrackerState;
	latestLive: Readonly<LiveState> | undefined;
	readonly meta: Map<number, CommandMeta>;
	readonly fetchingMeta: Set<number>;
	readonly pendingStarts: Set<number>;
	observation: Observation<Readonly<LiveState>> | undefined;
	attaching: boolean;
	attachGen: number;
	lastAt: number;
	timer: ReturnType<typeof setTimeout> | undefined;
};

type RowsListener = (rows: readonly RunningCommand[]) => void;

/**
 * Coordinates `LiveDoc` observations, quiet timers and viewer updates for one worker facet instance.
 * Observes a conversation's `LiveDoc` only while it has active commands, and drops everything once none remain.
 */
export class CommandsCoordinator {
	#open: OpenHarness | undefined;
	#quietAfter: number = DEFAULT_QUIET_AFTER;
	#closed = false;
	#conversations = new Map<ConversationId, ActiveConversation>();
	#watchers = new Map<ConversationId, Set<RowsListener>>();

	setHarness(open: OpenHarness | undefined): void {
		if (this.#closed || this.#open === open) return;
		const hadOpen = this.#open !== undefined;
		if (hadOpen) this.#detachAll();
		this.#open = open;
		if (open === undefined || open.closing) {
			if (!hadOpen) this.#detachAll();
			return;
		}

		// Attach any conversation that already recorded a `beforeTool` start before `SessionHarness` arrived.
		for (const conv of this.#conversations.values()) {
			this.#ensureObserving(conv);
		}

		// Pick up any command already running before this facet loaded (e.g. after a plugin reload).
		void open.durable
			.inspect(BACKGROUND_CONTEXT)
			.then((inspected) => {
				if (this.#closed || this.#open !== open) return;
				const seen = new Set<ConversationId>();
				for (const item of inspected.tasks) {
					if (item.record.kind === ToolTask.definition.name) seen.add(item.record.conversationId);
				}
				for (const id of seen) void this.#syncIfActive(id);
			})
			.catch((error: unknown) => {
				if (!this.#closed && !open.closing) {
					reportError("session-watchdog: inspect live tasks", error, BACKGROUND_CONTEXT);
				}
			});

		for (const id of this.#watchers.keys()) {
			void this.#syncIfActive(id);
		}
	}

	setQuietAfter(seconds: number): void {
		if (this.#closed || this.#quietAfter === seconds) return;
		this.#quietAfter = seconds;
		const now = epochNow();
		for (const conv of this.#conversations.values()) {
			this.#applyStep(conv, refreshTracker(conv.state, now, this.#quietAfter), now);
		}
	}

	/** Called from `beforeTool` when a `COMMAND_TOOL` call starts in `conversationId`. */
	noteStarting(conversationId: ConversationId, taskId: number, command: string, startedAt: number): void {
		if (this.#closed) return;
		const conv = this.#getOrCreate(conversationId);
		conv.meta.set(taskId, { command, startedAt });
		conv.pendingStarts.add(taskId);
		this.#ensureObserving(conv);
	}

	/** Subscribes a `Commands` remote viewer to `conversationId`; returns the unsubscribe callback. */
	subscribe(conversationId: ConversationId, listener: RowsListener): () => void {
		let set = this.#watchers.get(conversationId);
		if (set === undefined) {
			set = new Set();
			this.#watchers.set(conversationId, set);
		}
		set.add(listener);
		const conv = this.#conversations.get(conversationId);
		listener(conv?.state.rows ?? []);

		if (conv === undefined || (conv.observation === undefined && !conv.attaching)) {
			void this.#syncIfActive(conversationId);
		}
		return () => {
			set.delete(listener);
			if (set.size === 0) this.#watchers.delete(conversationId);
		};
	}

	/** Resets the quiet warning window for `task` in `conversationId` for every viewer. */
	keepWaiting(conversationId: ConversationId, task: number): void {
		const conv = this.#conversations.get(conversationId);
		if (conv === undefined) return;
		const now = epochNow();
		this.#applyStep(conv, keepWaitingInTracker(conv.state, task, now, this.#quietAfter), now);
	}

	/** Returns the latest observed start and output times for `task`, if currently tracked. */
	timingOf(conversationId: ConversationId, task: number): CommandTiming | undefined {
		const conv = this.#conversations.get(conversationId);
		if (conv === undefined) return undefined;
		const tracked = conv.state.byTask.get(task);
		if (tracked !== undefined) {
			return { startedAt: tracked.startedAt, lastOutputAt: tracked.lastOutputAt };
		}
		const meta = conv.meta.get(task);
		if (meta?.startedAt !== undefined) return { startedAt: meta.startedAt };
		return undefined;
	}

	close(): void {
		this.#closed = true;
		this.#detachAll();
		this.#watchers.clear();
		this.#open = undefined;
	}

	#getOrCreate(id: ConversationId): ActiveConversation {
		let conv = this.#conversations.get(id);
		if (conv === undefined) {
			conv = {
				id,
				state: EMPTY_TRACKER,
				latestLive: undefined,
				meta: new Map(),
				fetchingMeta: new Set(),
				pendingStarts: new Set(),
				observation: undefined,
				attaching: false,
				attachGen: 0,
				lastAt: 0,
				timer: undefined,
			};
			this.#conversations.set(id, conv);
		}
		return conv;
	}

	/** Checks `LiveDoc` once without attaching an observer unless a command slot is actually active. */
	async #syncIfActive(id: ConversationId): Promise<void> {
		const open = this.#open;
		if (this.#closed || open === undefined || open.closing) return;
		const existing = this.#conversations.get(id);
		if (existing !== undefined && (existing.observation !== undefined || existing.attaching)) return;
		let live: Readonly<LiveState> | undefined;
		try {
			live = await open.durable.snapshot(LiveDoc, id, BACKGROUND_CONTEXT);
		} catch (error) {
			if (!this.#closed && !open.closing) {
				reportError("session-watchdog: snapshot LiveDoc", error, BACKGROUND_CONTEXT);
			}
			return;
		}
		if (this.#closed || this.#open !== open || !hasActiveCommandSlot(live)) return;
		this.#ensureObserving(this.#getOrCreate(id));
	}

	#ensureObserving(conv: ActiveConversation): void {
		const open = this.#open;
		if (this.#closed || open === undefined || open.closing) return;
		if (conv.observation !== undefined || conv.attaching) return;

		const gen = ++conv.attachGen;
		conv.attaching = true;
		let attached = false;
		const queued: Array<{ readonly live: Readonly<LiveState>; readonly at: number }> = [];

		// Durable's observer contract: `advance` must be synchronous and never call the Session.
		const observer: Observer<Readonly<LiveState>> = {
			advance: (call) => {
				if (call.kind !== "value") return;
				const at = epochNow();
				if (!attached) {
					queued.push({ live: call.value, at });
					return;
				}
				queueMicrotask(() => this.#onLiveUpdate(conv.id, gen, call.value, at));
			},
			end: () => {
				queueMicrotask(() => this.#onObserveEnd(conv.id, gen));
			},
		};

		void open.durable
			.observeDoc(LiveDoc, conv.id, observer, BACKGROUND_CONTEXT)
			.then((obs) => {
				if (
					this.#closed ||
					this.#open !== open ||
					this.#conversations.get(conv.id) !== conv ||
					conv.attachGen !== gen
				) {
					obs?.detach();
					return;
				}
				conv.attaching = false;
				if (obs === undefined) {
					this.#maybeDrop(conv);
					return;
				}
				conv.observation = obs;
				attached = true;
				this.#onLiveUpdate(conv.id, gen, obs.value, queued[0]?.at ?? epochNow());
				for (const item of queued) {
					if (this.#conversations.get(conv.id) !== conv || conv.attachGen !== gen) break;
					this.#onLiveUpdate(conv.id, gen, item.live, item.at);
				}
			})
			.catch((error: unknown) => {
				if (conv.attachGen === gen) {
					conv.attaching = false;
					this.#maybeDrop(conv);
				}
				if (!this.#closed && !open.closing) {
					reportError("session-watchdog: observe LiveDoc", error, BACKGROUND_CONTEXT);
				}
			});
	}

	#onLiveUpdate(id: ConversationId, gen: number, live: Readonly<LiveState>, rawAt: number): void {
		if (this.#closed) return;
		const conv = this.#conversations.get(id);
		if (conv === undefined || conv.attachGen !== gen) return;

		const at = Math.max(conv.lastAt, rawAt);
		conv.lastAt = at;
		conv.latestLive = live;
		if (conv.pendingStarts.size > 0) {
			for (const slot of live.tools ?? []) {
				if (slot.taskId !== undefined) conv.pendingStarts.delete(slot.taskId);
			}
			for (const slot of live.nestedTools ?? []) {
				conv.pendingStarts.delete(slot.taskId);
			}
		}

		const step = reduceTracker(conv.state, live, at, this.#quietAfter, conv.meta);
		this.#applyStep(conv, step, at);

		// Drop metadata for finished commands while another long command keeps this conversation active.
		if (conv.meta.size > 0 || conv.fetchingMeta.size > 0) {
			const keep = new Set<number>(conv.pendingStarts);
			for (const slot of live.tools ?? []) {
				if (slot.name === COMMAND_TOOL && slot.status !== "done" && slot.taskId !== undefined)
					keep.add(slot.taskId);
			}
			for (const slot of live.nestedTools ?? []) {
				if (slot.name === COMMAND_TOOL && slot.status !== "done") keep.add(slot.taskId);
			}
			for (const task of conv.meta.keys()) {
				if (!keep.has(task)) conv.meta.delete(task);
			}
			for (const task of conv.fetchingMeta) {
				if (!keep.has(task)) conv.fetchingMeta.delete(task);
			}
		}

		for (const item of conv.state.byTask.values()) {
			if ((!item.startedAtKnown || item.command === "") && !conv.fetchingMeta.has(item.task)) {
				void this.#backfillMeta(conv, item.task);
			}
		}

		if (!hasActiveCommandSlot(live)) {
			this.#maybeDrop(conv);
		}
	}

	#onObserveEnd(id: ConversationId, gen: number): void {
		const conv = this.#conversations.get(id);
		if (conv === undefined || conv.attachGen !== gen) return;
		this.#dropConversation(id);
	}

	#onTimer(id: ConversationId): void {
		if (this.#closed) return;
		const conv = this.#conversations.get(id);
		if (conv === undefined) return;
		const now = epochNow();
		this.#applyStep(conv, refreshTracker(conv.state, now, this.#quietAfter), now);
	}

	#applyStep(conv: ActiveConversation, step: TrackerStep, now: number): void {
		conv.state = step.state;
		this.#syncTimer(conv, now);
		if (step.changed) this.#notify(conv.id, conv.state.rows);
	}

	/** Maintains at most one timer per conversation, armed for the earliest upcoming quiet transition. */
	#syncTimer(conv: ActiveConversation, now: number): void {
		if (conv.timer !== undefined) {
			clearTimeout(conv.timer);
			conv.timer = undefined;
		}
		const wakeAt = conv.state.nextWakeAt;
		if (wakeAt === null || this.#closed) return;
		const delay = Math.max(1, wakeAt - now);
		const timer = setTimeout(() => {
			if (conv.timer !== timer) return;
			conv.timer = undefined;
			this.#onTimer(conv.id);
		}, delay);
		timer.unref?.();
		conv.timer = timer;
	}

	/** Backfills `startedAt` and (for model calls) the command text when `beforeTool` did not run on this facet. */
	async #backfillMeta(conv: ActiveConversation, task: number): Promise<void> {
		const open = this.#open;
		if (this.#closed || open === undefined || open.closing) return;
		conv.fetchingMeta.add(task);
		try {
			const record = await open.durable.getTask(task as TaskId, BACKGROUND_CONTEXT);
			if (this.#closed || this.#open !== open || this.#conversations.get(conv.id) !== conv) return;
			let command: string | undefined;
			const input = record?.input as
				| { readonly kind?: string; readonly assistant?: number; readonly callId?: string }
				| undefined;
			if (input?.kind === "model" && typeof input.assistant === "number" && typeof input.callId === "string") {
				const handle = await open.durable.conversation(conv.id, BACKGROUND_CONTEXT);
				if (handle !== undefined) {
					const assistant = input.assistant as Parameters<typeof handle.entries>[0]["minEntryId"];
					const page = await handle.entries(
						{ minEntryId: assistant, maxEntryId: assistant },
						1,
						undefined,
						BACKGROUND_CONTEXT,
					);
					const message = page.items[0]?.model?.[0];
					if (message?.role === "assistant") {
						const call = message.content.find((part) => part.type === "toolCall" && part.id === input.callId);
						if (call?.type === "toolCall") command = commandOf(call.arguments);
					}
				}
			}
			if (
				this.#closed ||
				this.#open !== open ||
				this.#conversations.get(conv.id) !== conv ||
				(!conv.state.byTask.has(task) && !conv.pendingStarts.has(task))
			) {
				return;
			}
			const prev = conv.meta.get(task);
			const startedAt = prev?.startedAt ?? record?.startedAt;
			const merged: CommandMeta = {
				...(startedAt === undefined ? {} : { startedAt }),
				...((prev?.command ?? command) === undefined ? {} : { command: prev?.command ?? command }),
			};
			conv.meta.set(task, merged);
			const now = epochNow();
			this.#applyStep(conv, reduceTracker(conv.state, conv.latestLive, now, this.#quietAfter, conv.meta), now);
		} catch (error) {
			if (!this.#closed && !open.closing) {
				reportError("session-watchdog: backfill command metadata", error, BACKGROUND_CONTEXT);
			}
		}
	}

	/** Drops the conversation immediately when nothing is pending, else verifies any pending starts against Durable. */
	#maybeDrop(conv: ActiveConversation): void {
		if (conv.pendingStarts.size === 0) {
			this.#dropConversation(conv.id);
			return;
		}
		const open = this.#open;
		if (open === undefined || open.closing) {
			this.#dropConversation(conv.id);
			return;
		}
		const tasks = [...conv.pendingStarts];
		void Promise.all(
			tasks.map(async (taskId) => {
				const record = await open.durable.getTask(taskId as TaskId, BACKGROUND_CONTEXT).catch(() => undefined);
				if (record === undefined || record.state.status === "terminal") {
					conv.pendingStarts.delete(taskId);
				}
			}),
		).then(() => {
			if (this.#closed || this.#conversations.get(conv.id) !== conv) return;
			if (!hasActiveCommandSlot(conv.latestLive) && conv.pendingStarts.size === 0) {
				this.#dropConversation(conv.id);
			}
		});
	}

	#dropConversation(id: ConversationId): void {
		const conv = this.#conversations.get(id);
		if (conv === undefined) return;
		conv.attachGen += 1;
		if (conv.timer !== undefined) {
			clearTimeout(conv.timer);
			conv.timer = undefined;
		}
		conv.observation?.detach();
		conv.observation = undefined;
		const hadRows = conv.state.rows.length > 0;
		this.#conversations.delete(id);
		if (hadRows) this.#notify(id, []);
	}

	#detachAll(): void {
		for (const id of [...this.#conversations.keys()]) {
			this.#dropConversation(id);
		}
	}

	#notify(id: ConversationId, rows: readonly RunningCommand[]): void {
		const listeners = this.#watchers.get(id);
		if (listeners === undefined) return;
		for (const listener of listeners) {
			listener(rows);
		}
	}
}

/** Caller label recorded in `InterruptsDoc`. */
function actorOf(principal: PiRoamPrincipal | undefined): string {
	if (principal?.kind === "person") return principal.name;
	if (principal?.kind === "server") return "server";
	if (principal?.kind === "worker") return "worker";
	return "unknown";
}

/** Serves the worker's running-command tracking, extension hooks and `Commands` remote contract. */
export function serveCommands(host: FacetHost<PiRoamPrincipal>): void {
	const coordinator = new CommandsCoordinator();
	let currentHarness = (): OpenHarness | undefined => undefined;

	const extension = defineExtension({
		name: watchdogPlugin.id("commands"),
		hooks: [
			hook(ToolTask, {
				beforeTool: (call, api) => {
					if (call.name !== COMMAND_TOOL) return undefined;
					try {
						coordinator.noteStarting(api.conversationId, api.taskId, commandOf(call.arguments), api.now());
					} catch (error) {
						reportError("session-watchdog: beforeTool", error, BACKGROUND_CONTEXT);
					}
					return undefined;
				},
				afterTool: async (call, result, api, context) => {
					try {
						const open = currentHarness();
						if (open === undefined) return undefined;
						return await applyInterruptDiagnostic(
							call,
							result,
							api,
							(id, taskCtx) => open.durable.getTask(id, taskCtx),
							context,
						);
					} catch (error) {
						reportError("session-watchdog: afterTool", error, BACKGROUND_CONTEXT);
						return undefined;
					}
				},
			}),
		],
	});

	contribute(host, watchdogPlugin.id("commands-host"), (self) => {
		const harness = self.registry(SessionHarness);
		const quietAfter = self.registry(QuietAfterHere);
		currentHarness = () => harness.value;
		self.contribute(HarnessPlugins, [extension]);
		self.open(
			async () => coordinator,
			(value) => value.close(),
		);
		self.on(harness, ({ value }) => {
			coordinator.setHarness(value);
		});
		self.on(quietAfter, ({ value }) => {
			coordinator.setQuietAfter(value);
		});
	});

	host.serve(
		Commands,
		({ conversation }, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const id = conversationId(conversation);
			const rows = self.writable<RunningCommand[]>([]);
			self.open(
				async () => {
					let open = true;
					let last: readonly RunningCommand[] = [];
					const unsubscribe = coordinator.subscribe(id, (next) => {
						if (!open || rowsEqual(last, next)) return;
						last = next;
						rows.set([...next]);
					});
					return () => {
						open = false;
						unsubscribe();
					};
				},
				(stop) => {
					stop();
				},
			);
			return {
				running: () => self.derive([rows], ([value]) => value),
				interrupt: async ({ task }, ctx) => {
					const open = await until(harness, (found) => found !== undefined, ctx);
					return interruptCommand(
						open!,
						conversation,
						task,
						actorOf(ctx.principal),
						coordinator.timingOf(id, task),
						ctx,
					);
				},
				guide: async ({ task, text, requestId }, ctx) => {
					const open = await until(harness, (found) => found !== undefined, ctx);
					return guideCommand(open!, conversation, { task, text, requestId }, ctx.principal, ctx);
				},
				keepWaiting: async ({ task }) => {
					coordinator.keepWaiting(id, task);
					return null;
				},
			};
		},
		{ admit: admitBySessionAccess(Commands) },
	);
}

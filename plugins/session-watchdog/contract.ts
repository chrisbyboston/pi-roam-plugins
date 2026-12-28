// What every part of Session Watchdog shares: the running commands of a conversation (served on the session's worker) and
// the settings thing (served on the server). Data only.

import {
	arr,
	bool,
	EpochMs,
	type IdOf,
	int,
	method,
	nul,
	obj,
	opt,
	Session,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { watchdogPlugin } from "./plugin.ts";

/** The tool whose calls are commands: Pi's `bash`, called by the model or by a script. */
export const COMMAND_TOOL = "bash";

/** The most characters of a command shown to people. */
export const COMMAND_MAX = 500;

/** A running command's task id: Durable's, unique in the session and never used again. */
export const CommandTask = int({ min: 1 });

/** One command running now. */
export const RunningCommand = obj({
	task: CommandTask,
	/** The model's tool call the command belongs to: its own, or the script's that made it (what the steps view opens). */
	toolCall: str(),
	/** The command, cut to `COMMAND_MAX` characters. */
	command: str({ max: COMMAND_MAX }),
	startedAt: EpochMs,
	/**
	 * Since when it has printed nothing (its start, if it never did), once that is as long ago as `quietAfter`; `null`
	 * before that, and after Keep waiting until as long passed again. So this changes rarely, not at each output.
	 */
	quietSince: union([EpochMs, nul()]),
});
export type RunningCommand = Static<typeof RunningCommand>;

/** `interrupted`: the command was running and is being stopped; `ended`: it had ended (or no such command is here). */
export const Interrupted = obj({ interrupted: bool() });

/** The most characters of what a person tells the agent with an interrupt. */
export const GUIDANCE_MAX = 10_000;

/** What a person tells the agent before interrupting `task`; `requestId`: the same for a retry, so it is sent once. */
export const Guidance = obj({
	task: CommandTask,
	text: str({ min: 1, max: GUIDANCE_MAX }),
	requestId: str({ min: 1, max: 80 }),
});

/** `sent`: the agent gets it in this run; else the command had ended and nothing was sent. */
export const Guided = obj({ sent: bool() });

/**
 * The commands running in one conversation of a session (the main one or a subagent's), oldest first. Ticks are named like
 * the agent thing's, so `admitBySessionAccess` grants each caller what they hold there: who may press Stop may interrupt.
 */
export const Commands = watchdogPlugin.remote("commands", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { running: arr(RunningCommand) },
	methods: {
		/**
		 * Stops one command. The agent goes on: it gets the command's output so far and that a person interrupted it, and
		 * the other calls of the same step keep running. Safe to repeat.
		 */
		interrupt: method(obj({ task: CommandTask }), Interrupted),
		/**
		 * Tells the agent what to do instead, as the caller's own message, while `task` runs. It joins the run under way and
		 * never starts one: a message sent for a stuck command must not wake an agent that has finished.
		 */
		guide: method(Guidance, Guided),
		/** Takes the warning of a quiet command away, for everyone, until it has been quiet for `quietAfter` again. */
		keepWaiting: method(obj({ task: CommandTask })),
	},
	ticks: {
		read: { gives: ["running"] },
		send: { gives: ["guide"] },
		stop: { gives: ["interrupt", "keepWaiting"] },
	},
});

/** Settings in seconds. `quietAfter`: how long a command prints nothing before people are warned. */
export const QuietAfter = int({ min: 10, max: 24 * 3600 });
export const DEFAULT_QUIET_AFTER = 600;

/** The timeout a command gets when the agent gave none; `null`: none, as Pi does without this plugin. */
export const DefaultTimeout = union([int({ min: 1, max: 7 * 24 * 3600 }), nul()]);

export const WatchdogChange = obj({ quietAfter: opt(QuietAfter), defaultTimeout: opt(DefaultTimeout) });
export type WatchdogChange = Static<typeof WatchdogChange>;

/**
 * The settings, a thing in a place: they apply to the sessions at and below it, the nearest one's in effect. One is seeded
 * in Global with the warning on and the timeout off. Warning, interrupting and Keep waiting work without one, too.
 */
export const WatchdogKind = watchdogPlugin.thing("settings", {
	version: 1,
	override: true,
	state: { quietAfter: QuietAfter, defaultTimeout: DefaultTimeout },
	methods: { configure: method(WatchdogChange) },
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["quietAfter", "defaultTimeout"], atLeast: viewer },
		use: { label: messages.message("tickUse"), for: "agents", gives: ["read"], atLeast: viewer },
		// People only: an agent must not lift its own timeout.
		edit: { label: messages.message("tickEdit"), for: "people", gives: ["read", "configure"] },
	},
	input: WatchdogChange,
	seed: { name: "Session Watchdog", input: {} },
});

/** A settings thing's id. */
export type WatchdogId = IdOf<typeof WatchdogKind>;
export const WatchdogId = str<WatchdogId>();

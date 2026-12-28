// Control contract for the stand-in worker used by Session Watchdog's browser tests.

import {
	arr,
	bool,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	plugin,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { Send } from "@earendil-works/pi-roam/v1/sessions";
import { RunningCommand } from "../contract.ts";

const standInPlugin = plugin("chrisbyboston.session-watchdog-stand-in");

export const CommandsTick = oneOf("read", "stop");
export const ConversationTick = oneOf("read", "send", "stop", "configure");

export const RecordedCall = union([
	obj({ kind: oneOf("submit"), send: Send }),
	obj({ kind: oneOf("interrupt"), task: int({ min: 1 }) }),
	obj({ kind: oneOf("keepWaiting"), task: int({ min: 1 }) }),
]);
export type RecordedCall = Static<typeof RecordedCall>;

export const StandInConfig = obj({
	session: SessionId,
	commands: arr(RunningCommand),
	commandsTicks: opt(arr(CommandsTick)),
	conversationTicks: opt(arr(ConversationTick)),
	interruptResult: opt(bool()),
	interruptError: opt(union([str(), nul()])),
	keepWaitingError: opt(union([str(), nul()])),
	submitErrors: opt(arr(union([str(), nul()]))),
});
export type StandInConfig = Static<typeof StandInConfig>;

export const StandInControl = standInPlugin.remote("control", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		configure: method(StandInConfig),
		setCommands: method(obj({ session: SessionId, commands: arr(RunningCommand) })),
		setTicks: method(
			obj({
				session: SessionId,
				commandsTicks: opt(arr(CommandsTick)),
				conversationTicks: opt(arr(ConversationTick)),
			}),
		),
		calls: method(obj({ session: SessionId }), arr(RecordedCall)),
		reset: method(obj({ session: SessionId })),
	},
	ticks: {},
});

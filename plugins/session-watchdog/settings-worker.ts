// The session watchdog's settings part on a session's worker: follows the nearest held settings thing (live via
// `againWhen`), publishes its `quietAfter` to `QuietAfterHere`, and while `defaultTimeout` is set adds a default
// timeout to `bash` calls that omitted one plus a short prompt section.

import { contribute, type FacetHost, type PiRoamPrincipal, withTicks } from "@earendil-works/pi-roam/v1";
import {
	CODEMODE_TOOL_NAME,
	type HookRegistration,
	hook,
	type PromptSection,
	section,
	ToolTask,
} from "@earendil-works/pi-roam/v1/worker";
import { againAll, againWhen, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { COMMAND_TOOL, DEFAULT_QUIET_AFTER, WatchdogKind } from "./contract.ts";
import { QuietAfterHere } from "./contract.worker.ts";
import { watchdogPlugin } from "./plugin.ts";

/** The terminal tool that opens a session terminal (behind code mode). */
const TERMINAL_OPEN = "pi__terminals__tools__open";

/** The prompt section's tag key (`<command-timeout>…</command-timeout>`). */
export const TIMEOUT_SECTION = "command-timeout";

/** Serves the settings kind's harness part and `QuietAfterHere` contribution on `host`. */
export function serveSettingsPart(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, watchdogPlugin.id("settings-part"), (self) => {
		const quietAfter = self.writable(DEFAULT_QUIET_AFTER);
		self.contribute(QuietAfterHere, quietAfter);
		/** Cached hook and section for the last active `defaultTimeout`, so a `quietAfter`-only change reinstalls nothing. */
		let active:
			| {
					readonly timeout: number;
					readonly hooks: readonly HookRegistration[];
					readonly prompt: readonly PromptSection[];
			  }
			| undefined;
		const activeWith = (timeout: number) => {
			if (active?.timeout !== timeout) {
				active = {
					timeout,
					hooks: [timeoutHook(timeout)],
					prompt: [timeoutSection(timeout)],
				};
			}
			return active;
		};
		thingHarness(self, WatchdogKind, (things) => {
			const nearest = things.at(-1);
			const use = nearest === undefined ? undefined : withTicks(nearest.ref, "use");
			if (nearest === undefined || use === undefined) {
				if (quietAfter.value !== DEFAULT_QUIET_AFTER) quietAfter.set(DEFAULT_QUIET_AFTER);
				return {};
			}
			const nextQuiet = use.quietAfter.value;
			if (quietAfter.value !== nextQuiet) quietAfter.set(nextQuiet);
			const defaultTimeout = use.defaultTimeout.value;
			const again = againAll(
				againWhen([use.quietAfter], (seconds) => seconds),
				againWhen([use.defaultTimeout], (seconds) => seconds),
			);
			if (defaultTimeout === null) return { again };
			const { hooks, prompt } = activeWith(defaultTimeout);
			return { hooks, prompt, again };
		});
	});
}

/** Adds `timeout` (seconds) to `bash` calls (model and nested) that omitted `timeout`, preserving other hooks' edits. */
function timeoutHook(timeout: number): HookRegistration {
	return hook(ToolTask, {
		beforeTool: (call) => {
			if (call.name !== COMMAND_TOOL || call.arguments.timeout !== undefined) return undefined;
			return { arguments: { ...call.arguments, timeout } };
		},
	});
}

/** Prompt section describing the default command timeout, mentioning terminals only when the agent has them. */
function timeoutSection(timeout: number): PromptSection {
	const base =
		`Bash commands called without a timeout stop after ${formatTimeout(timeout)}. ` +
		"Pass a longer timeout (in seconds) for commands that need more time.";
	const terminal = ` Run servers, watchers and work that should outlive the call in a terminal (${TERMINAL_OPEN}).`;
	return section(TIMEOUT_SECTION, ({ agent }) => {
		const hasTerminals =
			agent.tools.some(({ name }) => name === TERMINAL_OPEN) ||
			(agent.tools.some(({ name }) => name === CODEMODE_TOOL_NAME) &&
				agent.callable.some(({ name }) => name === TERMINAL_OPEN));
		return hasTerminals ? base + terminal : base;
	});
}

function formatTimeout(seconds: number): string {
	if (seconds < 60) return seconds === 1 ? "1 second" : `${seconds} seconds`;
	if (seconds % 60 === 0) {
		const minutes = seconds / 60;
		return `${minutes === 1 ? "1 minute" : `${minutes} minutes`} (${seconds} seconds)`;
	}
	return `${seconds} seconds`;
}

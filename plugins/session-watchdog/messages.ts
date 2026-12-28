// The texts people read.

import { watchdogPlugin } from "./plugin.ts";

export const messages = watchdogPlugin.messages({
	en: {
		// The settings thing's rights
		tickRead: "Read",
		tickUse: "Use",
		tickEdit: "Edit",

		// Settings page
		kindTitle: "Session watchdog",
		hiddenLine: "Hidden here: sessions here and below use the default warning time and no default timeout.",
		quietAfter: "Warn when a command prints nothing for",
		badQuietAfter: "Enter between 0.17 and 1,440 minutes (10 seconds to 24 hours)",
		defaultTimeout: "Stop commands without a timeout after",
		defaultTimeoutMinutes: "Default timeout",
		badDefaultTimeout: "Enter between 0.02 and 10,080 minutes (1 second to 7 days)",
		defaultTimeoutNote: "The agent can still give a command its own longer timeout.",
		minutesUnit: "min",
		minutesValue: (minutes: string) => `${minutes} min`,
		off: "Off",
		save: "Save",

		// Running commands
		durationSeconds: (seconds: number) => `${seconds} sec`,
		durationMinutes: (minutes: number) => `${minutes} min`,
		durationHours: (hours: number) => `${hours} hr`,
		durationHoursMinutes: (hours: number, minutes: number) => `${hours} hr ${minutes} min`,
		runningFor: (time: string) => `Running for ${time}`,
		commandRunningFor: (time: string) => `Command running for ${time}`,
		noOutputFor: (time: string) => `No output for ${time}`,
		andMore: (count: number) => `and ${count} more`,
		showFewer: "Show fewer",
		interrupt: "Interrupt",
		interruptCommand: "Interrupt command",
		interruptDescription: "Stops this command and lets the agent continue.",
		guidanceLabel: "Tell the agent what to do instead (optional)",
		cancel: "Cancel",
		close: "Close",
		keepWaiting: "Keep waiting",
		inspect: "Inspect",
		alreadyEnded: "The command had already ended.",
		alreadyEndedNotSent: "The command had already ended. Your message was not sent.",
		alreadyEndedSent: "The command had already ended. Your message was sent to the agent.",
	},
});

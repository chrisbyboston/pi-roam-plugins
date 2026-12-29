// English message catalog for Provider Usage.

import { providerUsagePlugin } from "./plugin.ts";

export const messages = providerUsagePlugin.messages({
	en: {
		title: "Provider usage",
		command: "Provider usage…",
		searchQuota: "quota",
		searchLimits: "limits",
		searchResets: "resets",
		refresh: "Refresh",
		refreshing: "Refreshing…",
		close: "Close",
		chipLabel: "Provider usage",
		chipUnavailable: (name: string) => `${name}: no current quota percentage`,
		currentChat: "This chat",
		loading: "Checking provider usage…",
		empty: "No model providers are configured here yet.",
		unsupportedHeading: "Usage not available",
		prepaidHeading: "Prepaid balance",
		extraUsageHeading: "Extra usage & credits",
		resetsHeading: "Reset credits",
		resetsAvailable: (count: number) => (count === 1 ? "1 reset available" : `${count} resets available`),
		resetsNone: "No reset credits available",
		staleBanner: "Showing cached data",
		needsSignIn: "Sign in again in provider settings to check usage.",
		updatedAt: (ago: string) => `Updated ${ago}`,
		retryIn: (when: string) => `Next retry ${when}`,
		remaining: (pct: string) => `${pct} left`,
		used: (pct: string) => `${pct} used`,
		limitReached: "Limit reached",
		resetsIn: (when: string) => `Resets ${when}`,
		unknownWindow: "No active usage recorded yet",
		awaitingRefresh: "Window ended · awaiting update",
		unlimited: "Unlimited",
	},
});

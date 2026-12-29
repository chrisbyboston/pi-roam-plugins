// Antigravity reports its own limits via the local CLI. Never send Pi's OAuth token to it.

import type { QuotaWindow } from "../contract.ts";
import { cliBound, cliUsage } from "./cli.ts";
import { type AdapterResult, isRecord, type LinkedReader, parseTimestampMs } from "./types.ts";

const unavailable = {
	kind: "error",
	error: {
		code: "agy_unavailable",
		message: "Could not read Antigravity limits. Check `agy usage` on the Pi server.",
	},
} as const;

export function parseAntigravityUsage(value: unknown): AdapterResult {
	if (
		!isRecord(value) ||
		value.status !== "SUCCESS" ||
		!isRecord(value.command) ||
		value.command.name !== "usage" ||
		!isRecord(value.command.data) ||
		!Array.isArray(value.command.data.groups)
	)
		return unavailable;
	const windows: QuotaWindow[] = [];
	// Only expose known quota groups, never raw CLI messages, account info or model descriptions.
	for (const group of value.command.data.groups) {
		if (!isRecord(group) || !Array.isArray(group.buckets)) continue;
		for (const bucket of group.buckets) {
			if (!isRecord(bucket) || (bucket.window !== "weekly" && bucket.window !== "5h")) continue;
			const name =
				bucket.id === `gemini-${bucket.window}`
					? "Gemini"
					: bucket.id === `3p-${bucket.window}`
						? "Claude & GPT"
						: null;
			if (name === null) continue;
			const fraction = bucket.remaining_fraction;
			if (
				typeof fraction !== "number" ||
				!Number.isFinite(fraction) ||
				fraction < 0 ||
				fraction > 1 ||
				windows.some((win) => win.id === bucket.id)
			)
				return unavailable;
			const weekly = bucket.window === "weekly";
			windows.push({
				id: bucket.id as string,
				label: `${name} · ${weekly ? "Weekly" : "5 hours"}`,
				// Avoid rounding tiny nonzero usage to 0% until display.
				usedPercent: (1 - fraction) * 100,
				remainingPercent: fraction * 100,
				resetsAt: parseTimestampMs(bucket.reset_time),
				durationMins: weekly ? 10080 : 300,
				model: null,
				active: true,
				limitReached: fraction === 0,
			});
		}
	}
	if (!windows.length) return unavailable;
	return {
		kind: "ok",
		identity: { plan: null, accountLabel: null },
		windows,
		extraUsage: null,
		resets: null,
		resetError: null,
	};
}

export const antigravityReader: LinkedReader = {
	label: "Antigravity (agy)",
	isBound: (dataDir, provider) => cliBound("agy", dataDir, provider),
	async fetch(signal) {
		try {
			return parseAntigravityUsage(await cliUsage("agy", signal));
		} catch {
			return unavailable;
		}
	},
};

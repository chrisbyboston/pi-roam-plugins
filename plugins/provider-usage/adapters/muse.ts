// The Meta subscription covers Muse Code, not Pi's direct API requests.
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import type { QuotaWindow } from "../contract.ts";
import { cliBinding, cliUsage } from "./cli.ts";
import { type AdapterResult, clampPercent, isRecord, nonEmptyString, nonNegativeNumber } from "./types.ts";

const unavailable = {
	kind: "error",
	error: {
		code: "muse_unavailable",
		message: "Could not read Muse Code limits. Check `muse usage --json` on the Pi server.",
	},
} as const;
const signedOut = {
	kind: "error",
	needsSignIn: true,
	error: {
		code: "muse_sign_in",
		message: "Run `muse login` on the Pi server with your subscribed Meta account, then refresh.",
	},
} as const;

export function parseMuseUsage(value: unknown): AdapterResult {
	if (!isRecord(value) || value.schemaVersion !== 1) return unavailable;
	// A successful lookup may explicitly report no observation before first use
	// after reset. Replace the old windows; don't enter failure backoff or infer 100%.
	if (value.reason === "server_sent_no_usage" && value.allowance === null) {
		return {
			kind: "ok",
			identity: { plan: "Muse Code", accountLabel: null },
			windows: [],
			emptyReason:
				"Meta hasn’t reported limits for this window yet. This can happen before the first use after a reset.",
			observedAt: Date.now() as EpochMs,
			extraUsage: null,
			resets: null,
			resetError: null,
		};
	}
	if (value.reason === "api_key" || value.reason === "no_allowance")
		return {
			kind: "error",
			error: {
				code: "muse_no_allowance",
				message: "Muse Code did not report a subscription allowance. API spending is separate.",
			},
		};
	if (value.reason || !isRecord(value.allowance)) return unavailable;
	const allowance = value.allowance;
	const windows: QuotaWindow[] = [];
	for (const key of ["window", "weekly"] as const) {
		const entry = allowance[key];
		if (!isRecord(entry)) continue;
		const used = nonNegativeNumber(entry.usedPercent);
		if (used === null) continue;
		const reset = entry.resetsAtMs;
		const duration = nonNegativeNumber(entry.windowDurationMins);
		const minutes = key === "weekly" ? 10080 : duration && Number.isSafeInteger(duration) ? duration : 300;
		windows.push({
			id: `muse_${key}`,
			application: "Muse Code",
			label:
				key === "weekly"
					? "Weekly (7d)"
					: minutes % 60 === 0
						? `Session (${minutes / 60}h)`
						: `Session (${minutes}m)`,
			durationMins: minutes,
			usedPercent: clampPercent(used),
			remainingPercent: clampPercent(100 - used),
			limitReached: used >= 100,
			resetsAt:
				typeof reset === "number" && Number.isSafeInteger(reset) && reset >= 1e12 && reset < 1e14
					? (reset as EpochMs)
					: null,
			model: null,
			active: true,
		});
	}
	if (windows.length === 0) return unavailable;
	return {
		kind: "ok",
		observedAt:
			typeof allowance.asOfMs === "number" && Number.isSafeInteger(allowance.asOfMs)
				? (allowance.asOfMs as EpochMs)
				: (Date.now() as EpochMs),
		identity: {
			plan: nonEmptyString(allowance.tier)?.slice(0, 80) ?? "Muse Code",
			accountLabel: "Muse Code · not API spending",
		},
		windows,
		extraUsage: null,
		resets: null,
		resetError: null,
	};
}

export async function museReaderFor(dataDir: string, provider: string) {
	const binding = await cliBinding("muse", dataDir);
	if (binding?.provider !== provider) return undefined;
	return {
		cacheScope: `muse-subscription:${binding.generation}`,
		async readLocal(signal: AbortSignal): Promise<AdapterResult> {
			try {
				return parseMuseUsage(await cliUsage("muse", signal));
			} catch (error) {
				if (isRecord(error) && typeof error.stderr === "string" && /not logged in/i.test(error.stderr))
					return signedOut;
				return unavailable;
			}
		},
	};
}

// Pure formatting and summary helpers for the Provider Usage chip and modal.

import type { EpochMs } from "@earendil-works/pi-roam/v1";
import type { ExtraUsage, ProviderQuota, QuotaWindow } from "./contract.ts";

export type UsageSeverity = "ok" | "warn" | "critical" | "unknown";

/** Only non-chat pages use the aggregate. A chat with no known choice must show no percentage. */
export type ChipScope = "all" | { readonly provider: string; readonly model: string } | null;

/** The tightest applicable remaining quota for the title bar. */
export type ChipSummary = {
	readonly supportedCount: number;
	readonly tightestRemaining: number | null;
	readonly tightestLabel: string | null;
	readonly severity: UsageSeverity;
	readonly anyError: boolean;
	readonly anyNeedsSignIn: boolean;
};

/** Computes the severity band for a remaining percentage. */
export function severityOf(remainingPercent: number | null): UsageSeverity {
	if (remainingPercent === null) return "unknown";
	if (remainingPercent <= 5) return "critical";
	if (remainingPercent <= 20) return "warn";
	return "ok";
}

export function summarizeForChip(
	providers: readonly ProviderQuota[],
	scope: ChipScope = "all",
	nowMs = Date.now(),
): ChipSummary {
	let supportedCount = 0;
	let tightestRemaining: number | null = null;
	let tightestLabel: string | null = null;
	let anyError = false;
	let anyNeedsSignIn = false;

	for (const provider of providers) {
		if (scope === null || (scope !== "all" && provider.provider !== scope.provider)) continue;
		if (provider.status === "unsupported") continue;
		supportedCount++;
		if (provider.status === "error" || provider.status === "stale") anyError = true;
		// The title bar cannot show the stale banner. Never present old headroom as live.
		if (provider.status === "needs_sign_in") anyNeedsSignIn = true;
		if (provider.status !== "ok") continue;

		for (const win of provider.windows) {
			if (win.resetsAt !== null && win.resetsAt <= nowMs) continue;
			if (win.application || win.remainingPercent === null || win.active === false) continue;
			// A shared window applies to every model. Only include scoped limits when the
			// provider names this exact model, never an unrelated feature like code review.
			if (win.model !== null && (scope === "all" || win.model !== scope.model)) continue;
			if (tightestRemaining === null || win.remainingPercent < tightestRemaining) {
				tightestRemaining = win.remainingPercent;
				tightestLabel = `${provider.name} · ${win.label}`;
			}
		}
	}

	return {
		supportedCount,
		tightestRemaining,
		tightestLabel,
		severity: severityOf(tightestRemaining),
		anyError,
		anyNeedsSignIn,
	};
}

/** Use the same precision on both sides of a bar. Reserve 0% and 100% for actual endpoints. */
export function formatPercent(value: number | null): string {
	if (value === null) return "—";
	const rounded = Math.round(value * 10) / 10;
	if (rounded === 0 && value > 0) return "<0.1%";
	if (rounded === 100 && value < 100) return ">99.9%";
	return `${rounded}%`;
}

/** Formats a relative countdown until `targetMs` (e.g. "in 2h 14m", "in 3d 5h", "now"). */
export function formatCountdown(targetMs: EpochMs, nowMs: number = Date.now()): string {
	const diffMs = targetMs - nowMs;
	if (diffMs <= 30_000) return "now";
	const totalMins = Math.round(diffMs / 60_000);
	const days = Math.floor(totalMins / 1440);
	const hours = Math.floor((totalMins % 1440) / 60);
	const mins = totalMins % 60;
	if (days > 0) {
		return hours > 0 ? `in ${days}d ${hours}h` : `in ${days}d`;
	}
	if (hours > 0) {
		return mins > 0 ? `in ${hours}h ${mins}m` : `in ${hours}h`;
	}
	return `in ${Math.max(1, mins)}m`;
}

/** Formats a relative elapsed time since `pastMs` (e.g. "just now", "2m ago", "1h ago"). */
export function formatAge(pastMs: EpochMs, nowMs: number = Date.now()): string {
	const diffMs = Math.max(0, nowMs - pastMs);
	if (diffMs < 45_000) return "just now";
	const mins = Math.round(diffMs / 60_000);
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.floor(mins / 60);
	const remMins = mins % 60;
	if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m ago` : `${hours}h ago`;
	return `${Math.floor(hours / 24)}d ago`;
}

/** Formats a reset timestamp as countdown + concise local date/clock (e.g. "in 2h 14m · 4:30 PM", "in 73d · Mar 8"). */
export function formatResetTime(resetsAt: EpochMs, nowMs: number = Date.now(), timeZone?: string): string {
	const countdown = formatCountdown(resetsAt, nowMs);
	const diffMs = resetsAt - nowMs;
	const date = new Date(resetsAt);
	const opts: Intl.DateTimeFormatOptions =
		diffMs > 6 * 86_400_000
			? { month: "short", day: "numeric", ...(timeZone ? { timeZone } : {}) }
			: diffMs > 20 * 3600_000
				? { weekday: "short", hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) }
				: { hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) };
	const clock = new Intl.DateTimeFormat("en-US", opts).format(date);
	return `${countdown} · ${clock}`;
}

/** Formats a short one-line summary of extra usage / credits. */
export function formatExtraUsage(extra: ExtraUsage): string {
	if (extra.unlimited === true) {
		return extra.note ? `Unlimited · ${extra.note}` : "Unlimited";
	}
	const fmtVal = (n: number) => {
		if (extra.currency === "USD") {
			return n < 0.01 && n > 0 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
		}
		if (extra.currency === "credits") {
			return Number.isInteger(n) ? `${n} credits` : `${n.toFixed(2)} credits`;
		}
		return extra.currency ? `${n.toFixed(2)} ${extra.currency}` : `${n}`;
	};
	const parts: string[] = [];
	if (extra.used !== null && extra.limit !== null) {
		parts.push(`${fmtVal(extra.used)} / ${fmtVal(extra.limit)}`);
	} else if (extra.remaining !== null) {
		parts.push(`${fmtVal(extra.remaining)} ${extra.prepaid ? "prepaid balance" : "remaining"}`);
	} else if (extra.used !== null) {
		parts.push(`${fmtVal(extra.used)} used`);
	}
	if (extra.usedPercent !== null) {
		parts.push(`${formatPercent(extra.usedPercent)} used`);
	}
	if (extra.note !== null) {
		parts.push(extra.note);
	}
	if (parts.length === 0) {
		if (extra.enabled === false) return "Disabled";
		if (extra.enabled === true) return "Enabled";
		return "Available";
	}
	return parts.join(" · ");
}

/** Picks the primary severity for a single quota window. */
export function windowSeverity(win: QuotaWindow): UsageSeverity {
	if (win.limitReached === true) return "critical";
	return severityOf(win.remainingPercent);
}

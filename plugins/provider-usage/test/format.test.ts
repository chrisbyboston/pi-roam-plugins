// Unit tests for formatting and title bar chip summary calculations.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { EpochMs, KindName, ThingId } from "@earendil-works/pi-roam/v1";
import type { ProviderQuota } from "../contract.ts";
import {
	formatAge,
	formatCountdown,
	formatExtraUsage,
	formatPercent,
	severityOf,
	summarizeForChip,
} from "../format.ts";

function providerQuota(overrides: Partial<ProviderQuota>): ProviderQuota {
	return {
		provider: "01900000-0000-7000-8000-000000000001" as ThingId,
		kind: "pi.providers.anthropic" as KindName,
		name: "Anthropic",
		providerType: "anthropic",
		providerName: "Anthropic",
		method: "oauth",
		status: "ok",
		reason: null,
		plan: null,
		accountLabel: null,
		windows: [],
		extraUsage: null,
		resets: null,
		resetError: null,
		fetchedAt: null,
		retryAt: null,
		cached: false,
		error: null,
		...overrides,
	};
}

test("summarizeForChip picks tightest global remaining percentage and severity", () => {
	const summary = summarizeForChip([
		providerQuota({
			name: "Anthropic",
			windows: [
				{
					id: "five_hour",
					label: "Session (5h)",
					usedPercent: 30,
					remainingPercent: 70,
					resetsAt: null,
					durationMins: 300,
					model: null,
					active: true,
					limitReached: false,
				},
				{
					id: "seven_day",
					label: "Weekly (7d)",
					usedPercent: 84,
					remainingPercent: 16,
					resetsAt: null,
					durationMins: 10080,
					model: null,
					active: true,
					limitReached: false,
				},
			],
		}),
		providerQuota({
			provider: "01900000-0000-7000-8000-000000000002" as ThingId,
			name: "OpenAI Codex",
			providerType: "openai-codex",
			windows: [
				{
					id: "codex:primary",
					label: "Session (5h)",
					usedPercent: 50,
					remainingPercent: 50,
					resetsAt: null,
					durationMins: 300,
					model: null,
					active: null,
					limitReached: false,
				},
				{
					id: "code_review:primary",
					label: "Code review",
					usedPercent: 98,
					remainingPercent: 2,
					resetsAt: null,
					durationMins: 10080,
					model: "code_review",
					active: null,
					limitReached: false,
				},
			],
		}),
		providerQuota({
			provider: "01900000-0000-7000-8000-000000000003" as ThingId,
			name: "Google",
			providerType: "google",
			method: "api_key",
			status: "unsupported",
		}),
	]);
	assert.equal(summary.supportedCount, 2);
	assert.equal(summary.tightestRemaining, 16, "prefers global windows over scoped secondary buckets");
	assert.equal(summary.tightestLabel, "Anthropic · Weekly (7d)");
	assert.equal(summary.severity, "warn");
});

test("severity thresholds and formatting helpers", () => {
	assert.equal(severityOf(null), "unknown");
	assert.equal(severityOf(0), "critical");
	assert.equal(severityOf(5), "critical");
	assert.equal(severityOf(5.1), "warn");
	assert.equal(severityOf(20), "warn");
	assert.equal(severityOf(21), "ok");

	assert.equal(formatPercent(null), "—");
	assert.equal(formatPercent(42.4), "42.4%");
	assert.equal(formatPercent(99.9), "99.9%");
	assert.equal(formatPercent(0.1), "0.1%");
	assert.equal(formatPercent(0.04758), "<0.1%");
	assert.equal(formatPercent(99.95242), ">99.9%");
	assert.equal(formatPercent(100), "100%");
	assert.equal(formatPercent(3.5), "3.5%");

	const now = 1_700_000_000_000;
	assert.equal(formatCountdown((now + 10_000) as EpochMs, now), "now");
	assert.equal(formatCountdown((now + 15 * 60_000) as EpochMs, now), "in 15m");
	assert.equal(formatCountdown((now + (2 * 60 + 14) * 60_000) as EpochMs, now), "in 2h 14m");
	assert.equal(formatCountdown((now + (3 * 1440 + 5 * 60) * 60_000) as EpochMs, now), "in 3d 5h");

	assert.equal(formatAge((now - 10_000) as EpochMs, now), "just now");
	assert.equal(formatAge((now - 5 * 60_000) as EpochMs, now), "5m ago");
	assert.equal(formatAge((now - 90 * 60_000) as EpochMs, now), "1h 30m ago");

	assert.equal(
		formatExtraUsage({
			enabled: true,
			unlimited: false,
			currency: "USD",
			used: 12.5,
			limit: 50,
			remaining: 37.5,
			usedPercent: 25,
			note: null,
		}),
		"$12.50 / $50.00 · 25% used",
	);
});

test("chat scope follows the exact account and model, not the lowest quota in the workspace", () => {
	const window = (remaining: number, model: string | null = null) => ({
		id: model ?? "weekly",
		label: model ?? "Weekly",
		model,
		remainingPercent: remaining,
		usedPercent: 100 - remaining,
		resetsAt: null,
		durationMins: 10080,
		active: true,
		limitReached: false,
	});
	const codex = providerQuota({
		name: "Codex",
		providerType: "openai-codex",
		windows: [window(99), window(1, "code_review"), window(2, "other-model"), { ...window(0), active: false }],
	});
	const other = { ...codex, provider: "01900000-0000-7000-8000-000000000002" as ThingId, windows: [window(14)] };
	const astra = { provider: codex.provider, model: "gpt-6.3-astra" };
	const reset = 1700000000000 as EpochMs;
	const resetting = { ...codex, windows: [{ ...window(0), resetsAt: reset }] };
	assert.equal(summarizeForChip([resetting], astra, reset - 1).tightestRemaining, 0);
	assert.equal(summarizeForChip([resetting], astra, reset).tightestRemaining, null);
	const cliOnly = { ...codex, windows: [{ ...window(0), application: "Muse Code" }] };
	assert.equal(summarizeForChip([cliOnly], astra).tightestRemaining, null);
	assert.equal(summarizeForChip([other, cliOnly]).tightestRemaining, 14);
	assert.equal(summarizeForChip([other, codex], astra).tightestRemaining, 99);
	assert.equal(summarizeForChip([other, codex], { ...astra, model: "other-model" }).tightestRemaining, 2);
	assert.equal(summarizeForChip([other, codex], { ...astra, provider: other.provider }).tightestRemaining, 14);
	assert.equal(summarizeForChip([other, codex], null).tightestRemaining, null);
	assert.equal(summarizeForChip([other], astra).tightestRemaining, null);
	assert.equal(
		summarizeForChip([other, { ...codex, windows: [window(1, "code_review")] }], astra).tightestRemaining,
		null,
	);
	for (const status of ["stale", "error", "unsupported", "needs_sign_in"] as const) {
		const current = summarizeForChip([other, { ...codex, status }], astra);
		assert.equal(current.tightestRemaining, null);
		assert.equal(current.anyNeedsSignIn, status === "needs_sign_in");
		assert.equal(summarizeForChip([codex, { ...other, status }], astra).anyNeedsSignIn, false);
	}
});

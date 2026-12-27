// OpenRouter usage adapter (works for both API key and OAuth sign-ins).
// Queries the official `GET https://openrouter.ai/api/v1/key` endpoint for credit limits,
// remaining balance, reset cadence and daily/weekly/monthly spend.

import type { ExtraUsage, QuotaError, QuotaWindow } from "../contract.ts";
import {
	type AdapterFetchContext,
	type AdapterResult,
	clampPercent,
	fetchJsonGet,
	nonEmptyString,
	nonNegativeNumber,
	type ProviderIdentity,
	parseRetryAfter,
	resolveSafeOrigin,
	type UsageAdapter,
} from "./types.ts";

const OFFICIAL_ORIGIN = "https://openrouter.ai";
const ALLOWED_HOSTS = ["openrouter.ai"];

/** Formats a USD amount cleanly for short summary notes. */
function formatUsd(amount: number): string {
	return amount < 0.01 && amount > 0 ? `$${amount.toFixed(4)}` : `$${amount.toFixed(2)}`;
}

/** Parses `GET /api/v1/key` JSON into normalized window + credit spend figures. */
export function parseOpenRouterKey(
	value: unknown,
):
	| {
			readonly ok: true;
			readonly identity: ProviderIdentity;
			readonly windows: QuotaWindow[];
			readonly extraUsage: ExtraUsage | null;
	  }
	| { readonly ok: false; readonly error: QuotaError } {
	if (!isRecord(value) || !isRecord(value["data"])) {
		return { ok: false, error: { code: "invalid_response", message: "OpenRouter returned an unfamiliar key usage schema." } };
	}
	const data = value["data"];
	const label = nonEmptyString(data["label"]);
	const isFreeTier = typeof data["is_free_tier"] === "boolean" ? data["is_free_tier"] : null;
	const limit = nonNegativeNumber(data["limit"]);
	const limitRemaining = nonNegativeNumber(data["limit_remaining"]);
	const limitReset = nonEmptyString(data["limit_reset"]);
	const usage = nonNegativeNumber(data["usage"]);
	const usageDaily = nonNegativeNumber(data["usage_daily"]);
	const usageWeekly = nonNegativeNumber(data["usage_weekly"]);
	const usageMonthly = nonNegativeNumber(data["usage_monthly"]);

	const windows: QuotaWindow[] = [];
	if (limit !== null && limit > 0) {
		const used = limitRemaining !== null ? Math.max(0, limit - limitRemaining) : (usage ?? 0);
		const usedPercent = clampPercent((used / limit) * 100);
		const remainingPercent = usedPercent === null ? null : clampPercent(100 - usedPercent);
		const durationMins =
			limitReset === "daily"
				? 1440
				: limitReset === "weekly"
					? 10080
					: limitReset === "monthly"
						? 43200
						: null;
		const windowLabel =
			limitReset !== null ? `Key limit (${limitReset})` : "Key credit limit";
		windows.push({
			id: "credit_limit",
			label: windowLabel,
			usedPercent,
			remainingPercent,
			resetsAt: null,
			durationMins,
			model: null,
			active: true,
			limitReached: remainingPercent !== null ? remainingPercent <= 0 : null,
		});
	}

	const noteParts: string[] = [];
	if (usageDaily !== null) noteParts.push(`Today ${formatUsd(usageDaily)}`);
	if (usageWeekly !== null) noteParts.push(`7d ${formatUsd(usageWeekly)}`);
	if (usageMonthly !== null) noteParts.push(`30d ${formatUsd(usageMonthly)}`);

	const extraUsage: ExtraUsage | null =
		limit !== null || usage !== null || noteParts.length > 0
			? {
					enabled: true,
					unlimited: limit === null ? true : false,
					currency: "USD",
					used: usage,
					limit,
					remaining: limitRemaining,
					usedPercent: limit !== null && limit > 0 && usage !== null ? clampPercent((usage / limit) * 100) : null,
					note: noteParts.length > 0 ? noteParts.join(" · ") : null,
				}
			: null;

	return {
		ok: true,
		identity: {
			plan: isFreeTier === true ? "Free tier" : isFreeTier === false ? "Paid credits" : null,
			accountLabel: label,
		},
		windows,
		extraUsage,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export const openRouterAdapter: UsageAdapter = {
	id: "openrouter-key",
	supports(providerType) {
		return providerType === "openrouter";
	},
	async fetch(ctx: AdapterFetchContext): Promise<AdapterResult> {
		const originCheck = resolveSafeOrigin(
			"openrouter",
			OFFICIAL_ORIGIN,
			ALLOWED_HOSTS,
			ctx.auth.baseUrl,
			ctx.testOrigins,
		);
		if (!originCheck.ok) {
			return { kind: "error", error: { code: "custom_origin", message: originCheck.reason } };
		}

		const res = await fetchJsonGet(
			`${originCheck.origin}/api/v1/key`,
			{ Authorization: `Bearer ${ctx.auth.apiKey}` },
			ctx.signal,
			ctx.fetchImpl,
		);
		const nowMs = Date.now();
		if (res.kind === "error") return { kind: "error", error: res.error };
		if (res.kind === "http_error") {
			const retryAt = parseRetryAfter(res.retryAfter, nowMs);
			if (res.status === 401) {
				return {
					kind: "error",
					error: { code: "unauthorized", message: "OpenRouter rejected this key (HTTP 401). Sign in again." },
					needsSignIn: true,
				};
			}
			if (res.status === 429) {
				return {
					kind: "error",
					error: { code: "rate_limited", message: "OpenRouter key endpoint rate-limited this request." },
					retryAt,
				};
			}
			return {
				kind: "error",
				error: { code: "http_error", message: `OpenRouter key usage returned HTTP ${res.status}.` },
				retryAt,
			};
		}

		const parsed = parseOpenRouterKey(res.json);
		if (!parsed.ok) return { kind: "error", error: parsed.error };
		return {
			kind: "ok",
			identity: parsed.identity,
			windows: parsed.windows,
			extraUsage: parsed.extraUsage,
			resets: null,
			resetError: null,
		};
	},
};

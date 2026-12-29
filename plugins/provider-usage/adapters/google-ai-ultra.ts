// Google AI Ultra plan usage adapter: the monthly allowance the plan gives eligible third-party apps
// (Pi is one), shared by all of them and by every model. It is separate from Antigravity's limits.
// Queries `GET https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota`.

import { formatUserAgent } from "@earendil-works/pi-roam/v1/server";
import type { QuotaError, QuotaWindow } from "../contract.ts";
import { antigravityReader } from "./antigravity.ts";
import {
	type AdapterResult,
	clampPercent,
	fetchJsonGet,
	isRecord,
	nonEmptyString,
	parseRetryAfter,
	parseTimestampMs,
	resolveSafeOrigin,
	type UsageAdapter,
} from "./types.ts";

const OFFICIAL_ORIGIN = "https://generativelanguage.googleapis.com";
const ALLOWED_HOSTS = ["generativelanguage.googleapis.com"];

/** Each model's share of what was used, largest first, or `undefined` when nothing was reported. */
function modelShares(value: unknown): string | undefined {
	if (!Array.isArray(value)) return undefined;
	const shares = value
		.filter(isRecord)
		.map((entry) => ({ model: nonEmptyString(entry.modelId), share: clampPercent(entry.usedPercentage) }))
		.filter((entry): entry is { model: string; share: number } => entry.model !== null && !!entry.share)
		.sort((a, b) => b.share - a.share)
		.slice(0, 4)
		.map(({ model, share }) => `${model.slice(0, 40)} ${share}%`);
	return shares.length > 0 ? `Share of use: ${shares.join(" · ")}` : undefined;
}

export function parseGoogleAiUltraUsage(
	value: unknown,
): { readonly ok: true; readonly window: QuotaWindow } | { readonly ok: false; readonly error: QuotaError } {
	const invalid = {
		ok: false,
		error: { code: "invalid_response", message: "Google returned an unfamiliar AI Ultra usage schema." },
	} as const;
	if (!isRecord(value)) return invalid;
	const resetsAt = parseTimestampMs(value.resetTime);
	// Google's JSON leaves out a number that is 0, so a used-up allowance has no percentage. Only read it
	// so when the rest of the answer is there: an empty answer is unknown, not used up.
	const omitted = value.remainingPercentage === undefined && (resetsAt !== null || Array.isArray(value.modelUsages));
	const remainingPercent = omitted ? 0 : clampPercent(value.remainingPercentage);
	if (remainingPercent === null) return invalid;
	const note = remainingPercent < 100 ? modelShares(value.modelUsages) : undefined;
	return {
		ok: true,
		window: {
			id: "third_party_monthly",
			label: "Monthly allowance in third-party apps",
			usedPercent: clampPercent(100 - remainingPercent),
			remainingPercent,
			resetsAt,
			durationMins: null,
			model: null,
			active: true,
			limitReached: remainingPercent <= 0,
			...(note === undefined ? {} : { note }),
		},
	};
}

export const googleAiUltraAdapter: UsageAdapter = {
	id: "google-ai-ultra-oauth",
	linked: antigravityReader,
	supports: (providerType, method) => providerType === "google-ai-ultra" && method === "oauth",
	async fetch(ctx): Promise<AdapterResult> {
		const origin = resolveSafeOrigin(
			"google-ai-ultra",
			OFFICIAL_ORIGIN,
			ALLOWED_HOSTS,
			ctx.auth.baseUrl,
			ctx.testOrigins,
		);
		if (!origin.ok) return { kind: "error", error: { code: "custom_origin", message: origin.reason } };
		const res = await fetchJsonGet(
			`${origin.origin}/v1alpha:getUsagePerUserQuota`,
			// Google tells the plan's approved apps apart by `User-Agent`: Pi's own, as on its model requests.
			{ Authorization: `Bearer ${ctx.auth.apiKey}`, "User-Agent": formatUserAgent({ client: "" }) },
			ctx.signal,
			ctx.fetchImpl,
		);
		if (res.kind === "error") return { kind: "error", error: res.error };
		if (res.kind === "http_error") {
			const retryAt = parseRetryAfter(res.retryAfter, Date.now());
			switch (res.status) {
				case 401:
					return {
						kind: "error",
						error: { code: "unauthorized", message: "Google rejected this sign-in (HTTP 401). Sign in again." },
						needsSignIn: true,
					};
				case 403:
					return {
						kind: "error",
						error: { code: "forbidden", message: "Google denied access to this plan's usage (HTTP 403)." },
						retryAt,
					};
				case 429:
					return {
						kind: "error",
						error: { code: "rate_limited", message: "Google rate-limited the usage check." },
						retryAt,
					};
				default:
					return {
						kind: "error",
						error: { code: "http_error", message: `Google AI Ultra usage returned HTTP ${res.status}.` },
						retryAt,
					};
			}
		}
		const parsed = parseGoogleAiUltraUsage(res.json);
		if (!parsed.ok) return { kind: "error", error: parsed.error };
		return {
			kind: "ok",
			identity: { plan: "Google AI Ultra", accountLabel: null },
			windows: [parsed.window],
			extraUsage: null,
			resets: null,
			resetError: null,
		};
	},
};

// xAI OAuth uses the consumer Grok pool, not the xAI API team's billing account.
// The official Grok CLI's x.ai/billing extension documents these fields in billing.rs.
import type { ExtraUsage, QuotaWindow } from "../contract.ts";
import {
	type AdapterResult,
	clampPercent,
	fetchJsonGet,
	isRecord,
	nonNegativeNumber,
	parseRetryAfter,
	parseTimestampMs,
	resolveSafeOrigin,
	type UsageAdapter,
} from "./types.ts";

const ORIGIN = "https://cli-chat-proxy.grok.com";

/** A proto Cent with no val denotes zero; a missing Cent is unknown. */
function dollars(value: unknown): number | null {
	if (!isRecord(value)) return null;
	const n = Object.keys(value).length === 0 ? 0 : value.val;
	return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n / 100 : null;
}

function extras(config: Record<string, unknown>): ExtraUsage | null {
	const prepaid = dollars(config.prepaidBalance);
	const additional = isRecord(config.additionalUsageLimit) ? config.additionalUsageLimit : null;
	const used = dollars(additional?.spent) ?? dollars(config.onDemandUsed);
	const cap = dollars(config.onDemandCap);
	const onDemand = (used ?? 0) > 0 || (cap ?? 0) > 0;
	if (!onDemand && prepaid === null) return null;
	// Don't reduce the prepaid balance by on-demand spend, or use the cap as an included allowance.
	const notes: string[] = [];
	if (onDemand) {
		if (used !== null) notes.push(`On demand: $${used.toFixed(2)} used`);
		if (cap !== null && cap > 0) notes.push(`$${cap.toFixed(2)} cap`);
	}
	return {
		enabled: null,
		unlimited: null,
		currency: "USD",
		used: null,
		limit: null,
		remaining: prepaid,
		prepaid: prepaid !== null,
		usedPercent: null,
		note: notes.join(" · ") || null,
	};
}

export function parseXaiUsage(value: unknown): AdapterResult {
	const invalid = {
		kind: "error",
		error: { code: "invalid_response", message: "xAI did not report a recognizable Grok allowance." },
	} as const;
	if (!isRecord(value) || !isRecord(value.config)) return invalid;
	const c = value.config;
	const period = isRecord(c.currentPeriod) ? c.currentPeriod : null;
	const weekly = period?.type === "USAGE_PERIOD_TYPE_WEEKLY";
	const monthly = period?.type === "USAGE_PERIOD_TYPE_MONTHLY";
	const resetsAt = parseTimestampMs(period?.end) ?? parseTimestampMs(c.billingPeriodEnd);
	// On a fresh unified billing period Grok omits the proto3 scalar at 0%. Require
	// the typed period and credits config, never treat an empty/partial document as full.
	const start = parseTimestampMs(period?.start);
	const omittedZero =
		c.creditUsagePercent === undefined &&
		c.isUnifiedBillingUser === true &&
		(weekly || monthly) &&
		start !== null &&
		resetsAt !== null &&
		start < resetsAt &&
		dollars(c.prepaidBalance) !== null &&
		c.used === undefined &&
		c.monthlyLimit === undefined &&
		c.productUsage === undefined;
	const used = omittedZero ? 0 : nonNegativeNumber(c.creditUsagePercent);
	if (used === null) return invalid;
	const window: QuotaWindow = {
		id: "grok_included",
		label: weekly ? "Weekly (7d)" : monthly ? "Monthly" : "Included usage",
		usedPercent: clampPercent(used),
		remainingPercent: clampPercent(100 - used),
		resetsAt,
		durationMins: weekly ? 10080 : null,
		model: null,
		active: true,
		limitReached: used >= 100,
	};
	return {
		kind: "ok",
		identity: { plan: "Grok", accountLabel: null },
		windows: [window],
		extraUsage: extras(c),
		resets: null,
		resetError: null,
	};
}

export const xaiAdapter: UsageAdapter = {
	id: "xai-oauth",
	supports: (type, method) => type === "xai" && method === "oauth",
	async fetch(ctx) {
		const origin = resolveSafeOrigin(
			"xai",
			ORIGIN,
			["api.x.ai", "cli-chat-proxy.grok.com"],
			ctx.auth.baseUrl,
			ctx.testOrigins,
		);
		if (!origin.ok) return { kind: "error", error: { code: "custom_origin", message: origin.reason } };
		const res = await fetchJsonGet(
			`${origin.origin}/v1/billing?format=credits`,
			{ Authorization: `Bearer ${ctx.auth.apiKey}` },
			ctx.signal,
			ctx.fetchImpl,
		);
		if (res.kind === "ok") return parseXaiUsage(res.json);
		if (res.kind === "error") return res;
		if (res.status === 401)
			return {
				kind: "error",
				needsSignIn: true,
				error: { code: "unauthorized", message: "xAI rejected this sign-in. Sign in again." },
			};
		return {
			kind: "error",
			retryAt: parseRetryAfter(res.retryAfter, Date.now()),
			error: {
				code: res.status === 429 ? "rate_limited" : "http_error",
				message: `Grok billing returned HTTP ${res.status}.`,
			},
		};
	},
};

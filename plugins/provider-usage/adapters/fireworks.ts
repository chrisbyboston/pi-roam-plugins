// Fireworks usage adapter (API key): this month's spend against the account's own monthly spend limit.
// Queries `GET https://api.fireworks.ai/v1/accounts` for the key's account, then its `monthly-spend-usd`
// quota. Fireworks' API does not report the prepaid credit balance, only that it ran out (`suspendState`).

import type { QuotaWindow } from "../contract.ts";
import {
	type AdapterFailure,
	type AdapterFetchContext,
	type AdapterResult,
	clampPercent,
	fetchJsonGet,
	isRecord,
	type JsonGetOutcome,
	nonEmptyString,
	nonNegativeNumber,
	parseRetryAfter,
	resolveSafeOrigin,
	type UsageAdapter,
} from "./types.ts";

const OFFICIAL_ORIGIN = "https://api.fireworks.ai";
const ALLOWED_HOSTS = ["api.fireworks.ai"];

/** Why Fireworks paused an account, by its `suspendState`. */
const SUSPENDED: Readonly<Record<string, string>> = {
	FAILED_PAYMENTS: "Paused by Fireworks: a payment failed",
	CREDIT_DEPLETED: "Paused by Fireworks: out of prepaid credits",
	MONTHLY_SPEND_LIMIT_EXCEEDED: "Paused by Fireworks: monthly spend limit reached",
	BLOCKED_BY_ABUSE_RULE: "Blocked by Fireworks",
};

type FireworksAccount = {
	/** Resource name, `accounts/<id>`. */
	readonly name: string;
	readonly label: string | null;
	readonly suspended: string | null;
};

/** The one account an API key belongs to, or `null` when the answer names none, several, or an unsafe path. */
export function parseFireworksAccount(value: unknown): FireworksAccount | null {
	if (!isRecord(value) || !Array.isArray(value.accounts) || value.accounts.length !== 1) return null;
	const account: unknown = value.accounts[0];
	if (!isRecord(account) || typeof account.name !== "string") return null;
	// Goes into the next request's path.
	if (!/^accounts\/[A-Za-z0-9_-]+$/.test(account.name)) return null;
	const state = nonEmptyString(account.suspendState);
	return {
		name: account.name,
		label: nonEmptyString(account.email) ?? nonEmptyString(account.displayName),
		suspended: state === null || state === "UNSUSPENDED" ? null : (SUSPENDED[state] ?? "Paused by Fireworks"),
	};
}

/** The `monthly-spend-usd` quota as a window, or `null` for an unfamiliar answer (never an invented zero). */
export function parseFireworksSpend(value: unknown, suspended: string | null): QuotaWindow | null {
	if (!isRecord(value)) return null;
	const used = nonNegativeNumber(value.usage);
	// The limit is an int64, which Fireworks' JSON writes as a string.
	const limit = typeof value.value === "string" && /^\d+$/.test(value.value) ? Number(value.value) : null;
	if (used === null || limit === null || !Number.isSafeInteger(limit)) return null;
	const usedPercent = limit > 0 ? clampPercent((100 * used) / limit) : 100;
	return {
		id: "monthly_spend",
		label: "Monthly spend limit",
		usedPercent,
		remainingPercent: usedPercent === null ? null : clampPercent(100 - usedPercent),
		// Monthly, but Fireworks doesn't say in which time zone the month turns.
		resetsAt: null,
		durationMins: null,
		model: null,
		active: true,
		limitReached: suspended !== null || used >= limit,
		spend: { used, limit, remaining: Math.max(0, limit - used), currency: "USD" },
		...(suspended === null ? {} : { note: suspended }),
	};
}

function failure(res: Exclude<JsonGetOutcome, { kind: "ok" }>): AdapterFailure {
	if (res.kind === "error") return { kind: "error", error: res.error };
	const retryAt = parseRetryAfter(res.retryAfter, Date.now());
	if (res.status === 401) {
		return {
			kind: "error",
			error: { code: "unauthorized", message: "Fireworks rejected this key (HTTP 401). Sign in again." },
			needsSignIn: true,
		};
	}
	if (res.status === 403) {
		return {
			kind: "error",
			error: { code: "forbidden", message: "This Fireworks key may not read its account's quotas (HTTP 403)." },
			retryAt,
		};
	}
	if (res.status === 429) {
		return {
			kind: "error",
			error: { code: "rate_limited", message: "Fireworks rate-limited the usage check." },
			retryAt,
		};
	}
	return {
		kind: "error",
		error: { code: "http_error", message: `Fireworks usage returned HTTP ${res.status}.` },
		retryAt,
	};
}

export const fireworksAdapter: UsageAdapter = {
	id: "fireworks-key",
	supports: (providerType, method) => providerType === "fireworks" && method === "api_key",
	async fetch(ctx: AdapterFetchContext): Promise<AdapterResult> {
		const origin = resolveSafeOrigin("fireworks", OFFICIAL_ORIGIN, ALLOWED_HOSTS, ctx.auth.baseUrl, ctx.testOrigins);
		if (!origin.ok) return { kind: "error", error: { code: "custom_origin", message: origin.reason } };
		const get = (path: string) =>
			fetchJsonGet(
				`${origin.origin}/v1/${path}`,
				{ Authorization: `Bearer ${ctx.auth.apiKey}` },
				ctx.signal,
				ctx.fetchImpl,
			);

		const accounts = await get("accounts");
		if (accounts.kind !== "ok") return failure(accounts);
		const account = parseFireworksAccount(accounts.json);
		if (account === null) {
			return {
				kind: "error",
				error: { code: "invalid_response", message: "Could not tell which Fireworks account this key belongs to." },
			};
		}
		const quota = await get(`${account.name}/quotas/monthly-spend-usd`);
		if (quota.kind !== "ok") return failure(quota);
		const window = parseFireworksSpend(quota.json, account.suspended);
		if (window === null) {
			return {
				kind: "error",
				error: { code: "invalid_response", message: "Fireworks returned an unfamiliar spend limit schema." },
			};
		}
		return {
			kind: "ok",
			identity: { plan: null, accountLabel: account.label },
			windows: [window],
			extraUsage: null,
			resets: null,
			resetError: null,
		};
	},
};

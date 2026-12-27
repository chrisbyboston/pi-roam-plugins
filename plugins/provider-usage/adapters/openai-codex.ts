// OpenAI Codex (ChatGPT Plus / Pro / Team / Enterprise OAuth) usage adapter.
// Queries `GET https://chatgpt.com/backend-api/wham/usage` directly using the OAuth bearer token
// and `ChatGPT-Account-Id` decoded from the JWT's `https://api.openai.com/auth` claim.
// Parses primary/secondary windows, `additional_rate_limits`, `code_review_rate_limit`, `credits`,
// and `rate_limit_reset_credits` — with no `codex` binary subprocess required.

import type { ExtraUsage, QuotaError, QuotaWindow, ResetGrant, ResetSummary } from "../contract.ts";
import {
	type AdapterFetchContext,
	type AdapterResult,
	clampPercent,
	fetchJsonGet,
	nonEmptyString,
	nonNegativeNumber,
	type ProviderIdentity,
	parseRetryAfter,
	parseTimestampMs,
	resolveSafeOrigin,
	type UsageAdapter,
} from "./types.ts";

const OFFICIAL_ORIGIN = "https://chatgpt.com";
const ALLOWED_HOSTS = ["chatgpt.com", "chat.openai.com"];
const JWT_AUTH_CLAIM = "https://api.openai.com/auth";
const JWT_PROFILE_CLAIM = "https://api.openai.com/profile";
const USER_AGENT = "codex-cli/0.1.0 pi-roam-provider-usage/0.1.0";

/** Metadata decoded from an OpenAI Codex OAuth JWT access token (non-secret claims only). */
export type CodexJwtClaims = {
	readonly accountId: string | null;
	readonly email: string | null;
	readonly planType: string | null;
};

/** Decodes the JWT payload with base64url normalization; returns `null` fields on malformed input. */
export function decodeCodexJwt(token: string): CodexJwtClaims {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return { accountId: null, email: null, planType: null };
		const b64 = (parts[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
		const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, "=");
		const payload = JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as unknown;
		if (!isRecord(payload)) return { accountId: null, email: null, planType: null };
		const auth = isRecord(payload[JWT_AUTH_CLAIM]) ? payload[JWT_AUTH_CLAIM] : undefined;
		const profile = isRecord(payload[JWT_PROFILE_CLAIM]) ? payload[JWT_PROFILE_CLAIM] : undefined;
		return {
			accountId: nonEmptyString(auth?.["chatgpt_account_id"]),
			email: nonEmptyString(profile?.["email"]) ?? nonEmptyString(payload["email"]),
			planType: nonEmptyString(auth?.["chatgpt_plan_type"]),
		};
	} catch {
		return { accountId: null, email: null, planType: null };
	}
}

function formatPlan(raw: string | null): string | null {
	if (raw === null) return null;
	const lower = raw.toLowerCase();
	if (lower === "promax" || lower === "pro_max") return "ChatGPT Pro Max";
	if (lower === "pro") return "ChatGPT Pro";
	if (lower === "plus") return "ChatGPT Plus";
	if (lower === "team") return "ChatGPT Team";
	if (lower === "enterprise") return "ChatGPT Enterprise";
	if (lower === "edu") return "ChatGPT Edu";
	if (lower === "free") return "ChatGPT Free";
	return `ChatGPT ${raw.charAt(0).toUpperCase()}${raw.slice(1)}`;
}

function labelForDuration(durationMins: number | null, fallback: string, prefix?: string): string {
	let base = fallback;
	if (durationMins !== null) {
		if (durationMins >= 9500 && durationMins <= 10500) base = "Weekly (7d)";
		else if (durationMins >= 270 && durationMins <= 330) base = "Session (5h)";
		else if (durationMins % 1440 === 0) base = `${durationMins / 1440}d`;
		else if (durationMins % 60 === 0) base = `${durationMins / 60}h`;
		else base = `${durationMins}m`;
	}
	return prefix ? `${prefix} · ${base}` : base;
}

/** Parses one Codex window (`used_percent`, `limit_window_seconds`, `reset_at`, `reset_after_seconds`). */
function parseCodexWindow(
	id: string,
	raw: Record<string, unknown>,
	nowMs: number,
	fallbackLabel: string,
	prefix: string | undefined,
	model: string | null,
	parentLimitReached: boolean | null,
): QuotaWindow {
	const usedPercent = clampPercent(raw["used_percent"] ?? raw["usedPercent"]);
	const remainingPercent = usedPercent === null ? null : clampPercent(100 - usedPercent);

	const secondsRaw = raw["limit_window_seconds"] ?? raw["limitWindowSeconds"];
	const minsRaw = raw["window_duration_mins"] ?? raw["windowDurationMins"];
	let durationMins: number | null = null;
	if (typeof minsRaw === "number" && Number.isFinite(minsRaw) && minsRaw > 0) {
		durationMins = Math.round(minsRaw);
	} else if (typeof secondsRaw === "number" && Number.isFinite(secondsRaw) && secondsRaw > 0) {
		durationMins = Math.round(secondsRaw / 60);
	}

	let resetsAt = parseTimestampMs(raw["reset_at"] ?? raw["resets_at"] ?? raw["resetsAt"]);
	if (resetsAt === null) {
		const resetAfter = nonNegativeNumber(raw["reset_after_seconds"] ?? raw["resetAfterSeconds"]);
		if (resetAfter !== null && resetAfter > 0) {
			resetsAt = Math.round(nowMs + resetAfter * 1000) as typeof resetsAt;
		}
	}

	const limitReached =
		usedPercent !== null && usedPercent >= 100
			? true
			: parentLimitReached !== null && usedPercent !== null && usedPercent >= 99
				? parentLimitReached
				: null;

	return {
		id,
		label: labelForDuration(durationMins, fallbackLabel, prefix),
		usedPercent,
		remainingPercent,
		resetsAt,
		durationMins,
		model,
		active: null,
		limitReached,
	};
}

function pushRateLimitBlock(
	windows: QuotaWindow[],
	block: Record<string, unknown>,
	idPrefix: string,
	labelPrefix: string | undefined,
	model: string | null,
	nowMs: number,
): void {
	const limitReached =
		typeof block["limit_reached"] === "boolean"
			? block["limit_reached"]
			: typeof block["limitReached"] === "boolean"
				? block["limitReached"]
				: null;

	const primary = block["primary_window"] ?? block["primary"];
	if (isRecord(primary)) {
		windows.push(
			parseCodexWindow(`${idPrefix}:primary`, primary, nowMs, "Primary", labelPrefix, model, limitReached),
		);
	}
	const secondary = block["secondary_window"] ?? block["secondary"];
	if (isRecord(secondary)) {
		windows.push(
			parseCodexWindow(`${idPrefix}:secondary`, secondary, nowMs, "Secondary", labelPrefix, model, limitReached),
		);
	}
}

/** Parses `rate_limit_reset_credits` (both snake_case HTTP and camelCase app-server variants). */
export function parseCodexResets(value: unknown): {
	readonly resets: ResetSummary | null;
	readonly resetError: QuotaError | null;
} {
	if (!isRecord(value)) return { resets: null, resetError: null };
	const raw = value["rate_limit_reset_credits"] ?? value["rateLimitResetCredits"];
	if (raw === undefined || raw === null) return { resets: null, resetError: null };

	const invalid: QuotaError = {
		code: "invalid_resets",
		message: "OpenAI Codex returned an unfamiliar reset-credit schema.",
	};
	if (!isRecord(raw)) return { resets: null, resetError: invalid };

	const availableRaw = raw["available_count"] ?? raw["availableCount"];
	const creditsRaw = raw["credits"];
	const grants: ResetGrant[] = [];

	if (creditsRaw !== undefined && creditsRaw !== null) {
		if (!Array.isArray(creditsRaw)) return { resets: null, resetError: invalid };
		for (let i = 0; i < creditsRaw.length; i++) {
			const item = creditsRaw[i];
			if (!isRecord(item)) return { resets: null, resetError: invalid };
			const id = nonEmptyString(item["id"]) ?? `credit_${i}`;
			const status = nonEmptyString(item["status"]) ?? "unknown";
			const expiresAt = parseTimestampMs(item["expires_at"] ?? item["expiresAt"]);
			const usableNow = status === "available";
			grants.push({
				id,
				label: usableNow ? "Reset credit" : `Reset credit (${status})`,
				kind: "Codex",
				clears: ["codex"],
				count: usableNow ? 1 : 0,
				startsAt: null,
				expiresAt,
				usableNow,
				unavailableReason: usableNow ? null : status,
			});
		}
	}

	const availableCount =
		typeof availableRaw === "number" && Number.isInteger(availableRaw) && availableRaw >= 0
			? availableRaw
			: grants.reduce((sum, g) => sum + g.count, 0);

	if (availableRaw === undefined && creditsRaw === undefined) {
		return { resets: null, resetError: invalid };
	}

	return {
		resets: {
			eligible: availableCount > 0 ? true : null,
			ineligibleReason: null,
			cooldownUntil: null,
			availableCount,
			grants,
		},
		resetError: null,
	};
}

/** Parses `GET /backend-api/wham/usage` JSON into normalized windows, credits, resets and identity. */
export function parseCodexUsage(
	value: unknown,
	claims: CodexJwtClaims,
	nowMs: number = Date.now(),
):
	| {
			readonly ok: true;
			readonly identity: ProviderIdentity;
			readonly windows: QuotaWindow[];
			readonly extraUsage: ExtraUsage | null;
			readonly resets: ResetSummary | null;
			readonly resetError: QuotaError | null;
	  }
	| { readonly ok: false; readonly error: QuotaError } {
	if (!isRecord(value)) {
		return { ok: false, error: { code: "invalid_response", message: "OpenAI Codex usage must be a JSON object." } };
	}

	const recognized =
		"rate_limit" in value ||
		"rateLimits" in value ||
		"plan_type" in value ||
		"additional_rate_limits" in value ||
		"credits" in value;
	if (!recognized) {
		return { ok: false, error: { code: "invalid_response", message: "OpenAI Codex returned an unfamiliar usage schema." } };
	}

	const windows: QuotaWindow[] = [];
	const mainLimit = value["rate_limit"] ?? value["rateLimits"];
	if (isRecord(mainLimit)) {
		pushRateLimitBlock(windows, mainLimit, "codex", undefined, null, nowMs);
	}

	const codeReview = value["code_review_rate_limit"];
	if (isRecord(codeReview)) {
		pushRateLimitBlock(windows, codeReview, "code_review", "Code review", "code_review", nowMs);
	}

	const additional = value["additional_rate_limits"];
	if (Array.isArray(additional)) {
		for (let i = 0; i < additional.length; i++) {
			const entry = additional[i];
			if (!isRecord(entry)) continue;
			const limitName =
				nonEmptyString(entry["limit_name"]) ?? nonEmptyString(entry["metered_feature"]) ?? `additional_${i}`;
			const nested = entry["rate_limit"];
			if (isRecord(nested)) {
				pushRateLimitBlock(windows, nested, `additional:${limitName}`, limitName, limitName, nowMs);
			}
		}
	}

	// Sort shorter global windows first (5h before 7d), then model/feature-scoped windows.
	windows.sort((a, b) => {
		const aScoped = a.model === null ? 0 : 1;
		const bScoped = b.model === null ? 0 : 1;
		if (aScoped !== bScoped) return aScoped - bScoped;
		return (a.durationMins ?? Number.MAX_SAFE_INTEGER) - (b.durationMins ?? Number.MAX_SAFE_INTEGER);
	});

	let extraUsage: ExtraUsage | null = null;
	const credits = value["credits"];
	if (isRecord(credits)) {
		const hasCredits = typeof credits["has_credits"] === "boolean" ? credits["has_credits"] : null;
		const unlimited = typeof credits["unlimited"] === "boolean" ? credits["unlimited"] : null;
		const balanceRaw = credits["balance"];
		const balance =
			typeof balanceRaw === "number" && Number.isFinite(balanceRaw)
				? balanceRaw
				: typeof balanceRaw === "string" && balanceRaw.trim() !== "" && Number.isFinite(Number(balanceRaw))
					? Number(balanceRaw)
					: null;
		if (hasCredits || unlimited || balance !== null) {
			extraUsage = {
				enabled: hasCredits,
				unlimited,
				currency: "credits",
				used: null,
				limit: null,
				remaining: balance,
				usedPercent: null,
				note: null,
			};
		}
	}

	const { resets, resetError } = parseCodexResets(value);
	const planRaw = nonEmptyString(value["plan_type"]) ?? claims.planType;
	const email = nonEmptyString(value["email"]) ?? claims.email;

	return {
		ok: true,
		identity: { plan: formatPlan(planRaw), accountLabel: email },
		windows,
		extraUsage,
		resets,
		resetError,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mapHttpError(status: number, retryAfter: string | null, nowMs: number): AdapterResult {
	const retryAt = parseRetryAfter(retryAfter, nowMs);
	if (status === 401) {
		return {
			kind: "error",
			error: { code: "unauthorized", message: "OpenAI Codex rejected the OAuth token (HTTP 401). Sign in again." },
			needsSignIn: true,
		};
	}
	if (status === 403) {
		return {
			kind: "error",
			error: { code: "forbidden", message: "OpenAI Codex denied access to usage (HTTP 403)." },
			retryAt,
		};
	}
	if (status === 429) {
		return {
			kind: "error",
			error: { code: "rate_limited", message: "OpenAI Codex usage endpoint rate-limited this request." },
			retryAt,
		};
	}
	return {
		kind: "error",
		error: { code: "http_error", message: `OpenAI Codex usage returned HTTP ${status}.` },
		retryAt,
	};
}

export const openaiCodexAdapter: UsageAdapter = {
	id: "openai-codex-oauth",
	supports(providerType, method) {
		return providerType === "openai-codex" && method === "oauth";
	},
	unsupportedReason(providerType, method) {
		if (providerType === "openai" && method === "api_key") {
			return "OpenAI API keys are billed per token and do not expose subscription usage windows.";
		}
		return undefined;
	},
	async fetch(ctx: AdapterFetchContext): Promise<AdapterResult> {
		const originCheck = resolveSafeOrigin(
			"openai-codex",
			OFFICIAL_ORIGIN,
			ALLOWED_HOSTS,
			ctx.auth.baseUrl,
			ctx.testOrigins,
		);
		if (!originCheck.ok) {
			return { kind: "error", error: { code: "custom_origin", message: originCheck.reason } };
		}

		const claims = decodeCodexJwt(ctx.auth.apiKey);
		const headers: Record<string, string> = {
			Authorization: `Bearer ${ctx.auth.apiKey}`,
			"User-Agent": USER_AGENT,
		};
		if (claims.accountId !== null) {
			headers["ChatGPT-Account-Id"] = claims.accountId;
		}

		const res = await fetchJsonGet(
			`${originCheck.origin}/backend-api/wham/usage`,
			headers,
			ctx.signal,
			ctx.fetchImpl,
		);
		const nowMs = Date.now();
		if (res.kind === "error") return { kind: "error", error: res.error };
		if (res.kind === "http_error") return mapHttpError(res.status, res.retryAfter, nowMs);

		const parsed = parseCodexUsage(res.json, claims, nowMs);
		if (!parsed.ok) return { kind: "error", error: parsed.error };
		return {
			kind: "ok",
			identity: parsed.identity,
			windows: parsed.windows,
			extraUsage: parsed.extraUsage,
			resets: parsed.resets,
			resetError: parsed.resetError,
		};
	},
};

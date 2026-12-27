// Anthropic OAuth (Claude Pro / Max / Team) usage adapter.
// Queries `GET https://api.anthropic.com/api/oauth/usage?cedar_ember=1` (and caches `/api/oauth/profile`
// per token fingerprint). Supports both legacy flat buckets (`five_hour`, `seven_day`, scoped buckets)
// and structured `limits[]`, plus `extra_usage` and `cedar_ember` reset grants.

import { execFile } from "node:child_process";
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

const OFFICIAL_ORIGIN = "https://api.anthropic.com";
const ALLOWED_HOSTS = ["api.anthropic.com"];
const OAUTH_BETA_HEADER = "oauth-2025-04-20";
const BASE_USER_AGENT = "pi-roam-provider-usage/0.1.0";

let cachedUserAgent: Promise<string> | undefined;

/**
 * Resolves the User-Agent string once per server process.
 * Anthropic gates `cedar_ember` reset grant metadata on the Claude Code client surface; when the
 * `claude` CLI is installed locally we report its real version alongside our own identifier.
 */
function resolveUserAgent(): Promise<string> {
	cachedUserAgent ??= new Promise((resolve) => {
		execFile("claude", ["--version"], { timeout: 2500, maxBuffer: 16 * 1024 }, (err, stdout) => {
			if (err || typeof stdout !== "string") {
				resolve(BASE_USER_AGENT);
				return;
			}
			const first = stdout.trim().split(/\s+/)[0] ?? "";
			if (/^\d+\.\d+\.\d+$/.test(first)) {
				resolve(`claude-cli/${first} (external, cli) ${BASE_USER_AGENT}`);
				return;
			}
			resolve(BASE_USER_AGENT);
		});
	});
	return cachedUserAgent;
}

/** Parses `/api/oauth/profile` JSON into non-secret identity metadata (`plan`, `accountLabel`). */
export function parseAnthropicProfile(value: unknown): ProviderIdentity {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return { plan: null, accountLabel: null };
	}
	const obj = value as Record<string, unknown>;
	const account = isRecord(obj["account"]) ? obj["account"] : undefined;
	const org = isRecord(obj["organization"]) ? obj["organization"] : undefined;

	const email = nonEmptyString(account?.["email"]) ?? nonEmptyString(obj["email"]);
	const orgName = nonEmptyString(org?.["name"]);
	const accountLabel = email ?? orgName;

	const rawTier =
		nonEmptyString(org?.["rate_limit_tier"]) ??
		nonEmptyString(org?.["organization_type"]) ??
		nonEmptyString(obj["rate_limit_tier"]) ??
		nonEmptyString(obj["plan"]);
	const plan = rawTier === null ? null : formatAnthropicPlan(rawTier);

	return { plan, accountLabel };
}

function formatAnthropicPlan(raw: string): string {
	const lower = raw.toLowerCase();
	if (lower.includes("max_20x")) return "Claude Max 20x";
	if (lower.includes("max_5x")) return "Claude Max 5x";
	if (lower.includes("max")) return "Claude Max";
	if (lower.includes("pro")) return "Claude Pro";
	if (lower.includes("enterprise")) return "Claude Enterprise";
	if (lower.includes("team")) return "Claude Team";
	return raw.replace(/_/g, " ");
}

/** Parses one Anthropic window object (`utilization` or `percent`, `resets_at`, `is_active`). */
function parseWindow(
	id: string,
	label: string,
	data: Record<string, unknown>,
	durationMins: number | null,
	model: string | null,
): QuotaWindow {
	const rawUsed = data["percent"] !== undefined ? data["percent"] : data["utilization"];
	const usedPercent = clampPercent(rawUsed);
	const remainingPercent = usedPercent === null ? null : clampPercent(100 - usedPercent);
	const resetsAt = parseTimestampMs(data["resets_at"]);
	const active = typeof data["is_active"] === "boolean" ? data["is_active"] : null;
	const limitReached = usedPercent !== null ? usedPercent >= 100 : null;
	return {
		id,
		label,
		usedPercent,
		remainingPercent,
		resetsAt,
		durationMins,
		model,
		active,
		limitReached,
	};
}

/**
 * Parses `/api/oauth/usage` JSON into normalized `windows` and `extraUsage`.
 * Recognizes both legacy top-level buckets and structured `limits[]`. An all-null recognized
 * response is valid unknown usage, never fabricated zero usage.
 */
export function parseAnthropicUsage(
	value: unknown,
): { readonly ok: true; readonly windows: QuotaWindow[]; readonly extraUsage: ExtraUsage | null } | { readonly ok: false; readonly error: QuotaError } {
	if (!isRecord(value)) {
		return { ok: false, error: { code: "invalid_response", message: "Anthropic usage must be a JSON object." } };
	}

	const windows: QuotaWindow[] = [];
	for (const [key, entry] of Object.entries(value)) {
		if (!isRecord(entry) || key === "extra_usage" || key === "cedar_ember") continue;
		if (!("utilization" in entry) && !("resets_at" in entry) && !("percent" in entry)) continue;
		const [label, durationMins]: [string, number | null] =
			key === "five_hour"
				? ["Session (5h)", 300]
				: key === "seven_day"
					? ["Weekly (7d)", 10080]
					: [humanizeBucketKey(key), key.startsWith("seven_day") ? 10080 : null];
		windows.push(parseWindow(key, label, entry, durationMins, null));
	}

	const rawLimits = value["limits"];
	if (rawLimits !== undefined && rawLimits !== null) {
		if (!Array.isArray(rawLimits)) {
			return { ok: false, error: { code: "invalid_response", message: "Anthropic limits must be an array." } };
		}
		if (rawLimits.length > 0) {
			// Structured limits supersede legacy scoped buckets; keep global fallbacks until replaced.
			const kept = windows.filter((w) => w.id === "five_hour" || w.id === "seven_day");
			windows.length = 0;
			windows.push(...kept);
		}
		for (let i = 0; i < rawLimits.length; i++) {
			const entry = rawLimits[i];
			if (!isRecord(entry)) {
				return { ok: false, error: { code: "invalid_response", message: "Anthropic limit entry must be an object." } };
			}
			const scope = isRecord(entry["scope"]) ? entry["scope"] : undefined;
			const scopeModel = scope && isRecord(scope["model"]) ? scope["model"] : undefined;
			const model = nonEmptyString(scopeModel?.["id"]) ?? nonEmptyString(scopeModel?.["display_name"]);
			const display = nonEmptyString(scopeModel?.["display_name"]) ?? model;
			const kind = nonEmptyString(entry["kind"]) ?? `limit_${i}`;
			const group = typeof entry["group"] === "string" ? entry["group"] : "";
			const durationMins = group === "weekly" ? 10080 : group === "session" || group === "five_hour" ? 300 : null;
			const hasScope = scope !== undefined;
			const globalId =
				!hasScope && group === "weekly"
					? "seven_day"
					: !hasScope && (group === "session" || group === "five_hour")
						? "five_hour"
						: null;
			const id = globalId ?? `${kind}:${model ?? "all"}`;
			const label =
				display !== null
					? durationMins === 10080
						? `${display} (Weekly)`
						: durationMins === 300
							? `${display} (5h)`
							: display
					: globalId === "five_hour"
						? "Session (5h)"
						: globalId === "seven_day"
							? "Weekly (7d)"
							: kind.replace(/_/g, " ");
			if (globalId !== null) {
				const idx = windows.findIndex((w) => w.id === globalId);
				if (idx !== -1) windows.splice(idx, 1);
			}
			windows.push(parseWindow(id, label, entry, durationMins, model));
		}
	}

	const recognized = "limits" in value || "five_hour" in value || "seven_day" in value;
	if (windows.length === 0 && !recognized) {
		return { ok: false, error: { code: "invalid_response", message: "Anthropic returned an unfamiliar usage schema." } };
	}

	windows.sort((a, b) => windowRank(a.id) - windowRank(b.id) || a.id.localeCompare(b.id));

	const rawExtra = value["extra_usage"];
	let extraUsage: ExtraUsage | null = null;
	if (isRecord(rawExtra)) {
		const enabled = typeof rawExtra["is_enabled"] === "boolean" ? rawExtra["is_enabled"] : null;
		const limit = nonNegativeNumber(rawExtra["monthly_limit"]);
		const used = nonNegativeNumber(rawExtra["used_credits"]);
		const usedPercent = clampPercent(rawExtra["utilization"]);
		const remaining = limit !== null && used !== null ? Math.max(0, limit - used) : null;
		const currency = nonEmptyString(rawExtra["currency"]);
		extraUsage = {
			enabled,
			unlimited: null,
			currency,
			used,
			limit,
			remaining,
			usedPercent,
			note: null,
		};
	}

	return { ok: true, windows, extraUsage };
}

/**
 * Parses the optional `cedar_ember` reset-grants block from `/api/oauth/usage?cedar_ember=1`.
 * Returns `{ resets: null, resetError: null }` when absent (not an error for accounts without grants),
 * or `{ resets: null, resetError }` if the block is present with an unfamiliar schema.
 */
export function parseAnthropicResets(value: unknown): {
	readonly resets: ResetSummary | null;
	readonly resetError: QuotaError | null;
} {
	if (!isRecord(value)) return { resets: null, resetError: null };
	const block = value["cedar_ember"];
	if (block === undefined || block === null) return { resets: null, resetError: null };

	const invalid: QuotaError = {
		code: "invalid_resets",
		message: "Anthropic returned an unfamiliar reset-grant schema; reset availability is unknown.",
	};
	if (!isRecord(block) || !Array.isArray(block["grants"])) {
		return { resets: null, resetError: invalid };
	}

	const grants: ResetGrant[] = [];
	const seen = new Set<string>();
	for (const entry of block["grants"]) {
		if (!isRecord(entry)) return { resets: null, resetError: invalid };
		const id = nonEmptyString(entry["id"]);
		if (id === null || seen.has(id)) return { resets: null, resetError: invalid };
		seen.add(id);

		const rawCount = entry["resets_left"];
		if (typeof rawCount !== "number" || !Number.isInteger(rawCount) || rawCount < 0) {
			return { resets: null, resetError: invalid };
		}

		const rawClears = entry["clears"];
		if (!Array.isArray(rawClears) || !rawClears.every((item): item is string => typeof item === "string")) {
			return { resets: null, resetError: invalid };
		}
		const clears = [...new Set(rawClears)].sort();
		const kind = classifyAnthropicGrant(clears);
		const paused = typeof entry["paused"] === "boolean" ? entry["paused"] : null;
		const usable = typeof entry["usable_now"] === "boolean" ? entry["usable_now"] : null;
		const startsAt = entry["starts_at"] == null ? null : parseTimestampMs(entry["starts_at"]);
		const expiresAt = entry["ends_at"] == null ? null : parseTimestampMs(entry["ends_at"]);
		if (entry["starts_at"] != null && startsAt === null) return { resets: null, resetError: invalid };
		if (entry["ends_at"] != null && expiresAt === null) return { resets: null, resetError: invalid };

		grants.push({
			id,
			label: nonEmptyString(entry["label"]) ?? "Reset",
			kind,
			clears,
			count: rawCount,
			startsAt,
			expiresAt,
			usableNow: paused === true ? false : usable,
			unavailableReason: nonEmptyString(entry["unavailable_reason"]) ?? (paused === true ? "Paused" : null),
		});
	}

	const eligible = typeof block["eligible"] === "boolean" ? block["eligible"] : null;
	const ineligibleReason = nonEmptyString(block["ineligible_reason"]);
	const cooldownUntil = block["cooldown_until"] == null ? null : parseTimestampMs(block["cooldown_until"]);
	const availableCount = grants.reduce((sum, g) => sum + g.count, 0);

	return {
		resets: {
			eligible,
			ineligibleReason,
			cooldownUntil,
			availableCount,
			grants,
		},
		resetError: null,
	};
}

function classifyAnthropicGrant(clears: readonly string[]): string {
	if (clears.includes("seven_day")) {
		return clears.includes("five_hour") ? "Full" : "Weekly";
	}
	if (
		clears.includes("seven_day_overage_included") &&
		clears.every((s) => s === "five_hour" || s === "seven_day_overage_included")
	) {
		return "Fable";
	}
	if (clears.length === 1 && clears[0] === "five_hour") {
		return "Session";
	}
	return "Other";
}

function humanizeBucketKey(key: string): string {
	const cleaned = key.replace(/^seven_day_/, "Weekly · ").replace(/^five_hour_/, "Session · ").replace(/_/g, " ");
	return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function windowRank(id: string): number {
	if (id === "five_hour") return 0;
	if (id === "seven_day") return 1;
	return 2;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mapHttpError(status: number, retryAfter: string | null, nowMs: number): AdapterResult {
	const retryAt = parseRetryAfter(retryAfter, nowMs);
	if (status === 401) {
		return {
			kind: "error",
			error: { code: "unauthorized", message: "Anthropic rejected the OAuth token (HTTP 401). Sign in again." },
			needsSignIn: true,
		};
	}
	if (status === 403) {
		return {
			kind: "error",
			error: { code: "forbidden", message: "Anthropic denied access to usage (HTTP 403)." },
			retryAt,
		};
	}
	if (status === 429) {
		return {
			kind: "error",
			error: { code: "rate_limited", message: "Anthropic usage endpoint rate-limited this request." },
			retryAt,
		};
	}
	return {
		kind: "error",
		error: { code: "http_error", message: `Anthropic usage returned HTTP ${status}.` },
		retryAt,
	};
}

export const anthropicAdapter: UsageAdapter = {
	id: "anthropic-oauth",
	supports(providerType, method) {
		return providerType === "anthropic" && method === "oauth";
	},
	unsupportedReason(providerType, method) {
		if (providerType === "anthropic" && method === "api_key") {
			return "Anthropic API keys are billed per token and do not have subscription usage windows.";
		}
		return undefined;
	},
	async fetch(ctx: AdapterFetchContext): Promise<AdapterResult> {
		const originCheck = resolveSafeOrigin(
			"anthropic",
			OFFICIAL_ORIGIN,
			ALLOWED_HOSTS,
			ctx.auth.baseUrl,
			ctx.testOrigins,
		);
		if (!originCheck.ok) {
			return { kind: "error", error: { code: "custom_origin", message: originCheck.reason } };
		}

		const userAgent = await resolveUserAgent();
		const headers = {
			Authorization: `Bearer ${ctx.auth.apiKey}`,
			"anthropic-beta": OAUTH_BETA_HEADER,
			"User-Agent": userAgent,
		};

		const usageRes = await fetchJsonGet(
			`${originCheck.origin}/api/oauth/usage?cedar_ember=1`,
			headers,
			ctx.signal,
			ctx.fetchImpl,
		);
		const nowMs = Date.now();
		if (usageRes.kind === "error") return { kind: "error", error: usageRes.error };
		if (usageRes.kind === "http_error") return mapHttpError(usageRes.status, usageRes.retryAfter, nowMs);

		const parsed = parseAnthropicUsage(usageRes.json);
		if (!parsed.ok) return { kind: "error", error: parsed.error };
		const { resets, resetError } = parseAnthropicResets(usageRes.json);

		// Profile is best-effort and cached per token fingerprint: never fail usage if profile fails.
		let identity: ProviderIdentity = ctx.cachedIdentity ?? { plan: null, accountLabel: null };
		if (identity.plan === null && identity.accountLabel === null) {
			const profileRes = await fetchJsonGet(
				`${originCheck.origin}/api/oauth/profile`,
				headers,
				ctx.signal,
				ctx.fetchImpl,
			);
			if (profileRes.kind === "ok") {
				identity = parseAnthropicProfile(profileRes.json);
			}
		}

		return {
			kind: "ok",
			identity,
			windows: parsed.windows,
			extraUsage: parsed.extraUsage,
			resets,
			resetError,
		};
	},
};

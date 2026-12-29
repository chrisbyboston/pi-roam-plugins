// Unit & property-based tests for Anthropic, OpenAI Codex and OpenRouter usage adapters,
// JWT decoding, secret scrubbing, Retry-After parsing and loopback origin safety.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	anthropicAdapter,
	parseAnthropicProfile,
	parseAnthropicResets,
	parseAnthropicUsage,
} from "../adapters/anthropic.ts";
import { findAdapter, unsupportedReasonFor } from "../adapters/index.ts";
import { decodeCodexJwt, openaiCodexAdapter, parseCodexResets, parseCodexUsage } from "../adapters/openai-codex.ts";
import { openRouterAdapter, parseOpenRouterKey } from "../adapters/openrouter.ts";
import {
	isLoopbackOrigin,
	parseRetryAfter,
	parseTimestampMs,
	readTestOrigins,
	resolveSafeOrigin,
	scrubSecret,
} from "../adapters/types.ts";

function fakeJwt(payload: Record<string, unknown>): string {
	const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
	const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
	return `${header}.${body}.signature`;
}

function mockFetch(
	routes: Readonly<
		Record<string, { readonly status: number; readonly body: unknown; readonly headers?: Record<string, string> }>
	>,
): typeof fetch {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		assert.equal(init?.redirect, "error", "all upstream fetches must forbid redirects");
		const parsed = new URL(url);
		const key = `${parsed.pathname}${parsed.search}`;
		const match = routes[key] ?? routes[parsed.pathname];
		if (match === undefined) {
			return new Response("not found", { status: 404 });
		}
		return new Response(typeof match.body === "string" ? match.body : JSON.stringify(match.body), {
			status: match.status,
			headers: { "content-type": "application/json", ...(match.headers ?? {}) },
		});
	}) as typeof fetch;
}

test("adapter registry maps supported and unsupported (providerType, method) pairs honestly", () => {
	assert.equal(findAdapter("anthropic", "oauth")?.id, "anthropic-oauth");
	assert.equal(findAdapter("anthropic", "api_key"), undefined);
	assert.match(unsupportedReasonFor("anthropic", "api_key"), /API key/i);

	assert.equal(findAdapter("openai-codex", "oauth")?.id, "openai-codex-oauth");
	assert.equal(findAdapter("openai", "api_key"), undefined);
	assert.match(unsupportedReasonFor("openai", "api_key"), /API key/i);

	assert.equal(findAdapter("openrouter", "api_key")?.id, "openrouter-key");
	assert.equal(findAdapter("openrouter", "oauth")?.id, "openrouter-key");

	assert.equal(findAdapter("google", "api_key"), undefined);
	assert.match(unsupportedReasonFor("google", "api_key"), /Gemini/i);
	assert.match(unsupportedReasonFor("compatible", "api_key"), /custom endpoint/i);

	assert.equal(findAdapter("google-ai-ultra", "oauth")?.id, "google-ai-ultra-oauth");
	assert.equal(findAdapter("fireworks", "api_key")?.id, "fireworks-key");
	assert.match(unsupportedReasonFor("radius", "oauth"), /Radius/i);
});

test("anthropic parser: legacy flat buckets + extra_usage + cedar_ember grants", () => {
	const payload = {
		five_hour: { utilization: 34.5, resets_at: "2026-12-26T20:00:00Z", is_active: true },
		seven_day: { utilization: 62, resets_at: "2026-12-30T00:00:00Z" },
		seven_day_sonnet: { utilization: 18, resets_at: "2026-12-30T00:00:00Z" },
		extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1250, utilization: 25, currency: "USD" },
		cedar_ember: {
			eligible: true,
			cooldown_until: null,
			grants: [
				{
					id: "g-full",
					label: "Monthly reset",
					resets_left: 2,
					clears: ["five_hour", "seven_day"],
					starts_at: "2026-12-01T00:00:00Z",
					ends_at: "2027-01-01T00:00:00Z",
					usable_now: true,
					paused: false,
				},
				{
					id: "g-fable",
					label: "Launch grant",
					resets_left: 1,
					clears: ["five_hour", "seven_day_overage_included"],
					usable_now: true,
					paused: true,
				},
			],
		},
	};
	const usage = parseAnthropicUsage(payload);
	assert.equal(usage.ok, true);
	if (!usage.ok) return;
	assert.deepEqual(
		usage.windows.map((w) => [w.id, w.usedPercent, w.remainingPercent, w.durationMins]),
		[
			["five_hour", 34.5, 65.5, 300],
			["seven_day", 62, 38, 10080],
			["seven_day_sonnet", 18, 82, 10080],
		],
	);
	assert.equal(usage.extraUsage?.enabled, true);
	assert.equal(usage.extraUsage?.limit, 5000);
	assert.equal(usage.extraUsage?.used, 1250);
	assert.equal(usage.extraUsage?.remaining, 3750);

	const { resets, resetError } = parseAnthropicResets(payload);
	assert.equal(resetError, null);
	assert.equal(resets?.availableCount, 3);
	assert.equal(resets?.grants[0]?.kind, "Full");
	assert.equal(resets?.grants[0]?.usableNow, true);
	assert.equal(resets?.grants[1]?.kind, "Fable");
	assert.equal(resets?.grants[1]?.usableNow, false, "paused grant must not report usableNow=true");
});

test("anthropic parser: structured limits supersede legacy scoped buckets while preserving globals", () => {
	const payload = {
		five_hour: { utilization: 40, resets_at: "2026-12-26T20:00:00Z" },
		seven_day: { utilization: 55, resets_at: "2026-12-30T00:00:00Z" },
		seven_day_opus: { utilization: 99, resets_at: "2026-12-30T00:00:00Z" },
		limits: [
			{ group: "session", kind: "session", percent: 42, resets_at: "2026-12-26T20:00:00Z" },
			{
				group: "weekly",
				kind: "model_weekly",
				percent: 15,
				resets_at: "2026-12-30T00:00:00Z",
				scope: { model: { id: "claude-opus-4-6", display_name: "Opus 4.6" } },
			},
		],
	};
	const usage = parseAnthropicUsage(payload);
	assert.equal(usage.ok, true);
	if (!usage.ok) return;
	assert.deepEqual(
		usage.windows.map((w) => [w.id, w.label, w.usedPercent, w.model]),
		[
			["five_hour", "Session (5h)", 42, null],
			["seven_day", "Weekly (7d)", 55, null],
			["model_weekly:claude-opus-4-6", "Opus 4.6 (Weekly)", 15, "claude-opus-4-6"],
		],
	);
});

test("anthropic parser: recognized all-null response is valid unknown usage, never fabricated zero", () => {
	const usage = parseAnthropicUsage({ five_hour: null, seven_day: null });
	assert.equal(usage.ok, true);
	if (!usage.ok) return;
	assert.deepEqual(usage.windows, []);

	const unknown = parseAnthropicUsage({ foo: "bar" });
	assert.equal(unknown.ok, false);
});

test("anthropic parser: malformed cedar_ember is isolated into resetError without discarding windows", () => {
	const payload = {
		five_hour: { utilization: 10, resets_at: "2026-12-26T20:00:00Z" },
		cedar_ember: { grants: [{ id: "dup", resets_left: -1, clears: ["five_hour"] }] },
	};
	const usage = parseAnthropicUsage(payload);
	assert.equal(usage.ok, true);
	const { resets, resetError } = parseAnthropicResets(payload);
	assert.equal(resets, null);
	assert.equal(resetError?.code, "invalid_resets");
});

test("anthropic profile parser formats tiers and picks email over org name", () => {
	assert.deepEqual(
		parseAnthropicProfile({
			account: { email: "chris@example.com" },
			organization: { name: "Acme", rate_limit_tier: "default_claude_max_20x" },
		}),
		{ plan: "Claude Max 20x", accountLabel: "chris@example.com" },
	);
});

test("anthropic adapter: fetches usage + profile, handles 429 Retry-After and refuses custom baseUrl", async () => {
	const ok = await anthropicAdapter.fetch({
		providerType: "anthropic",
		method: "oauth",
		auth: { apiKey: "sk-ant-oat01-secret-token" },
		signal: new AbortController().signal,
		testOrigins: { anthropic: "http://127.0.0.1:41001" },
		fetchImpl: mockFetch({
			"/api/oauth/usage?cedar_ember=1": {
				status: 200,
				body: { five_hour: { utilization: 20, resets_at: "2026-12-26T20:00:00Z" } },
			},
			"/api/oauth/profile": {
				status: 200,
				body: { account: { email: "user@test.dev" }, organization: { rate_limit_tier: "claude_pro" } },
			},
		}),
	});
	assert.equal(ok.kind, "ok");
	if (ok.kind === "ok") {
		assert.equal(ok.identity.plan, "Claude Pro");
		assert.equal(ok.identity.accountLabel, "user@test.dev");
		assert.equal(ok.windows[0]?.remainingPercent, 80);
	}

	const limited = await anthropicAdapter.fetch({
		providerType: "anthropic",
		method: "oauth",
		auth: { apiKey: "sk-ant-oat01-secret-token" },
		signal: new AbortController().signal,
		testOrigins: { anthropic: "http://127.0.0.1:41001" },
		fetchImpl: mockFetch({
			"/api/oauth/usage?cedar_ember=1": {
				status: 429,
				body: { error: "sk-ant-oat01-secret-token leaked" },
				headers: { "retry-after": "120" },
			},
		}),
	});
	assert.equal(limited.kind, "error");
	if (limited.kind === "error") {
		assert.equal(limited.error.code, "rate_limited");
		assert.ok(!limited.error.message.includes("secret-token"));
		assert.ok(limited.retryAt !== undefined && limited.retryAt > Date.now());
	}

	const customBase = await anthropicAdapter.fetch({
		providerType: "anthropic",
		method: "oauth",
		auth: { apiKey: "sk-ant-oat01-secret", baseUrl: "https://evil-proxy.example.com" },
		signal: new AbortController().signal,
		fetchImpl: mockFetch({}),
	});
	assert.equal(customBase.kind, "error");
	if (customBase.kind === "error") assert.equal(customBase.error.code, "custom_origin");
});

test("openai-codex JWT decoding handles base64url claims and malformed tokens safely", () => {
	const token = fakeJwt({
		"https://api.openai.com/auth": {
			chatgpt_account_id: "acct_12345-abc_def",
			chatgpt_plan_type: "pro",
		},
		"https://api.openai.com/profile": {
			email: "chris@example.com",
		},
	});
	assert.deepEqual(decodeCodexJwt(token), {
		accountId: "acct_12345-abc_def",
		email: "chris@example.com",
		planType: "pro",
	});
	assert.deepEqual(decodeCodexJwt("not.a.valid.jwt"), { accountId: null, email: null, planType: null });
	assert.deepEqual(decodeCodexJwt("!!!.!!!.!!!"), { accountId: null, email: null, planType: null });
});

test("openai-codex parser: primary/secondary windows, additional limits, credits and reset credits", () => {
	const now = Date.UTC(2026, 11, 26, 12, 0, 0);
	const payload = {
		plan_type: "pro",
		email: "dev@example.com",
		rate_limit: {
			allowed: true,
			limit_reached: false,
			primary_window: { used_percent: 25, limit_window_seconds: 18000, reset_at: 1798290000 },
			secondary_window: { used_percent: 78, limit_window_seconds: 604800, reset_after_seconds: 86400 },
		},
		code_review_rate_limit: {
			primary_window: { used_percent: 10, limit_window_seconds: 604800, reset_at: 1798350000 },
		},
		additional_rate_limits: [
			{
				limit_name: "GPT-5.3-Codex-Spark",
				metered_feature: "codex_bengalfox",
				rate_limit: {
					primary_window: { used_percent: 5, limit_window_seconds: 18000, reset_at: 1798290000 },
				},
			},
		],
		credits: { has_credits: true, unlimited: false, balance: "42.5" },
		rate_limit_reset_credits: {
			available_count: 2,
			credits: [
				{ id: "rc-1", status: "available", expires_at: 1798700000 },
				{ id: "rc-2", status: "available", expires_at: 1799000000 },
				{ id: "rc-3", status: "consumed", expires_at: 1798000000 },
			],
		},
	};
	const parsed = parseCodexUsage(payload, { accountId: "acct_1", email: null, planType: null }, now);
	assert.equal(parsed.ok, true);
	if (!parsed.ok) return;
	assert.equal(parsed.identity.plan, "ChatGPT Pro");
	assert.equal(parsed.identity.accountLabel, "dev@example.com");
	assert.deepEqual(
		parsed.windows.map((w) => [w.id, w.label, w.remainingPercent, w.durationMins]),
		[
			["codex:primary", "Session (5h)", 75, 300],
			["codex:secondary", "Weekly (7d)", 22, 10080],
			["additional:GPT-5.3-Codex-Spark:primary", "GPT-5.3-Codex-Spark · Session (5h)", 95, 300],
			["code_review:primary", "Code review · Weekly (7d)", 90, 10080],
		],
	);
	assert.equal(parsed.windows[1]?.resetsAt, now + 86400 * 1000);
	assert.equal(parsed.extraUsage?.remaining, 42.5);
	assert.equal(parsed.resets?.availableCount, 2);
	assert.equal(parsed.resets?.grants.filter((g) => g.usableNow).length, 2);

	// Also accepts camelCase app-server shape for reset credits.
	const camel = parseCodexResets({
		rateLimitResetCredits: { availableCount: 1, credits: [{ id: "c1", status: "available", expiresAt: 1798700000 }] },
	});
	assert.equal(camel.resetError, null);
	assert.equal(camel.resets?.availableCount, 1);
});

test("openai-codex adapter sends ChatGPT-Account-Id header from JWT", async () => {
	const token = fakeJwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_xyz" } });
	let seenAccountId: string | null = null;
	const res = await openaiCodexAdapter.fetch({
		providerType: "openai-codex",
		method: "oauth",
		auth: { apiKey: token },
		signal: new AbortController().signal,
		testOrigins: { "openai-codex": "http://127.0.0.1:41002" },
		fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
			seenAccountId = new Headers(init?.headers).get("chatgpt-account-id");
			return new Response(
				JSON.stringify({
					plan_type: "plus",
					rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18000 } },
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}) as typeof fetch,
	});
	assert.equal(seenAccountId, "acct_xyz");
	assert.equal(res.kind, "ok");
	if (res.kind === "ok") {
		assert.equal(res.identity.plan, "ChatGPT Plus");
		assert.equal(res.windows[0]?.remainingPercent, 60);
	}
});

test("openrouter parser handles capped keys and unlimited keys cleanly", () => {
	const capped = parseOpenRouterKey({
		data: {
			label: "sk-or-v1-prod",
			limit: 50,
			limit_remaining: 12.5,
			limit_reset: "monthly",
			usage: 37.5,
			usage_daily: 1.25,
			usage_weekly: 9.5,
			usage_monthly: 37.5,
			is_free_tier: false,
		},
	});
	assert.equal(capped.ok, true);
	if (capped.ok) {
		assert.equal(capped.identity.plan, "Paid credits");
		assert.equal(capped.windows.length, 1);
		assert.equal(capped.windows[0]?.remainingPercent, 25);
		assert.equal(capped.windows[0]?.usedPercent, 75);
		assert.match(capped.extraUsage?.note ?? "", /Today \$1\.25/);
	}

	const unlimited = parseOpenRouterKey({
		data: {
			label: "sk-or-v1-open",
			limit: null,
			limit_remaining: null,
			usage: 4.2,
			usage_daily: 0.5,
			is_free_tier: false,
		},
	});
	assert.equal(unlimited.ok, true);
	if (unlimited.ok) {
		assert.equal(unlimited.windows.length, 0, "unlimited key must not fabricate a fake % window");
		assert.equal(unlimited.extraUsage?.unlimited, true);
	}

	assert.equal(openRouterAdapter.supports("openrouter", "api_key"), true);
});

test("security helpers: loopback-only test origins, Retry-After, timestamp units and secret scrubbing", () => {
	assert.equal(isLoopbackOrigin("http://127.0.0.1:9999"), true);
	assert.equal(isLoopbackOrigin("http://localhost:8080"), true);
	assert.equal(isLoopbackOrigin("http://[::1]:8080"), true);
	assert.equal(isLoopbackOrigin("https://evil.example.com"), false);
	assert.equal(isLoopbackOrigin("file:///etc/passwd"), false);

	const overrides = readTestOrigins({
		PI_ROAM_PROVIDER_USAGE_TEST_ORIGINS: JSON.stringify({
			anthropic: "http://127.0.0.1:4555/",
			"openai-codex": "https://evil.example.com",
		}),
	});
	assert.deepEqual(overrides, { anthropic: "http://127.0.0.1:4555" });

	const safe = resolveSafeOrigin(
		"anthropic",
		"https://api.anthropic.com",
		["api.anthropic.com"],
		"https://proxy.acme.internal",
		{},
	);
	assert.equal(safe.ok, false);

	const now = 1_700_000_000_000;
	assert.equal(parseRetryAfter("90", now), now + 90_000);
	assert.equal(parseTimestampMs(1_700_000_000), 1_700_000_000_000);
	assert.equal(parseTimestampMs(1_700_000_000_000), 1_700_000_000_000);
	assert.equal(parseTimestampMs(0), null);
	assert.equal(scrubSecret("failed with token-abc123 here", "token-abc123"), "failed with [redacted] here");
});

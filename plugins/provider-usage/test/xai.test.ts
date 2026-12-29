import assert from "node:assert/strict";
import { test } from "node:test";
import { findAdapter } from "../adapters/index.ts";
import { parseXaiUsage, xaiAdapter } from "../adapters/xai.ts";
import { formatExtraUsage } from "../format.ts";

const end = "2027-01-05T03:00:00Z";
const config = {
	creditUsagePercent: 42.5,
	currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end },
	onDemandCap: { val: 5000 },
	onDemandUsed: { val: 300 },
	prepaidBalance: { val: 1250 },
};

test("xAI: current period, prepaid dollars and additional spend are distinct", () => {
	const parsed = parseXaiUsage({ config });
	assert.equal(parsed.kind, "ok");
	assert.equal(parsed.windows[0]?.remainingPercent, 57.5);
	assert.equal(parsed.windows[0]?.durationMins, 10080);
	assert.equal(parsed.windows[0]?.resetsAt, Date.parse(end));
	assert.equal(parsed.extraUsage?.remaining, 12.5);
	assert.match(formatExtraUsage(parsed.extraUsage!), /\$3.00 used.*\$50.00 cap/);
	const empty = parseXaiUsage({ config: { creditUsagePercent: 0, billingPeriodEnd: end, prepaidBalance: {} } });
	assert.equal(empty.kind, "ok");
	assert.equal(empty.windows[0]?.remainingPercent, 100);
	assert.equal(empty.extraUsage?.remaining, 0);
	assert.equal(formatExtraUsage(empty.extraUsage!), "$0.00 prepaid balance");
	for (const input of [
		null,
		{},
		{ config: {} },
		{ config: { history: [config] } },
		{ config: { ...config, creditUsagePercent: "50" } },
	])
		assert.equal(parseXaiUsage(input).kind, "error");
});

test("xAI: only OAuth on the official origin; honor backoff without echoing bodies", async () => {
	assert.equal(findAdapter("xai", "oauth"), xaiAdapter);
	assert.equal(findAdapter("xai", "api_key"), undefined);
	let calls = 0;
	const read = (status: number, baseUrl?: string) =>
		xaiAdapter.fetch({
			providerType: "xai",
			method: "oauth",
			signal: new AbortController().signal,
			auth: { apiKey: "sensitive", baseUrl },
			fetchImpl: (async (url: string, init: RequestInit) => {
				calls++;
				assert.equal(url, "https://cli-chat-proxy.grok.com/v1/billing?format=credits");
				assert.equal(new Headers(init.headers).get("Authorization"), "Bearer sensitive");
				assert.equal(init.redirect, "error");
				return Response.json(status === 200 ? { config } : "sensitive", {
					status,
					headers: { "retry-after": "100" },
				});
			}) as unknown as typeof fetch,
		});
	assert.equal((await read(200, "https://api.x.ai.invalid/v1")).kind, "error");
	assert.equal(calls, 0);
	assert.equal((await read(200, "https://api.x.ai/v1")).kind, "ok");
	const limited = await read(429);
	assert.equal(limited.kind, "error");
	assert.equal(limited.error.code, "rate_limited");
	assert.ok(limited.retryAt);
	const unauthorized = await read(401);
	assert.equal(unauthorized.kind, "error");
	assert.ok(unauthorized.needsSignIn);
	assert.doesNotMatch(JSON.stringify([limited, unauthorized]), /sensitive/);
});

test("xAI: zero-usage unified period omits the percent; don't guess on incomplete or contradictory replies", () => {
	const fresh = {
		currentPeriod: { ...config.currentPeriod, start: "2026-12-29T03:00:00Z" },
		isUnifiedBillingUser: true,
		prepaidBalance: { val: 0 },
		additionalUsageLimit: { state: "STATE_NONE", spent: { val: 0 } },
	};
	const parsed = parseXaiUsage({ config: fresh });
	assert.equal(parsed.kind, "ok");
	assert.equal(parsed.windows[0]?.remainingPercent, 100);
	for (const patch of [
		{ creditUsagePercent: null },
		{ currentPeriod: {} },
		{ prepaidBalance: null },
		{ productUsage: [{ usagePercent: 90 }] },
		{ used: { val: 200 } },
	])
		assert.equal(parseXaiUsage({ config: { ...fresh, ...patch } }).kind, "error");
});

// Deterministic state-machine tests for UsageCache: TTL freshness, single-flight deduplication,
// exponential backoff, Retry-After respect, stale-sample retention and credential rotation.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { EpochMs, KindName, ThingId } from "@earendil-works/pi-roam/v1";
import type { AdapterResult } from "../adapters/types.ts";
import {
	BASE_ERROR_BACKOFF_MS,
	FRESH_TTL_MS,
	fingerprintToken,
	MANUAL_COOLDOWN_MS,
	type ProviderDescriptor,
	UsageCache,
} from "../cache.ts";

const DESC: ProviderDescriptor = {
	provider: "01900000-0000-7000-8000-000000000001" as ThingId,
	kind: "pi.providers.anthropic" as KindName,
	name: "Anthropic",
	providerType: "anthropic",
	providerName: "Anthropic",
	method: "oauth",
};

function okResult(remaining: number, plan = "Claude Max"): AdapterResult {
	return {
		kind: "ok",
		identity: { plan, accountLabel: "chris@example.com" },
		windows: [
			{
				id: "five_hour",
				label: "Session (5h)",
				usedPercent: 100 - remaining,
				remainingPercent: remaining,
				resetsAt: null,
				durationMins: 300,
				model: null,
				active: true,
				limitReached: remaining <= 0,
			},
		],
		extraUsage: null,
		resets: null,
		resetError: null,
	};
}

test("cache: serves fresh TTL hits and coalesces concurrent single-flight requests", async () => {
	let now = 1_700_000_000_000;
	const cache = new UsageCache({ now: () => now });
	let calls = 0;

	const run = async () => {
		calls++;
		await new Promise((r) => setTimeout(r, 15));
		return { tokenFingerprint: fingerprintToken("tok-1"), result: okResult(80) };
	};

	const [a, b, c] = await Promise.all([
		cache.getOrFetch(DESC, {}, run),
		cache.getOrFetch(DESC, {}, run),
		cache.getOrFetch(DESC, {}, run),
	]);
	assert.equal(calls, 1, "concurrent callers must coalesce into one upstream call");
	assert.equal(a.status, "ok");
	assert.equal(b.windows[0]?.remainingPercent, 80);
	assert.equal(c.windows[0]?.remainingPercent, 80);

	// Within TTL: serves cached without hitting upstream.
	now += FRESH_TTL_MS - 1000;
	const hit = await cache.getOrFetch(DESC, {}, run);
	assert.equal(calls, 1);
	assert.equal(hit.cached, true);
	assert.equal(hit.status, "ok");

	// Past TTL: fetches fresh sample.
	now += 2000;
	const fresh = await cache.getOrFetch(DESC, {}, async () => {
		calls++;
		return { tokenFingerprint: fingerprintToken("tok-1"), result: okResult(65) };
	});
	assert.equal(calls, 2);
	assert.equal(fresh.cached, false);
	assert.equal(fresh.windows[0]?.remainingPercent, 65);
});

test("cache: retains last good sample as stale on transient error and backs off exponentially", async () => {
	let now = 1_700_000_000_000;
	const cache = new UsageCache({ now: () => now });
	let calls = 0;

	await cache.getOrFetch(DESC, {}, async () => {
		calls++;
		return { tokenFingerprint: fingerprintToken("tok-1"), result: okResult(70) };
	});

	// Expire TTL and fail once -> stale, retains 70% window, retryAt = now + 60s.
	now += FRESH_TTL_MS + 1000;
	const failed1 = await cache.getOrFetch(DESC, {}, async () => {
		calls++;
		return {
			tokenFingerprint: fingerprintToken("tok-1"),
			result: { kind: "error", error: { code: "network", message: "timed out" } },
		};
	});
	assert.equal(calls, 2);
	assert.equal(failed1.status, "stale");
	assert.equal(failed1.windows[0]?.remainingPercent, 70, "last good sample must survive transient failure");
	assert.equal(failed1.retryAt, now + BASE_ERROR_BACKOFF_MS);

	// Automatic call during backoff does not hit upstream.
	now += 10_000;
	const held = await cache.getOrFetch(DESC, {}, async () => {
		calls++;
		return { tokenFingerprint: fingerprintToken("tok-1"), result: okResult(50) };
	});
	assert.equal(calls, 2);
	assert.equal(held.cached, true);

	// Second failure after backoff expires doubles backoff (120s).
	now += BASE_ERROR_BACKOFF_MS;
	const failed2 = await cache.getOrFetch(DESC, {}, async () => {
		calls++;
		return {
			tokenFingerprint: fingerprintToken("tok-1"),
			result: { kind: "error", error: { code: "network", message: "still down" } },
		};
	});
	assert.equal(calls, 3);
	assert.equal(failed2.retryAt, now + BASE_ERROR_BACKOFF_MS * 2);
});

test("cache: manual force respects 429 Retry-After and short anti-spam cooldown", async () => {
	let now = 1_700_000_000_000;
	const cache = new UsageCache({ now: () => now });
	let calls = 0;

	await cache.getOrFetch(DESC, {}, async () => {
		calls++;
		return { tokenFingerprint: fingerprintToken("tok-1"), result: okResult(90) };
	});

	// Rapid forced click within cooldown does not hammer upstream.
	now += MANUAL_COOLDOWN_MS - 1000;
	await cache.getOrFetch(DESC, { force: true }, async () => {
		calls++;
		return { tokenFingerprint: fingerprintToken("tok-1"), result: okResult(85) };
	});
	assert.equal(calls, 1);

	// After cooldown, forced refresh hits upstream; if 429 with Retry-After arrives, force obeys Retry-After.
	now += 2000;
	const retryAt = (now + 120_000) as EpochMs;
	const limited = await cache.getOrFetch(DESC, { force: true }, async () => {
		calls++;
		return {
			tokenFingerprint: fingerprintToken("tok-1"),
			result: { kind: "error", error: { code: "rate_limited", message: "429" }, retryAt },
		};
	});
	assert.equal(calls, 2);
	assert.equal(limited.status, "stale");
	assert.equal(limited.retryAt, retryAt);

	// Even forced refresh during 429 Retry-After stays cached.
	now += 30_000;
	await cache.getOrFetch(DESC, { force: true }, async () => {
		calls++;
		return { tokenFingerprint: fingerprintToken("tok-1"), result: okResult(80) };
	});
	assert.equal(calls, 2, "must not bypass active 429 Retry-After window");
});

test("cache: credential rotation invalidates prior account identity and stale sample", async () => {
	let now = 1_700_000_000_000;
	const cache = new UsageCache({ now: () => now });
	const fp1 = fingerprintToken("account-one-token");
	const fp2 = fingerprintToken("account-two-token");

	await cache.getOrFetch(DESC, {}, async () => ({
		tokenFingerprint: fp1,
		result: okResult(15, "Claude Max"),
	}));
	assert.equal(cache.cachedIdentity(DESC.provider, fp1)?.plan, "Claude Max");
	assert.equal(cache.cachedIdentity(DESC.provider, fp2), undefined, "different token must not inherit prior identity");

	// Re-signed in with account 2, then fetch fails -> must not display account 1's 15% sample.
	now += FRESH_TTL_MS + 1000;
	const rotatedFail = await cache.getOrFetch(DESC, {}, async () => ({
		tokenFingerprint: fp2,
		result: { kind: "error", error: { code: "network", message: "boom" } },
	}));
	assert.equal(rotatedFail.status, "error");
	assert.deepEqual(rotatedFail.windows, []);
});

test("cache: a changed local account binding cannot reuse the previous sample", async () => {
	const cache = new UsageCache();
	await cache.getOrFetch(DESC, { scope: "first" }, async () => ({ tokenFingerprint: "same", result: okResult(62) }));
	const next = await cache.getOrFetch(DESC, { scope: "second" }, async () => ({
		tokenFingerprint: "same",
		result: { kind: "error", error: { code: "unavailable", message: "No reading" } },
	}));
	assert.equal(next.status, "error");
	assert.deepEqual(next.windows, []);
});

test("cache: a post-turn observation supersedes backoff and an older in-flight read", async () => {
	const now = 1_700_000_000_000;
	const cache = new UsageCache({ now: () => now });
	const success = okResult(97);
	assert.equal(success.kind, "ok");
	if (success.kind !== "ok") return;
	cache.record(DESC, "muse-subscription", success);
	assert.equal(cache.peek(DESC)?.windows[0]?.remainingPercent, 97);
	assert.equal(cache.peek(DESC)?.retryAt, null);
	const finish = Promise.withResolvers<{ tokenFingerprint: string; result: AdapterResult }>();
	const flight = cache.getOrFetch(DESC, { force: true, scope: "muse-subscription" }, () => finish.promise);
	await Promise.resolve();
	cache.record(DESC, "muse-subscription", success);
	assert.equal((await flight).windows[0]?.remainingPercent, 97, "existing waiters must be released by the report");
	const released = await cache.getOrFetch(DESC, { scope: "muse-subscription" }, async () => {
		throw new Error("fresh report must be served without joining the superseded poll");
	});
	assert.equal(released.windows[0]?.remainingPercent, 97);
	finish.resolve({ tokenFingerprint: "muse-subscription", result: okResult(1) });
	assert.equal((await flight).windows[0]?.remainingPercent, 97, "the older poll must not overwrite the report");
	assert.equal(cache.peek(DESC)?.windows[0]?.remainingPercent, 97);
});

test("cache: invalidation settles an obsolete fetch as a per-provider error, not a rejected collection", async () => {
	const cache = new UsageCache();
	const finish = Promise.withResolvers<{ tokenFingerprint: string; result: AdapterResult }>();
	const flight = cache.getOrFetch(DESC, {}, () => finish.promise);
	await Promise.resolve();
	cache.delete(DESC.provider);
	finish.resolve({ tokenFingerprint: "tok-1", result: okResult(90) });
	const result = await flight;
	assert.equal(result.status, "error");
	assert.equal(result.error?.code, "invalidated");
});

test("cache: a new binding invalidates, rather than answers, the old binding’s waiters", async () => {
	const cache = new UsageCache();
	const success = okResult(97);
	assert.equal(success.kind, "ok");
	if (success.kind !== "ok") return;
	const finish = Promise.withResolvers<{ tokenFingerprint: string; result: AdapterResult }>();
	const flight = cache.getOrFetch(DESC, { scope: "account-a" }, () => finish.promise);
	await Promise.resolve();
	cache.record(DESC, "account-b", success);
	const result = await flight;
	assert.equal(result.status, "error");
	assert.equal(result.error?.code, "invalidated");
	finish.resolve({ tokenFingerprint: "account-a", result: okResult(1) });
});

test("cache: forced refresh joins its in-flight request before applying cooldown", async () => {
	const cache = new UsageCache();
	let calls = 0;
	const finish = Promise.withResolvers<{ tokenFingerprint: string; result: AdapterResult }>();
	const run = () => {
		calls++;
		return finish.promise;
	};
	const first = cache.getOrFetch(DESC, { force: true }, run);
	const second = cache.getOrFetch(DESC, { force: true }, run);
	await Promise.resolve();
	const success = okResult(97);
	assert.equal(success.kind, "ok");
	if (success.kind !== "ok") return;
	cache.record(DESC, undefined, success);
	assert.equal((await first).windows[0]?.remainingPercent, 97);
	assert.equal((await second).windows[0]?.remainingPercent, 97);
	assert.equal(calls, 1);
	finish.resolve({ tokenFingerprint: "", result: okResult(1) });
});

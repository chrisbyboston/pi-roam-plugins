import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { KindName, ThingId } from "@earendil-works/pi-roam/v1";
import { GOOGLE_TTL_MS, googleAdapterFor, parseGoogleUsage } from "../adapters/google.ts";
import { UsageCache } from "../cache.ts";
import { summarizeForChip } from "../format.ts";

const now = Date.parse("2026-12-27T00:00Z");
const reset = Date.parse("2027-01-01T08:00Z");
const data = { balanceCents: 6350, autoReload: false, monthly: { spentCents: 8700, capCents: 10000, resetsAt: reset } };

test("Google: account balance, project headroom and reset are distinct", () => {
	const result = parseGoogleUsage(data, now);
	assert.equal(result.kind, "ok");
	assert.equal(result.extraUsage?.remaining, 63.5);
	assert.equal(result.extraUsage?.usedPercent, null);
	assert.equal(result.extraUsage?.note, "Auto-reload off");
	assert.equal(result.windows[0]?.remainingPercent, 13);
	assert.equal(result.windows[0]?.resetsAt, reset);
	assert.deepEqual(result.windows[0]?.spend, { used: 87, limit: 100, remaining: 13, currency: "USD" });
	const over = parseGoogleUsage({ balanceCents: -32, monthly: { ...data.monthly, spentCents: 11023, resetsAt: "?" } });
	assert.equal(over.kind, "ok");
	assert.equal(over.extraUsage?.remaining, -0.32);
	assert.equal(over.windows[0]?.remainingPercent, 0);
	assert.equal(over.windows[0]?.resetsAt, null);
	assert.equal(over.windows[0]?.limitReached, true);
});

test("Google: never fabricate missing balance, cap or auto-reload", () => {
	for (const balanceCents of [undefined, null, "0", 1.5, Infinity]) {
		assert.equal(parseGoogleUsage({ ...data, balanceCents }).kind, "error");
	}
	const partial = parseGoogleUsage({ balanceCents: 0, monthly: { ...data.monthly, capCents: 0 } });
	assert.equal(partial.kind, "ok");
	assert.equal(partial.extraUsage?.remaining, 0);
	assert.equal(partial.extraUsage?.note, "Project cap unavailable");
	assert.deepEqual(partial.windows, []);
});

test("Google: explicitly bound thing only, no key transfer, no CUA diagnostics", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "google-usage-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const path = join(dir, "provider-usage-google.json");
	const input = { email: "test@example.org", billing: "AAAAAA-123456-ABCDEF", project: "test-project" };
	const cfg = { ...input, provider: "p", space: "direct:127.0.0.1:43174" };
	await writeFile(path, JSON.stringify(cfg));
	assert.equal(await googleAdapterFor(dir, "other"), undefined);
	let captured: unknown;
	const adapter = await googleAdapterFor(dir, "p", async (payload) => {
		captured = JSON.parse(payload);
		throw new Error("sensitive diagnostics");
	});
	assert.ok(adapter);
	const result = await adapter.fetch({
		providerType: "google",
		method: "api_key",
		signal: new AbortController().signal,
		auth: { apiKey: "private-key" },
	});
	assert.deepEqual(captured, input);
	assert.equal(result.kind, "error");
	assert.doesNotMatch(JSON.stringify(result), /sensitive|private-key|example.org/);
	await writeFile(path, JSON.stringify({ ...cfg, space: "local:pi-provider-usage" }));
	assert.equal(await googleAdapterFor(dir, "p"), undefined);
});

test("Google: 30-minute single-flight refresh, stale retained but not counted on chip", async () => {
	let clock = now;
	const cache = new UsageCache({ now: () => clock });
	const desc = {
		provider: "p" as ThingId,
		kind: "pi.providers.google" as KindName,
		name: "Google",
		providerName: "Google",
		providerType: "google",
		method: "api_key" as const,
	};
	let calls = 0;
	const read = () =>
		cache.getOrFetch(desc, {}, async () => ({
			tokenFingerprint: "bound",
			result: parseGoogleUsage(++calls === 1 ? data : null, clock),
		}));
	await Promise.all([read(), read()]);
	clock += GOOGLE_TTL_MS - 1;
	assert.equal((await read()).status, "ok");
	assert.equal(calls, 1);
	clock++;
	const stale = await read();
	assert.equal(calls, 2);
	assert.equal(stale.status, "stale");
	assert.equal(stale.extraUsage?.remaining, 63.5);
	assert.equal(stale.fetchedAt, now);
	assert.equal(summarizeForChip([stale], { provider: desc.provider, model: "gemini" }).tightestRemaining, null);
});

test("Google: prompt for CUA sign-in, not Pi credentials or an invented zero", () => {
	const result = parseGoogleUsage({ status: "sign_in" }, now);
	assert.equal(result.kind, "error");
	assert.equal(result.error.code, "studio_sign_in");
	assert.match(result.error.message, /personal-provider-usage CUA/);
	assert.equal(result.retryAt, now + 300_000);
});

test("Google: a locked Palm desktop requests keyring unlock, not a Google reset", () => {
	const result = parseGoogleUsage({ status: "keyring" }, now);
	assert.equal(result.kind, "error");
	assert.equal(result.error.code, "studio_keyring");
	assert.match(result.error.message, /personal-provider-usage/);
});

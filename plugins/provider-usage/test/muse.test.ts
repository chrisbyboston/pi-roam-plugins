import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { KindName, ThingId } from "@earendil-works/pi-roam/v1";
import { cliBinding } from "../adapters/cli.ts";
import { adapterFor } from "../adapters/index.ts";
import { parseMuseUsage } from "../adapters/muse.ts";
import { FRESH_TTL_MS, UsageCache } from "../cache.ts";
import { onMuseReport, readMuseReport, recordMuseReport } from "../muse-report.ts";

const reset = 1793961242000;
const sample = {
	schemaVersion: 1,
	allowance: {
		tier: "Muse Code Everyday Usage",
		window: { usedPercent: 9, resetsAtMs: reset },
		weekly: { usedPercent: 3, resetsAtMs: 1794182400000 },
		asOfMs: 1793948472512,
		source: "mint",
	},
	reason: null,
	hint: "private",
};
test("Muse: account allowance only, typed windows, millisecond resets, no raw hints", () => {
	const r = parseMuseUsage(sample);
	assert.equal(r.kind, "ok");
	assert.equal(r.identity.plan, sample.allowance.tier);
	assert.deepEqual(
		r.windows.map((w) => [w.application, w.remainingPercent, w.durationMins, w.resetsAt]),
		[
			["Muse Code", 91, 300, reset],
			["Muse Code", 97, 10080, 1794182400000],
		],
	);
	assert.doesNotMatch(JSON.stringify(r), /private/);
	const over = parseMuseUsage({
		...sample,
		allowance: { window: { usedPercent: 106, windowDurationMins: 120 }, weekly: { usedPercent: 0 } },
	});
	assert.equal(over.kind, "ok");
	assert.equal(over.windows[0]?.limitReached, true);
	assert.equal(over.windows[0]?.remainingPercent, 0);
	assert.equal(over.windows[0]?.durationMins, 120);
	assert.equal(over.windows[1]?.remainingPercent, 100);
	assert.equal(over.windows[1]?.resetsAt, null);
	for (const value of [
		null,
		{},
		{ ...sample, schemaVersion: 2 },
		{ ...sample, reason: "api_key" },
		{ ...sample, reason: "no_allowance" },
		{ ...sample, allowance: { window: { usedPercent: "0" } } },
	])
		assert.equal(parseMuseUsage(value).kind, "error");
});

test("Muse: only the explicitly bound Meta OAuth thing; no Pi credentials, API fallback, prompts or raw errors", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "test-muse-"));
	const path = process.env.PATH;
	const key = process.env.META_API_KEY;
	t.after(async () => {
		process.env.PATH = path;
		if (key === undefined) delete process.env.META_API_KEY;
		else process.env.META_API_KEY = key;
		await rm(dir, { recursive: true, force: true });
	});
	const cli = join(dir, "muse");
	const binding = join(dir, "provider-usage-muse.json");
	const get = () => adapterFor(dir, "one", "meta", "oauth");
	assert.equal(await get(), undefined);
	await writeFile(binding, JSON.stringify({ provider: "one" }));
	assert.equal(await adapterFor(dir, "other", "meta", "oauth"), undefined);
	assert.equal(await adapterFor(dir, "one", "meta", "api_key"), undefined);
	const reader = await get();
	assert.ok(reader && "readLocal" in reader);
	process.env.PATH = dir;
	process.env.META_API_KEY = "private";
	const read = () => reader.readLocal(new AbortController().signal);
	const stub = `#!/bin/sh
[ -z "$META_API_KEY" ] && [ "$MUSE_LOGIN" = 0 ] || exit 1
if [ "$*" = "--help" ]; then echo '  usage    Show subscription allowance'; exit 0; fi
[ "$*" = "usage --json" ] || exit 1
`;
	await writeFile(cli, `${stub}echo '${JSON.stringify(sample)}'\n`, { mode: 0o700 });
	assert.equal((await read()).kind, "ok");
	await writeFile(cli, `${stub}echo 'muse usage: not logged in private' >&2; exit 1`);
	const out = await read();
	assert.equal(out.kind, "error");
	assert.equal(out.needsSignIn, true);
	assert.doesNotMatch(JSON.stringify(out), /private/);
	await writeFile(
		cli,
		`#!/bin/sh\nif [ "$*" = "--help" ]; then echo '  help   Show help'; exit 0; fi\necho '${JSON.stringify(sample)}'`,
	);
	assert.equal((await read()).kind, "error");
});

test("Muse: an empty new window replaces stale readings without backoff; the next observation restores them", async () => {
	let now = reset - 1000;
	const cache = new UsageCache({ now: () => now });
	const desc = {
		provider: "test" as ThingId,
		kind: "pi.providers.meta" as KindName,
		name: "Meta",
		providerType: "meta",
		providerName: "Meta",
		method: "oauth" as const,
	};
	const read = (value: unknown) =>
		cache.getOrFetch(desc, {}, async () => ({ tokenFingerprint: "muse", result: parseMuseUsage(value) }));
	assert.equal((await read(sample)).windows.length, 2);
	now += FRESH_TTL_MS;
	const empty = await read({ schemaVersion: 1, reason: "server_sent_no_usage", allowance: null, hint: "private" });
	assert.equal(empty.status, "ok");
	assert.deepEqual(empty.windows, []);
	assert.equal(empty.error, null);
	assert.equal(empty.retryAt, null);
	assert.match(empty.reason ?? "", /first use/);
	assert.doesNotMatch(JSON.stringify(empty), /private/);
	now += FRESH_TTL_MS;
	const after = await read({ ...sample, allowance: { window: { usedPercent: 12, resetsAtMs: now + 18000000 } } });
	assert.equal(after.windows[0]?.remainingPercent, 88);
	assert.equal(after.reason, null);
	assert.equal(parseMuseUsage({ schemaVersion: 1, reason: "unknown", allowance: null }).kind, "error");
});

test("Muse: only the exact provider, machine and binding generation may report", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "test-muse-report-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const cache = new UsageCache();
	const desc = {
		provider: "one" as ThingId,
		kind: "pi.providers.meta" as KindName,
		name: "Meta",
		providerType: "meta",
		providerName: "Meta",
		method: "oauth" as const,
	};
	const file = join(dir, "provider-usage-muse.json");
	assert.equal(
		await recordMuseReport(
			cache,
			dir,
			{ provider: "one", machine: "local", generation: "missing" },
			Date.now(),
			sample,
		),
		false,
	);
	await writeFile(file, JSON.stringify({ provider: "one", machine: "local" }));
	const binding = await cliBinding("muse", dir);
	assert.ok(binding?.machine === "local");
	const bound = { provider: binding.provider, machine: binding.machine, generation: binding.generation };
	assert.equal(await recordMuseReport(cache, dir, bound, Date.now() + 1000, sample), true);
	assert.equal(cache.peek(desc)?.windows[0]?.remainingPercent, 91);
	assert.equal(await recordMuseReport(cache, dir, { ...bound, generation: "old" }, Date.now() + 1000, sample), false);
	assert.equal(await recordMuseReport(cache, dir, { ...bound, provider: "other" }, Date.now() + 1000, sample), false);
	assert.equal(cache.peek(desc)?.windows[0]?.remainingPercent, 91);
});

test("Muse: unique reports ingest in observation order, notify once and never roll back", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "test-muse-order-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	await writeFile(join(dir, "provider-usage-muse.json"), JSON.stringify({ provider: "one", machine: "local" }));
	const binding = await cliBinding("muse", dir);
	assert.ok(binding);
	const cache = new UsageCache();
	const base = { provider: "one", machine: "local", bindingGeneration: binding.generation };
	const older = {
		...base,
		recordedAt: Date.now(),
		observedAt: 1000,
		usage: { ...sample, allowance: { ...sample.allowance, asOfMs: 1000, window: { usedPercent: 99 } } },
	};
	const newer = {
		...base,
		recordedAt: Date.now() + 1000,
		observedAt: 2000,
		usage: { ...sample, allowance: { ...sample.allowance, asOfMs: 2000 } },
	};
	await writeFile(join(dir, "provider-usage-muse-report.0000000000002000.new.json"), JSON.stringify(newer));
	await writeFile(join(dir, "provider-usage-muse-report.0000000000001000.old.json"), JSON.stringify(older));
	let notifications = 0;
	const off = onMuseReport(dir, () => {
		notifications++;
	});
	t.after(off);
	assert.equal(await readMuseReport(cache, dir), true);
	assert.equal(notifications, 2);
	const desc = {
		provider: "one" as ThingId,
		kind: "pi.providers.meta" as KindName,
		name: "Meta",
		providerType: "meta",
		providerName: "Meta",
		method: "oauth" as const,
	};
	assert.equal(cache.peek(desc)?.windows[0]?.remainingPercent, 91);
	await writeFile(
		join(dir, "provider-usage-muse-report.0000000000000500.stale.json"),
		JSON.stringify({ ...base, recordedAt: Date.now(), observedAt: 500, usage: older.usage }),
	);
	assert.equal(await readMuseReport(cache, dir), false);
	assert.equal(cache.peek(desc)?.windows[0]?.remainingPercent, 91);
});

test("Muse: an older poll cannot roll back a newer reported observation", async () => {
	let now = Date.now();
	const cache = new UsageCache({ now: () => now });
	const desc = {
		provider: "one" as ThingId,
		kind: "pi.providers.meta" as KindName,
		name: "Meta",
		providerType: "meta",
		providerName: "Meta",
		method: "oauth" as const,
	};
	const current = parseMuseUsage({ ...sample, allowance: { ...sample.allowance, asOfMs: 2000 } });
	assert.equal(current.kind, "ok");
	if (current.kind !== "ok") return;
	assert.equal(cache.record(desc, "muse", current), true);
	now += 20_000;
	const older = parseMuseUsage({
		...sample,
		allowance: { ...sample.allowance, asOfMs: 1000, window: { usedPercent: 99 } },
	});
	const result = await cache.getOrFetch(desc, { force: true, scope: "muse" }, async () => ({
		tokenFingerprint: "muse",
		result: older,
	}));
	assert.equal(result.windows[0]?.remainingPercent, 91);
});

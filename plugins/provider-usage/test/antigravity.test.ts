import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { KindName, ThingId } from "@earendil-works/pi-roam/v1";
import { antigravityReader, parseAntigravityUsage } from "../adapters/antigravity.ts";
import { findAdapter } from "../adapters/index.ts";
import { UsageCache } from "../cache.ts";
import { summarizeForChip } from "../format.ts";
import { readLinkedUsage } from "../linked.ts";

const reset = "2027-01-03T22:14:01Z";
const weekly = { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.814, reset_time: reset };
const reply = (buckets: unknown[]) => ({
	status: "SUCCESS",
	response: "private",
	command: { name: "usage", data: { groups: [{ description: "private", buckets }] } },
});
const example = reply([weekly, { id: "gemini-5h", window: "5h", remaining_fraction: 0 }]);
example.command.data.groups.push({
	description: "private",
	buckets: [
		{ id: "3p-5h", window: "5h", remaining_fraction: 1 },
		{ id: "3p-weekly", window: "weekly", remaining_fraction: 0.25 },
	],
});

test("Antigravity: distinct pools, real zero, unknown reset and no raw CLI output", () => {
	const parsed = parseAntigravityUsage(example);
	assert.equal(parsed.kind, "ok");
	assert.deepEqual(
		parsed.windows.map((w) => [w.label, w.remainingPercent, w.durationMins, w.resetsAt, w.limitReached]),
		[
			["Gemini · Weekly", weekly.remaining_fraction * 100, 10080, Date.parse(reset), false],
			["Gemini · 5 hours", 0, 300, null, true],
			["Claude & GPT · 5 hours", 100, 300, null, false],
			["Claude & GPT · Weekly", 25, 10080, null, false],
		],
	);
	assert.doesNotMatch(JSON.stringify(parsed), /private/);
	for (const value of [
		null,
		{},
		reply([]),
		{ ...example, status: "FAILED" },
		reply([weekly, weekly]),
		...[undefined, null, -1, NaN, 1.1, "0"].map((remaining_fraction) => reply([{ ...weekly, remaining_fraction }])),
	])
		assert.equal(parseAntigravityUsage(value).kind, "error");
});

test("Antigravity: only the bound Ultra provider runs the CLI; stale data is isolated and unbinding clears it", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "test-agy-"));
	const path = process.env.PATH;
	t.after(async () => {
		process.env.PATH = path;
		await rm(dir, { recursive: true, force: true });
	});
	const cli = join(dir, "agy");
	const binding = join(dir, "provider-usage-agy.json");
	await writeFile(cli, `#!/bin/sh\n[ "$*" = "usage --json" ] || exit 1\necho '${JSON.stringify(example)}'\n`, {
		mode: 0o700,
	});
	process.env.PATH = dir;
	const desc = {
		provider: "one" as ThingId,
		kind: "pi.providers.google-ai-ultra" as KindName,
		providerType: "google-ai-ultra",
		providerName: "Ultra",
		name: "Ultra",
		method: "oauth" as const,
	};
	assert.equal(findAdapter(desc.providerType, desc.method)?.linked, antigravityReader);
	assert.equal(findAdapter("google", "api_key")?.linked, undefined);
	const cache = new UsageCache({ manualCooldownMs: 0 });
	const read = (force = false) =>
		readLinkedUsage(antigravityReader, desc, cache, dir, new AbortController().signal, force);
	assert.equal(await read(), undefined);
	await writeFile(binding, JSON.stringify({ provider: "other" }));
	assert.equal(await read(), undefined);
	await writeFile(binding, JSON.stringify({ provider: desc.provider }));
	const linkedUsage = await read();
	assert.equal(linkedUsage?.status, "ok");
	assert.equal(linkedUsage.windows.length, 4);
	// Even a zero in agy can't change Pi's headroom, for the overview or a chat.
	const quota = {
		...desc,
		status: "ok" as const,
		error: null,
		reason: null,
		plan: null,
		accountLabel: null,
		windows: [{ ...linkedUsage.windows[0]!, id: "monthly", remainingPercent: 72 }],
		extraUsage: null,
		resets: null,
		resetError: null,
		linkedUsage,
		cached: false,
		fetchedAt: null,
		retryAt: null,
	};
	assert.equal(summarizeForChip([quota]).tightestRemaining, 72);
	assert.equal(summarizeForChip([quota], { provider: desc.provider, model: "gemini" }).tightestRemaining, 72);
	await writeFile(cli, "#!/bin/sh\necho private >&2\nexit 1\n");
	assert.equal((await read())?.status, "ok");
	const stale = await read(true);
	assert.equal(stale?.status, "stale");
	assert.equal(stale.windows.length, 4);
	assert.doesNotMatch(JSON.stringify(stale), /private/);
	await rm(binding);
	assert.equal(await read(), undefined);
	assert.equal(cache.peek(desc), undefined);
});

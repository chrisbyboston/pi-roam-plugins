import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseRefuselessUsage, refuselessReaderFor } from "../adapters/refuseless.ts";

test("Refuseless: only the exact configured provider on the dedicated desktop; no credentials or raw diagnostics", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "refuseless-usage-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const path = join(dir, "provider-usage-refuseless.json");
	const cfg = { provider: "one", space: "direct:127.0.0.1:43174", email: "me@example.org" };
	for (const patch of [{ provider: "other" }, { space: "remote:foo" }, { email: "" }]) {
		await writeFile(path, JSON.stringify({ ...cfg, ...patch }));
		assert.equal(await refuselessReaderFor(dir, "one"), undefined);
	}
	await writeFile(path, JSON.stringify(cfg));
	let sent: unknown;
	const reader = await refuselessReaderFor(dir, "one", async (input) => {
		sent = JSON.parse(input);
		throw new Error("private details");
	});
	assert.ok(reader);
	const result = await reader.readLocal(new AbortController().signal);
	assert.deepEqual(sent, { site: "refuseless", email: cfg.email });
	assert.equal(result.kind, "error");
	assert.doesNotMatch(JSON.stringify(result), /private details|me@example/);
	await writeFile(path, JSON.stringify({ ...cfg, email: "other@example.org" }));
	assert.notEqual(reader.cacheScope, (await refuselessReaderFor(dir, "one"))?.cacheScope);
});

test("Refuseless: report a real zero, not an unknown balance or percentage", () => {
	const ok = parseRefuselessUsage({ balanceCents: 0, monthCents: 101 });
	assert.equal(ok.kind, "ok");
	assert.equal(ok.extraUsage?.remaining, 0);
	assert.equal(ok.extraUsage?.usedPercent, null);
	assert.deepEqual(ok.windows, []);
	for (const value of [{}, { balanceCents: "0" }, { balanceCents: 0.5 }, { status: "keyring" }])
		assert.equal(parseRefuselessUsage(value).kind, "error");
	const login = parseRefuselessUsage({ status: "sign_in" });
	assert.equal(login.kind, "error");
	assert.match(login.error.message, /Sign in to Refuseless/);
});

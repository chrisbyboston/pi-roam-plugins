import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { museReportingBinding, reportMuseUsage } from "../muse-report.ts";

test("Muse report: exact binding generation and unique owner-only observations", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "muse-report-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const worker = join(root, "workers", "session");
	await mkdir(worker, { recursive: true });
	assert.equal(await museReportingBinding(worker, "machine-one"), undefined);
	const bindingFile = join(root, "provider-usage-muse.json");
	await writeFile(bindingFile, JSON.stringify({ provider: "provider-one", machine: "machine-one" }));
	const binding = await museReportingBinding(worker, "machine-one");
	assert.ok(binding);
	assert.equal(await museReportingBinding(worker, "machine-two"), undefined);
	await reportMuseUsage(worker, binding, { schemaVersion: 1, allowance: { asOfMs: 123, window: { usedPercent: 0 } } });
	const names = (await readdir(root)).filter(
		(name) => name.startsWith("provider-usage-muse-report.") && name.endsWith(".json"),
	);
	assert.equal(names.length, 1);
	const file = join(root, names[0]!);
	const report = JSON.parse(await readFile(file, "utf8"));
	assert.equal(report.provider, "provider-one");
	assert.equal(report.machine, "machine-one");
	assert.equal(report.bindingGeneration, binding.generation);
	assert.equal(report.observedAt, 123);
	assert.equal(typeof report.recordedAt, "number");
	assert.equal((await stat(file)).mode & 0o777, 0o600);
	await writeFile(bindingFile, JSON.stringify({ provider: "provider-two", machine: "machine-one" }));
	await reportMuseUsage(worker, binding, { schemaVersion: 1, allowance: { window: { usedPercent: 90 } } });
	assert.equal(
		(await readdir(root)).filter((name) => name.startsWith("provider-usage-muse-report.") && name.endsWith(".json"))
			.length,
		1,
		"a rebind cannot relabel or add an old observation",
	);
	await reportMuseUsage(join(root, "elsewhere"), binding, {});
	await assert.rejects(stat(join(root, "elsewhere", "provider-usage-muse-report.json")));
});

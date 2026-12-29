import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { KindName, ThingId } from "@earendil-works/pi-roam/v1";
import { cliBinding } from "./adapters/cli.ts";
import { parseMuseUsage } from "./adapters/muse.ts";
import type { UsageCache } from "./cache.ts";

type ReportBinding = { provider: string; machine: string; generation: string };

/** Accept only a fresh report for the exact local account-binding generation. */
export async function recordMuseReport(
	cache: UsageCache,
	dataDir: string,
	expected: ReportBinding,
	recordedAt: number,
	usage: unknown,
	now = Date.now(),
): Promise<boolean> {
	const binding = await cliBinding("muse", dataDir);
	if (
		!binding ||
		binding.machine !== expected.machine ||
		binding.provider !== expected.provider ||
		binding.generation !== expected.generation ||
		!Number.isSafeInteger(recordedAt) ||
		recordedAt < now - 5 * 60_000 ||
		recordedAt > now + 30_000
	)
		return false;
	const result = parseMuseUsage(usage);
	if (result.kind !== "ok") return false;
	return cache.record(
		{
			provider: binding.provider as ThingId,
			kind: "pi.providers.meta" as KindName,
			name: "Meta",
			providerType: "meta",
			providerName: "Meta",
			method: "oauth",
		},
		`muse-subscription:${binding.generation}`,
		result,
	);
}

const loadedAt = Date.now();
const latest = new Map<string, number>();
const queues = new Map<string, Promise<boolean>>();
const listeners = new Map<string, Set<() => void>>();

export function onMuseReport(dataDir: string, listener: () => void): () => void {
	const current = listeners.get(dataDir) ?? new Set();
	current.add(listener);
	listeners.set(dataDir, current);
	return () => {
		current.delete(listener);
		if (!current.size) listeners.delete(dataDir);
	};
}

async function ingestOne(cache: UsageCache, dataDir: string, name: string): Promise<boolean> {
	const file = join(dataDir, name);
	try {
		if ((await stat(file)).size > 65536) return false;
		const report: unknown = JSON.parse(await readFile(file, "utf8"));
		if (
			typeof report !== "object" ||
			report === null ||
			!("provider" in report) ||
			typeof report.provider !== "string" ||
			!("machine" in report) ||
			typeof report.machine !== "string" ||
			!("bindingGeneration" in report) ||
			typeof report.bindingGeneration !== "string" ||
			!("recordedAt" in report) ||
			typeof report.recordedAt !== "number" ||
			!("observedAt" in report) ||
			typeof report.observedAt !== "number" ||
			!("usage" in report)
		)
			return false;
		if (report.recordedAt < loadedAt) return false;
		const generationKey = `${dataDir}\0${report.provider}\0${report.machine}\0${report.bindingGeneration}`;
		if (report.observedAt <= (latest.get(generationKey) ?? -Infinity)) return false;
		if (
			!(await recordMuseReport(
				cache,
				dataDir,
				{ provider: report.provider, machine: report.machine, generation: report.bindingGeneration },
				report.recordedAt,
				report.usage,
			))
		)
			return false;
		latest.set(generationKey, report.observedAt);
		for (const notify of listeners.get(dataDir) ?? []) notify();
		return true;
	} catch {
		return false;
	} finally {
		// Reports are one-shot observations. Invalid or superseded files must not
		// accumulate or become fresh again after a restart/rebind.
		await rm(file, { force: true }).catch(() => {});
	}
}

async function ingest(cache: UsageCache, dataDir: string): Promise<boolean> {
	let accepted = false;
	try {
		const names = (await readdir(dataDir))
			.filter(
				(name) =>
					name === "provider-usage-muse-report.json" ||
					(name.startsWith("provider-usage-muse-report.") && name.endsWith(".json")),
			)
			.sort();
		for (const name of names) if (await ingestOne(cache, dataDir, name)) accepted = true;
	} catch {
		/* The optional handoff does not exist. */
	}
	return accepted;
}

/** One ordered ingestion path across watchers, manual reads and all open viewers. */
export function readMuseReport(cache: UsageCache, dataDir: string): Promise<boolean> {
	const next = (queues.get(dataDir) ?? Promise.resolve(false)).then(() => ingest(cache, dataDir));
	queues.set(dataDir, next);
	return next;
}

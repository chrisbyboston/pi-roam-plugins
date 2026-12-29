// Optional local handoff: Provider Usage reads these owner-only observation files.
// No cross-plugin import, credential, answer text or ACP diagnostic is involved.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export type MuseReportBinding = { provider: string; machine: string; generation: string };

async function binding(workerDir: string): Promise<MuseReportBinding | undefined> {
	if (basename(dirname(workerDir)) !== "workers") return undefined;
	const handle = await open(join(dirname(dirname(workerDir)), "provider-usage-muse.json"), "r");
	try {
		const raw = await handle.readFile("utf8");
		const metadata = await handle.stat();
		const value: unknown = JSON.parse(raw);
		if (
			typeof value !== "object" ||
			value === null ||
			!("provider" in value) ||
			typeof value.provider !== "string" ||
			!("machine" in value) ||
			typeof value.machine !== "string"
		)
			return undefined;
		return {
			provider: value.provider,
			machine: value.machine,
			generation: `${metadata.mtimeMs}:${createHash("sha256").update(raw).digest("hex").slice(0, 32)}`,
		};
	} finally {
		await handle.close();
	}
}

export async function museReportingBinding(workerDir: string, machine: string): Promise<MuseReportBinding | undefined> {
	try {
		const current = await binding(workerDir);
		return current?.machine === machine ? current : undefined;
	} catch {
		return undefined;
	}
}

export async function reportMuseUsage(
	workerDir: string,
	expected: MuseReportBinding,
	usage: Record<string, unknown>,
): Promise<void> {
	try {
		const current = await binding(workerDir);
		if (!current || JSON.stringify(current) !== JSON.stringify(expected)) return;
		const dataDir = dirname(dirname(workerDir));
		const recordedAt = Date.now();
		const allowance = typeof usage.allowance === "object" && usage.allowance !== null ? usage.allowance : undefined;
		const observedAt =
			allowance && "asOfMs" in allowance && typeof allowance.asOfMs === "number" ? allowance.asOfMs : recordedAt;
		// Unique observations cannot overwrite one another, even if an older writer finishes last.
		const file = join(
			dataDir,
			`provider-usage-muse-report.${String(observedAt).padStart(16, "0")}.${randomUUID()}.json`,
		);
		const temporary = `${file}.tmp`;
		try {
			await mkdir(dataDir, { recursive: true, mode: 0o700 });
			await writeFile(
				temporary,
				JSON.stringify({
					provider: current.provider,
					machine: current.machine,
					bindingGeneration: current.generation,
					recordedAt,
					observedAt,
					usage,
				}),
				{ mode: 0o600 },
			);
			await rename(temporary, file);
		} finally {
			await rm(temporary, { force: true });
		}
	} catch {
		// Provider Usage may be absent or private state unwritable. Reporting is
		// best effort and never changes the completed ACP result.
	}
}

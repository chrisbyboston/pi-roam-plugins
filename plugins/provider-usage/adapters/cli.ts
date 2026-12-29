// A local subscription CLI has its own login. No Pi credential, API key or project
// directory is passed to it. Only owners can link the CLI to a specific provider.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isRecord } from "./types.ts";

const run = promisify(execFile);
type Cli = "agy" | "muse";
export async function cliBinding(
	cli: Cli,
	dataDir: string,
): Promise<{ provider: string; machine?: string; generation: string } | undefined> {
	try {
		const handle = await open(join(dataDir, `provider-usage-${cli}.json`), "r");
		try {
			const raw = await handle.readFile("utf8");
			const metadata = await handle.stat();
			const binding: unknown = JSON.parse(raw);
			if (
				!isRecord(binding) ||
				typeof binding.provider !== "string" ||
				(binding.machine !== undefined && typeof binding.machine !== "string")
			)
				return undefined;
			const generation = `${metadata.mtimeMs}:${createHash("sha256").update(raw).digest("hex").slice(0, 32)}`;
			return {
				provider: binding.provider,
				...(typeof binding.machine === "string" ? { machine: binding.machine } : {}),
				generation,
			};
		} finally {
			await handle.close();
		}
	} catch {
		return undefined;
	}
}

export async function cliBound(cli: Cli, dataDir: string, provider: string): Promise<boolean> {
	return (await cliBinding(cli, dataDir))?.provider === provider;
}

export async function cliUsage(cli: Cli, signal: AbortSignal): Promise<unknown> {
	const { HOME, PATH, USER, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } = process.env;
	const opts = {
		signal,
		timeout: 10_000,
		maxBuffer: 128 * 1024,
		cwd: homedir(),
		env: {
			HOME,
			PATH,
			USER,
			XDG_CONFIG_HOME,
			XDG_DATA_HOME,
			XDG_RUNTIME_DIR,
			DBUS_SESSION_BUS_ADDRESS,
			...(cli === "muse" ? { MUSE_NO_AUTO_UPDATE: "1", MUSE_LOGIN: "0", MUSE_LAUNCHER_INSTALL: "0" } : {}),
		},
	};
	if (cli === "muse") {
		// Older Muse releases treat an unknown subcommand as an inference prompt.
		const help = await run(cli, ["--help"], opts);
		if (!/^\s*usage\s+/m.test(help.stdout)) throw new Error("Muse does not support usage");
	}
	const { stdout } = await run(cli, ["usage", "--json"], opts);
	return JSON.parse(stdout);
}

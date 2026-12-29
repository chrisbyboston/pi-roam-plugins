import { execFile } from "node:child_process";

export const DESKTOP = "personal-provider-usage";
export const SPACE = "direct:127.0.0.1:43174";

// Both billing readers use one desktop. Its cross-process reservation fails fast if busy,
// so serialize our own reads, including a Refresh that starts both at once.
let tail = Promise.resolve();
export function readDashboard(input: string, signal: AbortSignal): Promise<unknown> {
	const pending = tail.then(() => {
		signal.throwIfAborted();
		return execute(input, signal);
	});
	tail = pending.then(
		() => {},
		() => {},
	);
	return pending;
}

function execute(input: string, signal: AbortSignal): Promise<unknown> {
	return executeWithHelper(input, signal, "/home/cua/pi-dashboards.py").catch((error) => {
		// Existing Google-only installations predate the shared dashboard reader.
		// Upgrade in place only when the new helper is absent, never for Refuseless.
		const detail = String(error);
		if (input.includes('"site"') || !/can.t open file|no such file/i.test(detail)) throw error;
		return executeWithHelper(input, signal, "/home/cua/pi-google.py");
	});
}

function executeWithHelper(input: string, signal: AbortSignal, helper: string): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const child = execFile(
			"cua-desktop",
			[
				"reserve",
				DESKTOP,
				"cua",
				"sb",
				"exec",
				"--embedded",
				"-i",
				"--user",
				"cua",
				SPACE,
				"--",
				"desktop-env",
				"/usr/bin/python3",
				"-I",
				helper,
			],
			{
				signal,
				timeout: 35_000,
				maxBuffer: 4096,
				encoding: "utf8",
				env: {
					...process.env,
					CUA_TELEMETRY: "0",
					CUA_TELEMETRY_ENABLED: "false",
					CUA_TELEMETRY_DISABLED: "1",
					CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
					CUA_SPACESD_TELEMETRY: "0",
					DO_NOT_TRACK: "1",
				},
			},
			(error, stdout) => {
				if (error) return reject(error);
				try {
					resolve(JSON.parse(stdout));
				} catch {
					resolve(null);
				}
			},
		);
		child.stdin?.on("error", () => {});
		child.stdin?.end(input);
	});
}

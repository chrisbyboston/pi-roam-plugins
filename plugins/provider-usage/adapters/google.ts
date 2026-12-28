// AI Studio Prepay is not an API-key quota. Only a locally bound Google thing may
// use the dedicated local CUA Space. No host browser, SSH or remote fallback.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import type { QuotaWindow } from "../contract.ts";
import { type AdapterResult, clampPercent, type UsageAdapter } from "./types.ts";

export const GOOGLE_TTL_MS = 30 * 60_000;
const DESKTOP = "personal-provider-usage";
const SPACE = "direct:127.0.0.1:43174";

function object(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cents(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= 1e12;
}

function unavailable(): AdapterResult {
	return {
		kind: "error",
		error: {
			code: "studio_unavailable",
			message: "Could not verify AI Studio. Check the personal-provider-usage CUA desktop and its Chromium sign-in.",
		},
		retryAt: (Date.now() + 5 * 60_000) as EpochMs,
	};
}

export function parseGoogleUsage(value: unknown, now = Date.now()): AdapterResult {
	if (object(value) && value.status === "keyring") {
		return {
			kind: "error",
			error: {
				code: "studio_keyring",
				message: `Set up or unlock the encrypted keyring in the ${DESKTOP} CUA desktop, then refresh.`,
			},
			retryAt: (now + 5 * 60_000) as EpochMs,
		};
	}
	if (object(value) && value.status === "sign_in") {
		return {
			kind: "error",
			error: {
				code: "studio_sign_in",
				message: "Sign in to Google AI Studio in the personal-provider-usage CUA desktop, then refresh.",
			},
			retryAt: (now + 5 * 60_000) as EpochMs,
		};
	}
	if (!object(value) || !cents(value.balanceCents)) return unavailable();
	const monthly = value.monthly;
	const windows: QuotaWindow[] = [];
	if (
		object(monthly) &&
		cents(monthly.spentCents) &&
		monthly.spentCents >= 0 &&
		cents(monthly.capCents) &&
		monthly.capCents > 0
	) {
		const spent = monthly.spentCents;
		const cap = monthly.capCents;
		const left = Math.max(0, cap - spent);
		const reset = monthly.resetsAt;
		windows.push({
			id: "google_monthly_spend",
			label: "Monthly project cap",
			usedPercent: clampPercent((100 * spent) / cap),
			remainingPercent: clampPercent((100 * left) / cap),
			resetsAt:
				typeof reset === "number" && Number.isSafeInteger(reset) && reset > now && reset - now <= 32 * 86_400_000
					? (reset as EpochMs)
					: null,
			durationMins: null,
			model: null,
			active: true,
			limitReached: spent >= cap,
			spend: { used: spent / 100, limit: cap / 100, remaining: left / 100, currency: "USD" },
		});
	}
	const notes: string[] = [];
	if (typeof value.autoReload === "boolean") notes.push(`Auto-reload ${value.autoReload ? "on" : "off"}`);
	if (!windows.length) notes.push("Project cap unavailable");
	return {
		kind: "ok",
		identity: { plan: "Gemini Prepay", accountLabel: "Google AI Studio" },
		windows,
		extraUsage: {
			enabled: true,
			unlimited: false,
			currency: "USD",
			used: null,
			limit: null,
			remaining: value.balanceCents / 100,
			usedPercent: null,
			note: notes.join(" · ") || null,
		},
		resets: null,
		resetError: null,
		freshForMs: Math.min(GOOGLE_TTL_MS, (windows[0]?.resetsAt ?? Infinity) - now),
	};
}

function readStudio(input: string, signal: AbortSignal): Promise<unknown> {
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
				"/home/cua/pi-google.py",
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
		child.stdin?.on("error", reject);
		child.stdin?.end(input);
	});
}

/** No binding means unsupported, never a guess based on a provider name or a default Google login. */
export async function googleAdapterFor(
	dataDir: string,
	provider: string,
	read = readStudio,
): Promise<UsageAdapter | undefined> {
	let cfg: unknown;
	try {
		cfg = JSON.parse(await readFile(join(dataDir, "provider-usage-google.json"), "utf8"));
	} catch {
		return undefined;
	}
	if (!object(cfg) || cfg.provider !== provider) return undefined;
	const { email, billing, project } = cfg;
	if (
		cfg.space !== SPACE ||
		typeof email !== "string" ||
		!/^[^\s@]+@[^\s@]+$/.test(email) ||
		typeof billing !== "string" ||
		!/^[A-F0-9]{6}(-[A-F0-9]{6}){2}$/.test(billing) ||
		typeof project !== "string" ||
		!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)
	)
		return undefined;
	const input = JSON.stringify({ email, billing, project });
	return {
		id: "google-studio",
		cacheScope: createHash("sha256").update(SPACE).update(input).digest("hex"),
		supports: (type, method) => type === "google" && method === "api_key",
		async fetch({ signal }) {
			try {
				return parseGoogleUsage(await read(input, signal));
			} catch {
				return unavailable(); // No CUA or page diagnostics in the snapshot.
			}
		},
	};
}

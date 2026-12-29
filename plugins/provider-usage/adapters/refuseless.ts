// Refuseless is a custom endpoint. The owner binds a billing dashboard to one thing;
// no custom endpoint key is requested, copied into the desktop, or used to infer identity.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import { DESKTOP, readDashboard, SPACE } from "./dashboard.ts";
import { type AdapterResult, isRecord } from "./types.ts";

function cents(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= 1e12;
}

export function parseRefuselessUsage(data: unknown): AdapterResult {
	if (!isRecord(data) || !cents(data.balanceCents)) {
		const status = isRecord(data) ? data.status : null;
		const message =
			status === "sign_in"
				? `Sign in to Refuseless in the ${DESKTOP} CUA desktop, then refresh.`
				: status === "keyring"
					? `Unlock the encrypted keyring in the ${DESKTOP} CUA desktop, then refresh.`
					: `Could not verify Refuseless Billing. Check the account in the ${DESKTOP} CUA desktop.`;
		return {
			kind: "error",
			error: { code: status === "sign_in" ? "refuseless_sign_in" : "refuseless_unavailable", message },
			retryAt: (Date.now() + 300_000) as EpochMs,
		};
	}
	const month = data.monthCents;
	return {
		kind: "ok",
		identity: { plan: null, accountLabel: "Refuseless Billing" },
		windows: [],
		extraUsage: {
			enabled: true,
			unlimited: false,
			currency: "USD",
			remaining: data.balanceCents / 100,
			limit: null,
			used: null,
			usedPercent: null,
			note: cents(month) && month >= 0 ? `Spent this month: $${(month / 100).toFixed(2)}` : null,
		},
		resets: null,
		resetError: null,
		freshForMs: 30 * 60_000,
	};
}

export async function refuselessReaderFor(dataDir: string, provider: string, read = readDashboard) {
	let cfg: unknown;
	try {
		cfg = JSON.parse(await readFile(join(dataDir, "provider-usage-refuseless.json"), "utf8"));
	} catch {
		return undefined;
	}
	if (
		!isRecord(cfg) ||
		cfg.provider !== provider ||
		cfg.space !== SPACE ||
		typeof cfg.email !== "string" ||
		!/^[^\s@]+@[^\s@]+$/.test(cfg.email)
	)
		return undefined;
	const input = JSON.stringify({ site: "refuseless", email: cfg.email });
	return {
		cacheScope: createHash("sha256").update(SPACE).update(input).digest("hex"),
		async readLocal(signal: AbortSignal) {
			try {
				return parseRefuselessUsage(await read(input, signal));
			} catch {
				return parseRefuselessUsage(null);
			}
		},
	};
}

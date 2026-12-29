// Shared adapter types, pinned official HTTPS origins, safe fetch helper (no redirects, size cap,
// timeout, secret scrubbing) and loopback-only test origin overrides.

import type { EpochMs } from "@earendil-works/pi-roam/v1";
import type { ExtraUsage, QuotaError, QuotaWindow, ResetSummary } from "../contract.ts";

/** Maximum upstream JSON response size we will buffer (512 KiB). */
export const MAX_RESPONSE_BYTES = 512 * 1024;

/** Default HTTP timeout for upstream quota reads. */
export const FETCH_TIMEOUT_MS = 12_000;

/** Auth material resolved server-side for one provider; never leaves the server. */
export type ResolvedProviderAuth = {
	readonly apiKey: string;
	readonly baseUrl?: string;
};

/** Input given to an adapter's `fetch` method. */
export type AdapterFetchContext = {
	readonly providerType: string;
	readonly method: "oauth" | "api_key";
	readonly auth: ResolvedProviderAuth;
	readonly signal: AbortSignal;
	/** Previously cached identity metadata for the same token fingerprint, if any. */
	readonly cachedIdentity?: ProviderIdentity;
	/** Optional loopback-only origin override used exclusively in automated tests. */
	readonly testOrigins?: Readonly<Record<string, string>>;
	/** Injectable fetch implementation for unit tests. */
	readonly fetchImpl?: typeof fetch;
};

/** Identity metadata extracted from a provider profile or JWT (non-secret). */
export type ProviderIdentity = {
	readonly plan: string | null;
	readonly accountLabel: string | null;
};

/** Successful adapter result before caching metadata is attached. */
export type AdapterSuccess = {
	readonly kind: "ok";
	/** Provider-specific lifetime for slow reads such as a browser dashboard. */
	readonly freshForMs?: number;
	/** Provider observation timestamp, used only to prevent an older reply rolling back a newer one. */
	readonly observedAt?: EpochMs;
	/** A successful read that explicitly reports no current limits. */
	readonly emptyReason?: string;
	readonly identity: ProviderIdentity;
	readonly windows: readonly QuotaWindow[];
	readonly extraUsage: ExtraUsage | null;
	readonly resets: ResetSummary | null;
	readonly resetError: QuotaError | null;
};

/** Failed adapter result, with optional upstream `Retry-After` timestamp. */
export type AdapterFailure = {
	readonly kind: "error";
	readonly error: QuotaError;
	/** Epoch ms from upstream `Retry-After`, when provided. */
	readonly retryAt?: EpochMs;
	/** True when upstream returned HTTP 401/invalid_grant indicating re-auth is needed. */
	readonly needsSignIn?: boolean;
};

export type AdapterResult = AdapterSuccess | AdapterFailure;

/** A separately authenticated application sharing a plan, but not the provider's limits. */
export type LinkedReader = {
	readonly label: string;
	isBound(dataDir: string, provider: string): Promise<boolean>;
	fetch(signal: AbortSignal): Promise<AdapterResult>;
};

/** A provider quota adapter for one or more `(providerType, method)` pairs. */
export type UsageAdapter = {
	readonly linked?: LinkedReader;
	/** Local account binding; invalidate prior data immediately if it changes. */
	readonly cacheScope?: string;
	readonly id: string;
	supports(providerType: string, method: "oauth" | "api_key"): boolean;
	/** Why this adapter cannot read a matching `providerType` with a different `method` (optional). */
	unsupportedReason?(providerType: string, method: "oauth" | "api_key"): string | undefined;
	fetch(ctx: AdapterFetchContext): Promise<AdapterResult>;
};

/** Result of a bounded, no-redirect JSON GET request. */
export type JsonGetOutcome =
	| { readonly kind: "ok"; readonly status: number; readonly json: unknown; readonly retryAfter: string | null }
	| { readonly kind: "http_error"; readonly status: number; readonly retryAfter: string | null }
	| { readonly kind: "error"; readonly error: QuotaError };

/**
 * Checks whether `url` is a loopback URL (`http://127.0.0.1:*`, `http://[::1]:*`, `http://localhost:*`).
 * Test origin overrides are strictly limited to loopback addresses so credentials can never be steered off-host.
 */
export function isLoopbackOrigin(url: string): boolean {
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
		const host = parsed.hostname.toLowerCase();
		return host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "localhost";
	} catch {
		return false;
	}
}

/**
 * Reads loopback-only test origin overrides from `PI_ROAM_PROVIDER_USAGE_TEST_ORIGINS` (JSON map of
 * `{ anthropic?: "http://127.0.0.1:...", "openai-codex"?: "...", openrouter?: "..." }`).
 * Any non-loopback URL is silently ignored.
 */
export function readTestOrigins(
	env: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<Record<string, string>> {
	const raw = env.PI_ROAM_PROVIDER_USAGE_TEST_ORIGINS;
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: Record<string, string> = {};
		for (const [key, value] of Object.entries(parsed)) {
			if (typeof value === "string" && isLoopbackOrigin(value)) {
				out[key] = value.replace(/\/+$/, "");
			}
		}
		return out;
	} catch {
		return {};
	}
}

/**
 * Resolves the origin an adapter may talk to: the loopback test override when configured,
 * otherwise the pinned `officialOrigin` — unless the provider has a custom non-official `baseUrl`
 * configured (in which case `undefined` is returned so credentials are never sent to the wrong host).
 */
export function resolveSafeOrigin(
	providerType: string,
	officialOrigin: string,
	allowedOfficialHosts: readonly string[],
	configuredBaseUrl: string | undefined,
	testOrigins: Readonly<Record<string, string>> | undefined,
): { readonly ok: true; readonly origin: string } | { readonly ok: false; readonly reason: string } {
	const override = testOrigins?.[providerType];
	if (override !== undefined && isLoopbackOrigin(override)) {
		return { ok: true, origin: override };
	}
	if (configuredBaseUrl !== undefined && configuredBaseUrl.trim() !== "") {
		try {
			const host = new URL(configuredBaseUrl).hostname.toLowerCase();
			if (!allowedOfficialHosts.includes(host)) {
				return {
					ok: false,
					reason:
						"Custom endpoint configured; skipping official usage API so credentials stay scoped to your endpoint.",
				};
			}
		} catch {
			return {
				ok: false,
				reason: "Unrecognized custom endpoint URL; skipping official usage API.",
			};
		}
	}
	return { ok: true, origin: officialOrigin };
}

/** Parses an HTTP `Retry-After` header (integer seconds or HTTP-date) into epoch ms. */
export function parseRetryAfter(header: string | null, nowMs: number): EpochMs | undefined {
	if (!header) return undefined;
	const trimmed = header.trim();
	if (/^\d+$/.test(trimmed)) {
		const seconds = Number(trimmed);
		if (Number.isFinite(seconds) && seconds >= 0) {
			return Math.min(nowMs + seconds * 1000, nowMs + 24 * 3600 * 1000) as EpochMs;
		}
	}
	const parsed = Date.parse(trimmed);
	if (Number.isFinite(parsed) && parsed > nowMs) {
		return Math.min(parsed, nowMs + 24 * 3600 * 1000) as EpochMs;
	}
	return undefined;
}

/** Parses a timestamp given as Unix seconds, Unix ms, or ISO-8601/RFC3339 string into epoch ms. */
export function parseTimestampMs(value: unknown): EpochMs | null {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		// Treat values below 1e12 as Unix seconds, >= 1e12 as Unix milliseconds.
		const ms = value < 1e12 ? Math.round(value * 1000) : Math.round(value);
		return ms > 0 ? (ms as EpochMs) : null;
	}
	if (typeof value === "string" && value.trim() !== "") {
		const ms = Date.parse(value);
		return Number.isFinite(ms) && ms > 0 ? (Math.round(ms) as EpochMs) : null;
	}
	return null;
}

/** Clamps a finite number to `[0, 100]`, rounded to 1 decimal place. */
export function clampPercent(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	const clamped = Math.max(0, Math.min(100, value));
	return Math.round(clamped * 10) / 10;
}

/** Whether `value` is a plain JSON object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The secret a provider's request auth carries: its key, or the token of its Bearer header (the Google AI Ultra
 * plan's sign-in gives only that). `undefined`: neither.
 */
export function credentialOf(auth: {
	readonly apiKey?: string;
	readonly headers?: Readonly<Record<string, string | null>>;
}): string | undefined {
	if (auth.apiKey) return auth.apiKey;
	const header = Object.entries(auth.headers ?? {}).find(([name]) => name.toLowerCase() === "authorization")?.[1];
	return /^Bearer (\S+)$/i.exec(header ?? "")?.[1];
}

/** Reads a finite non-negative number, or `null`. */
export function nonNegativeNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Reads a non-empty trimmed string, or `null`. */
export function nonEmptyString(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

/** Scrubs any occurrence of `secret` from a diagnostic string. */
export function scrubSecret(text: string, secret: string): string {
	if (!secret || secret.length < 4) return text;
	return text.replaceAll(secret, "[redacted]");
}

/**
 * Performs a bounded, redirect-forbidden JSON GET request.
 * Never returns raw upstream bodies on error so tokens or private diagnostics cannot leak.
 */
export async function fetchJsonGet(
	url: string,
	headers: Readonly<Record<string, string>>,
	signal: AbortSignal,
	fetchImpl: typeof fetch = fetch,
): Promise<JsonGetOutcome> {
	const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
	const combined = AbortSignal.any([signal, timeout]);
	let response: Response;
	try {
		response = await fetchImpl(url, {
			method: "GET",
			headers: { Accept: "application/json", ...headers },
			redirect: "error",
			signal: combined,
		});
	} catch (error) {
		if (signal.aborted) {
			return { kind: "error", error: { code: "aborted", message: "Usage request was cancelled." } };
		}
		if (timeout.aborted) {
			return { kind: "error", error: { code: "timeout", message: "Usage request timed out." } };
		}
		const name = error instanceof Error ? error.name : "Error";
		return { kind: "error", error: { code: "network", message: `Usage request failed (${name}).` } };
	}

	const retryAfter = response.headers.get("retry-after");
	if (response.status !== 200) {
		// Drain/cancel body to release the socket without exposing its content.
		await response.body?.cancel().catch(() => {});
		return { kind: "http_error", status: response.status, retryAfter };
	}

	const declaredLength = Number(response.headers.get("content-length") ?? "0");
	if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
		await response.body?.cancel().catch(() => {});
		return { kind: "error", error: { code: "size_limit", message: "Usage response exceeded size limit." } };
	}

	let text: string;
	try {
		const reader = response.body?.getReader();
		if (reader === undefined) {
			text = await response.text();
		} else {
			const chunks: Uint8Array[] = [];
			let total = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				total += value.byteLength;
				if (total > MAX_RESPONSE_BYTES) {
					await reader.cancel().catch(() => {});
					return { kind: "error", error: { code: "size_limit", message: "Usage response exceeded size limit." } };
				}
				chunks.push(value);
			}
			text = new TextDecoder("utf-8").decode(Buffer.concat(chunks));
		}
	} catch {
		return { kind: "error", error: { code: "network", message: "Failed reading usage response body." } };
	}

	try {
		const json = JSON.parse(text) as unknown;
		return { kind: "ok", status: response.status, json, retryAfter };
	} catch {
		return { kind: "error", error: { code: "invalid_response", message: "Provider returned invalid JSON." } };
	}
}

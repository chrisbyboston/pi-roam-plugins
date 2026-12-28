// In-memory TTL cache, single-flight deduplication, exponential backoff and stale-sample retention
// for upstream provider usage reads. Pure and clock-injectable so every transition is unit-tested.

import { createHash } from "node:crypto";
import type { EpochMs, KindName, ThingId } from "@earendil-works/pi-roam/v1";
import type { AdapterResult, AdapterSuccess, ProviderIdentity } from "./adapters/types.ts";
import type { ProviderQuota, QuotaError } from "./contract.ts";

/** How long a successful usage reading stays fresh before background/read refreshes hit upstream again. */
export const FRESH_TTL_MS = 180_000; // 3 minutes

/** Minimum backoff after a 429 when upstream gives no `Retry-After` header. */
export const RATE_LIMIT_BACKOFF_MS = 180_000; // 3 minutes

/** Base exponential backoff on transient failures (60s -> 120s -> 240s -> 480s -> 900s). */
export const BASE_ERROR_BACKOFF_MS = 60_000;
export const MAX_ERROR_BACKOFF_MS = 900_000;

/** Minimum gap between manual forced refreshes on the same provider so rapid clicks never trigger 429 storms. */
export const MANUAL_COOLDOWN_MS = 10_000;

/** Metadata describing one discovered Pi Roam model provider thing. */
export type ProviderDescriptor = {
	readonly provider: ThingId;
	readonly kind: KindName;
	readonly name: string;
	readonly providerType: string;
	readonly providerName: string;
	readonly method: "oauth" | "api_key";
};

type CacheEntry = {
	readonly scope?: string;
	tokenFingerprint: string | null;
	sample: (AdapterSuccess & { readonly fetchedAt: EpochMs }) | null;
	error: QuotaError | null;
	needsSignIn: boolean;
	retryAt: EpochMs | null;
	failures: number;
	lastAttemptAt: EpochMs | null;
};

/** Computes a short non-reversible fingerprint of a credential so account swaps invalidate cached identity/samples. */
export function fingerprintToken(token: string): string {
	return createHash("sha256").update(token).digest("hex").slice(0, 16);
}

/**
 * Shared server-side quota cache with single-flight deduplication per provider thing.
 * Multiple tabs, users or session workers reading the same provider coalesce into one upstream call.
 */
export class UsageCache {
	readonly #entries = new Map<ThingId, CacheEntry>();
	readonly #inFlight = new Map<ThingId, Promise<ProviderQuota>>();
	readonly #now: () => EpochMs;
	readonly #freshTtlMs: number;
	readonly #manualCooldownMs: number;

	constructor(options?: {
		readonly now?: () => number;
		readonly freshTtlMs?: number;
		readonly manualCooldownMs?: number;
	}) {
		this.#now = () => (options?.now ? options.now() : Date.now()) as EpochMs;
		this.#freshTtlMs = options?.freshTtlMs ?? FRESH_TTL_MS;
		this.#manualCooldownMs = options?.manualCooldownMs ?? MANUAL_COOLDOWN_MS;
	}

	/** Reads the cached snapshot for `desc` without hitting upstream, or `undefined` if never fetched. */
	peek(desc: ProviderDescriptor): ProviderQuota | undefined {
		const entry = this.#entries.get(desc.provider);
		if (entry === undefined) return undefined;
		return this.#toQuota(desc, entry, true);
	}

	/** Cached identity for `provider` only if its credential still matches `tokenFingerprint`. */
	cachedIdentity(provider: ThingId, tokenFingerprint: string): ProviderIdentity | undefined {
		const entry = this.#entries.get(provider);
		if (entry === undefined || entry.tokenFingerprint !== tokenFingerprint) return undefined;
		return entry.sample?.identity;
	}

	/** Removes cached state for a provider (e.g. when the thing is deleted or needs sign-in). */
	delete(provider: ThingId): void {
		this.#entries.delete(provider);
		this.#inFlight.delete(provider);
	}

	/**
	 * Returns a quota snapshot for `desc`, coalescing concurrent requests and honoring TTL + backoff.
	 * When `force` is true (user pressed Refresh), bypasses `freshTtlMs` and normal error backoff,
	 * but still honors an explicit 429 `Retry-After` window and a short `manualCooldownMs` anti-spam guard.
	 */
	async getOrFetch(
		desc: ProviderDescriptor,
		options: { readonly force?: boolean; readonly scope?: string },
		run: (cachedIdentity: ProviderIdentity | undefined) => Promise<{
			readonly tokenFingerprint: string;
			readonly result: AdapterResult;
		}>,
	): Promise<ProviderQuota> {
		if (this.#entries.get(desc.provider)?.scope !== options.scope) {
			this.delete(desc.provider);
		}
		const existingFlight = this.#inFlight.get(desc.provider);
		if (existingFlight !== undefined) {
			return existingFlight;
		}

		const now = this.#now();
		const existing = this.#entries.get(desc.provider);
		if (existing !== undefined && this.#shouldServeCached(existing, now, options.force === true)) {
			return this.#toQuota(desc, existing, true);
		}

		const promise = this.#execute(desc, existing, options.scope, run);
		this.#inFlight.set(desc.provider, promise);
		try {
			return await promise;
		} finally {
			if (this.#inFlight.get(desc.provider) === promise) {
				this.#inFlight.delete(desc.provider);
			}
		}
	}

	#shouldServeCached(entry: CacheEntry, now: EpochMs, force: boolean): boolean {
		// Never spam upstream on rapid repeated Refresh clicks.
		if (force && entry.lastAttemptAt !== null && now - entry.lastAttemptAt < this.#manualCooldownMs) {
			return true;
		}
		// Always respect an active 429 rate-limit window even on manual Refresh.
		if (entry.error?.code === "rate_limited" && entry.retryAt !== null && entry.retryAt > now) {
			return true;
		}
		if (force) return false;
		// Respect general backoff window on automatic reads.
		if (entry.retryAt !== null && entry.retryAt > now) {
			return true;
		}
		// Serve fresh successful sample within TTL.
		if (
			entry.error === null &&
			entry.sample !== null &&
			now - entry.sample.fetchedAt < (entry.sample.freshForMs ?? this.#freshTtlMs)
		) {
			return true;
		}
		return false;
	}

	async #execute(
		desc: ProviderDescriptor,
		previous: CacheEntry | undefined,
		scope: string | undefined,
		run: (cachedIdentity: ProviderIdentity | undefined) => Promise<{
			readonly tokenFingerprint: string;
			readonly result: AdapterResult;
		}>,
	): Promise<ProviderQuota> {
		const entry: CacheEntry = previous ?? {
			scope,
			tokenFingerprint: null,
			sample: null,
			error: null,
			needsSignIn: false,
			retryAt: null,
			failures: 0,
			lastAttemptAt: null,
		};
		this.#entries.set(desc.provider, entry);

		const attemptStart = this.#now();
		entry.lastAttemptAt = attemptStart;

		let tokenFingerprint: string;
		let result: AdapterResult;
		try {
			const outcome = await run(entry.sample?.identity);
			tokenFingerprint = outcome.tokenFingerprint;
			result = outcome.result;
		} catch {
			tokenFingerprint = entry.tokenFingerprint ?? "";
			result = {
				kind: "error",
				error: { code: "internal", message: "Unexpected error while checking provider usage." },
			};
		}

		// If the provider was re-authenticated with a different credential, discard prior account's sample.
		if (entry.tokenFingerprint !== null && tokenFingerprint !== "" && entry.tokenFingerprint !== tokenFingerprint) {
			entry.sample = null;
			entry.failures = 0;
			entry.retryAt = null;
		}
		if (tokenFingerprint !== "") {
			entry.tokenFingerprint = tokenFingerprint;
		}

		const settledAt = this.#now();
		if (result.kind === "ok") {
			entry.sample = { ...result, fetchedAt: settledAt };
			entry.error = null;
			entry.needsSignIn = false;
			entry.retryAt = null;
			entry.failures = 0;
			return this.#toQuota(desc, entry, false);
		}

		entry.failures = Math.min(entry.failures + 1, 10);
		entry.error = result.error;
		entry.needsSignIn = result.needsSignIn === true;
		if (result.needsSignIn) {
			entry.retryAt = null;
		} else {
			const fallbackDelay =
				result.error.code === "rate_limited"
					? RATE_LIMIT_BACKOFF_MS
					: Math.min(BASE_ERROR_BACKOFF_MS * 2 ** (entry.failures - 1), MAX_ERROR_BACKOFF_MS);
			const nextRetry =
				result.retryAt !== undefined ? Math.max(result.retryAt, settledAt + 1000) : settledAt + fallbackDelay;
			entry.retryAt = nextRetry as EpochMs;
		}
		return this.#toQuota(desc, entry, false);
	}

	#toQuota(desc: ProviderDescriptor, entry: CacheEntry, cached: boolean): ProviderQuota {
		const now = this.#now();
		const sample = entry.sample;
		const staleByAge = sample !== null && now - sample.fetchedAt >= (sample.freshForMs ?? this.#freshTtlMs);

		if (entry.needsSignIn) {
			return {
				...desc,
				status: "needs_sign_in",
				reason: entry.error?.message ?? "Sign in again to check usage.",
				plan: sample?.identity.plan ?? null,
				accountLabel: sample?.identity.accountLabel ?? null,
				windows: sample ? [...sample.windows] : [],
				extraUsage: sample?.extraUsage ?? null,
				resets: sample?.resets ?? null,
				resetError: sample?.resetError ?? null,
				fetchedAt: sample?.fetchedAt ?? null,
				retryAt: null,
				cached,
				error: entry.error,
			};
		}

		if (entry.error !== null && sample === null) {
			return {
				...desc,
				status: "error",
				reason: null,
				plan: null,
				accountLabel: null,
				windows: [],
				extraUsage: null,
				resets: null,
				resetError: null,
				fetchedAt: null,
				retryAt: entry.retryAt,
				cached,
				error: entry.error,
			};
		}

		if (sample !== null) {
			const isStale = entry.error !== null || staleByAge;
			return {
				...desc,
				status: isStale ? "stale" : "ok",
				reason: null,
				plan: sample.identity.plan,
				accountLabel: sample.identity.accountLabel,
				windows: [...sample.windows],
				extraUsage: sample.extraUsage,
				resets: sample.resets,
				resetError: sample.resetError,
				fetchedAt: sample.fetchedAt,
				retryAt: entry.retryAt,
				cached,
				error: entry.error,
			};
		}

		return {
			...desc,
			status: "error",
			reason: null,
			plan: null,
			accountLabel: null,
			windows: [],
			extraUsage: null,
			resets: null,
			resetError: null,
			fetchedAt: null,
			retryAt: entry.retryAt,
			cached,
			error: { code: "unknown", message: "No usage data available yet." },
		};
	}
}

// Contract for Provider Usage: normalized quota snapshots, reset grants, extra usage and the
// server-served remote object (`ProviderUsage`) shared by the UI and the session worker tool.

import {
	arr,
	bool,
	EpochMs,
	int,
	KindName,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	type Static,
	str,
	ThingId,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { providerUsagePlugin } from "./plugin.ts";

/** Modal route id opened by the title bar chip and the command palette (`?modal=chrisbyboston.provider-usage.usage`). */
export const USAGE_MODAL_ROUTE = providerUsagePlugin.modalRoute("usage");

/** Title bar item id so a custom `TitleBarView` can position or hide the chip. */
export const USAGE_TITLE_BAR_ITEM = providerUsagePlugin.id("chip");

/** Server socket command for diagnostics / CLI inspection. */
export const USAGE_COMMAND = providerUsagePlugin.id("status");

/** Sanitized error reported for a provider read or reset-grant parse; never carries tokens or raw bodies. */
export const QuotaError = obj({
	code: str({ min: 1, max: 64 }),
	message: str({ min: 1, max: 500 }),
});
export type QuotaError = Static<typeof QuotaError>;

/** One quota window (e.g. 5-hour session, 7-day weekly, per-model limit or credit cap). */
export const QuotaWindow = obj({
	id: str({ min: 1, max: 160 }),
	label: str({ min: 1, max: 160 }),
	/** Limits exclusive to another application (not Pi's direct model calls). */
	application: opt(str({ min: 1, max: 80 })),
	/** Percentage used (0–100); `null` when unknown — never fabricated as 0. */
	usedPercent: union([num(), nul()]),
	/** Percentage remaining (0–100); `null` when unknown. */
	remainingPercent: union([num(), nul()]),
	/** Epoch milliseconds when this window resets; `null` when none or unknown. */
	resetsAt: union([EpochMs, nul()]),
	/** Window length in minutes (e.g. 300 for 5h, 10080 for 7d); `null` when unknown. */
	durationMins: union([int(), nul()]),
	/** Model or feature scope when this window applies to a subset; `null` for global windows. */
	model: union([str({ max: 160 }), nul()]),
	/** Whether the provider reported this window as currently active; `null` when not reported. */
	active: union([bool(), nul()]),
	/** Whether the provider reported the limit as reached; `null` when not reported. */
	limitReached: union([bool(), nul()]),
	/** Money scoped to this window, independent of any account-wide prepaid balance. */
	spend: opt(obj({ used: num(), limit: num(), remaining: num(), currency: str({ max: 8 }) })),
	/** Short detail about this window (e.g. each model's share of its use, or why it is paused). */
	note: opt(str({ max: 300 })),
});
export type QuotaWindow = Static<typeof QuotaWindow>;

/** Overage / extra usage / prepaid credits / OpenRouter spend figures. */
export const ExtraUsage = obj({
	enabled: union([bool(), nul()]),
	unlimited: union([bool(), nul()]),
	/** Spend or balance unit (e.g. "USD", "credits"); `null` when unspecified by provider. */
	currency: union([str({ max: 32 }), nul()]),
	/** Amount used in the provider's native unit (or USD for OpenRouter); `null` when unknown. */
	used: union([num(), nul()]),
	/** Monthly or total cap in the same unit; `null` when none or unknown. */
	limit: union([num(), nul()]),
	/** Label purchased top-ups separately from the provider’s included quota. */
	prepaid: opt(bool()),
	/** Remaining balance/credit in the same unit; `null` when unknown. */
	remaining: union([num(), nul()]),
	/** Percentage of cap used (0–100); `null` when unknown. */
	usedPercent: union([num(), nul()]),
	/** Short human summary (e.g. "Daily $1.20 · Monthly $18.40"); `null` when none. */
	note: union([str({ max: 200 }), nul()]),
});
export type ExtraUsage = Static<typeof ExtraUsage>;

/** One available reset grant or earned reset credit. */
export const ResetGrant = obj({
	id: str({ min: 1, max: 160 }),
	label: str({ min: 1, max: 160 }),
	kind: str({ min: 1, max: 64 }),
	clears: arr(str({ max: 100 })),
	count: int(),
	startsAt: union([EpochMs, nul()]),
	expiresAt: union([EpochMs, nul()]),
	usableNow: union([bool(), nul()]),
	unavailableReason: union([str({ max: 200 }), nul()]),
});
export type ResetGrant = Static<typeof ResetGrant>;

/** Reset grant / credit availability for a provider. */
export const ResetSummary = obj({
	eligible: union([bool(), nul()]),
	ineligibleReason: union([str({ max: 200 }), nul()]),
	cooldownUntil: union([EpochMs, nul()]),
	availableCount: int(),
	grants: arr(ResetGrant),
});
export type ResetSummary = Static<typeof ResetSummary>;

/** Overall state of one model provider's quota read. */
export const QuotaStatus = oneOf("ok", "stale", "unsupported", "needs_sign_in", "error");
export type QuotaStatus = Static<typeof QuotaStatus>;

/** Independent limits of a linked application. These never restrict Pi's own model requests. */
export const LinkedUsage = obj({
	label: str({ min: 1, max: 100 }),
	status: QuotaStatus,
	windows: arr(QuotaWindow),
	fetchedAt: union([EpochMs, nul()]),
	error: union([QuotaError, nul()]),
});
export type LinkedUsage = Static<typeof LinkedUsage>;

/** Normalized quota snapshot for one Pi Roam model provider thing. */
export const ProviderQuota = obj({
	provider: ThingId,
	kind: KindName,
	name: str({ min: 1, max: 200 }),
	providerType: str({ min: 1, max: 100 }),
	providerName: str({ min: 1, max: 200 }),
	method: oneOf("oauth", "api_key"),
	status: QuotaStatus,
	/** Explanation for unavailable usage, including a successful read with no current limits. */
	reason: union([str({ max: 300 }), nul()]),
	plan: union([str({ max: 120 }), nul()]),
	accountLabel: union([str({ max: 200 }), nul()]),
	windows: arr(QuotaWindow),
	linkedUsage: opt(LinkedUsage),
	extraUsage: union([ExtraUsage, nul()]),
	resets: union([ResetSummary, nul()]),
	/** Isolated reset-schema parse error so valid quota windows are never discarded. */
	resetError: union([QuotaError, nul()]),
	fetchedAt: union([EpochMs, nul()]),
	retryAt: union([EpochMs, nul()]),
	cached: bool(),
	error: union([QuotaError, nul()]),
});
export type ProviderQuota = Static<typeof ProviderQuota>;

/** The full set of providers visible to the caller at `workspace`, plus freshness metadata. */
export const UsageSnapshot = obj({
	providers: arr(ProviderQuota),
	refreshing: bool(),
	updatedAt: union([EpochMs, nul()]),
});
export type UsageSnapshot = Static<typeof UsageSnapshot>;

/**
 * Caller-scoped live quota view on the server.
 * Admitted per person or session worker; each caller sees only the providers they may read (person)
 * or use (worker) at Global and `workspace`, while sharing the server's cache and rate-limit state.
 */
export const ProviderUsage = providerUsagePlugin.remote("usage", {
	version: 1,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({
		kind: oneOf("person", "worker", "server"),
		id: str({ min: 1, max: 120 }),
	}),
	state: {
		snapshot: UsageSnapshot,
	},
	methods: {
		/** Forces a fresh fetch (respecting active backoff unless `force` is set) for one or all providers. */
		refresh: method(obj({ provider: opt(ThingId), force: opt(bool()) }), UsageSnapshot),
	},
});

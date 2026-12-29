// Provider usage adapter registry: maps `(providerType, method)` to its adapter, or explains
// honestly why a provider does not expose a usage/quota API.

import { anthropicAdapter } from "./anthropic.ts";
import { fireworksAdapter } from "./fireworks.ts";
import { googleAdapterFor } from "./google.ts";
import { googleAiUltraAdapter } from "./google-ai-ultra.ts";
import { museReaderFor } from "./muse.ts";
import { openaiCodexAdapter } from "./openai-codex.ts";
import { openRouterAdapter } from "./openrouter.ts";
import { refuselessReaderFor } from "./refuseless.ts";
import type { UsageAdapter } from "./types.ts";
import { xaiAdapter } from "./xai.ts";

export const ADAPTERS: readonly UsageAdapter[] = [
	anthropicAdapter,
	openaiCodexAdapter,
	openRouterAdapter,
	googleAiUltraAdapter,
	fireworksAdapter,
	xaiAdapter,
];

/** Finds the adapter supporting `(providerType, method)`, or `undefined` when unsupported. */
export function findAdapter(providerType: string, method: "oauth" | "api_key"): UsageAdapter | undefined {
	return ADAPTERS.find((adapter) => adapter.supports(providerType, method));
}

/** Resolve owner-bound readers here, not in the server or UI. */
export async function adapterFor(dataDir: string, provider: string, type: string, method: "oauth" | "api_key") {
	if (type === "google" && method === "api_key") return googleAdapterFor(dataDir, provider);
	if (type === "compatible" && method === "api_key") return refuselessReaderFor(dataDir, provider);
	if (type === "meta" && method === "oauth") return museReaderFor(dataDir, provider);
	return findAdapter(type, method);
}

/** Human-readable explanation when no adapter supports `(providerType, method)`. */
export function unsupportedReasonFor(providerType: string, method: "oauth" | "api_key"): string {
	for (const adapter of ADAPTERS) {
		const specific = adapter.unsupportedReason?.(providerType, method);
		if (specific !== undefined) return specific;
	}
	if (providerType === "meta" && method === "oauth")
		return "Link Muse Code on the Pi server to read subscription limits. Meta API spending is separate.";
	if (providerType === "google") {
		return "Gemini API keys do not expose balances. Configure the AI Studio browser bridge to read prepaid credits.";
	}
	if (providerType === "compatible") {
		// Pi Roam gives a configured endpoint's key to its own model requests only (`pi.providers.needs-model`).
		return "No billing reader is linked to this custom endpoint. Refuseless supports a separate dashboard binding.";
	}
	if (providerType === "radius") {
		return "Radius usage and billing are shown in your Radius dashboard.";
	}
	return method === "api_key"
		? "This API-key provider does not expose subscription usage windows."
		: "No usage adapter is available for this provider yet.";
}

// Provider usage adapter registry: maps `(providerType, method)` to its adapter, or explains
// honestly why a provider does not expose a usage/quota API.

import { anthropicAdapter } from "./anthropic.ts";
import { openaiCodexAdapter } from "./openai-codex.ts";
import { openRouterAdapter } from "./openrouter.ts";
import type { UsageAdapter } from "./types.ts";

export const ADAPTERS: readonly UsageAdapter[] = [
	anthropicAdapter,
	openaiCodexAdapter,
	openRouterAdapter,
];

/** Finds the adapter supporting `(providerType, method)`, or `undefined` when unsupported. */
export function findAdapter(providerType: string, method: "oauth" | "api_key"): UsageAdapter | undefined {
	return ADAPTERS.find((adapter) => adapter.supports(providerType, method));
}

/** Human-readable explanation when no adapter supports `(providerType, method)`. */
export function unsupportedReasonFor(providerType: string, method: "oauth" | "api_key"): string {
	for (const adapter of ADAPTERS) {
		const specific = adapter.unsupportedReason?.(providerType, method);
		if (specific !== undefined) return specific;
	}
	if (providerType === "google") {
		return "Gemini API keys do not expose balances. Configure the AI Studio browser bridge to read prepaid credits.";
	}
	if (providerType === "compatible") {
		return "Custom compatible endpoints do not have a standard usage API.";
	}
	if (providerType === "radius") {
		return "Radius usage and billing are shown in your Radius dashboard.";
	}
	return method === "api_key"
		? "This API-key provider does not expose subscription usage windows."
		: "No usage adapter is available for this provider yet.";
}

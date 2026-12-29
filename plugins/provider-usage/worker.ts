// Worker facet for Provider Usage: exposes a read-only agent tool (`status`) under the session's
// model providers so Pi can inspect remaining quotas, reset times, extra usage and available reset
// credits for the providers this session is allowed to use.

import { agentTool, bool, contribute, defineFacet, obj, opt, ThingId, until } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { chord, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ProviderUsage, UsageSnapshot } from "./contract.ts";
import { providerUsagePlugin } from "./plugin.ts";

// The part is mounted on ModelProvider but the tool belongs to this plugin's namespace.
const namespace = {
	name: "chrisbyboston__provider_usage",
	description: "Check remaining quotas, reset times and credits for this session's inference providers.",
};

export default defineFacet((host) => {
	contribute(host, providerUsagePlugin.id("worker"), (object) => {
		const runtime = object.registry(WorkerRuntime);
		const statusTool = defineTool({
			name: agentTool(providerUsagePlugin.name, "status"),
			namespace,
			description:
				"Shows remaining subscription quotas, reset times, extra usage/credits and available reset grants " +
				"for the inference providers this session may use (Anthropic OAuth, OpenAI Codex OAuth, Google AI Ultra plan (separate Antigravity/agy limits in linkedUsage when bound), Fireworks, OpenRouter, Meta (linked Muse Code subscription only, not API billing), xAI OAuth, linked Refuseless and Google AI Studio dashboards). " +
				"Pass `refresh: true` to force a fresh read (subject to rate-limit backoff); `provider` narrows a forced refresh to one provider id.",
			parameters: obj({
				refresh: opt(bool()),
				provider: opt(ThingId),
			}),
			structuredOutputSchema: UsageSnapshot,
			replay: "safe",
			execute: async ({ refresh, provider }, _api, context) => {
				const workspace = runtime.value.session;
				const snapshot = await chord(async (ctx) => {
					const ref = await ctx.get(ProviderUsage, { workspace });
					try {
						if (refresh === true) {
							return await ref.refresh({ provider, force: true }, ctx);
						}
						// Wait for the initial fetch to settle if this is the first read.
						const settled = await until(
							ref.snapshot,
							(value) => !value.refreshing || value.updatedAt !== null,
							ctx,
						);
						return settled ?? ref.snapshot.value;
					} finally {
						ref.release();
					}
				}, context);
				return {
					output: [{ type: "text", text: JSON.stringify(snapshot) }],
					structuredOutput: snapshot,
				};
			},
		});

		thingHarness(object, ModelProvider, () => ({ ownNamespace: namespace.name, tools: [statusTool] }));
	});
});

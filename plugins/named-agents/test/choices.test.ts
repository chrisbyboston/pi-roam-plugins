import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { filterOptions, options } from "../choices.ts";
import { opie } from "../opie.generated.ts";

const provider = "one" as ProviderRows["provider"];
const row: ProviderRows = {
	provider,
	name: "Work",
	providerName: "Anthropic",
	models: [opie.model, "fast"].map((id, i) => ({
		model: id as ProviderRows["models"][number]["model"],
		name: i ? "Fast" : "Claude Opus 5.6",
		reasoning: true,
		thinkingLevels: ["low", "high"],
		contextWindow: 1000,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	})),
};
const agents = [
	{ profile: opie, antigravity: true },
	...Array.from({ length: 19 }, (_, i) => ({
		profile: { ...opie, id: `agent-${i}`, description: `Research team ${i} with Opie` },
		antigravity: false,
	})),
];

test("20 agents: names outrank description matches, multiword search uses metadata not private instructions", () => {
	const items = options([row], agents, [], null);
	assert.equal(items.length, 22);
	assert.equal(filterOptions(items, "OPIE")[0]?.label, "Opie");
	assert.equal(filterOptions(items, "opus")[0]?.label, "Claude Opus 5.6");
	assert.equal(filterOptions(items, "  high  Antigrav  opus  ")[0]?.label, "Opie");
	assert.equal(filterOptions(items, "agent-17 work")[0]?.label, "Agent 17");
	assert.equal(filterOptions(items, "technical decisions").length, 0);
	assert.equal(filterOptions(items, "anthropic FAST").length, 1);
});
test("shortlist limits raw models but not presets, keeps chosen model, and falls back to all if none match", () => {
	const list = [{ provider, model: "fast" }];
	assert.equal(options([row], agents, list, null).length, 21);
	assert.equal(options([row], agents, list, { provider, model: row.models[0]!.model, thinking: "low" }).length, 22);
	assert.equal(options([row], agents, [{ provider, model: "missing" }], null).length, 22);
	const unsupported = { ...row, models: row.models.map((m) => ({ ...m, thinkingLevels: ["low" as const] })) };
	assert.equal(options([unsupported], agents, [], null).length, 2);
});

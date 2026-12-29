import assert from "node:assert/strict";
import { test } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { filterOptions, options } from "../choices.ts";
import { Library, Selection } from "../contract.ts";
import { museModels } from "../delegates.ts";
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

test("the worker combinations are independent of the selected primary", () => {
	const roles = [false, true].flatMap((antigravity) =>
		[false, true].map((muse) => ({
			profile: { ...opie, id: `demo-${Number(antigravity)}${Number(muse)}`, description: "A contributor" },
			antigravity,
			muse,
		})),
	);
	const entries = options([row], roles, [], null).filter((o) => o.agent);
	assert.equal(entries.length, 4);
	assert.ok(entries.every((e) => e.model.model === opie.model && e.row.provider === provider));
	assert.deepEqual(
		filterOptions(entries, "muse").map((o) => o.label),
		["Demo 01", "Demo 11"],
	);
	assert.deepEqual(
		filterOptions(entries, "antigravity muse").map((o) => o.label),
		["Demo 11"],
	);
});

test("every Muse menu pair fits the saved preferences and session snapshot, independently of AGY", () => {
	for (const [model, , levels] of museModels)
		for (const thinking of levels) {
			const musePin = { model, thinking };
			const role = {
				profile: opie,
				antigravity: true,
				agyPin: { model: "gemini-4-carbon", thinking: "medium" },
				muse: true,
				musePin,
			};
			assert.equal(checkValue(Selection, role), undefined, `${model} ${thinking}: snapshot`);
			assert.equal(
				checkValue(Library.schema, { opieAgy: true, opieMuse: true, opieMusePin: musePin, roles: [role] }),
				undefined,
				`${model} ${thinking}: library`,
			);
			const entry = options([row], [role], [], null).find((o) => o.agent);
			assert.ok(entry?.hint.includes(`muse ${model} ${thinking}`));
			assert.ok(entry?.hint.includes("agy gemini-4-carbon medium"));
		}
});

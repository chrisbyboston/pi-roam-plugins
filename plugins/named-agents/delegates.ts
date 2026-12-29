import type { Selection } from "./contract.ts";

// Closed menu: roles choose capabilities, never programs, flags or credentials.
export const delegates = [
	{ key: "antigravity", label: "Antigravity", cli: "agy", pinKey: "agyPin", opieKey: "opiePin", tool: "agy_delegate" },
	{ key: "muse", label: "Muse Code", cli: "muse", pinKey: "musePin", opieKey: "opieMusePin", tool: "muse_delegate" },
] as const;
export type Delegate = (typeof delegates)[number];
export function enabled(selection: Selection) {
	return delegates.filter((d) => selection[d.key]);
}

// Muse 1.5.5 model-profile tiers. Spark 1.2's ACP selector only advertises xhigh.
const tiers = ["minimal", "low", "medium", "high", "xhigh", "max"];
export const museModels = [
	["muse-ember-1.1", "Ember 1.1", tiers],
	["muse-ember-1.0", "Ember 1.0", tiers],
	["muse-spark-1.3", "Spark 1.3", tiers],
	["muse-spark-1.2", "Spark 1.2", ["xhigh"]],
	["muse-wonder-1.0", "Wonder 1.0", tiers],
	["muse-wonder-full-1.0", "Wonder Full 1.0", tiers],
] as const;

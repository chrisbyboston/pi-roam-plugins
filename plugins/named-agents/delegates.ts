import type { Selection } from "./contract.ts";

// Closed menu: roles choose capabilities, never programs, flags or credentials.
export const delegates = [
	{ key: "antigravity", label: "Antigravity", cli: "agy", tool: "agy_delegate" },
	{ key: "muse", label: "Muse Code", cli: "muse", tool: "muse_delegate" },
] as const;
export type Delegate = (typeof delegates)[number];
export function enabled(selection: Selection) {
	return delegates.filter((d) => selection[d.key]);
}

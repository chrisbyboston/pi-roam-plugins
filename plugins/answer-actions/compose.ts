// Pure composition helper for `AnswerActions` (mirrors Pi Roam's `CodingRailActions` ordering).

import type { ComposeContext, RegistryTable } from "@earendil-works/pi-roam/v1";

/**
 * Collect entries in plugin order, report and drop duplicate ids (keeping the first),
 * and stably sort by ascending `order` (preserving plugin order for ties).
 */
export function composeAnswerActions<T extends { readonly id: string; readonly order: number }>(
	table: RegistryTable<readonly T[]>,
	{ report }: ComposeContext,
): readonly T[] {
	const byId = new Map<string, { readonly entry: T; readonly plugin: string }>();
	for (const { value, plugin } of table) {
		for (const entry of value) {
			const taken = byId.get(entry.id);
			if (taken === undefined) {
				byId.set(entry.id, { entry, plugin });
			} else {
				report({
					message: `answer action "${entry.id}" is contributed twice`,
					plugins: [taken.plugin, plugin],
				});
			}
		}
	}
	return [...byId.values()].map(({ entry }) => entry).sort((a, b) => a.order - b.order);
}

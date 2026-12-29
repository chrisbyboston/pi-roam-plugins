import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ModelInfo, ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import type { Selection } from "./contract.ts";
import { enabled } from "./delegates.ts";

export function title(id: string) {
	return id
		.split(/[-_]/)
		.map((word) => word.slice(0, 1).toUpperCase() + word.slice(1))
		.join(" ");
}
export type Option = {
	key: string;
	label: string;
	hint: string;
	words: string;
	row: ProviderRows;
	model: ModelInfo;
	agent?: Selection;
};
export type Shortlist = readonly { provider: string; model: string }[];
export function options(
	rows: readonly ProviderRows[],
	agents: readonly Selection[],
	shortlist: Shortlist,
	chosen: ModelChoice | null,
) {
	const allowed = new Set(shortlist.map((s) => JSON.stringify([s.provider, s.model])));
	const all: Option[] = [];
	const presets: Option[] = [];
	for (const row of rows) {
		for (const model of row.models) {
			const key = JSON.stringify([row.provider, model.model]);
			const words = [model.name, model.model, row.name, row.providerName].join(" ").toLowerCase();
			all.push({ key, label: model.name, hint: row.name, words, row, model });
		}
	}
	for (const agent of agents) {
		const p = agent.profile;
		const workers = enabled(agent);
		const matching = all.filter((o) => o.model.model === p.model && o.model.thinkingLevels.includes(p.thinking));
		const exact = matching.filter((o) => o.row.providerName.toLowerCase() === p.provider.toLowerCase());
		// An alternate provider must be named explicitly in the row; never silently resolve to it.
		for (const o of exact.length ? exact : matching) {
			const label = title(p.id);
			const hint = [
				o.model.name,
				p.thinking,
				...(exact.length === 1 ? [] : [o.row.name]),
				...workers.map(({ cli, pinKey }) => {
					const pin = agent[pinKey];
					return pin ? `${cli} ${pin.model} ${pin.thinking}` : cli;
				}),
			].join(" · ");
			presets.push({
				...o,
				key: `agent:${p.id}:${o.key}`,
				label,
				hint,
				words: `${p.id} ${label} ${p.description} ${hint} ${workers
					.map((d) => d.label)
					.join(" ")} ${o.words}`.toLowerCase(),
				agent,
			});
		}
	}
	const visible =
		allowed.size && all.some((o) => allowed.has(o.key))
			? all.filter(
					(o) => allowed.has(o.key) || (o.row.provider === chosen?.provider && o.model.model === chosen.model),
				)
			: all;
	return [...presets.sort((a, b) => a.label.localeCompare(b.label)), ...visible];
}
export function filterOptions(items: Option[], query: string) {
	const text = query.trim().toLowerCase();
	if (!text) return items;
	const parts = text.split(/\s+/);
	const exact: Option[] = [],
		prefix: Option[] = [],
		nameMatch: Option[] = [],
		rest: Option[] = [];
	for (const item of items) {
		if (!parts.every((w) => item.words.includes(w))) continue;
		const name = item.label.toLowerCase();
		(name === text
			? exact
			: name.startsWith(text)
				? prefix
				: parts.every((w) => name.includes(w))
					? nameMatch
					: rest
		).push(item);
	}
	return [...exact, ...prefix, ...nameMatch, ...rest];
}

// What a picker lists of the models offered, given the person's shortlist. Pure: the page's wrappers and the settings
// section share it.

import type { ShortlistedModel } from "./contract.ts";

/** The parts of a model provider's row (`ProviderRows`) read here. */
type Rows = { readonly provider: string; readonly models: readonly { readonly model: string }[] };
/** A model by its provider and id: a shortlist's entry, or a choice made. */
type Named = { readonly provider: string; readonly model: string };

/** Whether both name one provider's one model. */
const same = (a: Named, b: Named): boolean => a.provider === b.provider && a.model === b.model;

/**
 * `rows` with only the models of `shortlist`, and `chosen` (a picker shows the choice made whether listed or not, and
 * would call it unavailable otherwise). All of `rows`, the same array, while the shortlist is empty or none of its
 * models is offered here: a picker with nothing to pick would leave no way on.
 */
export function shortlisted<R extends Rows>(
	rows: readonly R[],
	shortlist: readonly ShortlistedModel[],
	chosen: Named | null,
): readonly R[] {
	const on = (row: R, model: string) => listed(shortlist, { provider: row.provider, model });
	if (!rows.some((row) => row.models.some(({ model }) => on(row, model)))) return rows;
	return rows.flatMap((row): R[] => {
		const models = row.models.filter(
			({ model }) => on(row, model) || (chosen !== null && same(chosen, { provider: row.provider, model })),
		);
		return models.length === 0 ? [] : [{ ...row, models }];
	});
}

/** `shortlist` with `named` on it or off it: once at most, the others as they were. */
export function toggled(shortlist: readonly ShortlistedModel[], named: Named, on: boolean): ShortlistedModel[] {
	const others = shortlist.filter((one) => !same(one, named));
	return on ? [...others, { provider: named.provider, model: named.model }] : others;
}

/** Whether `named` is on `shortlist`. */
export function listed(shortlist: readonly ShortlistedModel[], named: Named): boolean {
	return shortlist.some((one) => same(one, named));
}

/** The entries of `shortlist` that `rows` no longer offer: a model retired, a provider signed out. */
export function gone(rows: readonly Rows[], shortlist: readonly ShortlistedModel[]): readonly ShortlistedModel[] {
	return shortlist.filter(
		(one) =>
			!rows.some((row) => row.provider === one.provider && row.models.some(({ model }) => model === one.model)),
	);
}

/** Whether every word of `query` is somewhere in `texts` (a model's name and id, its provider's name). */
export function found(query: string, ...texts: readonly string[]): boolean {
	const text = texts.join(" ").toLowerCase();
	return query
		.toLowerCase()
		.split(/\s+/)
		.every((word) => text.includes(word));
}

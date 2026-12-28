// Pure naming helper for forked chats: `<base> (1)`, `<base> (2)`, etc.

const MAX_NAME_LENGTH = 200;
const ITERATOR_SUFFIX = / \((\d+)\)$/;

/** Strip a trailing ` (N)` iterator if present (only positive integers). */
export function baseNameOf(name: string): string {
	const match = ITERATOR_SUFFIX.exec(name);
	if (match === null) return name;
	const n = Number(match[1]);
	if (!Number.isSafeInteger(n) || n < 1) return name;
	return name.slice(0, match.index);
}

/**
 * Compute the next fork name for `sourceName` among `siblingNames`:
 * strips any trailing ` (N)` from `sourceName` to get `base`, then picks the
 * smallest positive integer `n` such that `${base} (${n})` is not already used.
 */
export function nextForkName(sourceName: string, siblingNames: Iterable<string>, maxLength = MAX_NAME_LENGTH): string {
	const rawBase = baseNameOf(sourceName.trim() || "Chat");
	const used = new Set<number>();
	for (const sibling of siblingNames) {
		if (!sibling.startsWith(`${rawBase} (`) || !sibling.endsWith(")")) continue;
		const inner = sibling.slice(rawBase.length + 2, -1);
		if (!/^\d+$/.test(inner)) continue;
		const n = Number(inner);
		if (Number.isSafeInteger(n) && n >= 1) used.add(n);
	}
	let n = 1;
	while (used.has(n)) n += 1;
	const suffix = ` (${n})`;
	const base =
		rawBase.length + suffix.length > maxLength
			? rawBase.slice(0, Math.max(1, maxLength - suffix.length)).trimEnd()
			: rawBase;
	return `${base}${suffix}`;
}

// The order of the bookmarks kept here, as X has it: the newest bookmark first, not the newest post. X says no time of
// bookmarking, so the order is learnt from the order of its answers. Pure.

/** How many posts of the kept order an answer must meet, in that order, to be known to have caught up with it. */
const MET = 3;

/**
 * How many omitted cached posts above the matched anchors a small `MET`-anchor overlap may remove. Deleting a larger
 * unmatched prefix requires a deeper ordered match (`DEEP_MET`) so re-bookmarking 3+ deep posts in a short response
 * cannot wipe the cache above their old positions.
 */
const MAX_SMALL_OMITTED = 10;
const DEEP_MET = 20;

/**
 * Maximum number of omitted cached posts allowed at the top (before the first matched anchor) or between any two
 * consecutive matched anchors during a partial (`whole: false`) refresh. Larger gaps are always preserved so deep
 * re-bookmarks or truncated responses can never wipe cached history.
 */
const MAX_BRACKET_GAP = 5;

/** The posts of `seen` that stand among each other as in `order`: a post bookmarked again has left its old place. */
function metIn(order: readonly string[], seen: readonly string[]): ReadonlySet<string> {
	const place = new Map(order.map((id, at) => [id, at]));
	const met = new Set<string>();
	let next = Number.POSITIVE_INFINITY;
	for (const id of seen.toReversed()) {
		const at = place.get(id);
		if (at === undefined || at >= next) continue;
		met.add(id);
		next = at;
	}
	return met;
}

/** Whether `met` reliably reaches into `order` without jumping over a large unmatched prefix on a thin match. */
function reliableOverlap(order: readonly string[], met: ReadonlySet<string>): boolean {
	if (met.size < Math.min(MET, order.length)) return false;
	const lowest = order.findLastIndex((id) => met.has(id));
	const omitted = lowest + 1 - met.size;
	return omitted <= MAX_SMALL_OMITTED || met.size >= DEEP_MET;
}

/** Whether `seen`, the newest bookmarks as X gives them, reaches down into `order`, so nothing between is missed. */
export const caughtUp = (order: readonly string[], seen: readonly string[]): boolean =>
	reliableOverlap(order, metIn(order, seen));

/**
 * `order` brought up to X's answer `seen`, its newest bookmarks (`whole`: all of them). Within what the answer covers,
 * X decides: new ones come in where it has them, and ones it leaves out are bookmarks no more, but for those it says it
 * can't show now (`unavailable`). For partial refreshes (`whole: false`), omitted posts are only removed inside small,
 * reliably bracketed gaps (`<= MAX_BRACKET_GAP`) so deep re-bookmarks or truncated pages never wipe cached history.
 */
export function withNewest(
	order: readonly string[],
	seen: readonly string[],
	{ unavailable, whole }: { readonly unavailable: ReadonlySet<string>; readonly whole: boolean },
): string[] {
	const rawMet = metIn(order, seen);
	const met = whole || reliableOverlap(order, rawMet) ? rawMet : new Set<string>();
	const inSeen = new Set(seen);
	const metPositions: number[] = [];
	order.forEach((id, at) => {
		if (met.has(id)) metPositions.push(at);
	});
	const lowest = metPositions.at(-1) ?? -1;
	// An answer that never reached the kept order says nothing about it.
	const covered = whole ? order.length : lowest + 1;
	// In a partial refresh, only positions in a small bracketed gap (or small top gap) may be dropped as unbookmarked.
	const droppable = (at: number): boolean => {
		if (whole) return true;
		if (at >= covered) return false;
		const first = metPositions[0];
		if (first === undefined) return false;
		if (at < first) return first <= MAX_BRACKET_GAP;
		// Find the two consecutive matched anchors bracketing `at`.
		let prev = first;
		for (let i = 1; i < metPositions.length; i += 1) {
			const next = metPositions[i]!;
			if (at < next) return next - prev - 1 <= MAX_BRACKET_GAP;
			prev = next;
		}
		return false;
	};
	const after = new Map<string | undefined, string[]>();
	// Keep an unavailable prefix just below X's confirmed head when the answer starts with an existing bookmark.
	const head = seen[0];
	let anchor = head !== undefined && met.has(head) ? head : undefined;
	const below: string[] = [];
	order.forEach((id, at) => {
		if (met.has(id)) anchor = id;
		else if (!inSeen.has(id)) {
			if (at < covered && unavailable.has(id)) after.set(anchor, [...(after.get(anchor) ?? []), id]);
			else if (!droppable(at)) below.push(id);
		}
	});
	const answer = unique(seen);
	const first = answer.findIndex((id) => met.has(id));
	const above = first < 0 ? answer : answer.slice(0, first);
	return [
		...above,
		...(after.get(undefined) ?? []),
		...answer.slice(above.length).flatMap((id) => [id, ...(after.get(id) ?? [])]),
		...below,
	];
}

/** `order` with X's next older bookmarks `seen` below it; those already in it keep their place. */
export function withOlder(order: readonly string[], seen: readonly string[]): string[] {
	const kept = new Set(order);
	return [...order, ...unique(seen).filter((id) => !kept.has(id))];
}

/** A rank per post of `order`, the first the highest, changing as few of `before`'s as it takes. */
export function ranksOf(order: readonly string[], before: ReadonlyMap<string, number>): ReadonlyMap<string, number> {
	const ranks = new Map<string, number>();
	// Older ones go below everything ranked before, in one step, so their neighbours above keep theirs.
	const lastKept = order.findLastIndex((id) => before.has(id));
	const lowest = lastKept < 0 ? 0 : before.get(order[lastKept]!)!;
	for (const [at, id] of order.slice(lastKept + 1).entries()) ranks.set(id, lowest - at - 1);
	let under = lastKept < 0 ? undefined : lowest - 1;
	for (const id of order.slice(0, lastKept + 1).toReversed()) {
		const had = before.get(id);
		const rank = under === undefined || (had !== undefined && had > under) ? (had ?? 0) : under + 1;
		ranks.set(id, rank);
		under = rank;
	}
	return ranks;
}

/** How many bookmarks to ask X for on page `pageIndex` of an incremental catch-up (`hasKept`), or initial load. */
export function pageSizeFor(hasKept: boolean, pageIndex: number): number {
	if (!hasKept) return 50;
	if (pageIndex === 0) return 5;
	if (pageIndex === 1) return 20;
	return 100;
}

const unique = (ids: readonly string[]): string[] => [...new Set(ids)];

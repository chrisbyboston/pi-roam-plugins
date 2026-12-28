// The kept order against X's, over many random histories: after a look at what is new, the kept order is X's own,
// and short/truncated pages never wipe older cached bookmarks.

import assert from "node:assert/strict";
import { test } from "node:test";
import { caughtUp, pageSizeFor, ranksOf, withNewest, withOlder } from "../order.ts";

/** A repeatable source of numbers below `n`. */
function dice(seed: number) {
	let state = seed;
	return (n: number) => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return Math.floor((state / 2_147_483_648) * n);
	};
}

/** The order the ranks make, the highest first. */
const byRank = (ranks: ReadonlyMap<string, number>) => [...ranks].sort((a, b) => b[1] - a[1]).map(([id]) => id);

/** X's newest bookmarks walked with the growing page schedule until caught up with `kept`. */
function lookGrowing(xs: readonly string[], kept: readonly string[]) {
	let page = 0;
	let count = pageSizeFor(kept.length > 0, page);
	let seen = xs.slice(0, count);
	while (seen.length < xs.length && !caughtUp(kept, seen)) {
		page += 1;
		count += pageSizeFor(kept.length > 0, page);
		seen = xs.slice(0, count);
	}
	return { seen, whole: seen.length === xs.length };
}

test("property: after every growing look the kept order is X's, as far as it has been read, and few ranks change", () => {
	for (let seed = 1; seed <= 400; seed += 1) {
		const roll = dice(seed);
		let made = 0;
		const fresh = () => {
			made += 1;
			return `p${made}`;
		};
		let xs = Array.from({ length: 10 + roll(290) }, fresh);
		let kept = xs.slice(0, 50);
		let ranks = ranksOf(kept, new Map());
		assert.deepEqual(byRank(ranks), kept);
		for (let step = 0; step < 12; step += 1) {
			const depth = kept.length;
			// What a person does between two looks: bookmarks, takes some back, bookmarks one again.
			for (let act = roll(5); act > 0; act -= 1) {
				const at = roll(Math.min(xs.length, 15));
				if (roll(3) > 0 || xs.length < 30) xs = [fresh(), ...xs];
				else if (roll(2) === 0) xs = xs.toSpliced(at, 1);
				else xs = [xs[at]!, ...xs.toSpliced(at, 1)];
			}
			const { seen } = lookGrowing(xs, kept);
			// Incremental looks pass whole: false so older bookmarks are preserved even if X stops paginating early.
			const next = withNewest(kept, seen, { unavailable: new Set(), whole: false });
			assert.deepEqual(next.slice(0, seen.length), seen, `seed ${seed}, step ${step}: prefix matches X`);
			assert.equal(new Set(next).size, next.length, "no duplicate ids");
			assert.ok(next.length >= Math.min(depth - 5, xs.length), "nothing kept is lost");
			const before = ranks;
			ranks = ranksOf(next, before);
			assert.deepEqual(byRank(ranks), next);
			const moved = [...ranks].filter(([id, rank]) => before.has(id) && before.get(id) !== rank);
			assert.ok(moved.length <= 6 + (depth - next.length), `${moved.length} ranks changed`);
			kept = next;
			if (roll(4) === 0 && kept.length < xs.length) {
				kept = withOlder(kept, xs.slice(kept.length, kept.length + 100));
				assert.equal(new Set(kept).size, kept.length);
				const older = ranksOf(kept, ranks);
				for (const [id, rank] of ranks) assert.equal(older.get(id), rank, "older ones move nobody");
				ranks = older;
				assert.deepEqual(byRank(ranks), kept);
			}
		}
	}
});

test("property: truncated pages omitting next_token (X short-page bug) never wipe older cached bookmarks", () => {
	for (let seed = 1; seed <= 200; seed += 1) {
		const roll = dice(seed + 10_000);
		const kept = Array.from({ length: 40 + roll(160) }, (_, i) => `old-${i}`);
		const added = Array.from({ length: roll(12) }, (_, i) => `new-${i}`);
		const full = [...added, ...kept];
		// X returns an arbitrarily truncated prefix (0..25 items) with no next_token.
		const truncated = full.slice(0, roll(26));
		const next = withNewest(kept, truncated, { unavailable: new Set(), whole: false });
		// Every original older bookmark must survive.
		for (const id of kept) assert.ok(next.includes(id), `seed ${seed}: lost ${id}`);
		// Every newly returned bookmark must appear at the top in X's exact order.
		assert.deepEqual(next.slice(0, truncated.length), truncated, `seed ${seed}: top order preserved`);
		assert.equal(new Set(next).size, next.length, "no duplicates");
	}
});

test("growing page schedule saves resources on 1-2 new bookmarks compared to fixed 20", () => {
	const kept = Array.from({ length: 100 }, (_, i) => `old-${i}`);
	for (const addedCount of [1, 2]) {
		const xs = [...Array.from({ length: addedCount }, (_, i) => `new-${i}`), ...kept];
		const { seen } = lookGrowing(xs, kept);
		assert.equal(seen.length, 5, `added=${addedCount} catches up in a single 5-item page`);
	}
	assert.equal(pageSizeFor(false, 0), 50);
	assert.equal(pageSizeFor(true, 0), 5);
	assert.equal(pageSizeFor(true, 1), 20);
	assert.equal(pageSizeFor(true, 2), 100);
});

test("a post X can't show now keeps its place; one it leaves out goes; what lies below the answer stays", () => {
	const kept = ["a", "b", "c", "d", "e", "f", "g"];
	const now = { unavailable: new Set(["c"]), whole: false };
	assert.deepEqual(withNewest(kept, ["n", "a", "d", "e"], now), ["n", "a", "c", "d", "e", "f", "g"]);
	assert.deepEqual(withNewest(kept, ["n", "b", "d", "e"], { ...now, unavailable: new Set(["a"]) }), [
		"n",
		"a",
		"b",
		"d",
		"e",
		"f",
		"g",
	]);
	assert.deepEqual(withNewest(kept, ["a", "b", "c"], { unavailable: new Set(), whole: true }), ["a", "b", "c"]);
	assert.deepEqual(withNewest(kept, [], { unavailable: new Set(), whole: true }), []);
});

test("a deep re-bookmarked post in a truncated response never wipes cached bookmarks above its old place", () => {
	const kept = Array.from({ length: 150 }, (_, i) => `old-${i}`);
	// User re-bookmarked old-140 along with 4 brand-new saves, and X truncated after 5 posts.
	const truncated = ["new-1", "new-2", "new-3", "new-4", "old-140"];
	const next = withNewest(kept, truncated, { unavailable: new Set(), whole: false });
	assert.equal(next.length, 154, "all 150 cached bookmarks survive plus 4 new ones");
	assert.deepEqual(next.slice(0, 5), truncated);
	assert.equal(next[5], "old-0");
	assert.equal(next.filter((id) => id === "old-140").length, 1, "no duplicate");
});

test("three deep re-bookmarked posts in a short response never wipe the large prefix above them", () => {
	const kept = Array.from({ length: 150 }, (_, i) => `old-${i}`);
	// Two new saves plus three deep re-bookmarks (old-140..142) in a 5-post page.
	const short = ["new-1", "new-2", "old-140", "old-141", "old-142"];
	assert.equal(caughtUp(kept, short), false, "3 deep matches skipping 140 posts is not reliable catch-up");
	const next = withNewest(kept, short, { unavailable: new Set(), whole: false });
	assert.equal(next.length, 152, "all 150 cached bookmarks survive plus 2 new ones");
	assert.deepEqual(next.slice(0, 5), short);
	assert.equal(next[5], "old-0");
	assert.equal(new Set(next).size, next.length, "no duplicates");
});

test("re-bookmarking the very last three posts of 150 never wipes the 147 cached bookmarks above them", () => {
	const kept = Array.from({ length: 150 }, (_, i) => `old-${i}`);
	const tail = ["new-1", "new-2", "old-147", "old-148", "old-149"];
	assert.equal(caughtUp(kept, tail), false);
	const next = withNewest(kept, tail, { unavailable: new Set(), whole: false });
	assert.equal(next.length, 152, "all 150 cached bookmarks survive plus 2 new ones");
	assert.deepEqual(next.slice(0, 5), tail);
	assert.equal(next[5], "old-0");
});

test("two-stage partial refresh ending in deep re-bookmarks preserves middle history without burying new posts", () => {
	const prefix = Array.from({ length: 25 }, (_, i) => `pre-${i}`);
	const old = Array.from({ length: 250 }, (_, i) => `old-${i}`);
	const kept = [...prefix, ...old];
	const extraNew = Array.from({ length: 97 }, (_, i) => `mid-${i}`);
	// Previously fetched 25 prefix items + 97 new + 3 deep re-bookmarks (old-247..249).
	const seen = [...prefix, ...extraNew, "old-247", "old-248", "old-249"];
	const next = withNewest(kept, seen, { unavailable: new Set(), whole: false });
	assert.equal(next.length, 275 + 97, "all 247 middle bookmarks survive");
	assert.deepEqual(
		next.slice(0, seen.length),
		seen,
		"X's returned prefix stays intact at the top (mid-0 at index 25)",
	);
	assert.equal(next[25], "mid-0");
	for (const id of old) assert.ok(next.includes(id), `preserved ${id}`);

	// Removing 6 top bookmarks moves the preserved uncertain items below X's returned head rather than hiding the new top.
	const afterSixRemoved = withNewest(old, old.slice(6, 26), { unavailable: new Set(), whole: false });
	assert.equal(afterSixRemoved[0], "old-6");
});

test("an answer that never reaches the kept order takes nothing away", () => {
	const kept = ["a", "b", "c", "d"];
	assert.equal(caughtUp(kept, ["x", "y"]), false);
	assert.deepEqual(withNewest(kept, ["x", "y"], { unavailable: new Set(), whole: false }), ["x", "y", ...kept]);
	// Bookmarked again, a deep one at the top must not take the ones between with it.
	assert.equal(caughtUp([...kept, "e", "f"], ["f", "a"]), false);
});

test("the newest confirmed save stays above unavailable cached entries without losing them", () => {
	for (let gap = 1; gap <= 30; gap++) {
		const hidden = Array.from({ length: gap }, (_, i) => `hidden-${i}`);
		const shown = Array.from({ length: 25 }, (_, i) => `confirmed-${i}`);
		const before = [...hidden, ...shown, "older"];
		const options = { unavailable: new Set(hidden), whole: false };
		const next = withNewest(before, shown, options);
		assert.equal(next[0], shown[0]);
		assert.deepEqual(
			next.filter((id) => !options.unavailable.has(id)),
			[...shown, "older"],
		);
		assert.deepEqual(
			next.filter((id) => options.unavailable.has(id)),
			hidden,
		);
		assert.deepEqual(withNewest(next, shown, options), next);
	}
});

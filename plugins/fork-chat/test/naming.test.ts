import assert from "node:assert/strict";
import { test } from "node:test";
import { baseNameOf, nextForkName } from "../naming.ts";

/** Deterministic Mulberry32 PRNG so property tests are reproducible with zero external deps. */
function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randomInt(rng: () => number, min: number, max: number): number {
	return min + Math.floor(rng() * (max - min + 1));
}

function randomBase(rng: () => number): string {
	const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -_";
	const len = randomInt(rng, 1, 24);
	let out = "";
	for (let i = 0; i < len; i += 1) out += alphabet[randomInt(rng, 0, alphabet.length - 1)];
	return out.trim() || "Chat";
}

test("baseNameOf strips positive integer iterator suffix", () => {
	assert.equal(baseNameOf("Fix login"), "Fix login");
	assert.equal(baseNameOf("Fix login (1)"), "Fix login");
	assert.equal(baseNameOf("Fix login (12)"), "Fix login");
	assert.equal(baseNameOf("Fix login (0)"), "Fix login (0)");
	assert.equal(baseNameOf("Fix login (draft)"), "Fix login (draft)");
});

test("nextForkName appends (1) and increments past existing siblings", () => {
	assert.equal(nextForkName("Fix login", ["Fix login"]), "Fix login (1)");
	assert.equal(nextForkName("Fix login", ["Fix login", "Fix login (1)"]), "Fix login (2)");
	assert.equal(nextForkName("Fix login (1)", ["Fix login", "Fix login (1)"]), "Fix login (2)");
	assert.equal(nextForkName("Fix login", ["Fix login", "Fix login (1)", "Fix login (3)"]), "Fix login (2)");
	assert.equal(nextForkName("   ", []), "Chat (1)");
});

test("property: nextForkName paired invariants (unique, smallest free iterator, bounded, idempotent base)", () => {
	const rng = mulberry32(0xf04c_c4a7);
	for (let trial = 0; trial < 300; trial += 1) {
		const rawBase = randomBase(rng);
		const stripped = baseNameOf(rawBase);
		const sourceSuffix = rng() < 0.5 ? "" : ` (${randomInt(rng, 1, 20)})`;
		const sourceName = `${stripped}${sourceSuffix}`;

		const siblings: string[] = [];
		const siblingCount = randomInt(rng, 0, 25);
		for (let i = 0; i < siblingCount; i += 1) {
			const pick = rng();
			if (pick < 0.6) siblings.push(`${stripped} (${randomInt(rng, 1, 15)})`);
			else if (pick < 0.8) siblings.push(`${stripped} (0)`);
			else siblings.push(randomBase(rng));
		}

		const siblingSet = new Set(siblings);
		const maxLength = randomInt(rng, 16, 200);
		const result = nextForkName(sourceName, siblings, maxLength);

		// 1. Always bounded to maxLength.
		assert.ok(result.length <= maxLength, `length ${result.length} > ${maxLength}: ${JSON.stringify(result)}`);

		// 2. Always ends with " (N)" where N is a positive integer.
		const match = / \((\d+)\)$/.exec(result);
		assert.ok(match !== null, `missing (N) suffix on ${JSON.stringify(result)}`);
		const n = Number(match[1]);
		assert.ok(Number.isSafeInteger(n) && n >= 1, `invalid iterator ${n} in ${JSON.stringify(result)}`);

		// 3. When base fits untruncated: never collides, picks smallest free N, and baseNameOf round-trips.
		if (stripped.length + ` (${n})`.length <= maxLength) {
			assert.equal(siblingSet.has(result), false, `collision with sibling: ${JSON.stringify(result)}`);
			for (let k = 1; k < n; k += 1) {
				assert.equal(
					siblingSet.has(`${stripped} (${k})`),
					true,
					`skipped smaller free iterator (${k}) for ${JSON.stringify(result)}`,
				);
			}
			assert.equal(baseNameOf(result), stripped);
			assert.equal(baseNameOf(baseNameOf(result)), baseNameOf(result));
		}
	}
});

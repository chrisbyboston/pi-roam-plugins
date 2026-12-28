// Seeded property-based tests for pure Sidequest lineage and sidebar nesting invariants.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { EntryId } from "@earendil-works/pi-durable";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ancestorsOf,
	type LineageEdge,
	lineageFieldsForChild,
	makeSnippet,
	sidebarNesting,
	unpromotedDescendants,
} from "../lineage.ts";

/** Deterministic Mulberry32 PRNG so every failure is reproducible by seed. */
function makeRng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const sid = (id: string) => id as SessionId;
const conv = (id: string) => id as ConversationKey;
const eid = (id: number) => id as EntryId;

function makeEdge(overrides: Partial<LineageEdge> & { session: SessionId; parentSession: SessionId }): LineageEdge {
	return {
		parentConversation: conv("1"),
		parentEntryId: eid(1),
		parentTimestamp: 1000,
		rootSession: overrides.parentSession,
		rootConversation: conv("1"),
		rootEntryId: eid(1),
		depth: 1,
		promoted: false,
		createdAt: 1,
		...overrides,
	};
}

function generateTree(rng: () => number, count: number): { root: SessionId; edges: LineageEdge[] } {
	const root = sid("root");
	const nodes: SessionId[] = [root];
	const bySession = new Map<SessionId, LineageEdge>();
	const edges: LineageEdge[] = [];
	for (let i = 1; i <= count; i += 1) {
		const parent = nodes[Math.floor(rng() * nodes.length)]!;
		const session = sid(`s${i}`);
		const cutoff = eid(1 + Math.floor(rng() * 50));
		const sourceConv = conv(String(1 + Math.floor(rng() * 3)));
		const fields = lineageFieldsForChild({
			parentEdge: bySession.get(parent),
			sourceSession: parent,
			sourceConversation: sourceConv,
			cutoff,
		});
		const edge: LineageEdge = {
			session,
			parentSession: parent,
			parentConversation: sourceConv,
			parentEntryId: cutoff,
			parentTimestamp: 1000 + i * 100,
			rootSession: fields.rootSession,
			rootConversation: fields.rootConversation,
			rootEntryId: fields.rootEntryId,
			depth: fields.depth,
			promoted: rng() < 0.25,
			createdAt: i,
		};
		nodes.push(session);
		bySession.set(session, edge);
		edges.push(edge);
	}
	return { root, edges };
}

test("property: lineageFieldsForChild preserves root origin and increments depth monotonically", () => {
	const rng = makeRng(0x1234abcd);
	for (let trial = 0; trial < 100; trial += 1) {
		const { root, edges } = generateTree(rng, 25);
		const bySession = new Map(edges.map((e) => [e.session, e]));
		for (const edge of edges) {
			assert.equal(edge.rootSession, root, "every descendant traces back to the same root");
			const chain = ancestorsOf(bySession, edge.session);
			assert.equal(chain.length, edge.depth, "chain length equals depth");
			assert.equal(chain.at(-1)?.session, edge.session, "chain ends at self");
			assert.equal(chain[0]?.parentSession, root, "chain begins directly under root");
			assert.equal(edge.rootEntryId, chain[0]!.parentEntryId, "rootEntryId matches first branch point");
			assert.equal(
				edge.rootConversation,
				chain[0]!.parentConversation,
				"rootConversation matches first branch point",
			);
			for (let i = 1; i < chain.length; i += 1) {
				assert.equal(chain[i]!.parentSession, chain[i - 1]!.session, "chain edges connect in order");
				assert.equal(chain[i]!.depth, chain[i - 1]!.depth + 1, "depth increments by 1 per hop");
			}
		}
	}
});

test("ancestorsOf terminates cleanly on synthetic cycles", () => {
	const a = makeEdge({ session: sid("a"), parentSession: sid("b") });
	const b = makeEdge({ session: sid("b"), parentSession: sid("a") });
	const map = new Map([
		[a.session, a],
		[b.session, b],
	]);
	const chain = ancestorsOf(map, sid("a"));
	assert.equal(chain.length, 2);
	assert.deepEqual(
		chain.map((e) => e.session),
		[sid("b"), sid("a")],
	);
});

test("property: unpromotedDescendants matches unpromoted reachability and stops strictly at promoted nodes", () => {
	const rng = makeRng(0xc0ffee42);
	for (let trial = 0; trial < 120; trial += 1) {
		const { root, edges } = generateTree(rng, 25);
		const bySession = new Map(edges.map((e) => [e.session, e]));
		const candidates = [root, ...edges.map((e) => e.session)];
		const start = candidates[Math.floor(rng() * candidates.length)]!;

		const actual = unpromotedDescendants(edges, start);
		const actualIds = new Set(actual.map((e) => e.session));

		// No duplicates, never includes start, never includes promoted rows.
		assert.equal(actualIds.size, actual.length, "no duplicate descendants");
		assert.equal(actualIds.has(start), false, "never includes self");
		for (const row of actual) {
			assert.equal(row.promoted, false, "never includes promoted node");
		}

		// Differential oracle: walk upward from every node to `start`.
		for (const row of edges) {
			let cur: LineageEdge | undefined = row;
			let reachesWithoutPromoted = false;
			const seen = new Set<SessionId>();
			while (cur !== undefined && !seen.has(cur.session)) {
				seen.add(cur.session);
				if (cur.promoted) break;
				if (cur.parentSession === start) {
					reachesWithoutPromoted = true;
					break;
				}
				cur = bySession.get(cur.parentSession);
			}
			assert.equal(actualIds.has(row.session), reachesWithoutPromoted, `mismatch for ${row.session} from ${start}`);
		}

		// Every returned node's parent is either `start` or appeared earlier (topological order).
		const seenBefore = new Set<SessionId>([start]);
		for (const row of actual) {
			assert.equal(seenBefore.has(row.parentSession), true, "parent appears before child");
			seenBefore.add(row.session);
		}
	}
});

test("property: sidebarNesting never hides promoted rows or orphans unpromoted rows without a visible ancestor", () => {
	const rng = makeRng(0xbad5eed1);
	for (let trial = 0; trial < 120; trial += 1) {
		const { root, edges } = generateTree(rng, 25);
		const present = new Set<SessionId>();
		if (rng() < 0.8) present.add(root);
		for (const edge of edges) {
			if (rng() < 0.6) present.add(edge.session);
		}

		// Some were moved to another workspace than their parent's.
		const rows = edges.map((edge) => ({ ...edge, beside: rng() < 0.85 }));
		const { hidden, childrenByParent, portalParents } = sidebarNesting(rows, present);
		const bySession = new Map(rows.map((e) => [e.session, e]));

		for (const edge of rows) {
			if (edge.promoted || !edge.beside) {
				assert.equal(hidden.has(edge.session), false, "promoted and moved rows are never hidden");
			}
			if (hidden.has(edge.session)) {
				// Must reach a visible ancestor without crossing a promoted edge.
				let parent = edge.parentSession;
				let found = false;
				while (true) {
					if (present.has(parent)) {
						found = true;
						break;
					}
					const up = bySession.get(parent);
					if (up === undefined || up.promoted || !up.beside) break;
					parent = up.parentSession;
				}
				assert.equal(found, true, `hidden node ${edge.session} must have a visible ancestor`);
			}
		}

		// Portal parents are always in DOM and never themselves hidden.
		for (const parentId of portalParents) {
			assert.equal(present.has(parentId), true);
			assert.equal(hidden.has(parentId), false);
			assert.ok((childrenByParent.get(parentId)?.length ?? 0) > 0);
		}

		// Children are sorted deterministically by createdAt, then session.
		for (const list of childrenByParent.values()) {
			for (let i = 1; i < list.length; i += 1) {
				const prev = list[i - 1]!;
				const cur = list[i]!;
				assert.ok(
					prev.createdAt < cur.createdAt || (prev.createdAt === cur.createdAt && prev.session <= cur.session),
				);
			}
		}
	}
});

test("makeSnippet collapses whitespace and respects maxLength", () => {
	assert.equal(makeSnippet("  hello\n\n\tworld  ", 20), "hello world");
	const long = makeSnippet("word ".repeat(60), 40);
	assert.ok(long.length <= 40);
	assert.ok(long.endsWith("…"));
});

test("makeSnippet leaves out what only Markdown draws: marks, links' addresses, code blocks and tables", () => {
	const answer = [
		"## Retry **with backoff**",
		"",
		"See [the `docs`](https://example.com/a_b):",
		"",
		"| Response | Retry? |",
		"| --- | :-: |",
		"| 5xx | Yes |",
		"",
		"```ts",
		"const x = 1;",
		"```",
		"1. First, `Retry-After`",
	].join("\n");
	assert.equal(makeSnippet(answer), "Retry with backoff See the docs: First, Retry-After");
	// An answer cut off in a code block, and a line of dashes: no text of theirs, and no time lost on them.
	assert.equal(makeSnippet("Before\n```\nopen"), "Before");
	const started = performance.now();
	makeSnippet(`${"- ".repeat(50_000)}x`);
	assert.ok(performance.now() - started < 1_000);
});

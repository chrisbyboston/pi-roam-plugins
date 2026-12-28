// Seeded property-based tests for pure Sidequest lineage and horizontal column-strip invariants.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { EntryId } from "@earendil-works/pi-durable";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ancestorsOf,
	type ColumnRef,
	insertColumnAfter,
	type LineageEdge,
	lineageFieldsForChild,
	makeSnippet,
	removeColumn,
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
			assert.equal(edge.rootConversation, chain[0]!.parentConversation, "rootConversation matches first branch point");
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
	assert.deepEqual(chain.map((e) => e.session), [sid("b"), sid("a")]);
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

		const { hidden, childrenByParent, portalParents } = sidebarNesting(edges, present);
		const bySession = new Map(edges.map((e) => [e.session, e]));

		for (const edge of edges) {
			if (edge.promoted) {
				assert.equal(hidden.has(edge.session), false, "promoted rows are never hidden");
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
					if (up === undefined || up.promoted) break;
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
				assert.ok(prev.createdAt < cur.createdAt || (prev.createdAt === cur.createdAt && prev.session <= cur.session));
			}
		}
	}
});

test("property: insertColumnAfter places child immediately after parent with zero duplicates, removeColumn restores focus", () => {
	const rng = makeRng(0x51de0001);
	for (let trial = 0; trial < 80; trial += 1) {
		let columns: readonly ColumnRef[] = [];
		let focusedId: string | undefined;
		const sessions = new Set<SessionId>();

		for (let step = 0; step < 30; step += 1) {
			const op = rng();
			if (op < 0.7) {
				const existingSessions = [...sessions];
				const afterSession =
					existingSessions.length > 0 && rng() < 0.75
						? existingSessions[Math.floor(rng() * existingSessions.length)]!
						: null;
				const isDraft = rng() < 0.3;
				const col: ColumnRef = isDraft
					? { kind: "draft", id: `d${step}`, parentSession: afterSession ?? sid("root") }
					: {
							kind: "session",
							id: `col-${step}`,
							session: rng() < 0.2 && existingSessions.length > 0
								? existingSessions[Math.floor(rng() * existingSessions.length)]!
								: sid(`sq-${step}`),
							parentSession: afterSession ?? sid("root"),
						};
				const beforeSessions = columns.filter((c) => c.kind === "session").map((c) => c.session);
				const res = insertColumnAfter(columns, afterSession, col);
				const afterSessions = res.columns.filter((c) => c.kind === "session").map((c) => c.session);

				// No duplicate session columns or duplicate ids.
				assert.equal(new Set(afterSessions).size, afterSessions.length, "no duplicate session columns");
				assert.equal(new Set(res.columns.map((c) => c.id)).size, res.columns.length, "no duplicate column ids");

				if (col.kind === "session" && beforeSessions.includes(col.session)) {
					assert.deepEqual(res.columns, columns, "reopening an open session does not duplicate or reorder");
				} else if (afterSession !== null && columns.some((c) => c.kind === "session" && c.session === afterSession)) {
					const pIdx = columns.findIndex((c) => c.kind === "session" && c.session === afterSession);
					assert.equal(res.columns[pIdx + 1]?.id, col.id, "child inserts immediately after parent column");
				}

				columns = res.columns;
				focusedId = res.focusedId;
				if (col.kind === "session") sessions.add(col.session);
				assert.ok(columns.some((c) => c.id === focusedId), "focusedId always points to an open column");
			} else if (columns.length > 0) {
				const victim = columns[Math.floor(rng() * columns.length)]!;
				const victimIdx = columns.findIndex((c) => c.id === victim.id);
				const res = removeColumn(columns, focusedId, victim.id);
				assert.equal(res.columns.length, columns.length - 1);
				assert.equal(res.columns.some((c) => c.id === victim.id), false);
				if (res.columns.length === 0) {
					assert.equal(res.focusedId, undefined);
				} else {
					assert.ok(res.columns.some((c) => c.id === res.focusedId));
					if (focusedId === victim.id) {
						const expected = res.columns[victimIdx - 1] ?? res.columns[victimIdx];
						assert.equal(res.focusedId, expected?.id, "closing focused column restores left neighbor, else right");
					}
				}
				columns = res.columns;
				focusedId = res.focusedId;
				if (victim.kind === "session") sessions.delete(victim.session);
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

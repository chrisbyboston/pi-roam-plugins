// Pure lineage graph helpers for Sidequests.
// Extracted from server and React facets so invariants are directly unit- and property-tested.

import type { EntryId } from "@earendil-works/pi-durable";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

/** Minimal lineage edge stored per sidequest session. */
export type LineageEdge = {
	readonly session: SessionId;
	readonly parentSession: SessionId;
	readonly parentConversation: ConversationKey;
	readonly parentEntryId: EntryId;
	readonly parentTimestamp: number;
	readonly parentSnippet?: string | undefined;
	readonly rootSession: SessionId;
	readonly rootConversation: ConversationKey;
	readonly rootEntryId: EntryId;
	readonly depth: number;
	readonly promoted: boolean;
	readonly createdAt: number;
};

/** Compute `root*` and `depth` for a new child spawned from `sourceSession` at `cutoff`. */
export function lineageFieldsForChild(input: {
	readonly parentEdge: Pick<LineageEdge, "rootSession" | "rootConversation" | "rootEntryId" | "depth"> | undefined;
	readonly sourceSession: SessionId;
	readonly sourceConversation: ConversationKey;
	readonly cutoff: EntryId;
}): {
	readonly rootSession: SessionId;
	readonly rootConversation: ConversationKey;
	readonly rootEntryId: EntryId;
	readonly depth: number;
} {
	if (input.parentEdge === undefined) {
		return {
			rootSession: input.sourceSession,
			rootConversation: input.sourceConversation,
			rootEntryId: input.cutoff,
			depth: 1,
		};
	}
	return {
		rootSession: input.parentEdge.rootSession,
		rootConversation: input.parentEdge.rootConversation,
		rootEntryId: input.parentEdge.rootEntryId,
		depth: input.parentEdge.depth + 1,
	};
}

/**
 * Return the lineage chain ordered from the topmost reachable ancestor down to `sessionId` itself.
 * Guards against cycles defensively (even though creation only ever links to older sessions).
 */
export function ancestorsOf<T extends Pick<LineageEdge, "session" | "parentSession">>(
	bySession: ReadonlyMap<SessionId, T>,
	sessionId: SessionId,
): readonly T[] {
	const chain: T[] = [];
	const seen = new Set<SessionId>();
	let current: SessionId | undefined = sessionId;
	while (current !== undefined && !seen.has(current)) {
		seen.add(current);
		const record = bySession.get(current);
		if (record === undefined) break;
		chain.push(record);
		current = record.parentSession;
	}
	return chain.reverse();
}

/**
 * Return all unpromoted descendants of `parentSession` (BFS order, parents before children),
 * stopping recursion at any node where `promoted === true`.
 * Thus promoting SQ1 shields both SQ1 and any unpromoted sidequests spawned under SQ1.
 */
export function unpromotedDescendants<T extends Pick<LineageEdge, "session" | "parentSession" | "promoted">>(
	records: readonly T[],
	parentSession: SessionId,
): readonly T[] {
	const childrenByParent = new Map<SessionId, T[]>();
	for (const row of records) {
		let bucket = childrenByParent.get(row.parentSession);
		if (bucket === undefined) {
			bucket = [];
			childrenByParent.set(row.parentSession, bucket);
		}
		bucket.push(row);
	}
	const result: T[] = [];
	const visited = new Set<SessionId>([parentSession]);
	const queue: SessionId[] = [parentSession];
	while (queue.length > 0) {
		const current = queue.shift()!;
		const children = childrenByParent.get(current);
		if (children === undefined) continue;
		for (const child of children) {
			if (visited.has(child.session)) continue;
			visited.add(child.session);
			if (child.promoted) continue;
			result.push(child);
			queue.push(child.session);
		}
	}
	return result;
}

/**
 * Compute which unpromoted sidequest rows should be nested in a sidebar section given the set
 * of session ids directly rendered in that section (`presentInDom`).
 *
 * A sidequest is hidden from the flat list and nested under its nearest visible ancestor when walking
 * up its unpromoted parents reaches a session in `presentInDom`. Promoted rows, and those moved to another workspace
 * than their parent's (not `beside` it), are never hidden, and
 * unpromoted rows whose parent chain does not reach a visible row remain shown at the flat level so
 * nothing ever vanishes from the sidebar.
 */
export function sidebarNesting<
	T extends Pick<LineageEdge, "session" | "parentSession" | "promoted" | "createdAt"> & { readonly beside: boolean },
>(
	records: readonly T[],
	presentInDom: ReadonlySet<SessionId>,
): {
	/** Sidequest session IDs whose flat `<li data-coding-item>` row should be hidden in the section. */
	readonly hidden: ReadonlySet<SessionId>;
	/** Direct unpromoted children keyed by parent session ID, sorted oldest first. */
	readonly childrenByParent: ReadonlyMap<SessionId, readonly T[]>;
	/** Direct portal hosts (sessions present in the DOM that have at least one visible unpromoted child). */
	readonly portalParents: readonly SessionId[];
} {
	const bySession = new Map<SessionId, T>();
	for (const row of records) bySession.set(row.session, row);

	const reachesVisibleRoot = (row: T): boolean => {
		const seen = new Set<SessionId>([row.session]);
		let parent: SessionId = row.parentSession;
		while (!seen.has(parent)) {
			seen.add(parent);
			if (presentInDom.has(parent)) return true;
			const parentRow = bySession.get(parent);
			if (parentRow === undefined || parentRow.promoted || !parentRow.beside) return false;
			parent = parentRow.parentSession;
		}
		return false;
	};

	const hidden = new Set<SessionId>();
	const childrenByParent = new Map<SessionId, T[]>();
	for (const row of records) {
		if (row.promoted || !row.beside || !reachesVisibleRoot(row)) continue;
		hidden.add(row.session);
		let bucket = childrenByParent.get(row.parentSession);
		if (bucket === undefined) {
			bucket = [];
			childrenByParent.set(row.parentSession, bucket);
		}
		bucket.push(row);
	}
	for (const list of childrenByParent.values()) {
		list.sort((a, b) => a.createdAt - b.createdAt || a.session.localeCompare(b.session));
	}
	const portalParents = [...childrenByParent.keys()].filter(
		(parent) => presentInDom.has(parent) && !hidden.has(parent),
	);
	return { hidden, childrenByParent, portalParents };
}

/**
 * An answer's opening words on one line, for the draft that starts from it and the origin link's tooltip: its Markdown
 * marks, code blocks and tables left out, since neither place draws them.
 */
export function makeSnippet(text: string, maxLength = 160): string {
	const compact = text
		.replace(/```[\s\S]*?(```|$)/g, " ")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^[ \t]*\|.*$/gm, " ")
		.replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
		.replace(/\*\*|__|`/g, "")
		.replace(/\s+/g, " ")
		.trim();
	if (compact.length <= maxLength) return compact;
	return `${compact.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

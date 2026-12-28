// Durable server-side store for Sidequest lineage (`Sidequests`, `SidequestMeta`, `WatchedParents`).
// Version 1 starts fresh with no prior stored tables in `handoff-chat`.
// Checks no caller: `HandoffService`, `SidequestView`, `SessionRemoved`, and the archive watcher authorize/coordinate.

import type { EntryId } from "@earendil-works/pi-durable";
import {
	arr,
	bool,
	eq,
	type FacetHost,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	str,
	type Tx,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SidequestStatus } from "./contract.ts";
import { handoffChatPlugin } from "./plugin.ts";

const META_SLOT = "meta";
const PAGE_SIZE = 500;

export const SidequestRecord = obj({
	session: SessionId,
	name: str(),
	parentWorkspace: WorkspaceId,
	parentSession: SessionId,
	parentConversation: ConversationKey,
	parentEntryId: int<EntryId>({ min: 1 }),
	parentTimestamp: int({ min: 0 }),
	parentSnippet: str(),
	rootSession: SessionId,
	rootConversation: ConversationKey,
	rootEntryId: int<EntryId>({ min: 1 }),
	depth: int({ min: 1 }),
	promoted: bool(),
	promotedAt: union([int({ min: 0 }), nul()]),
	status: SidequestStatus,
	createdAt: int({ min: 0 }),
	/** Non-empty when created from a client retry key (scoped to `createdBy`). */
	clientRequestId: str(),
	createdBy: str(),
});

export type SidequestRecord = {
	readonly session: SessionId;
	readonly name: string;
	readonly parentWorkspace: WorkspaceId;
	readonly parentSession: SessionId;
	readonly parentConversation: ConversationKey;
	readonly parentEntryId: EntryId;
	readonly parentTimestamp: number;
	readonly parentSnippet: string;
	readonly rootSession: SessionId;
	readonly rootConversation: ConversationKey;
	readonly rootEntryId: EntryId;
	readonly depth: number;
	readonly promoted: boolean;
	readonly promotedAt: number | null;
	readonly status: "summarizing" | "ready";
	readonly createdAt: number;
	readonly clientRequestId: string;
	readonly createdBy: string;
};

const Sidequests = handoffChatPlugin.table("sidequests", {
	version: 1,
	columns: {
		session: SessionId,
		name: str(),
		parentWorkspace: WorkspaceId,
		parentSession: SessionId,
		parentConversation: str(),
		parentEntryId: int(),
		parentTimestamp: int(),
		parentSnippet: str(),
		rootSession: SessionId,
		rootConversation: str(),
		rootEntryId: int(),
		depth: int(),
		promoted: bool(),
		promotedAt: opt(int()),
		status: str(),
		createdAt: int(),
		clientRequestId: str(),
		createdBy: str(),
	},
	key: ["session"],
});

const MetaRow = obj({ slot: str(), version: int({ min: 0 }) });
const SidequestMeta = handoffChatPlugin.table("sidequest-meta", {
	version: 1,
	columns: {
		slot: str(),
		version: int(),
	},
	key: ["slot"],
});

const WatchedParentState = oneOf("live", "archived");
const WatchedParentRow = obj({
	session: SessionId,
	state: WatchedParentState,
});
const WatchedParents = handoffChatPlugin.table("watched-parents", {
	version: 1,
	columns: {
		session: SessionId,
		state: str(),
	},
	key: ["session"],
});

/** Authoritative record of sessions whose permanent deletion ran through `SessionRemoved`. */
const DeletedSessions = handoffChatPlugin.table("deleted-sessions", {
	version: 1,
	columns: {
		session: SessionId,
		deletedAt: int(),
	},
	key: ["session"],
});

export const SidequestStore = handoffChatPlugin.local("sidequest-store", {
	version: 1,
	params: {},
	members: {
		meta: queries(MetaRow, {
			one: obj({ slot: str() }),
		}),
		get: method(obj({ session: SessionId }), union([SidequestRecord, nul()])),
		findByRequest: method(obj({ createdBy: str(), clientRequestId: str() }), union([SidequestRecord, nul()])),
		all: method(obj({}), arr(SidequestRecord)),
		put: method(SidequestRecord, nul()),
		markReady: method(obj({ session: SessionId, name: str() }), union([SidequestRecord, nul()])),
		markPromoted: method(
			obj({
				session: SessionId,
				parentWorkspace: WorkspaceId,
				name: str(),
				promotedAt: int({ min: 0 }),
			}),
			union([SidequestRecord, nul()]),
		),
		/** Leaves `session` as it is, done, no longer what its request made: a retry of that makes another. */
		letGo: method(obj({ session: SessionId }), nul()),
		/** Where the session is and what it is called now: moves and renames happen outside this plugin. */
		syncPlace: method(obj({ session: SessionId, parentWorkspace: WorkspaceId, name: str() }), nul()),
		/** Tells every open directory to read again: something it shows changed that no lineage row holds. */
		touch: method(obj({}), nul()),
		remove: method(obj({ session: SessionId }), nul()),
		watchedStates: method(obj({}), arr(WatchedParentRow)),
		setWatchedState: method(obj({ session: SessionId, state: WatchedParentState }), nul()),
		pruneWatched: method(obj({ keep: arr(SessionId) }), nul()),
		recordDeleted: method(obj({ session: SessionId }), nul()),
		isDeleted: method(obj({ session: SessionId }), bool()),
	},
});

const changeListeners = new Set<() => void>();

/** Subscribe to durable lineage changes (used by the host-lifetime archive watcher). */
export function onSidequestChange(listener: () => void): () => void {
	changeListeners.add(listener);
	return () => {
		changeListeners.delete(listener);
	};
}

function notifyChange(): void {
	for (const listener of [...changeListeners]) {
		try {
			listener();
		} catch (error) {
			console.error("[handoff-chat] change listener failed:", error);
		}
	}
}

export function serveSidequestStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(SidequestStore, (_params, self) => {
		const sidequests = self.table(Sidequests);
		const meta = self.table(SidequestMeta);
		const watched = self.table(WatchedParents);
		const deleted = self.table(DeletedSessions);

		const bump = async (tx: Tx): Promise<void> => {
			const current = await tx.get(meta, { slot: META_SLOT });
			tx.put(meta, { slot: META_SLOT, version: (current?.version ?? 0) + 1 });
		};

		const toRecord = (row: Record<string, unknown>): SidequestRecord => ({
			...(row as Omit<SidequestRecord, "promotedAt">),
			promotedAt: typeof row.promotedAt === "number" ? row.promotedAt : null,
		});

		const readAll = async (tx: Tx): Promise<SidequestRecord[]> => {
			const rows: SidequestRecord[] = [];
			let after: string | undefined;
			for (;;) {
				const page = await tx.page(
					sidequests,
					query(Sidequests).orderBy((row) => row.session),
					PAGE_SIZE,
					after === undefined ? {} : { after },
				);
				for (const item of page.items) rows.push(toRecord(item as unknown as Record<string, unknown>));
				if (page.next === undefined) break;
				after = page.next;
			}
			return rows;
		};

		const readAllWatched = async (tx: Tx): Promise<{ session: SessionId; state: "live" | "archived" }[]> => {
			const rows: { session: SessionId; state: "live" | "archived" }[] = [];
			let after: string | undefined;
			for (;;) {
				const page = await tx.page(
					watched,
					query(WatchedParents).orderBy((row) => row.session),
					PAGE_SIZE,
					after === undefined ? {} : { after },
				);
				for (const item of page.items) rows.push(item as { session: SessionId; state: "live" | "archived" });
				if (page.next === undefined) break;
				after = page.next;
			}
			return rows;
		};

		const toTableRow = (row: SidequestRecord) => {
			const { promotedAt, ...rest } = row;
			return promotedAt === null ? rest : { ...rest, promotedAt };
		};

		return {
			meta: self.queries(
				meta,
				{ map: (row) => row },
				{
					one: ({ slot }: { slot: string }) => query(SidequestMeta).where((row) => eq(row.slot, slot)),
				},
			),
			get: ({ session }, ctx) =>
				self.tx(async (tx) => {
					const found = await tx.get(sidequests, { session });
					return found === undefined ? null : toRecord(found as unknown as Record<string, unknown>);
				}, ctx),
			findByRequest: ({ createdBy, clientRequestId }, ctx) => {
				if (clientRequestId.length === 0) return Promise.resolve(null);
				return self.tx(async (tx) => {
					const all = await readAll(tx);
					return all.find((row) => row.createdBy === createdBy && row.clientRequestId === clientRequestId) ?? null;
				}, ctx);
			},
			all: (_args, ctx) => self.tx((tx) => readAll(tx), ctx),
			put: async (row, ctx) => {
				await self.tx(async (tx) => {
					tx.put(sidequests, toTableRow(row));
					await bump(tx);
					return null;
				}, ctx);
				notifyChange();
				return null;
			},
			markReady: async ({ session, name }, ctx) => {
				const updated = await self.tx(async (tx) => {
					const existing = await tx.get(sidequests, { session });
					if (existing === undefined) return null;
					const next: SidequestRecord = {
						...toRecord(existing as unknown as Record<string, unknown>),
						name,
						status: "ready",
					};
					tx.put(sidequests, toTableRow(next));
					await bump(tx);
					return next;
				}, ctx);
				if (updated !== null) notifyChange();
				return updated;
			},
			markPromoted: async ({ session, parentWorkspace, name, promotedAt }, ctx) => {
				const updated = await self.tx(async (tx) => {
					const existing = await tx.get(sidequests, { session });
					if (existing === undefined) return null;
					const next: SidequestRecord = {
						...toRecord(existing as unknown as Record<string, unknown>),
						name,
						parentWorkspace,
						promoted: true,
						promotedAt,
					};
					tx.put(sidequests, toTableRow(next));
					await bump(tx);
					return next;
				}, ctx);
				if (updated !== null) notifyChange();
				return updated;
			},
			letGo: async ({ session }, ctx) => {
				await self.tx(async (tx) => {
					const existing = await tx.get(sidequests, { session });
					if (existing === undefined) return null;
					const row = toRecord(existing as unknown as Record<string, unknown>);
					tx.put(sidequests, toTableRow({ ...row, status: "ready", clientRequestId: "" }));
					await bump(tx);
					return null;
				}, ctx);
				notifyChange();
				return null;
			},
			syncPlace: async ({ session, parentWorkspace, name }, ctx) => {
				const changed = await self.tx(async (tx) => {
					const existing = await tx.get(sidequests, { session });
					if (existing === undefined) return false;
					if (existing.parentWorkspace === parentWorkspace && existing.name === name) return false;
					const row = toRecord(existing as unknown as Record<string, unknown>);
					tx.put(sidequests, toTableRow({ ...row, parentWorkspace, name }));
					await bump(tx);
					return true;
				}, ctx);
				if (changed) notifyChange();
				return null;
			},
			touch: (_args, ctx) =>
				self.tx(async (tx) => {
					await bump(tx);
					return null;
				}, ctx),
			remove: async ({ session }, ctx) => {
				const changed = await self.tx(async (tx) => {
					const existing = await tx.get(sidequests, { session });
					if (existing === undefined) return false;
					tx.delete(sidequests, { session });
					await bump(tx);
					return true;
				}, ctx);
				if (changed) notifyChange();
				return null;
			},
			watchedStates: (_args, ctx) => self.tx((tx) => readAllWatched(tx), ctx),
			setWatchedState: ({ session, state }, ctx) =>
				self.tx(async (tx) => {
					const current = await tx.get(watched, { session });
					if (current?.state === state) return null;
					tx.put(watched, { session, state });
					return null;
				}, ctx),
			pruneWatched: ({ keep }, ctx) =>
				self.tx(async (tx) => {
					const keepSet = new Set(keep);
					const all = await readAllWatched(tx);
					for (const row of all) {
						if (!keepSet.has(row.session)) tx.delete(watched, { session: row.session });
					}
					return null;
				}, ctx),
			recordDeleted: ({ session }, ctx) =>
				self.tx(async (tx) => {
					tx.put(deleted, { session, deletedAt: Date.now() });
					return null;
				}, ctx),
			isDeleted: ({ session }, ctx) =>
				self.tx(async (tx) => (await tx.get(deleted, { session })) !== undefined, ctx),
		};
	});
}

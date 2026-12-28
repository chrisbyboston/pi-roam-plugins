// Client-side state for Sidequests:
// - Per-host-session open column strip (stored in memory + persisted per device in `localStorage` so reloads
//   restore open sidequest columns and drafts without changing Pi Roam's `Areas` schema).
// - In-flight handoff submissions (`summarizing` / `failed`), shared via `useSyncExternalStore` so switching
//   tabs or re-rendering never drops the live status, typed prompt, model choice, or error.
// - Reactive `useSidequestList()` hook backed by `SidequestView`'s server `version` watchable.
// - `SidequestStripContext` so any live sidequest column inside the strip can open a child draft column
//   immediately to its own right — infinitely deep.

import type { EntryId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT, type SessionId, withCancel } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { useHeld } from "@earendil-works/pi-roam/v1/web";
import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { type SidequestRow, SidequestView } from "./contract.ts";
import { insertColumnAfter, removeColumn } from "./lineage.ts";

export type DraftColumn = {
	readonly kind: "draft";
	readonly id: string;
	readonly parentSession: SessionId;
	readonly parentConversation?: ConversationKey | undefined;
	readonly parentTimestamp: number;
	readonly parentName?: string | undefined;
	readonly model?: ModelChoice | undefined;
	readonly intent: string;
};

export type SessionColumn = {
	readonly kind: "session";
	readonly id: string;
	readonly session: SessionId;
	readonly parentSession: SessionId;
	readonly parentConversation?: ConversationKey | undefined;
	readonly parentEntryId?: EntryId | undefined;
};

export type SidequestColumn = DraftColumn | SessionColumn;

export type HostStripState = {
	readonly columns: readonly SidequestColumn[];
	readonly focusedId: string | undefined;
	/** Monotonically bumped on explicit open/focus so the strip scrolls the focused column into view. */
	readonly focusSeq: number;
};

export type InFlightSubmission = {
	readonly status: "summarizing" | "failed";
	readonly startedAt: number;
	readonly prompt: string;
	readonly model?: ModelChoice | undefined;
	readonly error?: string | undefined;
};

const EMPTY_STRIP: HostStripState = { columns: [], focusedId: undefined, focusSeq: 0 };
const STORAGE_PREFIX = "chrisbyboston.handoff-chat.strip.v1:";

const strips = new Map<SessionId, HostStripState>();
const inFlight = new Map<string, InFlightSubmission>();
const listeners = new Set<() => void>();
let snapshotVersion = 0;

function emit(): void {
	snapshotVersion += 1;
	for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function readStoredStrip(hostSession: SessionId): HostStripState | undefined {
	if (typeof window === "undefined") return undefined;
	try {
		const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${hostSession}`);
		if (raw === null) return undefined;
		const parsed = JSON.parse(raw) as unknown;
		if (typeof parsed !== "object" || parsed === null) return undefined;
		const obj = parsed as { columns?: unknown; focusedId?: unknown };
		if (!Array.isArray(obj.columns)) return undefined;
		const columns: SidequestColumn[] = [];
		for (const item of obj.columns) {
			if (typeof item !== "object" || item === null) continue;
			const row = item as Record<string, unknown>;
			if (row.kind === "session" && typeof row.id === "string" && typeof row.session === "string" && typeof row.parentSession === "string") {
				columns.push({
					kind: "session",
					id: row.id,
					session: row.session as SessionId,
					parentSession: row.parentSession as SessionId,
					...(typeof row.parentConversation === "string" ? { parentConversation: row.parentConversation as ConversationKey } : {}),
					...(typeof row.parentEntryId === "number" ? { parentEntryId: row.parentEntryId as EntryId } : {}),
				});
			} else if (
				row.kind === "draft" &&
				typeof row.id === "string" &&
				typeof row.parentSession === "string" &&
				typeof row.parentTimestamp === "number"
			) {
				columns.push({
					kind: "draft",
					id: row.id,
					parentSession: row.parentSession as SessionId,
					...(typeof row.parentConversation === "string" ? { parentConversation: row.parentConversation as ConversationKey } : {}),
					parentTimestamp: row.parentTimestamp,
					...(typeof row.parentName === "string" ? { parentName: row.parentName } : {}),
					...(row.model !== undefined ? { model: row.model as ModelChoice } : {}),
					intent: typeof row.intent === "string" ? row.intent : "",
				});
			}
		}
		const focusedId =
			typeof obj.focusedId === "string" && columns.some((col) => col.id === obj.focusedId)
				? obj.focusedId
				: columns.at(-1)?.id;
		return { columns, focusedId, focusSeq: 0 };
	} catch {
		return undefined;
	}
}

function writeStoredStrip(hostSession: SessionId, state: HostStripState): void {
	if (typeof window === "undefined") return;
	try {
		if (state.columns.length === 0) {
			window.localStorage.removeItem(`${STORAGE_PREFIX}${hostSession}`);
			return;
		}
		window.localStorage.setItem(
			`${STORAGE_PREFIX}${hostSession}`,
			JSON.stringify({ columns: state.columns, focusedId: state.focusedId }),
		);
	} catch {
		// Ignore quota / private-mode storage errors.
	}
}

export function getHostStrip(hostSession: SessionId): HostStripState {
	const cached = strips.get(hostSession);
	if (cached !== undefined) return cached;
	const loaded = readStoredStrip(hostSession) ?? EMPTY_STRIP;
	strips.set(hostSession, loaded);
	return loaded;
}

function setHostStrip(hostSession: SessionId, next: HostStripState): void {
	strips.set(hostSession, next);
	writeStoredStrip(hostSession, next);
	emit();
}

function newId(prefix: string): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return `${prefix}-${crypto.randomUUID()}`;
	}
	return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Open a brand-new draft sidequest column immediately (no server call, no popover). */
export function openDraftColumn(
	hostSession: SessionId,
	input: {
		readonly parentSession: SessionId;
		readonly parentConversation?: ConversationKey | undefined;
		readonly parentTimestamp: number;
		readonly parentName?: string | undefined;
	},
): string {
	const current = getHostStrip(hostSession);
	const id = newId("draft");
	const column: DraftColumn = {
		kind: "draft",
		id,
		parentSession: input.parentSession,
		...(input.parentConversation === undefined ? {} : { parentConversation: input.parentConversation }),
		parentTimestamp: input.parentTimestamp,
		...(input.parentName === undefined ? {} : { parentName: input.parentName }),
		intent: "",
	};
	const afterSession = input.parentSession === hostSession ? null : input.parentSession;
	const { columns, focusedId } = insertColumnAfter(current.columns, afterSession, column);
	setHostStrip(hostSession, { columns, focusedId, focusSeq: current.focusSeq + 1 });
	return id;
}

/** Update draft intent or selected model so switching panes or reloading keeps what the user typed. */
export function updateDraftColumn(
	hostSession: SessionId,
	draftId: string,
	patch: { readonly intent?: string; readonly model?: ModelChoice | undefined },
): void {
	const current = getHostStrip(hostSession);
	let changed = false;
	const columns = current.columns.map((col) => {
		if (col.kind !== "draft" || col.id !== draftId) return col;
		changed = true;
		return {
			...col,
			...(patch.intent === undefined ? {} : { intent: patch.intent }),
			...("model" in patch ? (patch.model === undefined ? { model: undefined } : { model: patch.model }) : {}),
		};
	});
	if (changed) setHostStrip(hostSession, { ...current, columns });
}

/** Replace a draft column with the live session column once handoff completes. */
export function promoteDraftToSession(hostSession: SessionId, draftId: string, sessionColumn: Omit<SessionColumn, "id" | "kind">): void {
	const current = getHostStrip(hostSession);
	const nextCol: SessionColumn = { ...sessionColumn, kind: "session", id: draftId };
	const existing = current.columns.find((col) => col.kind === "session" && col.session === sessionColumn.session);
	if (existing !== undefined) {
		const withoutDraft = current.columns.filter((col) => col.id !== draftId);
		setHostStrip(hostSession, { columns: withoutDraft, focusedId: existing.id, focusSeq: current.focusSeq + 1 });
		return;
	}
	const hasDraft = current.columns.some((col) => col.id === draftId);
	if (!hasDraft) {
		const { columns, focusedId } = insertColumnAfter(
			current.columns,
			sessionColumn.parentSession === hostSession ? null : sessionColumn.parentSession,
			nextCol,
		);
		setHostStrip(hostSession, { columns, focusedId, focusSeq: current.focusSeq + 1 });
		return;
	}
	const columns = current.columns.map((col) => (col.id === draftId ? nextCol : col));
	setHostStrip(hostSession, { columns, focusedId: draftId, focusSeq: current.focusSeq + 1 });
}

/** Ensure a live session column (and optionally its parent chain) is open in `hostSession`'s strip and focus it. */
export function openSessionColumn(
	hostSession: SessionId,
	session: SessionId,
	meta: {
		readonly parentSession: SessionId;
		readonly parentConversation?: ConversationKey | undefined;
		readonly parentEntryId?: EntryId | undefined;
		readonly afterSession?: SessionId | null;
	},
): string {
	const current = getHostStrip(hostSession);
	const column: SessionColumn = {
		kind: "session",
		id: `session:${session}`,
		session,
		parentSession: meta.parentSession,
		...(meta.parentConversation === undefined ? {} : { parentConversation: meta.parentConversation }),
		...(meta.parentEntryId === undefined ? {} : { parentEntryId: meta.parentEntryId }),
	};
	const after =
		meta.afterSession !== undefined
			? meta.afterSession
			: meta.parentSession === hostSession
				? null
				: meta.parentSession;
	const { columns, focusedId } = insertColumnAfter(current.columns, after, column);
	setHostStrip(hostSession, { columns, focusedId, focusSeq: current.focusSeq + 1 });
	return focusedId;
}

/** Open an entire chain of sidequest rows `[sq1, sq2, ...]` in order and focus the last one. */
export function openChainColumns(hostSession: SessionId, chain: readonly SidequestRow[], focusSession: SessionId): void {
	let current = getHostStrip(hostSession);
	let columns = current.columns;
	let focusedId = current.focusedId;
	for (const row of chain) {
		if (row.session === hostSession) continue;
		const after = row.parentSession === hostSession ? null : row.parentSession;
		const inserted = insertColumnAfter(columns, after, {
			kind: "session",
			id: `session:${row.session}`,
			session: row.session,
			parentSession: row.parentSession,
			parentConversation: row.parentConversation,
			parentEntryId: row.parentEntryId,
		});
		columns = inserted.columns;
		if (row.session === focusSession) focusedId = inserted.focusedId;
	}
	setHostStrip(hostSession, { columns, focusedId, focusSeq: current.focusSeq + 1 });
}

export function focusStripColumn(hostSession: SessionId, columnId: string): void {
	const current = getHostStrip(hostSession);
	if (!current.columns.some((col) => col.id === columnId)) return;
	setHostStrip(hostSession, { ...current, focusedId: columnId, focusSeq: current.focusSeq + 1 });
}

export function closeStripColumn(hostSession: SessionId, columnId: string): void {
	const current = getHostStrip(hostSession);
	const { columns, focusedId } = removeColumn(current.columns, current.focusedId, columnId);
	inFlight.delete(columnId);
	setHostStrip(hostSession, { columns, focusedId, focusSeq: current.focusSeq });
}

export function getInFlight(draftId: string): InFlightSubmission | undefined {
	return inFlight.get(draftId);
}

export function setInFlight(draftId: string, value: InFlightSubmission | undefined): void {
	if (value === undefined) inFlight.delete(draftId);
	else inFlight.set(draftId, value);
	emit();
}

export function useHostStrip(hostSession: SessionId): HostStripState {
	useSyncExternalStore(subscribe, () => snapshotVersion, () => 0);
	return getHostStrip(hostSession);
}

export function useInFlight(draftId: string): InFlightSubmission | undefined {
	useSyncExternalStore(subscribe, () => snapshotVersion, () => 0);
	return inFlight.get(draftId);
}

/** Context provided by `SidequestPane` so nested sidequest columns open child panes to their own right. */
export type SidequestStripHandle = {
	readonly hostSession: SessionId;
	readonly openDraft: (input: {
		readonly parentSession: SessionId;
		readonly parentConversation?: ConversationKey | undefined;
		readonly parentTimestamp: number;
		readonly parentName?: string | undefined;
	}) => void;
	readonly openSidequest: (row: SidequestRow) => void;
	readonly focusSession: (session: SessionId) => boolean;
};

export const SidequestStripContext = createContext<SidequestStripHandle | undefined>(undefined);

export function useSidequestStrip(): SidequestStripHandle | undefined {
	return useContext(SidequestStripContext);
}

const EMPTY_PARAMS = {};
const VERSION_READ = ["version"] as const;

type DirectorySnapshot = {
	readonly rows: readonly SidequestRow[];
	readonly bySession: ReadonlyMap<SessionId, SidequestRow>;
	readonly version: number;
	readonly refreshSeq: number;
	readonly loading: boolean;
	readonly fetchedKey: string | undefined;
};

let directorySnapshot: DirectorySnapshot = {
	rows: [],
	bySession: new Map(),
	version: 0,
	refreshSeq: 0,
	loading: true,
	fetchedKey: undefined,
};
let activeDirectoryKey: string | undefined;
let activeDirectoryRequestId: number | undefined;
let nextDirectoryRequestId = 0;
let activeDirectoryCancel: (() => void) | undefined;
let directorySubscribers = 0;

/** Lookup a sidequest row from the shared directory snapshot (used by `CodingRailActions.appliesTo`). */
export function getCachedSidequest(session: SessionId): SidequestRow | undefined {
	return directorySnapshot.bySession.get(session);
}

function refreshDirectory(): void {
	directorySnapshot = {
		...directorySnapshot,
		refreshSeq: directorySnapshot.refreshSeq + 1,
		fetchedKey: undefined,
	};
	emit();
}

/**
 * Subscribe to the single shared sidequest directory snapshot (`SidequestView.list`),
 * deduplicated across every mounted `HandoffButton`, `SidequestPaneView`, and `SidequestRailTree`.
 * Unique request IDs prevent canceled requests from clearing replacements, and the cache invalidates
 * when the last subscriber unmounts so permission/archive changes never serve stale visibility results.
 */
export function useSidequestList(): {
	readonly rows: readonly SidequestRow[];
	readonly version: number;
	readonly loading: boolean;
	readonly refresh: () => void;
} {
	const hold = useHeld(SidequestView, EMPTY_PARAMS, VERSION_READ);
	const ready = hold.kind === "ready" ? hold.held : undefined;
	const version = ready?.data.version ?? 0;

	useSyncExternalStore(subscribe, () => snapshotVersion, () => 0);
	const refreshSeq = directorySnapshot.refreshSeq;

	useEffect(() => {
		directorySubscribers += 1;
		return () => {
			directorySubscribers = Math.max(0, directorySubscribers - 1);
			if (directorySubscribers === 0) {
				if (activeDirectoryCancel !== undefined) {
					activeDirectoryCancel();
					activeDirectoryCancel = undefined;
				}
				activeDirectoryKey = undefined;
				activeDirectoryRequestId = undefined;
				// Clear cached rows and visibility metadata when the last subscriber unmounts so remounting
				// after permission/archive changes never flashes or retains stale caller-visible results.
				directorySnapshot = {
					...directorySnapshot,
					rows: [],
					bySession: new Map(),
					fetchedKey: undefined,
					loading: true,
				};
			}
		};
	}, []);

	useEffect(() => {
		if (ready === undefined) return;
		const key = `${version}:${refreshSeq}`;
		if (directorySnapshot.fetchedKey === key || activeDirectoryKey === key) return;
		if (activeDirectoryCancel !== undefined) {
			activeDirectoryCancel();
			activeDirectoryCancel = undefined;
		}
		const requestId = ++nextDirectoryRequestId;
		activeDirectoryKey = key;
		activeDirectoryRequestId = requestId;
		const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
		activeDirectoryCancel = cancel;
		ready.plain
			.list({}, context)
			.then((next) => {
				if (activeDirectoryRequestId !== requestId) return;
				activeDirectoryKey = undefined;
				activeDirectoryRequestId = undefined;
				activeDirectoryCancel = undefined;
				directorySnapshot = {
					rows: next,
					bySession: new Map(next.map((row) => [row.session, row])),
					version,
					refreshSeq: directorySnapshot.refreshSeq,
					loading: false,
					fetchedKey: key,
				};
				emit();
			})
			.catch((error) => {
				if (activeDirectoryRequestId !== requestId) return;
				activeDirectoryKey = undefined;
				activeDirectoryRequestId = undefined;
				activeDirectoryCancel = undefined;
				if (!context.abortSignal?.aborted) {
					console.error("[handoff-chat] failed to load sidequests:", error);
					directorySnapshot = { ...directorySnapshot, loading: false };
					emit();
				}
			});
	}, [ready, version, refreshSeq]);

	return {
		rows: directorySnapshot.rows,
		version,
		loading: directorySnapshot.loading,
		refresh: refreshDirectory,
	};
}

/** Reset module state (used only by tests if needed). */
export function resetSidequestClientState(): void {
	strips.clear();
	inFlight.clear();
	if (activeDirectoryCancel !== undefined) {
		activeDirectoryCancel();
		activeDirectoryCancel = undefined;
	}
	activeDirectoryKey = undefined;
	activeDirectoryRequestId = undefined;
	directorySubscribers = 0;
	directorySnapshot = {
		rows: [],
		bySession: new Map(),
		version: 0,
		refreshSeq: 0,
		loading: true,
		fetchedKey: undefined,
	};
	emit();
}

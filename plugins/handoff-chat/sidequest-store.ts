// The page's one directory of sidequests (`SidequestView.list`), shared by every answer's button, the tabs and the
// sidebar, and read again whenever the server's `version` says something it shows changed.

import { BACKGROUND_CONTEXT, type SessionId, withCancel } from "@earendil-works/pi-roam/v1";
import { useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useSyncExternalStore } from "react";
import { type SidequestRow, SidequestView } from "./contract.ts";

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

	useSyncExternalStore(
		subscribe,
		() => snapshotVersion,
		() => 0,
	);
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

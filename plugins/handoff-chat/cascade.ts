// Host-lifetime archive & delete cascade watcher for unpromoted sidequests, plus shared serialization lock.
// - `withLineageLock` serializes promotion against archive/delete cascades so a sidequest promoted
//   concurrently with a parent cascade is never archived or deleted out from under the promoter.
// - Delete cascade runs in `SessionRemoved` (retryable per Pi Roam contract): throws if any removal fails
//   and retains the lineage row so the next retry finishes the job.
// - Archive cascade marks a parent `"archived"` ONLY after every unpromoted descendant's archive succeeds;
//   partial failures stay pending and retry with backoff.
// - Note: `ArchivedPlace` only admits people/agents (not the `server` principal), so `probeSessionStateForCaller`
//   accepts the caller's context for accurate `"archived"` vs `"deleted"` reporting in `SidequestView`.

import {
	ArchivedPlace,
	type Context,
	type Ctx,
	contribute,
	type FacetHost,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	Workspace,
	type WorkspaceId,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { unpromotedDescendants } from "./lineage.ts";
import { handoffChatPlugin } from "./plugin.ts";
import { onSidequestChange, type SidequestRecord, SidequestStore } from "./store.ts";

/** Process-wide FIFO mutex serializing promotion decisions against destructive archive/delete cascades. */
let lineageLockTail: Promise<void> = Promise.resolve();

export async function withLineageLock<T>(fn: () => Promise<T>): Promise<T> {
	const previous = lineageLockTail;
	let release!: () => void;
	const current = new Promise<void>((resolve) => {
		release = resolve;
	});
	lineageLockTail = previous.then(() => current);
	await previous;
	try {
		return await fn();
	} finally {
		release();
	}
}

/** Whether `session` is live right now (works with the `server` principal). */
export async function probeLiveSession(
	server: Ctx<PiRoamPrincipal>,
	session: SessionId,
): Promise<
	{ readonly live: true; readonly parent: WorkspaceId | null; readonly name: string } | { readonly live: false }
> {
	try {
		const ref = await server.get(Workspace, { workspace: session });
		try {
			const info = ref.info.value;
			if (info.present) {
				return { live: true, parent: info.parent, name: info.name };
			}
		} finally {
			ref.release();
		}
	} catch {
		// Denied / archived / removed.
	}
	return { live: false };
}

/** Whether `session` is live, archived (verified via `callerCtx`'s `ArchivedPlace`), or deleted. */
export async function probeSessionStateForCaller(
	server: Ctx<PiRoamPrincipal>,
	callerCtx: Ctx<PiRoamPrincipal>,
	session: SessionId,
): Promise<
	| { readonly state: "live"; readonly parent: WorkspaceId | null; readonly name: string }
	| { readonly state: "archived"; readonly parent: WorkspaceId; readonly name: string }
	| { readonly state: "deleted" }
> {
	const live = await probeLiveSession(server, session);
	if (live.live) {
		return { state: "live", parent: live.parent, name: live.name };
	}
	try {
		const archived = await callerCtx.get(ArchivedPlace, { workspace: session });
		try {
			const parent = archived.parent.value;
			if (parent !== "") {
				return { state: "archived", parent, name: archived.name.value };
			}
		} finally {
			archived.release();
		}
	} catch {
		// Not archived or not visible to caller.
	}
	return { state: "deleted" };
}

/** A place sessions may be in: Pi (`depth` 0) or a workspace below it that is no session. */
export type Place = {
	readonly workspace: WorkspaceId;
	readonly name: string;
	readonly kind: string;
	readonly depth: number;
};

/** Pi and the live workspaces below it that are no sessions, nearest first. */
export async function placesOf(server: Ctx<PiRoamPrincipal>): Promise<Place[]> {
	const pi = await server.get(Workspace, { workspace: PI_WORKSPACE });
	const { info } = pi;
	const root = info.value;
	pi.release();
	if (!root.present) return [];
	const places: Place[] = [{ workspace: root.workspace, name: root.name, kind: "pi", depth: 0 }];
	const known = new Set<WorkspaceId>([root.workspace]);
	for (const place of places) {
		const ref = await server.get(Workspace, { workspace: place.workspace });
		try {
			if (!ref.info.value.present) continue;
			const children = await ref.children.watch(server);
			await children.stop();
			for (const child of children.value.rows) {
				if (child.kind === SessionWorkspace.name || known.has(child.workspace)) continue;
				known.add(child.workspace);
				places.push({ workspace: child.workspace, name: child.name, kind: child.kind, depth: place.depth + 1 });
			}
		} finally {
			ref.release();
		}
	}
	return places;
}

/** Removes `session` from `workspace`, the workspace it is in. */
export async function removeSessionFrom(
	server: Ctx<PiRoamPrincipal>,
	workspace: WorkspaceId,
	session: SessionId,
): Promise<void> {
	const parent = await server.get(Workspace, { workspace });
	try {
		const move = withTicks(parent, "move");
		if (move === undefined) throw new Error(`handoff-chat: missing move tick on ${workspace} to delete ${session}`);
		await move.removeWorkspace({ workspace: session }, server);
	} finally {
		parent.release();
	}
}

/**
 * Removes an archived sidequest. Its row says where it was last seen; moved and archived before anyone looked, it is
 * `elsewhere`, and nothing tells the server where an archived session is but trying: so every place is.
 */
async function removeArchived(
	server: Ctx<PiRoamPrincipal>,
	row: SidequestRecord,
	elsewhere: () => Promise<readonly WorkspaceId[]>,
): Promise<void> {
	const things = await server.get(Things, {});
	try {
		const [line] = await things.archivedOf({ workspaces: [row.session] }, server);
		if (line === undefined) return; // Gone already.
	} finally {
		things.release();
	}
	try {
		await removeSessionFrom(server, row.parentWorkspace, row.session);
	} catch (refused) {
		for (const workspace of await elsewhere()) {
			try {
				return await removeSessionFrom(server, workspace, row.session);
			} catch {
				// Not there either: the refusal of the place its row names says more.
			}
		}
		throw refused;
	}
}

export type ArchiveCascadeResult = {
	readonly archived: readonly SessionId[];
	readonly allSucceeded: boolean;
};

/**
 * Archive every currently-live unpromoted descendant of `parentSession`, stopping at promoted nodes.
 * Re-checks each candidate under `withLineageLock` right before archiving so concurrent promotion wins.
 */
export async function archiveUnpromotedDescendants(
	server: Ctx<PiRoamPrincipal>,
	store: Reference<typeof SidequestStore>,
	parentSession: SessionId,
): Promise<ArchiveCascadeResult> {
	return withLineageLock(async () => {
		const rows = await store.all({}, server);
		const targets = unpromotedDescendants(rows, parentSession);
		const archived: SessionId[] = [];
		let allSucceeded = true;

		for (const child of targets) {
			// Re-verify fresh promotion state immediately before archiving.
			const fresh = await store.get({ session: child.session }, server);
			if (fresh === null || fresh.promoted) continue;

			const probe = await probeLiveSession(server, child.session);
			if (!probe.live || probe.parent === null) continue;
			const parentRef = await server.get(Workspace, { workspace: probe.parent });
			try {
				const move = withTicks(parentRef, "move");
				if (move === undefined) {
					allSucceeded = false;
					continue;
				}
				await move.archiveWorkspace({ workspace: child.session, archived: true }, server);
				archived.push(child.session);
			} catch (error) {
				allSucceeded = false;
				console.error("[handoff-chat] failed to cascade archive to sidequest:", {
					parentSession,
					sidequest: child.session,
					error,
				});
			} finally {
				parentRef.release();
			}
		}
		return { archived, allSucceeded };
	});
}

/**
 * Remove every unpromoted descendant workspace of `parentSession` (stopping at promoted nodes) and its lineage row.
 * Runs under `withLineageLock` and re-verifies `promoted` right before each delete.
 * Throws if any removal fails, preserving that child's lineage row so Pi Roam's retryable `SessionRemoved`
 * hook finishes cleanup on retry.
 */
export async function removeUnpromotedDescendants(
	server: Ctx<PiRoamPrincipal>,
	store: Reference<typeof SidequestStore>,
	parentSession: SessionId,
): Promise<void> {
	await withLineageLock(async () => {
		const rows = await store.all({}, server);
		const targets = unpromotedDescendants(rows, parentSession);
		const errors: unknown[] = [];
		// Every place there is, read once, and only for an archived one that isn't where its row says.
		let places: Promise<readonly WorkspaceId[]> | undefined;
		const elsewhere = () => {
			places ??= placesOf(server).then((all) => all.map(({ workspace }) => workspace));
			return places;
		};

		// Delete deepest children first so parents don't fail or leave stale edges.
		for (const child of [...targets].reverse()) {
			const fresh = await store.get({ session: child.session }, server);
			if (fresh === null || fresh.promoted) continue;

			const live = await probeLiveSession(server, child.session);
			try {
				if (live.live && live.parent !== null) await removeSessionFrom(server, live.parent, child.session);
				else await removeArchived(server, child, elsewhere);
			} catch (error) {
				// Keep the lineage row whenever removal fails so retries retain evidence.
				errors.push(error);
				console.error("[handoff-chat] failed to cascade delete sidequest:", {
					parentSession,
					sidequest: child.session,
					error,
				});
				continue;
			}
			await store.recordDeleted({ session: child.session }, server);
			await store.remove({ session: child.session }, server);
		}

		if (errors.length > 0) {
			throw new Error(`handoff-chat: ${errors.length} sidequest deletion(s) failed while removing ${parentSession}`);
		}

		// Record permanent deletion authoritatively so interrupted-handoff recovery never relies on caller visibility.
		await store.recordDeleted({ session: parentSession }, server);
		// Remove the deleted parent's own lineage row if it was a sidequest.
		// Promoted child rows referencing `parentSession` are intentionally kept read-only!
		await store.remove({ session: parentSession }, server);
	});
}

/**
 * Keeps the directory true to what people do in the sidebar: a sidequest moved or renamed there is written to its row
 * (a later delete looks for an archived one where the row says), and any session of the directory archived, restored,
 * moved or renamed makes the open pages read the directory again.
 */
async function followPlaces(
	server: Ctx<PiRoamPrincipal>,
	store: Reference<typeof SidequestStore>,
	rows: readonly SidequestRecord[],
	seen: Map<SessionId, string>,
): Promise<void> {
	const records = new Map(rows.map((row) => [row.session, row]));
	const sessions = new Set(rows.flatMap((row) => [row.session, row.parentSession]));
	let changed = false;
	for (const session of sessions) {
		const probe = await probeLiveSession(server, session);
		const now = probe.live ? `${probe.parent}/${probe.name}` : "";
		const before = seen.get(session);
		seen.set(session, now);
		if (before !== undefined && before !== now) changed = true;
		if (probe.live && probe.parent !== null && records.has(session))
			await store.syncPlace({ session, parentWorkspace: probe.parent, name: probe.name }, server);
	}
	for (const session of seen.keys()) if (!sessions.has(session)) seen.delete(session);
	if (changed) await store.touch({}, server);
}

const RETRY_DELAY_MS = 2_000;

/** Host-lifetime watcher that cascades archive transitions across all unpromoted sidequests. */
export function registerArchiveCascade(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, handoffChatPlugin.id("archive-cascade"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.onLive(async (lifeCtx: Context) => {
			type WatchEntry = {
				readonly release: () => Promise<void>;
			};
			const watches = new Map<WorkspaceId, WatchEntry>();
			/** Each session of the directory as the last look found it (`""`: not live), to notice what changed since. */
			const seen = new Map<SessionId, string>();
			let running = false;
			let pending = false;
			let retryTimer: ReturnType<typeof setTimeout> | undefined;

			const clearRetry = () => {
				if (retryTimer !== undefined) {
					clearTimeout(retryTimer);
					retryTimer = undefined;
				}
			};

			const scheduleRetry = () => {
				if (retryTimer !== undefined || lifeCtx.abortSignal?.aborted) return;
				retryTimer = setTimeout(() => {
					retryTimer = undefined;
					if (!lifeCtx.abortSignal?.aborted) schedule();
				}, RETRY_DELAY_MS);
				retryTimer.unref?.();
			};

			const stopAllWatches = async () => {
				clearRetry();
				const entries = [...watches.values()];
				watches.clear();
				await Promise.allSettled(entries.map((entry) => entry.release()));
			};

			const syncWatches = async (needed: ReadonlySet<WorkspaceId>) => {
				for (const [wsId, entry] of [...watches.entries()]) {
					if (!needed.has(wsId)) {
						watches.delete(wsId);
						await entry.release().catch(() => {});
					}
				}
				for (const wsId of needed) {
					if (watches.has(wsId) || lifeCtx.abortSignal?.aborted) continue;
					const { context: watchCtx, cancel } = withCancel(lifeCtx);
					let stopped = false;
					let readyResolve!: () => void;
					const ready = new Promise<void>((resolve) => {
						readyResolve = resolve;
					});
					let doneResolve!: () => void;
					const done = new Promise<void>((resolve) => {
						doneResolve = resolve;
					});
					void runtime.value.host
						.root(async (server) => {
							const ref = await server.get(Workspace, { workspace: wsId });
							const watch = await ref.children.watch(server);
							watch.start(async () => {
								if (!stopped && !watchCtx.abortSignal?.aborted && !lifeCtx.abortSignal?.aborted) schedule();
							});
							readyResolve();
							if (!stopped && !watchCtx.abortSignal?.aborted && !lifeCtx.abortSignal?.aborted) {
								schedule();
							}
							await new Promise<void>((resolve) => {
								if (watchCtx.abortSignal?.aborted) {
									resolve();
									return;
								}
								watchCtx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
							});
							await watch.stop().catch(() => {});
						}, watchCtx)
						.catch((error) => {
							readyResolve();
							if (!stopped && !watchCtx.abortSignal?.aborted && !lifeCtx.abortSignal?.aborted) {
								console.error("[handoff-chat] could not watch workspace for archive cascade:", { wsId, error });
							}
						})
						.finally(() => {
							readyResolve();
							watches.delete(wsId);
							doneResolve();
						});
					watches.set(wsId, {
						release: async () => {
							stopped = true;
							cancel();
							await done;
						},
					});
					await ready;
				}
			};

			const reconcile = async () => {
				if (lifeCtx.abortSignal?.aborted) return;
				let needsRetry = false;
				await runtime.value.host.root(async (server) => {
					const store = await server.get(SidequestStore, {});
					try {
						const rows = await store.all({}, server);
						const watchedRows = await store.watchedStates({}, server);
						const watchedMap = new Map(watchedRows.map((row) => [row.session, row.state]));

						const parents = new Set<SessionId>();
						for (const row of rows) {
							if (!row.promoted) parents.add(row.parentSession);
						}

						await followPlaces(server, store, rows, seen);

						const workspacesToWatch = new Set<WorkspaceId>();
						for (const row of rows) {
							if (row.parentWorkspace) workspacesToWatch.add(row.parentWorkspace);
						}

						for (const parentSession of parents) {
							if (lifeCtx.abortSignal?.aborted) return;
							const probe = await probeLiveSession(server, parentSession);
							const prev = watchedMap.get(parentSession);

							if (probe.live) {
								if (probe.parent !== null) workspacesToWatch.add(probe.parent);
								if (prev !== "live") {
									await store.setWatchedState({ session: parentSession, state: "live" }, server);
								}
								continue;
							}

							// Only mark handled AFTER every unpromoted descendant's archive succeeds.
							if (prev !== "archived") {
								const result = await archiveUnpromotedDescendants(server, store, parentSession);
								if (result.allSucceeded) {
									await store.setWatchedState({ session: parentSession, state: "archived" }, server);
									for (const sqId of result.archived) {
										if (parents.has(sqId)) {
											await store.setWatchedState({ session: sqId, state: "archived" }, server);
										}
									}
								} else {
									needsRetry = true;
								}
							}
						}

						await store.pruneWatched({ keep: [...parents] }, server);
						await syncWatches(workspacesToWatch);
					} finally {
						store.release();
					}
				}, lifeCtx);
				if (needsRetry) scheduleRetry();
			};

			const schedule = () => {
				if (lifeCtx.abortSignal?.aborted) return;
				if (running) {
					pending = true;
					return;
				}
				running = true;
				void (async () => {
					try {
						do {
							pending = false;
							await reconcile();
						} while (pending && !lifeCtx.abortSignal?.aborted);
					} catch (error) {
						if (!lifeCtx.abortSignal?.aborted) {
							console.error("[handoff-chat] archive cascade reconcile failed:", error);
							scheduleRetry();
						}
					} finally {
						running = false;
					}
				})();
			};

			const unsub = onSidequestChange(schedule);
			schedule();

			await new Promise<void>((resolve) => {
				if (lifeCtx.abortSignal?.aborted) {
					resolve();
					return;
				}
				lifeCtx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
			});
			unsub();
			await stopAllWatches();
		});
	});
}

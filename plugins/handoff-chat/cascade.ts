// Host-lifetime archive & delete cascade watcher for unpromoted sidequests.
// - Delete cascade runs in `SessionRemoved` (retryable per Pi Roam contract).
// - Archive cascade watches every `parentWorkspace` containing sessions with unpromoted children,
//   and reconciles on startup, on every durable store change, and on every `children` list change.
//   Only transitions from live -> not-live (moving a parent keeps `Workspace.info.present === true`,
//   so moves never cascade) trigger archiving of `unpromotedDescendants` (stopping at any `promoted: true` node).
//   Note: `ArchivedPlace` only admits people/agents (not the `server` principal), so `probeSessionStateForCaller`
//   accepts the caller's context for accurate `"archived"` vs `"deleted"` reporting in `SidequestView`.

import {
	ArchivedPlace,
	type Context,
	type Ctx,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	withCancel,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { unpromotedDescendants } from "./lineage.ts";
import { handoffChatPlugin } from "./plugin.ts";
import { onSidequestChange, type SidequestRecord, SidequestStore } from "./store.ts";

/** Whether `session` is live right now (works with the `server` principal). */
export async function probeLiveSession(
	server: Ctx<PiRoamPrincipal>,
	session: SessionId,
): Promise<{ readonly live: true; readonly parent: WorkspaceId | null; readonly name: string } | { readonly live: false }> {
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

/** Archive every currently-live unpromoted descendant of `parentSession`, stopping at promoted nodes. */
export async function archiveUnpromotedDescendants(
	server: Ctx<PiRoamPrincipal>,
	rows: readonly SidequestRecord[],
	parentSession: SessionId,
): Promise<readonly SessionId[]> {
	const targets = unpromotedDescendants(rows, parentSession);
	const archived: SessionId[] = [];
	for (const child of targets) {
		const probe = await probeLiveSession(server, child.session);
		if (!probe.live || probe.parent === null) continue;
		const parentRef = await server.get(Workspace, { workspace: probe.parent });
		try {
			const move = withTicks(parentRef, "move");
			if (move !== undefined) {
				await move.archiveWorkspace({ workspace: child.session, archived: true }, server);
				archived.push(child.session);
			}
		} catch (error) {
			console.error("[handoff-chat] failed to cascade archive to sidequest:", {
				parentSession,
				sidequest: child.session,
				error,
			});
		} finally {
			parentRef.release();
		}
	}
	return archived;
}

/** Remove every unpromoted descendant workspace of `parentSession` (stopping at promoted nodes) and its lineage row. */
export async function removeUnpromotedDescendants(
	server: Ctx<PiRoamPrincipal>,
	store: Reference<typeof SidequestStore>,
	parentSession: SessionId,
): Promise<void> {
	const rows = await store.all({}, server);
	const targets = unpromotedDescendants(rows, parentSession);
	// Delete deepest children first so parents don't fail or leave stale edges.
	for (const child of [...targets].reverse()) {
		const live = await probeLiveSession(server, child.session);
		if (live.live && live.parent !== null) {
			const parentRef = await server.get(Workspace, { workspace: live.parent });
			try {
				const move = withTicks(parentRef, "move");
				if (move !== undefined) {
					await move.removeWorkspace({ workspace: child.session }, server);
				}
			} finally {
				parentRef.release();
			}
		} else if (!live.live) {
			// If it was already archived before delete cascade ran, remove it from its recorded parentWorkspace.
			try {
				const parentRef = await server.get(Workspace, { workspace: child.parentWorkspace });
				try {
					const move = withTicks(parentRef, "move");
					if (move !== undefined) {
						await move.removeWorkspace({ workspace: child.session }, server);
					}
				} finally {
					parentRef.release();
				}
			} catch {
				// Already removed or parent gone.
			}
		}
		await store.remove({ session: child.session }, server);
	}
	// Remove the deleted parent's own lineage row if it was a sidequest.
	// Note: any promoted child rows referencing `parentSession` are intentionally kept read-only!
	await store.remove({ session: parentSession }, server);
}

/** Host-lifetime watcher that cascades archive transitions across all unpromoted sidequests. */
export function registerArchiveCascade(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, handoffChatPlugin.id("archive-cascade"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.onLive(async (lifeCtx: Context) => {
			type WatchEntry = {
				readonly release: () => Promise<void>;
			};
			const watches = new Map<WorkspaceId, WatchEntry>();
			let running = false;
			let pending = false;

			const stopAllWatches = async () => {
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
					// Keep the Workspace reference inside its own host.root scope for the watch's whole lifetime.
					void runtime.value.host
						.root(async (server) => {
							const ref = await server.get(Workspace, { workspace: wsId });
							const watch = await ref.children.watch(server);
							watch.start(async () => {
								if (!stopped && !watchCtx.abortSignal?.aborted && !lifeCtx.abortSignal?.aborted) schedule();
							});
							readyResolve();
							// Re-check once after attaching in case a move/archive landed before the watch registered.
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
				await runtime.value.host.root(async (server) => {
					const store = await server.get(SidequestStore, {});
					try {
						const rows = await store.all({}, server);
						const watchedRows = await store.watchedStates({}, server);
						const watchedMap = new Map(watchedRows.map((row) => [row.session, row.state]));

						// Distinct parents that currently have at least one unpromoted child.
						const parents = new Set<SessionId>();
						for (const row of rows) {
							if (!row.promoted) parents.add(row.parentSession);
						}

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

							// Not live (archived or deleted): moving keeps `probe.live === true`, so moves never cascade.
							// If already handled this non-live transition, don't re-archive a child unarchived manually.
							if (prev !== "archived") {
								await store.setWatchedState({ session: parentSession, state: "archived" }, server);
								const cascaded = await archiveUnpromotedDescendants(server, rows, parentSession);
								for (const sqId of cascaded) {
									if (parents.has(sqId)) {
										await store.setWatchedState({ session: sqId, state: "archived" }, server);
									}
								}
							}
						}

						await store.pruneWatched({ keep: [...parents] }, server);
						await syncWatches(workspacesToWatch);
					} finally {
						store.release();
					}
				}, lifeCtx);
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

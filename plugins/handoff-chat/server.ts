// Server facet for Handoff Chat & Sidequests:
// - Verifies caller permissions & `clientRequestId` idempotency.
// - Serializes `<base> (handoff N)` naming per parent workspace.
// - Creates the fresh session in the source's parent workspace (inheriting `shared`).
// - Records durable lineage (`parent*`, `root*`, `depth`, `status`), summarizes into a native `pi.reset` marker,
//   names the session by the summary's title, starts it when asked, and marks lineage `ready`.
// - On failure after session creation, removes BOTH the partial session and its lineage row.
// - Serves `SidequestView` with strict per-caller `SessionAccess` filtering (no private title/snippet leaks)
//   and `promote` (keeping the origin link read-only).
// - Registers `SessionRemoved` delete cascade and host-lifetime archive cascade.

import {
	allow,
	callerKeyOf,
	constant,
	type Ctx,
	defineFacet,
	deny,
	forbidden,
	invalid,
	method,
	nul,
	obj,
	PI_WORKSPACE,
	type PersonId,
	type PiRoamPrincipal,
	type Reference,
	SessionId,
	sessionOf,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Gives, makeWorkspace, ServerRuntime, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { setupOf } from "../answer-actions/contract.server.ts";
import {
	probeLiveSession,
	probeSessionStateForCaller,
	registerArchiveCascade,
	removeUnpromotedDescendants,
	withLineageLock,
} from "./cascade.ts";
import {
	type DestinationRow,
	HandoffService,
	HandoffWorker,
	type LineageNode,
	type SidequestRow,
	SidequestView,
} from "./contract.ts";
import { runHandoff } from "./handoff-orchestrator.ts";
import { ancestorsOf, lineageFieldsForChild } from "./lineage.ts";
import { handoffChatPlugin } from "./plugin.ts";
import { nextHandoffName } from "./prompt.ts";
import { type SidequestRecord, SidequestStore, serveSidequestStore } from "./store.ts";

/** Local server-only helper so `SessionRemoved` can obtain `ServerRuntime` cleanly inside a served object. */
const SidequestDeleteCascade = handoffChatPlugin.local("delete-cascade", {
	version: 1,
	params: {},
	members: {
		onRemoved: method(obj({ session: SessionId }), nul()),
	},
});

/** Serialize `<base> (handoff N)` allocation + `makeWorkspace` per parent workspace. */
const parentLocks = new Map<WorkspaceId, Promise<void>>();

async function withParentLock<T>(parentId: WorkspaceId, fn: () => Promise<T>): Promise<T> {
	const previous = parentLocks.get(parentId) ?? Promise.resolve();
	let release!: () => void;
	const current = new Promise<void>((resolve) => {
		release = resolve;
	});
	const chain = previous.then(() => current);
	parentLocks.set(parentId, chain);
	await previous;
	try {
		return await fn();
	} finally {
		release();
		if (parentLocks.get(parentId) === chain) parentLocks.delete(parentId);
	}
}

/** Deduplicate concurrent submissions sharing `(person, clientRequestId)`. */
const inFlightRequests = new Map<
	string,
	Promise<{ readonly session: SessionId; readonly name: string; readonly sidequest?: SidequestRow }>
>();

async function canReadSession(
	server: Ctx<PiRoamPrincipal>,
	session: SessionId,
	callerKey: ReturnType<typeof callerKeyOf>,
): Promise<{ readonly readable: boolean; readonly agentThing?: unknown }> {
	const accessRef = await server.get(SessionAccess, { session, callerKey });
	try {
		const access = accessRef.answer.value;
		if (access === null || !access.ticks.includes("read")) {
			return { readable: false };
		}
		return {
			readable: true,
			agentThing: access.agentThing,
		};
	} finally {
		accessRef.release();
	}
}

async function canPromoteSession(
	server: Ctx<PiRoamPrincipal>,
	session: SessionId,
	parentWorkspace: WorkspaceId,
	callerKey: ReturnType<typeof callerKeyOf>,
): Promise<boolean> {
	const sessionGives = await server.get(Gives, { workspace: session, callerKey });
	try {
		const answer = sessionGives.answers.value[session];
		if (answer?.ticks.includes("rename")) return true;
	} finally {
		sessionGives.release();
	}
	const parentGives = await server.get(Gives, { workspace: parentWorkspace, callerKey });
	try {
		const answer = parentGives.answers.value[parentWorkspace];
		return answer?.ticks.includes("move") === true;
	} finally {
		parentGives.release();
	}
}

async function resolveSidequestRow(
	server: Ctx<PiRoamPrincipal>,
	callerCtx: Ctx<PiRoamPrincipal>,
	record: SidequestRecord,
	callerKey: ReturnType<typeof callerKeyOf>,
	canPromote?: boolean,
): Promise<SidequestRow> {
	const selfProbe = await probeLiveSession(server, record.session);
	const parentWorkspace =
		selfProbe.live && selfProbe.parent !== null ? selfProbe.parent : record.parentWorkspace;
	const promoteAllowed =
		canPromote ?? (await canPromoteSession(server, record.session, parentWorkspace, callerKey));
	const parentProbe = await probeSessionStateForCaller(server, callerCtx, record.parentSession);
	const parentAccess = parentProbe.state === "live" ? await canReadSession(server, record.parentSession, callerKey) : { readable: false };
	const parentState =
		parentProbe.state === "live" ? (parentAccess.readable ? "live" : "unavailable") : parentProbe.state;
	const parentName = parentState === "live" ? parentProbe.name : null;
	return {
		session: record.session,
		name: selfProbe.live ? selfProbe.name : record.name,
		parentWorkspace,
		parentSession: record.parentSession,
		parentConversation: record.parentConversation,
		parentEntryId: record.parentEntryId,
		parentTimestamp: record.parentTimestamp,
		...(record.parentSnippet.length > 0 && parentState === "live" ? { parentSnippet: record.parentSnippet } : {}),
		rootSession: record.rootSession,
		rootConversation: record.rootConversation,
		rootEntryId: record.rootEntryId,
		depth: record.depth,
		promoted: record.promoted,
		promotedAt: record.promotedAt,
		status: record.status,
		createdAt: record.createdAt,
		parentState,
		parentName,
		canPromote: promoteAllowed,
	};
}

async function buildChainFor(
	server: Ctx<PiRoamPrincipal>,
	callerCtx: Ctx<PiRoamPrincipal>,
	recordsBySession: ReadonlyMap<SessionId, SidequestRecord>,
	targetSession: SessionId,
	callerKey: ReturnType<typeof callerKeyOf>,
): Promise<LineageNode[]> {
	const edgeChain = ancestorsOf(recordsBySession, targetSession);
	if (edgeChain.length === 0) return [];
	const rootSession = edgeChain[0]!.parentSession;
	const nodes: LineageNode[] = [];

	// Node 0: root session
	const rootProbe = await probeSessionStateForCaller(server, callerCtx, rootSession);
	const rootAccess = rootProbe.state === "live" ? await canReadSession(server, rootSession, callerKey) : { readable: false };
	const firstEdge = edgeChain[0]!;
	nodes.push({
		session: rootSession,
		name: rootProbe.state === "live" && rootAccess.readable ? rootProbe.name : null,
		accessible: rootProbe.state === "live" && rootAccess.readable,
		state: rootProbe.state === "live" ? (rootAccess.readable ? "live" : "unavailable") : rootProbe.state,
		...(rootProbe.state === "live" && rootAccess.readable
			? {
					conversation: firstEdge.parentConversation,
					entryId: firstEdge.parentEntryId,
					timestamp: firstEdge.parentTimestamp,
					...(firstEdge.parentSnippet.length > 0 ? { snippet: firstEdge.parentSnippet } : {}),
				}
			: {}),
		promoted: false,
		depth: 0,
	});

	for (let i = 0; i < edgeChain.length; i += 1) {
		const edge = edgeChain[i]!;
		const nextEdge = edgeChain[i + 1];
		const probe = await probeSessionStateForCaller(server, callerCtx, edge.session);
		const access = probe.state === "live" ? await canReadSession(server, edge.session, callerKey) : { readable: false };
		const readable = probe.state === "live" && access.readable;
		nodes.push({
			session: edge.session,
			name: readable ? probe.name : null,
			accessible: readable,
			state: probe.state === "live" ? (readable ? "live" : "unavailable") : probe.state,
			...(readable && nextEdge !== undefined
				? {
						conversation: nextEdge.parentConversation,
						entryId: nextEdge.parentEntryId,
						timestamp: nextEdge.parentTimestamp,
						...(nextEdge.parentSnippet.length > 0 ? { snippet: nextEdge.parentSnippet } : {}),
					}
				: {}),
			promoted: edge.promoted,
			status: edge.status,
			depth: edge.depth,
		});
	}
	return nodes;
}

const peopleOnly = (_params: object, principal: PiRoamPrincipal) =>
	constant(
		principal.kind === "person"
			? allow({ person: principal.person })
			: deny("handoff-chat: signed-in people only"),
	);

export default defineFacet((host, self) => {
	serveSidequestStore(host);
	registerArchiveCascade(host);

	host.serve(SidequestDeleteCascade, (_params, facetSelf) => {
		const runtime = facetSelf.registry(ServerRuntime);
		return {
			onRemoved: async ({ session }, ctx) => {
				await runtime.value.host.root(async (server) => {
					const store = await server.get(SidequestStore, {});
					try {
						await removeUnpromotedDescendants(server, store, session);
					} finally {
						store.release();
					}
				}, ctx);
				return null;
			},
		};
	});

	// Cascade delete unpromoted descendant sidequests when a parent session is permanently removed.
	self.contribute(SessionRemoved, async (session, ctx) => {
		const cascade = await ctx.get(SidequestDeleteCascade, {});
		try {
			await cascade.onRemoved({ session }, ctx);
		} finally {
			cascade.release();
		}
	});

	host.serve(
		HandoffService,
		(_params, principal, { person }, facetSelf) => {
			const runtime = facetSelf.registry(ServerRuntime);
			return {
				handoff: async (
					{ session, timestamp, instructions, conversation, model: picked, start, clientRequestId },
					ctx,
				) => {
					const firstMessage = start === true ? instructions?.trim() : undefined;
					const requestKey =
						clientRequestId !== undefined && clientRequestId.length > 0 ? `${person}:${clientRequestId}` : undefined;

					const run = async () => {
						return runtime.value.host.root(async (server) => {
							const callerKey = callerKeyOf({ kind: "person", person });

							// 1. Verify caller can read the source session's agent thing.
							const accessRef = await server.get(SessionAccess, { session, callerKey });
							let agentThingId;
							try {
								const access = accessRef.answer.value;
								if (access === null || !access.ticks.includes("read")) {
									throw forbidden("handoff-chat: you do not have access to read this session");
								}
								agentThingId = access.agentThing;
							} finally {
								accessRef.release();
							}

							// 2. Check durable idempotency by `(person, clientRequestId)` before creating anything.
							const store = await server.get(SidequestStore, {});
							try {
								if (clientRequestId !== undefined && clientRequestId.length > 0) {
									const existing = await store.findByRequest({ createdBy: person, clientRequestId }, server);
									if (existing !== null) {
										if (existing.status === "ready") {
											const sidequest = await resolveSidequestRow(server, ctx, existing, callerKey);
											return { session: existing.session, name: sidequest.name, sidequest };
										}
										// Interrupted `summarizing` row with no live in-flight request: inspect the session directly.
										// Require positive evidence before removing any session or lineage record:
										// - live + committed work (`pi.reset`, input, or answer) -> heal to `ready`
										// - live + confirmed empty -> delete empty workspace, then remove lineage row
										// - archived or parent unavailable/uncertain -> preserve session & record, reject loudly
										// - parent live + session neither live nor archived -> already deleted, clear stale row
										const live = await probeLiveSession(server, existing.session);
										if (live.live) {
											let committed = false;
											const worker = await server.get(HandoffWorker, { session: existing.session });
											try {
												committed = await worker.hasCommittedWork({}, server);
											} finally {
												worker.release();
											}
											if (committed) {
												const healed =
													(await store.markReady({ session: existing.session, name: live.name }, server)) ?? existing;
												const sidequest = await resolveSidequestRow(server, ctx, healed, callerKey);
												return { session: healed.session, name: sidequest.name, sidequest };
											}
											if (live.parent === null) {
												throw new Error(
													`handoff-chat: cannot remove abandoned sidequest ${existing.session} without parent workspace`,
												);
											}
											const parentCleanup = await server.get(Workspace, { workspace: live.parent });
											try {
												const move = withTicks(parentCleanup, "move");
												if (move === undefined) {
													throw new Error(
														`handoff-chat: missing move tick to clean up abandoned sidequest ${existing.session}`,
													);
												}
												await move.removeWorkspace({ workspace: existing.session }, server);
											} finally {
												parentCleanup.release();
											}
											await store.remove({ session: existing.session }, server);
										} else {
											const parentLive = await probeLiveSession(server, existing.parentWorkspace);
											if (!parentLive.live) {
												throw new Error(
													`handoff-chat: parent workspace for interrupted sidequest ${existing.session} is unavailable; keeping record for retry`,
												);
											}
											const callerState = await probeSessionStateForCaller(server, ctx, existing.session);
											if (callerState.state === "archived") {
												throw new Error(
													`handoff-chat: interrupted sidequest ${existing.session} is archived; restore it or start a new sidequest`,
												);
											}
											if (callerState.state === "live") {
												throw new Error(
													`handoff-chat: interrupted sidequest ${existing.session} state changed during recovery; retry`,
												);
											}
											// Parent is live, server confirms session is not live, and caller's ArchivedPlace confirms it is not archived:
											// workspace deletion already succeeded earlier, so only the stale lineage record remains.
											await store.remove({ session: existing.session }, server);
										}
									}
								}

								// 3. Read source session workspace info (name, parent, private).
								const sourceRef = await server.get(Workspace, { workspace: session });
								let sourceName: string;
								let parentId: WorkspaceId;
								let shared = true;
								try {
									const info = sourceRef.info.value;
									if (info.kind !== SessionWorkspace.name || info.parent === null) {
										throw invalid("args", "handoff-chat: only a session workspace can be handed off");
									}
									sourceName = info.name;
									parentId = info.parent;
									if (info.present) shared = !info.private;
								} finally {
									sourceRef.release();
								}

								// 4. Verify caller can create a session in the parent workspace.
								const givesRef = await server.get(Gives, { workspace: parentId, callerKey });
								try {
									const parentAccess = givesRef.answers.value[parentId];
									if (parentAccess === undefined || !parentAccess.makes?.includes(SessionWorkspace.name)) {
										throw forbidden("handoff-chat: you do not have permission to create a chat here");
									}
								} finally {
									givesRef.release();
								}

								// 5. The model and folder to start with: those of the conversation the answer is in, unless the person
								// picked another model (making the session checks that it is offered there).
								const setup = await setupOf({ session, agentThing: agentThingId, conversation }, server);
								const { location } = setup;
								const model = picked ?? setup.model;

								if (model === null) {
									throw invalid("args", "handoff-chat: configure a model on this session before handing off");
								}

								const parentEdge = (await store.get({ session }, server)) ?? undefined;
								let madeRecord: SidequestRecord | undefined;

								const sourceWorker = await server.get(HandoffWorker, { session });
								try {
									const result = await runHandoff(
										{
											readContext: () =>
												sourceWorker.readContextUpTo(
													{
														...(conversation === undefined ? {} : { conversation }),
														timestamp,
													},
													server,
												),
											createSession: () =>
												withParentLock(parentId, async () => {
													const parentRef = await server.get(Workspace, { workspace: parentId });
													let siblingNames: string[];
													try {
														const childrenWatch = await parentRef.children.watch(server);
														await childrenWatch.stop();
														siblingNames = childrenWatch.value.rows.map((row) => row.name);
													} finally {
														parentRef.release();
													}
													const nextName = nextHandoffName(sourceName, siblingNames);

													const things = await server.get(Things, {});
													try {
														const made = await makeWorkspace(
															things,
															SessionWorkspace,
															{
																workspace: parentId,
																name: nextName,
																input: {
																	shared,
																	model,
																	location: location === null ? null : { kind: "folder", location },
																	nameFromFirstMessage: false,
																},
																by: { kind: "person", person: person as PersonId },
															},
															server,
														);
														return { session: sessionOf(made.workspace), name: nextName };
													} finally {
														things.release();
													}
												}),
											onCreated: async (newSession, madeAs, context) => {
												const sourceConv = (context.conversation ?? conversation ?? "main") as typeof parentEdge extends undefined ? string : string;
												const cutoff = context.cutoff as NonNullable<typeof context.cutoff>;
												const lineage = lineageFieldsForChild({
													parentEdge,
													sourceSession: session,
													sourceConversation: sourceConv as SidequestRecord["parentConversation"],
													cutoff,
												});
												madeRecord = {
													session: newSession,
													name: madeAs,
													parentWorkspace: parentId,
													parentSession: session,
													parentConversation: sourceConv as SidequestRecord["parentConversation"],
													parentEntryId: cutoff,
													parentTimestamp: timestamp,
													parentSnippet: context.snippet ?? "",
													rootSession: lineage.rootSession,
													rootConversation: lineage.rootConversation,
													rootEntryId: lineage.rootEntryId,
													depth: lineage.depth,
													promoted: false,
													promotedAt: null,
													status: "summarizing",
													createdAt: Date.now(),
													clientRequestId: clientRequestId ?? "",
													createdBy: person,
												};
												await store.put(madeRecord, server);
											},
											runHandoff: async (newSession, transcriptText) => {
												const targetWorker = await server.get(HandoffWorker, { session: newSession });
												try {
													const { title } = await targetWorker.runHandoff(
														{
															transcriptText,
															...(instructions === undefined ? {} : { instructions }),
														},
														server,
													);
													return title;
												} finally {
													targetWorker.release();
												}
											},
											nameSession: async (newSession, title, madeAs) => {
												const made = await server.get(Workspace, { workspace: newSession });
												try {
													const now = made.info.value.name;
													if (now !== madeAs) return now;
													const rename = withTicks(made, "rename");
													if (rename === undefined) throw new Error("missing rename tick on the new session");
													await rename.setName({ name: title }, server);
													return title;
												} finally {
													made.release();
												}
											},
											...(firstMessage === undefined || firstMessage.length === 0
												? {}
												: {
														startSession: async (newSession: SessionId) => {
															const control = await server.get(SessionControl, { session: newSession });
															try {
																const name = principal.kind === "person" ? principal.name : "";
																await control.send(
																	{
																		text: firstMessage,
																		author: { kind: "person", person: person as PersonId, name },
																		requestId: "handoff",
																	},
																	server,
																);
															} finally {
																control.release();
															}
														},
													}),
											onReady: async (newSession, name) => {
												const updated = await store.markReady({ session: newSession, name }, server);
												if (updated !== null) madeRecord = updated;
											},
											removeSession: async (newSession) => {
												await store.remove({ session: newSession }, server);
												const parentCleanup = await server.get(Workspace, { workspace: parentId });
												try {
													const move = withTicks(parentCleanup, "move");
													if (move !== undefined) {
														await move.removeWorkspace({ workspace: newSession }, server);
													}
												} finally {
													parentCleanup.release();
												}
											},
										},
										{ session, timestamp, conversation },
									);
									const finalRecord = madeRecord ?? (await store.get({ session: result.session }, server));
									if (finalRecord === null) return result;
									const sidequest = await resolveSidequestRow(server, ctx, finalRecord, callerKey, true);
									return { ...result, sidequest };
								} finally {
									sourceWorker.release();
								}
							} finally {
								store.release();
							}
						}, ctx);
					};

					if (requestKey === undefined) return run();
					const existingPromise = inFlightRequests.get(requestKey);
					if (existingPromise !== undefined) return existingPromise;
					const promise = run().finally(() => {
						if (inFlightRequests.get(requestKey) === promise) inFlightRequests.delete(requestKey);
					});
					inFlightRequests.set(requestKey, promise);
					return promise;
				},
			};
		},
		{ admit: peopleOnly },
	);

	host.serve(
		SidequestView,
		(_params, _principal, { person }, facetSelf) => {
			const runtime = facetSelf.registry(ServerRuntime);
			const storeRef = facetSelf.get(SidequestStore, {});
			const meta = facetSelf.liveQuery(storeRef.meta.one, { slot: "meta" }, { first: 1 });
			const callerKey = callerKeyOf({ kind: "person", person });

			const withStore = <T>(
				fn: (server: Ctx<PiRoamPrincipal>, store: Reference<typeof SidequestStore>) => Promise<T>,
				ctx: Ctx<PiRoamPrincipal>,
			) =>
				runtime.value.host.root(async (server) => {
					const store = await server.get(SidequestStore, {});
					try {
						return await fn(server, store);
					} finally {
						store.release();
					}
				}, ctx);

			return {
				version: facetSelf.derive([meta], ([{ rows }]) => rows[0]?.version ?? 0),

				list: (_args, ctx) =>
					withStore(async (server, store) => {
						const records = await store.all({}, server);
						const visible: SidequestRow[] = [];
						for (const record of records) {
							const access = await canReadSession(server, record.session, callerKey);
							if (!access.readable) continue;
							const probe = await probeLiveSession(server, record.session);
							if (!probe.live) continue;
							visible.push(await resolveSidequestRow(server, ctx, record, callerKey));
						}
						visible.sort((a, b) => a.createdAt - b.createdAt || a.session.localeCompare(b.session));
						return visible;
					}, ctx),

				lineage: ({ session }, ctx) =>
					withStore(async (server, store) => {
						const access = await canReadSession(server, session, callerKey);
						if (!access.readable) {
							throw forbidden("handoff-chat: you do not have access to read this session");
						}
						const records = await store.all({}, server);
						const bySession = new Map(records.map((row) => [row.session, row]));
						const selfRecord = bySession.get(session);
						const chain = selfRecord !== undefined ? await buildChainFor(server, ctx, bySession, session, callerKey) : [];
						const selfRow =
							selfRecord !== undefined
								? await resolveSidequestRow(server, ctx, selfRecord, callerKey)
								: null;
						const children: SidequestRow[] = [];
						for (const record of records) {
							if (record.parentSession !== session) continue;
							const childAccess = await canReadSession(server, record.session, callerKey);
							if (!childAccess.readable) continue;
							const probe = await probeLiveSession(server, record.session);
							if (!probe.live) continue;
							children.push(await resolveSidequestRow(server, ctx, record, callerKey));
						}
						children.sort((a, b) => a.createdAt - b.createdAt || a.session.localeCompare(b.session));
						return {
							session,
							isSidequest: selfRecord !== undefined,
							chain,
							children,
							self: selfRow,
						};
					}, ctx),

				destinations: (_args, ctx) =>
					runtime.value.host.root(async (server) => {
						const results: DestinationRow[] = [];
						const rootRef = await server.get(Workspace, { workspace: PI_WORKSPACE });
						let rootId: WorkspaceId;
						let rootName: string;
						try {
							const info = rootRef.info.value;
							if (!info.present) return results;
							rootId = info.workspace;
							rootName = info.name;
						} finally {
							rootRef.release();
						}

						const visited = new Set<WorkspaceId>();
						const queue: { id: WorkspaceId; name: string; kind: string; depth: number }[] = [
							{ id: rootId, name: rootName, kind: "pi", depth: 0 },
						];
						while (queue.length > 0 && results.length < 200) {
							const current = queue.shift()!;
							if (visited.has(current.id)) continue;
							visited.add(current.id);

							const givesRef = await server.get(Gives, { workspace: current.id, callerKey });
							let canMakeSession = false;
							try {
								const answer = givesRef.answers.value[current.id];
								canMakeSession = answer?.makes?.includes(SessionWorkspace.name) === true;
							} finally {
								givesRef.release();
							}
							if (canMakeSession) {
								results.push({
									workspace: current.id,
									name: current.depth === 0 ? "Global" : current.name,
									kind: current.kind,
									isRoot: current.depth === 0,
									depth: current.depth,
								});
							}

							const wsRef = await server.get(Workspace, { workspace: current.id });
							try {
								if (!wsRef.info.value.present) continue;
								const childrenWatch = await wsRef.children.watch(server);
								await childrenWatch.stop();
								for (const child of childrenWatch.value.rows) {
									if (child.kind === SessionWorkspace.name || child.kind === "chrisbyboston.learn.library") continue;
									if (visited.has(child.workspace)) continue;
									queue.push({ id: child.workspace, name: child.name, kind: child.kind, depth: current.depth + 1 });
								}
							} finally {
								wsRef.release();
							}
						}
						return results;
					}, ctx),

				promote: ({ session, workspace, name }, ctx) =>
					withStore(
						(server, store) =>
							withLineageLock(async () => {
								const access = await canReadSession(server, session, callerKey);
								if (!access.readable) {
									throw forbidden("handoff-chat: you do not have access to this session");
								}
								const existing = await store.get({ session }, server);
								if (existing === null) {
									throw invalid("args", "handoff-chat: this session is not a sidequest");
								}

								const sessionRef = await server.get(Workspace, { workspace: session });
								let currentParent: WorkspaceId;
								let currentName: string;
								try {
									const info = sessionRef.info.value;
									if (!info.present || info.parent === null) {
										throw invalid("args", "handoff-chat: sidequest is no longer live");
									}
									currentParent = info.parent;
									currentName = info.name;

									if (!(await canPromoteSession(server, session, currentParent, callerKey))) {
										throw forbidden("handoff-chat: you do not have permission to promote this sidequest");
									}

									const nextName = name?.trim();
									if (nextName !== undefined && nextName.length > 0 && nextName !== currentName) {
										const rename = withTicks(sessionRef, "rename");
										if (rename === undefined) {
											throw forbidden("handoff-chat: you do not have permission to rename this sidequest");
										}
										await rename.setName({ name: nextName }, server);
										currentName = nextName;
									}
								} finally {
									sessionRef.release();
								}

								let targetWorkspace = workspace ?? currentParent;
								if (targetWorkspace !== currentParent) {
									const fromGives = await server.get(Gives, { workspace: currentParent, callerKey });
									try {
										const fromAnswer = fromGives.answers.value[currentParent];
										if (fromAnswer === undefined || !fromAnswer.ticks.includes("move")) {
											throw forbidden("handoff-chat: you do not have permission to move this sidequest out of its workspace");
										}
									} finally {
										fromGives.release();
									}
									const toGives = await server.get(Gives, { workspace: targetWorkspace, callerKey });
									try {
										const toAnswer = toGives.answers.value[targetWorkspace];
										if (toAnswer === undefined || !toAnswer.makes?.includes(SessionWorkspace.name)) {
											throw forbidden("handoff-chat: you do not have permission to place a session in that workspace");
										}
									} finally {
										toGives.release();
									}
									const fromRef = await server.get(Workspace, { workspace: currentParent });
									try {
										const move = withTicks(fromRef, "move");
										if (move === undefined) {
											throw forbidden("handoff-chat: cannot move this sidequest");
										}
										await move.moveWorkspace({ workspace: session, to: targetWorkspace }, server);
									} finally {
										fromRef.release();
									}
								}

								const updated = await store.markPromoted(
									{
										session,
										parentWorkspace: targetWorkspace,
										name: currentName,
										promotedAt: Date.now(),
									},
									server,
								);
								if (updated === null) {
									throw invalid("args", "handoff-chat: sidequest record disappeared during promotion");
								}
								const sidequest = await resolveSidequestRow(server, ctx, updated, callerKey, true);
								return { session, workspace: targetWorkspace, name: currentName, sidequest };
							}),
						ctx,
					),
			};
		},
		{ admit: peopleOnly },
	);
});

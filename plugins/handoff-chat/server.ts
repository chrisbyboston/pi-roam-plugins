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

import type { EntryId } from "@earendil-works/pi-durable";
import {
	allow,
	BACKGROUND_CONTEXT,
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
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Gives, makeWorkspace, ServerRuntime, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { type AgentThingId, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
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
import { nameFromPrompt, nextHandoffName } from "./prompt.ts";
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

/** The sidequests whose handoff runs in this server right now: only they show as summarizing. */
const summarizing = new Set<SessionId>();

/**
 * Sends the person's first message to `session`. Its request id is the handoff's own, so sending it again after an
 * interrupted handoff never asks twice.
 */
async function sendFirstMessage(
	server: Ctx<PiRoamPrincipal>,
	session: SessionId,
	text: string,
	person: PersonId,
	name: string,
): Promise<void> {
	const control = await server.get(SessionControl, { session });
	try {
		await control.send({ text, author: { kind: "person", person, name }, requestId: "handoff" }, server);
	} finally {
		control.release();
	}
}

/** Removes `session` from `workspace`, the workspace it is in. */
async function removeSessionFrom(server: Ctx<PiRoamPrincipal>, workspace: WorkspaceId, session: SessionId): Promise<void> {
	const parent = await server.get(Workspace, { workspace });
	try {
		const move = withTicks(parent, "move");
		if (move === undefined) throw new Error(`handoff-chat: missing move tick to clean up abandoned sidequest ${session}`);
		await move.removeWorkspace({ workspace: session }, server);
	} finally {
		parent.release();
	}
}

/** How far `session`'s main conversation got (see `HandoffWorker.progress`). */
async function progressOf(server: Ctx<PiRoamPrincipal>, session: SessionId) {
	const worker = await server.get(HandoffWorker, { session });
	try {
		return await worker.progress({}, server);
	} finally {
		worker.release();
	}
}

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

/** What a row says of its handoff: `summarizing` only while it runs, never for one a restart cut off. */
function statusOf(record: SidequestRecord): SidequestRecord["status"] {
	return record.status === "summarizing" && summarizing.has(record.session) ? "summarizing" : "ready";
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
	const parentReadable =
		parentProbe.state === "live" && (await canReadSession(server, record.parentSession, callerKey)).readable;
	const parentState = parentProbe.state === "live" && !parentReadable ? "unavailable" : parentProbe.state;
	const parentName = parentProbe.state === "live" && parentReadable ? parentProbe.name : null;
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
		status: statusOf(record),
		createdAt: record.createdAt,
		beside: selfProbe.live && parentProbe.state === "live" && selfProbe.parent === parentProbe.parent,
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
			status: statusOf(edge),
			depth: edge.depth,
		});
	}
	return nodes;
}

const peopleOnly = (_params: object, principal: PiRoamPrincipal) =>
	constant(principal.kind === "person" ? allow({}) : deny("handoff-chat: signed-in people only"));

/** The person `principal` is: `peopleOnly` admitted no one else. */
function personOf(principal: PiRoamPrincipal): PersonId {
	if (principal.kind !== "person") throw forbidden("handoff-chat: signed-in people only");
	return principal.person;
}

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
		(_params, principal, _admitted, facetSelf) => {
			const person = personOf(principal);
			const runtime = facetSelf.registry(ServerRuntime);
			return {
				handoff: async (
					{ session, timestamp, instructions, conversation, model: picked, start, clientRequestId },
					ctx,
				) => {
					const firstMessage = start === true ? instructions?.trim() : undefined;
					const personName = principal.kind === "person" ? principal.name : "";
					const requestKey =
						clientRequestId !== undefined && clientRequestId.length > 0 ? `${person}:${clientRequestId}` : undefined;

					// Not the call's own context: a page that closes, reloads or goes elsewhere lets go of its call, and the
					// sidequest is made all the same. Asked again, the page finds it by its request.
					const run = async () => {
						return runtime.value.host.root(async (server) => {
							const callerKey = callerKeyOf({ kind: "person", person });

							// 1. Verify caller can read the source session's agent thing.
							const accessRef = await server.get(SessionAccess, { session, callerKey });
							let agentThingId: AgentThingId;
							try {
								const access = accessRef.answer.value;
								if (access === null || !access.ticks.includes("read")) {
									throw forbidden("handoff-chat: you do not have access to read this session");
								}
								// The one thing of its kind in a session.
								agentThingId = access.agentThing as AgentThingId;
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
										// - live + summarized -> send the first message if it never went, then heal to `ready`
										// - live + someone wrote in it already -> theirs now: heal to `ready`
										// - live + confirmed empty -> delete empty workspace, then remove lineage row
										// - archived or parent unavailable/uncertain -> preserve session & record, reject loudly
										// - parent live + session neither live nor archived -> already deleted, clear stale row
										const live = await probeLiveSession(server, existing.session);
										if (live.live) {
											const { summarized, worked } = await progressOf(server, existing.session);
											if (summarized || worked) {
												if (summarized && firstMessage !== undefined && firstMessage.length > 0)
													await sendFirstMessage(server, existing.session, firstMessage, person, personName);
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
											await removeSessionFrom(server, live.parent, existing.session);
											await store.remove({ session: existing.session }, server);
										} else {
											// Require authoritative deletion evidence from `SessionRemoved`, never caller-scoped
											// `ArchivedPlace` denial (which also triggers when visibility was revoked or a parent changed).
											const confirmedDeleted = await store.isDeleted({ session: existing.session }, server);
											if (!confirmedDeleted) {
												throw new Error(
													`handoff-chat: interrupted sidequest ${existing.session} is archived or inaccessible; preserving lineage record`,
												);
											}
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
													const nextName = nameFromPrompt(firstMessage) ?? nextHandoffName(sourceName, siblingNames);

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
																by: { kind: "person", person: person },
															},
															server,
														);
														return { session: sessionOf(made.workspace), name: nextName };
													} finally {
														things.release();
													}
												}),
											onCreated: async (newSession, madeAs, context) => {
												// The orchestrator, a pure helper, carries the worker's own ids as plain values.
												const sourceConversation = (context.conversation ?? conversation) as ConversationKey;
												const cutoff = context.cutoff as EntryId;
												const lineage = lineageFieldsForChild({
													parentEdge,
													sourceSession: session,
													sourceConversation,
													cutoff,
												});
												const made: SidequestRecord = {
													session: newSession,
													name: madeAs,
													parentWorkspace: parentId,
													parentSession: session,
													parentConversation: sourceConversation,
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
												madeRecord = made;
												summarizing.add(newSession);
												await store.put(made, server);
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
														startSession: (newSession: SessionId) =>
															sendFirstMessage(server, newSession, firstMessage, person, personName),
													}),
											onReady: async (newSession, name) => {
												const updated = await store.markReady({ session: newSession, name }, server);
												if (updated !== null) madeRecord = updated;
											},
											removeSession: async (newSession) => {
												// A summary written, or a message someone sent meanwhile, is kept: a retry goes on from it.
												const { summarized, worked } = await progressOf(server, newSession);
												if (summarized || worked) return;
												// The session first: were it refused, the row stays, for a retry to find what is left.
												await removeSessionFrom(server, parentId, newSession);
												await store.remove({ session: newSession }, server);
											},
										},
										{ session, timestamp, conversation },
									);
									if (madeRecord !== undefined) summarizing.delete(madeRecord.session);
									const finalRecord = madeRecord ?? (await store.get({ session: result.session }, server));
									if (finalRecord === null) return result;
									const sidequest = await resolveSidequestRow(server, ctx, finalRecord, callerKey, true);
									return { ...result, sidequest };
								} finally {
									sourceWorker.release();
									// A handoff that ended without marking its row ready stops showing as summarizing.
									if (madeRecord !== undefined) {
										summarizing.delete(madeRecord.session);
										if (madeRecord.status !== "ready") await store.touch({}, server);
									}
								}
							} finally {
								store.release();
							}
						}, BACKGROUND_CONTEXT);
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
		(_params, principal, _admitted, facetSelf) => {
			const person = personOf(principal);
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
								if (statusOf(existing) === "summarizing") {
									throw invalid("args", "This sidequest is still being prepared. Promote it once it has started.");
								}

								// Renamed and moved as the person, so Pi Roam's own rules decide at the commit (a move also asks
								// Share on the session and Move at both places).
								const sessionRef = await ctx.get(Workspace, { workspace: session });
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
										await rename.setName({ name: nextName }, ctx);
										currentName = nextName;
									}
								} finally {
									sessionRef.release();
								}

								const targetWorkspace = workspace ?? currentParent;
								if (targetWorkspace !== currentParent) {
									const fromRef = await ctx.get(Workspace, { workspace: currentParent });
									try {
										const move = withTicks(fromRef, "move");
										if (move === undefined) {
											throw forbidden("handoff-chat: you do not have permission to move this sidequest out of its workspace");
										}
										await move.moveWorkspace({ workspace: session, to: targetWorkspace }, ctx);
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

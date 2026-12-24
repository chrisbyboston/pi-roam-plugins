// Server facet for Fork Chat: verifies the signed-in person's access, resolves the `<base> (N)` name
// under a per-parent lock, creates the new session in the same parent workspace, and copies entries across workers
// via `runFork` (with explicit error logging and tested cleanup on partial failure).

import {
	allow,
	callerKeyOf,
	constant,
	defineFacet,
	deny,
	forbidden,
	invalid,
	type PersonId,
	type PiRoamPrincipal,
	sessionOf,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Gives, makeWorkspace, ServerRuntime, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, ConversationChoice, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ForkService, ForkWorker } from "./contract.ts";
import { runFork } from "./fork-orchestrator.ts";
import { nextForkName } from "./naming.ts";

/** Serialize `<base> (N)` allocation + `makeWorkspace` per parent workspace so concurrent forks never collide. */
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

export default defineFacet((host) => {
	host.serve(
		ForkService,
		(_params, _principal, { person }, self) => {
			const runtime = self.registry(ServerRuntime);
			return {
				fork: async ({ session, timestamp, conversation }, ctx) => {
					return runtime.value.host.root(async (server) => {
						const callerKey = callerKeyOf({ kind: "person", person });

						// 1. Verify caller can read the source session's agent thing.
						const accessRef = await server.get(SessionAccess, { session, callerKey });
						let agentThingId;
						try {
							const access = accessRef.answer.value;
							if (access === null || !access.ticks.includes("read")) {
								throw forbidden("fork-chat: you do not have access to read this session");
							}
							agentThingId = access.agentThing;
						} finally {
							accessRef.release();
						}

						// 2. Read source session workspace info (name, parent, private).
						const sourceRef = await server.get(Workspace, { workspace: session });
						let sourceName: string;
						let parentId: WorkspaceId;
						let shared = true;
						try {
							const info = sourceRef.info.value;
							if (info.kind !== SessionWorkspace.name || info.parent === null) {
								throw invalid("args", "fork-chat: only a session workspace can be forked");
							}
							sourceName = info.name;
							parentId = info.parent;
							if (info.present) shared = !info.private;
						} finally {
							sourceRef.release();
						}

						// 3. Verify caller can create a session in the parent workspace.
						const givesRef = await server.get(Gives, { workspace: parentId, callerKey });
						try {
							const parentAccess = givesRef.answers.value[parentId];
							if (parentAccess === undefined || !parentAccess.makes?.includes(SessionWorkspace.name)) {
								throw forbidden("fork-chat: you do not have permission to create a chat here");
							}
						} finally {
							givesRef.release();
						}

						// 4. Read the model and working location: the session's, which its main conversation's always are, or a
						// subagent's own where it has them.
						const agentRef = await server.get(AgentKind.contract, { workspace: session, thing: agentThingId });
						let model;
						let location;
						try {
							model = agentRef.model.value;
							location = agentRef.location.value;
							if (conversation !== undefined) {
								const choices = await agentRef.settings.watch(server);
								await choices.stop();
								const own = choices.value.rows.find((row) => row.conversation === conversation)?.location;
								// Absent: it follows the session. `null`: it works nowhere, as chosen.
								if (own !== undefined) location = own;
								const choiceRef = await server.get(ConversationChoice, { session, conversation });
								try {
									model = choiceRef.model.value ?? model;
								} finally {
									choiceRef.release();
								}
							}
						} finally {
							agentRef.release();
						}

						// 5. Orchestrate read → locked create → seed → cleanup with explicit logging.
						const sourceWorker = await server.get(ForkWorker, { session });
						try {
							return await runFork(
								{
									readFirstPage: () =>
										sourceWorker.readPage(
											{
												...(conversation === undefined ? {} : { conversation }),
												timestamp,
											},
											server,
										),
									readNextPage: (cutoff, after) =>
										sourceWorker.readPage(
											{
												...(conversation === undefined ? {} : { conversation }),
												cutoff,
												after,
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
											const nextName = nextForkName(sourceName, siblingNames);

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
									seedPage: async (newSession, entries, idMap) => {
										const targetWorker = await server.get(ForkWorker, { session: newSession });
										try {
											const seeded = await targetWorker.seedPage({ entries: [...entries], idMap: [...idMap] }, server);
											return seeded.added;
										} finally {
											targetWorker.release();
										}
									},
									removeSession: async (newSession) => {
										const parentCleanup = await server.get(Workspace, { workspace: parentId });
										try {
											const move = withTicks(parentCleanup, "move");
											if (move === undefined) {
												throw new Error(`missing move tick on parent workspace ${parentId}`);
											}
											await move.removeWorkspace({ workspace: newSession }, server);
										} finally {
											parentCleanup.release();
										}
									},
									logError: (message, details) => {
										console.error(message, details);
									},
									invalidCutoffError: () => invalid("args", "fork-chat: could not resolve fork point"),
								},
								{ session, parentId, timestamp, conversation },
							);
						} finally {
							sourceWorker.release();
						}
					}, ctx);
				},
			};
		},
		{
			admit: (_params, principal: PiRoamPrincipal) =>
				constant(
					principal.kind === "person"
						? allow({ person: principal.person })
						: deny("fork-chat: signed-in people only"),
				),
		},
	);
});

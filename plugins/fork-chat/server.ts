// Server facet for Fork Chat: verifies the signed-in person's access, resolves the `<base> (N)` name,
// creates the new session in the same parent workspace, and copies entries across workers.

import type { EntryId } from "@earendil-works/pi-durable";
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
	type SessionId,
	sessionOf,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Gives, makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ForkService, ForkWorker, type IdPair } from "./contract.ts";
import { nextForkName } from "./naming.ts";

export default defineFacet((host) => {
	host.serve(
		ForkService,
		(_params, _principal, { person }) => ({
			fork: async ({ session, timestamp, conversation }, ctx) => {
				return host.root(async (server) => {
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
					let parentId;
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

					// 4. Read source agent's default model and working location.
					const agentRef = await server.get(AgentKind.contract, { workspace: session, thing: agentThingId });
					let model;
					let location;
					try {
						model = agentRef.model.value;
						location = agentRef.location.value;
					} finally {
						agentRef.release();
					}

					// 5. List sibling workspace names in parent to pick `<base> (N)`.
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

					// 6. Read the first page (and verify the target answer exists) BEFORE creating the new session.
					const sourceWorker = await server.get(ForkWorker, { session });
					let newSession: SessionId | undefined;
					try {
						const first = await sourceWorker.readPage(
							{
								...(conversation === undefined ? {} : { conversation }),
								timestamp,
							},
							server,
						);
						if (first.cutoff === null) {
							throw invalid("args", "fork-chat: could not resolve fork point");
						}

						// 7. Create the new session workspace as the signed-in person.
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
							newSession = sessionOf(made.workspace);
						} finally {
							things.release();
						}

						// 8. Seed copied entries into the new session's main conversation.
						const targetWorker = await server.get(ForkWorker, { session: newSession });
						try {
							let idMap: IdPair[] = [];
							let page = first;
							while (true) {
								if (page.entries.length > 0) {
									const seeded = await targetWorker.seedPage({ entries: page.entries, idMap }, server);
									idMap = [...idMap, ...seeded.added];
								}
								if (page.done || page.lastId === null) break;
								page = await sourceWorker.readPage(
									{
										...(conversation === undefined ? {} : { conversation }),
										cutoff: first.cutoff as EntryId,
										after: page.lastId,
									},
									server,
								);
							}
						} finally {
							targetWorker.release();
						}

						return { session: newSession, name: nextName };
					} catch (error) {
						// Best-effort cleanup if seeding fails after session creation.
						if (newSession !== undefined) {
							try {
								const parentCleanup = await server.get(Workspace, { workspace: parentId });
								try {
									const move = withTicks(parentCleanup, "move");
									if (move !== undefined) {
										await move.removeWorkspace({ workspace: newSession }, server);
									}
								} finally {
									parentCleanup.release();
								}
							} catch {
								// Ignore cleanup errors so the original error surfaces.
							}
						}
						throw error;
					} finally {
						sourceWorker.release();
					}
				}, ctx);
			},
		}),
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

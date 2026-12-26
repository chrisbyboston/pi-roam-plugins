// Server facet for Handoff Chat: verifies caller permissions, serializes `<base> (handoff N)` naming
// per parent workspace, creates the fresh session, triggers summarization into a native `pi.reset` marker, names the
// session by the summary's title and sends the focus as the person's first message when the chat is to start on it.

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
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Gives, makeWorkspace, ServerRuntime, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { setupOf } from "../answer-actions/contract.server.ts";
import { HandoffService, HandoffWorker } from "./contract.ts";
import { runHandoff } from "./handoff-orchestrator.ts";
import { nextHandoffName } from "./prompt.ts";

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

export default defineFacet((host) => {
	host.serve(
		HandoffService,
		(_params, principal, { person }, self) => {
			const runtime = self.registry(ServerRuntime);
			return {
				handoff: async ({ session, timestamp, instructions, conversation, model: picked, start }, ctx) => {
					const firstMessage = start === true ? instructions?.trim() : undefined;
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

						// 2. Read source session workspace info (name, parent, private).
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

						// 3. Verify caller can create a session in the parent workspace.
						const givesRef = await server.get(Gives, { workspace: parentId, callerKey });
						try {
							const parentAccess = givesRef.answers.value[parentId];
							if (parentAccess === undefined || !parentAccess.makes?.includes(SessionWorkspace.name)) {
								throw forbidden("handoff-chat: you do not have permission to create a chat here");
							}
						} finally {
							givesRef.release();
						}

						// 4. The model and folder to start with: those of the conversation the answer is in, unless the person
						// picked another model (making the session checks that it is offered there).
						const setup = await setupOf({ session, agentThing: agentThingId, conversation }, server);
						const { location } = setup;
						const model = picked ?? setup.model;

						if (model === null) {
							throw invalid("args", "handoff-chat: configure a model on this session before handing off");
						}

						const sourceWorker = await server.get(HandoffWorker, { session });
						try {
							return await runHandoff(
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
									removeSession: async (newSession) => {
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
						: deny("handoff-chat: signed-in people only"),
				),
		},
	);
});

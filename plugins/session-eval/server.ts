// The server handles private, reusable inspectors (inspect-server.ts) and one-off evaluations (below).

import {
	allow,
	type Ctx,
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
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	Gives,
	makeWorkspace,
	OneThing,
	ServerRuntime,
	SessionAccess,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { type AgentThingId, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { setupOf } from "../answer-actions/contract.server.ts";
import { EvalService, EvalWorker } from "./contract.ts";
import { serveInspector } from "./inspect-server.ts";
import { evalMessage } from "./prompt.ts";

type Server = Ctx<PiRoamPrincipal>;

export default defineFacet((host) => {
	serveInspector(host);
	host.serve(
		EvalService,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "person") throw forbidden("session-eval: signed-in people only");
			const { person } = principal;
			const runtime = self.registry(ServerRuntime);
			return {
				evaluate: ({ session, conversation, prompt, model }, ctx) =>
					runtime.value.host.root(async (server) => {
						if (prompt.trim() === "") throw invalid("args", "session-eval: the prompt is empty");
						const callerKey = callerKeyOf({ kind: "person", person });

						// The store holds all a session has, its agents' instructions too: what Session Info asks, Configure.
						const access = (await server.get(SessionAccess, { session, callerKey })).answer.value;
						if (access === null || !access.ticks.includes("configure"))
							throw forbidden("session-eval: evaluating a session needs Editor on it");

						const info = (await server.get(Workspace, { workspace: session })).info.value;
						if (info.kind !== SessionWorkspace.name || info.parent === null)
							throw invalid("args", "session-eval: only a session can be evaluated");
						const parent = info.parent;
						const gives = (await server.get(Gives, { workspace: parent, callerKey })).answers.value[parent];
						if (gives?.makes?.includes(SessionWorkspace.name) !== true)
							throw forbidden("session-eval: you can't make a session here");

						const located = await (await server.get(EvalWorker, { session })).locate(
							conversation === undefined ? {} : { conversation },
							server,
						);
						const { location } = await setupOf(
							{ session, agentThing: access.agentThing as AgentThingId, conversation },
							server,
						);
						const device = (await server.get(OneThing, { kind: ThisDevice.name })).thing.value;
						const message = evalMessage(prompt, {
							name: info.name,
							session,
							conversation: located.conversation,
							subagent: conversation !== undefined,
							newest: located.newest,
							store: located.store,
							folder: location === null ? null : { path: location.folder, here: location.machine === device },
						});

						const by = { kind: "person", person: person as PersonId } as const;
						const preset = (await nearestDefaults(parent, server)).location;
						const machine = preset?.kind === "folder" ? preset.location.machine : preset?.machine;
						const made = await makeWorkspace(
							await server.get(Things, {}),
							SessionWorkspace,
							{
								workspace: parent,
								name: `Eval: ${info.name}`,
								// What is left out comes from the session defaults there, as for any new session.
								input: {
									model,
									// It quotes a private session: never seen by more people.
									...(info.present && info.private ? { shared: false } : {}),
									// The store is on This device: a scratch folder there when the defaults start sessions elsewhere.
									...(machine === undefined || machine === device ? {} : { location: null }),
								},
								by,
							},
							server,
						);
						const evaluator = sessionOf(made.workspace);
						try {
							const author = { ...by, name: principal.kind === "person" ? principal.name : "" };
							await (await server.get(SessionControl, { session: evaluator })).send(
								{ text: message, author, requestId: "session-eval" },
								server,
							);
						} catch (error) {
							await removeSession(parent, evaluator, server).catch((cleanupError: unknown) =>
								console.error("[session-eval] an empty session was left behind:", { evaluator, cleanupError }),
							);
							throw error;
						}
						return { session: evaluator };
					}, ctx),
			};
		},
		{
			admit: (_params, principal: PiRoamPrincipal) =>
				constant(principal.kind === "person" ? allow({}) : deny("session-eval: signed-in people only")),
		},
	);
});

async function removeSession(parent: WorkspaceId, session: SessionId, server: Server): Promise<void> {
	const move = withTicks(await server.get(Workspace, { workspace: parent }), "move");
	if (move === undefined) throw new Error("missing move tick");
	await move.removeWorkspace({ workspace: session }, server);
}

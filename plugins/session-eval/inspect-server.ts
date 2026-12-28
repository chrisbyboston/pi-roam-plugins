import {
	allow,
	BACKGROUND_CONTEXT,
	type Ctx,
	callerKeyOf,
	constant,
	deny,
	eq,
	type FacetHost,
	forbidden,
	invalid,
	method,
	nul,
	obj,
	PersonId,
	type PiRoamPrincipal,
	query,
	SessionId,
	sessionOf,
	union,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Gives, makeWorkspace, ServerRuntime, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { AgentKind, type AgentThingId, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { evidence } from "./evidence.ts";
import { Diagnostics, Inspector, InspectWorker } from "./inspect-contract.ts";
import { sessionEvalPlugin as plugin } from "./plugin.ts";

type Server = Ctx<PiRoamPrincipal>;
const Pair = { person: PersonId, source: SessionId };
const Link = { ...Pair, inspector: SessionId };
// One active inspector per (person, source). Replacing an archived inspector revokes its old link.
const Links = plugin.table("inspections", {
	version: 1,
	columns: Link,
	key: ["person", "source"],
	indexes: { by_inspector: ["inspector"], by_source: ["source"] },
});
const Store = plugin.local("inspection-store", {
	version: 1,
	params: {},
	members: {
		find: method(obj(Pair), union([SessionId, nul()])),
		sourceOf: method(obj({ inspector: SessionId }), union([obj(Link), nul()])),
		bind: method(obj(Link)),
	},
});

async function access(server: Server, person: PersonId, source: SessionId) {
	const callerKey = callerKeyOf({ kind: "person", person });
	const role = await server.get(SessionAccess, { session: source, callerKey });
	if (!role.answer.value?.ticks.includes("configure"))
		throw forbidden("Session Inspector needs Editor on the source session.");
	return role;
}

async function privateChat(server: Server, person: PersonId, session: SessionId) {
	const callerKey = callerKeyOf({ kind: "person", person });
	const role = await server.get(SessionAccess, { session, callerKey });
	if (!role.answer.value?.ticks.includes("configure")) return false;
	const workspace = await server.get(Workspace, { workspace: session });
	const info = workspace.info.value;
	return info.present && info.private;
}

export function serveInspector(host: FacetHost<PiRoamPrincipal>) {
	host.serve(Store, (_params, self) => {
		const links = self.table(Links);
		self.contribute(SessionRemoved, async (session, ctx) => {
			await self.tx(async (tx) => {
				const rows = (
					await tx.page(
						links,
						query(Links).where((r) => eq(r.source, session)),
						10000,
					)
				).items;
				const own = (
					await tx.page(
						links,
						query(Links).where((r) => eq(r.inspector, session)),
						1,
					)
				).items;
				for (const { person, source } of [...rows, ...own]) tx.delete(links, { person, source });
			}, ctx);
		});
		return {
			find: (pair, ctx) => self.tx(async (tx) => (await tx.get(links, pair))?.inspector ?? null, ctx),
			sourceOf: ({ inspector }, ctx) =>
				self.tx(
					async (tx) =>
						(
							await tx.page(
								links,
								query(Links).where((r) => eq(r.inspector, inspector)),
								1,
							)
						).items[0] ?? null,
					ctx,
				),
			bind: (link, ctx) =>
				self.tx(async (tx) => {
					tx.put(links, link);
					return null;
				}, ctx),
		};
	});

	// Only this server can choose the source. A worker cannot impersonate another inspector, and each read
	// needs the creating person's *current* permission (including after a move, archive or share change).
	host.serve(
		Diagnostics,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "worker") throw forbidden("Inspector worker only");
			const runtime = self.registry(ServerRuntime);
			return {
				read: (asked, ctx) =>
					runtime.value.host.root(async (server) => {
						const inspector = principal.session;
						const link = await (await server.get(Store, {})).sourceOf({ inspector }, server);
						if (!link || !(await privateChat(server, link.person, inspector)))
							throw forbidden("No active private inspection here.");
						const { person, source } = link;
						const role = await access(server, person, source);
						const agentThing = role.answer.value!.agentThing as AgentThingId;
						const agent = await server.get(AgentKind.contract, { workspace: source, thing: agentThing });
						const conversation = asked.conversation ?? agent.main.value;
						const conversations =
							asked.view === "agent" || conversation !== agent.main.value
								? await agent.conversations.watch(server)
								: undefined;
						await conversations?.stop();
						if (
							conversation !== agent.main.value &&
							!conversations?.value.rows.some((row) => row.conversation === conversation)
						)
							throw invalid("args", "Choose a conversation listed in the agent view.");
						let result: string;
						if (asked.view === "agent") {
							const settings = await agent.settings.watch(server);
							await settings.stop();
							result = evidence(
								{
									main: agent.main.value,
									model: agent.model.value,
									location: agent.location.value,
									conversations: conversations?.value.rows,
									settings: settings.value.rows,
								},
								asked.offset,
							);
						} else {
							result = await (await server.get(InspectWorker, { session: source })).read(
								{ ...asked, conversation: conversation ?? undefined },
								server,
							);
						}
						if (!role.answer.value?.ticks.includes("configure")) throw forbidden("Session access changed.");
						return result;
					}, ctx),
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "worker" ? allow({}) : deny("Inspector worker only")),
		},
	);

	const pending = new Map<string, Promise<SessionId>>();
	host.serve(
		Inspector,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "person") throw forbidden("Sign in to inspect a session.");
			const runtime = self.registry(ServerRuntime);
			const { person, name } = principal;
			const by = { kind: "person", person } as const;
			const find = async (source: SessionId, server: Server) => {
				await access(server, person, source);
				const store = await server.get(Store, {});
				if (await store.sourceOf({ inspector: source }, server))
					throw invalid("args", "This is already an inspector. Open the original session to inspect it.");
				const session = await store.find({ person, source }, server);
				return session && (await privateChat(server, person, session)) ? session : null;
			};
			return {
				find: ({ source }, ctx) => runtime.value.host.root((server) => find(source, server), ctx),
				ask: ({ source, model, text, request }) => {
					if (!text.trim()) throw invalid("args", "Ask a question first.");
					const key = `${person}/${source}`;
					// Serialize concurrent first sends. Finish even if the pane closes midway. Durable dedupes retries.
					const run = () =>
						runtime.value.host.root(async (server) => {
							const existing = await find(source, server);
							const send = async (session: SessionId) =>
								(await server.get(SessionControl, { session })).send(
									{ text, author: { ...by, name }, requestId: `inspect:${request}` },
									server,
								);
							if (existing) {
								await send(existing);
								return existing;
							}
							const info = (await server.get(Workspace, { workspace: source })).info.value;
							if (info.parent === null || info.kind !== SessionWorkspace.name)
								throw invalid("args", "Choose a session.");
							const workspace = info.parent;
							const grants = await server.get(Gives, { workspace, callerKey: callerKeyOf(by) });
							if (!grants.answers.value[workspace]?.makes?.includes(SessionWorkspace.name))
								throw forbidden("You can't create an inspector here.");
							const made = await makeWorkspace(
								await server.get(Things, {}),
								SessionWorkspace,
								{
									workspace,
									by,
									name: `Inspect: ${info.name}`.slice(0, 200),
									input: { model, shared: false, nameFromFirstMessage: false },
								},
								server,
							);
							const inspector = sessionOf(made.workspace);
							try {
								await (await server.get(InspectWorker, { session: inspector })).prepare({}, server);
								await (await server.get(Store, {})).bind({ person, source, inspector }, server);
								await send(inspector);
								return inspector;
							} catch (error) {
								const move = withTicks(await server.get(Workspace, { workspace }), "move");
								await move
									?.removeWorkspace({ workspace: inspector }, server)
									.catch((err) => console.error("[session-eval] inspector cleanup failed", err));
								throw error;
							}
						}, BACKGROUND_CONTEXT);
					const next = (pending.get(key) ?? Promise.resolve()).then(run, run);
					pending.set(key, next);
					return next.finally(() => {
						if (pending.get(key) === next) pending.delete(key);
					});
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({}) : deny("Sign in to inspect a session.")),
		},
	);
}

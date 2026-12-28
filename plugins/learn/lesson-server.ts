// The server side of the Learn button under an answer: makes the lesson in `LearnLibrary` as the Learn app does, on the
// chat's model and in its folder, with the chat up to the answer as its context.

import {
	allow,
	BACKGROUND_CONTEXT,
	type Ctx,
	callerKeyOf,
	constant,
	deny,
	type FacetHost,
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
import {
	Gives,
	makeThing,
	makeWorkspace,
	ServerRuntime,
	SessionAccess,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { type AgentThingId, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { setupOf } from "../answer-actions/contract.server.ts";
import { lessonContext, TEACH_ANSWER } from "./answer-lesson.ts";
import { type AnswerInChat, LearnApp, LearnLibrary, LessonService, LessonWorker, TutorKind } from "./contract.ts";
import { lessonOf } from "./lesson-of.ts";
import { messages } from "./messages.ts";
import { oneAtATime } from "./one-at-a-time.ts";
import { LessonStore } from "./store.ts";

/** The longest name Pi Roam takes. */
const MAX_NAME = 200;

type Server = Ctx<PiRoamPrincipal>;
type Person = { readonly kind: "person"; readonly person: PersonId };

export function serveLessons(host: FacetHost<PiRoamPrincipal>): void {
	const inTurn = oneAtATime();
	host.serve(
		LessonService,
		(_params, principal, _admitted, self) => {
			// `admit` lets in nobody else.
			if (principal.kind !== "person") throw forbidden("learn: signed-in people only");
			const runtime = self.registry(ServerRuntime);
			const { person, name } = principal;
			const by = { kind: "person", person } as const;
			return {
				teach: async ({ session, conversation, timestamp }) => {
					const answer = `${conversation ?? "main"}:${timestamp}`;
					// To its end even if the page leaves: the next press then finds a whole lesson, never half of one.
					const work = async (server: Server) => {
						const callerKey = callerKeyOf(by);
						const access = (await server.get(SessionAccess, { session, callerKey })).answer.value;
						if (access === null || !access.ticks.includes("read"))
							throw forbidden("learn: you do not have access to read this session");
						const source = (await server.get(Workspace, { workspace: session })).info.value.name;
						const agentThing = access.agentThing as AgentThingId;
						const store = await server.get(LessonStore, {});
						const about = { person, session, answer };
						return lessonOf<SessionId, AnswerInChat>({
							kept: async () => {
								const lesson = await store.lessonOf(about, server);
								return lesson !== null && (await isLive(lesson, server)) ? lesson : undefined;
							},
							chat: async () => {
								const worker = await server.get(LessonWorker, { session });
								const of = conversation === undefined ? {} : { conversation };
								return worker.readUpTo({ ...of, timestamp }, server);
							},
							make: async () => {
								const library = await inTurn("library", () => libraryFor(by, session, server));
								const { model: own, location } = await setupOf({ session, agentThing, conversation }, server);
								const model = own ?? (await nearestDefaults(library, server)).model;
								if (model === null)
									throw invalid("args", "learn: no model", { message: messages.message("chooseModelFirst") });
								const made = await makeWorkspace(
									await server.get(Things, {}),
									SessionWorkspace,
									{
										workspace: library,
										// Until the tutor names it by its topic, on its first turn.
										name: `Learn: ${source}`.slice(0, MAX_NAME),
										input: {
											model,
											location: location === null ? null : { kind: "folder", location },
											// It holds a chat others may not see, in a place they may.
											shared: false,
											nameFromFirstMessage: false,
											opensWith: LearnApp,
										},
										by,
									},
									server,
								);
								return sessionOf(made.workspace);
							},
							start: async (lesson, chat) => {
								// The tutor first: its prompt holds from the first answer.
								const tutor = { workspace: lesson, name: "Visual tutor", input: {}, by };
								await makeThing(await server.get(Things, {}), TutorKind, tutor, server);
								await (await server.get(LessonWorker, { session: lesson })).startFrom(
									{ context: lessonContext(source, chat) },
									server,
								);
								await (await server.get(SessionControl, { session: lesson })).send(
									{ text: TEACH_ANSWER, author: { ...by, name }, requestId: "learn-answer" },
									server,
								);
							},
							keep: async (lesson) => {
								await store.keep({ ...about, lesson }, server);
							},
							remove: async (lesson) => {
								const parent = (await server.get(Workspace, { workspace: lesson })).info.value.parent;
								if (parent === null) throw new Error("the lesson has no parent");
								const move = withTicks(await server.get(Workspace, { workspace: parent }), "move");
								if (move === undefined) throw new Error("missing move tick");
								await move.removeWorkspace({ workspace: lesson }, server);
							},
							report: (what, error) => console.error(`[learn] ${what}:`, { session, answer, error }),
						});
					};
					const lesson = await inTurn(`${person}/${session}/${answer}`, () =>
						runtime.value.host.root(work, BACKGROUND_CONTEXT),
					);
					return { lesson };
				},
			};
		},
		{
			admit: (_params, principal: PiRoamPrincipal) =>
				constant(principal.kind === "person" ? allow({}) : deny("learn: signed-in people only")),
		},
	);
}

/** Whether `lesson` is neither archived nor deleted. */
async function isLive(lesson: SessionId, server: Server): Promise<boolean> {
	const found = await (await server.get(Things, {})).archivedOf({ workspaces: [lesson] }, server);
	return found.some(({ workspace, archived }) => workspace === lesson && !archived);
}

/**
 * The Learn library `by` may make a lesson in, of those in the places from Global down to `session`, made in the first of
 * them they may make one in where there is none: Global's; for a guest, theirs.
 */
async function libraryFor(by: Person, session: SessionId, server: Server): Promise<WorkspaceId> {
	const refused = () => forbidden("learn: no lesson here", { message: messages.message("cantStartHere") });
	const mayMake = async (workspace: WorkspaceId, kind: string) => {
		const gives = await server.get(Gives, { workspace, callerKey: callerKeyOf(by) });
		return gives.answers.value[workspace]?.makes?.some((made) => made === kind) === true;
	};
	const places: WorkspaceId[] = [];
	let at = (await server.get(Workspace, { workspace: session })).info.value.parent;
	while (at !== null) {
		places.unshift(at);
		at = (await server.get(Workspace, { workspace: at })).info.value.parent;
	}
	for (const place of places) {
		const children = await (await server.get(Workspace, { workspace: place })).children.watch(server);
		await children.stop();
		for (const row of children.value.rows)
			if (row.kind === LearnLibrary.name && (await mayMake(row.workspace, SessionWorkspace.name)))
				return row.workspace;
	}
	let within: WorkspaceId | undefined;
	for (const place of places) if (within === undefined && (await mayMake(place, LearnLibrary.name))) within = place;
	if (within === undefined) throw refused();
	const made = { workspace: within, name: "Learn", input: {}, by };
	return (await makeWorkspace(await server.get(Things, {}), LearnLibrary, made, server)).workspace;
}

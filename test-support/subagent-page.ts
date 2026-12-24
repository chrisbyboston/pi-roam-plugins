// Test only: a page open on a subagent's pane, for the buttons under its answer. The session's main conversation and
// the subagent's each hold a question and an answer with the SAME timestamp, so a button that acts on the wrong
// conversation gets the wrong history instead of just failing. The subagent has a model and a folder of its own.

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { EntryId } from "@earendil-works/pi-durable";
import {
	BACKGROUND_CONTEXT,
	callerKeyOf,
	type PersonId,
	type SessionId,
	sessionOf,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { openPage, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";
import { ForkWorker } from "../plugins/fork-chat/contract.ts";
import { FixtureWorker } from "./subagent-fixture/contract.ts";

const PLUGINS = resolve(import.meta.dirname, "../plugins");
const FIXTURE = resolve(import.meta.dirname, "subagent-fixture");
const ANSWERED_AT = 1_700_000_010_000;

/** A question and its answer, their `data.note`s and texts naming the conversation they were written to. */
function turn(where: string) {
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
	return [
		{
			oldId: 1 as EntryId,
			kind: "pi.user",
			model: [{ role: "user", content: [{ type: "text", text: `${where} question` }], timestamp: ANSWERED_AT - 500 }],
			data: { note: `${where} question` },
		},
		{
			oldId: 2 as EntryId,
			kind: "pi.assistant",
			model: [
				{
					role: "assistant",
					content: [{ type: "text", text: `${where} answer` }],
					api: "faux",
					provider: "faux",
					model: "faux-1",
					usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost },
					stopReason: "stop",
					timestamp: ANSWERED_AT,
				},
			],
			data: { note: `${where} answer` },
		},
	];
}

/** Opens the page on the subagent's pane with this repository's `plugins`; `script` is what the model answers. */
export async function openSubagentPage(options: { readonly plugins: readonly string[]; readonly script?: string[] }) {
	const ctx = BACKGROUND_CONTEXT;
	const folder = await realpath(await mkdtemp(join(tmpdir(), "subagent-folder-")));
	const opened = await openPage(
		{
			plugins: [TEST_MODEL_PROVIDER, FIXTURE, ...options.plugins.map((name) => join(PLUGINS, name))],
			as: (server, c) =>
				server.host.root(async (root) => {
					const things = await root.get(Things, {});
					return { kind: "person", person: (await things.owner({}, root)) as PersonId, name: "Owner" };
				}, c),
			viewport: { width: 1600, height: 900, phone: false },
		},
		ctx,
	).catch(async (error: unknown) => {
		await rm(folder, { recursive: true, force: true });
		throw error;
	});
	const close = async () => {
		await opened.close(ctx);
		await rm(folder, { recursive: true, force: true });
	};
	const { server, browser } = opened;
	const by = { kind: "person", person: opened.as.person } as const;

	/** The entries of `conversation` of `session` (its main one without), none for a conversation there isn't. */
	const entriesOf = (session: SessionId, conversation?: ConversationKey) =>
		server.host.root(async (root) => {
			const worker = await root.get(ForkWorker, { session });
			return (await worker.readPage({ limit: 50, ...(conversation === undefined ? {} : { conversation }) }, root)).entries;
		}, ctx);

	/** The notes of the entries `entriesOf` gives. */
	const notesOf = async (session: SessionId, conversation?: ConversationKey) =>
		(await entriesOf(session, conversation)).map((entry) => (entry.data as { note: string }).note);

	/** The model and the folder `session` works with. */
	const setupOf = (session: SessionId) =>
		server.host.root(async (root) => {
			const access = await root.get(SessionAccess, { session, callerKey: callerKeyOf(by) });
			const agent = await root.get(AgentKind.contract, { workspace: session, thing: access.answer.value!.agentThing });
			return { model: agent.model.value, location: agent.location.value };
		}, ctx);

	try {
		const workspace = await server.host.root(
			async (root) => (await root.get(Workspace, { workspace: "" as never })).info.value.workspace,
			ctx,
		);
		const provider = await testModelProvider(server, { workspace, by, script: options.script ?? ["ok"] }, ctx);
		const model = { provider, model: "faux-1" as ModelId, thinking: "off" } as const;
		const { session, subagent, setup } = await server.host.root(async (root) => {
			const made = await makeWorkspace(
				await root.get(Things, {}),
				SessionWorkspace,
				{ workspace, name: "Parent", input: { shared: true, model, location: null, nameFromFirstMessage: false }, by },
				root,
			);
			const id = sessionOf(made.workspace);
			const worker = await root.get(ForkWorker, { session: id });
			await worker.seedPage({ entries: turn("main"), idMap: [] }, root);
			const conversation = await (await root.get(FixtureWorker, { session: id })).makeConversation({}, root);
			await worker.seedPage({ conversation, entries: turn("subagent"), idMap: [] }, root);
			const access = await root.get(SessionAccess, { session: id, callerKey: callerKeyOf(by) });
			const agent = await root.get(AgentKind.contract, { workspace: id, thing: access.answer.value!.agentThing });
			const own = {
				model: { ...model, model: "faux-thinking" as ModelId, thinking: "low" },
				location: { machine: agent.location.value!.machine, folder },
			} as const;
			await withTicks(agent, "spawn")!.addAgent({ conversation, name: "helper", ...own }, root);
			return { session: id, subagent: conversation, setup: own };
		}, ctx);
		await opened.open(`/w/${workspace}/${session}/-/~side/pi.subagents.pane/${subagent}?app=pi.coding.app`);
		const pane = `[data-subagents-pane="${subagent}"]`;

		/** Waits until a button opened another chat, and gives it; stops early at an error the button shows. */
		const openedChat = async (): Promise<SessionId> => {
			await browser.wait(
				`!location.pathname.includes(${JSON.stringify(session)}) || document.querySelector("[role=alert]") !== null`,
			);
			const { index, urls } = await browser.history();
			return new URL(urls[index]!).pathname.split("/").filter(Boolean)[2] as SessionId;
		};
		return { server, browser, session, subagent, setup, pane, entriesOf, notesOf, setupOf, openedChat, close };
	} catch (error) {
		await close();
		throw error;
	}
}

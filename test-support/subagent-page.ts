// A page open on a subagent's pane, for the buttons under its answer. The session's main conversation and the
// subagent's each hold an answer with the SAME timestamp, so a button that acts on the wrong conversation gets the wrong
// history instead of just failing. The subagent has a model and a folder of its own, backed by a stand-in provider.

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BACKGROUND_CONTEXT, callerKeyOf, type SessionId, withTicks } from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import { addTo, makeChat, ownerOf, piOf, plugins, type Step } from "./chats.ts";
import { type StandInOptions, standInProvider } from "./stand-in-provider.ts";
import { FixtureWorker } from "./subagent-fixture/contract.ts";

const ANSWERED_AT = 1_700_000_010_000;

/** What each conversation holds: a detail found in it alone. */
export const MAIN: readonly Step[] = [
	{ user: "Which bucket does the billing export write to?" },
	{ assistant: "The billing export writes to bucket ledger-7719.", at: ANSWERED_AT },
];
export const SUBAGENT: readonly Step[] = [
	{ user: "Rename the session cache key." },
	{
		assistant: "Renamed the session cache key to harbor-4482 in src/cache.ts. The old entries still need clearing.",
		at: ANSWERED_AT,
	},
];

export type SubagentPageOptions = {
	readonly answer?: StandInOptions["answer"];
};

/** Opens the page on the subagent's pane, with the plugins named, on a stand-in model provider. */
export async function openSubagentPage(
	...args: readonly string[] | readonly [readonly string[], SubagentPageOptions?]
) {
	const [first, second] = args;
	const names = Array.isArray(first) ? first : (args as readonly string[]);
	const options = Array.isArray(first) ? (second as SubagentPageOptions | undefined) : undefined;
	const ctx = BACKGROUND_CONTEXT;
	const folder = await realpath(await mkdtemp(join(tmpdir(), "subagent-folder-")));
	const provider = await standInProvider({
		models: [
			{ id: "mock-main", reasoning: true, thinking: "low" },
			{ id: "mock-subagent", reasoning: true, thinking: "off" },
		],
		answer: options?.answer ?? "Stand-in response.",
	});
	let opened: Awaited<ReturnType<typeof openPage>> | undefined;
	const close = async () => {
		await opened?.close(ctx);
		provider.close();
		await rm(folder, { recursive: true, force: true });
	};
	try {
		opened = await openPage(
			{
				plugins: [...plugins(...names), resolve(import.meta.dirname, "subagent-fixture")],
				as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
				viewport: { width: 1600, height: 900, phone: false },
			},
			ctx,
		);
		const { server, browser } = opened;
		const callerKey = callerKeyOf({ kind: "person", person: opened.as.person });
		const agentOf = async (session: SessionId, root: Parameters<Parameters<typeof server.host.root>[0]>[0]) => {
			const access = await root.get(SessionAccess, { session, callerKey });
			return root.get(AgentKind.contract, { workspace: session, thing: access.answer.value!.agentThing });
		};

		const [model, other] = await provider.addTo(server);
		const session = await makeChat(server, "Parent", model!, MAIN);
		const { subagent, setup } = await server.host.root(async (root) => {
			const conversation = await (await root.get(FixtureWorker, { session })).makeConversation({}, root);
			const agent = await agentOf(session, root);
			const own = { model: other!, location: { machine: agent.location.value!.machine, folder } };
			await withTicks(agent, "spawn")!.addAgent({ conversation, name: "helper", ...own }, root);
			return { subagent: conversation, setup: own };
		}, ctx);
		await addTo(server, session, SUBAGENT, subagent);
		await opened.open(`/w/${await piOf(server)}/${session}/-/~side/pi.subagents.pane/${subagent}?app=pi.coding.app`);

		/** The model and the folder `chat` works with. */
		const setupOf = (chat: SessionId) =>
			server.host.root(async (root) => {
				const agent = await agentOf(chat, root);
				return { model: agent.model.value, location: agent.location.value };
			}, ctx);
		/** Waits until a button opened another chat, and gives it; stops early at an error the button shows. */
		const openedChat = async (): Promise<SessionId> => {
			await browser.wait(
				`!location.pathname.includes(${JSON.stringify(session)}) || document.querySelector("[role=alert]") !== null`,
			);
			const { index, urls } = await browser.history();
			return new URL(urls[index]!).pathname.split("/").filter(Boolean)[2] as SessionId;
		};
		const pane = `[data-subagents-pane="${subagent}"]`;
		return { server, browser, session, subagent, setup, pane, setupOf, openedChat, provider, close };
	} catch (error) {
		await close();
		throw error;
	}
}

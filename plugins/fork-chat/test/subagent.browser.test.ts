// Headless Chromium: Fork pressed under a subagent's answer forks the subagent's conversation, not the main one.
// Both conversations hold an answer with the SAME timestamp, so a fork that looks in the wrong one copies the wrong
// history instead of just failing. The subagent works in a folder of its own, where the forked chat must start too.

import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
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
import { makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import { FixtureWorker } from "../../../test-support/subagent-fixture/contract.ts";
import { ForkWorker } from "../contract.ts";

const FORK_CHAT = resolve(import.meta.dirname, "..");
const ANSWER_ACTIONS = resolve(FORK_CHAT, "../answer-actions");
const FIXTURE = resolve(FORK_CHAT, "../../test-support/subagent-fixture");
const ANSWERED_AT = 1_700_000_010_000;

/** A question and its answer, their `data.note`s naming the conversation they were written to. */
function turn(where: string) {
	const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 };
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
					api: "anthropic-messages",
					provider: "anthropic",
					model: "test",
					usage: { ...usage, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: "stop",
					timestamp: ANSWERED_AT,
				},
			],
			data: { note: `${where} answer` },
		},
	];
}

test("browser e2e: Fork in a subagent's pane forks the subagent's conversation in its own folder", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const folder = await realpath(await mkdtemp(join(tmpdir(), "fork-chat-subagent-")));
	let opened: Awaited<ReturnType<typeof openPage>> | undefined;
	try {
		opened = await openPage(
			{
				plugins: [ANSWER_ACTIONS, FORK_CHAT, FIXTURE],
				as: (server, c) =>
					server.host.root(async (root) => {
						const things = await root.get(Things, {});
						return { kind: "person", person: (await things.owner({}, root)) as PersonId, name: "Owner" };
					}, c),
				viewport: { width: 1600, height: 900, phone: false },
			},
			ctx,
		);
		const { server, browser } = opened;
		const person = opened.as.person;

		/** The session's agent thing and the notes of `conversation` (its main one without). */
		const agentThingOf = (session: SessionId) =>
			server.host.root(async (root) => {
				const access = await root.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "person", person }) });
				return access.answer.value!.agentThing;
			}, ctx);
		const notesOf = (session: SessionId, conversation?: ConversationKey) =>
			server.host.root(async (root) => {
				const worker = await root.get(ForkWorker, { session });
				const page = await worker.readPage({ limit: 50, ...(conversation === undefined ? {} : { conversation }) }, root);
				return page.entries.map((entry) => (entry.data as { note: string }).note);
			}, ctx);

		const { rootId, session } = await server.host.root(async (root) => {
			const things = await root.get(Things, {});
			const id = (await root.get(Workspace, { workspace: "" as never })).info.value.workspace;
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: id,
					name: "Parent",
					input: { shared: true, model: null, location: null, nameFromFirstMessage: false },
					by: { kind: "person", person },
				},
				root,
			);
			return { rootId: id, session: sessionOf(made.workspace) };
		}, ctx);

		const thing = await agentThingOf(session);
		const { subagent, machine } = await server.host.root(async (root) => {
			const worker = await root.get(ForkWorker, { session });
			await worker.seedPage({ entries: turn("main"), idMap: [] }, root);
			const conversation = await (await root.get(FixtureWorker, { session })).makeConversation({}, root);
			await worker.seedPage({ conversation, entries: turn("subagent"), idMap: [] }, root);
			const agent = await root.get(AgentKind.contract, { workspace: session, thing });
			const on = agent.location.value!.machine;
			await withTicks(agent, "spawn")!.addAgent(
				{ conversation, name: "helper", location: { machine: on, folder } },
				root,
			);
			return { subagent: conversation, machine: on };
		}, ctx);

		await opened.open(`/w/${rootId}/${session}/-/~side/pi.subagents.pane/${subagent}?app=pi.coding.app`);
		const pane = `[data-subagents-pane="${subagent}"]`;
		await browser.wait(`document.querySelector(${JSON.stringify(`${pane} [data-fork-chat]`)}) !== null`);
		await browser.click(`${pane} [data-fork-chat]`);
		await browser.wait(
			`!location.pathname.includes(${JSON.stringify(session)}) || document.querySelector(${JSON.stringify(`${pane} [role=alert]`)}) !== null`,
		);

		const { index, urls } = await browser.history();
		const forked = new URL(urls[index]!).pathname.split("/").filter(Boolean)[2] as SessionId;
		assert.notEqual(forked, session, "Fork opened a new chat");
		assert.deepEqual(await notesOf(forked), ["subagent question", "subagent answer"]);
		const forkedThing = await agentThingOf(forked);
		await server.host.root(async (root) => {
			const agent = await root.get(AgentKind.contract, { workspace: forked, thing: forkedThing });
			assert.deepEqual(agent.location.value, { machine, folder }, "the forked chat works where the subagent does");
		}, ctx);

		// The chat it came from is as it was, both conversations.
		assert.deepEqual(await notesOf(session), ["main question", "main answer"]);
		assert.deepEqual(await notesOf(session, subagent), ["subagent question", "subagent answer"]);
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await opened?.close(ctx);
		await rm(folder, { recursive: true, force: true });
	}
});

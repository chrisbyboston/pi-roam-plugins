// Chats for tests and evals: made with a given history in a test's own Pi, read back, and talked to.

import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { EntryId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT, type PersonId, type SessionId, sessionOf, Workspace } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { TestServer } from "@earendil-works/pi-roam/v1/testing";
import type { ForkEntry } from "../plugins/fork-chat/contract.ts";
import { ForkWorker } from "../plugins/fork-chat/contract.ts";

const ctx = BACKGROUND_CONTEXT;

/** This repository's plugins, by folder name, as `testServer` and `openPage` take them. */
export const plugins = (...names: string[]) =>
	names.map((name) => join(resolve(import.meta.dirname, "../plugins"), name));

/** One step of a chat's history; `at` is the answer's time, which names it to the buttons under it. */
export type Step =
	| { readonly user: string }
	| { readonly assistant: string; readonly at?: number; readonly thinking?: string }
	| { readonly tool: string; readonly args: Record<string, unknown>; readonly result: string }
	/** What the context starts from: an earlier compaction or handoff. */
	| { readonly summary: string };

/** How long a real model may take over one short answer. */
const ANSWER_MS = 90_000;
const FIRST = 1_700_000_000_000;
const usage = {
	...{ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** `steps` as the entries a session stores. */
export function entriesOf(steps: readonly Step[]): ForkEntry[] {
	const entries: { kind: string; model: unknown; head?: "self" }[] = [];
	steps.forEach((step, index) => {
		const timestamp = FIRST + index * 1000;
		const said = (content: unknown[], stopReason: string, at = timestamp) => ({
			kind: "pi.assistant",
			model: [
				{
					role: "assistant",
					content,
					api: "test",
					provider: "test",
					model: "test",
					usage,
					stopReason,
					timestamp: at,
				},
			],
		});
		if ("user" in step) {
			entries.push({
				kind: "pi.user",
				model: [{ role: "user", content: [{ type: "text", text: step.user }], timestamp }],
			});
		} else if ("assistant" in step) {
			const thinking = step.thinking === undefined ? [] : [{ type: "thinking", thinking: step.thinking }];
			entries.push(said([...thinking, { type: "text", text: step.assistant }], "stop", step.at));
		} else if ("tool" in step) {
			const id = `call-${index}`;
			entries.push(said([{ type: "toolCall", id, name: step.tool, arguments: step.args }], "toolUse"));
			const content = [{ type: "text", text: step.result }];
			const result = { role: "toolResult", toolCallId: id, toolName: step.tool, content, isError: false, timestamp };
			entries.push({ kind: "pi.tool_result", model: [result] });
		} else {
			entries.push({ kind: "pi.reset", model: [{ role: "user", content: step.summary, timestamp }], head: "self" });
		}
	});
	return entries.map(({ kind, model, head }, index) => {
		const oldId = (index + 1) as EntryId;
		return { oldId, kind, model, data: null, ...(head === undefined ? {} : { head: oldId }) } as ForkEntry;
	});
}

/** The owner of `server`, whom tests act as. */
export const ownerOf = (server: TestServer): Promise<PersonId> =>
	server.host.root(async (root) => (await (await root.get(Things, {})).owner({}, root)) as PersonId, ctx);

/** Pi itself, where the tests' chats are made. */
export const piOf = (server: TestServer) =>
	server.host.root(async (root) => (await root.get(Workspace, { workspace: "" as never })).info.value.workspace, ctx);

/** Makes chat `name` running on `model` with `steps` as its history. */
export async function makeChat(
	server: TestServer,
	name: string,
	model: ModelChoice,
	steps: readonly Step[],
): Promise<SessionId> {
	const by = { kind: "person", person: await ownerOf(server) } as const;
	const workspace = await piOf(server);
	return server.host.root(async (root) => {
		const input = { shared: true, model, location: null, nameFromFirstMessage: false };
		const made = await makeWorkspace(
			await root.get(Things, {}),
			SessionWorkspace,
			{ workspace, name, input, by },
			root,
		);
		const session = sessionOf(made.workspace);
		await addTo(server, session, steps);
		return session;
	}, ctx);
}

/** Adds `steps` to `session`'s `conversation` (its main one without). */
export async function addTo(
	server: TestServer,
	session: SessionId,
	steps: readonly Step[],
	conversation?: ConversationKey,
) {
	const to = conversation === undefined ? {} : { conversation };
	await server.host.root(async (root) => {
		await (await root.get(ForkWorker, { session })).seedPage({ ...to, entries: entriesOf(steps), idMap: [] }, root);
	}, ctx);
}

/** The entries of `session`'s `conversation` (its main one without), oldest first. */
export async function readChat(server: TestServer, session: SessionId, conversation?: ConversationKey) {
	const of = conversation === undefined ? {} : { conversation };
	return server.host.root(
		async (root) => (await (await root.get(ForkWorker, { session })).readPage({ ...of, limit: 100 }, root)).entries,
		ctx,
	);
}

/** The newest answer in `session`, once it has one and works on nothing. */
export async function answered(server: TestServer, session: SessionId, timeoutMs = ANSWER_MS): Promise<string> {
	return server.host.root(async (root) => {
		const control = await root.get(SessionControl, { session });
		let lastState = "unknown";
		let lastAnswers = 0;
		for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(200)) {
			const { state, answers } = await control.answer({ entries: 20 }, root);
			lastState = state;
			lastAnswers = answers.length;
			if (state === "idle" && answers.length > 0) return answers.at(-1)!.text;
		}
		throw new Error(
			`timed out after ${timeoutMs}ms waiting for an answer in session ${session} (last state=${lastState}, answers=${lastAnswers})`,
		);
	}, ctx);
}

/** The words of `entries`, thinking left out, one text per entry. */
export function wordsOf(entries: readonly ForkEntry[]): string[] {
	return entries.map(({ model }) =>
		((model ?? []) as { content: string | { type: string; text?: string }[] }[])
			.flatMap(({ content }) => (typeof content === "string" ? [content] : content.map((part) => part.text ?? "")))
			.join("\n"),
	);
}

/** The names of the chats in Pi. */
export const chatNames = async (server: TestServer): Promise<string[]> => {
	const workspace = await piOf(server);
	return server.host.root(async (root) => {
		const children = await (await root.get(Workspace, { workspace })).children.watch(root);
		await children.stop();
		return children.value.rows.map((row) => row.name).sort();
	}, ctx);
};

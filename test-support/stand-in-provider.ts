// A stand-in OpenAI-compatible model provider for deterministic tests: supports scripted or held answers, optional
// thinking/failure responses, multiple models (with reasoning), and captures every parsed request sent to it.

import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, until, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { type ModelId, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { type TestServer, within } from "@earendil-works/pi-roam/v1/testing";

export type CapturedRequest = {
	readonly model: string;
	readonly messages: readonly { readonly role: string; readonly content: unknown }[];
	readonly tools?: readonly unknown[];
	readonly reasoning_effort?: string;
	readonly raw: string;
};

export type StandInToolCall = {
	readonly id?: string;
	readonly name: string;
	readonly arguments: Record<string, unknown>;
};

export type StandInReply =
	| string
	| { readonly text?: string; readonly thinking?: string; readonly toolCalls?: readonly StandInToolCall[] }
	| { readonly status: number; readonly body?: string };

export type StandInModelSpec = {
	readonly id: string;
	readonly reasoning?: boolean;
	readonly thinking?: ModelChoice["thinking"];
};

export type StandInOptions = {
	readonly models?: readonly StandInModelSpec[];
	readonly answer: StandInReply | ((request: CapturedRequest) => StandInReply | Promise<StandInReply>);
};

type Hold = {
	readonly match: (request: CapturedRequest) => boolean;
	readonly arrive: () => void;
	readonly promise: Promise<void>;
};

/**
 * Starts a local stand-in provider. Passing a string keeps the simple one-model (`mock-model`) behavior; passing
 * `StandInOptions` configures multiple models, reasoning support, scripted answers, or error statuses.
 */
export async function standInProvider(answerOrOptions: string | StandInOptions) {
	const options: StandInOptions = typeof answerOrOptions === "string" ? { answer: answerOrOptions } : answerOrOptions;
	const specs: readonly StandInModelSpec[] = options.models ?? [{ id: "mock-model" }];
	const asked: string[] = [];
	const requests: CapturedRequest[] = [];
	const holds = new Set<Hold>();
	const releaseKeepers: (() => void)[] = [];

	const service = createServer(async (request, response) => {
		let raw = "";
		for await (const part of request) raw += part;
		asked.push(raw);
		const parsed = JSON.parse(raw) as Omit<CapturedRequest, "raw">;
		const captured: CapturedRequest = { ...parsed, raw };
		requests.push(captured);

		for (const wait of [...holds]) {
			if (wait.match(captured)) {
				wait.arrive();
				await wait.promise;
			}
		}

		const reply = typeof options.answer === "function" ? await options.answer(captured) : options.answer;
		if (typeof reply === "object" && "status" in reply) {
			response.writeHead(reply.status, { "content-type": "application/json" });
			response.end(reply.body ?? JSON.stringify({ error: { message: `stand-in status ${reply.status}` } }));
			return;
		}
		const text = typeof reply === "string" ? reply : reply.text;
		const thinking = typeof reply === "string" ? undefined : reply.thinking;
		const toolCalls = typeof reply === "string" ? undefined : reply.toolCalls;
		response.writeHead(200, { "content-type": "text/event-stream" });
		const chunks: string[] = [];
		let roleSent = false;
		if (thinking !== undefined) {
			roleSent = true;
			chunks.push(
				`data: ${JSON.stringify({
					id: "1",
					object: "chat.completion.chunk",
					choices: [{ index: 0, delta: { role: "assistant", reasoning_content: thinking }, finish_reason: null }],
				})}\n\n`,
			);
		}
		if (toolCalls !== undefined && toolCalls.length > 0) {
			chunks.push(
				`data: ${JSON.stringify({
					id: "1",
					object: "chat.completion.chunk",
					choices: [
						{
							index: 0,
							delta: {
								...(roleSent ? {} : { role: "assistant" }),
								tool_calls: toolCalls.map((call, index) => ({
									index,
									id: call.id ?? `call_${index + 1}`,
									type: "function",
									function: { name: call.name, arguments: JSON.stringify(call.arguments) },
								})),
							},
							finish_reason: "tool_calls",
						},
					],
				})}\n\n`,
			);
		} else {
			chunks.push(
				`data: ${JSON.stringify({
					id: "1",
					object: "chat.completion.chunk",
					choices: [
						{
							index: 0,
							delta: { ...(roleSent ? {} : { role: "assistant" }), content: text ?? "" },
							finish_reason: "stop",
						},
					],
				})}\n\n`,
			);
		}
		chunks.push("data: [DONE]\n\n");
		response.end(chunks.join(""));
	});
	await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`;

	return {
		asked,
		requests,
		/** Holds requests matching `match` (default: all) until `release()`; `entered` resolves on first arrival. */
		hold: (match: (request: CapturedRequest) => boolean = () => true) => {
			const entered = Promise.withResolvers<void>();
			const released = Promise.withResolvers<void>();
			const entry: Hold = { match, arrive: entered.resolve, promise: released.promise };
			holds.add(entry);
			return {
				entered: entered.promise,
				release: () => {
					holds.delete(entry);
					released.resolve();
				},
			};
		},
		/** Registers the provider on `server` and resolves each configured model as a `ModelChoice` in order. */
		addTo: async (server: TestServer): Promise<ModelChoice[]> => {
			await writeFile(
				join(server.dataDir, "models.json"),
				JSON.stringify({
					providers: {
						mock: {
							baseUrl,
							api: "openai-completions",
							apiKey: "none",
							models: specs.map(({ id, reasoning }) => ({
								id,
								input: ["text"],
								...(reasoning ? { reasoning: true } : {}),
							})),
						},
					},
				}),
			);
			const ready = Promise.withResolvers<ModelChoice[]>();
			const done = Promise.withResolvers<void>();
			releaseKeepers.push(() => done.resolve());
			// Hold `SessionModels` open for the provider's lifetime so `ModelProviderAccount` -> `ProviderSetup`
			// stays live instead of closing and re-opening `things.pi()` under concurrent `pi.things.store` writes.
			void server.host
				.root(async (root) => {
					const workspace = (await root.get(Workspace, { workspace: "" as never })).info.value.workspace;
					const offered = await root.get(SessionModels, { workspace, agents: "new" });
					await until(offered.providers, (ids) => ids.length >= 1, within("stand-in provider to appear", root));
					await until(offered.complete, (complete) => complete, within("stand-in model catalog to load", root));
					const rows = await withTicks(offered, "worker")!.list({}, root);
					const choices = specs.map(({ id, reasoning, thinking }) => {
						const row = rows.find(({ models }) => models.some((one) => one.model === id));
						if (row === undefined) throw new Error(`stand-in model ${id} missing from offered catalog`);
						return {
							provider: row.provider as ProviderId,
							model: id as ModelId,
							thinking: thinking ?? (reasoning ? "low" : "off"),
						};
					});
					ready.resolve(choices);
					await done.promise;
				}, BACKGROUND_CONTEXT)
				.catch((error) => ready.reject(error));
			return ready.promise;
		},
		close: () => {
			for (const release of releaseKeepers) release();
			releaseKeepers.length = 0;
			for (const wait of holds) wait.arrive();
			holds.clear();
			service.closeAllConnections();
			service.close();
		},
	};
}

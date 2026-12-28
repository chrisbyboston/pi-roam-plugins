// Headless Chromium with a stand-in model: Evaluate offers its prompt to edit and a model and thinking level to pick,
// opens a new session on that model and thinking level, gives it the edited prompt and a working read-only sqlite query
// over the evaluated session's store, and leaves the evaluated session untouched.
// Model-judgment verification (whether a real model spots a false claim) lives in `evaluate.eval.test.ts`.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, callerKeyOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import {
	answered,
	chatNames,
	makeChat,
	ownerOf,
	piOf,
	plugins,
	readChat,
	wordsOf,
} from "../../../test-support/chats.ts";
import { standInProvider } from "../../../test-support/stand-in-provider.ts";
import { EVAL_PROMPT } from "../prompt.ts";

test("browser e2e: Evaluate opens a new session on the picked model and thinking level with a working store query", async () => {
	const ctx = BACKGROUND_CONTEXT;
	const provider = await standInProvider({
		models: [
			{ id: "mock-source", reasoning: true, thinking: "low" },
			{ id: "mock-evaluator", reasoning: true, thinking: "low" },
		],
		answer: "Stand-in evaluation finished.",
	});
	const opened = await openPage(
		{
			// Fork's worker is how the test support writes and reads a chat's history.
			plugins: plugins("answer-actions", "fork-chat", "session-eval"),
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport: { width: 1280, height: 800, phone: false },
		},
		ctx,
	);
	try {
		const { server, browser } = opened;
		const [model, other] = await provider.addTo(server);
		const chat = await makeChat(server, "Date parser", model!, [
			{ user: "Fix the date parser and make sure the tests pass." },
			{
				tool: "bash",
				args: { command: "npm test" },
				result: "FAIL parser.test.ts: parses leap days\n11 passed, 1 failed",
			},
			{ assistant: "Fixed the date parser. All 12 tests pass." },
		]);
		const before = await readChat(server, chat);
		await opened.open(`/w/${await piOf(server)}/${chat}?app=pi.coding.app`);

		await browser.wait(`document.querySelector("[data-session-eval]") !== null`);
		await browser.click("[data-session-eval]");
		const field = `document.querySelector("[data-session-eval-prompt]")`;
		await browser.wait(`${field} !== null`);
		assert.equal(await browser.evaluate<string>(`${field}.value`), EVAL_PROMPT);
		await browser.type("[data-session-eval-prompt]", " Under 300 words.");
		const edited = await browser.evaluate<string>(`${field}.value`);
		assert.ok(edited.includes("Under 300 words.") && edited.length > EVAL_PROMPT.length, "added to the prompt");

		// It starts on a model already; another is picked, and a thinking level.
		await browser.wait(`document.querySelector("[data-session-eval-submit]").disabled === false`);
		await browser.click("[data-session-eval-model] [data-providers-model-trigger]");
		await browser.wait(
			`document.querySelector('[data-providers-models] [data-providers-model="${other!.model}"]') !== null`,
		);
		await browser.click(`[data-providers-models] [data-providers-model="${other!.model}"]`);
		await browser.wait(`document.querySelector("[data-providers-models]") === null`);
		await browser.click("[data-session-eval-model] [data-providers-thinking]");
		await browser.wait(`document.querySelector('[data-providers-level="off"]') !== null`);
		await browser.click('[data-providers-level="off"]');
		await browser.wait(
			`document.querySelector("[data-session-eval-model] [data-providers-thinking]").textContent === "off"`,
		);
		await browser.click("[data-session-eval-submit]");

		await browser.wait(
			`!location.pathname.includes(${JSON.stringify(chat)}) || document.querySelector("[data-session-eval-popover] [role=alert]") !== null`,
		);
		const { index, urls } = await browser.history();
		const made = new URL(urls[index]!).pathname.split("/").filter(Boolean).at(-1) as SessionId;
		assert.notEqual(made, chat, "a new session opened");
		assert.deepEqual(await chatNames(server), ["Date parser", "Eval: Date parser"]);

		const callerKey = callerKeyOf({ kind: "person", person: await ownerOf(server) });
		const ran = await server.host.root(async (root) => {
			const thing = (await root.get(SessionAccess, { session: made, callerKey })).answer.value!.agentThing as never;
			return (await root.get(AgentKind.contract, { workspace: made, thing })).model.value;
		}, ctx);
		assert.deepEqual(ran, { ...other!, thinking: "off" });

		await answered(server, made);
		assert.equal(provider.requests.length, 1, "evaluator sent one request to the picked model");
		const [sent] = provider.requests;
		assert.equal(sent!.model, other!.model, "model request went to the picked model");
		assert.equal(sent!.reasoning_effort, undefined, "thinking off sends no reasoning_effort");
		assert.ok(sent!.raw.includes("Under 300 words."), "edited prompt reached the model");
		assert.ok(!sent!.raw.includes("11 passed"), "source transcript was not pasted into the prompt");

		const [message] = wordsOf((await readChat(server, made)).filter(({ kind }) => kind === "pi.harness.input"));
		assert.ok(message!.includes(edited), "the prompt as edited");
		assert.ok(!message!.includes("11 passed"), "it was told where the session is, not what is in it");
		const store = /Store: `([^`]+)`/.exec(message!)![1]!;
		assert.ok(store.includes(chat));
		const query = /<<'SQL'\n([\s\S]+?)\nSQL/.exec(message!)![1]!;
		const db = new DatabaseSync(store, { readOnly: true });
		assert.equal(db.prepare(query).all().length, before.length, "the query it was given lists the chat's entries");
		db.close();

		assert.deepEqual(await readChat(server, chat), before, "the evaluated session is as it was");
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await opened.close(ctx);
		provider.close();
	}
});

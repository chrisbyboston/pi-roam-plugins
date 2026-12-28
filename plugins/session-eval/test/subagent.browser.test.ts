// Headless Chromium with a stand-in model: Evaluate pressed under a subagent's answer points the new session at the
// subagent's conversation, not the main one, and keeps its folder.

import assert from "node:assert/strict";
import { test } from "node:test";
import { entriesOf, readChat, wordsOf } from "../../../test-support/chats.ts";
import { MAIN, openSubagentPage, SUBAGENT } from "../../../test-support/subagent-page.ts";

test("browser e2e: Evaluate in a subagent's pane evaluates the subagent's conversation", async () => {
	const page = await openSubagentPage(["answer-actions", "fork-chat", "session-eval"]);
	try {
		const { server, browser, session, subagent, setup, pane, openedChat } = page;
		await browser.wait(`document.querySelector(${JSON.stringify(`${pane} [data-session-eval]`)}) !== null`);
		await browser.click(`${pane} [data-session-eval]`);
		await browser.wait(`document.querySelector("[data-session-eval-submit]")?.disabled === false`);
		await browser.click("[data-session-eval-submit]");
		const made = await openedChat();
		assert.notEqual(made, session, "a new session opened");

		// What it then makes of the store is browser.test.ts's; waiting for it here would only take long.
		const [message] = wordsOf((await readChat(server, made)).filter(({ kind }) => kind === "pi.harness.input"));
		assert.match(message!, new RegExp(`Conversation: \`${subagent}\`, one of its subagents'`));
		assert.ok(message!.includes(`Worked in: \`${setup.location.folder}\`\n`), "its own folder, on this machine");

		assert.deepEqual(wordsOf(await readChat(server, session)), wordsOf(entriesOf(MAIN)));
		assert.deepEqual(wordsOf(await readChat(server, session, subagent)), wordsOf(entriesOf(SUBAGENT)));
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await page.close();
	}
});

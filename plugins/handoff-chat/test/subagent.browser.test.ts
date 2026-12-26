// Headless Chromium with a real model: Handoff pressed under a subagent's answer hands off the subagent's conversation,
// not the main one, and the new chat has the subagent's model and folder (`test-support/subagent-page.ts` says why each
// could go wrong).

import assert from "node:assert/strict";
import { test } from "node:test";
import { entriesOf, readChat, wordsOf } from "../../../test-support/chats.ts";
import { MAIN, openSubagentPage, SUBAGENT } from "../../../test-support/subagent-page.ts";

test("browser e2e: Handoff in a subagent's pane hands off the subagent's conversation, with its model and folder", async () => {
	const page = await openSubagentPage("answer-actions", "fork-chat", "handoff-chat");
	try {
		const { server, browser, session, subagent, setup, pane, setupOf, openedChat } = page;
		await browser.wait(`document.querySelector(${JSON.stringify(`${pane} [data-handoff-chat]`)}) !== null`);
		await browser.click(`${pane} [data-handoff-chat]`);
		await browser.wait(`document.querySelector("[data-handoff-submit]") !== null`);
		// The popover offers the subagent's model to start with, not the session's.
		await browser.wait(`document.querySelector("[data-handoff-model] [data-providers-thinking]")?.textContent.startsWith("${setup.model.thinking}")`);
		await browser.click("[data-handoff-submit]");
		const made = await openedChat();
		assert.notEqual(made, session, "Handoff opened a new chat");

		// The new chat starts from a summary alone: of the subagent's conversation, with nothing of the main one's.
		const entries = await readChat(server, made);
		assert.deepEqual(entries.map(({ kind }) => kind), ["pi.reset"]);
		const [summary] = wordsOf(entries);
		assert.match(summary!, /harbor-4482/);
		assert.doesNotMatch(summary!, /ledger-7719|billing/i);
		assert.deepEqual(await setupOf(made), setup);

		// The chat it came from is as it was, both conversations.
		assert.deepEqual(wordsOf(await readChat(server, session)), wordsOf(entriesOf(MAIN)));
		assert.deepEqual(wordsOf(await readChat(server, session, subagent)), wordsOf(entriesOf(SUBAGENT)));
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await page.close();
	}
});

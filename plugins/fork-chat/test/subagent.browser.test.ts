// Headless Chromium: Fork pressed under a subagent's answer forks the subagent's conversation, not the main one, and
// the forked chat has the subagent's model and folder (`test-support/subagent-page.ts` says why each could go wrong).

import assert from "node:assert/strict";
import { test } from "node:test";
import { entriesOf, readChat, wordsOf } from "../../../test-support/chats.ts";
import { MAIN, openSubagentPage, SUBAGENT } from "../../../test-support/subagent-page.ts";

test("browser e2e: Fork in a subagent's pane forks the subagent's conversation, with its model and folder", async () => {
	const page = await openSubagentPage(["answer-actions", "fork-chat"]);
	try {
		const { server, browser, session, subagent, setup, pane, setupOf, openedChat } = page;
		await browser.wait(`document.querySelector(${JSON.stringify(`${pane} [data-fork-chat]`)}) !== null`);
		await browser.click(`${pane} [data-fork-chat]`);
		const forked = await openedChat();

		assert.notEqual(forked, session, "Fork opened a new chat");
		assert.deepEqual(wordsOf(await readChat(server, forked)), wordsOf(entriesOf(SUBAGENT)));
		assert.deepEqual(await setupOf(forked), setup);

		// The chat it came from is as it was, both conversations.
		assert.deepEqual(wordsOf(await readChat(server, session)), wordsOf(entriesOf(MAIN)));
		assert.deepEqual(wordsOf(await readChat(server, session, subagent)), wordsOf(entriesOf(SUBAGENT)));
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await page.close();
	}
});

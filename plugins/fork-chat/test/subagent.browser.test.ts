// Headless Chromium: Fork pressed under a subagent's answer forks the subagent's conversation, not the main one, and
// the forked chat has the subagent's model and folder (`test-support/subagent-page.ts` says why each could go wrong).

import assert from "node:assert/strict";
import { test } from "node:test";
import { openSubagentPage } from "../../../test-support/subagent-page.ts";

test("browser e2e: Fork in a subagent's pane forks the subagent's conversation, with its model and folder", async () => {
	const page = await openSubagentPage({ plugins: ["answer-actions", "fork-chat"] });
	try {
		const { server, browser, session, subagent, setup, pane, notesOf, setupOf } = page;
		await browser.wait(`document.querySelector(${JSON.stringify(`${pane} [data-fork-chat]`)}) !== null`);
		await browser.click(`${pane} [data-fork-chat]`);
		const forked = await page.openedChat();

		assert.notEqual(forked, session, "Fork opened a new chat");
		assert.deepEqual(await notesOf(forked), ["subagent question", "subagent answer"]);
		assert.deepEqual(await setupOf(forked), setup);

		// The chat it came from is as it was, both conversations.
		assert.deepEqual(await notesOf(session), ["main question", "main answer"]);
		assert.deepEqual(await notesOf(session, subagent), ["subagent question", "subagent answer"]);
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await page.close();
	}
});

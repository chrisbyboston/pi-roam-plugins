// Headless Chromium with a real model: Handoff pressed under a subagent's answer opens a sidequest's tab with the subagent's model and folder, and summarizes the subagent's conversation (not the main one).

import assert from "node:assert/strict";
import { test } from "node:test";
import { entriesOf, readChat, wordsOf } from "../../../test-support/chats.ts";
import { MAIN, openSubagentPage, SUBAGENT } from "../../../test-support/subagent-page.ts";

test("browser e2e: Handoff in a subagent's pane opens a sidequest summarizing the subagent's conversation, with its model and folder", async () => {
	const page = await openSubagentPage("answer-actions", "fork-chat", "handoff-chat");
	try {
		const { server, browser, session, subagent, setup, pane, setupOf } = page;
		try {
			await browser.wait(`document.querySelector(${JSON.stringify(`${pane} [data-handoff-chat]`)}) !== null`);
		} catch (error) {
			console.error("pageErrors:", server.pageErrors, "serverErrors:", server.errors);
			throw error;
		}
		await browser.click(`${pane} [data-handoff-chat]`);
		await browser.wait(`document.querySelector("[data-sidequest-draft]") !== null`);
		// The draft offers the subagent's model to start with, not the session's.
		await browser.wait(
			`document.querySelector("[data-handoff-model] [data-providers-thinking]")?.textContent.startsWith("${setup.model.thinking}")`,
		);
		// Without a message: the sidequest waits, on the summary alone.
		await browser.click("[data-handoff-summarize]");
		await browser.wait(`document.querySelector("[data-sidequest]") !== null`);
		const made = await browser.evaluate<typeof session>(
			`document.querySelector("[data-sidequest]").getAttribute("data-sidequest")`,
		);
		assert.notEqual(made, session, "Handoff opened a new sidequest chat");

		// The new chat starts from a summary alone: of the subagent's conversation, with nothing of the main one's.
		const entries = await readChat(server, made);
		assert.deepEqual(
			entries.map(({ kind }) => kind),
			["pi.reset"],
		);
		const [summary] = wordsOf(entries);
		assert.match(summary!, /harbor-4482/);
		assert.doesNotMatch(summary!, /ledger-7719|billing/i);
		assert.deepEqual(await setupOf(made), setup);

		// The chat it came from is as it was, both conversations.
		assert.deepEqual(wordsOf(await readChat(server, session)), wordsOf(entriesOf(MAIN)));
		assert.deepEqual(wordsOf(await readChat(server, session, subagent)), wordsOf(entriesOf(SUBAGENT)));
		// The main conversation must not show the subagent's sidequest chip.
		const mainChip = await browser.evaluate<boolean>(
			`[...document.querySelectorAll('[data-coding-session="${session}"] [data-sidequest-chip]')].some((el) => el.closest("[data-subagents-pane]") === null && el.closest("[data-transcript-session]") === null)`,
		);
		assert.equal(mainChip, false, "main conversation must not show subagent sidequest chip");
		// Switch back to the subagent's tab and verify the spawned chip appears under its answer.
		await browser.click(`[data-pane-tab="side:pi.subagents.pane/${subagent}"]`);
		await browser.wait(`document.querySelector(${JSON.stringify(`${pane} [data-sidequest-chip]`)}) !== null`);
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await page.close();
	}
});

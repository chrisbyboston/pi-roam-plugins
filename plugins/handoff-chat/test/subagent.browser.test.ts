// Headless Chromium with a stand-in provider: Handoff pressed under a subagent's answer opens a sidequest tab with the
// subagent's model and folder, sends ONLY the subagent's conversation (not the main one) to the summarizer with no
// tools, and shows the spawned chip only under the subagent's answer.

import assert from "node:assert/strict";
import { test } from "node:test";
import { entriesOf, readChat, wordsOf } from "../../../test-support/chats.ts";
import { MAIN, openSubagentPage, SUBAGENT } from "../../../test-support/subagent-page.ts";

test("browser e2e: Handoff in a subagent's pane opens a sidequest summarizing the subagent's conversation, with its model and folder", async () => {
	const page = await openSubagentPage(["answer-actions", "fork-chat", "handoff-chat"], {
		answer:
			"Title: Clear old cache entries\n\n## Goal\nClear old session cache entries.\n\n## Critical Context\nRenamed cache key to harbor-4482 in src/cache.ts.",
	});
	try {
		const { server, browser, session, subagent, setup, pane, setupOf, provider } = page;
		await browser.wait(`document.querySelector(${JSON.stringify(`${pane} [data-handoff-chat]`)}) !== null`);
		await browser.click(`${pane} [data-handoff-chat]`);
		await browser.wait(`document.querySelector("[data-sidequest-draft]") !== null`);
		// The draft offers the subagent's model and thinking level to start with, not the session's.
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

		// Verify the captured summarizer request used ONLY the subagent's conversation, with no tools and subagent model.
		assert.equal(provider.requests.length, 1);
		const [sent] = provider.requests;
		assert.equal(sent!.model, setup.model.model);
		assert.equal(sent!.tools?.length ?? 0, 0);
		assert.match(sent!.raw, /harbor-4482/);
		assert.doesNotMatch(sent!.raw, /ledger-7719|billing/i);

		const entries = await readChat(server, made);
		assert.deepEqual(
			entries.map(({ kind }) => kind),
			["pi.reset"],
		);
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

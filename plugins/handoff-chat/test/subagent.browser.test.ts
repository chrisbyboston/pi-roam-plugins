// Headless Chromium: Handoff pressed under a subagent's answer hands off the subagent's conversation, not the main one,
// and the new chat has the subagent's model and folder (`test-support/subagent-page.ts` says why each could go wrong).
// The scripted model answers the same whatever it is asked, so what it was asked is read back, from the helper
// conversation the new chat summarized in.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { openSubagentPage } from "../../../test-support/subagent-page.ts";

const SUMMARY = "## Goal\nCarry the subagent's work on.";

test("browser e2e: Handoff in a subagent's pane hands off the subagent's conversation, with its model and folder", async () => {
	const page = await openSubagentPage({ plugins: ["answer-actions", "fork-chat", "handoff-chat"], script: [SUMMARY] });
	try {
		const { server, browser, session, subagent, setup, pane, entriesOf, notesOf, setupOf } = page;
		await browser.wait(`document.querySelector(${JSON.stringify(`${pane} [data-handoff-chat]`)}) !== null`);
		await browser.click(`${pane} [data-handoff-chat]`);
		await browser.wait(`document.querySelector("[data-handoff-submit]") !== null`);
		await browser.click("[data-handoff-submit]");
		const handedOff = await page.openedChat();
		assert.notEqual(handedOff, session, "Handoff opened a new chat");

		// The new chat starts from the summary alone.
		const [start, ...rest] = await entriesOf(handedOff);
		assert.equal(start?.kind, "pi.reset");
		assert.ok(JSON.stringify(start.model).includes(JSON.stringify(SUMMARY).slice(1, -1)));
		assert.deepEqual(rest, []);

		// What was summarized: the subagent's conversation, none of the main one's.
		const asked: string[] = [];
		for (let key = 1; key <= 20; key++) {
			const entries = await entriesOf(handedOff, String(key) as ConversationKey).catch(() => []);
			asked.push(...entries.filter(({ kind }) => kind === "pi.harness.input").map(({ model }) => JSON.stringify(model)));
		}
		assert.equal(asked.length, 1, "one summary request");
		assert.ok(asked[0]!.includes("subagent question") && asked[0]!.includes("subagent answer"), asked[0]);
		assert.ok(!asked[0]!.includes("main question") && !asked[0]!.includes("main answer"), asked[0]);
		assert.deepEqual(await setupOf(handedOff), setup);

		// The chat it came from is as it was, both conversations.
		assert.deepEqual(await notesOf(session), ["main question", "main answer"]);
		assert.deepEqual(await notesOf(session, subagent), ["subagent question", "subagent answer"]);
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		await page.close();
	}
});

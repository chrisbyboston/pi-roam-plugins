import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { standInProvider } from "../../../test-support/stand-in-provider.ts";

test("Opie starts with its own role, main tool and high reasoning; no foreign ACP resume", async () => {
	let count = 0;
	const provider = await standInProvider({
		models: [{ id: "claude-opus-5-6", reasoning: true, thinking: "high" }],
		answer: () =>
			++count === 1
				? {
						toolCalls: [
							{ name: "agy_delegate", arguments: { sessionId: "not-started-here", prompt: "No action" } },
						],
					}
				: count === 2
					? "test-done"
					: "plain-done",
	});
	const page = await openPage(
		{
			plugins: plugins("named-agents", "model-shortlist"),
			viewport: { width: 1280, height: 850, phone: false },
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
		},
		BACKGROUND_CONTEXT,
	);
	const { server, browser } = page;
	try {
		await provider.addTo(server);
		const start = `/w/${await piOf(server)}?app=pi.coding.app`;
		await page.open(start);
		const waitFor = (selector: string) => browser.wait(`!!document.querySelector('${selector}')`);
		await waitFor("[data-agent-picker]");
		await browser.type("[data-message]", "Check the worker.");
		await browser.click("[data-agent-picker]");
		await waitFor("[data-agent-search]");
		await browser.type("[data-agent-search]", "opie");
		await waitFor("[data-agent-id=opie]");
		await browser.wait(`!document.querySelector('[data-model-id]')`);
		await browser.enter();
		await browser.wait(`document.querySelector('[data-agent-picker]')?.textContent.includes('Opie')`);
		assert.equal(await browser.evaluate(`!!document.querySelector('[data-providers-thinking]')`), false);
		await browser.settled("[data-agent-picker]");
		await browser.click("[data-agent-picker]");
		await browser.settled("[data-model-id]");
		await browser.click("[data-model-id]");
		await waitFor("[data-providers-thinking]");
		await browser.settled("[data-agent-picker]");
		await browser.click("[data-agent-picker]");
		await browser.settled("[data-agent-search]");
		await browser.type("[data-agent-search]", "opus high");
		await browser.wait(`!document.querySelector('[data-model-id]')`);
		await browser.settled("[data-agent-id=opie]");
		await browser.click("[data-agent-id=opie]");
		await browser.wait(`document.querySelector('[data-agent-picker]')?.textContent.includes('Opie')`);
		assert.equal(provider.requests.length, 0);
		await browser.click("[data-composer-send]");
		await browser.wait(`document.body.innerText.includes('test-done')`);
		await waitFor("[data-named-badge]");
		const [a, b] = provider.requests;
		assert.equal(a?.reasoning_effort, "high");
		assert.equal(a?.model, "claude-opus-5-6");
		assert.match(a.raw, /Check the worker/);
		assert.match(a.raw, /You are Opie, the coordinator/);
		assert.match(JSON.stringify(a.tools), /agy_delegate/);
		assert.match(b!.raw, /Worker unavailable here/);
		// Switching back to the same underlying model must not carry over the agent's tools or instructions.
		await page.open(start);
		await browser.settled("[data-agent-picker]");
		await browser.click("[data-agent-picker]");
		await browser.settled("[data-agent-id=opie]");
		await browser.click("[data-agent-id=opie]");
		await browser.wait(`document.querySelector('[data-agent-picker]')?.textContent.includes('Opie')`);
		await browser.settled("[data-agent-picker]");
		await browser.click("[data-agent-picker]");
		await browser.settled("[data-model-id]");
		await browser.click("[data-model-id]");
		await browser.settled("[data-providers-thinking]");
		await browser.click("[data-providers-thinking]");
		await browser.settled("[data-providers-level=low]");
		await browser.click("[data-providers-level=low]");
		await browser.type("[data-message]", "Plain model please.");
		await browser.click("[data-composer-send]");
		await browser.wait(`document.body.innerText.includes('plain-done')`);
		const plain = provider.requests.find((req) => req.raw.includes("Plain model please."));
		assert.equal(plain?.reasoning_effort, "low");
		assert.doesNotMatch(plain.raw, /You are Opie, the coordinator/);
		assert.doesNotMatch(JSON.stringify(plain.tools), /agy_delegate/);
	} catch (error) {
		console.log(
			await browser.evaluate("document.body.innerText.slice(-700)"),
			provider.requests.map((r) => r.raw.slice(-600)),
		);
		throw error;
	} finally {
		provider.close();
		await page.close(BACKGROUND_CONTEXT);
	}
});

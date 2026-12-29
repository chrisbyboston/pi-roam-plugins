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
				: "test-done",
	});
	const page = await openPage(
		{
			plugins: plugins("named-agents"),
			viewport: { width: 1280, height: 850, phone: false },
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
		},
		BACKGROUND_CONTEXT,
	);
	const { server, browser } = page;
	try {
		await provider.addTo(server);
		await page.open(`/w/${await piOf(server)}?app=pi.coding.app`);
		const waitFor = (selector: string) => browser.wait(`!!document.querySelector('${selector}')`);
		await waitFor("[data-named-launch]");
		await browser.click("[data-named-launch]");
		await waitFor("[data-named-provider]");
		await browser.evaluate(
			`(()=>{const s=document.querySelector('[data-named-provider]');s.selectedIndex=1;s.dispatchEvent(new Event('change',{bubbles:true}));})()`,
		);
		await waitFor("[data-named-start]:enabled");
		await browser.click("[data-named-start]");
		await waitFor("[data-named-badge]");
		assert.equal(provider.requests.length, 0);
		await browser.type("[data-message]", "Check the worker.");
		await browser.click("[data-composer-send]");
		await browser.wait(`document.body.innerText.includes('test-done')`);
		const [a, b] = provider.requests;
		assert.equal(a?.reasoning_effort, "high");
		assert.equal(a?.model, "claude-opus-5-6");
		assert.match(a.raw, /You are Opie, the coordinator/);
		assert.match(JSON.stringify(a.tools), /agy_delegate/);
		assert.match(b!.raw, /Worker unavailable here/);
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

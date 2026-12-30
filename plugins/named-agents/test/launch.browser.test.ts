import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
		assert.doesNotMatch(JSON.stringify(a.tools), /muse_delegate/);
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
		assert.doesNotMatch(JSON.stringify(plain.tools), /agy_delegate|muse_delegate/);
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

const FAKE_MUSE = `#!${process.execPath}
const args = process.argv.slice(2);
const say = (data) => process.stdout.write(JSON.stringify(data) + "\\n");
if (args[0] === "usage") say({ schemaVersion: 1, reason: null, allowance: { tier: "test" } });
else require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method } = JSON.parse(line);
	const reply = (result) => say({ jsonrpc: "2.0", id, result });
	const model = args[args.indexOf("--model") + 1];
	if (method === "initialize") reply({ protocolVersion: 1 });
	else if (method === "session/new") reply({ sessionId: "s1", configOptions: [{ id: "model", currentValue: model }] });
	else if (method === "session/prompt") {
		const content = { type: "text", text: "fake-muse-answer" };
		const update = { sessionUpdate: "agent_message_chunk", content };
		say({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update } });
		reply({ stopReason: "end_turn" });
	}
});
`;

test("imported role delegates to Muse independently of Opie and keeps its own primary model", async (t) => {
	// A stand-in `muse` on PATH, so the delegation really launches on This device.
	const bin = await mkdtemp(join(tmpdir(), "fake-muse-"));
	await writeFile(join(bin, "muse"), FAKE_MUSE, { mode: 0o700 });
	const path = process.env.PATH;
	process.env.PATH = `${bin}:${path}`;
	t.after(async () => {
		process.env.PATH = path;
		await rm(bin, { recursive: true, force: true });
	});
	let delegated = false;
	const provider = await standInProvider({
		models: [
			{ id: "primary-demo", reasoning: true, thinking: "low" },
			{ id: "claude-opus-5-6", reasoning: true, thinking: "high" },
		],
		answer: (request) => {
			if (delegated || !request.raw.includes("hello reviewer")) return "review-complete";
			delegated = true;
			return { toolCalls: [{ name: "muse_delegate", arguments: { prompt: "Review it." } }] };
		},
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
		const start = `/w/${await piOf(server)}?app=pi.coding.app`;
		await page.open(start);
		await browser.settled("[data-agent-picker]");
		await browser.click("[data-agent-picker]");
		await browser.settled("[data-agent-manage]");
		await browser.click("[data-agent-manage]");
		const opie = "[data-agent-settings-id=opie]";
		await browser.settled(`${opie} [data-worker=muse]`);
		await browser.click(`${opie} [data-worker=muse]`);
		await browser.wait(`document.querySelector('${opie} [data-worker=muse]:checked:enabled')`);
		const pin = async (role: string, cli: string, pair: string) => {
			const selector = `${role} [data-${cli}-pin]`;
			await browser.settled(selector);
			await browser.evaluate(
				`(()=>{const el=document.querySelector('${selector}');el.value="${pair}";el.dispatchEvent(new Event("change",{bubbles:true}));})()`,
			);
			await browser.wait(`document.querySelector('${selector}:enabled')?.value==="${pair}"`);
		};
		await pin(opie, "agy", "gemini-4-carbon:low");
		await pin(opie, "muse", "muse-ember-1.1:medium");
		const role = {
			id: "reviewer",
			description: "An editor",
			model: "primary-demo",
			provider: "mock",
			thinking: "low",
			revision: "a",
			instructions: "You are the reviewer.",
		};
		await browser.evaluate(
			`(()=>{const input=document.querySelector('[data-agent-settings] input[type=file]'); const dt=new DataTransfer();dt.items.add(new File([JSON.stringify(${JSON.stringify(role)})],'test.json',{type:'application/json'})); input.files=dt.files; input.dispatchEvent(new Event('change',{bubbles:true}));})()`,
		);
		await browser.wait(`document.body.innerText.includes('Add Reviewer')`);
		await browser.evaluate(
			`Array.from(document.querySelectorAll('[data-agent-settings] button')).find(b=>b.innerText.includes('Add Reviewer')).click()`,
		);
		const reviewer = "[data-agent-settings-id=reviewer]";
		await browser.settled(`${reviewer} [data-worker=muse]`);
		assert.equal(await browser.evaluate(`document.querySelectorAll('${reviewer} :checked').length`), 0);
		await browser.click(`${reviewer} [data-worker=muse]`);
		await browser.wait(`document.querySelector('${reviewer} [data-worker=muse]:checked:enabled')`);
		await pin(reviewer, "muse", "muse-spark-1.3:minimal");
		for (const id of ["reviewer", "opie"]) {
			await page.open(start);
			await browser.settled("[data-agent-picker]");
			await browser.click("[data-agent-picker]");
			await browser.settled(`[data-agent-id=${id}]`);
			await browser.click(`[data-agent-id=${id}]`);
			await browser.type("[data-message]", `hello ${id}`);
			await browser.click("[data-composer-send]");
			await browser.wait(`document.body.innerText.includes('review-complete')`);
			const req = provider.requests.at(-1)!;
			assert.match(req.raw, new RegExp(`hello ${id}`));
			assert.match(JSON.stringify(req.tools), /muse_delegate/);
			if (id === "reviewer") {
				// The delegation ran, and its answer went back to the model.
				assert.match(req.raw, /fake-muse-answer/);
				assert.equal(req.model, "primary-demo");
				assert.equal(req.reasoning_effort, "low");
				assert.match(req.raw, /You are the reviewer/);
				assert.doesNotMatch(JSON.stringify(req.tools), /agy_delegate/);
				assert.doesNotMatch(req.raw, /gemini-4-carbon|muse-ember/);
				assert.match(req.raw, /muse-spark-1.3 · minimal thinking/);
				const text = (selector: string) => browser.evaluate(`document.querySelector('${selector}')?.innerText`);
				// The sidebar item says what it is, and its page what it holds.
				await browser.wait(`document.querySelector('[data-named-badge]')?.textContent==='Reviewer · Muse Code'`);
				await browser.click("[data-coding-add]");
				await browser.settled("[data-coding-add-thing]");
				assert.equal(await text("[data-coding-add-thing]"), "Reviewer · Agent role");
				await browser.click("[data-coding-add-thing]");
				await browser.settled("[data-role-instructions]");
				assert.match(String(await text("[data-role-page=reviewer]")), /Deleting it keeps the chat/);
				assert.match(String(await text("[data-role-worker=muse]")), /muse-spark-1.3 · minimal/);
				assert.match(String(await text("[data-role-worker=antigravity]")), /Off/);
				await browser.click("[data-role-instructions]");
				await browser.wait(`document.querySelector('[role=dialog]')?.innerText.includes('You are the reviewer.')`);
			} else {
				assert.equal(req.model, "claude-opus-5-6");
				assert.match(JSON.stringify(req.tools), /agy_delegate/);
				assert.match(req.raw, /gemini-4-carbon · low thinking/);
				assert.match(req.raw, /muse-ember-1.1 · medium thinking/);
				assert.doesNotMatch(req.raw, /muse-spark/);
			}
		}
	} catch (e) {
		console.log(await browser.evaluate("document.body.innerText.slice(-750)"));
		throw e;
	} finally {
		provider.close();
		await page.close(BACKGROUND_CONTEXT);
	}
});

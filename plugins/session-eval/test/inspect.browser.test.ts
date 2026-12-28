import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type SessionId } from "@earendil-works/pi-roam/v1";
import { openPage } from "@earendil-works/pi-roam/v1/testing";
import { answered, chatNames, makeChat, ownerOf, piOf, plugins, readChat } from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";

const OTHER_MODEL = process.env.PLUGINS_SUBAGENT_MODEL?.replace(/:.*/, "") ?? "anthropic/claude-haiku-4-5";

for (const phone of [false, true])
	test(`Inspector pane, ${phone ? "phone" : "desktop"}: opens beside original, asks, resumes and links to trace`, async () => {
		const opened = await openPage(
			{
				plugins: plugins("answer-actions", "fork-chat", "session-eval"),
				as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
				viewport: phone ? { width: 390, height: 844, phone: true } : { width: 1440, height: 900, phone: false },
			},
			ctx,
		);
		const { server, browser } = opened;
		const shot = async (name: string) => {
			if (process.env.SHOT) await browser.screenshot(`${process.env.SHOT}-${phone ? "phone" : "wide"}-${name}.png`);
		};
		try {
			const [model, original] = await realModels(server, [MODEL, OTHER_MODEL], ctx);
			const source = await makeChat(server, "Check the import", original!, [
				{ user: "Run the import." },
				{ tool: "bash", args: { command: "import" }, result: "Missing order identifier: strawberry-935" },
				{ assistant: "The import failed." },
			]);
			const before = await readChat(server, source);
			const path = `/w/${await piOf(server)}/${source}`;
			await opened.open(`${path}?app=pi.coding.app`);
			const waitFor = (selector: string) => browser.wait(`!!document.querySelector(${JSON.stringify(selector)})`);
			const pick = '[data-coding-add-item="chrisbyboston.session-eval.inspector"]';
			await waitFor("[data-coding-add]");
			await browser.click("[data-coding-add]");
			await waitFor(pick);
			await browser.click(pick);
			await waitFor("[data-inspect-question]");
			await browser.wait(`!!document.querySelector('[data-inspect-model] [data-providers-model-trigger]')`);
			await browser.click("[data-inspect-model] [data-providers-model-trigger]");
			const option = `[data-providers-models] [data-providers-model="${model!.model}"]`;
			await waitFor(option);
			await browser.click(option);
			await browser.wait(`document.querySelector("[data-providers-models]") === null`);
			await shot("start");
			assert.deepEqual(await chatNames(server), ["Check the import"]);
			await browser.type(
				"[data-inspect-question]",
				"Use inspect_session trace. Reply with only the missing order identifier.",
			);
			await browser.wait(`document.querySelector('[data-inspect-submit]')?.disabled === false`);
			await browser.click("[data-inspect-submit]");
			await waitFor("[data-inspector-chat] [data-composer]");
			const inspector = await browser.evaluate<SessionId>(
				`document.querySelector('[data-inspector-chat]').dataset.inspectorChat`,
			);
			assert.notEqual(inspector, source);
			assert.match(await answered(server, inspector), /strawberry-935/);
			const reply = (await readChat(server, inspector)).find((e) => e.kind === "pi.assistant")!;
			assert.equal((reply.model as { model: string }[])[0]!.model, model!.model, "ran on the picked model");
			await browser.wait(`document.querySelector('[data-inspector-chat]').innerText.includes('strawberry-935')`);
			await shot("reply");
			assert.equal(await browser.evaluate(`location.pathname.includes('${source}')`), true);

			await browser.reload();

			await waitFor(`[data-inspector-chat="${inspector}"] [data-composer]`);
			if (!phone) {
				// Send again with Pi's own composer, not the first-question form. Target must still be the inspector.
				await browser.type(
					"[data-inspector-chat] [data-message]",
					"Reply with the word tangerine only, in uppercase.",
				);
				await browser.click("[data-inspector-chat] [data-composer-send]");
				await browser.wait(`document.querySelector('[data-inspector-chat]').innerText.includes('TANGERINE')`);
			}
			await browser.click("[data-inspect-trace]");

			await waitFor('[data-debug-pane="trace"]');
			assert.deepEqual(await readChat(server, source), before);
			assert.deepEqual(await chatNames(server), ["Check the import", "Inspect: Check the import"]);
			assert.deepEqual(server.pageErrors, []);
			assert.deepEqual(server.errors, []);
		} catch (error) {
			console.log(await browser.evaluate(`document.body.innerText.slice(-1300)`), server.pageErrors, server.errors);
			await shot("failed");
			throw error;
		} finally {
			await opened.close(ctx);
		}
	});

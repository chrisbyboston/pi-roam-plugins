// Headless Chromium with a stand-in model: Learn under an answer opens a lesson about it in a pane at the chat's
// right, seeded with the chat up to that answer alone; pressed again it opens the same lesson; and what is pressed in
// the pane acts on the lesson, not on the chat beside it.
// Real-model tutor quality is verified in `in-chat.eval.test.ts`.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT,
	callerKeyOf,
	type SessionId,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { openPage, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { answered, makeChat, ownerOf, piOf, plugins, readChat, wordsOf } from "../../../test-support/chats.ts";
import { standInProvider } from "../../../test-support/stand-in-provider.ts";
import { openSubagentPage } from "../../../test-support/subagent-page.ts";
import { LearnLibrary } from "../contract.ts";

const ctx = BACKGROUND_CONTEXT;
const AT = 1_700_000_010_000;
const PANE = "~side/chrisbyboston.learn.lesson/";

const childrenOf = (server: TestServer, workspace: WorkspaceId) =>
	server.host.root(async (root) => {
		const children = await (await root.get(Workspace, { workspace })).children.watch(root);
		await children.stop();
		return children.value.rows;
	}, ctx);

/** The Learn libraries in Pi, and the lessons in them. */
async function lessonsOf(server: TestServer) {
	const libraries = (await childrenOf(server, await piOf(server))).filter(({ kind }) => kind === LearnLibrary.name);
	return { libraries, lessons: (await Promise.all(libraries.map((row) => childrenOf(server, row.workspace)))).flat() };
}

const setupOf = (server: TestServer, session: SessionId) =>
	server.host.root(async (root) => {
		const callerKey = callerKeyOf({ kind: "person", person: await ownerOf(server) });
		const thing = (await root.get(SessionAccess, { session, callerKey })).answer.value!.agentThing as never;
		const agent = await root.get(AgentKind.contract, { workspace: session, thing });
		return { model: agent.model.value, location: agent.location.value };
	}, ctx);

const lessonIn = (pathname: string) => pathname.split(PANE)[1]!.split("/")[0] as SessionId;

for (const phone of [false, true])
	test(`browser e2e: Learn opens a lesson about the answer beside the chat${phone ? ", on a phone" : ""}`, async () => {
		const provider = await standInProvider({
			models: [{ id: "mock-tutor", reasoning: true, thinking: "low" }],
			answer: {
				thinking: "Planning the explanation of retry waves and jitter.",
				text: "Stand-in tutor explanation of the answer.",
			},
		});
		const opened = await openPage(
			{
				plugins: plugins("answer-actions", "fork-chat", "learn"),
				as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
				viewport: phone ? { width: 390, height: 844, phone } : { width: 1500, height: 900, phone },
			},
			ctx,
		);
		try {
			const { server, browser } = opened;
			const [model] = await provider.addTo(server);
			const chat = await makeChat(server, "Retry storms", model!, [
				{ user: "Why did the queue melt down last night?" },
				{
					assistant:
						"Every worker of heron-6612 retried at once, so each wave hit the queue together. Add jitter.",
					at: AT,
				},
				{ user: "And the disk alert?" },
				{ assistant: "Unrelated: log rotation was off on osprey-9034.", at: AT + 5000 },
			]);
			const before = await readChat(server, chat);
			await opened.open(`/w/${await piOf(server)}/${chat}?app=pi.coding.app`);

			const button = `document.querySelectorAll("[data-learn-answer]")`;
			await browser.wait(`${button}.length === 2`);
			// The first answer's.
			await browser.evaluate(`${button}[0].setAttribute("data-first", "")`);
			await browser.click("[data-first]");
			await browser.wait(
				`location.pathname.includes(${JSON.stringify(PANE)}) || document.querySelector("[role=alert]") !== null`,
			);
			const lesson = lessonIn(await browser.evaluate<string>("location.pathname"));
			const pane = `[data-transcript-session="${lesson}"]`;
			await browser.wait(`document.querySelector('${pane}')?.textContent.includes("Teach me this answer.")`);
			await browser.wait(`document.querySelector('${pane} [data-composer]') !== null`);

			// Beside the chat, at its right; on a phone in its place.
			const at = await browser.evaluate<{ pane: DOMRect; page: number; chat: number | undefined }>(`({
				pane: document.querySelector('${pane}').getBoundingClientRect().toJSON(),
				page: innerWidth,
				chat: document.querySelector("[data-first]")?.getBoundingClientRect().right,
			})`);
			assert.ok(at.pane.width >= 340 && at.pane.height >= 400, JSON.stringify(at));
			if (!phone) {
				assert.ok(
					at.chat !== undefined && at.chat > 0 && at.chat < at.pane.left,
					"the chat still shows, at its left",
				);
				assert.ok(at.pane.right > at.page - 24, "at the right edge");
			}

			// A lesson in the Learn library, on the chat's model and folder, from the chat up to the answer alone.
			const { libraries, lessons } = await lessonsOf(server);
			assert.equal(libraries.length, 1);
			assert.deepEqual(
				lessons.map((row) => row.workspace),
				[lesson],
			);
			assert.deepEqual(await setupOf(server, lesson), await setupOf(server, chat));
			const context = wordsOf((await readChat(server, lesson)).filter(({ kind }) => kind === "pi.reset")).join("");
			assert.match(context, /heron-6612/);
			assert.doesNotMatch(context, /osprey-9034/);

			// The tutor starts by itself and receives the chat up to the chosen answer alone, on the chat's model/thinking.
			await answered(server, lesson);
			assert.equal(provider.requests.length, 1);
			const [sent] = provider.requests;
			assert.equal(sent!.model, model!.model);
			assert.equal(sent!.reasoning_effort, "low");
			assert.match(sent!.raw, /heron-6612/);
			assert.match(sent!.raw, /Teach me this answer\./);
			assert.doesNotMatch(sent!.raw, /osprey-9034/);

			// However long the lesson, its message box stays in sight.
			const box = await browser.evaluate<{ bottom: number; page: number }>(`({
				bottom: document.querySelector('${pane} [data-composer]').getBoundingClientRect().bottom,
				page: innerHeight,
			})`);
			assert.ok(box.bottom > 0 && box.bottom <= box.page, JSON.stringify(box));

			// What the lesson opens (a run's steps) covers it in its pane, and Back shows the lesson again.
			if (!phone) {
				const steps = `[...document.querySelectorAll('${pane} button')].find((one) => /\\d steps?/.test(one.textContent))`;
				await browser.wait(`${steps} !== undefined`);
				await browser.evaluate(
					`(${steps}.setAttribute("data-steps", ""), ${steps}.scrollIntoView({ block: "center" }))`,
				);
				await browser.click("[data-steps]");
				await browser.wait(`document.querySelector('${pane} [data-learn-side] [data-transcript-steps]') !== null`);
				const covers = await browser.evaluate<boolean>(`(() => {
					const [side, whole] = ['${pane} [data-learn-side]', '${pane}'].map((at) => document.querySelector(at).getBoundingClientRect());
					return Math.abs(side.width - whole.width) < 2 && Math.abs(side.height - whole.height) < 2;
				})()`);
				assert.ok(covers, "the steps take the lesson's whole pane");
				await browser.click(`${pane} [data-learn-side] header button`);
				await browser.wait(`document.querySelector('${pane} [data-learn-side]') === null`);
			}

			// In the pane, Learn isn't offered, and Fork forks the lesson.
			await browser.wait(`document.querySelector('${pane} [data-fork-chat]') !== null`);
			assert.equal(await browser.evaluate(`document.querySelector('${pane} [data-learn-answer]')`), null);
			await browser.click(`${pane} [data-fork-chat]`);
			await browser.wait(`!location.pathname.includes(${JSON.stringify(chat)})`);
			const names = (await lessonsOf(server)).lessons.map((row) => row.workspace);
			assert.equal(names.length, 2, "the fork is beside the lesson");

			// Pressed again: the lesson it has.
			await opened.open(`/w/${await piOf(server)}/${chat}?app=pi.coding.app`);
			await browser.wait(`${button}.length >= 2`);
			await browser.evaluate(`${button}[0].setAttribute("data-again", "")`);
			await browser.click("[data-again]");
			await browser.wait(`location.pathname.includes(${JSON.stringify(PANE + lesson)})`);
			assert.equal((await lessonsOf(server)).lessons.length, 2, "no other lesson was made");

			// The same lesson in the Learn app.
			await opened.open(`/w/${await piOf(server)}/${libraries[0]!.workspace}/${lesson}?app=chrisbyboston.learn.app`);
			await browser.wait(
				`document.querySelector('[data-learn-app] ${pane}')?.textContent.includes("Teach me this answer.")`,
			);
			await browser.wait(
				`document.querySelector('[data-learn-app] [data-composer]')?.getBoundingClientRect().bottom <= innerHeight`,
			);

			// An address without a lesson says so; it doesn't break the chat.
			await opened.open(`/w/${await piOf(server)}/${chat}/-/${PANE.slice(0, -1)}?app=pi.coding.app`);
			await browser.wait(`document.body.innerText.includes("Not available")`);

			assert.deepEqual(await readChat(server, chat), before, "the chat is as it was");
			assert.deepEqual(server.errors, []);
			assert.deepEqual(server.pageErrors, []);
		} finally {
			await opened.close(ctx);
			provider.close();
		}
	});

test("browser e2e: Learn in a subagent's pane teaches the subagent's answer, in its folder", async () => {
	const page = await openSubagentPage(["answer-actions", "fork-chat", "learn"]);
	try {
		const { server, browser, pane, setup, setupOf: ranOf, provider } = page;
		await browser.wait(`document.querySelector(${JSON.stringify(`${pane} [data-learn-answer]`)}) !== null`);
		await browser.click(`${pane} [data-learn-answer]`);
		await browser.wait(
			`location.pathname.includes(${JSON.stringify(PANE)}) || document.querySelector("[role=alert]") !== null`,
		);
		const lesson = lessonIn(await browser.evaluate<string>("location.pathname"));
		const context = wordsOf((await readChat(server, lesson)).filter(({ kind }) => kind === "pi.reset")).join("");
		assert.ok(context.includes("harbor-4482"), "the subagent's answer");
		assert.ok(!context.includes("ledger-7719"), "not the main conversation's of the same time");
		assert.deepEqual(await ranOf(lesson), setup);
		await answered(server, lesson);
		assert.equal(provider.requests.length, 1);
		assert.equal(provider.requests[0]!.model, setup.model.model);
		assert.match(provider.requests[0]!.raw, /harbor-4482/);
		assert.doesNotMatch(provider.requests[0]!.raw, /ledger-7719/);
	} finally {
		await page.close();
	}
});

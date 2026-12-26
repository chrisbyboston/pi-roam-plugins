// Headless Chromium, its microphone a tone the page makes: the button stands right after Attach, a press records and the
// next one inserts what was said, Escape forgets it, the options are the person's own, and an admin sets the service up
// in Settings. The browser's own recorder makes the recordings.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { DESKTOP, type OpenedPage, openPage, PHONE, person, type Viewport } from "@earendil-works/pi-roam/v1/testing";
import { makeChat, ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { setUp, standInService, TOKEN } from "./stand-in-service.ts";

const ctx = BACKGROUND_CONTEXT;
const MIC = "[data-dictation-mic]";

/** Every stream the page got from its microphone, for the test to look at. */
const TONE = `
	window.streams = [];
	window.allowed = Promise.resolve();
	navigator.mediaDevices.getUserMedia = async () => {
		await allowed;
		const audio = new AudioContext();
		const tone = audio.createOscillator();
		const out = audio.createMediaStreamDestination();
		tone.connect(out);
		tone.start();
		streams.push(out.stream);
		return out.stream;
	};`;

async function inChat(viewport: Viewport, use: (page: OpenedPage & Chat) => Promise<void>, others: string[] = []) {
	const service = await standInService();
	const opened = await openPage(
		{
			plugins: plugins("answer-actions", "fork-chat", "dictation"),
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport,
		},
		ctx,
	);
	try {
		const { server, browser } = opened;
		const chat = await makeChat(server, "Kestrel", null as never, []);
		for (const name of others) await person(server, { name, in: [chat as unknown as WorkspaceId] }, ctx);
		const path = `/w/${await piOf(server)}/${chat}?app=pi.coding.app`;
		const show = async () => {
			await opened.open(path);
			await browser.wait(`document.querySelector(${JSON.stringify(MIC)}) !== null`);
			await browser.evaluate(TONE);
		};
		await use({
			...opened,
			service,
			show,
			phase: (phase) =>
				browser.wait(`document.querySelector(${JSON.stringify(MIC)})?.dataset.dictationMic === "${phase}"`),
			message: () => browser.text("[data-message]"),
			options: () =>
				browser.evaluate(
					`void document.querySelector(${JSON.stringify(MIC)}).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))`,
				),
			letGo: () =>
				browser.evaluate(
					`streams.length > 0 && streams.every((one) => one.getTracks().every((track) => track.readyState === "ended"))`,
				),
		});
		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
		assert.deepEqual(browser.errors, []);
	} finally {
		await opened.close(ctx);
		await service.close();
	}
}

type Chat = {
	readonly service: Awaited<ReturnType<typeof standInService>>;
	show(): Promise<void>;
	phase(phase: string): Promise<void>;
	message(): Promise<string>;
	/** Right-clicks the microphone. */
	options(): Promise<void>;
	/** Whether the microphone was used, and let go every time. */
	letGo(): Promise<boolean>;
};

test("browser e2e: a press records, the next inserts what was said, and Escape forgets it", async () => {
	await inChat(DESKTOP, async ({ server, browser, service, show, phase, message, options, letGo }) => {
		await setUp(server, service.address);
		await show();
		await browser.type("[data-message]", "Note:");
		await browser.click(MIC);
		await phase("recording");
		await browser.wait(`document.querySelector("[data-dictation-time]")?.textContent === "0:01"`);
		await browser.click(MIC);
		await browser.wait(`document.querySelector("[data-message]").textContent.includes("Hello there.")`);
		await phase("idle");
		assert.equal((await message()).trim(), "Note: Hello there.");
		assert.equal(await letGo(), true, "the microphone is let go");
		const [{ body, headers }] = service.asked as [(typeof service.asked)[number]];
		assert.equal(body.subarray(0, 4).toString("hex"), "1a45dfa3", "a WebM recording");
		assert.ok(body.length > 1000, `${body.length} bytes`);
		assert.match(String(headers["x-stt-terms"]), /Kestrel/);

		await browser.click(MIC);
		await phase("recording");
		await browser.escape();
		await phase("idle");
		assert.equal(await letGo(), true);
		assert.equal(service.asked.length, 1, "nothing sent");
		assert.equal((await message()).trim(), "Note: Hello there.");

		// The person's choices, kept on the server: the page opened again dictates by them.
		await options();
		await browser.wait(`document.querySelector('[data-dictation-status="ready"]') !== null`);
		await browser.click('[data-dictation-engine="cohere-transcribe-2"]');
		await browser.click("[data-dictation-clean]");
		// Both hold, however close together: each shows once the server has it.
		await browser.wait(
			`document.querySelector('[data-dictation-engine="cohere-transcribe-2"]').checked && !document.querySelector("[data-dictation-clean]").checked`,
		);
		await show();
		service.now.answer = { text: "", engine: "cohere-transcribe-2", skipped: "silence" };
		await browser.click(MIC);
		await phase("recording");
		await browser.click(MIC);
		await browser.wait(`document.querySelector("[data-dictation-problem]")?.textContent === "No speech heard"`);
		assert.equal(
			await browser.evaluate(`document.activeElement?.matches("[data-message]")`),
			true,
			"one can type on",
		);
		assert.equal(service.asked[1]?.headers["x-stt-model"], "cohere-transcribe-2");
		assert.equal(service.asked[1]?.headers["x-stt-clean"], "false");
	});
});

test("browser e2e: while the browser asks for the microphone, a second press starts none and Escape lets it go", async () => {
	await inChat(DESKTOP, async ({ server, browser, service, show, phase, letGo }) => {
		await setUp(server, service.address);
		await show();
		const ask = () => browser.evaluate("void (window.allowed = new Promise((resolve) => (window.allow = resolve)))");
		await ask();
		await browser.click(MIC);
		await phase("asking");
		await browser.click(MIC);
		await browser.evaluate("allow()");
		await phase("recording");
		assert.equal(await browser.evaluate("streams.length"), 1);
		await browser.escape();
		await phase("idle");

		await ask();
		await browser.click(MIC);
		await phase("asking");
		await browser.escape();
		await phase("idle");
		await browser.evaluate("allow()");
		await browser.wait("streams.length === 2");
		await browser.wait(`streams[1].getTracks().every((track) => track.readyState === "ended")`);
		assert.equal(await letGo(), true);
		assert.equal(service.asked.length, 0);
	});
});

for (const [name, viewport] of [
	["desktop", DESKTOP],
	["phone", PHONE],
] as const)
	test(`browser e2e: the microphone stands right after Attach, and after chat mode's switch (${name})`, async () => {
		for (const others of [[], ["Bea"]])
			await inChat(
				viewport,
				async ({ browser, show, phase, server, service }) => {
					await setUp(server, service.address);
					await show();
					const before = others.length === 0 ? "[data-composer-attach]" : "[data-composer-chat-mode]";
					await browser.wait(`document.querySelector(${JSON.stringify(before)}) !== null`);
					const places = () =>
						browser.evaluate<{ gap: number; end: number; inside: boolean; follows: boolean }>(`(() => {
							const box = (selector) => document.querySelector(selector).getBoundingClientRect();
							const [before, mic, row] = [box(${JSON.stringify(before)}), box("[data-dictation]"), box("[data-composer-field]")];
							const last = [...document.querySelectorAll("[data-composer-field] button")].at(-1).getBoundingClientRect();
							return {
								gap: mic.left - before.right,
								end: last.left - mic.right,
								inside: before.left >= row.left && last.right <= row.right,
								follows: (document.querySelector(${JSON.stringify(before)}).compareDocumentPosition(document.querySelector("${MIC}")) & 4) !== 0,
							};
						})()`);
					const check = async (when: string) => {
						const { gap, end, inside, follows } = await places();
						assert.ok(gap >= 0 && gap <= 12, `${when}: ${gap}px after ${before}`);
						assert.ok(end > 60, `${when}: ${end}px before Send`);
						assert.ok(inside && follows, when);
					};
					await check("at rest");
					await browser.click(MIC);
					await phase("recording");
					await check("recording");
					await browser.wait(`getComputedStyle(document.querySelector("${MIC}")).boxShadow !== "none"`);
					await browser.escape();
					await phase("idle");
				},
				others,
			);
	});

test("browser e2e: with no service set up the microphone says so, and its link leads to where an admin does", async () => {
	await inChat(DESKTOP, async ({ browser, service, show, phase, letGo }) => {
		await show();
		await browser.click(MIC);
		await browser.wait(
			`document.querySelector("[data-dictation-problem]")?.textContent.startsWith("No speech-to-text service")`,
		);
		await phase("idle");
		assert.equal(await letGo(), true);
		await browser.settled("[data-dictation-popover]");
		await browser.click("[data-dictation-settings]");
		const field = (name: string) => `[data-dictation-field="${name}"]`;
		const save = async (name: string, value: string) => {
			await browser.type(field(name), value);
			await browser.click(`[data-dictation-save="${name}"]`);
			await browser.wait(`document.querySelector('[data-dictation-save="${name}"]') === null`);
		};
		await browser.type(field("address"), "nowhere");
		await browser.wait(`document.querySelector('[data-dictation-save="address"]')?.disabled === true`);
		await browser.reload();
		await save("address", service.address);
		await save("token", TOKEN);
		await save("words", "Marlowe, Tarrant");
		await browser.wait(`document.querySelector('[data-dictation-status="ready"]') !== null`);
		assert.equal(
			await browser.evaluate(`document.documentElement.outerHTML.includes(${JSON.stringify(TOKEN)})`),
			false,
		);

		await show();
		await browser.click(MIC);
		await phase("recording");
		await browser.click(MIC);
		await browser.wait(`document.querySelector("[data-message]").textContent.includes("Hello there.")`);
		assert.match(decodeURIComponent(String(service.asked.at(-1)?.headers["x-stt-terms"])), /Marlowe.*Tarrant/);
	});
});

// Dictation on a real Pi Roam server, with a stand-in for the speech-to-text service: what reaches the service, whose
// chat's names it may be told, what comes back when it fails, and who may set it up.

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { BACKGROUND_CONTEXT, type PersonId, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { person, refused, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { makeChat, ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { type Dictated, MAX_AUDIO_BYTES, STATUS_PATH, TRANSCRIBE_PATH } from "../contract.ts";
import { Connection } from "../service.ts";
import { serviceOf, setUp, standInService, TOKEN, withService } from "./stand-in-service.ts";

const ctx = BACKGROUND_CONTEXT;
const AUDIO = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0xff, 0x00]);

let server: TestServer;
let service: Awaited<ReturnType<typeof standInService>>;
let owner: PersonId;
let chat: SessionId;

before(async () => {
	service = await standInService();
	server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "dictation") }, ctx);
	owner = await ownerOf(server);
	chat = await makeChat(server, "Kestrel billing-export", null as never, []);
});
after(async () => {
	await server?.close(ctx);
	await service.close();
});
beforeEach(async () => {
	service.asked.length = 0;
	service.now.status = 200;
	await setUp(server, service.address);
});

const ask = (who: PersonId | undefined, path: string, body?: Uint8Array<ArrayBuffer>, signal?: AbortSignal) =>
	fetch(`http://127.0.0.1:${server.port}${path}`, {
		...(signal === undefined ? {} : { signal }),
		headers: {
			...(who === undefined
				? {}
				: { Authorization: `Bearer ${server.token({ kind: "person", person: who, name: "Someone" })}` }),
			...(body === undefined ? {} : { "Content-Type": "audio/webm;codecs=opus" }),
		},
		...(body === undefined ? {} : { method: "POST", body }),
	});

/** Dictates as `who` in `session`: the answer, and the words the service was told to expect. */
async function dictate(who: PersonId, session: string, query = "") {
	const response = await ask(
		who,
		`${TRANSCRIBE_PATH}?session=${encodeURIComponent(session)}${query}`,
		new Uint8Array(AUDIO),
	);
	assert.equal(response.status, 200);
	const sent = service.asked.at(-1)?.headers["x-stt-terms"];
	return {
		heard: (await response.json()) as Dictated,
		words: sent === undefined ? [] : (JSON.parse(decodeURIComponent(String(sent))) as string[]),
	};
}

test("e2e: a recording reaches the service whole, with the token, the choices and the words to expect", async () => {
	await withService(server, owner, (held, own) =>
		held.setFields!({ language: "pt-br", words: ["Größe", "Tarrant"] }, own),
	);
	const { heard, words } = await dictate(owner, chat, "&engine=cohere-transcribe-2&clean=false");
	assert.deepEqual(heard, { text: "Hello there.", engine: "qwen3-asr", inferenceMs: 12, terms: 3, silent: false });
	const [{ headers, body }] = service.asked as [(typeof service.asked)[number]];
	assert.deepEqual(body, AUDIO);
	assert.equal(headers.authorization, `Bearer ${TOKEN}`);
	assert.equal(headers["content-type"], "audio/webm;codecs=opus");
	assert.equal(headers["x-stt-model"], "cohere-transcribe-2");
	assert.equal(headers["x-stt-clean"], "false");
	assert.equal(headers["x-stt-language"], "pt-BR");
	for (const word of ["Kestrel billing-export", "Kestrel", "billing-export", "Größe", "Tarrant"])
		assert.ok(words.includes(word), `${word} of ${JSON.stringify(words)}`);
});

test("e2e: without a chat the person may read, dictation works and names none", async () => {
	const stranger = "00000000-0000-4000-8000-000000000002" as PersonId;
	for (const [who, session] of [
		[stranger, chat],
		[owner, "no-such-chat"],
		[owner, ""],
	] as const) {
		const { heard, words } = await dictate(who, session);
		assert.ok("text" in heard && heard.text === "Hello there.");
		assert.ok(!words.some((word) => /kestrel|billing/i.test(word)), JSON.stringify(words));
	}
	assert.equal((await ask(undefined, TRANSCRIBE_PATH, new Uint8Array(AUDIO))).status, 401);
	assert.equal((await ask(undefined, STATUS_PATH)).status, 401);
});

test("e2e: what goes wrong at the service is told apart", async () => {
	for (const [status, answer, expected] of [
		[429, { error: "busy" }, { failed: "busy" }],
		[413, {}, { failed: "tooLong" }],
		[
			400,
			{ error: "Audio decode failed: no stream" },
			{ failed: "service", detail: "Audio decode failed: no stream" },
		],
		[500, {}, { failed: "service" }],
		[200, { words: "none" }, { failed: "service" }],
	] as const) {
		service.now.status = status;
		const before = service.now.answer;
		service.now.answer = answer;
		assert.deepEqual((await dictate(owner, "")).heard, expected);
		service.now.answer = before;
	}
	const status = async () => (await ask(owner, STATUS_PATH)).json();
	assert.deepEqual(await status(), { engine: "qwen3-asr", terms: 26 });
	await withService(server, owner, (held, own) => held.setToken!({ token: "another-token" }, own));
	assert.deepEqual((await dictate(owner, "")).heard, { failed: "refusedToken" });
	assert.deepEqual(await status(), { failed: "refusedToken" });
	await setUp(server, "http://127.0.0.1:9");
	assert.deepEqual((await dictate(owner, "")).heard, { failed: "unreachable" });
	assert.deepEqual(await status(), { failed: "unreachable" });
	await withService(server, owner, (held, own) => held.setToken!({ token: "" }, own));
	assert.deepEqual((await dictate(owner, "")).heard, { failed: "notSetUp" });
	const large = new Uint8Array(MAX_AUDIO_BYTES + 1);
	assert.equal((await ask(owner, TRANSCRIBE_PATH, large)).status, 413);
});

test("e2e: an admin sets the service up; others see it without its token, and nobody reads that back", async () => {
	const bea = await person(server, { name: "Bea", in: [await piOf(server)], role: "editor" }, ctx);
	await withService(server, bea.person, async (held, own) => {
		await until(held.address!, (address) => address === service.address, within("the address", own));
		assert.equal(held.hasToken!.value, true);
		assert.deepEqual([held.setFields, held.setToken], [undefined, undefined]);
		assert.ok(!JSON.stringify([held.address, held.language, held.words].map((each) => each!.value)).includes(TOKEN));
	});
	await withService(server, owner, async (held, own) => {
		for (const [fields, why] of [
			[{ address: "javascript:alert(1)" }, "badAddress"],
			[{ language: "?" }, "badLanguage"],
		] as const)
			await refused(held.setFields!(fields, own), "invalid", why);
		assert.equal(held.address!.value, service.address, "a refused change changes nothing");
	});
});

test("e2e: a page leaving at any moment of a request is no failure of the plugin", async () => {
	for (const [path, body] of [[STATUS_PATH], [TRANSCRIBE_PATH, new Uint8Array(AUDIO)]] as const) {
		const started = performance.now();
		await ask(owner, path, body);
		const whole = performance.now() - started;
		for (let step = 0; step < 60; step += 1) {
			await ask(owner, path, body, AbortSignal.timeout(Math.round((whole * step) / 40))).catch(() => undefined);
		}
	}
	// What a request left behind ends before one asked after it.
	await dictate(owner, chat);
	assert.deepEqual(server.errors, []);
});

test("e2e: what 0.1 kept in stt.json is taken over, its token into the vault", async () => {
	await mkdir(join(server.home, ".config", "pi"), { recursive: true });
	const file = { url: `${service.address}/`, token: TOKEN, engine: "qwen3-asr", language: "de", terms: ["Marlowe"] };
	await setUp(server, "http://127.0.0.1:9");
	const thing = await serviceOf(server);
	const takeOver = () =>
		server.host.root(async (root) => (await root.get(Connection, { service: thing })).takeOver({}, root), ctx);
	await takeOver();
	assert.deepEqual((await dictate(owner, "")).heard, { failed: "unreachable" }, "no file, nothing taken over");
	await writeFile(join(server.home, ".config", "pi", "stt.json"), JSON.stringify(file));
	await takeOver();
	await takeOver();
	const { heard, words } = await dictate(owner, "");
	assert.ok("text" in heard);
	assert.deepEqual(words, ["Marlowe"]);
	assert.equal(service.asked.at(-1)?.headers["x-stt-language"], "de");
	assert.deepEqual(server.errors, []);
});

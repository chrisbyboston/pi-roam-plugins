// The transcribe route on a real Pi Roam server, with a stand-in for the speech-to-text service: the names of the chat
// dictated in reach the service as terms, only for someone who may read that chat, and never hold a dictation up.

import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { BACKGROUND_CONTEXT, type PersonId, type SessionId } from "@earendil-works/pi-roam/v1";
import { type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { makeChat, ownerOf, plugins } from "../../../test-support/chats.ts";
import { TRANSCRIBE_PATH } from "../contract.ts";

const ctx = BACKGROUND_CONTEXT;
const TOKEN = "a-stand-in-token-of-this-test";
const AUDIO = "some recorded audio";

let server: TestServer;
let chat: SessionId;
const asked: { readonly headers: IncomingHttpHeaders; readonly body: string }[] = [];
const service = createServer(async (request, response) => {
	let body = "";
	for await (const chunk of request) body += chunk;
	asked.push({ headers: request.headers, body });
	response.setHeader("content-type", "application/json").end(JSON.stringify({ text: "Hello there.", engine: "qwen3-asr" }));
});

before(async () => {
	await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
	// Over this machine's own settings, if it has any.
	process.env["PI_STT_URL"] = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
	process.env["PI_STT_TOKEN"] = TOKEN;
	server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "dictation") }, ctx);
	chat = await makeChat(server, "Kestrel billing-export", null as never, []);
});
after(async () => {
	await server?.close(ctx);
	service.close();
});

/** Dictates in `session` as `person`: the words answered, and the terms the service was given. */
async function dictate(person: PersonId, session: string) {
	asked.length = 0;
	const response = await fetch(`http://127.0.0.1:${server.port}${TRANSCRIBE_PATH}?session=${encodeURIComponent(session)}`, {
		method: "POST",
		headers: { Authorization: `Bearer ${server.token({ kind: "person", person, name: "Owner" })}`, "Content-Type": "audio/webm" },
		body: AUDIO,
	});
	assert.equal(response.status, 200);
	assert.equal(asked.length, 1);
	const [{ headers, body }] = asked as [(typeof asked)[number]];
	assert.equal(body, AUDIO);
	assert.equal(headers.authorization, `Bearer ${TOKEN}`);
	const terms = headers["x-stt-terms"];
	return {
		text: ((await response.json()) as { text: string }).text,
		terms: terms === undefined ? [] : (JSON.parse(decodeURIComponent(String(terms))) as string[]),
	};
}

test("e2e: the names of the chat dictated in reach the speech-to-text service", async () => {
	const { text, terms } = await dictate(await ownerOf(server), chat);
	assert.equal(text, "Hello there.");
	for (const term of ["Kestrel billing-export", "Kestrel", "billing-export"]) assert.ok(terms.includes(term), JSON.stringify(terms));
});

test("e2e: without a chat the person may read, dictation works and names none", async () => {
	const stranger = "00000000-0000-4000-8000-000000000002" as PersonId;
	const owner = await ownerOf(server);
	for (const [person, session] of [[stranger, chat], [owner, "no-such-chat"], [owner, ""]] as const) {
		const { text, terms } = await dictate(person, session);
		assert.equal(text, "Hello there.");
		assert.ok(!terms.some((term) => /kestrel|billing/i.test(term)), JSON.stringify(terms));
	}
	assert.deepEqual(server.errors, []);
});

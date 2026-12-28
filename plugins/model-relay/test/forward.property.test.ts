// The rules that keep a login's key where it belongs, over random paths and headers (seeded: a failure repeats).

import assert from "node:assert/strict";
import { test } from "node:test";
import { answerHeaders, headersWith, standInKey, targetOf } from "../forward.ts";

function randomOf(seed: number) {
	let state = seed;
	const next = () => {
		state = (state * 1_664_525 + 1_013_904_223) >>> 0;
		return state / 2 ** 32;
	};
	return { next, pick: <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]! };
}

test("property: a request only ever goes below its provider's own address", () => {
	const random = randomOf(1);
	const parts = [
		"/",
		"//",
		"..",
		"/../",
		"%2e%2e/",
		"\\",
		"@evil.test",
		"evil.test",
		":443",
		"v1",
		"messages",
		"?x=1",
		"#",
		"https://evil.test/",
		" ",
		"\t",
	];
	const base = "https://api.example.com/backend/v1";
	let allowed = 0;
	for (let trial = 0; trial < 5_000; trial++) {
		const path = `/${Array.from({ length: 1 + Math.floor(random.next() * 6) }, () => random.pick(parts)).join("")}`;
		const target = targetOf(base, path);
		if (target === undefined) continue;
		allowed++;
		assert.equal(target.origin, "https://api.example.com", path);
		assert.ok(target.pathname.startsWith("/backend/v1/"), `${path} -> ${target.pathname}`);
		assert.equal(target.username, "", path);
	}
	// Not by refusing everything.
	assert.ok(allowed > 500, `${allowed} allowed`);
	assert.equal(targetOf(base, "/messages?beta=true")?.href, "https://api.example.com/backend/v1/messages?beta=true");
	assert.equal(targetOf("http://api.example.com/v1", "/messages"), undefined, "never in the clear");
});

test("the login's key replaces the stand-in, wherever the provider's code put it, and nothing else changes", () => {
	for (const [provider, method, header] of [
		["anthropic", "oauth", "authorization"],
		["anthropic", "api_key", "x-api-key"],
		["google", "api_key", "x-goog-api-key"],
	] as const) {
		const standIn = standInKey(provider, method);
		const value = header === "authorization" ? `Bearer ${standIn}` : standIn;
		const sent = {
			[header]: value,
			"content-type": "application/json",
			cookie: "a=b",
			Host: "127.0.0.1",
			"Content-Length": "3",
		};
		assert.deepEqual(headersWith(sent, standIn, "REAL"), {
			[header]: value.replace(standIn, "REAL"),
			"content-type": "application/json",
		});
	}
});

test("a Codex request gets the login's own account, never the stand-in's", () => {
	const standIn = standInKey("openai-codex", "oauth");
	const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "acct-real" } };
	const real = `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
	const account = JSON.parse(Buffer.from(standIn.split(".")[1]!, "base64url").toString())[
		"https://api.openai.com/auth"
	];
	const sent = { authorization: `Bearer ${standIn}`, "chatgpt-account-id": account.chatgpt_account_id };
	assert.deepEqual(headersWith(sent, standIn, real), {
		authorization: `Bearer ${real}`,
		"chatgpt-account-id": "acct-real",
	});
	// A key that names no account: the header goes, rather than a wrong one.
	assert.deepEqual(headersWith(sent, standIn, "plain"), { authorization: "Bearer plain" });
});

test("an answer's cookies and encodings stay behind", () => {
	const headers = new Headers({
		"content-type": "text/event-stream",
		"set-cookie": "s=1",
		"content-encoding": "gzip",
		"retry-after": "2",
	});
	assert.deepEqual(answerHeaders(headers), { "content-type": "text/event-stream", "retry-after": "2" });
});

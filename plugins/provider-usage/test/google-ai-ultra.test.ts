import assert from "node:assert/strict";
import { test } from "node:test";
import { googleAiUltraAdapter, parseGoogleAiUltraUsage } from "../adapters/google-ai-ultra.ts";
import { findAdapter } from "../adapters/index.ts";
import { credentialOf } from "../adapters/types.ts";

const resetTime = "2027-01-28T08:00:00Z";

function windowOf(value: unknown) {
	const parsed = parseGoogleAiUltraUsage(value);
	assert.ok(parsed.ok);
	return parsed.window;
}

test("Google AI Ultra: allowance left, its reset and each model's share", () => {
	const window = windowOf({
		remainingPercentage: 62.5,
		resetTime,
		modelUsages: [
			{ modelId: "gemini-helium", usedPercentage: 11 },
			{ modelId: "gemini-4-neon", usedPercentage: 89 },
			{ modelId: "gemini-4-carbon" },
			null,
		],
	});
	assert.equal(window.remainingPercent, 62.5);
	assert.equal(window.usedPercent, 37.5);
	assert.equal(window.resetsAt, Date.parse(resetTime));
	assert.equal(window.limitReached, false);
	assert.equal(window.note, "Share of use: gemini-4-neon 89% · gemini-helium 11%");
	assert.equal(windowOf({ remainingPercentage: 100 }).note, undefined);
});

test("Google AI Ultra: a left-out zero is a used-up allowance, an empty answer is unknown", () => {
	const usedUp = windowOf({ resetTime, modelUsages: [{ modelId: "gemini-4-neon", usedPercentage: 100 }] });
	assert.equal(usedUp.remainingPercent, 0);
	assert.equal(usedUp.limitReached, true);
	for (const value of [{}, null, [], { remainingPercentage: "50" }, { remainingPercentage: null, resetTime }]) {
		assert.equal(parseGoogleAiUltraUsage(value).ok, false, JSON.stringify(value));
	}
});

test("Google AI Ultra: asks Google as Pi with the sign-in's Bearer token", async () => {
	const token = credentialOf({ headers: { Authorization: "Bearer ya29.secret" } });
	assert.equal(token, "ya29.secret");
	assert.equal(credentialOf({ apiKey: "key", headers: { Authorization: "Bearer other" } }), "key");
	assert.equal(credentialOf({ headers: { Authorization: null } }), undefined);
	assert.equal(credentialOf({}), undefined);

	assert.equal(findAdapter("google-ai-ultra", "oauth"), googleAiUltraAdapter);
	const read = (respond: () => Response) => {
		const asked: { url: string; headers: Headers }[] = [];
		const fetchImpl = (async (url: string, init: RequestInit) => {
			assert.equal(init.redirect, "error");
			asked.push({ url, headers: new Headers(init.headers) });
			return respond();
		}) as unknown as typeof fetch;
		const result = googleAiUltraAdapter.fetch({
			providerType: "google-ai-ultra",
			method: "oauth",
			auth: { apiKey: token! },
			signal: new AbortController().signal,
			fetchImpl,
		});
		return result.then((settled) => ({ settled, asked }));
	};

	const { settled, asked } = await read(() => Response.json({ remainingPercentage: 40, resetTime }));
	assert.equal(settled.kind, "ok");
	assert.equal(asked.length, 1);
	assert.equal(asked[0]?.url, "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota");
	assert.equal(asked[0]?.headers.get("authorization"), "Bearer ya29.secret");
	assert.match(asked[0]?.headers.get("user-agent") ?? "", /^pi\/\d/);

	const signedOut = (await read(() => new Response("ya29.secret", { status: 401 }))).settled;
	assert.equal(signedOut.kind === "error" && signedOut.needsSignIn, true);
	const limited = (await read(() => new Response("ya29.secret", { status: 429 }))).settled;
	assert.equal(limited.kind === "error" && limited.error.code, "rate_limited");
	assert.doesNotMatch(JSON.stringify([signedOut, limited]), /ya29/);
});

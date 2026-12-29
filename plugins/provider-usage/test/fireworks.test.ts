import assert from "node:assert/strict";
import { test } from "node:test";
import { fireworksAdapter, parseFireworksAccount, parseFireworksSpend } from "../adapters/fireworks.ts";

const account = { name: "accounts/acme", displayName: "Acme", email: "me@example.org", suspendState: "UNSUSPENDED" };
const quota = { name: "accounts/acme/quotas/monthly-spend-usd", value: "200", maxValue: "9999999", usage: 6.25 };

function read(routes: Readonly<Record<string, Response>>, baseUrl = "https://api.fireworks.ai/inference") {
	const asked: string[] = [];
	const fetchImpl = (async (url: string) => {
		asked.push(url);
		return routes[new URL(url).pathname] ?? new Response("fw_secret", { status: 404 });
	}) as unknown as typeof fetch;
	return fireworksAdapter
		.fetch({
			providerType: "fireworks",
			method: "api_key",
			auth: { apiKey: "fw_secret", baseUrl },
			signal: new AbortController().signal,
			fetchImpl,
		})
		.then((result) => ({ result, asked }));
}

test("Fireworks: this month's spend against the account's own limit", async () => {
	const { result, asked } = await read({
		"/v1/accounts": Response.json({ accounts: [account] }),
		"/v1/accounts/acme/quotas/monthly-spend-usd": Response.json(quota),
	});
	assert.deepEqual(asked, [
		"https://api.fireworks.ai/v1/accounts",
		"https://api.fireworks.ai/v1/accounts/acme/quotas/monthly-spend-usd",
	]);
	assert.equal(result.kind, "ok");
	assert.equal(result.identity.accountLabel, "me@example.org");
	const window = result.windows[0]!;
	assert.deepEqual(window.spend, { used: 6.25, limit: 200, remaining: 193.75, currency: "USD" });
	assert.equal(window.remainingPercent, 96.9);
	assert.equal(window.limitReached, false);
	assert.equal(window.resetsAt, null);
});

test("Fireworks: a paused account shows why, whatever its limit leaves", () => {
	const paused = parseFireworksAccount({ accounts: [{ ...account, suspendState: "CREDIT_DEPLETED" }] });
	const window = parseFireworksSpend(quota, paused!.suspended);
	assert.equal(window?.limitReached, true);
	assert.match(window?.note ?? "", /out of prepaid credits/);
	assert.equal(parseFireworksSpend({ ...quota, value: "0", usage: 0 }, null)?.remainingPercent, 0);
	assert.equal(parseFireworksSpend({ ...quota, usage: 240 }, null)?.spend?.remaining, 0);
});

test("Fireworks: never guesses an account or invents a zero", () => {
	for (const accounts of [[], [account, account], [{ ...account, name: "accounts/../x" }], [{}], undefined]) {
		assert.equal(parseFireworksAccount({ accounts }), null);
	}
	for (const broken of [
		{},
		{ ...quota, usage: undefined },
		{ ...quota, value: 200 },
		{ ...quota, value: "?" },
		null,
	]) {
		assert.equal(parseFireworksSpend(broken, null), null);
	}
});

test("Fireworks: refusals are explained without the key, and another host is never asked", async () => {
	const denied = await read({ "/v1/accounts": new Response("fw_secret", { status: 401 }) });
	assert.equal(denied.result.kind === "error" && denied.result.needsSignIn, true);
	const forbidden = await read({
		"/v1/accounts": Response.json({ accounts: [account] }),
		"/v1/accounts/acme/quotas/monthly-spend-usd": new Response("fw_secret", { status: 403 }),
	});
	assert.equal(forbidden.result.kind === "error" && forbidden.result.error.code, "forbidden");
	assert.doesNotMatch(JSON.stringify([denied.result, forbidden.result]), /fw_secret/);
	const elsewhere = await read({}, "https://proxy.example.org/v1");
	assert.equal(elsewhere.result.kind === "error" && elsewhere.result.error.code, "custom_origin");
	assert.deepEqual(elsewhere.asked, []);
});

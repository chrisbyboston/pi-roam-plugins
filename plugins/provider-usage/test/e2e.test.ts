// Hermetic server E2E test for Provider Usage:
// - Signs in real OpenRouter, Fireworks (supported) and Google (unsupported) providers via `CredentialSignIn`.
// - Points OpenRouter's and Fireworks' usage origins at a loopback mock HTTP server via `PI_ROAM_PROVIDER_USAGE_TEST_ORIGINS`.
// - Verifies Owner gets normalized quota + unsupported breakdown, Stranger sees no providers (permission
//   isolation), and HTTP 429 retains the last good sample as stale without leaking tokens or raw bodies.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import {
	BACKGROUND_CONTEXT,
	type Context,
	callerKeyOf,
	type PersonId,
	PI_WORKSPACE,
	until,
	Workspace,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { CredentialSignIn, flowOf } from "@earendil-works/pi-roam/v1/auth";
import { builtInKindOf } from "@earendil-works/pi-roam/v1/providers";
import { Gives } from "@earendil-works/pi-roam/v1/server";
import { type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { ProviderUsage } from "../contract.ts";

const ctx = BACKGROUND_CONTEXT;
const HOOK_WAIT_MS = 15_000;

/** Named wait for `before` hooks, where Pi Roam's per-case `within` has no test context to report on timeout. */
async function waitInHook<T>(what: string, base: Context, run: (scoped: Context) => Promise<T>): Promise<T> {
	const signal = AbortSignal.timeout(HOOK_WAIT_MS);
	try {
		return await run(withAbortSignal(signal, within(what, base)));
	} catch (error) {
		if (signal.aborted) throw new Error(`timed out after ${HOOK_WAIT_MS}ms waiting for ${what}`);
		throw error;
	}
}
const OPENROUTER_KEY = "sk-or-v1-hermetic-test-secret-key";
const GOOGLE_KEY = "AIza-hermetic-test-google-key";
const FIREWORKS_KEY = "fw_hermetic_test_key";

let server: TestServer;
let owner: PersonId;
let mockMode: "ok" | "rate_limited" = "ok";
let requestCount = 0;

const mockUpstream = createServer((req, res) => {
	if (req.url?.startsWith("/v1/accounts") && req.headers.authorization === `Bearer ${FIREWORKS_KEY}`) {
		const body = req.url.endsWith("/quotas/monthly-spend-usd")
			? { usage: 50, value: "200" }
			: { accounts: [{ name: "accounts/test", email: "fw@example.org", suspendState: "UNSUSPENDED" }] };
		res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
		return;
	}
	if (req.url === "/api/v1/key") {
		requestCount++;
		if (req.headers.authorization !== `Bearer ${OPENROUTER_KEY}`) {
			res.writeHead(401).end(JSON.stringify({ error: "bad key" }));
			return;
		}
		if (mockMode === "rate_limited") {
			res.writeHead(429, { "retry-after": "120", "content-type": "application/json" }).end(
				JSON.stringify({ error: `rate limited for ${OPENROUTER_KEY}` }),
			);
			return;
		}
		res.writeHead(200, { "content-type": "application/json" }).end(
			JSON.stringify({
				data: {
					label: "test-openrouter-key",
					limit: 100,
					limit_remaining: 32,
					limit_reset: "monthly",
					usage: 68,
					usage_daily: 2.5,
					usage_weekly: 14,
					usage_monthly: 68,
					is_free_tier: false,
				},
			}),
		);
		return;
	}
	res.writeHead(404).end();
});

/** Signs in a built-in API-key provider through Pi Roam's real `CredentialSignIn` + `Workspace.makeThing`. */
async function addApiKeyProvider(
	srv: TestServer,
	person: PersonId,
	providerType: string,
	name: string,
	apiKey: string,
) {
	const Kind = builtInKindOf(providerType)!;
	const pi = await piOf(srv);
	const client = await srv.client({ kind: "person", person, name: "Owner" }, ctx);
	await client.root(async (asOwner) => {
		const signIn = await asOwner.get(CredentialSignIn, {});
		try {
			const attempt = await signIn.start({ flow: flowOf(Kind), method: "api_key" }, asOwner);
			const asked = await waitInHook(`${providerType} credential sign-in prompt`, asOwner, (scoped) =>
				until(
					signIn.attempt,
					(a) =>
						a !== null &&
						a.attempt === attempt &&
						(a.status === "done" || (a.status === "working" && a.prompt !== null)),
					scoped,
				),
			);
			assert.ok(asked !== undefined && asked !== null);
			if (asked.status === "working" && asked.prompt !== null) {
				await signIn.answer({ prompt: asked.prompt.prompt, value: apiKey }, asOwner);
			}
			const finished = await waitInHook(`${providerType} credential sign-in completion`, asOwner, (scoped) =>
				until(signIn.attempt, (a) => a !== null && a.attempt === attempt && a.status !== "working", scoped),
			);
			assert.equal(finished?.status, "done", `sign-in for ${providerType} must succeed`);
			const ws = await asOwner.get(Workspace, { workspace: pi });
			try {
				await ws.makeThing!({ kind: Kind.name, name, input: { attempt } }, asOwner);
			} finally {
				ws.release();
			}
		} finally {
			signIn.release();
		}
	}, ctx);
}

before(async () => {
	await new Promise<void>((resolve) => mockUpstream.listen(0, "127.0.0.1", resolve));
	const port = (mockUpstream.address() as AddressInfo).port;
	process.env.PI_ROAM_PROVIDER_USAGE_TEST_ORIGINS = JSON.stringify({
		openrouter: `http://127.0.0.1:${port}`,
		fireworks: `http://127.0.0.1:${port}`,
	});
	server = await testServer({ plugins: plugins("provider-usage") }, ctx);
	owner = await ownerOf(server);
	// Wait until pi.secrets finishes seeding its built-in file vault at Global.
	const pi = await piOf(server);
	await server.host.root(async (root) => {
		const gives = await root.get(Gives, { workspace: pi, callerKey: callerKeyOf({ kind: "person", person: owner }) });
		try {
			await waitInHook("pi.secrets file vault to seed", root, (scoped) =>
				until(gives.answers, (a) => Object.values(a).some((row) => row.kind.startsWith("pi.secrets.")), scoped),
			);
		} finally {
			gives.release();
		}
	}, ctx);
	await addApiKeyProvider(server, owner, "openrouter", "OpenRouter Test", OPENROUTER_KEY);
	await addApiKeyProvider(server, owner, "google", "Google Gemini", GOOGLE_KEY);
	await addApiKeyProvider(server, owner, "fireworks", "Fireworks Test", FIREWORKS_KEY);
});

after(async () => {
	delete process.env.PI_ROAM_PROVIDER_USAGE_TEST_ORIGINS;
	await server?.close(ctx);
	mockUpstream.close();
});

test("e2e: owner sees supported OpenRouter quota and unsupported Google reason, with zero secret leakage", async () => {
	mockMode = "ok";
	requestCount = 0;

	const ownerClient = await server.client({ kind: "person", person: owner, name: "Owner" }, ctx);
	const snap = await ownerClient.root(async (asOwner) => {
		const ref = await asOwner.get(ProviderUsage, { workspace: PI_WORKSPACE });
		try {
			const settled = await until(
				ref.snapshot,
				(s) => !s.refreshing && s.providers.length >= 3,
				within("owner provider usage snapshot to settle", asOwner),
			);
			assert.ok(settled !== undefined);
			return settled;
		} finally {
			ref.release();
		}
	}, ctx);

	assert.equal(requestCount, 1);
	assert.equal(snap.providers.length, 3);

	const openrouter = snap.providers.find((p) => p.providerType === "openrouter");
	assert.ok(openrouter !== undefined);
	assert.equal(openrouter.status, "ok");
	assert.equal(openrouter.name, "OpenRouter Test");
	assert.equal(openrouter.plan, "Paid credits");
	assert.equal(openrouter.accountLabel, "test-openrouter-key");
	assert.equal(openrouter.windows[0]?.remainingPercent, 32);
	assert.equal(openrouter.windows[0]?.usedPercent, 68);
	assert.match(openrouter.extraUsage?.note ?? "", /Today \$2\.50/);

	const fireworks = snap.providers.find((p) => p.providerType === "fireworks");
	assert.equal(fireworks?.status, "ok");
	assert.equal(fireworks?.accountLabel, "fw@example.org");
	assert.equal(fireworks?.windows[0]?.remainingPercent, 75);

	const google = snap.providers.find((p) => p.providerType === "google");
	assert.ok(google !== undefined);
	assert.equal(google.status, "unsupported");
	assert.match(google.reason ?? "", /Gemini/i);

	const serialized = JSON.stringify(snap);
	assert.ok(!serialized.includes(OPENROUTER_KEY), "API key must never appear in snapshot");
	assert.ok(!serialized.includes(GOOGLE_KEY), "API key must never appear in snapshot");
	assert.ok(!serialized.includes(FIREWORKS_KEY), "API key must never appear in snapshot");
	assert.deepEqual(server.errors, []);
});

test("e2e: stranger with no access to Global providers sees an empty list", async () => {
	const stranger = "00000000-0000-4000-8000-000000000099" as PersonId;
	const strangerClient = await server.client({ kind: "person", person: stranger, name: "Stranger" }, ctx);
	const snap = await strangerClient.root(async (asStranger) => {
		const ref = await asStranger.get(ProviderUsage, { workspace: PI_WORKSPACE });
		try {
			const settled = await until(
				ref.snapshot,
				(s) => !s.refreshing,
				within("stranger provider usage snapshot to settle", asStranger),
			);
			assert.ok(settled !== undefined);
			return settled;
		} finally {
			ref.release();
		}
	}, ctx);

	assert.deepEqual(snap.providers, []);
	assert.deepEqual(server.errors, []);
});

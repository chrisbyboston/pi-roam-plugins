// Unit and property-based checks for Slack OAuth URL generation, PKCE, manifest, token parsing and refresh timing.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
	callbackUrlFor,
	countScopes,
	type Grant,
	isVisibleToken,
	needsRefresh,
	newSignIn,
	parseGrant,
	refreshGrant,
	SLACK_MCP_SCOPES,
	SlackError,
	slackManifest,
	whoAmI,
} from "../slack.ts";

test("manifest enables MCP, requests all 34 unique scopes, and includes callback and loopback redirects", () => {
	const raw = slackManifest("https://roam.example.com/x/pi.auth/callback");
	const parsed = JSON.parse(raw) as {
		settings: { is_mcp_enabled: boolean };
		oauth_config: { redirect_urls: string[]; scopes: { user: string[] } };
	};
	assert.equal(parsed.settings.is_mcp_enabled, true);
	assert.equal(parsed.oauth_config.scopes.user.length, 34);
	assert.equal(new Set(parsed.oauth_config.scopes.user).size, 34);
	assert.deepEqual(parsed.oauth_config.scopes.user, [...SLACK_MCP_SCOPES]);
	assert.deepEqual(parsed.oauth_config.redirect_urls, [
		"https://roam.example.com/x/pi.auth/callback",
		"http://localhost",
		"http://127.0.0.1",
	]);
	const deduped = JSON.parse(slackManifest("http://localhost")) as {
		oauth_config: { redirect_urls: string[] };
	};
	assert.deepEqual(deduped.oauth_config.redirect_urls, ["http://localhost", "http://127.0.0.1"]);
});

test("newSignIn generates valid PKCE S256 challenge and unique state across runs", () => {
	const seen = new Set<string>();
	for (let i = 0; i < 20; i += 1) {
		const started = newSignIn(
			{ clientId: "123.456", clientSecret: "sec" },
			"https://roam.example.com/x/pi.auth/callback",
		);
		const url = new URL(started.url);
		assert.equal(url.pathname, "/oauth/v2_user/authorize");
		assert.equal(url.searchParams.get("response_type"), "code");
		assert.equal(url.searchParams.get("client_id"), "123.456");
		assert.equal(url.searchParams.get("code_challenge_method"), "S256");
		const expected = createHash("sha256").update(started.verifier).digest("base64url");
		assert.equal(url.searchParams.get("code_challenge"), expected);
		assert.equal(url.searchParams.get("state"), started.state);
		assert.equal(seen.has(started.state), false);
		seen.add(started.state);
	}
});

test("parseGrant handles rotating, non-rotating, nested authed_user and Slack error payloads without leaking tokens", () => {
	const rotating = parseGrant(
		{
			ok: true,
			access_token: "xoxp-abc",
			refresh_token: "xoxe-1-def",
			expires_in: 43200,
			scope: "channels:read,groups:read",
		},
		1_000_000,
	);
	assert.deepEqual(rotating, {
		accessToken: "xoxp-abc",
		refreshToken: "xoxe-1-def",
		expiresAt: 1_000_000 + 43_200_000,
		scope: "channels:read,groups:read",
	});

	const nonRotating = parseGrant({ ok: true, access_token: "xoxp-forever", scope: "chat:write" }, 1_000_000);
	assert.equal(nonRotating.refreshToken, null);
	assert.equal(nonRotating.expiresAt, null);

	const nested = parseGrant({ ok: true, authed_user: { access_token: "xoxp-nested", scope: "im:read" } }, 1_000_000);
	assert.equal(nested.accessToken, "xoxp-nested");
	assert.equal(nested.scope, "im:read");

	assert.throws(
		() => parseGrant({ ok: false, error: "invalid_refresh_token" }),
		(error: unknown) =>
			error instanceof Error &&
			error.message.includes("invalid_refresh_token") &&
			"permanent" in error &&
			(error as { permanent: boolean }).permanent === true,
	);
	assert.throws(
		() => parseGrant({ ok: false, error: "internal_error" }),
		(error: unknown) =>
			error instanceof Error && "permanent" in error && (error as { permanent: boolean }).permanent === false,
	);
});

test("needsRefresh obeys expiry window and presence of refreshToken", () => {
	const base: Grant = { accessToken: "xoxp-1", refreshToken: "xoxe-1", expiresAt: 1000, scope: "" };
	assert.equal(needsRefresh(base, 699, 300), false);
	assert.equal(needsRefresh(base, 700, 300), true);
	assert.equal(needsRefresh(base, 1200, 300), true);
	assert.equal(needsRefresh({ ...base, refreshToken: null }, 1200, 300), false);
	assert.equal(needsRefresh({ ...base, expiresAt: null }, 1200, 300), false);
});

test("callbackUrlFor allows HTTPS and loopback HTTP, rejecting insecure remote origins and paths", () => {
	assert.equal(
		callbackUrlFor("https://roam-test.example.com", "/x/pi.auth/callback"),
		"https://roam-test.example.com/x/pi.auth/callback",
	);
	assert.equal(
		callbackUrlFor("http://127.0.0.1:4123", "/x/pi.auth/callback"),
		"http://127.0.0.1:4123/x/pi.auth/callback",
	);
	assert.throws(() => callbackUrlFor("http://evil.example.com", "/x/pi.auth/callback"));
	assert.throws(() => callbackUrlFor("https://roam-test.example.com/extra", "/x/pi.auth/callback"));
	assert.equal(countScopes("a, b,a  c"), 3);
	assert.equal(isVisibleToken("xoxp-valid_123"), true);
	assert.equal(isVisibleToken("has space"), false);
});

test("Slack accepting a request and never answering, or never finishing its answer, fails in time and may be tried again", async () => {
	let onAuthTest: (() => void) | undefined;
	const silent = createServer((request, response) => {
		if (request.url === "/api/auth.test") {
			response.writeHead(200).write("{");
			onAuthTest?.();
		}
	});
	await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
	process.env.SLACK_MCP_STAND_IN = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
	try {
		const grant: Grant = { accessToken: "xoxp-1", refreshToken: null, expiresAt: null, scope: "" };
		const late = (error: unknown) => error instanceof SlackError && error.code === "unreachable" && !error.permanent;
		await assert.rejects(refreshGrant({ clientId: "1.2", clientSecret: "s" }, "xoxe-1", 100), late);
		await assert.rejects(whoAmI(grant, undefined, 100), late);
		const cancelled = new AbortController();
		onAuthTest = () => cancelled.abort();
		await assert.rejects(whoAmI(grant, cancelled.signal), { name: "AbortError" });
	} finally {
		delete process.env.SLACK_MCP_STAND_IN;
		silent.closeAllConnections();
		silent.close();
	}
});

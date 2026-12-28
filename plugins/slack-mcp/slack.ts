// Slack's hosted MCP server, OAuth v2 user authorization (PKCE S256 + client_secret_post), token refresh, identity check
// and app manifest builder. `SLACK_MCP_STAND_IN` (an origin) puts one server in Slack's place: the tests' stand-in.

import { createHash, randomBytes } from "node:crypto";
import { invalid, type MessageData } from "@earendil-works/pi-roam/v1";
import type { Account } from "./contract.ts";
import { SLACK_MCP_SCOPES } from "./manifest.ts";
import { messages } from "./messages.ts";

export { SLACK_MCP_SCOPES, slackManifest } from "./manifest.ts";

/** A Slack OAuth user grant kept encrypted in Pi's vault. */
export type Grant = {
	readonly accessToken: string;
	readonly refreshToken: string | null;
	readonly expiresAt: number | null;
	readonly scope: string;
};

/** A Slack app's confidential OAuth credentials. */
export type SlackApp = {
	readonly clientId: string;
	readonly clientSecret: string;
};

/** Slack OAuth error codes that mean the refresh token or app credentials won't succeed on retry. */
const PERMANENT_REFRESH_ERRORS = new Set([
	"invalid_refresh_token",
	"token_revoked",
	"account_inactive",
	"invalid_client_id",
	"bad_client_secret",
	"invalid_auth",
	"not_authed",
	"token_expired",
]);

/** A Slack API failure carrying a reader-safe message and whether retrying won't help. */
export class SlackError extends Error {
	readonly code: string;
	readonly permanent: boolean;
	constructor(code: string, message: string, permanent = false) {
		super(message);
		this.code = code;
		this.permanent = permanent;
	}
}

const standIn = (): string | undefined => process.env.SLACK_MCP_STAND_IN;

/** Slack's hosted MCP server resource origin (no trailing slash). */
export const mcpOrigin = (): string => standIn() ?? "https://mcp.slack.com";

/** Slack's hosted MCP server Streamable HTTP endpoint. */
export const mcpUrl = (): string => `${mcpOrigin()}/mcp`;

/** Slack Web API origin (`https://slack.com`, or the stand-in origin in tests). */
export const webApiOrigin = (): string => standIn() ?? "https://slack.com";

const authorizeUrl = (): string => `${webApiOrigin()}/oauth/v2_user/authorize`;
const tokenUrl = (): string => `${webApiOrigin()}/api/oauth.v2.user.access`;
const authTestUrl = (): string => `${webApiOrigin()}/api/auth.test`;
const revokeUrl = (): string => `${standIn() ?? "https://slack.com"}/api/auth.revoke`;

/** How long Slack may take over one answer: an account's requests wait for each other, so none may hang. */
const ANSWER_MS = 15_000;

/** Slack error codes that say a token had already ended. */
const ENDED = new Set(["token_revoked", "token_expired", "account_inactive", "invalid_refresh_token"]);

/** Whether `value` has only visible ASCII characters (safe as a Slack client ID or secret). */
export const isVisibleToken = (value: string): boolean => /^[\x21-\x7e]+$/.test(value);

/** Whether `expiresAt` is close enough to expire (within `earlyMs`) that a refresh token should run first. */
export const needsRefresh = (grant: Grant, now: number, earlyMs: number): boolean =>
	grant.refreshToken !== null && grant.expiresAt !== null && now >= grant.expiresAt - earlyMs;

/** Counts distinct non-empty scopes in Slack's comma- or space-delimited `scope` string. */
export const countScopes = (scope: string): number =>
	new Set(
		scope
			.split(/[,\s]+/)
			.map((one) => one.trim())
			.filter((one) => one !== ""),
	).size;

/** Validates an origin supplied by the browser and returns the exact callback URL. */
export function callbackUrlFor(origin: string, callbackPath: string): string {
	const parsed = URL.parse(origin);
	if (parsed === null || parsed.origin !== origin) throw refusal("bad origin", messages.message("badOrigin"));
	const loopback = parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
	if (parsed.protocol !== "https:" && !loopback) throw refusal("insecure origin", messages.message("badOrigin"));
	return new URL(callbackPath, parsed.origin).href;
}

/** Creates PKCE verifier/challenge, state and Slack user-OAuth authorization URL. */
export function newSignIn(
	app: SlackApp,
	redirectUrl: string,
	scopes: readonly string[] = SLACK_MCP_SCOPES,
): { readonly url: string; readonly state: string; readonly verifier: string } {
	const verifier = randomBytes(32).toString("base64url");
	const challenge = createHash("sha256").update(verifier).digest("base64url");
	const state = randomBytes(24).toString("base64url");
	const url = new URL(authorizeUrl());
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", app.clientId);
	url.searchParams.set("scope", scopes.join(" "));
	url.searchParams.set("redirect_uri", redirectUrl);
	url.searchParams.set("code_challenge", challenge);
	url.searchParams.set("code_challenge_method", "S256");
	url.searchParams.set("state", state);
	url.searchParams.set("resource", mcpOrigin());
	return { url: url.href, state, verifier };
}

/** Exchanges an OAuth authorization code (with PKCE verifier and client_secret_post) for a Slack user grant. */
export async function exchangeCode(
	app: SlackApp,
	code: string,
	verifier: string,
	redirectUrl: string,
	signal?: AbortSignal,
): Promise<Grant> {
	const form = {
		grant_type: "authorization_code",
		client_id: app.clientId,
		client_secret: app.clientSecret,
		code,
		code_verifier: verifier,
		redirect_uri: redirectUrl,
	};
	return parseGrant(await ask(tokenUrl(), { form, ...(signal === undefined ? {} : { signal }) }));
}

/** Rotates a Slack refresh token into a new user grant via `oauth.v2.user.access`, within `ms`. */
export async function refreshGrant(app: SlackApp, refreshToken: string, ms = ANSWER_MS): Promise<Grant> {
	const form = {
		grant_type: "refresh_token",
		client_id: app.clientId,
		client_secret: app.clientSecret,
		refresh_token: refreshToken,
	};
	return parseGrant(await ask(tokenUrl(), { form, ms }), Date.now(), refreshToken);
}

/** Ends `grant` at Slack; one that had already ended is fine. An expired one is renewed first: its refresh token lives. */
export async function revokeGrant(app: SlackApp, grant: Grant): Promise<void> {
	try {
		const { accessToken } =
			grant.refreshToken !== null && needsRefresh(grant, Date.now(), 0)
				? await refreshGrant(app, grant.refreshToken)
				: grant;
		const body = await ask(revokeUrl(), { bearer: accessToken });
		if (body?.ok !== true) throw refused(body);
	} catch (error) {
		if (!(error instanceof SlackError && ENDED.has(error.code))) throw error;
	}
}

/** Parses Slack's `oauth.v2.user.access` JSON payload (never echoing token strings in failures). */
export function parseGrant(body: unknown, now = Date.now(), fallbackRefresh: string | null = null): Grant {
	if (body === null || typeof body !== "object") {
		throw new SlackError("bad_response", "Slack returned an unexpected response.");
	}
	const record = body as Record<string, unknown>;
	if (record.ok === false) {
		const code = typeof record.error === "string" ? record.error : "unknown_error";
		throw new SlackError(code, `Slack refused the request (${code}).`, PERMANENT_REFRESH_ERRORS.has(code));
	}
	const nested =
		record.authed_user !== null && typeof record.authed_user === "object"
			? (record.authed_user as Record<string, unknown>)
			: undefined;
	const accessToken =
		typeof record.access_token === "string"
			? record.access_token
			: typeof nested?.access_token === "string"
				? nested.access_token
				: undefined;
	if (accessToken === undefined || accessToken === "" || !isVisibleToken(accessToken)) {
		throw new SlackError("bad_response", "Slack didn't return a usable access token.");
	}
	const rawRefresh =
		typeof record.refresh_token === "string"
			? record.refresh_token
			: typeof nested?.refresh_token === "string"
				? nested.refresh_token
				: undefined;
	const refreshToken =
		rawRefresh !== undefined && rawRefresh !== "" && isVisibleToken(rawRefresh) ? rawRefresh : fallbackRefresh;
	const expiresIn =
		typeof record.expires_in === "number" && Number.isFinite(record.expires_in) && record.expires_in > 0
			? record.expires_in
			: typeof nested?.expires_in === "number" && Number.isFinite(nested.expires_in) && nested.expires_in > 0
				? nested.expires_in
				: undefined;
	const scope =
		typeof record.scope === "string" ? record.scope : typeof nested?.scope === "string" ? nested.scope : "";
	return {
		accessToken,
		refreshToken,
		expiresAt: expiresIn === undefined ? null : now + expiresIn * 1000,
		scope,
	};
}

/** Checks whom `grant` authenticates as via `auth.test`, within `ms`. */
export async function whoAmI(grant: Grant, signal?: AbortSignal, ms = ANSWER_MS): Promise<Account> {
	const body = await ask(authTestUrl(), {
		bearer: grant.accessToken,
		ms,
		...(signal === undefined ? {} : { signal }),
	});
	if (body?.ok !== true || typeof body.user !== "string" || typeof body.user_id !== "string") throw refused(body);
	return {
		user: body.user,
		userId: body.user_id,
		team: typeof body.team === "string" ? body.team : "",
		teamId: typeof body.team_id === "string" ? body.team_id : "",
		url: typeof body.url === "string" ? body.url : "",
		expiresAt: grant.expiresAt,
		hasRefresh: grant.refreshToken !== null,
		scopeCount: countScopes(grant.scope),
	};
}

/** What Slack refused, by its error code. */
function refused(body: Record<string, unknown> | undefined): SlackError {
	const code = typeof body?.error === "string" ? body.error : "bad_response";
	return new SlackError(code, `Slack refused the request (${code}).`, PERMANENT_REFRESH_ERRORS.has(code));
}

/** Slack's JSON answer to a POST (`undefined`: not an object), whole within `ms`; `signal` aborts it. */
async function ask(
	url: string,
	{
		form,
		bearer,
		signal,
		ms = ANSWER_MS,
	}: {
		readonly form?: Readonly<Record<string, string>>;
		readonly bearer?: string;
		readonly signal?: AbortSignal;
		readonly ms?: number;
	},
): Promise<Record<string, unknown> | undefined> {
	const late = AbortSignal.timeout(ms);
	const unreachable = () => {
		signal?.throwIfAborted();
		return new SlackError("unreachable", "Slack couldn't be reached. Check the connection and try again.");
	};
	const response = await fetch(url, {
		method: "POST",
		headers: { Accept: "application/json", ...(bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` }) },
		body: form === undefined ? null : new URLSearchParams(form),
		signal: signal === undefined ? late : AbortSignal.any([signal, late]),
	}).catch(() => {
		throw unreachable();
	});
	if (!response.ok) {
		await response.body?.cancel().catch(() => undefined);
		throw new SlackError(
			`http_${response.status}`,
			`Slack couldn't finish the request (HTTP ${response.status}). Try again.`,
			response.status === 401 || response.status === 403,
		);
	}
	const text = await response.text().catch(() => {
		throw unreachable();
	});
	try {
		const body: unknown = JSON.parse(text);
		return body !== null && typeof body === "object" ? (body as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}

export const refusal = (why: string, message: MessageData) => invalid("args", `slack-mcp: ${why}`, { message });

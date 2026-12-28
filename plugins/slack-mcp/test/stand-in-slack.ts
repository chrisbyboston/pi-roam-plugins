// A stand-in for Slack: user OAuth v2 authorization (`/oauth/v2_user/authorize`), token exchange/refresh
// (`/api/oauth.v2.user.access`), identity check and revocation (`/api/auth.test`, `/api/auth.revoke`), and Slack's
// hosted MCP server (`/mcp`). And accounts added and held as a person does.

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	type PersonId,
	type Reference,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import { type AccountId, AccountKind } from "../contract.ts";

/** Somebody at an organization, whom that organization's own Slack app signs in. */
export type Member = {
	readonly user: string;
	readonly userId: string;
	readonly team: string;
	readonly teamId: string;
	readonly clientId: string;
	readonly secret: string;
};

export const DOTTEREL: Member = {
	user: "chris",
	userId: "U0DOTTEREL1",
	team: "Dotterel",
	teamId: "T0DOTTER1",
	clientId: "123456.789012",
	secret: "slack_secret_stand_in_1",
};
export const KESTREL: Member = {
	user: "chris.r",
	userId: "U0KESTREL1",
	team: "Kestrel",
	teamId: "T0KESTREL",
	clientId: "654321.210987",
	secret: "slack_secret_stand_in_2",
};

/** What every token of the stand-in starts with. */
export const TOKENS = ["xoxp-stand-in-", "xoxe-stand-in-"] as const;

type Token = { readonly member: Member; readonly expiresAt: number };
type McpMessage = {
	readonly id?: number | string;
	readonly method: string;
	readonly params?: { readonly name?: string };
};

/** What the stand-in can be made to keep waiting or fail, by Slack's method. */
type Step = "exchange" | "refresh" | "whoAmI" | "revoke";

/**
 * Names `SLACK_MCP_STAND_IN` until closed. As at Slack, one person has one token per app that doesn't rotate, a refresh
 * token works once, and a revoked or expired access token is refused.
 */
export async function standInSlack() {
	const apps = new Map([DOTTEREL, KESTREL].map((member) => [member.clientId, member]));
	const codes = new Map<string, { readonly member: Member; readonly redirect: string; readonly challenge: string }>();
	/** The access and refresh tokens that work. */
	const access = new Map<string, Token>();
	const refresh = new Map<string, Member>();
	const asked: { readonly path: string; readonly token: string; readonly method: string }[] = [];
	/** `rotateMs`: how long a new token lasts, with a refresh token (`null`: for good, without one). */
	const now = { rotateMs: null as number | null, fail: new Map<Step, number>(), wait: new Map<Step, Promise<void>>() };
	const arrived = new Map<Step, () => void>();
	let made = 0;

	const grantTo = (member: Member) => {
		const { rotateMs } = now;
		made += 1;
		const token = `${TOKENS[0]}${rotateMs === null ? member.userId : `${member.userId}-${made}`}`;
		access.set(token, { member, expiresAt: rotateMs === null ? Number.POSITIVE_INFINITY : Date.now() + rotateMs });
		const renews = `${TOKENS[1]}${made}`;
		if (rotateMs !== null) refresh.set(renews, member);
		return {
			ok: true,
			access_token: token,
			token_type: "Bearer",
			scope: "channels:read,groups:read,im:read,mpim:read,chat:write",
			user_id: member.userId,
			team: { id: member.teamId, name: member.team },
			...(rotateMs === null ? {} : { refresh_token: renews, expires_in: rotateMs / 1000 }),
		};
	};
	const holderOf = (token: string): Member | undefined => {
		const found = access.get(token);
		return found !== undefined && Date.now() < found.expiresAt ? found.member : undefined;
	};

	/** Per-team mock conversations so two orgs' read state stays strictly isolated. */
	type StandInChannel = {
		readonly id: string;
		readonly name: string;
		readonly user?: string;
		readonly isIm?: boolean;
		readonly isPrivate?: boolean;
		readonly isMuted?: boolean;
		lastRead: string;
		readonly messages: readonly {
			readonly ts: string;
			readonly user: string;
			readonly text: string;
			readonly thread_ts?: string;
		}[];
	};
	const teams = new Map<string, { readonly users: Record<string, string>; readonly channels: StandInChannel[] }>([
		[
			DOTTEREL.teamId,
			{
				users: { U_ALICE: "Alice" },
				channels: [
					{
						id: "C_DOT_GEN",
						name: "general",
						lastRead: "100.000000",
						messages: [
							{ ts: "102.000000", user: "U_ALICE", text: "dot newest" },
							{ ts: "101.000000", user: "U_ALICE", text: "dot unread" },
							{ ts: "100.000000", user: "U_ALICE", text: "dot read" },
						],
					},
					{
						id: "D_DOT_ALICE",
						name: "alice",
						user: "U_ALICE",
						isIm: true,
						lastRead: "200.000000",
						messages: [{ ts: "201.000000", user: "U_ALICE", text: "dot dm unread" }],
					},
					{
						id: "C_DOT_NEVER",
						name: "never-opened",
						lastRead: "0000000000.000000",
						messages: [{ ts: "300.000000", user: "U_ALICE", text: "old" }],
					},
				],
			},
		],
		[
			KESTREL.teamId,
			{
				users: { U_BOB: "Bob" },
				channels: [
					{
						id: "C_KES_GEN",
						name: "kestrel-general",
						lastRead: "500.000000",
						messages: [{ ts: "501.000000", user: "U_BOB", text: "kestrel unread" }],
					},
				],
			},
		],
	]);
	const findChannel = (member: Member, id: string) => teams.get(member.teamId)?.channels.find((ch) => ch.id === id);

	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		const parts: Buffer[] = [];
		for await (const part of request) parts.push(part);
		const text = Buffer.concat(parts).toString();
		const token = (request.headers.authorization ?? "").replace(/^Bearer /, "");
		const say = (status: number, body?: object, headers = {}) =>
			response
				.writeHead(status, { "content-type": "application/json", ...headers })
				.end(body === undefined ? undefined : JSON.stringify(body));
		/** Waits and fails as `now` says; answers whether it failed. */
		const held = async (step: Step): Promise<boolean> => {
			arrived.get(step)?.();
			await now.wait.get(step);
			const status = now.fail.get(step);
			if (status !== undefined) say(status, {});
			return status !== undefined;
		};

		// The page a person approves on: approved at once.
		if (url.pathname === "/oauth/v2_user/authorize") {
			const member = apps.get(url.searchParams.get("client_id") ?? "");
			const redirect = url.searchParams.get("redirect_uri") ?? "";
			if (member === undefined || redirect === "") return say(400, { ok: false, error: "invalid_client_id" });
			const code = `code_${codes.size + 1}`;
			codes.set(code, { member, redirect, challenge: url.searchParams.get("code_challenge") ?? "" });
			const back = new URL(redirect);
			back.searchParams.set("code", code);
			back.searchParams.set("state", url.searchParams.get("state") ?? "");
			return response.writeHead(302, { location: back.href }).end();
		}

		if (url.pathname === "/api/oauth.v2.user.access") {
			const form = new URLSearchParams(text);
			const type = form.get("grant_type") ?? "";
			asked.push({ path: url.pathname, token: "", method: type });
			const app = apps.get(form.get("client_id") ?? "");
			if (app === undefined || app.secret !== form.get("client_secret")) {
				return say(200, { ok: false, error: "bad_client_secret" });
			}
			if (type === "refresh_token") {
				if (await held("refresh")) return;
				const renews = form.get("refresh_token") ?? "";
				const member = refresh.get(renews);
				refresh.delete(renews);
				if (member !== app) return say(200, { ok: false, error: "invalid_refresh_token" });
				return say(200, grantTo(member));
			}
			if (await held("exchange")) return;
			const code = codes.get(form.get("code") ?? "");
			const challenge = createHash("sha256")
				.update(form.get("code_verifier") ?? "")
				.digest("base64url");
			if (code?.member !== app || code.redirect !== form.get("redirect_uri") || code.challenge !== challenge) {
				return say(200, { ok: false, error: "invalid_code" });
			}
			return say(200, grantTo(app));
		}

		if (url.pathname.startsWith("/api/auth.")) {
			const revoking = url.pathname === "/api/auth.revoke";
			asked.push({ path: url.pathname, token, method: "" });
			if (await held(revoking ? "revoke" : "whoAmI")) return;
			const member = holderOf(token);
			if (member === undefined) return say(200, { ok: false, error: "token_revoked" });
			if (revoking) {
				access.delete(token);
				return say(200, { ok: true, revoked: true });
			}
			const { user, userId, team, teamId } = member;
			return say(200, { ok: true, url: "https://example.slack.com/", team, team_id: teamId, user, user_id: userId });
		}

		if (
			url.pathname === "/api/users.conversations" ||
			url.pathname === "/api/conversations.info" ||
			url.pathname === "/api/conversations.history" ||
			url.pathname === "/api/conversations.mark" ||
			url.pathname === "/api/users.info"
		) {
			const form = request.method === "POST" ? new URLSearchParams(text) : url.searchParams;
			asked.push({ path: url.pathname, token, method: request.method ?? "" });
			const member = holderOf(token);
			if (member === undefined) return say(200, { ok: false, error: "invalid_auth" });
			const team = teams.get(member.teamId)!;
			if (url.pathname === "/api/users.conversations") {
				return say(200, {
					ok: true,
					channels: team.channels.map((ch) => ({
						id: ch.id,
						name: ch.name,
						is_im: ch.isIm === true,
						is_private: ch.isPrivate === true,
						is_member: true,
					})),
					response_metadata: { next_cursor: "" },
				});
			}
			if (url.pathname === "/api/users.info") {
				const uid = form.get("user") ?? "";
				const name = team.users[uid];
				if (name === undefined) return say(200, { ok: false, error: "user_not_found" });
				return say(200, { ok: true, user: { id: uid, name, profile: { display_name: name, real_name: name } } });
			}
			const ch = findChannel(member, form.get("channel") ?? "");
			if (ch === undefined) return say(200, { ok: false, error: "channel_not_found" });
			if (url.pathname === "/api/conversations.info") {
				const unreadCount = ch.isIm
					? ch.messages.filter((m) => Number(m.ts) > Number(ch.lastRead)).length
					: undefined;
				return say(200, {
					ok: true,
					channel: {
						id: ch.id,
						name: ch.name,
						user: ch.user,
						is_im: ch.isIm === true,
						is_private: ch.isPrivate === true,
						is_member: true,
						is_archived: false,
						is_muted: ch.isMuted === true,
						last_read: ch.lastRead,
						...(unreadCount === undefined
							? {}
							: { unread_count: unreadCount, unread_count_display: unreadCount }),
					},
				});
			}
			if (url.pathname === "/api/conversations.history") {
				const limit = Number(form.get("limit") ?? "25");
				return say(200, {
					ok: true,
					messages: ch.messages.slice(0, limit),
					has_more: ch.messages.length > limit,
				});
			}
			ch.lastRead = form.get("ts") ?? ch.lastRead;
			return say(200, { ok: true });
		}

		if (url.pathname !== "/mcp") return say(404, {});
		const message = text === "" ? undefined : (JSON.parse(text) as McpMessage);
		asked.push({ path: url.pathname, token, method: message?.method ?? "" });
		const member = holderOf(token);
		if (member === undefined) {
			return say(401, { jsonrpc: "2.0", id: null, error: { code: -32001, message: "invalid_auth" } });
		}
		if (request.method !== "POST" || message === undefined) return say(405);
		if (message.id === undefined) return say(202);
		const result = mcpResult(message, member);
		return result === undefined
			? say(200, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } })
			: say(200, { jsonrpc: "2.0", id: message.id, result });
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	process.env.SLACK_MCP_STAND_IN = origin;

	return {
		origin,
		access,
		refresh,
		asked,
		now,
		/** Whose access tokens work now. */
		signedIn: () => [...access.keys()].flatMap((token) => holderOf(token)?.team ?? []),
		/** Keeps each `step` waiting until the function it answers is called (`entered` resolves on first arrival). */
		hold: (step: Step) => {
			const entered = Promise.withResolvers<void>();
			const { promise, resolve } = Promise.withResolvers<void>();
			now.wait.set(step, promise);
			arrived.set(step, entered.resolve);
			const release = () => {
				now.wait.delete(step);
				arrived.delete(step);
				resolve();
			};
			return Object.assign(release, { entered: entered.promise, release });
		},
		/** Resets mutable stand-in state between tests so each test starts clean. */
		reset: () => {
			now.rotateMs = null;
			now.fail.clear();
			now.wait.clear();
			arrived.clear();
			asked.length = 0;
			codes.clear();
			access.clear();
			refresh.clear();
			const dot = teams.get(DOTTEREL.teamId)!;
			dot.channels[0]!.lastRead = "100.000000";
			dot.channels[1]!.lastRead = "200.000000";
			dot.channels[2]!.lastRead = "0000000000.000000";
			const kes = teams.get(KESTREL.teamId)!;
			kes.channels[0]!.lastRead = "500.000000";
		},
		close: () => {
			delete process.env.SLACK_MCP_STAND_IN;
			server.closeAllConnections();
			return new Promise<void>((resolve) => void server.close(() => resolve()));
		},
	};
}

function mcpResult({ method, params }: McpMessage, user: Member): object | undefined {
	switch (method) {
		case "initialize":
			return {
				protocolVersion: "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "slack-mcp-server", version: "stand-in" },
			};
		case "tools/list":
			return {
				tools: [
					{
						name: "slack_list_user_channels",
						description: "List user channels",
						inputSchema: { type: "object", properties: {} },
					},
				],
			};
		case "tools/call":
			return { content: [{ type: "text", text: `${params?.name}: ${user.user}@${user.team}` }] };
		case "ping":
			return {};
		default:
			return undefined;
	}
}

/** `person` adds a Slack account in `workspace`, once the vault is ready. */
export const addAccount = (
	server: TestServer,
	person: PersonId,
	workspace: WorkspaceId,
	name = "Slack",
): Promise<AccountId> =>
	as(server, person, async (root) => {
		const vault = (await root.get(OneThing, { kind: FileVaultKind.name })).thing;
		await until(vault, (id) => id !== "", within("the vault", root));
		const place = await root.get(Workspace, { workspace });
		await until(place.state, () => place.makeThing !== undefined, within("Make", root));
		return (await place.makeThing!({ kind: AccountKind.name, name, input: {} }, root)).thing as AccountId;
	});

/** Runs `use` with account `thing`, held in `workspace`, as `person` holds it. */
export const withAccount = <T>(
	server: TestServer,
	person: PersonId,
	{ workspace, thing }: { readonly workspace: WorkspaceId; readonly thing: AccountId },
	use: (account: Reference<typeof AccountKind.contract>, ctx: Ctx) => Promise<T>,
): Promise<T> =>
	as(server, person, async (root) => use(await root.get(AccountKind.contract, { workspace, thing }), root));

const as = <T>(server: TestServer, person: PersonId, use: (root: Ctx) => Promise<T>) =>
	server.host.root(use, BACKGROUND_CONTEXT, { principal: { kind: "person", person, name: "Owner" } });

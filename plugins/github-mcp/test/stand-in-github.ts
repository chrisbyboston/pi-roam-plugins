// A stand-in for GitHub: whose a token is (`/user`), and its hosted MCP server (`/mcp/`), which takes the same tokens.
// And a Pi whose account is held as a person holds it.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { BACKGROUND_CONTEXT, type Ctx, type PersonId, type Reference, until } from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import { piOf } from "../../../test-support/chats.ts";
import { type AccountId, AccountKind } from "../contract.ts";

export const TOKEN = "github_pat_stand_in_1";
export const OTHER = "github_pat_stand_in_2";
export const EXPIRES = "2027-03-28 14:21:11 UTC";

type Message = { readonly id?: number | string; readonly method: string; readonly params?: { readonly name?: string } };

/** Names `GITHUB_MCP_STAND_IN` until closed. `tokens`: the logins of those it takes; `asked`: each request it got. */
export async function standInGitHub() {
	const tokens = new Map([
		[TOKEN, { login: "octocat", expires: EXPIRES as string | undefined }],
		[OTHER, { login: "hubot", expires: undefined }],
	]);
	const asked: { readonly path: string; readonly token: string; readonly method: string }[] = [];
	const now = { userStatus: 200 };
	const server = createServer(async (request, response) => {
		const parts: Buffer[] = [];
		for await (const part of request) parts.push(part);
		const text = Buffer.concat(parts).toString();
		const message = text === "" ? undefined : (JSON.parse(text) as Message);
		const path = request.url ?? "";
		const token = (request.headers.authorization ?? "").replace(/^Bearer /, "");
		asked.push({ path, token, method: message?.method ?? "" });
		const say = (status: number, answer?: object, headers = {}) =>
			response
				.writeHead(status, { "content-type": "application/json", ...headers })
				.end(answer === undefined ? undefined : JSON.stringify(answer));
		const user = tokens.get(token);
		if (user === undefined) {
			const challenge = 'Bearer error="invalid_token", error_description="Token is not authorized"';
			return say(401, { message: "Bad credentials" }, path === "/mcp/" ? { "www-authenticate": challenge } : {});
		}
		if (path === "/user") {
			const ends = user.expires === undefined ? {} : { "github-authentication-token-expiration": user.expires };
			return now.userStatus === 200 ? say(200, { login: user.login }, ends) : say(now.userStatus, {});
		}
		if (path !== "/mcp/") return say(404, {});
		if (request.method !== "POST" || message === undefined) return say(405);
		if (message.id === undefined) return say(202);
		const result = resultOf(message, user.login);
		return result === undefined
			? say(200, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } })
			: say(200, { jsonrpc: "2.0", id: message.id, result });
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	process.env.GITHUB_MCP_STAND_IN = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return {
		tokens,
		asked,
		now,
		close: () => {
			delete process.env.GITHUB_MCP_STAND_IN;
			server.closeAllConnections();
			return new Promise<void>((resolve) => void server.close(() => resolve()));
		},
	};
}

function resultOf({ method, params }: Message, login: string): object | undefined {
	switch (method) {
		case "initialize":
			return {
				protocolVersion: "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "github-mcp-server", version: "stand-in" },
			};
		case "tools/list":
			return {
				tools: [{ name: "get_me", description: "Who you are", inputSchema: { type: "object", properties: {} } }],
			};
		case "tools/call":
			return { content: [{ type: "text", text: `${params?.name}: ${login}` }] };
		case "ping":
			return {};
		default:
			return undefined;
	}
}

/** The account's thing, once it and the vault its token goes to are made. */
export const accountThing = (server: TestServer): Promise<AccountId> =>
	server.host.root(async (root) => {
		const made = async (kind: typeof AccountKind.name) =>
			until((await root.get(OneThing, { kind })).thing, (id) => id !== "", within(kind, root));
		await made(FileVaultKind.name);
		return (await made(AccountKind.name)) as AccountId;
	}, BACKGROUND_CONTEXT);

/** Runs `use` with the account as `person` holds it. */
export async function withAccount<T>(
	server: TestServer,
	person: PersonId,
	use: (account: Reference<typeof AccountKind.contract>, ctx: Ctx) => Promise<T>,
): Promise<T> {
	const workspace = await piOf(server);
	const thing = await accountThing(server);
	const principal = { kind: "person", person, name: "Someone" } as const;
	return server.host.root(
		async (root) => use(await root.get(AccountKind.contract, { workspace, thing }), root),
		BACKGROUND_CONTEXT,
		{ principal },
	);
}

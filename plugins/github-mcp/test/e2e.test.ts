// The GitHub sign-in on a real Pi Roam server, with a stand-in for GitHub: a token makes the MCP server and connects it,
// survives a restart, is replaced and forgotten, and is never told; an admin's move of the server stays.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	type PersonId,
	type Reference,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { type McpServerId, McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { person, refused, type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { makeChat, ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { githubPlugin } from "../plugin.ts";
import { EXPIRES, OTHER, standInGitHub, TOKEN, withAccount } from "./stand-in-github.ts";

const ctx = BACKGROUND_CONTEXT;
const BY = { kind: "plugin", plugin: githubPlugin.name } as const;

let server: TestServer;
let github: Awaited<ReturnType<typeof standInGitHub>>;
let owner: PersonId;
/** The chat whose agents use GitHub. */
let chat: SessionId;

before(async () => {
	github = await standInGitHub();
	server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "github-mcp") }, ctx);
	owner = await ownerOf(server);
	chat = await makeChat(server, "Kestrel", null as never, []);
});
after(async () => {
	await server?.close(ctx);
	await github.close();
});

const signIn = (token: string) => withAccount(server, owner, (account, own) => account.signIn!({ token }, own));
const signOut = () => withAccount(server, owner, (account, own) => account.signOut!({}, own));
const account = () => withAccount(server, owner, async (held) => held.account!.value);

/** The MCP servers this plugin made, with where they live. */
async function made() {
	const store = await thingsStore(server.host, ctx);
	const rows = await store.madeBy(BY, McpServerKind.name, ctx);
	return Promise.all(
		rows.map(async ({ thing }) => {
			const place = await store.placeOf(thing, ctx);
			assert.ok(place !== undefined);
			return { ...place, thing: thing as McpServerId };
		}),
	);
}

/** The plugin's one MCP server. */
async function theServer() {
	const [mcp, ...more] = await made();
	assert.ok(mcp !== undefined && more.length === 0, "one MCP server");
	return mcp;
}

/** Runs `use` with the plugin's MCP server as the owner holds it. */
async function withMcp<T>(use: (mcp: Reference<typeof McpServerKind.contract>, ctx: Ctx) => Promise<T>): Promise<T> {
	const { thing, workspace } = await theServer();
	const principal = { kind: "person", person: owner, name: "Owner" } as const;
	return server.host.root(
		async (root) => use(await root.get(McpServerKind.contract, { workspace, thing }), root),
		ctx,
		{
			principal,
		},
	);
}

/** Whom GitHub's own tool says the chat's agents are, once their MCP server is connected. */
async function whoAmI() {
	const { thing } = await theServer();
	const principal = { kind: "worker", session: chat } as const;
	return server.host.root(
		async (root) => {
			const mcp = await root.get(McpServerKind.contract, { workspace: chat as never, thing });
			await until(mcp.status!, ({ kind }) => kind === "connected", within("the agents' MCP server", root));
			return mcp.call!({ tool: "get_me", arguments: {} }, root);
		},
		ctx,
		{ principal },
	);
}
const says = (login: string) => ({ content: [{ type: "text", text: `get_me: ${login}` }] });

test("e2e: before a token there is no MCP server, and a token GitHub doesn't take changes nothing", async () => {
	assert.equal(await account(), null);
	assert.deepEqual(await made(), []);
	await withAccount(server, owner, async (held, own) => {
		await refused(held.signIn!({ token: "github_pat_nobody" }, own), "invalid", "refusedToken");
		await refused(held.signIn!({ token: "two words" }, own), "invalid", "badToken");
		await refused(held.signIn!({ token: "tökén" }, own), "invalid", "badToken");
		github.now.userStatus = 503;
		await refused(held.signIn!({ token: TOKEN }, own), "invalid", "githubFailed");
		github.now.userStatus = 200;
	});
	assert.equal(await account(), null);
	assert.deepEqual(await made(), []);
	assert.equal(github.asked.filter(({ path }) => path === "/mcp/").length, 0);
});

test("e2e: a token signs agents in to GitHub's MCP server, and still does after a restart", async () => {
	await signIn(` ${TOKEN}\n`);
	assert.deepEqual(await account(), { login: "octocat", expiresAt: Date.parse(EXPIRES) });
	const mcp = await theServer();
	assert.deepEqual([mcp.name, mcp.workspace], ["github", await piOf(server)]);
	assert.deepEqual(await whoAmI(), says("octocat"));

	server = await server.restart(ctx);
	assert.deepEqual(await whoAmI(), says("octocat"));
	assert.equal((await theServer()).thing, mcp.thing);
});

test("e2e: another token takes over a connection in use, and a refused one leaves the sign-in as it was", async () => {
	await withMcp(async (mcp, own) => {
		await until(mcp.status!, ({ kind }) => kind === "connected", within("the MCP server", own));
		github.asked.length = 0;
		await signIn(OTHER);
		await until(mcp.status!, ({ kind }) => kind !== "connected", within("the old connection's end", own));
		await until(mcp.status!, ({ kind }) => kind === "connected", within("the new connection", own));
		assert.ok(github.asked.some(({ method, token }) => method === "tools/list" && token === OTHER));
	});
	assert.deepEqual(await account(), { login: "hubot", expiresAt: null });
	assert.deepEqual(await whoAmI(), says("hubot"));
	await withAccount(server, owner, (held, own) =>
		refused(held.signIn!({ token: "github_pat_nobody" }, own), "invalid", "refusedToken"),
	);
	assert.deepEqual(await whoAmI(), says("hubot"));
});

test("e2e: signed out, the MCP server stays where an admin moved it and says why; a new token uses it there", async () => {
	const store = await thingsStore(server.host, ctx);
	const { thing, workspace } = await theServer();
	await store.move({ thing, from: workspace, workspace: chat as never }, ctx);
	await withMcp(async (mcp, own) => {
		await until(mcp.status!, ({ kind }) => kind === "connected", within("the MCP server", own));
		await signOut();
		const status = await until(mcp.status!, ({ kind }) => kind === "signIn", within("the sign-out", own));
		assert.ok(status.kind === "signIn" && status.problem.message.key === "sourceSignedOut", JSON.stringify(status));
		assert.equal(await account(), null);
		github.asked.length = 0;
		await signIn(TOKEN);
		await until(mcp.status!, ({ kind }) => kind === "connected", within("the MCP server again", own));
		assert.ok(github.asked.every(({ token }) => token === TOKEN));
	});
	const now = await theServer();
	assert.deepEqual([now.thing, now.workspace], [thing, chat]);
	assert.deepEqual(await whoAmI(), says("octocat"));
});

test("e2e: a token GitHub ends asks for another", async () => {
	const ended = github.tokens.get(TOKEN)!;
	github.tokens.delete(TOKEN);
	await withMcp(async (mcp, own) => {
		await mcp.reconnect!(own);
		const status = await until(mcp.status!, ({ kind }) => kind === "signIn", within("the refusal", own));
		assert.ok(status.kind === "signIn" && status.problem.message.key === "sourceSignedOut");
	});
	github.tokens.set(TOKEN, ended);
});

test("e2e: the MCP server deleted, the token is forgotten; the next one makes the server again", async () => {
	const store = await thingsStore(server.host, ctx);
	const { thing, workspace } = await theServer();
	await store.remove({ thing, workspace }, ctx);
	await withAccount(server, owner, (held, own) =>
		until(held.account!, (now) => now === null, within("the sign-out", own)),
	);
	await signIn(TOKEN);
	assert.deepEqual(await whoAmI(), says("octocat"));
	assert.equal((await theServer()).workspace, await piOf(server));
});

test("e2e: others see whose account it is, but not the token, and can't change it", async () => {
	const bea = await person(server, { name: "Bea", in: [await piOf(server)], role: "editor" }, ctx);
	await withAccount(server, bea.person, async (held, own) => {
		await until(held.account!, (now) => now?.login === "octocat", within("the account", own));
		assert.deepEqual([held.signIn, held.signOut], [undefined, undefined]);
		assert.ok(!JSON.stringify(held.account!.value).includes(TOKEN));
	});
	assert.deepEqual(server.errors, []);
	// Nor is it anywhere on disk but sealed, whichever was given.
	const files = await readdir(server.dataDir, { recursive: true, withFileTypes: true });
	let read = 0;
	for (const file of files.filter((each) => each.isFile())) {
		const bytes = await readFile(join(file.parentPath, file.name));
		read += bytes.length;
		for (const token of [TOKEN, OTHER]) assert.ok(!bytes.includes(token), `${file.name} holds a token`);
	}
	assert.ok(read > 0);
});

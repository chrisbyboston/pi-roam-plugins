// GitHub accounts on a real Pi Roam server, with a stand-in for GitHub. Two projects and Global each have an account:
// every chat's agents act as the nearest one's, through an MCP server of its own, also after a restart. A token is
// replaced, forgotten and refused, never touches another account, and is never told.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, afterEach, before, type TestContext, test } from "node:test";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	type PersonId,
	type Reference,
	type SessionId,
	sessionOf,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type McpServerId, McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { makeWorkspace, ThingBlocks, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { person, refused, type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import type { AccountId } from "../contract.ts";
import { githubPlugin } from "../plugin.ts";
import { SignIns } from "../sign-ins.ts";
import { addAccount, EXPIRES, OTHER, standInGitHub, THIRD, TOKEN, withAccount } from "./stand-in-github.ts";

const ctx = BACKGROUND_CONTEXT;
const BY = { kind: "plugin", plugin: githubPlugin.name } as const;

/** A place with a GitHub account, and a chat in it. */
type Placed = { readonly workspace: WorkspaceId; readonly thing: AccountId; readonly chat: SessionId };

let server: TestServer;
let github: Awaited<ReturnType<typeof standInGitHub>>;
let owner: PersonId;

before(async () => {
	github = await standInGitHub();
	server = await testServer({ plugins: plugins("github-mcp") }, ctx);
	owner = await ownerOf(server);
});
afterEach(() => {
	github.now.userStatus = 200;
	github.asked.length = 0;
	github.tokens.clear();
	github.tokens.set(TOKEN, { login: "octocat", expires: EXPIRES });
	github.tokens.set(OTHER, { login: "hubot", expires: undefined });
	github.tokens.set(THIRD, { login: "monalisa", expires: undefined });
});
after(async () => {
	await server?.close(ctx);
	await github?.close();
});

const by = () => ({ kind: "person", person: owner }) as const;

const makeProject = async (name: string): Promise<WorkspaceId> => {
	const workspace = await piOf(server);
	return server.host.root(async (root) => {
		const input = { folder: server.home };
		const things = await root.get(Things, {});
		return (await makeWorkspace(things, Project, { workspace, name, input, by: by() }, root)).workspace;
	}, ctx);
};

const place = async (workspace: WorkspaceId): Promise<Placed> => {
	const thing = await addAccount(server, owner, workspace);
	const chat = await server.host.root(async (root) => {
		const input = { shared: true, model: null as never, location: null, nameFromFirstMessage: false };
		const things = await root.get(Things, {});
		const made = await makeWorkspace(things, SessionWorkspace, { workspace, name: "Chat", input, by: by() }, root);
		return sessionOf(made.workspace);
	}, ctx);
	return { workspace, thing, chat };
};

/** Creates a fresh project with a GitHub account and chat, automatically removed after `t` finishes. */
async function freshProject(t: TestContext, name: string, token?: string): Promise<Placed> {
	const placed = await place(await makeProject(name));
	t.after(async () => {
		const store = await thingsStore(server.host, ctx);
		await store.removeWorkspace({ workspace: placed.workspace }, ctx).catch(() => undefined);
		await server.host.root(async (root) => {
			const { accounts } = await root.get(SignIns, {});
			await until(accounts, (now) => now[placed.thing] === undefined, within(`${name}'s cleanup`, root));
		}, ctx);
	});
	if (token !== undefined) await signIn(placed, token);
	return placed;
}

const signIn = (at: Placed, token: string) =>
	withAccount(server, owner, at, (account, own) => account.signIn!({ token }, own));
const signOut = (at: Placed) => withAccount(server, owner, at, (account, own) => account.signOut!({}, own));
const loginOf = (at: Placed) => withAccount(server, owner, at, async (held) => held.account!.value?.login);

/** The MCP servers this plugin made, with where they live. */
async function made() {
	const store = await thingsStore(server.host, ctx);
	const rows = await store.madeBy(BY, McpServerKind.name, ctx);
	return Promise.all(
		rows.map(async ({ thing }) => {
			const home = await store.placeOf(thing, ctx);
			assert.ok(home !== undefined);
			return { name: home.name, workspace: home.workspace, thing: thing as McpServerId };
		}),
	);
}

/** The one MCP server living in `workspace`. */
async function serverIn(workspace: WorkspaceId) {
	const [mcp, ...more] = (await made()).filter((each) => each.workspace === workspace);
	assert.ok(mcp !== undefined && more.length === 0, "one MCP server there");
	return mcp;
}

/** Runs `use` with the MCP server living in `workspace` as the owner holds it. */
async function withMcp<T>(
	workspace: WorkspaceId,
	use: (mcp: Reference<typeof McpServerKind.contract>, ctx: Ctx) => Promise<T>,
): Promise<T> {
	const { thing } = await serverIn(workspace);
	const principal = { kind: "person", person: owner, name: "Owner" } as const;
	return server.host.root(
		async (root) => use(await root.get(McpServerKind.contract, { workspace, thing }), root),
		ctx,
		{ principal },
	);
}

/** Whom GitHub's own tool says `chat`'s agents are, through the MCP server living in `workspace`. */
async function whoAmI({ chat, workspace }: Pick<Placed, "chat" | "workspace">) {
	const { thing } = await serverIn(workspace);
	const principal = { kind: "worker", session: chat } as const;
	const said = (await server.host.root(
		async (root) => {
			const mcp = await root.get(McpServerKind.contract, { workspace: chat as never, thing });
			await until(mcp.status!, ({ kind }) => kind === "connected", within("the agents' MCP server", root));
			return mcp.call!({ tool: "get_me", arguments: {} }, root);
		},
		ctx,
		{ principal },
	)) as { content: [{ text: string }] };
	return said.content[0].text;
}

test("e2e: an account alone makes no MCP server, and a token GitHub doesn't take changes nothing", async (t) => {
	const kestrel = await freshProject(t, "Kestrel");
	await withAccount(server, owner, kestrel, async (held, own) => {
		await refused(held.signIn!({ token: "github_pat_nobody" }, own), "invalid", "refusedToken");
		await refused(held.signIn!({ token: "two words" }, own), "invalid", "badToken");
		await refused(held.signIn!({ token: "tökén" }, own), "invalid", "badToken");
		github.now.userStatus = 503;
		await refused(held.signIn!({ token: TOKEN }, own), "invalid", "githubFailed");
		github.now.userStatus = 200;
		assert.equal(held.account!.value, null);
	});
	assert.deepEqual(await made(), []);
	assert.equal(github.asked.filter(({ path }) => path === "/mcp/").length, 0);
});

test("e2e: each project's agents act as its own account, and can't reach the other's, also after a restart", async (t) => {
	const kestrel = await freshProject(t, "Kestrel");
	const marlowe = await freshProject(t, "Marlowe");
	await signIn(kestrel, ` ${TOKEN}\n`);
	await signIn(marlowe, OTHER);
	await withAccount(server, owner, kestrel, async (held) =>
		assert.deepEqual(held.account!.value, { login: "octocat", expiresAt: Date.parse(EXPIRES) }),
	);
	await withAccount(server, owner, marlowe, async (held) =>
		assert.deepEqual(held.account!.value, { login: "hubot", expiresAt: null }),
	);
	const servers = await made();
	assert.deepEqual(
		servers.map(({ name }) => name),
		["github", "github"],
	);
	const both = async () => {
		assert.equal(await whoAmI(kestrel), "get_me: octocat");
		assert.equal(await whoAmI(marlowe), "get_me: hubot");
		await assert.rejects(whoAmI({ chat: kestrel.chat, workspace: marlowe.workspace }));
		await assert.rejects(whoAmI({ chat: marlowe.chat, workspace: kestrel.workspace }));
	};
	await both();
	server = await server.restart(ctx);
	await both();
	assert.deepEqual(await made(), servers);
});

test("e2e: an account at Global serves every project beside the project's own", async (t) => {
	const kestrel = await freshProject(t, "Kestrel", TOKEN);
	const marlowe = await freshProject(t, "Marlowe", OTHER);
	const pi = await piOf(server);
	const thing = await addAccount(server, owner, pi);
	const global = { workspace: pi, thing, chat: kestrel.chat };
	t.after(async () => {
		const store = await thingsStore(server.host, ctx);
		await store.remove({ thing, workspace: pi }, ctx).catch(() => undefined);
		await server.host.root(async (root) => {
			const { accounts } = await root.get(SignIns, {});
			await until(accounts, (now) => now[thing] === undefined, within("global account cleanup", root));
		}, ctx);
	});
	await signIn(global, THIRD);
	assert.equal(await whoAmI(global), "get_me: monalisa");
	assert.equal(await whoAmI(kestrel), "get_me: octocat");
	const store = await thingsStore(server.host, ctx);
	// Hidden in a project, it is that project's no more.
	const item = { kind: "thing", thing: (await serverIn(pi)).thing } as const;
	await store.setSwitch({ workspace: kestrel.workspace, item, shown: false }, ctx);
	await assert.rejects(whoAmI(global));
	assert.equal(await whoAmI({ ...global, chat: marlowe.chat }), "get_me: monalisa");
	await store.remove({ thing, workspace: pi }, ctx);
	await server.host.root(async (root) => {
		const { judged } = await root.get(ThingBlocks, { thing: item.thing, kind: McpServerKind.name });
		await until(judged, ({ block }) => block?.reason === "gone", within("the MCP server's end", root));
	}, ctx);
	assert.equal(await whoAmI(kestrel), "get_me: octocat");
	assert.equal(await whoAmI(marlowe), "get_me: hubot");
});

test("e2e: another token takes over a connection in use; a refused one, and other accounts, change nothing", async (t) => {
	const kestrel = await freshProject(t, "Kestrel", TOKEN);
	const marlowe = await freshProject(t, "Marlowe", OTHER);
	await withMcp(marlowe.workspace, (other, theirs) =>
		withMcp(kestrel.workspace, async (mcp, own) => {
			await until(other.status!, ({ kind }) => kind === "connected", within("the other MCP server", theirs));
			await until(mcp.status!, ({ kind }) => kind === "connected", within("the MCP server", own));
			github.asked.length = 0;
			await signIn(kestrel, THIRD);
			await until(mcp.status!, ({ kind }) => kind !== "connected", within("the old connection's end", own));
			await until(mcp.status!, ({ kind }) => kind === "connected", within("the new connection", own));
			assert.ok(github.asked.some(({ method, token }) => method === "tools/list" && token === THIRD));
			const again = github.asked.some(({ method, token }) => method === "initialize" && token === OTHER);
			assert.ok(!again, "the other connection goes on");
		}),
	);
	await withAccount(server, owner, kestrel, (held, own) =>
		refused(held.signIn!({ token: "github_pat_nobody" }, own), "invalid", "refusedToken"),
	);
	assert.equal(await whoAmI(kestrel), "get_me: monalisa");
	assert.equal(await whoAmI(marlowe), "get_me: hubot");
});

test("e2e: signed out, the MCP server stays and says why, the other project's works on; a new token uses it", async (t) => {
	const kestrel = await freshProject(t, "Kestrel", TOKEN);
	const marlowe = await freshProject(t, "Marlowe", OTHER);
	const { thing } = await serverIn(kestrel.workspace);
	await withMcp(kestrel.workspace, async (mcp, own) => {
		await until(mcp.status!, ({ kind }) => kind === "connected", within("the MCP server", own));
		await signOut(kestrel);
		const status = await until(mcp.status!, ({ kind }) => kind === "signIn", within("the sign-out", own));
		assert.ok(status.kind === "signIn" && status.problem.message.key === "sourceSignedOut", JSON.stringify(status));
		assert.equal(await loginOf(kestrel), undefined);
		assert.equal(await whoAmI(marlowe), "get_me: hubot");
		await signIn(kestrel, TOKEN);
		await until(mcp.status!, ({ kind }) => kind === "connected", within("the MCP server again", own));
	});
	assert.equal((await serverIn(kestrel.workspace)).thing, thing);
	assert.equal(await whoAmI(kestrel), "get_me: octocat");
});

test("e2e: a token GitHub ends asks for another", async (t) => {
	const kestrel = await freshProject(t, "Kestrel", TOKEN);
	github.tokens.delete(TOKEN);
	await withMcp(kestrel.workspace, async (mcp, own) => {
		await mcp.reconnect!(own);
		const status = await until(mcp.status!, ({ kind }) => kind === "signIn", within("the refusal", own));
		assert.ok(status.kind === "signIn" && status.problem.message.key === "sourceSignedOut");
	});
});

test("e2e: the MCP server deleted, its account alone signs out; the next token makes the server again", async (t) => {
	const kestrel = await freshProject(t, "Kestrel", TOKEN);
	const marlowe = await freshProject(t, "Marlowe", OTHER);
	const store = await thingsStore(server.host, ctx);
	const { thing, workspace } = await serverIn(kestrel.workspace);
	await store.remove({ thing, workspace }, ctx);
	await withAccount(server, owner, kestrel, (held, own) =>
		until(held.account!, (now) => now === null, within("the sign-out", own)),
	);
	assert.equal(await whoAmI(marlowe), "get_me: hubot");
	await signIn(kestrel, TOKEN);
	assert.equal(await whoAmI(kestrel), "get_me: octocat");
});

test("e2e: others in a project see whose account it is, but not the token, and can't change it", async (t) => {
	const kestrel = await freshProject(t, "Kestrel", TOKEN);
	const marlowe = await freshProject(t, "Marlowe", OTHER);
	const bea = await person(server, { name: "Bea", in: [kestrel.workspace], role: "editor" }, ctx);
	await withAccount(server, bea.person, kestrel, async (held, own) => {
		await until(held.account!, (now) => now?.login === "octocat", within("the account", own));
		assert.deepEqual([held.signIn, held.signOut], [undefined, undefined]);
	});
	await assert.rejects(withAccount(server, bea.person, marlowe, async (held) => held.account!.value));
});

test("e2e: a project deleted takes its account and MCP server; no token was ever on disk but sealed", async (t) => {
	const kestrel = await freshProject(t, "Kestrel", TOKEN);
	const marlowe = await freshProject(t, "Marlowe", OTHER);
	const store = await thingsStore(server.host, ctx);
	await store.removeWorkspace({ workspace: marlowe.workspace }, ctx);
	await server.host.root(async (root) => {
		const { accounts } = await root.get(SignIns, {});
		const left = await until(accounts, (now) => now[marlowe.thing] === undefined, within("the account's end", root));
		assert.deepEqual(Object.keys(left), [kestrel.thing]);
	}, ctx);
	assert.equal(await whoAmI(kestrel), "get_me: octocat");
	assert.deepEqual(
		(await made()).map(({ workspace }) => workspace),
		[kestrel.workspace],
	);
	assert.deepEqual(server.errors, []);
	const files = await readdir(server.dataDir, { recursive: true, withFileTypes: true });
	let read = 0;
	for (const file of files.filter((each) => each.isFile())) {
		const bytes = await readFile(join(file.parentPath, file.name));
		read += bytes.length;
		for (const token of [TOKEN, OTHER, THIRD]) assert.ok(!bytes.includes(token), `${file.name} holds a token`);
	}
	assert.ok(read > 0);
});

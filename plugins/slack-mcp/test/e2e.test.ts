// Slack accounts on a real Pi Roam server with a stand-in Slack. Two organizations' projects each sign in through
// their own Slack app: every chat's agents act as their project's account only, also after a restart, and signing one
// out touches no other. Tokens renew by themselves, a sign-in cancelled or deleted midway leaves nothing behind, one
// Pi forgets ends at Slack too, and no secret is ever told or on disk in plain text.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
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
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { OAUTH_CALLBACK_PATH } from "@earendil-works/pi-roam/v1/server/auth";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { type AccountId, AccountKind } from "../contract.ts";
import { slackPlugin } from "../plugin.ts";
import { SignIns } from "../sign-ins.ts";
import { addAccount, DOTTEREL, KESTREL, type Member, standInSlack, TOKENS, withAccount } from "./stand-in-slack.ts";

const ctx = BACKGROUND_CONTEXT;
const BY = { kind: "plugin", plugin: slackPlugin.name } as const;

/** A project with a Slack account, and a chat in it. */
type Placed = { readonly workspace: WorkspaceId; readonly thing: AccountId; readonly chat: SessionId };

let server: TestServer;
let slack: Awaited<ReturnType<typeof standInSlack>>;
let owner: PersonId;
let dotterel: Placed;
let kestrel: Placed;

before(async () => {
	slack = await standInSlack();
	server = await testServer({ plugins: plugins("slack-mcp") }, ctx);
	owner = await ownerOf(server);
	dotterel = await place("Dotterel");
	kestrel = await place("Kestrel");
});
afterEach(() => {
	slack.now.rotateMs = null;
	slack.now.fail.clear();
	slack.now.wait.clear();
});
after(async () => {
	await server?.close(ctx);
	await slack.close();
});

const by = () => ({ kind: "person", person: owner }) as const;

const place = async (name: string): Promise<Placed> => {
	const pi = await piOf(server);
	const workspace = await server.host.root(async (root) => {
		const input = { folder: server.home };
		const things = await root.get(Things, {});
		return (await makeWorkspace(things, Project, { workspace: pi, name, input, by: by() }, root)).workspace;
	}, ctx);
	const thing = await addAccount(server, owner, workspace);
	const chat = await server.host.root(async (root) => {
		const input = { shared: true, model: null as never, location: null, nameFromFirstMessage: false };
		const things = await root.get(Things, {});
		const made = await makeWorkspace(things, SessionWorkspace, { workspace, name: "Chat", input, by: by() }, root);
		return sessionOf(made.workspace);
	}, ctx);
	return { workspace, thing, chat };
};

/** Saves `member`'s Slack app at `at` and starts a sign-in; answers the address its browser tab opens. */
const start = (at: Placed, member: Member): Promise<string> =>
	withAccount(server, owner, at, async (account, own) => {
		await account.setApp!({ clientId: member.clientId, secret: member.secret }, own);
		return (await account.signIn!({ origin: `http://127.0.0.1:${server.port}` }, own)).url;
	});

/** Approves on Slack's page, which returns to Pi. */
const approve = async (url: string) => assert.equal((await fetch(url)).status, 200);

const ends = (at: Placed, kind: "signedIn" | "signedOut") =>
	withAccount(server, owner, at, async (account, own) => {
		await until(account.connection!, (now) => now.kind === kind, within(kind, own));
	});

const signIn = async (at: Placed, member: Member) => {
	await approve(await start(at, member));
	await ends(at, "signedIn");
};
const signOut = (at: Placed) => withAccount(server, owner, at, (account, own) => account.signOut!({}, own));
const problemOf = (at: Placed) => withAccount(server, owner, at, async (account) => account.problem!.value);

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

const serversIn = async (workspace: WorkspaceId) => (await made()).filter((each) => each.workspace === workspace);

/** The one MCP server living in `workspace`. */
async function serverIn(workspace: WorkspaceId) {
	const [mcp, ...more] = await serversIn(workspace);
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

/** Whom Slack's own tool says `chat`'s agents are, through the MCP server living in `workspace`. */
async function whoAmI({ chat, workspace }: Pick<Placed, "chat" | "workspace">) {
	const { thing } = await serverIn(workspace);
	const principal = { kind: "worker", session: chat } as const;
	const said = (await server.host.root(
		async (root) => {
			const mcp = await root.get(McpServerKind.contract, { workspace: chat as never, thing });
			await until(mcp.status!, ({ kind }) => kind === "connected", within("the agents' MCP server", root));
			return mcp.call!({ tool: "whoami", arguments: {} }, root);
		},
		ctx,
		{ principal },
	)) as { content: [{ text: string }] };
	return said.content[0].text;
}

const tokenOf = (at: Placed) =>
	server.host.root(async (root) => (await root.get(SignIns, {})).token({ account: at.thing }, root), ctx);

test("e2e: an app and a sign-in make a connected MCP server, and the account says whose it is", async () => {
	await withAccount(server, owner, dotterel, async (account) => {
		assert.equal(account.connection!.value.kind, "needsApp");
		assert.equal(account.callback!.value, OAUTH_CALLBACK_PATH);
	});
	assert.deepEqual(await made(), []);
	await signIn(dotterel, DOTTEREL);
	await withAccount(server, owner, dotterel, async (account) => {
		const now = account.connection!.value;
		assert.ok(now.kind === "signedIn");
		const { user, team, scopeCount, hasRefresh, expiresAt } = now.account;
		assert.deepEqual(
			{ user, team, scopeCount, hasRefresh, expiresAt },
			{ user: "chris", team: "Dotterel", scopeCount: 5, hasRefresh: false, expiresAt: null },
		);
	});
	assert.equal((await serverIn(dotterel.workspace)).name, "slack");
	assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
});

test("e2e: two organizations' agents each act in their own Slack, and can't reach the other's, also after a restart", async () => {
	await signIn(kestrel, KESTREL);
	const both = async () => {
		slack.asked.length = 0;
		assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
		assert.equal(await whoAmI(kestrel), "whoami: chris.r@Kestrel");
		await assert.rejects(whoAmI({ chat: dotterel.chat, workspace: kestrel.workspace }));
		await assert.rejects(whoAmI({ chat: kestrel.chat, workspace: dotterel.workspace }));
		const calls = slack.asked.filter(({ method }) => method === "tools/call").map(({ token }) => token);
		assert.deepEqual(calls, [`${TOKENS[0]}${DOTTEREL.userId}`, `${TOKENS[0]}${KESTREL.userId}`]);
	};
	await both();
	const servers = await made();
	server = await server.restart(ctx);
	await both();
	assert.deepEqual(await made(), servers);
});

test("e2e: signing one organization out ends it at Slack, and the other's connection goes on untouched", async () => {
	await withMcp(kestrel.workspace, (other, theirs) =>
		withMcp(dotterel.workspace, async (mcp, own) => {
			await until(other.status!, ({ kind }) => kind === "connected", within("the other MCP server", theirs));
			await until(mcp.status!, ({ kind }) => kind === "connected", within("the MCP server", own));
			slack.asked.length = 0;
			await signOut(dotterel);
			const status = await until(mcp.status!, ({ kind }) => kind === "signIn", within("the sign-out", own));
			assert.ok(status.kind === "signIn" && status.problem.message.key === "sourceSignedOut");
			assert.deepEqual(slack.signedIn(), ["Kestrel"]);
			assert.ok(!slack.asked.some(({ token }) => token.endsWith(KESTREL.userId)), "the other wasn't reconnected");
			assert.equal(other.status!.value.kind, "connected");
		}),
	);
	assert.equal(await tokenOf(dotterel), null);
	assert.equal(await whoAmI(kestrel), "whoami: chris.r@Kestrel");
	// The app stays, so signing back in needs no secret again.
	await withAccount(server, owner, dotterel, async (account) => {
		assert.equal(account.connection!.value.kind, "signedOut");
		assert.equal(account.clientId!.value, DOTTEREL.clientId);
		assert.equal(account.hasSecret!.value, true);
	});
	await signIn(dotterel, DOTTEREL);
	assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
});

test("e2e: the token one person has through one app ends only with the last project using it", async () => {
	const second = await place("Dotterel too");
	await signIn(second, DOTTEREL);
	await signOut(second);
	assert.deepEqual(slack.signedIn().sort(), ["Dotterel", "Kestrel"]);
	assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
	await signOut(dotterel);
	assert.deepEqual(slack.signedIn(), ["Kestrel"]);
	await signIn(dotterel, DOTTEREL);
});

test("e2e: Slack failing to end a sign-in doesn't keep it here, and is said", async () => {
	slack.now.fail.set("revoke", 503);
	await signOut(dotterel);
	assert.equal(await tokenOf(dotterel), null);
	assert.match((await problemOf(dotterel)) ?? "", /didn't confirm/);
	slack.now.fail.clear();
	await signIn(dotterel, DOTTEREL);
	assert.equal(await problemOf(dotterel), null);
});

test("e2e: a token about to expire is renewed once for all who ask", async () => {
	slack.now.rotateMs = 1_000;
	await signOut(dotterel);
	const release = slack.hold("refresh");
	await signIn(dotterel, DOTTEREL);
	slack.now.rotateMs = 43_200_000;
	slack.asked.length = 0;
	const asking = Promise.all([tokenOf(dotterel), tokenOf(dotterel), tokenOf(dotterel)]);
	release();
	const [first, ...others] = await asking;
	assert.ok(first !== null && slack.access.has(first));
	assert.deepEqual(others, [first, first]);
	assert.ok(slack.asked.filter(({ method }) => method === "refresh_token").length <= 1);
	assert.equal(slack.refresh.size, 1);
	assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
});

test("e2e: a renewal that fails while the token runs out is tried again, without anyone signing in", async () => {
	await signOut(dotterel);
	const lasts = 10_000;
	slack.now.rotateMs = lasts;
	slack.now.fail.set("refresh", 503);
	const ended = Date.now() + lasts;
	await signIn(dotterel, DOTTEREL);
	await withMcp(dotterel.workspace, async (mcp, own) => {
		// Failing to renew it, the token it has still serves.
		await until(mcp.status!, ({ kind }) => kind === "connected", within("the MCP server", own));
		const release = slack.hold("refresh");
		slack.asked.length = 0;
		await mcp.reconnect!(own);
		await eventually(() => slack.asked.some(({ method }) => method === "refresh_token"), "the renewal");
		assert.ok(Date.now() < ended, "it began while the token worked");
		await sleep(ended + 500 - Date.now());
		slack.now.rotateMs = 43_200_000;
		release();
		const settled = within("the failure", own);
		const { kind } = await until(mcp.status!, (now) => now.kind === "failed" || now.kind === "signIn", settled);
		assert.equal(kind, "failed");
		slack.now.fail.clear();
		await until(mcp.status!, (now) => now.kind === "connected", within("the MCP server again", own));
	});
	assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
});

test("e2e: signing out ends a sign-in whose token had expired, by renewing it first", async () => {
	await signOut(dotterel);
	slack.now.rotateMs = 500;
	const release = slack.hold("refresh");
	await signIn(dotterel, DOTTEREL);
	await sleep(600);
	slack.now.rotateMs = 43_200_000;
	const out = signOut(dotterel);
	release();
	await out;
	assert.deepEqual(slack.signedIn(), ["Kestrel"]);
	assert.equal(await problemOf(dotterel), null);
});

test("e2e: a sign-in cancelled at any moment is kept whole or leaves nothing, and none follows the cancel", async () => {
	await signOut(dotterel);
	const at = await place("Cancels");
	const outcomes = new Set<string>();
	for (let delay = 0; delay <= 60; delay += 3) {
		const url = await start(at, DOTTEREL);
		const release = slack.hold("whoAmI");
		await approve(url);
		await sleep(5);
		release();
		await sleep(delay);
		await withAccount(server, owner, at, (account, own) => account.cancelSignIn!({}, own));
		const kind = await withAccount(server, owner, at, async (account) => account.connection!.value.kind);
		outcomes.add(kind);
		const servers = (await serversIn(at.workspace)).length;
		await sleep(40);
		const later = await withAccount(server, owner, at, async (account) => account.connection!.value.kind);
		assert.equal(later, kind, `${delay} ms: a sign-in followed the cancel`);
		assert.equal((await serversIn(at.workspace)).length, servers);
		assert.equal(servers, kind === "signedIn" ? 1 : 0, `${delay} ms: ${kind} with ${servers} servers`);
		assert.equal(slack.signedIn().includes("Dotterel"), kind === "signedIn", `${delay} ms: ${kind} at Slack`);
		// The next round starts without a server.
		const store = await thingsStore(server.host, ctx);
		for (const { thing, workspace } of await serversIn(at.workspace)) await store.remove({ thing, workspace }, ctx);
		await ends(at, "signedOut");
		await eventually(() => !slack.signedIn().includes("Dotterel"), "the sign-in's end at Slack");
	}
	assert.deepEqual([...outcomes].sort(), ["signedIn", "signedOut"], "both sides of the race ran");
});

test("e2e: an account deleted at any moment of a sign-in takes its MCP server and its sign-in at Slack along", async () => {
	const store = await thingsStore(server.host, ctx);
	await signOut(dotterel);
	const { workspace, chat } = await place("Deletes");
	for (let delay = 0; delay <= 60; delay += 6) {
		const at = { workspace, chat, thing: await addAccount(server, owner, workspace) };
		const url = await start(at, DOTTEREL);
		const release = slack.hold("whoAmI");
		await approve(url);
		await sleep(5);
		release();
		await sleep(delay);
		await store.remove({ thing: at.thing, workspace }, ctx);
		await server.host.root(async (root) => {
			const { accounts } = await root.get(SignIns, {});
			await until(accounts, (now) => now[at.thing] === undefined, within("the account's end", root));
		}, ctx);
		await eventually(async () => (await serversIn(workspace)).length === 0, `${delay} ms: its MCP server's end`);
		await eventually(() => !slack.signedIn().includes("Dotterel"), `${delay} ms: its end at Slack`);
		await sleep(30);
		assert.deepEqual(await serversIn(workspace), []);
	}
});

test("e2e: unreads, conversationInfo and markRead work per project and refuse cross-project access", async () => {
	await signIn(dotterel, DOTTEREL);
	const asWorker = <T>(
		at: Placed,
		target: Placed,
		use: (account: Reference<typeof AccountKind.contract>, ctx: Ctx) => Promise<T>,
	) =>
		server.host.root(
			async (root) =>
				use(await root.get(AccountKind.contract, { workspace: at.chat as never, thing: target.thing }), root),
			ctx,
			{ principal: { kind: "worker", session: at.chat } },
		);

	// Kestrel's agent cannot reach Dotterel's account through any read-state method.
	await assert.rejects(() => asWorker(kestrel, dotterel, (held, own) => held.unreads!({}, own)), {
		code: "forbidden",
	});
	await assert.rejects(
		() => asWorker(kestrel, dotterel, (held, own) => held.conversationInfo!({ channel: "C_DOT_GEN" }, own)),
		{ code: "forbidden" },
	);
	await assert.rejects(
		() => asWorker(kestrel, dotterel, (held, own) => held.markRead!({ channel: "C_DOT_GEN", ts: "999.000000" }, own)),
		{ code: "forbidden" },
	);

	// Each project's agent sees only its own organization's conversations and unread state.
	const dot = await asWorker(dotterel, dotterel, (held, own) => held.unreads!({}, own));
	assert.equal(dot.scanned, 3);
	assert.deepEqual(
		dot.unread.map((c) => c.id),
		["D_DOT_ALICE", "C_DOT_GEN"],
	);
	assert.equal(dot.unread[0]?.name, "Alice");
	assert.equal(dot.unread[0]?.unreadCount, 1);
	assert.deepEqual(
		dot.neverOpened.map((c) => c.id),
		["C_DOT_NEVER"],
	);

	const targeted = await asWorker(dotterel, dotterel, (held, own) => held.unreads!({ channels: ["C_DOT_GEN"] }, own));
	assert.equal(targeted.scanned, 1);
	assert.deepEqual(
		targeted.unread.map((c) => c.id),
		["C_DOT_GEN"],
	);
	assert.equal(targeted.unread[0]?.unreadMessages.length, 2);

	const kes = await asWorker(kestrel, kestrel, (held, own) => held.unreads!({}, own));
	assert.deepEqual(
		kes.unread.map((c) => c.id),
		["C_KES_GEN"],
	);

	const info = await asWorker(dotterel, dotterel, (held, own) =>
		held.conversationInfo!({ channel: "D_DOT_ALICE" }, own),
	);
	assert.equal(info.lastRead, "200.000000");
	assert.equal(info.unreadCountDisplay, 1);

	await asWorker(dotterel, dotterel, (held, own) => held.markRead!({ channel: "D_DOT_ALICE", ts: "201.000000" }, own));
	const afterMark = await asWorker(dotterel, dotterel, (held, own) =>
		held.conversationInfo!({ channel: "D_DOT_ALICE" }, own),
	);
	assert.equal(afterMark.lastRead, "201.000000");
	assert.equal(afterMark.unreadCountDisplay, 0);

	// Marking Dotterel read never touches Kestrel.
	const kesAfter = await asWorker(kestrel, kestrel, (held, own) =>
		held.conversationInfo!({ channel: "C_KES_GEN" }, own),
	);
	assert.equal(kesAfter.lastRead, "500.000000");
});

test("e2e: its MCP server deleted, an account alone signs out; signing in again makes the server again", async () => {
	await signIn(dotterel, DOTTEREL);
	const store = await thingsStore(server.host, ctx);
	const { thing, workspace } = await serverIn(dotterel.workspace);
	await store.remove({ thing, workspace }, ctx);
	await ends(dotterel, "signedOut");
	assert.equal(await whoAmI(kestrel), "whoami: chris.r@Kestrel");
	await signIn(dotterel, DOTTEREL);
	assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
});

test("e2e: a project deleted takes only its own Slack along; no secret was ever on disk but sealed", async () => {
	const store = await thingsStore(server.host, ctx);
	await store.removeWorkspace({ workspace: kestrel.workspace }, ctx);
	await eventually(() => !slack.signedIn().includes("Kestrel"), "Kestrel's end at Slack");
	assert.deepEqual(await serversIn(kestrel.workspace), []);
	assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
	assert.deepEqual(server.errors, []);
	const files = await readdir(server.dataDir, { recursive: true, withFileTypes: true });
	let read = 0;
	for (const file of files.filter((each) => each.isFile())) {
		const bytes = await readFile(join(file.parentPath, file.name));
		read += bytes.length;
		for (const secret of [DOTTEREL.secret, KESTREL.secret, ...TOKENS]) {
			assert.ok(!bytes.includes(secret), `${file.name} holds a secret`);
		}
	}
	assert.ok(read > 0);
});

/** Waits for `holds`, a fact of the stand-in or the store no watchable tells. */
async function eventually(holds: () => boolean | Promise<boolean>, what: string) {
	const end = Date.now() + 10_000;
	while (!(await holds())) {
		assert.ok(Date.now() < end, `waited for ${what}`);
		await sleep(10);
	}
}

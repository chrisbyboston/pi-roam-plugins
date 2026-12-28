// Slack accounts on a real Pi Roam server with a stand-in Slack. Every test creates its own isolated projects on a
// shared server so it passes alone and in any order. Concurrency correctness is proven by holding and releasing
// explicit interleaving points (`standInSlack.hold` and `slowVault`); timing sweeps live in `races.stress.test.ts`.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, afterEach, before, type TestContext, test } from "node:test";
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
import { makeWorkspace, ThingRecords, Things } from "@earendil-works/pi-roam/v1/server";
import { OAUTH_CALLBACK_PATH } from "@earendil-works/pi-roam/v1/server/auth";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { slowVault } from "../../../test-support/slow-vault.ts";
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

before(async () => {
	slack = await standInSlack();
	server = await testServer({ plugins: plugins("slack-mcp") }, ctx);
	owner = await ownerOf(server);
});
afterEach(() => {
	slack.reset();
});
after(async () => {
	await server?.close(ctx);
	await slack?.close();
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

/** Creates a fresh project with a Slack account and chat, automatically cleaned up when `t` ends. */
async function freshProject(t: TestContext, name: string, member?: Member): Promise<Placed> {
	const placed = await place(name);
	t.after(async () => {
		const store = await thingsStore(server.host, ctx);
		await store.removeWorkspace({ workspace: placed.workspace }, ctx).catch(() => undefined);
		await server.host.root(async (root) => {
			const { accounts } = await root.get(SignIns, {});
			await until(accounts, (now) => now[placed.thing] === undefined, within(`${name}'s cleanup`, root));
		}, ctx);
	});
	if (member !== undefined) await signIn(placed, member);
	return placed;
}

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

/** The vault secret records stored under `at.thing` (1 when signed out with an app secret, 2 when signed in). */
const vaultRecordsOf = (at: Placed) =>
	server.host.root(async (root) => {
		const records = (await root.get(ThingRecords, {})).records.ofThing;
		return (await records.page({ owner: "pi.secrets" as never, thing: at.thing }, 100, root)).items;
	}, ctx);

test("e2e: an app and a sign-in make a connected MCP server, and the account says whose it is", async (t) => {
	const dotterel = await freshProject(t, "Dotterel");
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

test("e2e: two organizations' agents each act in their own Slack, and can't reach the other's, also after a restart", async (t) => {
	const dotterel = await freshProject(t, "Dotterel", DOTTEREL);
	const kestrel = await freshProject(t, "Kestrel", KESTREL);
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

test("e2e: signing one organization out ends it at Slack, and the other's connection goes on untouched", async (t) => {
	const dotterel = await freshProject(t, "Dotterel", DOTTEREL);
	const kestrel = await freshProject(t, "Kestrel", KESTREL);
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

test("e2e: the token one person has through one app ends only with the last project using it", async (t) => {
	const dotterel = await freshProject(t, "Dotterel", DOTTEREL);
	const kestrel = await freshProject(t, "Kestrel", KESTREL);
	const second = await freshProject(t, "Dotterel too", DOTTEREL);
	await signOut(second);
	assert.deepEqual(slack.signedIn().sort(), ["Dotterel", "Kestrel"]);
	assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
	await signOut(dotterel);
	assert.deepEqual(slack.signedIn(), ["Kestrel"]);
	assert.equal(await whoAmI(kestrel), "whoami: chris.r@Kestrel");
});

test("e2e: Slack failing to end a sign-in doesn't keep it here, and is said", async (t) => {
	const dotterel = await freshProject(t, "Dotterel", DOTTEREL);
	slack.now.fail.set("revoke", 503);
	await signOut(dotterel);
	assert.equal(await tokenOf(dotterel), null);
	assert.match((await problemOf(dotterel)) ?? "", /didn't confirm/);
	slack.now.fail.clear();
	await signIn(dotterel, DOTTEREL);
	assert.equal(await problemOf(dotterel), null);
});

test("e2e: a token about to expire is renewed once for all who ask", async (t) => {
	const dotterel = await freshProject(t, "Dotterel");
	slack.now.rotateMs = 1_000;
	const hold = slack.hold("refresh");
	try {
		await signIn(dotterel, DOTTEREL);
		slack.now.rotateMs = 43_200_000;
		slack.asked.length = 0;
		const asking = Promise.all([tokenOf(dotterel), tokenOf(dotterel), tokenOf(dotterel)]);
		await hold.entered;
		hold.release();
		const [first, ...others] = await asking;
		assert.ok(first !== null && slack.access.has(first));
		assert.deepEqual(others, [first, first]);
		assert.equal(slack.asked.filter(({ method }) => method === "refresh_token").length, 1);
		assert.equal(slack.refresh.size, 1);
		assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
	} finally {
		hold.release();
	}
});

test("e2e: a renewal that fails while the token runs out is tried again, without anyone signing in", async (t) => {
	const dotterel = await freshProject(t, "Dotterel");
	const lasts = 10_000;
	slack.now.rotateMs = lasts;
	slack.now.fail.set("refresh", 503);
	const ended = Date.now() + lasts;
	await signIn(dotterel, DOTTEREL);
	await withMcp(dotterel.workspace, async (mcp, own) => {
		// Failing to renew it, the token it has still serves.
		await until(mcp.status!, ({ kind }) => kind === "connected", within("the MCP server", own));
		const hold = slack.hold("refresh");
		try {
			slack.asked.length = 0;
			await mcp.reconnect!(own);
			await hold.entered;
			assert.ok(Date.now() < ended, "it began while the token worked");
			// Wall-clock wait for the rotating token's real expiry (`SPENT_MS = 5s`, `lasts = 10s`).
			await sleep(Math.max(0, ended + 500 - Date.now()));
			slack.now.rotateMs = 43_200_000;
			hold.release();
		} finally {
			hold.release();
		}
		const { kind } = await until(
			mcp.status!,
			(now) => now.kind === "failed" || now.kind === "signIn",
			within("the failure", own),
		);
		assert.equal(kind, "failed");
		slack.now.fail.clear();
		await until(mcp.status!, (now) => now.kind === "connected", within("the MCP server again", own));
	});
	assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
});

test("e2e: signing out ends a sign-in whose token had expired, by renewing it first", async (t) => {
	const dotterel = await freshProject(t, "Dotterel");
	const kestrel = await freshProject(t, "Kestrel", KESTREL);
	slack.now.rotateMs = 500;
	const hold = slack.hold("refresh");
	try {
		await signIn(dotterel, DOTTEREL);
		// Wall-clock wait for the 500ms rotating token to expire before sign-out triggers renewal.
		await sleep(600);
		slack.now.rotateMs = 43_200_000;
		const out = signOut(dotterel);
		await hold.entered;
		hold.release();
		await out;
	} finally {
		hold.release();
	}
	assert.deepEqual(slack.signedIn(), ["Kestrel"]);
	assert.equal(await problemOf(dotterel), null);
	assert.equal(await whoAmI(kestrel), "whoami: chris.r@Kestrel");
});

test("e2e: cancelling a sign-in while held at exchange, whoAmI, or publish leaves no server and no Slack grant", async (t) => {
	const at = await freshProject(t, "Cancels");
	const cancel = () => withAccount(server, owner, at, (account, own) => account.cancelSignIn!({}, own));
	const kindOf = () => withAccount(server, owner, at, async (account) => account.connection!.value.kind);

	const waitAborted = () =>
		server.host.root(async (root) => {
			const { signingIn } = await root.get(SignIns, {});
			await until(signingIn, (now) => now[at.thing] === undefined, within("cancelSignIn to abort attempt", root));
		}, ctx);

	// 1. Held at `exchange` (before Slack returns a grant to Pi).
	{
		const hold = slack.hold("exchange");
		try {
			await approve(await start(at, DOTTEREL));
			await hold.entered;
			const cancelling = cancel();
			await waitAborted();
			hold.release();
			await cancelling;
		} finally {
			hold.release();
		}
		assert.equal(await kindOf(), "signedOut");
		assert.equal(await tokenOf(at), null);
		assert.deepEqual(await serversIn(at.workspace), []);
		assert.equal(
			slack.asked.some(({ path }) => path === "/api/auth.test"),
			false,
			"aborted exchange never proceeds to whoAmI",
		);
		slack.access.clear();
	}

	// 2. Held at `whoAmI` (after Slack issued a live grant).
	{
		const hold = slack.hold("whoAmI");
		try {
			await approve(await start(at, DOTTEREL));
			await hold.entered;
			assert.deepEqual(slack.signedIn(), ["Dotterel"], "Slack issued the grant before whoAmI");
			const cancelling = cancel();
			await waitAborted();
			hold.release();
			await cancelling;
		} finally {
			hold.release();
		}
		assert.equal(await kindOf(), "signedOut");
		assert.deepEqual(await serversIn(at.workspace), []);
		assert.deepEqual(slack.signedIn(), [], "cancelled sign-in revoked the grant at Slack");
	}

	// 3. Held inside `publish` at `secrets.put` (after `makeThing` already created the MCP server).
	{
		const holdWhoAmI = slack.hold("whoAmI");
		let vault: ReturnType<typeof slowVault> | undefined;
		try {
			await approve(await start(at, DOTTEREL));
			await holdWhoAmI.entered;
			vault = slowVault();
			holdWhoAmI.release();
			await vault.stored;
			assert.equal((await serversIn(at.workspace)).length, 1, "MCP server was made before vault write");
			const cancelling = cancel();
			await waitAborted();
			vault.answer();
			await cancelling;
		} finally {
			holdWhoAmI.release();
			vault?.restore();
		}
		assert.equal(await kindOf(), "signedOut");
		assert.deepEqual(await serversIn(at.workspace), [], "uncommitted MCP server was removed");
		assert.equal((await vaultRecordsOf(at)).length, 1, "uncommitted grant was dropped from vault (app secret only)");
		assert.deepEqual(slack.signedIn(), [], "cancelled sign-in revoked the grant at Slack");
	}
});

test("e2e: deleting an account while its sign-in is held at whoAmI or publish leaves no MCP server and no Slack grant", async (t) => {
	const store = await thingsStore(server.host, ctx);
	const base = await freshProject(t, "Deletes");

	const removeAndWait = async (thing: AccountId) => {
		await store.remove({ thing, workspace: base.workspace }, ctx);
		await server.host.root(async (root) => {
			const { accounts } = await root.get(SignIns, {});
			await until(accounts, (now) => now[thing] === undefined, within("the account's end", root));
		}, ctx);
	};

	const waitAborted = (thing: AccountId) =>
		server.host.root(async (root) => {
			const { signingIn } = await root.get(SignIns, {});
			await until(signingIn, (now) => now[thing] === undefined, within("remove to abort attempt", root));
		}, ctx);

	// 1. Deleted while held at `whoAmI`.
	{
		const at = { ...base, thing: await addAccount(server, owner, base.workspace) };
		const hold = slack.hold("whoAmI");
		try {
			await approve(await start(at, DOTTEREL));
			await hold.entered;
			const removing = removeAndWait(at.thing);
			await waitAborted(at.thing);
			hold.release();
			await removing;
		} finally {
			hold.release();
		}
		assert.deepEqual(await serversIn(base.workspace), []);
		await eventually(() => !slack.signedIn().includes("Dotterel"), "whoAmI-held delete ends grant at Slack");
	}

	// 2. Deleted while held inside `publish` at `secrets.put` (after `makeThing` created the MCP server).
	{
		const at = { ...base, thing: await addAccount(server, owner, base.workspace) };
		const holdWhoAmI = slack.hold("whoAmI");
		let vault: ReturnType<typeof slowVault> | undefined;
		let removeSettled = false;
		try {
			await approve(await start(at, DOTTEREL));
			await holdWhoAmI.entered;
			vault = slowVault();
			holdWhoAmI.release();
			await vault.stored;
			assert.equal((await serversIn(base.workspace)).length, 1, "MCP server existed mid-publish");
			const removing = removeAndWait(at.thing).finally(() => {
				removeSettled = true;
			});
			await waitAborted(at.thing);
			await sleep(25);
			assert.equal(removeSettled, false, "account removal must wait for in-flight publish");
			vault.answer();
			await removing;
		} finally {
			holdWhoAmI.release();
			vault?.restore();
		}
		assert.equal(removeSettled, true);
		assert.deepEqual(await serversIn(base.workspace), [], "MCP server removed with account");
		await eventually(() => !slack.signedIn().includes("Dotterel"), "publish-held delete ends grant at Slack");
	}
});

test("e2e: deleting the MCP server while a rotating token refresh is held signs out and revokes the renewed token", async (t) => {
	const dotterel = await freshProject(t, "Dotterel");
	slack.now.rotateMs = 1_000;
	const hold = slack.hold("refresh");
	try {
		await signIn(dotterel, DOTTEREL);
		slack.now.rotateMs = 43_200_000;
		const refreshing = tokenOf(dotterel);
		await hold.entered;
		const store = await thingsStore(server.host, ctx);
		const { thing, workspace } = await serverIn(dotterel.workspace);
		await store.remove({ thing, workspace }, ctx);
		await ends(dotterel, "signedOut");
		hold.release();
		assert.equal(await refreshing, null, "refresh after serverGone must not return a token");
	} finally {
		hold.release();
	}
	assert.equal(await tokenOf(dotterel), null);
	await eventually(() => !slack.signedIn().includes("Dotterel"), "renewed token revoked at Slack after serverGone");
});

test("e2e: deleting the MCP server while the first sign-in is held at publish signs out and revokes the grant", async (t) => {
	const at = await freshProject(t, "FirstDelete");
	const kindOf = () => withAccount(server, owner, at, async (account) => account.connection!.value.kind);
	const holdWhoAmI = slack.hold("whoAmI");
	let vault: ReturnType<typeof slowVault> | undefined;
	try {
		await approve(await start(at, DOTTEREL));
		await holdWhoAmI.entered;
		vault = slowVault();
		holdWhoAmI.release();
		await vault.stored;

		const store = await thingsStore(server.host, ctx);
		const { thing, workspace } = await serverIn(at.workspace);
		await store.remove({ thing, workspace }, ctx);
		vault.answer();
	} finally {
		holdWhoAmI.release();
		vault?.restore();
	}
	// Drain `inLine` via `cancelSignIn` (a no-op on an already-signed-in account) so `publish` has completely settled.
	await withAccount(server, owner, at, (account, own) => account.cancelSignIn!({}, own));
	assert.equal(await kindOf(), "signedOut", "account must not end signed in with a deleted MCP server");
	assert.equal(await tokenOf(at), null, "vault must hold no token");
	assert.equal((await vaultRecordsOf(at)).length, 1, "uncommitted grant was dropped from vault (app secret only)");
	assert.deepEqual(await serversIn(at.workspace), []);
	await eventually(() => !slack.signedIn().includes("Dotterel"), "uncommitted grant revoked at Slack");
});

test("e2e: serverGone during a concurrent token renewal revokes the renewed grant rather than the stale one", async (t) => {
	const dotterel = await freshProject(t, "GoneRefresh");
	// Due for renewal, and working for as long as this test may take.
	slack.now.rotateMs = 240_000;
	await signIn(dotterel, DOTTEREL);
	slack.now.rotateMs = 43_200_000;
	const [initialToken] = [...slack.access.keys()];
	assert.ok(initialToken !== undefined);
	const { thing: mcpThing } = await serverIn(dotterel.workspace);

	const vault = slowVault();
	let renewed: string | null = null;
	try {
		const refreshing = tokenOf(dotterel);
		await vault.stored;
		// A sign-in opened meanwhile: `serverGone` ends it in the step in which it reads the grant to cancel at Slack.
		await withAccount(server, owner, dotterel, (account, own) =>
			account.signIn!({ origin: `http://127.0.0.1:${server.port}` }, own),
		);
		const gone = server.host.root(
			async (root) => (await root.get(SignIns, {})).serverGone({ account: dotterel.thing, server: mcpThing }, root),
			ctx,
		);
		await server.host.root(async (root) => {
			const { signingIn } = await root.get(SignIns, {});
			await until(signingIn, (now) => now[dotterel.thing] === undefined, within("the old grant read", root));
		}, ctx);
		vault.answer();
		[renewed] = await Promise.all([refreshing, gone]);
	} finally {
		vault.restore();
	}
	assert.equal(await tokenOf(dotterel), null, "account signed out by serverGone");
	assert.ok(renewed !== null && renewed !== initialToken, "freshToken committed a renewed grant before serverGone");
	assert.equal(slack.access.has(renewed), false, "renewed grant must be revoked at Slack, not left live");
	assert.equal(slack.access.has(initialToken), false, "the token it replaced, which Slack lets work on, too");
});

test("e2e: unreads, conversationInfo and markRead work per project and refuse cross-project access", async (t) => {
	const dotterel = await freshProject(t, "Dotterel", DOTTEREL);
	const kestrel = await freshProject(t, "Kestrel", KESTREL);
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

test("e2e: its MCP server deleted, an account alone signs out; signing in again makes the server again", async (t) => {
	const dotterel = await freshProject(t, "Dotterel", DOTTEREL);
	const kestrel = await freshProject(t, "Kestrel", KESTREL);
	const store = await thingsStore(server.host, ctx);
	const { thing, workspace } = await serverIn(dotterel.workspace);
	await store.remove({ thing, workspace }, ctx);
	await ends(dotterel, "signedOut");
	assert.equal(await whoAmI(kestrel), "whoami: chris.r@Kestrel");
	await signIn(dotterel, DOTTEREL);
	assert.equal(await whoAmI(dotterel), "whoami: chris@Dotterel");
});

test("e2e: a project deleted takes only its own Slack along; no secret was ever on disk but sealed", async (t) => {
	const dotterel = await freshProject(t, "Dotterel", DOTTEREL);
	const kestrel = await freshProject(t, "Kestrel", KESTREL);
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

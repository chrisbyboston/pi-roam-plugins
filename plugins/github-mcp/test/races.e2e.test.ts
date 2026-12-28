// Deterministic concurrency and recovery tests for GitHub sign-ins on a real Pi Roam server: every race holds and
// releases explicit interleaving points (slowVault, standInGitHub.hold, and watchable transitions) instead of timing
// sweeps. Timing sweeps live in `races.stress.test.ts`.

import assert from "node:assert/strict";
import { readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { after, afterEach, before, type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT,
	type Context,
	type PersonId,
	until,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { makeWorkspace, ThingRecords, Things } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { refused, type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { slowVault } from "../../../test-support/slow-vault.ts";
import type { AccountId } from "../contract.ts";
import { githubPlugin } from "../plugin.ts";
import { SignIns } from "../sign-ins.ts";
import { addAccount, standInGitHub } from "./stand-in-github.ts";

const ctx = BACKGROUND_CONTEXT;
const BY = { kind: "plugin", plugin: githubPlugin.name } as const;
const LOGINS = ["ada", "bob", "cleo"];
const tokenOf = (login: string) => `github_pat_race_${login}`;

/** What the server loads; a restart reads it again. */
const loaded = plugins("github-mcp");

let server: TestServer;
let github: Awaited<ReturnType<typeof standInGitHub>>;
let owner: PersonId;
let pi: WorkspaceId;

before(async () => {
	github = await standInGitHub();
	for (const login of LOGINS) github.tokens.set(tokenOf(login), { login, expires: undefined });
	server = await testServer({ plugins: loaded }, ctx);
	owner = await ownerOf(server);
	pi = await piOf(server);
});
afterEach(() => {
	github.asked.length = 0;
});
after(async () => {
	await server?.close(ctx);
	await github?.close();
});

const signIn = (account: AccountId, login: string, caller: Context = ctx) =>
	server.host.root(
		async (root) => (await root.get(SignIns, {})).signIn({ account, token: tokenOf(login) }, root),
		caller,
	);
const signOut = (account: AccountId, caller: Context = ctx) =>
	server.host.root(async (root) => (await root.get(SignIns, {})).signOut({ account }, root), caller);

const store = () => thingsStore(server.host, ctx);
const servers = async () => (await (await store()).madeBy(BY, McpServerKind.name, ctx)).map(({ thing }) => thing);

/** Deletes account `thing`, answered once the plugin has retired it. */
const deleteAccount = async (thing: AccountId) => {
	await (await store()).remove({ thing, workspace: pi }, ctx).catch(() => undefined);
	await server.host.root(async (root) => {
		const { accounts } = await root.get(SignIns, {});
		await until(accounts, (now) => now[thing] === undefined, within("the account's end", root));
	}, ctx);
};

/** Adds a fresh account at Global and ensures it is removed when `t` ends. */
async function freshAccount(t: TestContext): Promise<AccountId> {
	const account = await addAccount(server, owner, pi);
	t.after(() => deleteAccount(account));
	return account;
}

/** The names of the tokens the vault has for `account`. */
const tokensOf = (account: AccountId) =>
	server.host.root(async (root) => {
		const records = (await root.get(ThingRecords, {})).records.ofThing;
		return (await records.page({ owner: "pi.secrets" as never, thing: account }, 100, root)).items;
	}, ctx);

/** Whom `account` says it is signed in as (`undefined`: nobody), once its token and MCP server were found to agree. */
const agreed = (account: AccountId) =>
	server.host.root(async (root) => {
		const signIns = await root.get(SignIns, {});
		const kept = signIns.accounts.value[account];
		const login = kept?.signedIn?.account.login;
		const token = await signIns.token({ account }, root);
		assert.equal(token, login === undefined ? null : tokenOf(login), "the vault has the token the account names");
		assert.equal((await tokensOf(account)).length, login === undefined ? 0 : 1, "the vault has no other token of it");
		if (login !== undefined)
			assert.ok((await servers()).includes(kept!.server!), "signed in, its MCP server is there");
		return login;
	}, ctx);

/** `agreed`, for a change whose background cleanup completes asynchronously (such as after restart). */
const agreedSoon = async (account: AccountId) => {
	for (let tries = 0; ; tries += 1) {
		try {
			return await agreed(account);
		} catch (error) {
			if (tries === 50) throw error;
			await sleep(10);
		}
	}
};

/** Waits until a second request is queued on `lockName`, failing immediately if it settled without queueing. */
async function waitPendingLock(lockName: string, isSettled: () => boolean, label: string) {
	for (const end = Date.now() + 5_000; Date.now() < end; ) {
		assert.equal(isSettled(), false, label);
		const { pending } = await navigator.locks.query();
		if (pending?.some((req) => req.name === lockName)) return;
		await sleep(5);
	}
	assert.fail(`timed out waiting for ${lockName} to queue (${label})`);
}

test("e2e: a sign-in, or a sign-out, while the vault still answers another sign-in waits its turn and leaves the vault consistent", async (t) => {
	const account = await freshAccount(t);
	const lockName = `${githubPlugin.id("account")}/${account}`;
	for (const [expected, other] of [
		["ada", () => signIn(account, "ada")],
		[undefined, () => signOut(account)],
	] as const) {
		const vault = slowVault();
		let quickSettled = false;
		try {
			const slow = signIn(account, "bob");
			await vault.stored;
			const quick = other().finally(() => {
				quickSettled = true;
			});
			await waitPendingLock(
				lockName,
				() => quickSettled,
				`${expected ?? "signOut"} must wait for bob's inTurn lock`,
			);
			vault.answer();
			await Promise.all([slow, quick]);
		} finally {
			vault.restore();
		}
		assert.equal(quickSettled, true);
		assert.equal(await agreed(account), expected);
	}
});

test("e2e: the MCP server deleted and observed by serverGone before the vault answers a sign-in refuses it, and done again it stands", async (t) => {
	const account = await freshAccount(t);
	const before = await servers();
	const vault = slowVault();
	try {
		const signingIn = signIn(account, "ada");
		await vault.stored;
		const [made] = (await servers()).filter((thing) => !before.includes(thing));
		await (await store()).remove({ thing: made!, workspace: pi }, ctx);
		// Wait on the observable state change (`serverGone` clears `server`), not a fixed sleep.
		await server.host.root(async (root) => {
			const { accounts } = await root.get(SignIns, {});
			await until(accounts, (now) => now[account]?.server === null, within("serverGone to clear server", root));
		}, ctx);
		vault.answer();
		await refused(signingIn, "invalid", "serverDeleted");
	} finally {
		vault.restore();
	}
	assert.equal(await agreed(account), undefined);
	await signIn(account, "bob");
	assert.equal(await agreed(account), "bob");
	await deleteAccount(account);
	assert.deepEqual(await servers(), before);
});

test("e2e: the MCP server's deletion committed immediately before the vault answers refuses the sign-in at once", async (t) => {
	const account = await freshAccount(t);
	const before = await servers();
	const vault = slowVault();
	try {
		const signingIn = signIn(account, "ada");
		await vault.stored;
		const [made] = (await servers()).filter((thing) => !before.includes(thing));
		await (await store()).remove({ thing: made!, workspace: pi }, ctx);
		// Release immediately, before `serverGone` necessarily ran.
		vault.answer();
		await refused(signingIn, "invalid", "serverDeleted");
	} finally {
		vault.restore();
	}
	assert.equal(await agreed(account), undefined);
});

test("e2e: a sign-out whose caller aborts right after signedIn clears still drops the token", async (t) => {
	const account = await freshAccount(t);
	await signIn(account, "ada");
	const caller = new AbortController();
	await server.host.root(async (root) => {
		const { accounts } = await root.get(SignIns, {});
		const signingOut = signOut(account, withAbortSignal(caller.signal, ctx)).catch(() => undefined);
		await until(accounts, (now) => now[account]?.signedIn === null, within("the sign-out", root));
		caller.abort();
		await signingOut;
	}, ctx);
	// Wait for signOut's `inTurn` lock to release without calling `settle` (which would mask a missed `dropOthers`).
	await navigator.locks.request(`${githubPlugin.id("account")}/${account}`, () => undefined);
	assert.equal(await agreed(account), undefined);
});

test("e2e: a sign-in whose caller aborts while the vault answers drops the uncommitted token", async (t) => {
	const account = await freshAccount(t);
	await signIn(account, "ada");
	const caller = new AbortController();
	const vault = slowVault();
	try {
		const signingIn = signIn(account, "cleo", withAbortSignal(caller.signal, ctx)).catch(() => undefined);
		await vault.stored;
		assert.equal((await tokensOf(account)).length, 2);
		caller.abort();
		vault.answer();
		await signingIn;
	} finally {
		vault.restore();
	}
	// `inTurn` cleanup runs in `finally` before `signIn` returns; verify vault and account agree at once.
	await agreed(account);
});

test("e2e: an account deleted while its first sign-in is held at GitHub or at the vault leaves no MCP server", async (t) => {
	// Interleaving A: account deleted while `signIn` is held at GitHub `/user` (before acquiring `inTurn`).
	const beforeGitHub = await freshAccount(t);
	const holdUser = github.hold("/user");
	try {
		const signingIn = signIn(beforeGitHub, "ada");
		await holdUser.entered;
		await deleteAccount(beforeGitHub);
		holdUser.release();
		await assert.rejects(signingIn);
	} finally {
		holdUser.release();
	}
	assert.deepEqual(await servers(), []);

	// Interleaving B: account deleted while `signIn` is held at `secrets.put` (after `makeThing` created the MCP server).
	const atVault = await freshAccount(t);
	const vault = slowVault();
	let deleteSettled = false;
	try {
		const signingIn = signIn(atVault, "ada").catch(() => undefined);
		await vault.stored;
		assert.equal((await servers()).length, 1, "MCP server was made before vault write");
		const deleting = deleteAccount(atVault).finally(() => {
			deleteSettled = true;
		});
		await waitPendingLock(
			`${githubPlugin.id("account")}/${atVault}`,
			() => deleteSettled,
			"account removal must wait for in-flight signIn turn",
		);
		vault.answer();
		await Promise.all([signingIn, deleting]);
	} finally {
		vault.restore();
	}
	assert.equal(deleteSettled, true);
	assert.deepEqual(await servers(), []);
});

test("e2e: a token the vault took right before a crash is gone after the next start, the account's own stays", async (t) => {
	const account = await freshAccount(t);
	await signIn(account, "ada");
	await server.host.root(async (root) => {
		const value = new TextEncoder().encode(tokenOf("bob"));
		await (await root.get(Secrets, {})).put({ thing: account, value }, root);
	}, ctx);
	assert.equal((await tokensOf(account)).length, 2);
	server = await server.restart(ctx);
	assert.equal(await agreedSoon(account), "ada");
});

test("e2e: an MCP server deleted while the plugin was off signs its account out at the next start", async (t) => {
	const account = await freshAccount(t);
	const before = await servers();
	await signIn(account, "ada");
	const [made] = (await servers()).filter((thing) => !before.includes(thing));
	const [plugin] = loaded.splice(0);
	try {
		server = await server.restart(ctx);
		await (await store()).remove({ thing: made!, workspace: pi }, ctx);
	} finally {
		loaded.push(plugin!);
	}
	server = await server.restart(ctx);
	assert.equal(await agreedSoon(account), undefined);
});

test("e2e: the MCP server's deletion told again, after the vault failed the first time, drops the token", async (t) => {
	const account = await freshAccount(t);
	const before = await servers();
	await signIn(account, "ada");
	const [made] = (await servers()).filter((thing) => !before.includes(thing));
	await (await store()).remove({ thing: made!, workspace: pi }, ctx);
	assert.equal(await agreedSoon(account), undefined);
	await server.host.root(async (root) => {
		// As the failure leaves it: the account signed out, its token still there.
		const value = new TextEncoder().encode(tokenOf("ada"));
		await (await root.get(Secrets, {})).put({ thing: account, value }, root);
		await (await root.get(SignIns, {})).serverGone({ account, server: made as never }, root);
	}, ctx);
	assert.equal(await agreed(account), undefined);
});

test("e2e: an account in an archived project stays signed in over a restart", async (t) => {
	const workspace = await server.host.root(async (root) => {
		const by = { kind: "person", person: owner } as const;
		const input = { folder: server.home };
		const things = await root.get(Things, {});
		return (await makeWorkspace(things, Project, { workspace: pi, name: "Kestrel", input, by }, root)).workspace;
	}, ctx);
	t.after(async () => {
		await (await store()).setArchived({ parent: pi, workspace, archived: false }, ctx).catch(() => undefined);
		await (await store()).removeWorkspace({ workspace }, ctx).catch(() => undefined);
	});
	const account = await addAccount(server, owner, workspace);
	await signIn(account, "ada");
	await (await store()).setArchived({ parent: pi, workspace, archived: true }, ctx);
	server = await server.restart(ctx);
	// Run `settle` explicitly while archived (which also queues behind startup's `settle` via `inTurn`).
	await server.host.root(async (root) => (await root.get(SignIns, {})).settle({ account }, root), ctx);
	await (await store()).setArchived({ parent: pi, workspace, archived: false }, ctx);
	assert.equal(await agreedSoon(account), "ada");
});

test("e2e: a first sign-in that failed at the vault leaves no MCP server once its account is deleted", async (t) => {
	const account = await freshAccount(t);
	const key = await vaultKey();
	await rename(key, `${key}.away`);
	try {
		await assert.rejects(signIn(account, "ada"));
	} finally {
		await rename(`${key}.away`, key);
	}
	assert.equal(await agreed(account), undefined);
	const left = await servers();
	assert.ok(left.length > 0, "the sign-in failed after its MCP server was made");
	await deleteAccount(account);
	for (const thing of await servers()) assert.ok(!left.includes(thing), "its MCP server is gone");
	assert.deepEqual(server.errors, []);
});

/** The one key file of the test Pi's vault, beside its data directory. */
async function vaultKey(): Promise<string> {
	const files = await readdir(join(server.dataDir, ".."), { recursive: true, withFileTypes: true });
	const [key, ...more] = files.filter((file) => file.isFile() && file.name === "key");
	assert.ok(key !== undefined && more.length === 0, "one vault key");
	return join(key.parentPath, key.name);
}

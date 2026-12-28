// Sign-ins that meet another change, or stop halfway: on a real Pi Roam server, the vault and the MCP servers follow
// what the account says. Signed in, its token opens and its MCP server is there; the vault has no other token of it;
// deleted, no MCP server of it stays.

import assert from "node:assert/strict";
import { readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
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
import type { AccountId } from "../contract.ts";
import { githubPlugin } from "../plugin.ts";
import { SignIns } from "../sign-ins.ts";
import { addAccount, standInGitHub } from "./stand-in-github.ts";

const ctx = BACKGROUND_CONTEXT;
const BY = { kind: "plugin", plugin: githubPlugin.name } as const;
/** Each race is run this often, its second change starting `STEP_MS` later each time: over a whole sign-in. */
const ROUNDS = 120;
const STEP_MS = 0.05;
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
after(async () => {
	await server?.close(ctx);
	await github.close();
});

const signIn = (account: AccountId, login: string, caller: Context = ctx) =>
	server.host.root(
		async (root) => (await root.get(SignIns, {})).signIn({ account, token: tokenOf(login) }, root),
		caller,
	);
const signOut = (account: AccountId, caller: Context = ctx) =>
	server.host.root(async (root) => (await root.get(SignIns, {})).signOut({ account }, root), caller);

/** Runs `change` as late as race `round` has it: finer than a timer. */
const later = async <T>(round: number, change: () => Promise<T>): Promise<T> => {
	const at = performance.now() + round * STEP_MS;
	while (performance.now() < at) await new Promise(setImmediate);
	return change();
};

const store = () => thingsStore(server.host, ctx);
const servers = async () => (await (await store()).madeBy(BY, McpServerKind.name, ctx)).map(({ thing }) => thing);

/** Deletes account `thing`, answered once the plugin has retired it. */
const deleteAccount = async (thing: AccountId) => {
	await (await store()).remove({ thing, workspace: pi }, ctx);
	await server.host.root(async (root) => {
		const { accounts } = await root.get(SignIns, {});
		await until(accounts, (now) => now[thing] === undefined, within("the account's end", root));
	}, ctx);
};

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

/** `agreed`, for a change that ends a moment after its answer. */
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

test("e2e: a sign-in, or a sign-out, while the vault still answers another sign-in leaves its token alone", async () => {
	const account = await addAccount(server, owner, pi);
	for (const other of [() => signIn(account, "ada"), () => signOut(account)]) {
		const vault = slowVault();
		try {
			const slow = signIn(account, "bob");
			await vault.stored;
			const quick = other();
			// All the way, if nothing keeps it waiting for the slow one.
			await Promise.race([quick, sleep(200)]);
			vault.answer();
			await Promise.all([slow, quick]);
		} finally {
			vault.restore();
		}
		await agreed(account);
	}
	await deleteAccount(account);
});

test("e2e: whenever a sign-in or a sign-out comes during a sign-in, the account and the vault agree", async () => {
	const account = await addAccount(server, owner, pi);
	for (let round = 0; round < ROUNDS; round += 1) {
		await Promise.all([signIn(account, "ada"), later(round, () => signIn(account, "bob"))]);
		assert.ok((await agreed(account)) !== undefined, `round ${round}`);
		await Promise.all([signIn(account, "cleo"), later(round, () => signOut(account))]);
		await agreed(account);
	}
	await deleteAccount(account);
});

test("e2e: the MCP server deleted during a sign-in, the account is signed out, or has a server and a token", async () => {
	const account = await addAccount(server, owner, pi);
	for (let round = 0; round < ROUNDS; round += 1) {
		await signIn(account, "ada");
		const [thing] = await servers();
		const deletion = async () => (await store()).remove({ thing: thing!, workspace: pi }, ctx);
		const signingIn = signIn(account, "bob").catch((error) =>
			refused(Promise.reject(error), "invalid", "serverDeleted"),
		);
		await Promise.all([signingIn, later(round, deletion)]);
		// The account hears of the deletion a moment after it.
		await agreedSoon(account);
	}
	await deleteAccount(account);
	assert.deepEqual(await servers(), []);
});

test("e2e: the MCP server deleted before the vault answers a sign-in, it is refused, and done again it stands", async () => {
	const account = await addAccount(server, owner, pi);
	const before = await servers();
	const vault = slowVault();
	try {
		const signingIn = signIn(account, "ada");
		await vault.stored;
		const [made] = (await servers()).filter((thing) => !before.includes(thing));
		await (await store()).remove({ thing: made!, workspace: pi }, ctx);
		// The plugin has heard of it.
		await sleep(200);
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

test("e2e: the MCP server's deletion committed before the vault answers, the sign-in is refused at once", async () => {
	const account = await addAccount(server, owner, pi);
	const before = await servers();
	for (let round = 0; round < ROUNDS / 4; round += 1) {
		const vault = slowVault();
		try {
			const signingIn = signIn(account, "ada");
			await vault.stored;
			const [made] = (await servers()).filter((thing) => !before.includes(thing));
			await (await store()).remove({ thing: made!, workspace: pi }, ctx);
			// The plugin may not have heard of it yet.
			vault.answer();
			await refused(signingIn, "invalid", "serverDeleted");
		} finally {
			vault.restore();
		}
		assert.equal(await agreed(account), undefined, `round ${round}`);
	}
	await deleteAccount(account);
});

test("e2e: a sign-out whose caller leaves at any step takes the token along, or leaves the account signed in", async () => {
	const account = await addAccount(server, owner, pi);
	for (let round = 0; round < ROUNDS; round += 1) {
		await signIn(account, "ada");
		const caller = new AbortController();
		const signingOut = signOut(account, withAbortSignal(caller.signal, ctx)).catch(() => undefined);
		await Promise.all([signingOut, later(round / 4, async () => caller.abort())]);
		await agreedSoon(account);
	}
	// Right as the account says it is signed out: its token is still to go.
	await signIn(account, "ada");
	const caller = new AbortController();
	await server.host.root(async (root) => {
		const { accounts } = await root.get(SignIns, {});
		const signingOut = signOut(account, withAbortSignal(caller.signal, ctx)).catch(() => undefined);
		await until(accounts, (now) => now[account]?.signedIn === null, within("the sign-out", root));
		caller.abort();
		await signingOut;
	}, ctx);
	assert.equal(await agreedSoon(account), undefined);
	await deleteAccount(account);
});

test("e2e: a sign-in whose caller leaves at any step keeps no token the account doesn't name", async () => {
	const account = await addAccount(server, owner, pi);
	await signIn(account, "ada");
	for (let round = 0; round < ROUNDS; round += 1) {
		const caller = new AbortController();
		const signingIn = signIn(account, "bob", withAbortSignal(caller.signal, ctx)).catch(() => undefined);
		await Promise.all([signingIn, later(round, async () => caller.abort())]);
		await agreedSoon(account);
	}
	// While the vault answers: the token it stored is dropped, or signed in with.
	const caller = new AbortController();
	const vault = slowVault();
	try {
		const signingIn = signIn(account, "cleo", withAbortSignal(caller.signal, ctx)).catch(() => undefined);
		await vault.stored;
		assert.equal((await tokensOf(account)).length, 2);
		caller.abort();
		await signingIn;
		// The sign-in itself has heard of it.
		await sleep(50);
		vault.answer();
	} finally {
		vault.restore();
	}
	await agreedSoon(account);
	await deleteAccount(account);
});

test("e2e: a token the vault took right before a crash is gone after the next start, the account's own stays", async () => {
	const account = await addAccount(server, owner, pi);
	await signIn(account, "ada");
	await server.host.root(async (root) => {
		const value = new TextEncoder().encode(tokenOf("bob"));
		await (await root.get(Secrets, {})).put({ thing: account, value }, root);
	}, ctx);
	assert.equal((await tokensOf(account)).length, 2);
	server = await server.restart(ctx);
	assert.equal(await agreedSoon(account), "ada");
	await deleteAccount(account);
});

test("e2e: an MCP server deleted while the plugin was off signs its account out at the next start", async () => {
	const account = await addAccount(server, owner, pi);
	const before = await servers();
	await signIn(account, "ada");
	const [made] = (await servers()).filter((thing) => !before.includes(thing));
	const [plugin] = loaded.splice(0);
	server = await server.restart(ctx);
	await (await store()).remove({ thing: made!, workspace: pi }, ctx);
	await sleep(200);
	loaded.push(plugin!);
	server = await server.restart(ctx);
	assert.equal(await agreedSoon(account), undefined);
	await deleteAccount(account);
});

test("e2e: the MCP server's deletion told again, after the vault failed the first time, drops the token", async () => {
	const account = await addAccount(server, owner, pi);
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
	await deleteAccount(account);
});

test("e2e: an account in an archived project stays signed in over a restart", async () => {
	const workspace = await server.host.root(async (root) => {
		const by = { kind: "person", person: owner } as const;
		const input = { folder: server.home };
		const things = await root.get(Things, {});
		return (await makeWorkspace(things, Project, { workspace: pi, name: "Kestrel", input, by }, root)).workspace;
	}, ctx);
	const account = await addAccount(server, owner, workspace);
	await signIn(account, "ada");
	await (await store()).setArchived({ parent: pi, workspace, archived: true }, ctx);
	server = await server.restart(ctx);
	// The plugin has looked at every account.
	await sleep(500);
	await (await store()).setArchived({ parent: pi, workspace, archived: false }, ctx);
	assert.equal(await agreedSoon(account), "ada");
	await (await store()).removeWorkspace({ workspace }, ctx);
});

test("e2e: an account deleted during its first sign-in leaves no MCP server", async () => {
	for (let round = 0; round < ROUNDS; round += 1) {
		const account = await addAccount(server, owner, pi);
		// The sign-in is refused, or done before the deletion.
		const signingIn = signIn(account, "ada").catch(() => undefined);
		await Promise.all([signingIn, later(round, () => deleteAccount(account))]);
		assert.deepEqual(await servers(), [], `round ${round}`);
	}
});

test("e2e: a first sign-in that failed at the vault leaves no MCP server once its account is deleted", async () => {
	const account = await addAccount(server, owner, pi);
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

/** Makes the vault keep its next answer back until `answer`: it has `stored` the value, under the lock it takes for it. */
function slowVault() {
	const { locks } = navigator;
	const request = locks.request;
	const stored = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	const unpatch = () => {
		locks.request = request;
	};
	/** Also lets go of the answer: a test that failed leaves no sign-in waiting. */
	const restore = () => {
		unpatch();
		answered.resolve();
	};
	const held = async (name: string, options: LockOptions, use: (lock: Lock | null) => unknown) => {
		if (options.mode !== "shared") return request.call(locks, name, options, use);
		unpatch();
		const answer = await request.call(locks, name, options, use);
		stored.resolve();
		await answered.promise;
		return answer;
	};
	locks.request = held as typeof request;
	return { stored: stored.promise, answer: answered.resolve, restore };
}

/** The one key file of the test Pi's vault, beside its data directory. */
async function vaultKey(): Promise<string> {
	const files = await readdir(join(server.dataDir, ".."), { recursive: true, withFileTypes: true });
	const [key, ...more] = files.filter((file) => file.isFile() && file.name === "key");
	assert.ok(key !== undefined && more.length === 0, "one vault key");
	return join(key.parentPath, key.name);
}

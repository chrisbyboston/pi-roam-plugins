// Stress tests for GitHub sign-ins: many-round timing sweeps across overlapping sign-ins, sign-outs, caller aborts,
// MCP server deletions, and account deletions. Deterministic hold/release proofs live in `races.e2e.test.ts`.

import assert from "node:assert/strict";
import { after, before, type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT,
	type Context,
	type PersonId,
	until,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { ThingRecords } from "@earendil-works/pi-roam/v1/server";
import { refused, type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { slowVault } from "../../../test-support/slow-vault.ts";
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

let server: TestServer;
let github: Awaited<ReturnType<typeof standInGitHub>>;
let owner: PersonId;
let pi: WorkspaceId;

before(async () => {
	github = await standInGitHub();
	for (const login of LOGINS) github.tokens.set(tokenOf(login), { login, expires: undefined });
	server = await testServer({ plugins: plugins("github-mcp") }, ctx);
	owner = await ownerOf(server);
	pi = await piOf(server);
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
	await (await store()).remove({ thing, workspace: pi }, ctx).catch(() => undefined);
	await server.host.root(async (root) => {
		const { accounts } = await root.get(SignIns, {});
		await until(accounts, (now) => now[thing] === undefined, within("the account's end", root));
	}, ctx);
};

async function freshAccount(t: TestContext): Promise<AccountId> {
	const account = await addAccount(server, owner, pi);
	t.after(() => deleteAccount(account));
	return account;
}

const tokensOf = (account: AccountId) =>
	server.host.root(async (root) => {
		const records = (await root.get(ThingRecords, {})).records.ofThing;
		return (await records.page({ owner: "pi.secrets" as never, thing: account }, 100, root)).items;
	}, ctx);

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

test("stress: whenever a sign-in or a sign-out comes during a sign-in, the account and the vault agree", async (t) => {
	const account = await freshAccount(t);
	for (let round = 0; round < ROUNDS; round += 1) {
		await Promise.all([signIn(account, "ada"), later(round, () => signIn(account, "bob"))]);
		assert.ok((await agreed(account)) !== undefined, `round ${round}`);
		await Promise.all([signIn(account, "cleo"), later(round, () => signOut(account))]);
		await agreed(account);
	}
});

test("stress: the MCP server deleted during a sign-in, the account is signed out, or has a server and a token", async (t) => {
	const account = await freshAccount(t);
	for (let round = 0; round < ROUNDS; round += 1) {
		await signIn(account, "ada");
		const [thing] = await servers();
		const deletion = async () => (await store()).remove({ thing: thing!, workspace: pi }, ctx);
		const signingIn = signIn(account, "bob").catch((error) =>
			refused(Promise.reject(error), "invalid", "serverDeleted"),
		);
		await Promise.all([signingIn, later(round, deletion)]);
		await agreedSoon(account);
	}
	await deleteAccount(account);
	assert.deepEqual(await servers(), []);
});

test("stress: the MCP server's deletion committed before the vault answers, the sign-in is refused at once", async (t) => {
	const account = await freshAccount(t);
	const before = await servers();
	for (let round = 0; round < ROUNDS / 4; round += 1) {
		const vault = slowVault();
		try {
			const signingIn = signIn(account, "ada");
			await vault.stored;
			const [made] = (await servers()).filter((thing) => !before.includes(thing));
			await (await store()).remove({ thing: made!, workspace: pi }, ctx);
			vault.answer();
			await refused(signingIn, "invalid", "serverDeleted");
		} finally {
			vault.restore();
		}
		assert.equal(await agreed(account), undefined, `round ${round}`);
	}
});

test("stress: a sign-out whose caller leaves at any step takes the token along, or leaves the account signed in", async (t) => {
	const account = await freshAccount(t);
	for (let round = 0; round < ROUNDS; round += 1) {
		await signIn(account, "ada");
		const caller = new AbortController();
		const signingOut = signOut(account, withAbortSignal(caller.signal, ctx)).catch(() => undefined);
		await Promise.all([signingOut, later(round / 4, async () => caller.abort())]);
		await agreedSoon(account);
	}
});

test("stress: a sign-in whose caller leaves at any step keeps no token the account doesn't name", async (t) => {
	const account = await freshAccount(t);
	await signIn(account, "ada");
	for (let round = 0; round < ROUNDS; round += 1) {
		const caller = new AbortController();
		const signingIn = signIn(account, "bob", withAbortSignal(caller.signal, ctx)).catch(() => undefined);
		await Promise.all([signingIn, later(round, async () => caller.abort())]);
		await agreedSoon(account);
	}
});

test("stress: an account deleted during its first sign-in leaves no MCP server", async () => {
	for (let round = 0; round < ROUNDS; round += 1) {
		const account = await addAccount(server, owner, pi);
		const signingIn = signIn(account, "ada").catch(() => undefined);
		await Promise.all([signingIn, later(round, () => deleteAccount(account))]);
		assert.deepEqual(await servers(), [], `round ${round}`);
	}
});

// Stress tests for Slack sign-ins: timing sweeps cancelling or deleting an account at every millisecond offset during
// an OAuth sign-in. Deterministic hold/release proofs live in `e2e.test.ts`.

import assert from "node:assert/strict";
import { after, afterEach, before, type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT,
	type PersonId,
	type SessionId,
	sessionOf,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type McpServerId, McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import type { AccountId } from "../contract.ts";
import { slackPlugin } from "../plugin.ts";
import { SignIns } from "../sign-ins.ts";
import { addAccount, DOTTEREL, type Member, standInSlack, withAccount } from "./stand-in-slack.ts";

const ctx = BACKGROUND_CONTEXT;
const BY = { kind: "plugin", plugin: slackPlugin.name } as const;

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

async function freshProject(t: TestContext, name: string): Promise<Placed> {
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
	t.after(async () => {
		const store = await thingsStore(server.host, ctx);
		await store.removeWorkspace({ workspace }, ctx).catch(() => undefined);
		await server.host.root(async (root) => {
			const { accounts } = await root.get(SignIns, {});
			await until(accounts, (now) => now[thing] === undefined, within(`${name}'s cleanup`, root));
		}, ctx);
	});
	return { workspace, thing, chat };
}

const start = (at: Placed, member: Member): Promise<string> =>
	withAccount(server, owner, at, async (account, own) => {
		await account.setApp!({ clientId: member.clientId, secret: member.secret }, own);
		return (await account.signIn!({ origin: `http://127.0.0.1:${server.port}` }, own)).url;
	});

const approve = async (url: string) => assert.equal((await fetch(url)).status, 200);

const ends = (at: Placed, kind: "signedIn" | "signedOut") =>
	withAccount(server, owner, at, async (account, own) => {
		await until(account.connection!, (now) => now.kind === kind, within(kind, own));
	});

async function serversIn(workspace: WorkspaceId) {
	const store = await thingsStore(server.host, ctx);
	const rows = await store.madeBy(BY, McpServerKind.name, ctx);
	const placed = await Promise.all(
		rows.map(async ({ thing }) => {
			const home = await store.placeOf(thing, ctx);
			assert.ok(home !== undefined);
			return { name: home.name, workspace: home.workspace, thing: thing as McpServerId };
		}),
	);
	return placed.filter((each) => each.workspace === workspace);
}

async function eventually(holds: () => boolean | Promise<boolean>, what: string) {
	const end = Date.now() + 10_000;
	while (!(await holds())) {
		assert.ok(Date.now() < end, `waited for ${what}`);
		await sleep(10);
	}
}

test("stress: a sign-in cancelled at any moment is kept whole or leaves nothing, and none follows the cancel", async (t) => {
	const at = await freshProject(t, "Cancels");
	const outcomes = new Set<string>();
	for (let delay = 0; delay <= 60; delay += 3) {
		const url = await start(at, DOTTEREL);
		const hold = slack.hold("whoAmI");
		try {
			await approve(url);
			await sleep(5);
			hold.release();
		} finally {
			hold.release();
		}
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

test("stress: an account deleted at any moment of a sign-in takes its MCP server and its sign-in at Slack along", async (t) => {
	const store = await thingsStore(server.host, ctx);
	const { workspace, chat } = await freshProject(t, "Deletes");
	for (let delay = 0; delay <= 60; delay += 6) {
		const at = { workspace, chat, thing: await addAccount(server, owner, workspace) };
		const url = await start(at, DOTTEREL);
		const hold = slack.hold("whoAmI");
		try {
			await approve(url);
			await sleep(5);
			hold.release();
		} finally {
			hold.release();
		}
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

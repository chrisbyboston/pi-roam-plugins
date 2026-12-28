// A Pi whose X account is signed in to a stand-in for X, as its admin signs it in.

import assert from "node:assert/strict";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	type IdOf,
	type PersonId,
	type Reference,
	until,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import { piOf } from "../../../test-support/chats.ts";
import { AccountKind } from "../contract.ts";
import { BookmarksStore } from "../store.ts";
import { CLIENT } from "./stand-in-x.ts";

const ctx = BACKGROUND_CONTEXT;

type AccountId = IdOf<typeof AccountKind>;

/** The account's thing, once it and the vault its secrets go to are made. */
export const accountOf = (server: TestServer): Promise<AccountId> =>
	server.host.root(async (root) => {
		const [vault, account] = await Promise.all(
			[FileVaultKind, AccountKind].map(({ name }) => root.get(OneThing, { kind: name })),
		);
		await until(vault!.thing, (id) => id !== "", within("the vault", root));
		await until(account!.thing, (id) => id !== "", within("the X account", root));
		return account!.thing.value as AccountId;
	}, ctx);

/** Runs `use` with the store, as the server. */
export const withStore = <T>(
	server: TestServer,
	use: (store: Reference<typeof BookmarksStore>, ctx: Ctx) => Promise<T>,
) => server.host.root(async (root) => use(await root.get(BookmarksStore, {}), root), ctx);

/** Runs `use` with the account as `person` holds it. */
export async function withAccount<T>(
	server: TestServer,
	person: PersonId,
	use: (account: Reference<typeof AccountKind.contract>, ctx: Ctx) => Promise<T>,
): Promise<T> {
	const workspace = await piOf(server);
	const thing = await accountOf(server);
	return server.host.root(async (root) => use(await root.get(AccountKind.contract, { workspace, thing }), root), ctx, {
		principal: { kind: "person", person, name: "Someone" },
	});
}

/** Names the app and signs in, the browser's part played by `fetch`; resolves once the bookmarks were read. */
export async function signIn(server: TestServer, app: { clientId: string; secret?: string } = CLIENT): Promise<string> {
	const thing = await accountOf(server);
	return withStore(server, async (store, root) => {
		await store.setApp({ thing, ...app }, root);
		const { url } = await store.signIn({ thing, origin: `http://127.0.0.1:${server.port}` }, root);
		assert.equal(store.connection.value.kind, "signingIn");
		const page = await (await fetch(url)).text();
		await until(store.connection, ({ kind }) => kind !== "signingIn", within("the sign-in's end", root));
		await until(store.reading, (reading) => !reading, within("the first read", root));
		return page;
	});
}

/** The ids of the bookmarks kept, in order. */
export const keptIds = (server: TestServer, person: PersonId): Promise<string[]> =>
	withAccount(server, person, async (account, root) => {
		const list = await account.posts!.watch(root);
		try {
			while (account.posts!.value.moreAfter) await account.more!({}, root);
			return account.posts!.value.rows.map((post) => post.id);
		} finally {
			await list.stop();
		}
	});

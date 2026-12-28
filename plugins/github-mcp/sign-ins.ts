// The GitHub accounts' sign-ins on the server (`SignIns`): each account's token in Pi's vault, whose it is, and the MCP
// server its agents reach GitHub's hosted server through. Each such server is signed in through a sign-in source of its
// account's own, which fixes its address: a token goes to GitHub alone, and to no other account's server. Pi asks the
// source for the token at each request, so it is never kept in the clear, and a new one is used at once.
//
// Signing in makes the account's MCP server, if it has none, where the account was made. An admin may move or share that
// server; it stays so. Signing out leaves it, signed out; deleting it signs out; deleting the account deletes it.
//
// An account's changes run one at a time (`inTurn`), as each writes the store, the vault and the MCP server in steps: a
// sign-in's cleanup would drop the token another one just kept. The one that can't wait its turn is the server's
// deletion (`serverGone`): a sign-in making the server again, and the account's deletion, wait for it. So it drops no
// token but the one it signs out, and a sign-in names its server first, then signs in only while it is still named:
// stopped anywhere, it leaves no account signed in without a server. A token the vault took and no account names (a
// sign-in stopped between the two) goes at the turn's end, or after a crash at the next start (`settle`).

import {
	BACKGROUND_CONTEXT,
	type Context,
	contribute,
	type FacetHost,
	invalid,
	map,
	method,
	type NativeWatchable,
	nul,
	obj,
	type PiRoamPrincipal,
	reportError,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { McpServerId, McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { makeThing, Things, thingIdFor } from "@earendil-works/pi-roam/v1/server";
import { type McpSignInSource, McpSignInSources } from "@earendil-works/pi-roam/v1/server/mcp";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { Account, AccountId } from "./contract.ts";
import { accountOf, mcpUrl } from "./github.ts";
import { messages } from "./messages.ts";
import { githubPlugin } from "./plugin.ts";

/**
 * An account as kept: where it was made, its MCP server (`null`: none), and the sign-in (`null`: signed out), `secret`
 * the token's name in the vault, another one for each token.
 */
const Kept = obj({
	home: WorkspaceId,
	server: union([McpServerId, nul()]),
	signedIn: union([obj({ account: Account, secret: str() }), nul()]),
});
type Kept = Static<typeof Kept>;

/** The accounts by their ids. */
type Accounts = Readonly<Record<string, Kept>>;

const AccountsDocument = githubPlugin.document("accounts", {
	schema: obj({ accounts: map(Kept) }),
	version: 1,
	initial: () => ({ accounts: {} }),
	persist: true,
	// A few small values: a checkpoint each time keeps them a single row.
	checkpointWhen: () => true,
});

export const SignIns = githubPlugin.local("sign-ins", {
	version: 1,
	params: {},
	members: {
		/** Every account by its id. */
		accounts: map(Kept),
		/** Account `account` is being made in `home`. */
		add: method(obj({ account: AccountId, home: WorkspaceId })),
		/** Account `account` is gone: its MCP server goes too. Safe to repeat. */
		remove: method(obj({ account: AccountId })),
		signIn: method(obj({ account: AccountId, token: str() })),
		signOut: method(obj({ account: AccountId })),
		/** MCP server `server` of `account` was deleted: the account signs out. */
		serverGone: method(obj({ account: AccountId, server: McpServerId })),
		/** Puts right what a stop left of `account`: its MCP server deleted with nobody told, a token it doesn't name. */
		settle: method(obj({ account: AccountId })),
		/** The token in plain text; `null` while signed out, or where this Pi can't open it (a restore without its key). */
		token: method(obj({ account: AccountId }), union([str(), nul()])),
	},
});

/** The name of `account`'s sign-in source, and the key its MCP server is made under: made again, it is the same thing. */
const sourceOf = (account: AccountId) => `${githubPlugin.id("account")}/${account}`;
const serverKeyOf = (account: AccountId) => `${githubPlugin.id("server")}/${account}`;

/** Runs `change` of `account` once those asked before it ended. */
const inTurn = <T>(account: AccountId, ctx: Context, change: () => Promise<T>): Promise<T> => {
	const signal = ctx.abortSignal;
	return navigator.locks.request(sourceOf(account), signal === undefined ? {} : { signal }, change);
};

/** What each MCP server is named: its tools' names start `mcp__github__` wherever it is the nearest. */
const SERVER_NAME = "github";

/** Serves `SignIns` on `host`, and contributes the accounts' sign-in sources. */
export function serveSignIns(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SignIns,
		(_params, self) => {
			const document = self.document(AccountsDocument);
			const secrets = self.get(Secrets, {});
			const things = self.get(Things, {});
			const kept = (account: AccountId) => document.value.accounts[account];
			/** Changes `account` as kept; nothing once it is gone. */
			const change = (account: AccountId, to: Partial<Kept>, ctx: Context) =>
				self.tx(async (tx) => {
					const now = (await tx.draft(document)).accounts[account];
					if (now !== undefined) Object.assign(now, to);
				}, ctx);
			/** Drops every token of `account` but the one it is signed in with, also once the caller left. In its turn only. */
			const dropOthers = async (account: AccountId) => {
				const secret = kept(account)?.signedIn?.secret;
				const tokens = secret === undefined ? [] : [secret];
				await secrets.keepOnly({ thing: account, tokens }, BACKGROUND_CONTEXT);
			};
			/** Signs `account` out if its MCP server is still `server`, now deleted; to the end, also once the caller left. */
			const forgetServer = async (account: AccountId, server: McpServerId) => {
				const secret = await self.tx(async (tx) => {
					const now = (await tx.draft(document)).accounts[account];
					if (now?.server !== server) return undefined;
					const last = now.signedIn?.secret;
					Object.assign(now, { server: null, signedIn: null });
					return last;
				}, BACKGROUND_CONTEXT);
				if (secret !== undefined) await secrets.remove({ thing: account, token: secret }, BACKGROUND_CONTEXT);
			};
			return {
				accounts: self.derive([document], ([{ accounts }]) => accounts),
				add: async ({ account, home }, ctx) => {
					await self.tx(async (tx) => {
						(await tx.draft(document)).accounts[account] = { home, server: null, signedIn: null };
					}, ctx);
					return null;
				},
				remove: ({ account }, ctx) =>
					inTurn(account, ctx, async () => {
						// By its key: a first sign-in that stopped halfway made it, and never said so.
						const server = thingIdFor(await things.pi({}, ctx), McpServerKind, serverKeyOf(account));
						if ((await things.nameOf({ thing: server }, ctx)) !== null)
							await things.remove({ thing: server }, ctx);
						await self.tx(async (tx) => {
							delete (await tx.draft(document)).accounts[account];
						}, ctx);
						return null;
					}),
				signIn: async ({ account: thing, token }, ctx) => {
					// Before its turn: GitHub slow to answer keeps no other change waiting.
					const account = await accountOf(token, ctx);
					return inTurn(thing, ctx, async () => {
						const home = kept(thing)?.home;
						if (home === undefined) throw invalid("args", `github-mcp: no account ${thing}`);
						// Before the token is kept: a make that fails leaves the sign-in as it was.
						const input = { transport: { kind: "http" as const, url: mcpUrl() }, source: sourceOf(thing) };
						const by = { kind: "plugin", plugin: githubPlugin.name } as const;
						const key = serverKeyOf(thing);
						const { thing: server } = await makeThing(
							things,
							McpServerKind,
							{ workspace: home, name: SERVER_NAME, input, by, key },
							ctx,
						);
						await change(thing, { server }, ctx);
						/** Refuses once the server is deleted: `serverGone` may have come before the account named it, or still come. */
						const checkServer = async () => {
							if (kept(thing)?.server === server && (await things.nameOf({ thing: server }, ctx)) !== null)
								return;
							await forgetServer(thing, server);
							throw invalid("args", `github-mcp: ${thing}'s MCP server was deleted during the sign-in`, {
								message: messages.message("serverDeleted"),
							});
						};
						await checkServer();
						// The write and the cleanup end whatever becomes of the caller: what is dropped depends on what was written.
						try {
							const secret = await secrets.put({ thing, value: new TextEncoder().encode(token) }, ctx);
							await self.tx(async (tx) => {
								const now = (await tx.draft(document)).accounts[thing];
								if (now?.server === server) now.signedIn = { account, secret };
							}, BACKGROUND_CONTEXT);
						} finally {
							await dropOthers(thing);
						}
						await checkServer();
						return null;
					});
				},
				signOut: ({ account }, ctx) =>
					inTurn(account, ctx, async () => {
						await change(account, { signedIn: null }, BACKGROUND_CONTEXT);
						await dropOthers(account);
						return null;
					}),
				serverGone: async ({ account, server }) => {
					await forgetServer(account, server);
					return null;
				},
				settle: ({ account }, ctx) =>
					inTurn(account, ctx, async () => {
						const server = kept(account)?.server ?? null;
						if (server !== null && (await things.nameOf({ thing: server }, ctx)) === null)
							await forgetServer(account, server);
						await dropOthers(account);
						return null;
					}),
				token: async ({ account }, ctx) => {
					const secret = kept(account)?.signedIn?.secret;
					if (secret === undefined) return null;
					try {
						return await withSecret(
							secrets,
							{ thing: account, token: secret },
							(bytes) => new TextDecoder().decode(bytes),
							ctx,
						);
					} catch (error) {
						if (valueUnavailable(error)) return null;
						throw error;
					}
				},
			};
		},
		// Tokens pass through its methods.
		{ untraced: true },
	);
	contribute(host, githubPlugin.id("mcp-sources"), (object) => {
		const signIns = object.get(SignIns, {});
		const accounts = object.writable<Accounts>({});
		const sources = object.writable<readonly McpSignInSource[]>([]);
		const sourceFor = (account: AccountId): McpSignInSource => ({
			source: sourceOf(account),
			maker: githubPlugin.name,
			label: messages.message("source"),
			signedOut: messages.message("sourceSignedOut"),
			url: mcpUrl,
			token: async (context) => (await signIns.token({ account }, context)) ?? undefined,
			changes: secretOf(accounts, account),
			gone: async (server, ctx) => {
				await signIns.serverGone({ account, server }, ctx);
			},
		});
		let settled = false;
		object.on(signIns.accounts, ({ value }, ctx) => {
			const before = accounts.value;
			accounts.set(value);
			// Only when an account comes or goes: Pi reconnects every server with a source when the list changes.
			const ids = Object.keys(value) as AccountId[];
			if (ids.length !== Object.keys(before).length || ids.some((account) => before[account] === undefined))
				sources.set(ids.map(sourceFor));
			// Once, now that a server's deletion finds its source: one before that told nobody.
			if (settled) return;
			settled = true;
			for (const account of ids)
				signIns
					.settle({ account }, ctx)
					.catch((error: unknown) => reportError(`github-mcp: ${account} was not settled`, error, ctx));
		});
		object.contribute(McpSignInSources, sources);
	});
}

/**
 * What tells that `account`'s sign-in changed, and no other's: its token's name in the vault, another one for each token
 * (`""`: signed out). A view of `accounts`, as an object declares its watchables before any account is known.
 */
function secretOf(accounts: NativeWatchable<Accounts>, account: AccountId): NativeWatchable<string> {
	const of = (value: Accounts) => value[account]?.signedIn?.secret ?? "";
	return {
		get value() {
			return of(accounts.value);
		},
		watch: async (context) => {
			const watch = await accounts.watch(context);
			return {
				get value() {
					return of(watch.value);
				},
				start: (listener) =>
					watch.start((call, own) =>
						listener(call.kind === "failed" ? call : { ...call, value: of(call.value) }, own),
					),
				stop: () => watch.stop(),
				closed: watch.closed,
			};
		},
	};
}

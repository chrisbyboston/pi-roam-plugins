// The Slack accounts' sign-ins on the server (`SignIns`): each account's app Client ID, vaulted Client Secret,
// vaulted OAuth user grant (with optional single-flight rotating refresh), and the MCP server pointing at
// `https://mcp.slack.com/mcp`. Each server uses a sign-in source of its account's own, which fixes the address so
// tokens go only to Slack's hosted MCP server.

import {
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type Ctx,
	contribute,
	type FacetHost,
	invalid,
	map,
	method,
	type NativeWatchable,
	nul,
	num,
	obj,
	opt,
	type PiRoamPrincipal,
	reportError,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { McpServerId, McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { makeThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { OAUTH_CALLBACK_PATH, OAuthReturnReceiver } from "@earendil-works/pi-roam/v1/server/auth";
import { type McpSignInSource, McpSignInSources } from "@earendil-works/pi-roam/v1/server/mcp";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { Account, AccountId, ConversationReadStateSchema, Days, UnreadsResultSchema } from "./contract.ts";
import { messages } from "./messages.ts";
import { slackPlugin } from "./plugin.ts";
import {
	callbackUrlFor,
	exchangeCode,
	type Grant,
	isVisibleToken,
	mcpUrl,
	needsRefresh,
	newSignIn,
	refreshGrant,
	refusal,
	revokeGrant,
	type SlackApp,
	SlackError,
	whoAmI,
} from "./slack.ts";
import { findUnreads, getConversationReadState, markConversationRead } from "./slack-api.ts";

/**
 * An account as kept: where it was made, its MCP server (`null`: none), the Slack app's Client ID, the vault token
 * names for its Client Secret and user OAuth grant (`""`: absent), the verified user summary, and `version` (bumped on
 * sign-in, sign-out or server change so Pi reconnects).
 */
const Kept = obj({
	home: WorkspaceId,
	server: union([McpServerId, nul()]),
	clientId: str(),
	secret: str(),
	grant: str(),
	account: union([Account, nul()]),
	version: num(),
});
type Kept = Static<typeof Kept>;

/** A sign-in with the app it came through; `userId`: whose, `null` when Slack hasn't said. */
type Held = { readonly app: SlackApp; readonly grant: Grant; readonly userId: string | null };

/** The accounts by their ids. */
export type Accounts = Readonly<Record<string, Kept>>;

const AccountsDocument = slackPlugin.document("accounts", {
	schema: obj({ accounts: map(Kept) }),
	version: 1,
	initial: () => ({ accounts: {} }),
	persist: true,
	checkpointWhen: () => true,
});

export const SignIns = slackPlugin.local("sign-ins", {
	version: 1,
	params: {},
	members: {
		/** Every account by its id. */
		accounts: map(Kept),
		/** Accounts currently waiting for the browser OAuth callback. */
		signingIn: map(obj({ active: num() })),
		/** Last reader-safe failure message per account (`""`: none). */
		problems: map(str()),
		/** Account `account` is being made in `home`. */
		add: method(obj({ account: AccountId, home: WorkspaceId })),
		/** Account `account` is gone: its MCP server goes too. Safe to repeat. */
		remove: method(obj({ account: AccountId })),
		setApp: method(obj({ account: AccountId, clientId: str(), secret: opt(str()) })),
		signIn: method(obj({ account: AccountId, origin: str() }), obj({ url: str() })),
		cancelSignIn: method(obj({ account: AccountId })),
		signOut: method(obj({ account: AccountId })),
		/** MCP server `server` of `account` was deleted: the account signs out (keeping its app config). */
		serverGone: method(obj({ account: AccountId, server: McpServerId })),
		/** Fresh bearer access token; `null` while signed out or unavailable. Refreshes single-flight when needed. */
		token: method(obj({ account: AccountId }), union([str(), nul()])),
		/** Checks the recently active conversations (or the given `channels`) for unread messages after `last_read`. */
		unreads: method(
			obj({
				account: AccountId,
				channels: opt(arr(str())),
				types: opt(str()),
				excludeArchived: opt(bool()),
				excludeMuted: opt(bool()),
				messagesPerChannel: opt(num()),
				days: opt(Days),
			}),
			UnreadsResultSchema,
		),
		/** Fetches Slack Web API read state for one conversation ID. */
		conversationInfo: method(obj({ account: AccountId, channel: str() }), ConversationReadStateSchema),
		/** Moves the user's Slack read cursor (`conversations.mark`). */
		markRead: method(obj({ account: AccountId, channel: str(), ts: str() })),
	},
});

/** How long a person has to finish authorizing on Slack. */
const SIGN_IN_MS = 10 * 60_000;

/** Access tokens with a refresh token are rotated this long before expiry. */
const EARLY_MS = 5 * 60_000;

/** A token this close to its expiry isn't sent any more: it could end on its way, which reads as signed out. */
const SPENT_MS = 5_000;

/** What an account's settings say when Slack didn't confirm that a sign-in Pi forgot has ended. */
const NOT_CANCELLED =
	"Pi has forgotten this Slack sign-in, but Slack didn't confirm it was cancelled. To be sure, remove the app in Slack.";

/** The name of `account`'s sign-in source, and the key its MCP server is made under. */
const sourceOf = (account: AccountId) => `${slackPlugin.id("account")}/${account}`;
const serverKeyOf = (account: AccountId) => `${slackPlugin.id("server")}/${account}`;

/** What each MCP server is named: its tools start `mcp__slack__` wherever it is nearest. */
const SERVER_NAME = "slack";

/** Serves `SignIns` on `host`, and contributes the accounts' sign-in sources. */
export function serveSignIns(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SignIns,
		(_params, self) => {
			const document = self.document(AccountsDocument);
			const secrets = self.get(Secrets, {});
			const things = self.get(Things, {});
			const runtime = self.registry(ServerRuntime);
			const returns = self.registry(OAuthReturnReceiver);
			const signingIn = self.writable<Record<string, { active: number }>>({});
			const problems = self.writable<Record<string, string>>({});
			const attempts = new Map<string, AbortController>();
			const lanes = new Map<string, Promise<unknown>>();

			const kept = (account: AccountId) => document.value.accounts[account];

			const setSigningIn = (account: AccountId, active: boolean) => {
				const next = { ...signingIn.value };
				if (active) next[account] = { active: 1 };
				else delete next[account];
				signingIn.set(next);
			};

			const setProblem = (account: AccountId, message: string | null) => {
				const next = { ...problems.value };
				if (message === null || message === "") delete next[account];
				else next[account] = message;
				problems.set(next);
			};

			const abortAttempt = (account: AccountId) => {
				attempts.get(account)?.abort();
				attempts.delete(account);
				setSigningIn(account, false);
			};

			/**
			 * Runs `work` strictly one after another per account, independent of caller cancellation. It may make the
			 * account's MCP server, which waits for a deletion of it under way: that deletion (`serverGone`) and a server
			 * asking for a token before there is one never wait here.
			 */
			const inLine = <T>(account: AccountId, work: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> => {
				const before = lanes.get(account) ?? Promise.resolve();
				const run = before.then(() => runtime.value.host.root(work, BACKGROUND_CONTEXT));
				lanes.set(
					account,
					run.catch(() => undefined),
				);
				return run;
			};

			/** Changes `account` as kept, if it is still there and `when` holds of it as it commits; answers whether. */
			const change = (
				account: AccountId,
				to: Partial<Kept>,
				ctx: Ctx<PiRoamPrincipal>,
				when: (now: Readonly<Kept>) => boolean = () => true,
			): Promise<boolean> =>
				self.tx(async (tx) => {
					const now = (await tx.draft(document)).accounts[account];
					if (now === undefined || !when(now)) return false;
					Object.assign(now, to);
					return true;
				}, ctx);

			const reveal = (thing: AccountId, token: string, ctx: Ctx<PiRoamPrincipal>): Promise<string> =>
				token === ""
					? Promise.resolve("")
					: withSecret(secrets, { thing, token }, (bytes) => new TextDecoder().decode(bytes), ctx);

			const keepOnly = async (thing: AccountId, ctx: Ctx<PiRoamPrincipal>) => {
				const row = kept(thing);
				if (row === undefined) return;
				const tokens = [row.secret, row.grant].filter((one) => one !== "");
				await secrets.keepOnly({ thing, tokens }, ctx);
			};

			/** The sign-in `account` holds, with its app, to end it at Slack once Pi forgot it; `undefined`: none to be had. */
			const heldBy = async (account: AccountId, ctx: Ctx<PiRoamPrincipal>): Promise<Held | undefined> => {
				const row = kept(account);
				if (row === undefined || row.grant === "") return undefined;
				try {
					const grant = JSON.parse(await reveal(account, row.grant, ctx)) as Grant;
					const clientSecret = await reveal(account, row.secret, ctx);
					return { app: { clientId: row.clientId, clientSecret }, grant, userId: row.account?.userId ?? null };
				} catch (error) {
					if (valueUnavailable(error)) return undefined;
					throw error;
				}
			};

			/**
			 * Ends a sign-in Pi no longer keeps for `account` at Slack too. Slack gives one person one token per app, so
			 * it stays while any account here is signed in as that person through the same app.
			 */
			const endAtSlack = async (account: AccountId, held: Held | undefined) => {
				if (held === undefined) return;
				const { app, grant, userId } = held;
				const used = Object.values(document.value.accounts).some(
					(row) =>
						row.grant !== "" &&
						row.clientId === app.clientId &&
						(userId === null || row.account === null || row.account.userId === userId),
				);
				if (used) return;
				try {
					await revokeGrant(app, grant);
				} catch (error) {
					if (!(error instanceof SlackError)) reportError("slack-mcp: ending a sign-in at Slack", error);
					if (kept(account) !== undefined) setProblem(account, NOT_CANCELLED);
				}
			};

			/**
			 * Keeps `grant` as `account`'s sign-in, with its MCP server, if `current` still holds as it commits and the
			 * server still exists; else leaves nothing of it. Answers whether it is kept.
			 */
			const publish = async (
				account: AccountId,
				grant: Grant,
				identity: Account,
				current: () => boolean,
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<boolean> => {
				const row = kept(account);
				if (row === undefined || !current()) return false;
				const input = { transport: { kind: "http" as const, url: mcpUrl() }, source: sourceOf(account) };
				const by = { kind: "plugin", plugin: slackPlugin.name } as const;
				const key = serverKeyOf(account);
				const { thing: server } = await makeThing(
					things,
					McpServerKind,
					{ workspace: row.home, name: SERVER_NAME, input, by, key },
					ctx,
				);
				// Read now: a deletion told while it was made left the account naming none, and this attempt made it anew.
				const named = kept(account)?.server === server;
				let done = false;
				try {
					// Name the server before the vault write so `serverGone` aborts a deletion during a first sign-in.
					if (await change(account, { server }, ctx, current)) {
						const value = new TextEncoder().encode(JSON.stringify(grant));
						const token = await secrets.put({ thing: account, value }, ctx);
						const to = {
							server,
							grant: token,
							account: identity,
							version: (kept(account)?.version ?? row.version) + 1,
						};
						done = await change(account, to, ctx, (now) => current() && now.server === server);
						// Catch a server deletion committed before `serverGone` ran.
						if (done && (await things.nameOf({ thing: server }, ctx)) === null) {
							await change(
								account,
								{
									server: null,
									grant: "",
									account: null,
									version: (kept(account)?.version ?? row.version) + 1,
								},
								ctx,
								(now) => now.server === server,
							);
							done = false;
						}
					}
				} finally {
					if (!done) {
						if (!named)
							await change(account, { server: null }, ctx, (now) => now.server === server && now.grant === "");
						// One the account doesn't name is nobody's: its deletion wouldn't find it.
						if (kept(account)?.server !== server) await things.remove({ thing: server }, ctx);
					}
					await keepOnly(account, ctx);
				}
				return done;
			};

			return {
				accounts: self.derive([document], ([{ accounts }]) => accounts),
				signingIn: self.derive([signingIn], ([value]) => value),
				problems: self.derive([problems], ([value]) => value),
				add: async ({ account, home }, ctx) => {
					await self.tx(async (tx) => {
						(await tx.draft(document)).accounts[account] = {
							home,
							server: null,
							clientId: "",
							secret: "",
							grant: "",
							account: null,
							version: 0,
						};
					}, ctx);
					return null;
				},
				remove: async ({ account }, ctx) => {
					abortAttempt(account);
					// A sign-in or refresh under way ends first, so nothing is made for the account after this.
					await inLine(account, async () => undefined);
					const held = await heldBy(account, ctx);
					const server = kept(account)?.server ?? null;
					if (server !== null && (await things.nameOf({ thing: server }, ctx)) !== null) {
						await things.remove({ thing: server }, ctx);
					}
					await self.tx(async (tx) => {
						delete (await tx.draft(document)).accounts[account];
					}, ctx);
					setProblem(account, null);
					await endAtSlack(account, held);
					return null;
				},
				setApp: ({ account, clientId, secret }) =>
					inLine(account, async (ctx) => {
						const row = kept(account);
						if (row === undefined) throw invalid("args", `slack-mcp: no account ${account}`);
						const nextId = clientId.trim();
						if (nextId === "" || !isVisibleToken(nextId)) {
							throw refusal("bad client id", messages.message("badClientId"));
						}
						const nextSecret = secret === undefined ? undefined : secret.trim();
						if (nextSecret !== undefined && (nextSecret === "" || !isVisibleToken(nextSecret))) {
							throw refusal("bad client secret", messages.message("badClientSecret"));
						}
						const idChanged = nextId !== row.clientId;
						const held = idChanged ? await heldBy(account, ctx) : undefined;
						if (idChanged || nextSecret !== undefined) abortAttempt(account);
						let secretToken = row.secret;
						if (nextSecret !== undefined) {
							secretToken = await secrets.put(
								{ thing: account, value: new TextEncoder().encode(nextSecret) },
								ctx,
							);
						} else if (idChanged) {
							secretToken = "";
						}
						const updates: Partial<Kept> = { clientId: nextId, secret: secretToken };
						if (idChanged) {
							updates.grant = "";
							updates.account = null;
							updates.version = row.version + 1;
						}
						await change(account, updates, ctx);
						await keepOnly(account, ctx);
						setProblem(account, null);
						await endAtSlack(account, held);
						return null;
					}),
				signIn: async ({ account, origin }, ctx) => {
					const row = kept(account);
					if (row === undefined) throw invalid("args", `slack-mcp: no account ${account}`);
					if (row.clientId === "" || row.secret === "") {
						throw refusal("missing Slack app credentials", messages.message("needsApp"));
					}
					const receiver = returns.value;
					if (receiver === undefined) {
						throw refusal("OAuth callback unavailable", messages.message("callbackUnavailable"));
					}
					const redirectUrl = callbackUrlFor(origin, OAUTH_CALLBACK_PATH);
					const clientSecret = await reveal(account, row.secret, ctx).catch((error: unknown) => {
						if (valueUnavailable(error)) {
							throw refusal("Slack app secret unavailable", messages.message("needsApp"));
						}
						throw error;
					});
					abortAttempt(account);
					const controller = new AbortController();
					attempts.set(account, controller);
					const app = { clientId: row.clientId, clientSecret };
					const current = () => !controller.signal.aborted;
					const { url, state, verifier } = newSignIn(app, redirectUrl);
					const { response } = receiver.expect(
						{ state, redirectUrl },
						AbortSignal.any([controller.signal, AbortSignal.timeout(SIGN_IN_MS)]),
					);
					setSigningIn(account, true);
					setProblem(account, null);
					void response
						.then(async (back) => {
							if (!current()) return;
							if (back === null) {
								setProblem(
									account,
									"Slack didn't complete the sign-in. You may have cancelled it or the app may need workspace approval.",
								);
								return;
							}
							await inLine(account, async (own) => {
								if (!current()) return;
								const grant = await exchangeCode(app, back.code, verifier, redirectUrl, controller.signal);
								let identity: Account | undefined;
								let done = false;
								try {
									identity = await whoAmI(grant, controller.signal);
									done = await publish(account, grant, identity, current, own);
								} finally {
									// Slack signed in, but nothing here keeps it.
									if (!done) await endAtSlack(account, { app, grant, userId: identity?.userId ?? null });
								}
								if (done) setProblem(account, null);
							});
						})
						.catch((error: unknown) => {
							if (controller.signal.aborted) return;
							if (error instanceof SlackError) {
								setProblem(account, error.message);
							} else {
								reportError("slack-mcp: completing sign-in", error);
								setProblem(account, "Slack couldn't complete the sign-in. Try again.");
							}
						})
						.finally(() => {
							if (attempts.get(account) === controller) {
								attempts.delete(account);
								setSigningIn(account, false);
							}
						});
					return { url };
				},
				cancelSignIn: async ({ account }) => {
					abortAttempt(account);
					// Answered once the attempt has ended, so no sign-in follows it.
					await inLine(account, async () => undefined);
					return null;
				},
				signOut: async ({ account }) => {
					abortAttempt(account);
					return inLine(account, async (ctx) => {
						const held = await heldBy(account, ctx);
						await change(account, { grant: "", account: null, version: (kept(account)?.version ?? 0) + 1 }, ctx);
						await keepOnly(account, ctx);
						setProblem(account, null);
						await endAtSlack(account, held);
						return null;
					});
				},
				serverGone: async ({ account, server }, ctx) => {
					// Repeat until the grant read before `keepOnly` is the exact grant cleared: a concurrent `freshToken`
					// inside `inLine` may rotate `grant` while `heldBy` reads the vault. Slack lets the one it replaced work
					// until it expires, so every one read ends there, also when a sign-out or the account's end came first.
					const read: (Held | undefined)[] = [];
					for (;;) {
						const row = kept(account);
						if (row?.server !== server) break;
						abortAttempt(account);
						read.push(await heldBy(account, ctx));
						const to = { server: null, grant: "", account: null, version: row.version + 1 };
						if (await change(account, to, ctx, (now) => now.server === server && now.grant === row.grant)) {
							await keepOnly(account, ctx);
							break;
						}
					}
					for (const held of read) await endAtSlack(account, held);
					return null;
				},
				token: async ({ account }) => freshToken(account),
				unreads: async ({ account, ...asked }, ctx) => {
					const token = await requireToken(account);
					return findUnreads(token, { ...asked, signal: ctx.abortSignal });
				},
				conversationInfo: async ({ account, channel }, ctx) => {
					const token = await requireToken(account);
					return getConversationReadState(token, channel, ctx.abortSignal);
				},
				markRead: async ({ account, channel, ts }, ctx) => {
					const token = await requireToken(account);
					await markConversationRead(token, channel, ts, ctx.abortSignal);
					return null;
				},
			};

			async function requireToken(account: AccountId): Promise<string> {
				const token = await freshToken(account);
				if (token === null) throw refusal("Slack account signed out", messages.message("sourceSignedOut"));
				return token;
			}

			async function freshToken(account: AccountId): Promise<string | null> {
				if ((kept(account)?.grant ?? "") === "") return null;
				return inLine(account, async (ctx) => {
					const row = kept(account);
					const held = await heldBy(account, ctx);
					if (row === undefined || held === undefined) return null;
					const { app, grant } = held;
					if (grant.refreshToken === null || !needsRefresh(grant, Date.now(), EARLY_MS)) return grant.accessToken;
					try {
						const refreshed = await refreshGrant(app, grant.refreshToken);
						const value = new TextEncoder().encode(JSON.stringify(refreshed));
						const token = await secrets.put({ thing: account, value }, ctx);
						const { expiresAt, refreshToken } = refreshed;
						const summary =
							row.account === null ? null : { ...row.account, expiresAt, hasRefresh: refreshToken !== null };
						const to = { grant: token, account: summary };
						// Its server deleted meanwhile signed it out: the renewed token ends too.
						const done = await change(account, to, ctx, (now) => now.grant === row.grant);
						await keepOnly(account, ctx);
						if (!done) {
							await endAtSlack(account, { ...held, grant: refreshed });
							return null;
						}
						setProblem(account, null);
						return refreshed.accessToken;
					} catch (error) {
						if (error instanceof SlackError && error.permanent) {
							const to = { grant: "", account: null, version: row.version + 1 };
							await change(account, to, ctx, (now) => now.grant === row.grant);
							await keepOnly(account, ctx);
							setProblem(account, error.message);
							return null;
						}
						// Judged now, not before the refresh: an ended token would read as signed out, for good; a failure
						// is one the MCP connection tries again.
						if (needsRefresh(grant, Date.now(), SPENT_MS)) throw error;
						return grant.accessToken;
					}
				});
			}
		},
		// Secrets, codes and tokens pass through its methods.
		{ untraced: true },
	);

	contribute(host, slackPlugin.id("mcp-sources"), (object) => {
		const signIns = object.get(SignIns, {});
		const accounts = object.writable<Accounts>({});
		const sources = object.writable<readonly McpSignInSource[]>([]);
		const sourceFor = (account: AccountId): McpSignInSource => ({
			source: sourceOf(account),
			maker: slackPlugin.name,
			label: messages.message("source"),
			signedOut: messages.message("sourceSignedOut"),
			url: mcpUrl,
			token: async (context) => (await signIns.token({ account }, context)) ?? undefined,
			changes: versionOf(accounts, account),
			gone: async (server, ctx) => {
				await signIns.serverGone({ account, server }, ctx);
			},
		});
		object.on(signIns.accounts, ({ value }) => {
			const before = accounts.value;
			accounts.set(value);
			// Only when an account comes or goes: Pi reconnects every server with a source when the list changes.
			const ids = Object.keys(value) as AccountId[];
			if (ids.length !== Object.keys(before).length || ids.some((account) => before[account] === undefined)) {
				sources.set(ids.map(sourceFor));
			}
		});
		object.contribute(McpSignInSources, sources);
	});
}

/** What tells Pi that `account`'s sign-in changed (sign-in, sign-out, server change), not routine token rotation. */
function versionOf(accounts: NativeWatchable<Accounts>, account: AccountId): NativeWatchable<number> {
	const of = (value: Accounts) => value[account]?.version ?? 0;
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

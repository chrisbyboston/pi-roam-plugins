// The bookmarks as this Pi keeps them, and the one place that asks X (`BookmarksStore`): the posts and their order, which
// chat is about which, the X app and the sign-in (their secrets in Pi's vault). It checks no caller: the account thing's
// ticks do.
//
// X's requests run one after another and to their end, whoever asked leaves meanwhile: a token to renew the sign-in
// with is good once, so an answer dropped on its way would end it.

import {
	BACKGROUND_CONTEXT,
	bool,
	type Ctx,
	eq,
	type FacetHost,
	int,
	invalid,
	json,
	method,
	nul,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	reportError,
	SessionId,
	str,
	ThingId,
	union,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { OAUTH_CALLBACK_PATH, OAuthReturnReceiver } from "@earendil-works/pi-roam/v1/server/auth";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { Chat, Connection, Problem } from "./contract.ts";
import { caughtUp, pageSizeFor, ranksOf, withNewest, withOlder } from "./order.ts";
import { bookmarksPlugin } from "./plugin.ts";
import { Post } from "./post.ts";
import {
	bookmarks,
	exchange,
	type Grant,
	headBookmarkId,
	newSignIn,
	RefusedRequest,
	refreshed,
	whoAmI,
	type XApp,
	XFailure,
} from "./x-client.ts";
import type { Page } from "./x-post.ts";

/** A post kept here: its place among the bookmarks (`rank`: higher is newer), or none once it is no bookmark any more. */
const Posts = bookmarksPlugin.table("posts", {
	version: 1,
	columns: { id: str(), rank: int(), bookmarked: bool(), post: json(Post, { version: 1 }) },
	key: ["id"],
	indexes: { by_rank: ["bookmarked", "rank"] },
});

const Chats = bookmarksPlugin.table("chats", {
	version: 1,
	columns: { session: SessionId, post: str() },
	key: ["session"],
});

/** The language X says a post is in, also of posts that bookmarks quote or answer. */
const Languages = bookmarksPlugin.table("languages", {
	version: 1,
	columns: { id: str(), language: str() },
	key: ["id"],
});

/**
 * Backfill state for older bookmarks:
 * - `open`: X may still have older pages (`older` is true).
 * - `suspect`: X returned no `next_token` on a full or filtered page; one later refresh with a cursor moves to `confirming`.
 * - `confirming`: a deliberate confirmation walk (`older` is true); ending again with zero new posts marks `done`.
 * - `done`: confirmed end of X's reachable bookmarks (`older` stays false across refreshes).
 */
const Backfill = oneOf("open", "suspect", "confirming", "done");

/** The X app and the sign-in; `secret` and `grant` name their values in the vault (empty: none). */
const Account = bookmarksPlugin.document("account", {
	schema: obj({
		clientId: str(),
		secret: str(),
		grant: str(),
		person: str(),
		username: str(),
		/** X's mark of where the bookmarks older than those kept here start; empty: none is known. */
		older: str(),
		/** The top bookmark ID when `older` was issued; a different top means the mutable list shifted. */
		olderAnchor: str(),
		/** Epoch ms when `older` was issued; stale cursors restart cleanly from the top instead of silently drifting. */
		olderAt: int(),
		backfill: Backfill,
		/**
		 * First previously cached bookmark ID below an unfinished incremental catch-up gap (when X omitted `next_token`
		 * before catching up to the prior unseen sequence); cleared once bridged or proved beyond X's window.
		 */
		gapAnchor: str(),
		/** Top bookmark ID at which bridging `gapAnchor` was last tried, so idle automatic probes stay at 1 item. */
		gapTriedAt: str(),
	}),
	version: 1,
	initial: () => ({
		clientId: "",
		secret: "",
		grant: "",
		person: "",
		username: "",
		older: "",
		olderAnchor: "",
		olderAt: 0,
		backfill: "open" as const,
		gapAnchor: "",
		gapTriedAt: "",
	}),
	persist: true,
	checkpointWhen: () => true,
});

export const BookmarksStore = bookmarksPlugin.local("store", {
	version: 2,
	params: {},
	members: {
		connection: Connection,
		clientId: str(),
		hasSecret: bool(),
		older: bool(),
		reading: bool(),
		problem: union([Problem, nul()]),
		posts: queries(Post, { feed: obj({}) }),
		chats: queries(Chat, { all: obj({}) }),
		post: method(obj({ id: str() }), union([Post, nul()])),
		/** The language X gave for a post, as X writes it; none for posts read before 0.2.0. */
		language: method(obj({ id: str() }), union([str(), nul()])),
		refresh: method(obj({ thing: ThingId, now: bool() })),
		readOlder: method(obj({ thing: ThingId })),
		noteChat: method(Chat),
		setApp: method(obj({ thing: ThingId, clientId: str(), secret: opt(str()) })),
		signIn: method(obj({ thing: ThingId, origin: str() }), obj({ url: str() })),
		signOut: method(obj({ thing: ThingId })),
	},
});

/** Page size for loading older bookmarks (X's maximum). */
const PAGE = 100;

/** X's documented bookmarks API window (~800 newest bookmarks). */
const API_WINDOW = 800;

/** Upper bound on pages walked in a single catch-up or backfill call (covers X's ~800 window safely). */
const MAX_WALK_PAGES = 10;

/** How long a look at what is new stands before an automatic check asks X again. */
const FRESH_MS = 60_000;

/** How long an opaque X `pagination_token` is reused across "load older" steps while the top of the list is unchanged. */
const CURSOR_TTL_MS = 30 * 60_000;

/** How long a person has to finish at X. */
const SIGN_IN_MS = 10 * 60_000;

/** A sign-in is renewed this long before its 2-hour access token runs out. */
const EARLY_MS = 5 * 60_000;

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(BookmarksStore, (_params, self) => {
		const posts = self.table(Posts);
		const chats = self.table(Chats);
		const languages = self.table(Languages);
		const account = self.document(Account);
		const secrets = self.get(Secrets, {});
		const runtime = self.registry(ServerRuntime);
		const returns = self.registry(OAuthReturnReceiver);
		const reading = self.writable(false);
		const problem = self.writable<Problem | null>(null);
		const signingIn = self.writable(false);
		let lastLook = 0;
		let appVersion = 0;
		let attempt = new AbortController();
		let line: Promise<unknown> = Promise.resolve();

		/** Runs `work` after what runs before it, to its end. */
		const inLine = <T>(work: (ctx: Ctx) => Promise<T>): Promise<T> => {
			const run = line.then(() => runtime.value.host.root(work, BACKGROUND_CONTEXT));
			line = run.catch(() => undefined);
			return run;
		};
		/** `inLine`, for a request to X: that it runs, and why it failed, show on every page. */
		const asking = (work: (ctx: Ctx) => Promise<void>): Promise<null> =>
			inLine(async (ctx) => {
				reading.set(true);
				try {
					await work(ctx);
					problem.set(null);
				} catch (error) {
					problem.set(problemOf(error));
				} finally {
					reading.set(false);
				}
				return null;
			});

		const reveal = (thing: ThingId, token: string, ctx: Ctx): Promise<string> =>
			token === ""
				? Promise.resolve("")
				: withSecret(secrets, { thing, token }, (bytes) => new TextDecoder().decode(bytes), ctx);
		/** Keeps `value` in the vault in the place of what `name` names now. */
		const keep = async (thing: ThingId, name: "secret" | "grant", value: string, ctx: Ctx) => {
			const token = value === "" ? "" : await secrets.put({ thing, value: new TextEncoder().encode(value) }, ctx);
			await account.change((draft) => {
				draft[name] = token;
			}, ctx);
			const { secret, grant } = account.value;
			await secrets.keepOnly({ thing, tokens: [secret, grant].filter((one) => one !== "") }, ctx);
		};
		const app = async (thing: ThingId, ctx: Ctx): Promise<XApp> => ({
			clientId: account.value.clientId,
			secret: await reveal(thing, account.value.secret, ctx),
		});
		const forgetGrant = (thing: ThingId, ctx: Ctx) => keep(thing, "grant", "", ctx);

		/** Runs `use` with a token X takes now, renewed first where it ran out, and once more where X refuses it early. */
		const signedIn = async <T>(thing: ThingId, use: (access: string) => Promise<T>, ctx: Ctx): Promise<T> => {
			if (account.value.grant === "") throw new XFailure({ kind: "signIn" });
			let grant = JSON.parse(await reveal(thing, account.value.grant, ctx)) as Grant;
			const renew = async () => {
				try {
					grant = await refreshed(await app(thing, ctx), grant.refresh);
				} catch (error) {
					if (error instanceof XFailure && error.problem.kind === "signIn") await forgetGrant(thing, ctx);
					throw error;
				}
				await keep(thing, "grant", JSON.stringify(grant), ctx);
			};
			const early = grant.until - EARLY_MS < Date.now();
			if (early) await renew();
			try {
				return await use(grant.access);
			} catch (error) {
				if (early || !(error instanceof XFailure) || error.problem.kind !== "signIn") throw error;
				await renew();
				return use(grant.access);
			}
		};

		const kept = async (ctx: Ctx) => {
			const ranks = new Map<string, number>();
			for await (const { id, rank } of posts.rows(feed(), ctx)) ranks.set(id, rank);
			return ranks;
		};
		/** Writes `pages`' posts and the order that `place` makes of the kept one; returns the resulting order. */
		const store = async (
			pages: readonly Page[],
			place: (order: readonly string[]) => readonly string[],
			ctx: Ctx,
		): Promise<readonly string[]> => {
			const ranks = await kept(ctx);
			const before = [...ranks.keys()];
			const order = place(before);
			const next = ranksOf(order, ranks);
			const read = new Map(pages.flatMap((page) => page.posts).map((post) => [post.id, post]));
			await self.tx(async (tx) => {
				for (const [id, rank] of next) {
					const post = read.get(id);
					if (post !== undefined) tx.put(posts, { id, rank, bookmarked: true, post });
					else if (ranks.get(id) !== rank) tx.update(posts, { id }, { rank });
				}
				for (const { languages: read } of pages)
					for (const [id, language] of read) tx.put(languages, { id, language });
				for (const id of before) if (!next.has(id)) tx.update(posts, { id }, { bookmarked: false });
			}, ctx);
			return order;
		};
		const idsOf = (pages: readonly Page[]) => pages.flatMap((page) => page.posts.map((post) => post.id));

		/**
		 * Checks X for new bookmarks since the last look. Automatic wakes (`probe: true`) first do a 1-bookmark head
		 * probe with zero expansions (`$0.001`) and stop immediately if the top bookmark ID is unchanged.
		 *
		 * Incremental looks always pass `whole: false` to `withNewest`: X can omit `meta.next_token` prematurely when a
		 * deleted post appears on a page, and older bookmarks eventually fall past X's ~800 API window, so an absent
		 * `next_token` is never proof that older cached bookmarks were deleted.
		 */
		const look = async (thing: ThingId, { probe }: { readonly probe: boolean }, ctx: Ctx) =>
			signedIn(
				thing,
				async (access) => {
					const order = [...(await kept(ctx)).keys()];
					const initial = order.length === 0;
					const gapAt = account.value.gapAnchor === "" ? -1 : order.indexOf(account.value.gapAnchor);
					const targetOrder = gapAt > 0 ? order.slice(gapAt) : order;
					if (probe && !initial) {
						const head = await headBookmarkId(access, account.value.person);
						const alreadyTriedGap = gapAt < 0 || account.value.gapTriedAt === order[0];
						if (head !== undefined && head === order[0] && alreadyTriedGap) {
							lastLook = Date.now();
							return;
						}
					}
					const pages: Page[] = [];
					let from: string | undefined;
					let lastCount = 0;
					do {
						lastCount = pageSizeFor(!initial, pages.length);
						const page = await bookmarks(access, account.value.person, { count: lastCount, from });
						pages.push(page);
						from = page.next;
					} while (
						from !== undefined &&
						!initial &&
						!caughtUp(targetOrder, idsOf(pages)) &&
						pages.length < MAX_WALK_PAGES
					);
					const seenIds = idsOf(pages);
					const caught = initial || caughtUp(targetOrder, seenIds);
					const exhaustedWindow = !caught && pages.length >= MAX_WALK_PAGES;
					const unavailable = new Set(pages.flatMap((page) => page.unavailable));
					const updated = await store(
						pages,
						(now) => withNewest(now, seenIds, { unavailable, whole: false }),
						ctx,
					);
					const newTop = updated[0] ?? "";
					const lastPage = pages.at(-1);
					const seenSet = new Set(seenIds);
					const nextGapAnchor = targetOrder.find((id) => !seenSet.has(id)) ?? "";
					await account.change((draft) => {
						if (initial) {
							draft.older = from ?? "";
							draft.olderAnchor = from === undefined ? "" : newTop;
							draft.olderAt = from === undefined ? 0 : Date.now();
							draft.backfill =
								from !== undefined
									? "open"
									: lastPage !== undefined && looksTruncated(lastPage, lastCount)
										? "suspect"
										: "done";
							draft.gapAnchor = "";
							draft.gapTriedAt = "";
						} else {
							if (newTop !== draft.olderAnchor) {
								draft.older = "";
								draft.olderAnchor = "";
								draft.olderAt = 0;
							}
							if (caught || exhaustedWindow || nextGapAnchor === "") {
								draft.gapAnchor = "";
								draft.gapTriedAt = "";
							} else {
								// Allow one subsequent automatic refresh to retry bridging a newly discovered gap; only
								// suppress unchanged-head retries after a follow-up attempt at the same head still fails.
								const sameStuckGap = draft.gapAnchor === nextGapAnchor && newTop === order[0];
								draft.gapAnchor = nextGapAnchor;
								draft.gapTriedAt = sameStuckGap ? newTop : "";
							}
							// Reopen Load older for one confirmation walk if a prior end looked truncated and X now paginates
							// again, or if the refresh walked past the entire cached list and still received a next cursor.
							if (
								from !== undefined &&
								(draft.backfill === "suspect" || (draft.backfill === "done" && seenIds.length >= order.length))
							) {
								draft.backfill = "confirming";
							}
						}
					}, ctx);
					lastLook = Date.now();
				},
				ctx,
			);

		/**
		 * The next older bookmarks. Reuses `draft.older` only while fresh and anchored to the same top bookmark ID; if
		 * stale or refused once by X, restarts cleanly from the top—reconciling all recovery pages as newest until
		 * reaching the cached sequence so multi-page new saves stay at the top—and walks at most `MAX_WALK_PAGES` pages.
		 */
		const further = (thing: ThingId, ctx: Ctx) =>
			signedIn(
				thing,
				async (access) => {
					const mode = account.value.backfill;
					if (mode === "done" || mode === "suspect") return;
					const confirming = mode === "confirming";
					const ranks = await kept(ctx);
					const initialOrder = [...ranks.keys()];
					const known = new Set(initialOrder);
					let currentTop = initialOrder[0] ?? "";
					const fresh =
						account.value.older !== "" &&
						account.value.olderAnchor === currentTop &&
						Date.now() - account.value.olderAt < CURSOR_TTL_MS;
					let from: string | undefined = fresh ? account.value.older : undefined;
					if (!fresh && account.value.older !== "") {
						await account.change((draft) => {
							draft.older = "";
							draft.olderAnchor = "";
							draft.olderAt = 0;
						}, ctx);
					}
					let reset = false;
					let recoveringFromTop = from === undefined;
					let startedFromTop = from === undefined;
					let addedAny = false;
					const seenOrder: string[] = [];
					const seenDistinct = new Set<string>();
					const unavailableCached = new Set<string>();
					const recordFromTop = (seenIds: readonly string[], unavailableIds: readonly string[]) => {
						for (const id of seenIds) {
							seenOrder.push(id);
							seenDistinct.add(id);
						}
						for (const id of unavailableIds) if (known.has(id)) unavailableCached.add(id);
					};
					const distinctAccounted = (): number => {
						let extra = 0;
						for (const id of unavailableCached) if (!seenDistinct.has(id)) extra += 1;
						return seenDistinct.size + extra;
					};
					const reachedOrderedTail = (): boolean => {
						const targetLen = Math.min(initialOrder.length, API_WINDOW);
						if (targetLen === 0) return true;
						if (distinctAccounted() >= targetLen) return true;
						// Also recognize reaching the real cached tail after a few genuine interior unbookmarks
						// (without being fooled by a single tail post re-bookmarked to the top).
						const tailStart = Math.max(0, initialOrder.length - 5);
						const tailSlice = initialOrder.slice(tailStart);
						const seenTail = seenOrder.slice(-Math.min(seenOrder.length, 20));
						return (
							distinctAccounted() >= targetLen - 10 &&
							caughtUp(initialOrder, seenOrder) &&
							tailSlice.some((id) => seenTail.includes(id))
						);
					};
					const nextBackfill = (next: string | undefined, page: Page): "open" | "suspect" | "done" => {
						if (next !== undefined) return "open";
						const reachedExtent = startedFromTop && reachedOrderedTail();
						// A confirmation walk that stops short of min(cached, 800) distinct accounted posts—even if it saw
						// a new save or a re-bookmarked tail item—must stay `suspect` so backfill can resume once X heals.
						if (confirming) {
							if (!reachedExtent) return "suspect";
							if (!addedAny) return "done";
						}
						return looksTruncated(page, PAGE) ? "suspect" : "done";
					};
					const topPages: Page[] = [];
					const flushTop = async (
						next: string | undefined,
						lastPage: Page,
						target: readonly string[],
						reached: boolean,
						exhausted: boolean,
					) => {
						const seenIds = idsOf(topPages);
						const unavailableIds = topPages.flatMap((p) => p.unavailable);
						recordFromTop(seenIds, unavailableIds);
						if (seenIds.some((id) => !known.has(id))) addedAny = true;
						const unavailable = new Set(unavailableIds);
						const updated = await store(
							topPages,
							(order) => withNewest(order, seenIds, { unavailable, whole: false }),
							ctx,
						);
						currentTop = updated[0] ?? currentTop;
						topPages.length = 0;
						const seenSet = new Set(seenIds);
						const nextGapAnchor = target.find((id) => !seenSet.has(id)) ?? "";
						await account.change((draft) => {
							draft.older = next ?? "";
							draft.olderAnchor = next === undefined ? "" : currentTop;
							draft.olderAt = next === undefined ? 0 : Date.now();
							draft.backfill = nextBackfill(next, lastPage);
							if (reached || exhausted || nextGapAnchor === "") {
								draft.gapAnchor = "";
								draft.gapTriedAt = "";
							} else {
								const sameStuckGap = draft.gapAnchor === nextGapAnchor && currentTop === initialOrder[0];
								draft.gapAnchor = nextGapAnchor;
								draft.gapTriedAt = sameStuckGap ? currentTop : "";
							}
						}, ctx);
					};
					for (let walked = 0; walked < MAX_WALK_PAGES; walked += 1) {
						let page: Page;
						try {
							page = await bookmarks(access, account.value.person, { count: PAGE, from });
						} catch (error) {
							// Reset a rejected stored cursor at most once so a broken token can never loop forever.
							if (!(error instanceof RefusedRequest) || from === undefined || reset) throw error;
							reset = true;
							from = undefined;
							recoveringFromTop = true;
							startedFromTop = true;
							seenOrder.length = 0;
							seenDistinct.clear();
							unavailableCached.clear();
							topPages.length = 0;
							await account.change((draft) => {
								draft.older = "";
								draft.olderAnchor = "";
								draft.olderAt = 0;
							}, ctx);
							continue;
						}
						const { next } = page;
						if (recoveringFromTop) {
							topPages.push(page);
							const gapAt = account.value.gapAnchor === "" ? -1 : initialOrder.indexOf(account.value.gapAnchor);
							const target = gapAt > 0 ? initialOrder.slice(gapAt) : initialOrder;
							const reached = target.length === 0 || caughtUp(target, idsOf(topPages));
							const exhausted = !reached && walked + 1 >= MAX_WALK_PAGES;
							if (!reached && next !== undefined && !exhausted) {
								from = next;
								continue;
							}
							await flushTop(next, page, target, reached, exhausted);
							recoveringFromTop = false;
							const lastKnown = page.posts.findLastIndex((post) => known.has(post.id));
							const reachedOlder = lastKnown < page.posts.length - 1;
							if (next === undefined || !reached || reachedOlder) return;
							from = next;
							continue;
						}
						const pageAdded = page.posts.some((post) => !known.has(post.id));
						if (pageAdded) addedAny = true;
						if (startedFromTop) recordFromTop(idsOf([page]), page.unavailable);
						await store([page], (order) => withOlder(order, idsOf([page])), ctx);
						await account.change((draft) => {
							draft.older = next ?? "";
							draft.olderAnchor = next === undefined ? "" : currentTop;
							draft.olderAt = next === undefined ? 0 : Date.now();
							draft.backfill = nextBackfill(next, page);
						}, ctx);
						if (next === undefined || pageAdded) return;
						from = next;
					}
				},
				ctx,
			);

		return {
			connection: self.derive([account, signingIn], ([{ clientId, grant, username }, busy]): Connection => {
				if (grant !== "") return { kind: "signedIn", username };
				if (clientId === "") return { kind: "needsApp" };
				return { kind: busy ? "signingIn" : "signedOut" };
			}),
			clientId: self.derive([account], ([{ clientId }]) => clientId),
			hasSecret: self.derive([account], ([{ secret }]) => secret !== ""),
			older: self.derive(
				[account],
				([{ grant, backfill }]) => grant !== "" && (backfill === "open" || backfill === "confirming"),
			),
			reading: self.derive([reading], ([now]) => now),
			problem: self.derive([problem], ([now]) => now),
			posts: self.queries(
				posts,
				{ map: ({ post }) => post, reads: ["post"] },
				{ feed: (_args: Record<never, never>) => feed() },
			),
			chats: self.queries(
				chats,
				{ map: ({ session, post }) => ({ session, post }), reads: ["session", "post"] },
				{ all: (_args: Record<never, never>) => query(Chats) },
			),
			post: async ({ id }, ctx) => (await posts.get({ id }, ctx))?.post ?? null,
			language: async ({ id }, ctx) => (await languages.get({ id }, ctx))?.language ?? null,
			refresh: async ({ thing, now }) => {
				const stands = () => account.value.grant === "" || (!now && Date.now() - lastLook < FRESH_MS);
				return stands() ? null : asking(async (ctx) => (stands() ? undefined : look(thing, { probe: !now }, ctx)));
			},
			readOlder: ({ thing }) => asking((ctx) => further(thing, ctx)),
			noteChat: (chat, ctx) =>
				self.tx(async (tx) => {
					tx.put(chats, chat);
					return null;
				}, ctx),
			setApp: ({ thing, clientId, secret }) =>
				inLine(async (ctx) => {
					const changed = clientId !== account.value.clientId;
					// Any change to the X app invalidates an in-flight sign-in attempt.
					if (changed || secret !== undefined) {
						appVersion += 1;
						attempt.abort();
						signingIn.set(false);
					}
					// A sign-in and secret belong to the app they were made for.
					if (changed) await forgetGrant(thing, ctx);
					if (secret !== undefined) await keep(thing, "secret", secret, ctx);
					else if (changed) await keep(thing, "secret", "", ctx);
					await account.change((draft) => {
						draft.clientId = clientId;
					}, ctx);
					return null;
				}),
			signIn: async ({ thing, origin }, ctx) => {
				const receiver = returns.value;
				if (account.value.clientId === "" || receiver === undefined)
					throw invalid("args", "bookmarks: no X app to sign in through");
				attempt.abort();
				attempt = new AbortController();
				const { signal } = attempt;
				const startedApp = appVersion;
				const mine = await app(thing, ctx);
				const redirect = `${origin}${OAUTH_CALLBACK_PATH}`;
				const { url, state, verifier } = newSignIn(mine, redirect);
				const { response } = receiver.expect(
					{ state, redirectUrl: redirect },
					AbortSignal.any([signal, AbortSignal.timeout(SIGN_IN_MS)]),
				);
				signingIn.set(true);
				problem.set(null);
				// Goes on after the call: the person is at X now.
				void response
					.then(async (back) => {
						if (signal.aborted || appVersion !== startedApp) return;
						if (back === null) return problem.set({ kind: "refused" });
						await asking(async (own) => {
							if (signal.aborted || appVersion !== startedApp) return;
							const grant = await exchange(mine, back.code, verifier, redirect).catch((error: unknown) => {
								const { detail } = problemOf(error);
								throw new XFailure({ kind: "refused", ...(detail === undefined ? {} : { detail }) });
							});
							const { id, username } = await whoAmI(grant.access);
							// Re-verify app configuration before committing in case setApp ran while exchange/whoAmI was in flight.
							if (signal.aborted || appVersion !== startedApp || account.value.clientId !== mine.clientId)
								return;
							// Another person's bookmarks: the kept ones are not theirs.
							if (account.value.person !== "" && account.value.person !== id)
								await self.tx(async (tx) => {
									for await (const { id: post } of tx.rows(posts, feed()))
										tx.update(posts, { id: post }, { bookmarked: false });
								}, own);
							const again = account.value.person === id;
							await account.change((draft) => {
								draft.person = id;
								draft.username = username;
								if (!again) {
									draft.older = "";
									draft.olderAnchor = "";
									draft.olderAt = 0;
									draft.backfill = "open";
									draft.gapAnchor = "";
									draft.gapTriedAt = "";
								}
							}, own);
							await keep(thing, "grant", JSON.stringify(grant), own);
							await look(thing, { probe: false }, own);
						});
					})
					.catch((error: unknown) => reportError("bookmarks: the sign-in to X", error))
					.finally(() => {
						if (!signal.aborted) signingIn.set(false);
					});
				return { url };
			},
			signOut: ({ thing }) =>
				inLine(async (ctx) => {
					attempt.abort();
					signingIn.set(false);
					await forgetGrant(thing, ctx);
					problem.set(null);
					return null;
				}),
		};
	});
}

const feed = () =>
	query(Posts)
		.where((row) => eq(row.bookmarked, true))
		.orderBy((row) => row.rank, "desc");

/** Whether an absent `next_token` came from a full, nearly-full, or filtered page (signs of X's short-page bug). */
function looksTruncated(page: Page, requested: number): boolean {
	return page.unavailable.length > 0 || page.posts.length >= Math.floor(requested * 0.8);
}

function problemOf(error: unknown): Problem {
	if (error instanceof XFailure) return error.problem;
	if (valueUnavailable(error)) return { kind: "signIn" };
	reportError("bookmarks: reading from X", error);
	return { kind: "other" };
}

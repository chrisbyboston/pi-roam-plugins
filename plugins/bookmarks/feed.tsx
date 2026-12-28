// The left pane: the bookmarks as X's feed, read on as the reader scrolls, first from those kept here, then from X.

import { IconButton } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	HomeIcon,
	homePath,
	navigate,
	RefreshIcon,
	SettingsIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useRef } from "react";
import type { HeldAccount } from "./account.ts";
import { Connect, ProblemNotice } from "./account-view.tsx";
import { pieceOf } from "./app-route.ts";
import styles from "./bookmarks.module.css";
import { BookmarksApp, type Chat } from "./contract.ts";
import { messages } from "./messages.ts";
import { PostView } from "./post-view.tsx";
import { ChatsIcon } from "./x-icons.tsx";

/** The address of a post's page. */
export const postPath = (id: string): string => homePath(pieceOf({ kind: "post", id }), BookmarksApp);

export function Feed({
	account,
	shown,
	live,
}: {
	readonly account: HeldAccount;
	/** The post the right pane is about. */
	readonly shown: string | undefined;
	/** The chats there still are. */
	readonly live: ReadonlySet<SessionId>;
}) {
	const { t } = useMessages(messages);
	const { connection, posts, older, reading, problem, chats } = account.data;
	const read = account.can.read;
	const feed = useRef<HTMLElement>(null);
	const refresh = useAction(account);
	const signedIn = connection.kind === "signedIn";
	const { run } = refresh;
	const look = (now: boolean) => {
		// Refresh takes the reader to the latest save. A background check never interrupts their reading.
		if (now) feed.current?.scrollTo({ top: 0 });
		return run(async (ctx) => read?.refresh({ now }, ctx));
	};
	// What was bookmarked since: asked for as the feed opens, and as the reader comes back to it.
	const lookNow = useRef(look);
	lookNow.current = look;
	useEffect(() => {
		if (!signedIn) return;
		const visible = () => document.visibilityState === "visible" && void lookNow.current(false);
		visible();
		document.addEventListener("visibilitychange", visible);
		return () => document.removeEventListener("visibilitychange", visible);
	}, [signedIn]);
	const counts = useMemo(() => countsOf(chats.rows, live), [chats, live]);
	const empty = posts.rows.length === 0;
	return (
		<section aria-label={t("app")} className={styles.feed} data-bookmarks-feed="" ref={feed}>
			<header className={styles.feedHead}>
				<IconButton aria-label={t("home")} hierarchy="tertiary" onClick={() => navigate(homePath([]))}>
					<HomeIcon />
				</IconButton>
				<div className={styles.feedTitle}>
					<h1>{t("app")}</h1>
					{signedIn ? <span className={styles.quiet}>{t("saveOrder", connection.username)}</span> : null}
				</div>
				{signedIn ? (
					<IconButton
						aria-label={t("refresh")}
						data-bookmarks-refresh=""
						disabled={reading}
						hierarchy="tertiary"
						onClick={() => look(true)}
					>
						<RefreshIcon className={reading ? styles.turning : undefined} />
					</IconButton>
				) : null}
				<IconButton
					aria-label={t("settings")}
					hierarchy="tertiary"
					onClick={() => navigate(homePath(pieceOf({ kind: "account" }), BookmarksApp))}
				>
					<SettingsIcon />
				</IconButton>
			</header>
			{!signedIn && empty ? (
				<Connect account={account} />
			) : (
				<>
					{problem === null ? null : (
						<ProblemNotice onAgain={signedIn ? () => void look(true) : undefined} problem={problem} />
					)}
					<ErrorLine text={refresh.error} />
					{posts.rows.map((post) => (
						<PostView
							foot={<ChatsMark count={counts.get(post.id) ?? 0} />}
							href={postPath(post.id)}
							key={post.id}
							post={post}
							shown={post.id === shown}
						/>
					))}
					{posts.moreAfter || older ? (
						<Further account={account} key={posts.rows.length} stopped={problem !== null && !posts.moreAfter} />
					) : (
						<p className={styles.end}>{reading ? t("loading") : t(empty ? "noneYet" : "end")}</p>
					)}
				</>
			)}
		</section>
	);
}

/** The feed's foot: once near the screen, it asks for what comes next. */
function Further({ account, stopped }: { readonly account: HeldAccount; readonly stopped: boolean }) {
	const { t } = useMessages(messages);
	const { posts, reading } = account.data;
	const read = account.can.read;
	const { run, error } = useAction(account);
	const foot = useRef<HTMLParagraphElement>(null);
	const here = posts.moreAfter;
	const idle = !stopped && (here || !reading);
	useEffect(() => {
		const element = foot.current;
		if (element === null || read === undefined || !idle) return;
		const near = new IntersectionObserver(
			([entry]) => {
				if (entry?.isIntersecting === true)
					void run((ctx) => (here ? read.more({}, ctx) : read.readOlder({}, ctx)));
			},
			{ root: element.closest("[data-bookmarks-feed]"), rootMargin: "1200px" },
		);
		near.observe(element);
		return () => near.disconnect();
	}, [read, here, idle, run]);
	return (
		<>
			<ErrorLine text={error} />
			<p className={styles.end} data-bookmarks-further="" ref={foot}>
				{stopped ? "" : t("loadingMore")}
			</p>
		</>
	);
}

function ChatsMark({ count }: { readonly count: number }) {
	const { t } = useMessages(messages);
	return count === 0 ? null : (
		<span className={styles.chatsMark} data-chats={count} title={t("chatsAbout", count)}>
			<ChatsIcon />
			{count}
		</span>
	);
}

function countsOf(chats: readonly Chat[], live: ReadonlySet<SessionId>): ReadonlyMap<string, number> {
	const counts = new Map<string, number>();
	for (const { post, session } of chats) if (live.has(session)) counts.set(post, (counts.get(post) ?? 0) + 1);
	return counts;
}

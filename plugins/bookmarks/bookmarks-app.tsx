// The Bookmarks app: X's feed of the person's bookmarks at the left, and at the right what a press on a post opens, a new
// chat holding that post, or a chat about it. On a phone, one of them at a time.

import { IconButton } from "@earendil-works/elanor-react";
import { type ChildRow, type EpochMs, PI_WORKSPACE, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AppCannotShow,
	type AppProps,
	ArrowBackIcon,
	CloseIcon,
	ErrorLine,
	homePath,
	navigate,
	useAction,
	useLinks,
	useMessages,
	useNarrowViewport,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useChrome } from "@earendil-works/pi-roam/v1/web/chrome";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { markOf, SessionMark, type SessionStatus, TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type HeldAccount, useAccount } from "./account.ts";
import { AccountForm } from "./account-view.tsx";
import type { AppRoute } from "./app-route.ts";
import styles from "./bookmarks.module.css";
import { BookmarksApp, BookmarksLibrary } from "./contract.ts";
import { Feed, postPath } from "./feed.tsx";
import { MediaUrls } from "./media-urls.tsx";
import { messages } from "./messages.ts";
import { NewChat, type Place } from "./new-chat.tsx";
import type { Post } from "./post.ts";
import { Translations } from "./translate-view.tsx";

const PLACE_READ = ["info", "children"] as const;

/** A chat about a post, as the lists show it. */
type ChatRow = {
	readonly session: SessionId;
	readonly name: string;
	readonly touchedAt: EpochMs;
	readonly status: SessionStatus;
};

export function BookmarksAppView({ root, path, focus, route }: AppProps<AppRoute>) {
	useChrome(false);
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const account = useAccount();
	const pi = useWorkspace(PI_WORKSPACE, PLACE_READ);
	const libraryRow =
		pi.kind === "ready"
			? pi.held.data.children.rows.find(
					(row) => row.kind === BookmarksLibrary.name && row.presence.kind === "present",
				)
			: undefined;
	const library = useWorkspace(libraryRow?.workspace, PLACE_READ);
	const chats = useMemo(() => (library.kind === "ready" ? chatsIn(library.held.data.children.rows) : []), [library]);
	const live = useMemo(() => new Set(chats.map((chat) => chat.session)), [chats]);

	const last = path.at(-1);
	const session =
		focus?.kind === "workspace" && last?.kind === SessionWorkspace.name ? sessionOf(focus.workspace) : undefined;
	if (root === null && focus !== null && session === undefined && last?.kind !== BookmarksLibrary.name)
		return <AppCannotShow app={BookmarksApp} target={focus} />;
	if (pi.kind === "failed") return <ErrorLine text={pi.error} />;
	if (account.kind === "failed") return <ErrorLine text={account.error} />;
	if (account.kind === "unavailable") return <p className={styles.blank}>{t("askAdmin")}</p>;
	if (account.kind === "loading" || pi.kind !== "ready") return <p className={styles.blank}>{t("loading")}</p>;

	const { held } = account;
	const about = new Map(held.data.chats.rows.map((chat) => [chat.session, chat.post]));
	const at: AppRoute = session === undefined ? route.value : { kind: "none" };
	const shown = session === undefined ? (at.kind === "post" ? at.id : undefined) : about.get(session);
	const place: Place = {
		pi: pi.held.data.info.workspace,
		piMake: pi.held.can.make,
		library: libraryRow?.workspace,
		libraryMake: library.kind === "ready" ? library.held.can.make : undefined,
	};
	const open = session !== undefined || at.kind !== "none";
	return (
		<MediaUrls read={held.can.read}>
			<Translations read={held.can.read}>
				<div className={styles.app} data-bookmarks-app="">
					{/* On a phone the feed stays, hidden, so that Back finds it where it was. */}
					<div className={styles.left} hidden={narrow && open}>
						<Feed account={held} live={live} shown={shown} />
					</div>
					{narrow && !open ? null : (
						<main className={styles.right}>
							{session !== undefined ? (
								<>
									{narrow ? (
										<PaneHead
											onLeave={() => navigate(shown === undefined ? home() : postPath(shown))}
											title={t("sessionName")}
										/>
									) : null}
									<div className={styles.session}>
										<SessionFrame session={session} />
									</div>
								</>
							) : at.kind === "account" ? (
								<>
									<PaneHead onLeave={() => navigate(home())} title={t("accountTitle")} />
									<div className={styles.scroll}>
										<div className={styles.settings}>
											<AccountForm account={held} />
										</div>
									</div>
								</>
							) : at.kind === "post" ? (
								<PostPane about={about} account={held} chats={chats} id={at.id} key={at.id} place={place} />
							) : (
								<div className={styles.scroll}>
									<div className={styles.start}>
										<p>{t("pickPost")}</p>
										<Chats chats={chats} title={t("chats")} />
									</div>
								</div>
							)}
						</main>
					)}
				</div>
			</Translations>
		</MediaUrls>
	);
}

const home = () => homePath([], BookmarksApp);

/** The right pane's head: what it shows, and the way back to the feed. */
function PaneHead({ title, onLeave }: { readonly title: string; readonly onLeave: () => void }) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	return (
		<header className={styles.paneHead}>
			{narrow ? (
				<IconButton aria-label={t("back")} data-bookmarks-back="" hierarchy="tertiary" onClick={onLeave}>
					<ArrowBackIcon />
				</IconButton>
			) : null}
			<h2>{title}</h2>
			{narrow ? null : (
				<IconButton aria-label={t("close")} hierarchy="tertiary" onClick={onLeave}>
					<CloseIcon />
				</IconButton>
			)}
		</header>
	);
}

function PostPane({
	id,
	account,
	place,
	chats,
	about,
}: {
	readonly id: string;
	readonly account: HeldAccount;
	readonly place: Place;
	readonly chats: readonly ChatRow[];
	readonly about: ReadonlyMap<SessionId, string>;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const post = usePost(account, id);
	const mine = useMemo(() => chats.filter((chat) => about.get(chat.session) === id), [chats, about, id]);
	let pane: ReactNode;
	if (post === undefined) pane = <p className={styles.blank}>{t("loading")}</p>;
	else if (post === null) pane = <p className={styles.blank}>{t("postGone")}</p>;
	else
		pane = (
			<NewChat
				account={account}
				chats={<Chats chats={mine} title={t("chats")} />}
				onStarted={(session) =>
					links.open({ kind: "workspace", workspace: session }, { kind: "app", app: BookmarksApp })
				}
				place={place}
				post={post}
			/>
		);
	return (
		<>
			<PaneHead onLeave={() => navigate(home())} title={t("sessionName")} />
			{pane}
		</>
	);
}

/**
 * The post `id` as the pane opened with it: a refresh that changes its counts must not touch the message being written.
 * From the feed where it shows it, else asked for; `null`: none is kept here.
 */
function usePost(account: HeldAccount, id: string): Post | null | undefined {
	const [post, setPost] = useState<Post | null | undefined>(() =>
		account.data.posts.rows.find((one) => one.id === id),
	);
	const { overlap } = useAction(account);
	const read = useRef(account.can.read);
	read.current = account.can.read;
	const missing = post === undefined;
	useEffect(() => {
		if (!missing) return;
		let current = true;
		void overlap(async (ctx) => (await read.current?.post({ id }, ctx)) ?? null).then((found) => {
			if (current) setPost(found.kind === "done" ? found.value : null);
		});
		return () => {
			current = false;
		};
	}, [missing, id, overlap]);
	return post;
}

function chatsIn(rows: readonly ChildRow[]): readonly ChatRow[] {
	return rows
		.flatMap((row) =>
			row.kind === SessionWorkspace.name && row.presence.kind === "present"
				? [
						{
							session: sessionOf(row.workspace),
							name: row.name,
							touchedAt: row.presence.touchedAt,
							status: markOf(row.presence),
						},
					]
				: [],
		)
		.sort((a, b) => b.touchedAt - a.touchedAt);
}

/** Chats, the last used first, each a link to it. */
function Chats({ chats, title }: { readonly chats: readonly ChatRow[]; readonly title: string }) {
	const links = useLinks();
	if (chats.length === 0) return null;
	return (
		<nav aria-label={title} className={styles.chats} data-bookmarks-chats={chats.length}>
			<h3>{title}</h3>
			<ul>
				{chats.map(({ session, name, touchedAt, status }) => (
					<li key={session}>
						<a
							data-chat={session}
							href={links.href({ kind: "workspace", workspace: session }, { kind: "app", app: BookmarksApp })}
						>
							<span>{name}</span>
							<SessionMark status={status} />
							<TimeAgo at={touchedAt} className={styles.quiet} />
						</a>
					</li>
				))}
			</ul>
		</nav>
	);
}

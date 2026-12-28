// What opens beside a lesson: a file its words name, the steps of an answer, a thing. The lesson provides the area every
// part of the transcript opens in (`SessionSideProvider`); without one a press on a file's chip does nothing. On a wide
// screen a pane at the right, on a phone a page over the lesson that Back closes; a lesson that is in a pane itself has
// no room for another, so there it covers the lesson. Nothing opens unasked: a visual stays among the words.

import { IconButton, Skeleton } from "@earendil-works/elanor-react";
import type { SessionId, ThingId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ArrowBackIcon,
	CloseIcon,
	ErrorLine,
	HostedView,
	NotAvailable,
	type OnPiece,
	type SidePartToken,
	useMessages,
	useMessageText,
	useNames,
	useNarrowViewport,
	useRegistry,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import {
	type SessionPart,
	SessionParts,
	type SessionSide,
	SessionSideProvider,
	type SideOpenOptions,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSeenThing } from "./inline-item.tsx";
import styles from "./learn.module.css";
import { messages } from "./messages.ts";
import { moved, opened, type SideView, type SideViews } from "./side-views.ts";

type Entry = Extract<SessionPart, { readonly slot: "side" }>;

const PAGE = "side";
const NONE: SideViews = [];

/** `children` (the lesson) with what it opens beside it (`covers`: over it); `onOpen` hears whether anything is. */
export function LessonSide({
	session,
	conversation,
	covers,
	onOpen,
	children,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey | undefined;
	readonly covers: boolean;
	readonly onOpen: ((open: boolean) => void) | undefined;
	readonly children: ReactNode;
}) {
	const narrow = useNarrowViewport();
	const parts = useRegistry(SessionParts);
	const entries = useMemo(() => (parts ?? []).filter((part): part is Entry => part.slot === "side"), [parts]);
	const known = useRef(entries);
	useLayoutEffect(() => {
		known.current = entries;
	}, [entries]);
	const [views, setViews] = useState(NONE);
	const area = useId();
	const side = useMemo<SessionSide>(
		() => ({
			area,
			open: (target: SidePartToken<unknown> | ThingId, value?: unknown, options?: SideOpenOptions) => {
				if (typeof target === "string") {
					// The overload for a thing: its options are the second argument.
					if ((value as SideOpenOptions | undefined)?.focus === false) return;
					setViews((now) => opened(now, { kind: "thing", thing: target }, false));
					return;
				}
				const entry = known.current.find((each) => each.part === target.part);
				if (entry === undefined || options?.focus === false) return;
				const piece = value === undefined ? [] : entry.pieceOf(value);
				const view: SideView = { kind: "part", part: entry.part, piece, pending: options?.pending === true };
				setViews((now) => opened(now, view, entry.tabs === "each"));
			},
		}),
		[area],
	);

	const open = views.length > 0;
	useLayoutEffect(() => onOpen?.(open), [open, onOpen]);
	useEffect(() => () => onOpen?.(false), [onOpen]);

	// A phone's page is a sheet, so Back closes it. Unfolding ends the sheet and keeps what it showed.
	const sheet = useSheet();
	const widening = useRef(false);
	const page = sheet.isOpen(PAGE);
	useEffect(() => {
		if (narrow && open) {
			sheet.open(PAGE, {
				ended: () => {
					if (!widening.current) setViews(NONE);
					widening.current = false;
				},
			});
		} else if (!narrow && page) {
			widening.current = true;
			sheet.close();
		}
	}, [narrow, open, page, sheet]);
	const close = useCallback(() => (page ? sheet.close() : setViews(NONE)), [page, sheet]);

	const shown = views.at(-1);
	const over = narrow || covers;
	return (
		<SessionSideProvider value={side}>
			<div className={styles.lessonArea}>
				<div className={styles.lesson} inert={over && open}>
					{children}
				</div>
				{shown === undefined ? null : (
					<SidePane
						back={views.length > 1 ? () => setViews((now) => now.slice(0, -1)) : undefined}
						close={close}
						conversation={conversation}
						entry={shown.kind === "part" ? entries.find((each) => each.part === shown.part) : undefined}
						over={over}
						onPiece={(piece, how) => {
							if (shown.kind !== "part") return;
							const each = entries.find((entry) => entry.part === shown.part)?.tabs === "each";
							setViews((now) =>
								each && how === "push" ? opened(now, { ...shown, piece }, true) : moved(now, piece),
							);
						}}
						session={session}
						view={shown}
					/>
				)}
			</div>
		</SessionSideProvider>
	);
}

/** The view shown, under a bar with its name: Back to the one before it, Close (over the lesson, one arrow does both). */
function SidePane({
	view,
	entry,
	session,
	conversation,
	over,
	back,
	close,
	onPiece,
}: {
	readonly view: SideView;
	readonly entry: Entry | undefined;
	readonly session: SessionId;
	readonly conversation: ConversationKey | undefined;
	readonly over: boolean;
	readonly back: (() => void) | undefined;
	readonly close: () => void;
	readonly onPiece: OnPiece;
}) {
	const { t } = useMessages(messages);
	const text = useMessageText();
	const [thingName, setThingName] = useState<string>();
	const title =
		view.kind === "thing"
			? thingName
			: entry === undefined
				? undefined
				: (entry.tabTitle(view.piece) ?? text(entry.title));
	const leave = over ? (back ?? close) : back;
	return (
		<section aria-label={title} className={styles.side} data-learn-side="" data-over={over ? "" : undefined}>
			<header className={styles.sideBar}>
				{leave === undefined ? null : (
					<IconButton aria-label={t("back")} className={styles.sideBtn} hierarchy="tertiary" onClick={leave}>
						<ArrowBackIcon />
					</IconButton>
				)}
				<span className={styles.sideTitle}>{title}</span>
				{over ? null : (
					<IconButton aria-label={t("close")} className={styles.sideBtn} hierarchy="tertiary" onClick={close}>
						<CloseIcon />
					</IconButton>
				)}
			</header>
			<div className={styles.sideBody}>
				{view.kind === "thing" ? (
					<SideThing key={view.thing} onName={setThingName} session={session} thing={view.thing as ThingId} />
				) : entry === undefined ? (
					<NotAvailable />
				) : conversation === undefined ? (
					<Skeleton />
				) : (
					<entry.component
						conversation={conversation}
						key={entry.part}
						onPiece={onPiece}
						piece={view.piece}
						session={session}
					/>
				)}
			</div>
		</section>
	);
}

function SideThing({
	session,
	thing,
	onName,
}: {
	readonly session: SessionId;
	readonly thing: ThingId;
	readonly onName: (name: string | undefined) => void;
}) {
	const seen = useSeenThing(session, thing);
	const names = useNames();
	const name = seen.kind === "ready" ? names.thing(seen.row.kind, seen.row.name) : undefined;
	useLayoutEffect(() => onName(name), [name, onName]);
	const [piece, setPiece] = useState<readonly string[]>([]);
	switch (seen.kind) {
		case "loading":
			return <Skeleton />;
		case "unavailable":
			return <NotAvailable />;
		case "failed":
			return <ErrorLine text={seen.error} />;
		case "ready":
			return (
				<HostedView onPiece={setPiece} piece={piece} target={{ kind: "thing", workspace: seen.workspace, thing }} />
			);
	}
}

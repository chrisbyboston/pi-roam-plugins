// Inline multimedia `ThingItem` replacement for Learn:
// - Inside Learn: embeds `pi.html-widgets.widget` and `pi.canvas.board` directly inline in the
//   reading flow (Distill.pub / explorable-explanation style), framed by a slim header with
//   Full screen. A widget is as tall as its content (`fit-height.ts`); a board, which has no edge, or a widget
//   whose height isn't known, has a fixed box with Expand/Compact.
// - Outside Learn (Coding, etc.): renders the standard compact `FileCard` row unchanged.

import { FileCard, IconButton, Tooltip } from "@earendil-works/elanor-react";
import type { KindName, ManagedRow, ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ThingPlace } from "@earendil-works/pi-roam/v1";
import { BoardKind } from "@earendil-works/pi-roam/v1/canvas";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import {
	AutoAwesomeIcon,
	CompressIcon,
	DrawIcon,
	ErrorLine,
	type Hold,
	HostedView,
	locatedThing,
	navigate,
	OpenInFullIcon,
	OpenInNewIcon,
	useHeld,
	useKindIcon,
	useLinks,
	useLocate,
	useMessages,
	useNames,
} from "@earendil-works/pi-roam/v1/web";
import { type ThingItemProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { fitted, MEASURE, SIZE_CHANNEL, UNFIT, WIDGET_CHANNEL } from "./fit-height.ts";
import styles from "./learn.module.css";
import { useLearnInline } from "./learn-context.ts";
import { messages } from "./messages.ts";

const PLACE = ["workspace"] as const;

type Located = ReturnType<typeof useLocate>;

type Seen =
	| { readonly kind: "loading" }
	| { readonly kind: "unavailable" }
	| { readonly kind: "failed"; readonly error: string }
	| { readonly kind: "ready"; readonly workspace: WorkspaceId; readonly row: ManagedRow };

function usable(row: ManagedRow | undefined): row is ManagedRow {
	return row?.letIn === true && !row.hidden;
}

function seenFrom(
	place: Hold<typeof ThingPlace, typeof PLACE>,
	home: WorkspaceId | undefined,
	fromHome: Located,
	session: WorkspaceId,
	fromSession: Located,
): Seen {
	if (place.kind === "loading") return { kind: "loading" };
	if (place.kind === "failed") return place;
	if (home !== undefined) {
		if (fromHome.kind === "loading") return { kind: "loading" };
		if (fromHome.kind === "failed") return fromHome;
		const homeRow = locatedThing(fromHome);
		if (usable(homeRow)) return { kind: "ready", workspace: home, row: homeRow };
	}
	if (fromSession.kind === "loading") return { kind: "loading" };
	if (fromSession.kind === "failed") return fromSession;
	const sessionRow = locatedThing(fromSession);
	return usable(sessionRow) ? { kind: "ready", workspace: session, row: sessionRow } : { kind: "unavailable" };
}

function isVisualKind(kind: KindName): boolean {
	return kind === WidgetKind.name || kind === BoardKind.name;
}

/** `thing` where it lives, else as `session` sees it. */
export function useSeenThing(session: WorkspaceId, thing: ThingId): Seen {
	const place = useHeld(ThingPlace, { thing }, PLACE);
	const home = place.kind === "ready" && place.held.data.workspace !== "" ? place.held.data.workspace : undefined;
	const fromHome = useLocate(home === undefined ? undefined : { kind: "thing", workspace: home, thing });
	const refused =
		place.kind === "unavailable" ||
		(place.kind === "ready" &&
			(home === undefined ||
				(fromHome.kind !== "loading" && fromHome.kind !== "failed" && !usable(locatedThing(fromHome)))));
	const fromSession = useLocate(refused ? { kind: "thing", workspace: session, thing } : undefined);
	return seenFrom(place, home, fromHome, session, fromSession);
}

export function LearnThingItem({ session, thing, said, unseen }: ThingItemProps) {
	const inline = useLearnInline();
	const seen = useSeenThing(session, thing);

	switch (seen.kind) {
		case "loading":
			return null;
		case "unavailable":
			return <UnavailableCard unseen={unseen} />;
		case "failed":
			return <ErrorLine text={seen.error} />;
		case "ready": {
			const target = { workspace: seen.workspace, thing };
			if (inline && isVisualKind(seen.row.kind)) {
				return <InlineVisualEmbed kind={seen.row.kind} name={seen.row.name} target={target} />;
			}
			return <CompactCard kind={seen.row.kind} name={seen.row.name} said={said} target={target} />;
		}
	}
}

/** The heights widgets last had, by widget and frame width, so a row drawn again on scroll starts at its size. */
const HEIGHTS = new Map<string, number>();

/** The height of the widget in `box` as its frame reports it (`fit-height.ts`); `undefined`: not known, or a board. */
function useFitHeight(box: RefObject<HTMLDivElement | null>, thing: ThingId, widget: boolean): number | undefined {
	const fit = useRef(UNFIT);
	const [height, setHeight] = useState<number>();
	useLayoutEffect(() => {
		if (!widget) return;
		const key = () => `${thing}/${box.current?.clientWidth ?? 0}`;
		setHeight(HEIGHTS.get(key()));
		const heard = (event: MessageEvent) => {
			const frame = box.current?.querySelector<HTMLIFrameElement>("iframe[data-html-widgets-frame]")?.contentWindow;
			if (!frame || event.source !== frame) return;
			const message = event.data as { channel?: unknown; kind?: unknown; height?: unknown } | null;
			if (message?.channel === WIDGET_CHANNEL && message.kind === "ready") {
				fit.current = UNFIT;
				frame.postMessage({ channel: WIDGET_CHANNEL, kind: "run", id: SIZE_CHANNEL, code: MEASURE }, "*");
			}
			if (message?.channel !== SIZE_CHANNEL) return;
			fit.current = fitted(fit.current, message.height, performance.now());
			if (fit.current.height === undefined) return;
			HEIGHTS.set(key(), fit.current.height);
			setHeight(fit.current.height);
		};
		window.addEventListener("message", heard);
		return () => window.removeEventListener("message", heard);
	}, [box, thing, widget]);
	return height;
}

function InlineVisualEmbed({
	kind,
	name,
	target,
}: {
	readonly kind: KindName;
	readonly name: string;
	readonly target: { readonly workspace: WorkspaceId; readonly thing: ThingId };
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const [tall, setTall] = useState(false);
	const isWidget = kind === WidgetKind.name;
	const box = useRef<HTMLDivElement>(null);
	const height = useFitHeight(box, target.thing, isWidget);

	return (
		<div
			className={styles.inlineVisual}
			data-learn-inline-visual={target.thing}
			data-tall={tall ? "true" : undefined}
		>
			<div className={styles.inlineVisualHead}>
				<div className={styles.inlineVisualTitle}>
					<span className={styles.inlineVisualIcon} aria-hidden="true">
						{isWidget ? <AutoAwesomeIcon /> : <DrawIcon />}
					</span>
					<span className={styles.inlineVisualName}>{name}</span>
				</div>
				<div className={styles.inlineVisualActions}>
					{height !== undefined ? null : (
						<button
							type="button"
							className={styles.inlineVisualBtn}
							aria-label={tall ? t("compactVisual") : t("expandVisual")}
							onClick={() => setTall((v) => !v)}
						>
							{tall ? <CompressIcon /> : <OpenInFullIcon />}
						</button>
					)}
					<button
						type="button"
						className={styles.inlineVisualBtn}
						aria-label={t("openFull")}
						onClick={() => links.open({ kind: "thing", ...target })}
					>
						<OpenInNewIcon />
					</button>
				</div>
			</div>
			<div
				className={styles.inlineVisualBody}
				data-learn-fit={height}
				ref={box}
				style={height === undefined ? undefined : { blockSize: height }}
			>
				<HostedView key={target.thing} target={{ kind: "thing", ...target }} piece={[]} onPiece={() => {}} />
			</div>
		</div>
	);
}

function CompactCard({
	name,
	kind,
	said,
	target,
}: {
	readonly name: string;
	readonly kind: KindName;
	readonly said: string;
	readonly target: { readonly workspace: WorkspaceId; readonly thing: ThingId };
}) {
	const { t } = useMessages(messages);
	const title = useNames().thing(kind, name);
	const Icon = useKindIcon()(kind);
	const side = useSessionSide();
	const links = useLinks();
	const href = side === undefined ? links.href({ kind: "thing", ...target }) : undefined;
	const open = () => side?.open(target.thing);
	return (
		<FileCard.Root data-things-shown={target.thing}>
			<FileCard.Icon>
				<Icon />
			</FileCard.Icon>
			<FileCard.Title
				render={
					href === undefined ? (
						<button onClick={open} type="button" />
					) : (
						// biome-ignore lint/a11y/useAnchorContent: Elanor's FileCard.Title renders the thing's name inside it.
						<a href={href} />
					)
				}
			>
				{title}
			</FileCard.Title>
			<FileCard.Description>{said}</FileCard.Description>
			<FileCard.Actions>
				<Tooltip.Root>
					<Tooltip.Trigger
						render={
							<IconButton
								aria-label={t("openThing", title)}
								data-things-shown-open=""
								hierarchy="tertiary"
								onClick={href === undefined ? open : () => navigate(href)}
							>
								<OpenInFullIcon />
							</IconButton>
						}
					/>
					<Tooltip.Portal>
						<Tooltip.Positioner>
							<Tooltip.Popup>{t("openThing", title)}</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
			</FileCard.Actions>
		</FileCard.Root>
	);
}

function UnavailableCard({ unseen }: { readonly unseen: string }) {
	const { t } = useMessages(messages);
	return (
		<FileCard.Root data-things-shown-unavailable="">
			<FileCard.Title>{unseen}</FileCard.Title>
			<FileCard.Description>{t("notAvailable")}</FileCard.Description>
		</FileCard.Root>
	);
}

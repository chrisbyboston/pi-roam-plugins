// Learn's sidebar, on the plan of Coding's: New, Search, the lessons and their Archive above a foot with Home, Collapse
// and Settings. Beside the page on a wide screen, where it collapses to icons; on a phone a drawer, opened by ☰ or a swipe.
// The rows are Coding's own (`RailRowView` over `rail-model.ts`).

import { Button, Drawer, IconButton, Sidebar, SideNavigation, Tooltip } from "@earendil-works/elanor-react";
import { type ArchivedRow, bool, type ChildRow, type Context, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ArchiveIcon,
	ConfirmSheet,
	DeleteIcon,
	DockToRightIcon,
	ErrorLine,
	HomeIcon,
	homePath,
	KeyboardArrowDownIcon,
	navigate,
	plugin,
	SettingsIcon,
	type Sheet,
	useAction,
	useArchived,
	useLinks,
	useMessages,
	usePageSlot,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { RailRowView, useDrawerSwipe } from "@earendil-works/pi-roam/v1/web/coding";
import { CommandMenuButton } from "@earendil-works/pi-roam/v1/web/commands";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useState } from "react";
import { LearnApp } from "./contract.ts";
import styles from "./learn-rail.module.css";
import { messages } from "./messages.ts";
import { useStartPath } from "./own-place.ts";
import { lessonRow, useLessonModel } from "./rail-model.ts";

const INFO = ["info"] as const;
const IN_LEARN = { kind: "app", app: LearnApp } as const;
const ARCHIVE_IN_LEARN = { screen: LearnApp } as const;

/** Whether the person collapsed the sidebar, on this device. */
const Collapsed = plugin("chrisbyboston.learn").pageSlot("sidebar-collapsed", {
	initial: false,
	stored: { version: 1, schema: bool() },
});

/** The sidebar's collapsed state and its change. */
export function useRailCollapsed() {
	return usePageSlot(Collapsed);
}

/** The drawer's sheet id: a sheet, so Back closes it. */
export const DRAWER = "lessons";

type RailProps = {
	/** The place the library is in. */
	readonly parent: WorkspaceId | undefined;
	readonly library: WorkspaceId | undefined;
	/** The present lessons, newest first; `undefined` until read. */
	readonly lessons: readonly ChildRow[] | undefined;
	readonly shown: WorkspaceId | undefined;
	readonly error: string | undefined;
	/** The drawer's sheet. */
	readonly sheet: Sheet;
};

/** The sidebar beside the page. */
export function LearnSidebar({
	collapsed,
	setCollapsed,
	...props
}: RailProps & { readonly collapsed: boolean; readonly setCollapsed: (collapsed: boolean) => void }) {
	const { t } = useMessages(messages);
	const startPath = useStartPath();
	const toggle = (
		<RailIcon label={t(collapsed ? "expandRail" : "collapseRail")} side={collapsed ? "inline-end" : "top"}>
			{(label) => (
				<Sidebar.Trigger
					aria-expanded={!collapsed}
					aria-label={label}
					// biome-ignore lint/a11y/useValidAriaValues: undefined takes Elanor's pressed state off; aria-expanded says it.
					aria-pressed={undefined}
					className={styles.collapse}
					data-learn-rail-collapse=""
				>
					<DockToRightIcon aria-hidden="true" />
				</Sidebar.Trigger>
			)}
		</RailIcon>
	);
	return (
		<Sidebar.Root
			className={styles.sidebar}
			collapsed={collapsed}
			onCollapsedChange={setCollapsed}
			render={<aside aria-label={t("chats")} data-learn-sidebar="" />}
		>
			{collapsed ? (
				<div className={styles.compactTop}>
					<IconAction
						icon={<AddIcon />}
						label={t("newChat")}
						onClick={() => navigate(startPath)}
						side="inline-end"
					/>
					<CommandMenuButton tipSide="inline-end" />
				</div>
			) : null}
			{/* Collapsed, the list is hidden, not gone: it keeps its place and what it holds. */}
			<div className={styles.content}>
				<Sidebar.Content>
					<LearnRail {...props} />
				</Sidebar.Content>
			</div>
			<Sidebar.Footer>
				<RailFoot collapsed={collapsed} parent={props.parent}>
					{toggle}
				</RailFoot>
			</Sidebar.Footer>
		</Sidebar.Root>
	);
}

/** The phone's drawer; a swipe from the start edge `within` the page opens it too. */
export function LearnDrawer({ within, ...props }: RailProps & { readonly within: RefObject<HTMLElement | null> }) {
	const { t } = useMessages(messages);
	const { sheet } = props;
	const open = sheet.isOpen(DRAWER);
	const { open: openSheet } = sheet;
	const onOpen = useCallback(() => openSheet(DRAWER), [openSheet]);
	const swipe = useDrawerSwipe({ side: "start", within, enabled: true, open, onOpen });
	const opening = open || swipe.swiping;
	// A focused message box would keep the phone's keyboard over the drawer.
	useEffect(() => {
		const focused = document.activeElement;
		if (opening && focused instanceof HTMLElement && within.current?.contains(focused)) focused.blur();
	}, [opening, within]);
	return (
		<Drawer.Root onOpenChange={(next) => (next ? undefined : sheet.close())} open={opening} swipeDirection="left">
			<Drawer.Portal keepMounted>
				<Drawer.Backdrop ref={swipe.backdrop} />
				<Drawer.Viewport>
					<Drawer.Popup className={styles.drawer} data-learn-drawer="" ref={swipe.popup}>
						<Drawer.Title className={styles.unseen}>{t("chats")}</Drawer.Title>
						<div className={styles.drawerScroll}>
							<LearnRail {...props} />
						</div>
						<RailFoot collapsed={false} parent={props.parent} />
					</Drawer.Popup>
				</Drawer.Viewport>
			</Drawer.Portal>
		</Drawer.Root>
	);
}

/** What the sidebar and the drawer list. */
function LearnRail({ parent, library, lessons, shown, error, sheet }: RailProps) {
	const startPath = useStartPath();
	const { t } = useMessages(messages);
	return (
		<nav aria-label={t("chats")} className={styles.rail} data-learn-rail="">
			<div className={styles.actions}>
				<Button data-learn-new="" hierarchy="tertiary" iconStart={<AddIcon />} onClick={() => navigate(startPath)}>
					<span className={styles.name}>{t("newChat")}</span>
				</Button>
				<CommandMenuButton onPress={sheet.isOpen(DRAWER) ? sheet.close : undefined}>
					<span className={styles.name}>{t("search")}</span>
				</CommandMenuButton>
			</div>
			<ErrorLine text={error} />
			{library === undefined || lessons === undefined ? null : (
				<Lessons library={library} lessons={lessons} parent={parent} sheet={sheet} shown={shown} />
			)}
		</nav>
	);
}

function Lessons({
	parent,
	library,
	lessons,
	shown,
	sheet,
}: Pick<RailProps, "parent" | "shown" | "sheet"> & {
	readonly library: WorkspaceId;
	readonly lessons: readonly ChildRow[];
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { close } = sheet;
	// The open lesson archived or deleted: Learn's start shows before it goes, never "Not available".
	const leave = useCallback(
		(lesson: WorkspaceId) => {
			if (lesson !== shown) return;
			close();
			links.replace({ kind: "workspace", workspace: library }, IN_LEARN);
		},
		[shown, close, links, library],
	);
	const model = useLessonModel(library, shown, links, leave);
	const rows = useMemo(() => {
		const path = parent === undefined ? [library] : [parent, library];
		return lessons.map((lesson) => lessonRow(lesson, path));
	}, [parent, library, lessons]);
	return (
		<div>
			{rows.length === 0 ? <p className={styles.note}>{t("noChatsYet")}</p> : null}
			<SideNavigation.Root className={styles.list}>
				<SideNavigation.List className={styles.list}>
					{rows.map((row) => (
						<SideNavigation.Item key={row.workspace}>
							<RailRowView model={model} row={row} />
						</SideNavigation.Item>
					))}
				</SideNavigation.List>
			</SideNavigation.Root>
			<Archive library={library} />
		</div>
	);
}

/** The archived lessons behind a fold, read only while open. */
function Archive({ library }: { readonly library: WorkspaceId }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	return (
		<div data-learn-archive={open ? "open" : "folded"}>
			<button aria-expanded={open} className={styles.fold} onClick={() => setOpen(!open)} type="button">
				<ArchiveIcon />
				<span className={styles.name}>{t("archive")}</span>
				<KeyboardArrowDownIcon className={styles.chevron} />
			</button>
			{open ? <Archived library={library} /> : null}
		</div>
	);
}

function Archived({ library }: { readonly library: WorkspaceId }) {
	const { t } = useMessages(messages);
	const archived = useArchived(library, ARCHIVE_IN_LEARN);
	const more = useAction();
	if (archived.kind === "loading") return null;
	if (archived.kind === "unavailable") return <p className={styles.note}>{t("notAvailable")}</p>;
	if (archived.kind === "failed") return <ErrorLine text={archived.error} />;
	if (archived.rows.length === 0) return <p className={styles.note}>{t("nothingArchived")}</p>;
	return (
		<>
			<ul className={styles.archived}>
				{archived.rows.map((row) => (
					<ArchivedLesson key={row.workspace} library={library} row={row} />
				))}
			</ul>
			{archived.moreAfter ? (
				<Button hierarchy="tertiary" onClick={() => more.run(archived.more)}>
					{t("more")}
				</Button>
			) : null}
			<ErrorLine text={more.error} />
		</>
	);
}

/** An archived lesson: a press restores and opens it; Delete at its end. */
function ArchivedLesson({ row, library }: { readonly row: ArchivedRow; readonly library: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const place = useWorkspace(library, INFO);
	const move = place.kind === "ready" ? place.held.can.move : undefined;
	const action = useAction();
	const [deleting, setDeleting] = useState(false);
	const { workspace, name } = row;
	const restore = async (ctx: Context) => {
		await move?.archiveWorkspace({ workspace, archived: false }, ctx);
		links.open({ kind: "workspace", workspace }, IN_LEARN);
	};
	return (
		<li>
			<div className={styles.archivedLine}>
				<button
					aria-description={t("restoreAndOpen")}
					className={styles.restore}
					disabled={move === undefined || action.pending}
					onClick={() => action.run(restore)}
					type="button"
				>
					<span className={styles.name}>{name}</span>
					<TimeAgo at={row.archivedAt} className={styles.time} />
				</button>
				{move === undefined ? null : (
					<IconButton
						aria-label={t("deleteChat", name)}
						density="compact"
						hierarchy="tertiary"
						onClick={() => setDeleting(true)}
					>
						<DeleteIcon />
					</IconButton>
				)}
			</div>
			<ErrorLine text={action.error} />
			{deleting && move !== undefined ? (
				<ConfirmSheet
					act={t("remove")}
					onClose={() => setDeleting(false)}
					onConfirm={(ctx) => move.removeWorkspace({ workspace }, ctx)}
					text={t("deleteText")}
					title={t("deleteTitle", name)}
				/>
			) : null}
		</li>
	);
}

/** Home and `children` (Collapse) at the start, its place's Settings at the end; a column of icons while collapsed. */
function RailFoot({
	parent,
	collapsed,
	children,
}: {
	readonly parent: WorkspaceId | undefined;
	readonly collapsed: boolean;
	readonly children?: ReactNode;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const side = collapsed ? "inline-end" : "top";
	return (
		<div className={styles.foot} data-collapsed={collapsed ? "" : undefined}>
			<IconAction icon={<HomeIcon />} label={t("backHome")} onClick={() => navigate(homePath([]))} side={side} />
			{children}
			{parent === undefined ? null : (
				<span className={styles.footEnd}>
					<IconAction
						icon={<SettingsIcon />}
						label={t("settings")}
						onClick={() => links.open({ kind: "workspace", workspace: parent }, { kind: "settings" })}
						side={side}
					/>
				</span>
			)}
		</div>
	);
}

type Side = "top" | "inline-end";

function IconAction({
	icon,
	label,
	onClick,
	side,
}: {
	readonly icon: ReactNode;
	readonly label: string;
	readonly onClick: () => void;
	readonly side: Side;
}) {
	return (
		<RailIcon label={label} side={side}>
			{(name) => (
				<IconButton
					aria-label={name}
					className={styles.icon}
					density="compact"
					hierarchy="tertiary"
					onClick={onClick}
				>
					{icon}
				</IconButton>
			)}
		</RailIcon>
	);
}

/** An icon alone, named by its tooltip too. */
function RailIcon({
	label,
	side,
	children,
}: {
	readonly label: string;
	readonly side: Side;
	readonly children: (label: string) => React.ReactElement;
}) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger render={children(label)} />
			<Tooltip.Portal>
				<Tooltip.Positioner side={side}>
					<Tooltip.Popup>{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

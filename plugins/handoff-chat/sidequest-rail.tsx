// The sidequests in Coding's sidebar, each below the chat it started from, indented one step, as a place's sessions are
// below the place. Each is a row of the rail's own (`RailRowView` over the rail's model), so it has the ⋯ menu, the
// status mark, the time and the rename every chat has. The rail has no slot below a session's row, so the rows are drawn
// into an element put after it (`useRailHosts`), and the row the tree has for the same chat is hidden meanwhile.
// - A promoted sidequest, and one moved to another workspace, is a chat of its own: the tree's row stays.
// - One whose chat isn't in the sidebar (archived, out of the reader's sight) stays in the tree too: nothing vanishes.
// - A pinned chat's follow it into Pinned; a pinned sidequest is there alone.
// A press opens a sidequest beside the chat it came from; ⌘- or middle-click opens it as a chat of its own.

import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	createPortal,
	KeyboardArrowDownIcon,
	SubdirectoryArrowRightIcon,
	useLinks,
	useMessages,
	usePageSlot,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { type RailModel, type RailRow, RailRowView } from "@earendil-works/pi-roam/v1/web/coding";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SidequestRow } from "./contract.ts";
import { Folded, SidequestPane } from "./contract.web.ts";
import { CODING_APP } from "./handoff-button.tsx";
import { sidebarNesting } from "./lineage.ts";
import { messages } from "./messages.ts";
import styles from "./sidequest.module.css";
import { plainPress, SidequestOrigin } from "./sidequest-origin.tsx";
import { useSidequestList } from "./sidequest-store.ts";

const INFO_READ = ["info"] as const;

type Tree = {
	readonly model: RailModel;
	readonly bySession: ReadonlyMap<SessionId, SidequestRow>;
	readonly childrenOf: ReadonlyMap<SessionId, readonly SidequestRow[]>;
	/** The sidequest whose tab is the one looked at. */
	readonly shown: string | undefined;
};

export function SidequestRail({ model }: { readonly model: RailModel }) {
	const { rows } = useSidequestList();
	const marker = useRef<HTMLSpanElement>(null);
	const { present, pinned, containerOf } = useRailHosts(marker, rows);
	const route = useRoute();
	const at = route.kind === "target" || route.kind === "at" ? route : undefined;
	const piece = at?.piece ?? [];
	const shown = piece[0] === "~side" && piece[1] === SidequestPane.part ? piece[2] : undefined;
	const { bySession, nesting } = useMemo(() => {
		// A pinned one is in Pinned alone, as the tree leaves out the chats Pinned shows.
		const placed = rows.map((row) => (pinned.has(row.session) ? { ...row, beside: false } : row));
		return { bySession: new Map(rows.map((row) => [row.session, row])), nesting: sidebarNesting(placed, present) };
	}, [rows, present, pinned]);
	useHidden(nesting.hidden);
	const tree: Tree = { model, bySession, childrenOf: nesting.childrenByParent, shown };
	const viewed = at?.target.kind === "workspace" ? bySession.get(at.target.workspace as unknown as SessionId) : undefined;
	return (
		<>
			<span hidden ref={marker} />
			{nesting.portalParents.map((parent) => {
				const container = containerOf.get(parent);
				return container === undefined
					? null
					: createPortal(<Children of={parent} parentName={undefined} tree={tree} />, container, parent);
			})}
			{/* On its own screen a sidequest has no line above it: the title bar says where it came from. */}
			{viewed === undefined ? null : (
				<TitleBarItem id="chrisbyboston.handoff-chat.origin">
					<span className={styles.titleOrigin}>
						<SubdirectoryArrowRightIcon />
						<SidequestOrigin row={viewed} />
					</span>
				</TitleBarItem>
			)}
		</>
	);
}

/**
 * Hides the rows the tree has for `sessions`. By a stylesheet of its own, not by marks on the rows, which the rail draws
 * anew as it likes; a constructed one, since the page's policy takes no `<style>`.
 */
function useHidden(sessions: ReadonlySet<SessionId>): void {
	const selector = [...sessions].map((session) => `[data-coding-item="${session}"]`).join(",");
	useLayoutEffect(() => {
		if (selector === "") return;
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`${selector}{display:none}`);
		document.adoptedStyleSheets.push(sheet);
		return () => {
			document.adoptedStyleSheets = document.adoptedStyleSheets.filter((each) => each !== sheet);
		};
	}, [selector]);
}

/** The sidequests of chat `of`, with the fold that stands before its row. */
function Children({
	of,
	parentName,
	tree,
}: {
	readonly of: SessionId;
	readonly parentName: string | undefined;
	readonly tree: Tree;
}) {
	const { t } = useMessages(messages);
	const [folded, setFolded] = usePageSlot(Folded, of);
	const hold = useWorkspace(parentName === undefined ? (of as unknown as WorkspaceId) : undefined, INFO_READ);
	const name = parentName ?? (hold.kind === "ready" ? hold.held.data.info.name : "");
	const rows = tree.childrenOf.get(of) ?? [];
	if (rows.length === 0) return null;
	return (
		<div className={styles.children} data-sidequest-tree={of}>
			<button
				aria-expanded={!folded}
				aria-label={t(folded ? "expand" : "collapse", name)}
				className={styles.fold}
				data-sidequest-fold={of}
				onClick={() => setFolded(!folded)}
				type="button"
			>
				<KeyboardArrowDownIcon />
			</button>
			{folded ? null : (
				<ul aria-label={t("sidequestsOf", name)} className={styles.childRows}>
					{rows.map((row) => (
						<Child key={row.session} row={row} tree={tree} />
					))}
				</ul>
			)}
		</div>
	);
}

/** A sidequest's row and its own sidequests. */
function Child({ row, tree }: { readonly row: SidequestRow; readonly tree: Tree }) {
	const links = useLinks();
	const railRow = useRailRow(row, tree.model);
	if (railRow === undefined) return null;
	return (
		<li data-sidequest-node={row.session} data-sidequest-shown={tree.shown === row.session || undefined}>
			<Pressed
				onPress={() =>
					links.open(
						{ kind: "workspace", workspace: hostOf(row, tree.bySession) as unknown as WorkspaceId },
						{ kind: "app", app: CODING_APP, piece: ["~side", SidequestPane.part, row.session] },
					)
				}
			>
				<RailRowView model={tree.model} row={railRow} />
			</Pressed>
			<Children of={row.session} parentName={railRow.name} tree={tree} />
		</li>
	);
}

/** A row whose plain press goes to `onPress`, not to its link; its menu and every other press are the row's. */
function Pressed({ onPress, children }: { readonly onPress: () => void; readonly children: ReactNode }) {
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the link inside takes the press and the keys (Enter is a click); this only sends it elsewhere.
		<div
			onClickCapture={(event) => {
				if (!plainPress(event) || (event.target as Element).closest("[data-coding-row]") === null) return;
				event.preventDefault();
				event.stopPropagation();
				onPress();
			}}
		>
			{children}
		</div>
	);
}

/** `row` as the rail has it, live: from its workspace's level, the one the tree itself draws. */
function useRailRow(row: SidequestRow, model: RailModel): RailRow | undefined {
	const { parentWorkspace } = row;
	const path = useMemo(() => [parentWorkspace], [parentWorkspace]);
	const level = model.source.useLevel(parentWorkspace, path);
	if (level.kind !== "ready") return undefined;
	return model.level(level.value).sessions.find((each) => (each.workspace as string) === row.session);
}

/** The chat `row` opens beside: the one at the top of its sidequests, or the nearest that stands alone. */
function hostOf(row: SidequestRow, bySession: ReadonlyMap<SessionId, SidequestRow>): SessionId {
	const seen = new Set<SessionId>([row.session]);
	let host = row.parentSession;
	for (let up = bySession.get(host); up !== undefined && !up.promoted && up.parentState === "live"; up = bySession.get(host)) {
		if (seen.has(up.session)) break;
		seen.add(up.session);
		host = up.parentSession;
	}
	return host;
}

type RailHosts = {
	/** The chats with a row of the rail's own: in the tree or in Pinned. */
	readonly present: ReadonlySet<SessionId>;
	readonly pinned: ReadonlySet<SessionId>;
	/** The element after each parent's row its sidequests are drawn into. */
	readonly containerOf: ReadonlyMap<SessionId, HTMLElement>;
};

const NO_HOSTS: RailHosts = { present: new Set(), pinned: new Set(), containerOf: new Map() };
const ITEM = "[data-coding-item-of='session'][data-coding-item], [data-coding-pinned-item]";

/** Follows the rows of the rail around `marker`, keeping an element after each row that has sidequests of `rows`. */
function useRailHosts(marker: { readonly current: HTMLElement | null }, rows: readonly SidequestRow[]): RailHosts {
	const [hosts, setHosts] = useState(NO_HOSTS);
	useLayoutEffect(() => {
		const rail = marker.current?.closest<HTMLElement>("[data-coding-rail]");
		if (rail === null || rail === undefined || rows.length === 0) return setHosts(NO_HOSTS);
		const parents = new Set(rows.map((row) => row.parentSession));
		const containers = new Map<HTMLElement, HTMLElement>();
		const look = () => {
			const present = new Set<SessionId>();
			const pinned = new Set<SessionId>();
			const containerOf = new Map<SessionId, HTMLElement>();
			for (const item of rail.querySelectorAll<HTMLElement>(ITEM)) {
				const pin = item.getAttribute("data-coding-pinned-item");
				const session = (pin ?? item.getAttribute("data-coding-item")) as SessionId;
				present.add(session);
				if (pin !== null) pinned.add(session);
				if (!parents.has(session) || containerOf.has(session)) continue;
				let container = containers.get(item);
				if (container === undefined) {
					container = document.createElement("div");
					containers.set(item, container);
				}
				// Right after the row, before what the rail itself shows below it.
				if (container.parentElement !== item || item.children[1] !== container)
					item.insertBefore(container, item.children[0]?.nextSibling ?? null);
				containerOf.set(session, container);
			}
			setHosts((now) =>
				sameSet(now.present, present) && sameSet(now.pinned, pinned) && sameMap(now.containerOf, containerOf)
					? now
					: { present, pinned, containerOf },
			);
		};
		look();
		// Told of what the rail draws; what is drawn into the containers is this plugin's own.
		const observer = new MutationObserver((changes) => {
			const own = (node: Node) => [...containers.values()].some((container) => container.contains(node));
			if (changes.some(({ target }) => !own(target))) look();
		});
		observer.observe(rail, { childList: true, subtree: true });
		return () => {
			observer.disconnect();
			for (const container of containers.values()) container.remove();
		};
	}, [marker, rows]);
	return hosts;
}

const sameSet = <T,>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean => a.size === b.size && [...a].every((each) => b.has(each));
const sameMap = <K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>): boolean =>
	a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);

/** Whether a rail row is an unpromoted sidequest the reader can promote. */
export function isPromotableRailRow(row: RailRow, lookup: (session: SessionId) => SidequestRow | undefined): boolean {
	if (row.kind !== "workspace") return false;
	const found = lookup(row.workspace as unknown as SessionId);
	return found !== undefined && !found.promoted && found.canPromote && found.status === "ready";
}

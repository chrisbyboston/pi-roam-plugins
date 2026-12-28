// Sidebar directory tree for unpromoted sidequests (`CodingRailSections` contributor):
// - Unpromoted sidequests remain in their parent's workspace (inheriting sharing/permissions/project access).
// - In `[data-coding-section="pi.coding.places"]`, unpromoted sidequests whose ancestor chain reaches a visible
//   row are hidden from the flat list and rendered as a collapsible nested directory tree inside their parent's
//   `<li>` via React portals.
// - In `[data-coding-section="pi.coding.pinned-section"]`, pinned parents also display their unpromoted children.
// - Promoted sidequests are never hidden and stand on their own at the flat level in their destination workspace.

import type { AppId, SessionId } from "@earendil-works/pi-roam/v1";
import { messages as sessionsMessages } from "@earendil-works/pi-roam/v1/sessions";
import {
	CallSplitIcon,
	ChevronRightIcon,
	createPortal,
	KeyboardArrowDownIcon,
	useLinks,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { SessionMark, TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { type CSSProperties, useEffect, useMemo, useState } from "react";
import type { SidequestRow } from "./contract.ts";
import { SidequestPane } from "./contract.web.ts";
import { sidebarNesting } from "./lineage.ts";
import styles from "./sidequest.module.css";
import { useSidequestList } from "./sidequest-store.ts";

const PLACES_SELECTOR = '[data-coding-section="pi.coding.places"]';
const PINNED_SELECTOR = '[data-coding-section="pi.coding.pinned-section"]';
const CODING_APP = "pi.coding.app" as AppId;
const FOLDS_STORAGE_KEY = "chrisbyboston.handoff-chat.rail-folds.v1";

function readFoldedSet(): Set<SessionId> {
	if (typeof window === "undefined") return new Set();
	try {
		const raw = window.localStorage.getItem(FOLDS_STORAGE_KEY);
		if (raw === null) return new Set();
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? new Set(parsed.filter((v): v is SessionId => typeof v === "string")) : new Set();
	} catch {
		return new Set();
	}
}

function writeFoldedSet(next: ReadonlySet<SessionId>): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(FOLDS_STORAGE_KEY, JSON.stringify([...next]));
	} catch {
		// Ignore quota errors.
	}
}

type PortalHost = {
	readonly parentSession: SessionId;
	readonly container: HTMLElement;
};

function scanPresentSessions(section: Element): Map<SessionId, HTMLElement> {
	const found = new Map<SessionId, HTMLElement>();
	for (const el of section.querySelectorAll<HTMLElement>("[data-coding-item]")) {
		if (el.getAttribute("data-coding-item-of") !== "session") continue;
		const id = el.getAttribute("data-coding-item");
		if (id !== null && id !== "") found.set(id as SessionId, el);
	}
	return found;
}

function ensureContainer(hostLi: HTMLElement, parentSession: SessionId): HTMLElement {
	const existing = hostLi.querySelector<HTMLElement>(`:scope > [data-sidequest-tree="${CSS.escape(parentSession)}"]`);
	if (existing !== null) return existing;
	const div = document.createElement("div");
	div.setAttribute("data-sidequest-tree", parentSession);
	// Place sidequests directly beneath the parent session's row (before `<Below>` / session things).
	hostLi.insertBefore(div, hostLi.children[1] ?? null);
	return div;
}

export function SidequestRailTree() {
	const { rows } = useSidequestList();
	const [folded, setFolded] = useState<Set<SessionId>>(() => readFoldedSet());
	const [portals, setPortals] = useState<readonly PortalHost[]>([]);
	const [childrenByParent, setChildrenByParent] = useState<ReadonlyMap<SessionId, readonly SidequestRow[]>>(
		new Map(),
	);

	const rowsBySession = useMemo(() => new Map(rows.map((row) => [row.session, row])), [rows]);

	const toggleFold = (session: SessionId) => {
		setFolded((prev) => {
			const next = new Set(prev);
			if (next.has(session)) next.delete(session);
			else next.add(session);
			writeFoldedSet(next);
			return next;
		});
	};

	useEffect(() => {
		const sync = () => {
			const rails = document.querySelectorAll("[data-coding-rail]");
			const nextPortals: PortalHost[] = [];
			const nextChildren = new Map<SessionId, readonly SidequestRow[]>();
			const keptContainers = new Set<HTMLElement>();
			const hiddenEls = new Set<HTMLElement>();

			for (const rail of rails) {
				const placesSection = rail.querySelector(PLACES_SELECTOR);
				const pinnedSection = rail.querySelector(PINNED_SELECTOR);
				const placesSessions = placesSection !== null ? scanPresentSessions(placesSection) : new Map<SessionId, HTMLElement>();
				const pinnedSessions = pinnedSection !== null ? scanPresentSessions(pinnedSection) : new Map<SessionId, HTMLElement>();

				// Hide unpromoted sidequests from the flat Places list whenever their ancestor chain reaches a
				// visible session in Places (never hide in Pinned, never hide promoted rows).
				if (placesSection !== null) {
					const nesting = sidebarNesting(rows, new Set(placesSessions.keys()));
					for (const sqId of nesting.hidden) {
						const el = placesSessions.get(sqId);
						if (el !== undefined) {
							el.setAttribute("data-sidequest-hidden", "true");
							hiddenEls.add(el);
						}
					}
					for (const [parentId, kids] of nesting.childrenByParent) {
						nextChildren.set(parentId, kids);
					}
					for (const parentId of nesting.portalParents) {
						const hostLi = placesSessions.get(parentId);
						if (hostLi === undefined || hiddenEls.has(hostLi)) continue;
						const container = ensureContainer(hostLi, parentId);
						keptContainers.add(container);
						nextPortals.push({ parentSession: parentId, container });
					}
				}

				if (pinnedSection !== null) {
					const pinnedNesting = sidebarNesting(rows, new Set(pinnedSessions.keys()));
					for (const [parentId, kids] of pinnedNesting.childrenByParent) {
						if (!nextChildren.has(parentId)) nextChildren.set(parentId, kids);
					}
					for (const parentId of pinnedNesting.portalParents) {
						const hostLi = pinnedSessions.get(parentId);
						if (hostLi === undefined) continue;
						const container = ensureContainer(hostLi, parentId);
						keptContainers.add(container);
						nextPortals.push({ parentSession: parentId, container });
					}
				}
			}

			// Clear stale hidden flags.
			for (const el of document.querySelectorAll<HTMLElement>("[data-sidequest-hidden]")) {
				if (!hiddenEls.has(el)) el.removeAttribute("data-sidequest-hidden");
			}
			// Remove stale portal containers.
			for (const container of document.querySelectorAll<HTMLElement>("[data-sidequest-tree]")) {
				if (!keptContainers.has(container)) container.remove();
			}

			setChildrenByParent(nextChildren);
			setPortals((prev) => {
				if (
					prev.length === nextPortals.length &&
					prev.every((p, idx) => p.parentSession === nextPortals[idx]!.parentSession && p.container === nextPortals[idx]!.container)
				) {
					return prev;
				}
				return nextPortals;
			});
		};

		let scheduled = false;
		const schedule = () => {
			if (scheduled) return;
			scheduled = true;
			queueMicrotask(() => {
				scheduled = false;
				sync();
			});
		};

		const observer = new MutationObserver((mutations) => {
			const relevant = mutations.some((mutation) => {
				const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
				return target === null || target.closest("[data-sidequest-tree]") === null;
			});
			if (relevant) schedule();
		});

		for (const rail of document.querySelectorAll("[data-coding-rail]")) {
			observer.observe(rail, { childList: true, subtree: true });
		}
		sync();

		return () => {
			observer.disconnect();
			for (const el of document.querySelectorAll("[data-sidequest-hidden]")) {
				el.removeAttribute("data-sidequest-hidden");
			}
			for (const container of document.querySelectorAll("[data-sidequest-tree]")) {
				container.remove();
			}
		};
	}, [rows]);

	return (
		<>
			{portals.map(({ parentSession, container }) => {
				const kids = childrenByParent.get(parentSession);
				if (kids === undefined || kids.length === 0) return null;
				return createPortal(
					<SidequestBranch
						childrenByParent={childrenByParent}
						folded={folded}
						items={kids}
						onToggle={toggleFold}
						rowsBySession={rowsBySession}
					/>,
					container,
					`${parentSession}:${container.closest(PINNED_SELECTOR) !== null ? "pin" : "tree"}`,
				);
			})}
		</>
	);
}

const ACTIVITY_READ = ["activity"] as const;

/** Native Pi Roam status mark or timestamp for a sidequest row (reuses `WorkingMark`, `SessionMark`, and `TimeAgo`). */
function SidequestRowEnd({ item }: { readonly item: SidequestRow }) {
	const { t } = useMessages(sessionsMessages);
	const wsHold = useWorkspace(item.session, ACTIVITY_READ);
	const activity = wsHold.kind === "ready" ? wsHold.held.data.activity : undefined;
	const summary = activity?.summary as { readonly reason?: unknown } | null | undefined;
	const reason = typeof summary?.reason === "string" ? summary.reason : undefined;

	if (activity?.attention === "failed") {
		return <SessionMark reason={reason} status="failed" />;
	}
	if (item.status === "summarizing" || activity?.attention === "working") {
		return (
			<span aria-label={t("markWorking")} className={styles.workingMark} data-session-mark="working" role="img">
				<WorkingMark working />
			</span>
		);
	}
	const at = activity !== undefined && activity.touchedAt > 0 ? activity.touchedAt : item.createdAt;
	return <TimeAgo at={at} className={styles.treeEnd} data-coding-session-time="" />;
}

function SidequestBranch({
	items,
	childrenByParent,
	rowsBySession,
	folded,
	onToggle,
	depth = 1,
}: {
	readonly items: readonly SidequestRow[];
	readonly childrenByParent: ReadonlyMap<SessionId, readonly SidequestRow[]>;
	readonly rowsBySession: ReadonlyMap<SessionId, SidequestRow>;
	readonly folded: ReadonlySet<SessionId>;
	readonly onToggle: (session: SessionId) => void;
	readonly depth?: number;
}) {
	const links = useLinks();
	const currentPath = typeof window === "undefined" ? "" : window.location.pathname;
	return (
		<div className={styles.treeRoot} role="group">
			{items.map((item) => {
				const grandChildren = childrenByParent.get(item.session) ?? [];
				const hasChildren = grandChildren.length > 0;
				const isFolded = folded.has(item.session);
				// Walk up unpromoted live ancestors to find the topmost host session to open beside.
				let hostTarget: SessionId = item.parentSession;
				let walk: SidequestRow | undefined = item;
				const visited = new Set<SessionId>([item.session]);
				while (walk !== undefined && !walk.promoted) {
					hostTarget = walk.parentState === "live" ? walk.parentSession : walk.session;
					if (walk.parentState !== "live" || visited.has(walk.parentSession)) break;
					visited.add(walk.parentSession);
					const nextParent = rowsBySession.get(walk.parentSession);
					if (nextParent === undefined || nextParent.promoted) break;
					walk = nextParent;
				}
				const piece = hostTarget === item.session ? [] : ["~side", SidequestPane.part, item.session];
				const href = links.href(
					{ kind: "workspace", workspace: hostTarget },
					{ kind: "app", app: CODING_APP, ...(piece.length > 0 ? { piece } : {}) },
				);
				// Highlight only when viewing this sidequest standalone (never fuse a second grey slab under
				// the parent session's active pill when the sidequest is open in the side pane).
				const isActive = !currentPath.includes("/-/~side/") && currentPath.endsWith(`/${item.session}`);

				return (
					<div className={styles.treeItem} data-sidequest-node={item.session} key={item.session} role="treeitem">
						<div
							className={`${styles.treeRow} ${isActive ? styles.treeRowActive : ""}`}
							style={{ "--sq-depth": depth } as CSSProperties}
						>
							{hasChildren ? (
								<button
									aria-expanded={!isFolded}
									aria-label={isFolded ? `Expand ${item.name}` : `Collapse ${item.name}`}
									className={styles.treeToggle}
									onClick={() => onToggle(item.session)}
									type="button"
								>
									{isFolded ? <ChevronRightIcon /> : <KeyboardArrowDownIcon />}
								</button>
							) : (
								<span aria-hidden className={styles.treeLead}>
									<CallSplitIcon />
								</span>
							)}
							<a
								aria-current={isActive ? "page" : undefined}
								className={styles.treeLink}
								data-sidequest-tree-link={item.session}
								href={href}
								onClick={(event) => {
									if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
									event.preventDefault();
									links.open(
										{ kind: "workspace", workspace: hostTarget },
										{ kind: "app", app: CODING_APP, ...(piece.length > 0 ? { piece } : {}) },
									);
								}}
								title={item.name}
							>
								<span className={styles.treeName}>{item.name}</span>
							</a>
							<span className={styles.treeEnd}>
								<SidequestRowEnd item={item} />
							</span>
						</div>
						{hasChildren && !isFolded ? (
							<SidequestBranch
								childrenByParent={childrenByParent}
								depth={depth + 1}
								folded={folded}
								items={grandChildren}
								onToggle={onToggle}
								rowsBySession={rowsBySession}
							/>
						) : null}
					</div>
				);
			})}
		</div>
	);
}

/** Check whether a Coding rail row is an unpromoted sidequest the caller can promote. */
export function isPromotableRailRow(row: RailRow, lookup: (session: SessionId) => SidequestRow | undefined): boolean {
	if (row.kind !== "workspace" || row.workspaceKind !== "pi.sessions.session") return false;
	const found = lookup(row.workspace as SessionId);
	return found !== undefined && !found.promoted && found.canPromote;
}

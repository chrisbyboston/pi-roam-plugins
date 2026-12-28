// The stacked vertical sidequest pane (`SessionParts` side entry, `tabs: "one"`, `keepMounted: true`):
// - Desktop: horizontally scrolling row of vertical columns (`data-sidequest-strip`). Clicking Handoff inside
//   any column opens a new column immediately to its right — infinitely deep.
// - Phone: single active column at a time with a compact prev/next switcher.
// - Draft columns open instantaneously (no popover, no blocking wait). Sending triggers intent-guided
//   summarization right inside that column while the main chat and sibling columns stay live.
// - Live session columns carry `data-transcript-session={col.session}` so `answer-actions/place.ts` binds
//   buttons under finished answers to that column's own session, enabling infinite nesting.

import { Button, IconButton, Notice, TextArea, Tooltip } from "@earendil-works/elanor-react";
import type { EntryId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT, type AppId, type SessionId, withCancel } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	CloseIcon,
	NotAvailable,
	OpenInFullIcon,
	type RouteShape,
	useHeld,
	useLinks,
	useNarrowViewport,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import {
	MainConversationOf,
	type MainConversationTold,
	NOT_TOLD,
	useSessionAgent,
} from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AttachDrop,
	OpenConversationProvider,
	type Quote,
	SessionComposer,
	type SessionComposerHandle,
	type SidePartProps,
	Transcript,
	TranscriptDock,
	TranscriptEntryLink,
	WorkingMark,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	HandoffService,
	type LineageNode,
	MAX_INSTRUCTIONS_LENGTH,
	type SidequestRow,
	SidequestView,
} from "./contract.ts";
import { PromoteButton } from "./promote-popover.tsx";
import styles from "./sidequest.module.css";
import {
	closeStripColumn,
	type DraftColumn,
	focusStripColumn,
	getInFlight,
	openChainColumns,
	openDraftColumn,
	openSessionColumn,
	promoteDraftToSession,
	type SessionColumn,
	SidequestStripContext,
	type SidequestStripHandle,
	setInFlight,
	updateDraftColumn,
	useHostStrip,
	useInFlight,
	useSidequestList,
} from "./sidequest-store.ts";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;
const INFO_READ = ["info"] as const;
const MODEL_READ = ["model"] as const;
const CODING_APP = "pi.coding.app" as AppId;

/** Route piece: optional focused sidequest `SessionId` (deep link from sidebar tree or answer chip). */
export const sidequestRoute: RouteShape<SessionId | undefined> = {
	parse: ([session, ...inner]) => {
		if (session === undefined) return { value: undefined, inner: [] };
		if (session === "") return undefined;
		return { value: session as SessionId, inner };
	},
	format: (session) => (session === undefined ? [] : [session]),
};

export function SidequestPaneView({ session: hostSession, route }: SidePartProps<SessionId | undefined>) {
	const narrow = useNarrowViewport();
	const strip = useHostStrip(hostSession);
	const { rows: allRows, version, refresh } = useSidequestList();
	const stripRef = useRef<HTMLDivElement>(null);
	const columnEls = useRef<Map<string, HTMLDivElement>>(new Map());
	const lastSyncedTarget = useRef<SessionId | undefined>(undefined);

	// Deep link: `~side/chrisbyboston.handoff-chat.sidequest/<targetSession>` opens its chain & focuses it.
	useEffect(() => {
		const target = route.value;
		if (target === undefined || target === hostSession) return;
		if (lastSyncedTarget.current === target) return;
		if (allRows.length === 0) return;
		const bySession = new Map(allRows.map((row) => [row.session, row]));
		const targetRow = bySession.get(target);
		if (targetRow === undefined) return;
		const chain: SidequestRow[] = [];
		const seen = new Set<SessionId>();
		let current: SidequestRow | undefined = targetRow;
		while (current !== undefined && current.session !== hostSession && !seen.has(current.session)) {
			seen.add(current.session);
			chain.push(current);
			current = bySession.get(current.parentSession);
		}
		chain.reverse();
		lastSyncedTarget.current = target;
		openChainColumns(hostSession, chain, target);
	}, [route.value, hostSession, allRows]);

	// Smoothly scroll the newly opened or focused column cleanly to the start edge so neighbors aren't clipped to slivers.
	useEffect(() => {
		if (narrow || strip.focusedId === undefined) return;
		const el = columnEls.current.get(strip.focusedId);
		if (el !== undefined && typeof el.scrollIntoView === "function") {
			el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "start" });
		}
	}, [narrow, strip.focusedId, strip.focusSeq, strip.columns.length]);

	const handle = useMemo<SidequestStripHandle>(
		() => ({
			hostSession,
			openDraft: (input) => openDraftColumn(hostSession, input),
			openSidequest: (row) => {
				const bySession = new Map(allRows.map((item) => [item.session, item]));
				const chain: SidequestRow[] = [];
				const seen = new Set<SessionId>();
				let current: SidequestRow | undefined = row;
				while (current !== undefined && current.session !== hostSession && !seen.has(current.session)) {
					seen.add(current.session);
					chain.push(current);
					current = bySession.get(current.parentSession);
				}
				chain.reverse();
				if (chain.length > 0) openChainColumns(hostSession, chain, row.session);
				else {
					openSessionColumn(hostSession, row.session, {
						parentSession: row.parentSession,
						parentConversation: row.parentConversation,
						parentEntryId: row.parentEntryId,
					});
				}
			},
			focusSession: (session) => {
				const found = strip.columns.find((col) => col.kind === "session" && col.session === session);
				if (found === undefined) return false;
				focusStripColumn(hostSession, found.id);
				return true;
			},
		}),
		[hostSession, allRows, strip.columns],
	);

	const registerEl = useCallback((id: string, node: HTMLDivElement | null) => {
		if (node === null) columnEls.current.delete(id);
		else columnEls.current.set(id, node);
	}, []);

	if (strip.columns.length === 0) {
		return (
			<SidequestStripContext.Provider value={handle}>
				<div className={styles.emptyPane} data-sidequest-empty="">
					<span>No open sidequests yet.</span>
					<span className={styles.quiet}>Click the handoff icon under any answer to open a sidequest here.</span>
				</div>
			</SidequestStripContext.Provider>
		);
	}

	const focusedIndex = Math.max(
		0,
		strip.columns.findIndex((col) => col.id === strip.focusedId),
	);
	const shownColumns = narrow ? [strip.columns[focusedIndex]!] : strip.columns;
	const stripClass =
		strip.columns.length <= 1 ? `${styles.strip} ${styles.stripSingle}` : `${styles.strip} ${styles.stripMany}`;

	return (
		<SidequestStripContext.Provider value={handle}>
			<div className={styles.stripShell} data-sidequest-pane={hostSession}>
				{!narrow && strip.columns.length > 1 ? (
					<nav aria-label="Open sidequests" className={styles.columnRail} data-sidequest-rail="">
						{strip.columns.map((col, idx) => (
							<ColumnPill
								active={col.id === strip.focusedId}
								col={col}
								index={idx}
								key={col.id}
								onSelect={() => focusStripColumn(hostSession, col.id)}
							/>
						))}
					</nav>
				) : null}
				{narrow && strip.columns.length > 1 ? (
					<div className={styles.phoneSwitcher} data-sidequest-switcher="">
						<IconButton
							aria-label="Previous sidequest"
							density="compact"
							disabled={focusedIndex <= 0}
							hierarchy="tertiary"
							onClick={() => focusStripColumn(hostSession, strip.columns[focusedIndex - 1]!.id)}
						>
							<ChevronLeftIcon />
						</IconButton>
						<span>
							Sidequest {focusedIndex + 1} of {strip.columns.length}
						</span>
						<IconButton
							aria-label="Next sidequest"
							density="compact"
							disabled={focusedIndex >= strip.columns.length - 1}
							hierarchy="tertiary"
							onClick={() => focusStripColumn(hostSession, strip.columns[focusedIndex + 1]!.id)}
						>
							<ChevronRightIcon />
						</IconButton>
					</div>
				) : null}
				<div className={stripClass} data-sidequest-strip="" ref={stripRef}>
					{shownColumns.map((col) => (
						<div
							className={`${styles.column} ${col.id === strip.focusedId && strip.columns.length > 1 ? styles.columnFocused : ""}`}
							data-sidequest-column={col.kind === "session" ? col.session : col.id}
							data-sidequest-kind={col.kind}
							key={col.id}
							onPointerDown={() => {
								if (strip.focusedId !== col.id) focusStripColumn(hostSession, col.id);
							}}
							ref={(node) => registerEl(col.id, node)}
						>
							{col.kind === "draft" ? (
								<DraftSidequestColumn
									column={col}
									hostSession={hostSession}
									onClose={() => closeStripColumn(hostSession, col.id)}
									onCreated={refresh}
								/>
							) : (
								<LiveSidequestColumn
									column={col}
									hostSession={hostSession}
									onClose={() => closeStripColumn(hostSession, col.id)}
									onRefresh={refresh}
									stripHandle={handle}
									version={version}
								/>
							)}
						</div>
					))}
				</div>
			</div>
		</SidequestStripContext.Provider>
	);
}

function ColumnPill({
	col,
	index,
	active,
	onSelect,
}: {
	readonly col: DraftColumn | SessionColumn;
	readonly index: number;
	readonly active: boolean;
	readonly onSelect: () => void;
}) {
	const wsHold = useWorkspace(col.kind === "session" ? col.session : undefined, INFO_READ);
	const label =
		col.kind === "draft"
			? "New sidequest"
			: wsHold.kind === "ready" && wsHold.held.data.info.present
				? wsHold.held.data.info.name
				: `Sidequest ${index + 1}`;
	return (
		<button
			aria-current={active ? "true" : undefined}
			className={`${styles.columnPill} ${active ? styles.columnPillActive : ""}`}
			onClick={onSelect}
			title={label}
			type="button"
		>
			{label}
		</button>
	);
}

function DraftSidequestColumn({
	hostSession,
	column,
	onClose,
	onCreated,
}: {
	readonly hostSession: SessionId;
	readonly column: DraftColumn;
	readonly onClose: () => void;
	readonly onCreated: () => void;
}) {
	const narrow = useNarrowViewport();
	const hold = useHeld(HandoffService, EMPTY_PARAMS, NO_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const parentHold = useWorkspace(column.parentName === undefined ? column.parentSession : undefined, INFO_READ);
	const parentName =
		column.parentName ??
		(parentHold.kind === "ready" && parentHold.held.data.info.present ? parentHold.held.data.info.name : "Parent chat");
	const flight = useInFlight(column.id);
	const [elapsedSec, setElapsedSec] = useState(0);
	const fieldRef = useRef<HTMLTextAreaElement>(null);

	const summarizing = flight?.status === "summarizing";

	useEffect(() => {
		if (!summarizing || flight === undefined) {
			setElapsedSec(0);
			return;
		}
		const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - flight.startedAt) / 1000)));
		tick();
		const timer = window.setInterval(tick, 1000);
		return () => window.clearInterval(timer);
	}, [summarizing, flight]);

	useEffect(() => {
		if (!summarizing && !matchMedia("(pointer: coarse)").matches) {
			fieldRef.current?.focus();
		}
	}, [summarizing]);

	const runSubmit = useCallback(() => {
		if (service === undefined || getInFlight(column.id)?.status === "summarizing") return;
		const trimmed = column.intent.trim();
		const startedAt = Date.now();
		setInFlight(column.id, {
			status: "summarizing",
			startedAt,
			prompt: trimmed,
			...(column.model === undefined ? {} : { model: column.model }),
		});

		void service.plain
			.handoff(
				{
					session: column.parentSession,
					timestamp: column.parentTimestamp,
					clientRequestId: column.id,
					...(column.parentConversation === undefined ? {} : { conversation: column.parentConversation }),
					...(column.model === undefined ? {} : { model: column.model }),
					...(trimmed.length === 0 ? {} : { instructions: trimmed, start: true }),
				},
				BACKGROUND_CONTEXT,
			)
			.then((result) => {
				setInFlight(column.id, undefined);
				promoteDraftToSession(hostSession, column.id, {
					session: result.session,
					parentSession: column.parentSession,
					...(result.sidequest?.parentConversation !== undefined
						? { parentConversation: result.sidequest.parentConversation }
						: column.parentConversation !== undefined
							? { parentConversation: column.parentConversation }
							: {}),
					...(result.sidequest?.parentEntryId !== undefined ? { parentEntryId: result.sidequest.parentEntryId } : {}),
				});
				onCreated();
			})
			.catch((error: unknown) => {
				const message = error instanceof Error ? error.message : String(error);
				console.error("[handoff-chat] sidequest handoff failed:", error);
				setInFlight(column.id, {
					status: "failed",
					startedAt,
					prompt: trimmed,
					...(column.model === undefined ? {} : { model: column.model }),
					error: message,
				});
			});
	}, [service, column, hostSession, onCreated]);

	const onSubmit = useCallback(
		(event: FormEvent) => {
			event.preventDefault();
			runSubmit();
		},
		[runSubmit],
	);

	const onKeyDown = useCallback(
		(event: KeyboardEvent<HTMLTextAreaElement>) => {
			if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
				event.preventDefault();
				runSubmit();
			}
		},
		[runSubmit],
	);

	const focusField = useCallback(() => fieldRef.current?.focus(), []);

	return (
		<>
			<header className={styles.columnHeader}>
				<div className={styles.breadcrumbs}>
					<span className={styles.crumbCurrent}>New sidequest</span>
					<span className={styles.crumbSep}>·</span>
					<span className={styles.quiet}>from {parentName}</span>
				</div>
				<div className={styles.headerActions}>
					<Tooltip.Root disabled={narrow}>
						<Tooltip.Trigger
							render={
								<IconButton
									aria-label="Close sidequest"
									data-sidequest-close=""
									density="compact"
									hierarchy="tertiary"
									onClick={onClose}
								>
									<CloseIcon />
								</IconButton>
							}
						/>
						<Tooltip.Portal>
							<Tooltip.Positioner>
								<Tooltip.Popup>Close pane</Tooltip.Popup>
							</Tooltip.Positioner>
						</Tooltip.Portal>
					</Tooltip.Root>
				</div>
			</header>
			{summarizing ? (
				<div aria-live="polite" className={styles.statusBar} data-handoff-status="" role="status">
					<span className={styles.workingMark}>
						<WorkingMark working />
					</span>
					<span>Summarizing chat up to this answer… ({elapsedSec}s)</span>
				</div>
			) : null}
			<div className={styles.draftBody} data-sidequest-draft="">
				{summarizing ? (
					<>
						{flight.prompt.length > 0 ? (
							<div className={styles.draftBubble}>{flight.prompt}</div>
						) : (
							<span className={styles.draftLead}>Preparing a clean summary of the conversation up to that answer…</span>
						)}
						<span className={styles.quiet}>You can keep working in your main chat while this prepares.</span>
					</>
				) : (
					<>
						<p className={styles.draftLead}>
							Type your first prompt for this sidequest. When you send, the chat up to that answer will be summarized here
							while your main chat stays free.
						</p>
						{flight?.status === "failed" && flight.error !== undefined ? (
							<Notice.Root semantic="danger">
								<Notice.Icon />
								<Notice.Title role="alert">{flight.error}</Notice.Title>
							</Notice.Root>
						) : null}
						<form className={styles.draftForm} onSubmit={onSubmit}>
							<TextArea
								aria-label="First prompt for this sidequest"
								autoFocus
								data-handoff-intent=""
								disabled={service === undefined}
								maxLength={MAX_INSTRUCTIONS_LENGTH}
								onKeyDown={onKeyDown}
								onValueChange={(value: string) => updateDraftColumn(hostSession, column.id, { intent: value })}
								placeholder="What should this sidequest explore? (Enter to start)"
								ref={fieldRef}
								rows={4}
								style={{ width: "100%", resize: "vertical" }}
								value={column.intent}
							/>
							<div className={styles.draftFooter}>
								<SidequestModelPicker
									conversation={column.parentConversation}
									onPick={(model) => updateDraftColumn(hostSession, column.id, { model })}
									picked={column.model}
									returnFocus={focusField}
									session={column.parentSession}
								/>
								<Button
									data-handoff-submit=""
									density="compact"
									disabled={service === undefined}
									type="submit"
								>
									{flight?.status === "failed"
										? "Retry"
										: column.intent.trim().length === 0
											? "Summarize"
											: "Send"}
								</Button>
							</div>
						</form>
					</>
				)}
			</div>
		</>
	);
}

function SidequestModelPicker({
	session,
	conversation,
	picked,
	onPick,
	returnFocus,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey | undefined;
	readonly picked: ModelChoice | undefined;
	readonly onPick: ((model: ModelChoice) => void) | undefined;
	readonly returnFocus: () => void;
}) {
	const offered = useSessionModels(session, "own");
	const agent = useSessionAgent(session, MODEL_READ);
	const of = useMemo(
		() => (conversation === undefined ? undefined : { session, conversation }),
		[session, conversation],
	);
	const own = useHeld(ConversationChoice, of, MODEL_READ);
	const main = agent.kind === "ready" ? agent.held.data.model : undefined;
	const ran = conversation === undefined ? main : own.kind === "ready" ? (own.held.data.model ?? main) : undefined;
	if (offered.kind === "unavailable" || offered.kind === "failed") return null;
	const value = picked ?? ran;
	return (
		<div className={styles.modelSlot} data-handoff-model="">
			<span className={styles.caption}>Model</span>
			<ModelPicker
				models={offered.kind === "ready" && value !== undefined ? offered.rows : undefined}
				onChange={onPick}
				returnFocus={matchMedia("(pointer: coarse)").matches ? undefined : returnFocus}
				value={value ?? null}
			/>
		</div>
	);
}

function LiveSidequestColumn({
	hostSession,
	column,
	version,
	stripHandle,
	onRefresh,
	onClose,
}: {
	readonly hostSession: SessionId;
	readonly column: SessionColumn;
	readonly version: number;
	readonly stripHandle: SidequestStripHandle;
	readonly onRefresh: () => void;
	readonly onClose: () => void;
}) {
	const narrow = useNarrowViewport();
	const links = useLinks();
	const wsHold = useWorkspace(column.session, INFO_READ);
	const viewHold = useHeld(SidequestView, EMPTY_PARAMS, NO_READ);
	const viewService = viewHold.kind === "ready" ? viewHold.held : undefined;
	const [chain, setChain] = useState<readonly LineageNode[]>([]);
	const [selfRow, setSelfRow] = useState<SidequestRow | null>(null);
	const [{ main }, setTold] = useState<MainConversationTold>(NOT_TOLD);
	const composer = useRef<SessionComposerHandle>(null);

	useEffect(() => {
		if (viewService === undefined) return;
		let cancelled = false;
		const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
		viewService.plain
			.lineage({ session: column.session }, context)
			.then((res) => {
				if (!cancelled) {
					setChain(res.chain);
					setSelfRow(res.self);
				}
			})
			.catch(() => {
				if (!cancelled && !context.abortSignal?.aborted) {
					setChain([]);
					setSelfRow(null);
				}
			});
		return () => {
			cancelled = true;
			cancel();
		};
	}, [viewService, column.session, version]);

	const feed = useHeld(AgentConversation, main === undefined ? undefined : { session: column.session, conversation: main }, NO_READ);
	const writes = feed.kind === "ready" && feed.held.can.send !== undefined;
	const quote = useCallback((quoted: Quote) => composer.current?.quote(quoted), []);
	const pickModel = useCallback(() => composer.current?.pickModel(), []);

	const title =
		wsHold.kind === "ready" && wsHold.held.data.info.present
			? wsHold.held.data.info.name
			: (selfRow?.name ?? "Sidequest");

	if (wsHold.kind === "unavailable") {
		return (
			<>
				<header className={styles.columnHeader}>
					<div className={styles.breadcrumbs}>
						<span className={styles.crumbCurrent}>Sidequest unavailable</span>
					</div>
					<IconButton aria-label="Close sidequest" data-sidequest-close="" density="compact" hierarchy="tertiary" onClick={onClose}>
						<CloseIcon />
					</IconButton>
				</header>
				<NotAvailable />
			</>
		);
	}

	const ancestors = chain.slice(0, Math.max(0, chain.length - 1));

	return (
		<>
			<MainConversationOf onTold={setTold} session={column.session} />
			<header className={styles.columnHeader} data-sidequest-header={column.session}>
				<nav aria-label="Sidequest origin" className={styles.breadcrumbs} data-sidequest-breadcrumbs="">
					{ancestors.map((node, index) => {
						const label =
							node.name ??
							(node.state === "archived"
								? "Archived"
								: node.state === "deleted"
									? "Deleted"
									: "Chat");
						const key = `${node.session}-${index}`;
						return (
							<span className={styles.crumbSeg} key={key}>
								{node.accessible && node.conversation !== undefined && node.entryId !== undefined ? (
									<BreadcrumbJump
										conversation={node.conversation}
										entryId={node.entryId}
										hostSession={hostSession}
										label={label}
										session={node.session}
										stripHandle={stripHandle}
									/>
								) : (
									<span className={styles.crumbLink} title={node.state === "live" ? label : `Origin ${node.state}`}>
										{label}
									</span>
								)}
								<span className={styles.crumbSep}>›</span>
							</span>
						);
					})}
					<span className={styles.crumbCurrent} title={title}>
						{title}
					</span>
				</nav>
				<div className={styles.headerActions}>
					{selfRow?.promoted ? (
						<span className={styles.promotedBadge} data-sidequest-promoted="">
							Promoted
						</span>
					) : selfRow !== null && selfRow.canPromote ? (
						<PromoteButton
							currentName={title}
							currentWorkspace={selfRow.parentWorkspace}
							onPromoted={(updated) => {
								setSelfRow(updated);
								onRefresh();
							}}
							session={column.session}
						/>
					) : null}
					<Tooltip.Root disabled={narrow}>
						<Tooltip.Trigger
							render={
								<IconButton
									aria-label="Open full chat"
									data-sidequest-open-full=""
									density="compact"
									hierarchy="tertiary"
									onClick={() => links.open({ kind: "workspace", workspace: column.session }, { kind: "app", app: CODING_APP })}
								>
									<OpenInFullIcon />
								</IconButton>
							}
						/>
						<Tooltip.Portal>
							<Tooltip.Positioner>
								<Tooltip.Popup>Open full chat</Tooltip.Popup>
							</Tooltip.Positioner>
						</Tooltip.Portal>
					</Tooltip.Root>
					<Tooltip.Root disabled={narrow}>
						<Tooltip.Trigger
							render={
								<IconButton
									aria-label="Close sidequest"
									data-sidequest-close=""
									density="compact"
									hierarchy="tertiary"
									onClick={onClose}
								>
									<CloseIcon />
								</IconButton>
							}
						/>
						<Tooltip.Portal>
							<Tooltip.Positioner>
								<Tooltip.Popup>Close pane (keeps chat)</Tooltip.Popup>
							</Tooltip.Positioner>
						</Tooltip.Portal>
					</Tooltip.Root>
				</div>
			</header>
			{selfRow?.status === "summarizing" ? (
				<div aria-live="polite" className={styles.statusBar} data-handoff-status="" role="status">
					<span className={styles.workingMark}>
						<WorkingMark working />
					</span>
					<span>Summarizing chat up to this answer…</span>
				</div>
			) : null}
			{/* `data-transcript-session` scopes `answer-actions/place.ts` to this sidequest's own session! */}
			<div className={styles.columnBody} data-transcript-session={column.session}>
				<OpenConversationProvider value={undefined}>
					<AttachDrop to={composer}>
						<div className={styles.conversation}>
							<Transcript
								conversation={main}
								onPickModel={writes ? pickModel : undefined}
								onQuote={writes ? quote : undefined}
								session={column.session}
							/>
							<TranscriptDock>
								{writes && main !== undefined ? (
									<SessionComposer conversation={main} key={main} ref={composer} session={column.session} />
								) : null}
							</TranscriptDock>
						</div>
					</AttachDrop>
				</OpenConversationProvider>
			</div>
		</>
	);
}

function BreadcrumbJump({
	hostSession,
	session,
	label,
	conversation,
	entryId,
	stripHandle,
}: {
	readonly hostSession: SessionId;
	readonly session: SessionId;
	readonly label: string;
	readonly conversation: ConversationKey;
	readonly entryId: EntryId;
	readonly stripHandle: SidequestStripHandle;
}) {
	return (
		<TranscriptEntryLink conversation={conversation} entry={entryId} session={session}>
			{(href) => (
				<a
					className={styles.crumbLink}
					href={href}
					onClick={(event) => {
						// If it's an already-open column in this strip (and not the root), smoothly scroll straight to it.
						if (session !== hostSession && !event.metaKey && !event.ctrlKey && stripHandle.focusSession(session)) {
							event.preventDefault();
						}
					}}
					title={`Jump to response in ${label}`}
				>
					{label}
				</a>
			)}
		</TranscriptEntryLink>
	);
}

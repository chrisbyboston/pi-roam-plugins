// A sidequest's tab beside the chat it came from (`SidequestPane`): one of the session area's own tabs, so Pi Roam lays
// it out, names it, splits, drags and closes it, on a phone too.
// - A draft (`isDraftId`) starts empty: the answer it starts from, and Pi's composer. Its first message sums up the chat
//   to that answer in a new session; meanwhile the message shows as it will in the chat, and the tab then becomes the
//   session's, in place (`useBecomeSession`).
// - A session shows as a chat of the page's own: its transcript and composer, read as it is shown. The answers in it
//   have the same buttons (`data-transcript-session` tells `answer-actions` whose they are), so a sidequest starts
//   sidequests of its own.

import { Button, IconButton, Marker, Message, Tooltip } from "@earendil-works/elanor-react";
import { type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { AgentConversation, ConversationChoice, SessionPresence } from "@earendil-works/pi-roam/v1/sessions";
import {
	ErrorLine,
	NotAvailable,
	OpenInFullIcon,
	PageConnection,
	type RouteShape,
	slotOf,
	useHeld,
	useHost,
	useLinks,
	useMessages,
	useNarrowViewport,
	usePreHold,
	useRegistry,
	useWorkspace,
	type ViewRoute,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { ModelCommands, ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import {
	MainConversationOf,
	type MainConversationTold,
	NOT_TOLD,
	useSessionAgent,
} from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AttachDrop,
	Composer,
	type ComposerHandle,
	OpenConversationProvider,
	preHoldSessionComposer,
	type Quote,
	SessionComposer,
	type SessionComposerHandle,
	type SidePartProps,
	type SideTabNameProps,
	Transcript,
	TranscriptColumn,
	TranscriptDock,
	useMarkRead,
	useSessionSide,
	WorkingMark,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { askFocus, useAskedFocus } from "./ask-focus.ts";
import { HandoffService, MAX_INSTRUCTIONS_LENGTH } from "./contract.ts";
import { Drafts, type SidequestDraft, SidequestPane } from "./contract.web.ts";
import { connectionDown, handoffOf, isDraftId, isUnanswered, isWaiting, onWaiting, startDraft, wordsOf } from "./drafts.ts";
import { messages } from "./messages.ts";
import { PromoteButton } from "./promote-popover.tsx";
import styles from "./sidequest.module.css";
import { SidequestOrigin } from "./sidequest-origin.tsx";
import { useSidequestList } from "./sidequest-store.ts";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;
const INFO_READ = ["info"] as const;
const MODEL_READ = ["model"] as const;

/** The tab's piece: the session's or the draft's id. */
export const sidequestRoute: RouteShape<string> = {
	parse: ([id, ...inner]) => (id === undefined || id === "" ? undefined : { value: id, inner }),
	format: (id) => [id],
};

/** The tab: a draft's, or a session's (see the file's head). */
export function SidequestPaneView({ session: host, route }: SidePartProps<string>) {
	const id = route.value;
	return isDraftId(id) ? (
		<DraftPane id={id} key={id} route={route} />
	) : (
		<SessionPane host={host} key={id} session={id as SessionId} />
	);
}

/** The tab's name: the session's own, live; "New sidequest" for a draft. */
export function SidequestTabName({ value, onName }: SideTabNameProps<string>) {
	const { t } = useMessages(messages);
	const draft = isDraftId(value);
	const hold = useWorkspace(draft ? undefined : (value as unknown as WorkspaceId), INFO_READ);
	const info = hold.kind === "ready" ? hold.held.data.info : undefined;
	const name = draft ? t("newSidequest") : info?.present === true ? info.name : undefined;
	useEffect(() => onName(name), [name, onName]);
	return null;
}

/** The line above a sidequest: where it came from, and what can be done with the whole of it. */
function PaneHead({ origin, actions }: { readonly origin: ReactNode; readonly actions?: ReactNode }) {
	return (
		<header className={styles.head}>
			<div className={styles.headOrigin}>{origin}</div>
			{actions}
		</header>
	);
}

/** That the chat is being summed up, as the transcript's own marker: "Context handed off" takes its place. */
function Summarizing({ since }: { readonly since?: number }) {
	const { t } = useMessages(messages);
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (since === undefined) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [since]);
	const seconds = since === undefined ? 0 : Math.max(0, Math.floor((now - since) / 1000));
	return (
		<Marker.Root active data-handoff-status="">
			<Marker.Label>
				<span className={styles.summing}>
					<WorkingMark working />
					{t("summarizing")}
					{/* The count is for the eye: read out, it would interrupt every second. */}
					{seconds === 0 ? null : <span aria-hidden>{t("seconds", seconds)}</span>}
				</span>
			</Marker.Label>
		</Marker.Root>
	);
}

function DraftPane({ id, route }: { readonly id: string; readonly route: ViewRoute<string> }) {
	const { t } = useMessages(messages);
	const slot = slotOf(useHost(), Drafts, id);
	const draft = useSyncExternalStore(slot.subscribe, slot.read, slot.read);
	const ready = useSyncExternalStore(slot.subscribe, slot.ready, slot.ready);
	const session = draft?.session ?? undefined;
	const [loaded, setLoaded] = useState<SessionId>();
	useBecomeSession(id, loaded === session ? session : undefined, route);
	if (draft !== null)
		return (
			<>
				<OpenDraft draft={draft} id={id} />
				{session === undefined ? null : <LoadAhead onLoaded={setLoaded} session={session} />}
			</>
		);
	return ready ? (
		<div className={styles.gone} data-sidequest-gone="">
			{t("draftGone")}
		</div>
	) : null;
}

/**
 * Holds the conversation `session` shows while its draft still does, and tells `onLoaded` once it is here (or refused:
 * the session's tab says why), so the message never gives way to a loading chat for a moment.
 */
function LoadAhead({ session, onLoaded }: { readonly session: SessionId; readonly onLoaded: (session: SessionId) => void }) {
	const [{ main, agent }, setTold] = useState<MainConversationTold>(NOT_TOLD);
	const feed = useHeld(AgentConversation, main === undefined ? undefined : { session, conversation: main }, NO_READ);
	const preHold = usePreHold();
	useEffect(() => {
		if (main !== undefined) preHoldSessionComposer(preHold, session, main);
	}, [preHold, session, main]);
	const done = agent !== undefined || (main !== undefined && feed.kind !== "loading");
	useEffect(() => {
		if (done) onLoaded(session);
	}, [done, session, onLoaded]);
	return <MainConversationOf onTold={setTold} session={session} />;
}

/**
 * Turns a draft's tab into `session`'s once it has one: a tab looked at moves on in place (no step back to a draft that
 * is gone), one in the background is replaced where it stands, never taking the focus from what the person does.
 */
function useBecomeSession(id: string, session: SessionId | undefined, route: ViewRoute<string>): void {
	const slot = slotOf(useHost(), Drafts, id);
	const side = useSessionSide();
	const tabs = useSessionTabs();
	const { replace } = route;
	useEffect(() => {
		if (session === undefined) return;
		// An area's pane is named after its piece.
		const of = (value: string) => tabs?.views.find(({ pane }) => pane.endsWith(`/${encodeURIComponent(value)}`));
		const mine = of(id);
		if (tabs === undefined || mine === undefined || mine.shown) {
			// Its composer takes over the focus of this one, which waited without it.
			if (document.activeElement === null || document.activeElement.matches("body, [data-pane-body]")) askFocus(session);
			replace(session);
		}
		else if (of(session) === undefined) side?.open(SidequestPane, session, { focus: false });
		else {
			tabs.close([mine.pane]);
			slot.remove();
		}
	}, [id, session, tabs, side, replace, slot]);
}

function OpenDraft({ id, draft }: { readonly id: string; readonly draft: SidequestDraft }) {
	const { t } = useMessages(messages);
	const slot = slotOf(useHost(), Drafts, id);
	const hold = useHeld(HandoffService, EMPTY_PARAMS, NO_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const composer = useRef<ComposerHandle>(null);
	const [problem, setProblem] = useState<string>();
	const parent = useWorkspace(draft.parentSession as unknown as WorkspaceId, INFO_READ);
	const parentName = parent.kind === "ready" && parent.held.data.info.present ? parent.held.data.info.name : undefined;
	const { sent } = draft;

	const start = useCallback(
		async (text: string) => {
			if (service === undefined) throw new Error(hold.kind === "failed" ? hold.error : t("draftGone"));
			if (text.length > MAX_INSTRUCTIONS_LENGTH) throw new Error(t("tooLong"));
			setProblem(undefined);
			slot.set((now) => (now === null ? now : { ...now, sent: { text, at: Date.now() } }));
			await startDraft(slot, id, handoffOf(service));
		},
		[service, hold, slot, id, t],
	);
	// Sent, and nobody waits for it: by a page since loaded again or gone elsewhere, or on a connection that dropped.
	// Asked for again under the same name once connected, after a moment where the last call just failed. The composer
	// has no send of its own to put back then, so a refusal's words go back into it here.
	const waits = useSyncExternalStore(onWaiting, () => isWaiting(id));
	const connection = useRegistry(PageConnection);
	const connected = connection === undefined || connection === "connected";
	useEffect(() => {
		if (!connected) connectionDown(id);
	}, [connected, id]);
	useEffect(() => {
		if (service === undefined || !connected || waits || sent === null || draft.session !== null) return;
		const ask = () =>
			startDraft(slot, id, handoffOf(service)).catch((error: unknown) => {
				setProblem(wordsOf(error));
				if (sent.text !== "") composer.current?.fill(sent.text);
			});
		const timer = setTimeout(() => void ask(), isUnanswered(id) ? 1_000 : 0);
		return () => clearTimeout(timer);
	}, [service, connected, waits, sent, draft.session, slot, id]);

	const send = useCallback(
		(parts: readonly (string | { readonly label: string })[]) =>
			start(
				parts
					.map((part) => (typeof part === "string" ? part : `@${part.label}`))
					.join("")
					.trim(),
			),
		[start],
	);
	const where = useMemo(() => ({ workspace: draft.parentSession as unknown as WorkspaceId }), [draft.parentSession]);
	const onModel = useCallback(
		(model: NonNullable<SidequestDraft["model"]>) => slot.set((now) => (now === null ? now : { ...now, model })),
		[slot],
	);
	const footer = useMemo(() => <DraftModel draft={draft} onPick={onModel} />, [draft, onModel]);
	const notice = useMemo(
		() => (problem === undefined ? undefined : { text: problem, onClose: () => setProblem(undefined) }),
		[problem],
	);
	const root = useRef<HTMLDivElement>(null);
	useAskedFocus(id, root, sent === null);
	return (
		<div className={styles.pane} data-sidequest-draft={id} data-sidequest-sent={sent !== null || undefined} ref={root}>
			<PaneHead origin={<span className={styles.origin}>{parentName === undefined ? "" : t("from", parentName)}</span>} />
			<div className={styles.draft}>
				<TranscriptColumn>
					{sent === null ? (
						<div className={styles.intro}>
							{draft.snippet === "" ? null : <blockquote className={styles.quote}>{draft.snippet}</blockquote>}
							<p className={styles.explain}>{t("explain")}</p>
							<Button
								className={styles.summarizeOnly}
								data-handoff-summarize=""
								density="compact"
								disabled={service === undefined}
								hierarchy="tertiary"
								onClick={() =>
									void start("").catch((error: unknown) => setProblem(wordsOf(error)))
								}
							>
								{t("justSummarize")}
							</Button>
						</div>
					) : (
						<div className={styles.sent}>
							<Summarizing since={sent.at} />
							{sent.text === "" ? null : (
								<Message.Root align="end">
									<Message.Bubble>
										<Message.Text>{sent.text}</Message.Text>
									</Message.Bubble>
								</Message.Root>
							)}
						</div>
					)}
				</TranscriptColumn>
			</div>
			<TranscriptDock>
				{/* Kept while it waits, so a refused message comes back into it, and nothing moves when the chat takes over. */}
				<div className={sent === null ? undefined : styles.waits} inert={sent !== null}>
					<Composer
						draft={`sidequest/${id}`}
						footer={footer}
						notice={notice}
						placeholder={t("placeholder")}
						ref={composer}
						send={send}
						slots={WORDS_ONLY}
						where={where}
					/>
				</div>
			</TranscriptDock>
		</div>
	);
}

/** The composer's buttons (dictation) but no files or mentions: a first message is words alone. */
const WORDS_ONLY = ["controls"] as const;

/** The model the sidequest runs on: the picked one, else that of the conversation it starts from. */
function DraftModel({
	draft,
	onPick,
}: {
	readonly draft: SidequestDraft;
	readonly onPick: (model: NonNullable<SidequestDraft["model"]>) => void;
}) {
	const { parentSession: session, parentConversation: conversation, model } = draft;
	const offered = useSessionModels(session, "own");
	const agent = useSessionAgent(session, MODEL_READ);
	const of = useMemo(() => (conversation === null ? undefined : { session, conversation }), [session, conversation]);
	const own = useHeld(ConversationChoice, of, MODEL_READ);
	const main = agent.kind === "ready" ? agent.held.data.model : undefined;
	const runsOn = conversation === null ? main : own.kind === "ready" ? (own.held.data.model ?? main) : undefined;
	const value = model ?? runsOn;
	if (offered.kind === "unavailable" || offered.kind === "failed") return null;
	const models = offered.kind === "ready" && value !== undefined ? offered.rows : undefined;
	return (
		<div data-handoff-model="">
			<ModelCommands models={models} onChange={onPick} value={value ?? null} />
			<ModelPicker
				models={models}
				onChange={onPick}
				value={value ?? null}
				variant="ghost"
			/>
		</div>
	);
}

function SessionPane({ host, session }: { readonly host: SessionId; readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const links = useLinks();
	const side = useSessionSide();
	const { rows, refresh } = useSidequestList();
	const row = rows.find((each) => each.session === session);
	const workspace = useWorkspace(session as unknown as WorkspaceId, INFO_READ);
	const [{ main, agent }, setTold] = useState<MainConversationTold>(NOT_TOLD);
	const composer = useRef<SessionComposerHandle>(null);
	const feed = useHeld(AgentConversation, main === undefined ? undefined : { session, conversation: main }, NO_READ);
	const summarizing = row?.status === "summarizing";
	const writes = !summarizing && feed.kind === "ready" && feed.held.can.send !== undefined;
	const quote = useCallback((quoted: Quote) => composer.current?.quote(quoted), []);
	const pickModel = useCallback(() => composer.current?.pickModel(), []);
	// Shown here is read, as in the chat's own view, and the reader is there for the others in it.
	const { onShown, error } = useMarkRead(session);
	useHeld(SessionPresence, { session }, NO_READ);
	const composes = writes && main !== undefined;
	const root = useRef<HTMLDivElement>(null);
	useAskedFocus(session, root, composes);
	const info = workspace.kind === "ready" ? workspace.held.data.info : undefined;
	if (workspace.kind === "unavailable") return <NotAvailable />;
	const parent = row?.parentSession;
	const toParent =
		side !== undefined && parent !== undefined && parent !== host && rows.some((each) => each.session === parent)
			? () => side.open(SidequestPane, parent)
			: undefined;
	return (
		<div className={styles.pane} data-sidequest={session} data-transcript-session={session} ref={root}>
			<MainConversationOf onTold={setTold} session={session} />
			<PaneHead
				actions={
					<div className={styles.headActions}>
						{row === undefined || row.promoted || !row.canPromote || summarizing || info?.present !== true ? null : (
							<PromoteButton
								currentName={info.name}
								currentWorkspace={row.parentWorkspace}
								onPromoted={refresh}
								session={session}
							/>
						)}
						<Tooltip.Root disabled={narrow}>
							<Tooltip.Trigger
								render={
									<IconButton
										aria-label={t("openFull")}
										data-sidequest-open-full=""
										density="compact"
										hierarchy="tertiary"
										onClick={() => links.open({ kind: "workspace", workspace: session as unknown as WorkspaceId })}
									>
										<OpenInFullIcon />
									</IconButton>
								}
							/>
							<Tooltip.Portal>
								<Tooltip.Positioner>
									<Tooltip.Popup>{t("openFull")}</Tooltip.Popup>
								</Tooltip.Positioner>
							</Tooltip.Portal>
						</Tooltip.Root>
					</div>
				}
				origin={row === undefined ? null : <SidequestOrigin onOpen={toParent} row={row} />}
			/>
			<ErrorLine text={error ?? (agent?.kind === "failed" ? agent.error : undefined)} />
			{/* A subagent of the sidequest has no tab here: its area is the chat's it stands beside. */}
			<OpenConversationProvider value={undefined}>
				<AttachDrop to={composer}>
					<div className={styles.conversation}>
						<Transcript
							conversation={main}
							onPickModel={writes ? pickModel : undefined}
							onQuote={writes ? quote : undefined}
							onShown={onShown}
							session={session}
						/>
						<TranscriptDock>
							{summarizing ? (
								<Summarizing />
							) : composes && main !== undefined ? (
								<SessionComposer conversation={main} key={main} ref={composer} session={session} />
							) : null}
						</TranscriptDock>
					</div>
				</AttachDrop>
			</OpenConversationProvider>
		</div>
	);
}

// The Learn app view (`chrisbyboston.learn.app`): a calm, single-column explorable-explanation
// studio backed by its own dedicated `LearnLibrary` workspace (`Root → Learn → <lessons>`).

import {
	type ChildRow,
	type Context,
	PI_WORKSPACE,
	type SessionId,
	sessionOf,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { type SendPart, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	AppCannotShow,
	type AppProps,
	ArrowBackIcon,
	ChatBubbleIcon,
	ErrorLine,
	homePath,
	MenuBookIcon,
	MenuIcon,
	navigate,
	useLinks,
	useMakeIn,
	useMessages,
	useNarrowViewport,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useChrome } from "@earendil-works/pi-roam/v1/web/chrome";
import { firstOffered, ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import {
	FirstLogin,
	MainConversationOf,
	type MainConversationTold,
	NOT_TOLD,
	useNearestDefaults,
} from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AttachDrop,
	Composer,
	type ComposerHandle,
	type HandOver,
	type Quote,
	type SendHow,
	SessionComposer,
	type SessionComposerHandle,
	Transcript,
	TranscriptColumn,
	TranscriptDock,
	useMarkRead,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useMemo, useRef, useState } from "react";
import { useAboveKeyboard } from "./above-keyboard.ts";
import { LearnApp, LearnLibrary, TutorKind } from "./contract.ts";
import styles from "./learn.module.css";
import { LearnInlineContext } from "./learn-context.ts";
import { LessonFailure } from "./lesson-failure.tsx";
import { messages } from "./messages.ts";
import { shortTitleFromParts } from "./short-title.ts";

const PI_READ = ["info", "children"] as const;
const LIBRARY_READ = ["info", "children"] as const;
const SESSION_INFO = ["info"] as const;

function isPresentSession(
	row: ChildRow,
): row is ChildRow & { readonly presence: Extract<ChildRow["presence"], { readonly kind: "present" }> } {
	return row.kind === SessionWorkspace.name && row.presence.kind === "present";
}

function isPresentLibrary(row: ChildRow): boolean {
	return row.kind === LearnLibrary.name && row.presence.kind === "present";
}

/** The Learn app root component: single 44px bar, LearnLibrary-backed Chats drawer, inline stream. */
export function LearnAppView({ root, path, focus }: AppProps) {
	// Hide Pi Roam's outer global top bar while Learn is mounted.
	useChrome(false);
	const app = useRef<HTMLDivElement>(null);
	useAboveKeyboard(app);

	const { t } = useMessages(messages);
	const links = useLinks();
	const narrow = useNarrowViewport();
	const pi = useWorkspace(PI_WORKSPACE, PI_READ);
	const [chatsOpen, setChatsOpen] = useState(false);

	const libraryRow = useMemo(() => {
		if (pi.kind !== "ready") return undefined;
		return pi.held.data.children.rows.find(isPresentLibrary);
	}, [pi]);

	const libraryId = libraryRow?.workspace;
	const library = useWorkspace(libraryId, LIBRARY_READ);

	const sessions = useMemo(() => {
		if (library.kind !== "ready") return [];
		return library.held.data.children.rows
			.filter(isPresentSession)
			.sort((a, b) => b.presence.touchedAt - a.presence.touchedAt);
	}, [library]);

	const focusLast = path.at(-1);
	const activeSessionId: SessionId | undefined =
		focus?.kind === "workspace" && focusLast?.kind === SessionWorkspace.name
			? sessionOf(focus.workspace)
			: undefined;

	const sessionInfo = useWorkspace(activeSessionId, SESSION_INFO);

	if (root === null && focus !== null && activeSessionId === undefined && focusLast?.kind !== LearnLibrary.name) {
		return <AppCannotShow app={LearnApp} target={focus} />;
	}

	const piId = pi.kind === "ready" ? pi.held.data.info.workspace : undefined;
	const lessonTitle =
		sessionInfo.kind === "ready" && sessionInfo.held.data.info.present
			? sessionInfo.held.data.info.name
			: "";

	// Make sessions directly inside the dedicated LearnLibrary when it exists (else create it first under Root).
	const startParentId = libraryId ?? piId;
	const libraryMake = library.kind === "ready" ? library.held.can.make : undefined;
	const piMake = pi.kind === "ready" ? pi.held.can.make : undefined;

	return (
		<div className={styles.app} data-learn-app="" ref={app}>
			<header className={styles.topBar}>
				<div className={styles.topLeft}>
					<button
						type="button"
						className={styles.iconBtn}
						aria-label={t("backHome")}
						onClick={() => navigate(homePath([]))}
					>
						<ArrowBackIcon />
					</button>
					<button
						type="button"
						className={styles.iconBtn}
						data-active={chatsOpen ? "true" : undefined}
						aria-label={chatsOpen ? t("hideChats") : t("showChats")}
						onClick={() => setChatsOpen((open) => !open)}
					>
						<MenuIcon />
					</button>
					{activeSessionId === undefined ? (
						<span className={styles.brand}>
							<MenuBookIcon />
							<span>{t("app")}</span>
						</span>
					) : (
						<button
							type="button"
							className={styles.iconBtn}
							aria-label={t("newChat")}
							onClick={() => {
								setChatsOpen(false);
								navigate(homePath([], LearnApp));
							}}
						>
							<AddIcon />
							{!narrow ? <span>{t("newChat")}</span> : null}
						</button>
					)}
				</div>

				{activeSessionId !== undefined ? <div className={styles.topTitle}>{lessonTitle}</div> : null}

				<div className={styles.topRight} />
			</header>

			<div className={styles.body}>
				{chatsOpen ? (
					<>
						<button
							type="button"
							className={styles.scrim}
							aria-label={t("hideChats")}
							onClick={() => setChatsOpen(false)}
						/>
						<aside className={styles.sidebar} aria-label={t("chats")}>
							<div className={styles.sectionLabel}>{t("chats")}</div>
							{pi.kind === "unavailable" || library.kind === "unavailable" ? (
								<div className={styles.emptyHint}>{t("piUnavailable")}</div>
							) : sessions.length === 0 ? (
								<div className={styles.emptyHint}>{t("noChatsYet")}</div>
							) : (
								sessions.map((row) => {
									const sid = sessionOf(row.workspace);
									return (
										<button
											key={row.workspace}
											type="button"
											className={styles.chatItem}
											data-active={activeSessionId === sid ? "true" : undefined}
											data-learn-chat=""
											onClick={() => {
												setChatsOpen(false);
												links.open(
													{ kind: "workspace", workspace: row.workspace },
													{ kind: "app", app: LearnApp },
												);
											}}
										>
											<ChatBubbleIcon />
											<span className={styles.chatLabel}>{row.name}</span>
										</button>
									);
								})
							)}
						</aside>
					</>
				) : null}

				<main className={styles.main}>
					{activeSessionId !== undefined ? (
						<LearnInlineContext.Provider value={true}>
							<LearnStreamView session={activeSessionId} />
						</LearnInlineContext.Provider>
					) : pi.kind === "failed" ? (
						<div className={styles.startWrap}>
							<ErrorLine text={pi.error} />
						</div>
					) : pi.kind === "ready" && startParentId !== undefined ? (
						<StartChatView
							defaultsPlace={startParentId}
							libraryId={libraryId}
							libraryMake={libraryMake}
							piMake={piMake}
							onStarted={(session) => {
								links.open({ kind: "workspace", workspace: session }, { kind: "app", app: LearnApp });
							}}
						/>
					) : null}
				</main>
			</div>
		</div>
	);
}

type MakeHandle = Extract<ReturnType<typeof useWorkspace<typeof PI_READ>>, { kind: "ready" }>["held"]["can"]["make"];

function StartChatView({
	defaultsPlace,
	libraryId,
	libraryMake,
	piMake,
	onStarted,
}: {
	readonly defaultsPlace: WorkspaceId;
	readonly libraryId: WorkspaceId | undefined;
	readonly libraryMake: MakeHandle;
	readonly piMake: MakeHandle;
	readonly onStarted: (session: SessionId) => void;
}) {
	const { t } = useMessages(messages);
	const makeIn = useMakeIn();
	const composer = useRef<ComposerHandle>(null);
	const offered = useSessionModels(defaultsPlace, "new");
	const models = offered.kind === "ready" ? offered.rows : undefined;
	const nearest = useNearestDefaults(defaultsPlace);
	const defaults = nearest.kind === "ready" ? nearest.defaults : undefined;
	const [pickedModel, setPickedModel] = useState<ModelChoice | null | undefined>(undefined);
	const [askedModel, setAskedModel] = useState(false);

	const shownModel = pickedModel === undefined ? (defaults?.model ?? firstOffered(models)) : pickedModel;
	const shownLocation = defaults?.location;
	const shownFolder =
		shownLocation?.kind === "folder" ? shownLocation.location : shownLocation === undefined ? undefined : null;

	const writes = useMemo(() => ({ workspace: defaultsPlace }), [defaultsPlace]);
	const footer = useMemo(
		() => (
			<ModelPicker
				addProvidersAt={defaultsPlace}
				models={models}
				onChange={setPickedModel}
				value={shownModel}
				variant="ghost"
			/>
		),
		[defaultsPlace, models, shownModel],
	);

	const canStart = libraryId !== undefined ? libraryMake !== undefined : piMake !== undefined;

	const send = async (parts: readonly SendPart[], _how: SendHow, context: Context, handOver?: HandOver) => {
		if (shownModel == null) {
			setAskedModel(true);
			throw new Error(t("chooseModelFirst"));
		}

		// Require the dedicated LearnLibrary workspace (auto-created on mount when missing).
		if (libraryId === undefined || libraryMake === undefined) {
			if (piMake === undefined) throw new Error(t("cantStartHere"));
			await piMake.makeWorkspace({ kind: LearnLibrary.name, name: t("app"), input: {} }, context);
			throw new Error(t("cantStartHere"));
		}

		const { workspace } = await libraryMake.makeWorkspace(
			{
				kind: SessionWorkspace.name,
				name: shortTitleFromParts(parts, t("sessionName")),
				input: {
					model: shownModel,
					...(defaults?.shared === false ? { shared: false } : {}),
					...(defaults?.location === undefined ? {} : { location: defaults.location }),
					opensWith: LearnApp,
				},
			},
			context,
		);
		const session = sessionOf(workspace);
		// Attach TutorKind before handing over message #1 so turn 1 activates visual-first tutor mode.
		await makeIn(session, TutorKind, { name: t("tutorTitle"), input: {} }, context);
		handOver?.(session);
		onStarted(session);
	};

	return (
		<div className={styles.startWrap}>
			<AttachDrop to={composer}>
				<TranscriptColumn>
					<div className={styles.startStack} data-learn-start="">
						<h1 className={styles.startHeading}>{t("whatToLearn")}</h1>
						{!canStart ? <ErrorLine text={t("cantStartHere")} /> : null}
						{askedModel ? (
							<div className={styles.startLogin}>
								<FirstLogin workspace={defaultsPlace} />
							</div>
						) : null}
						<Composer
							draft="learn/start"
							footer={footer}
							location={shownFolder}
							placeholder={t("composerPlaceholder")}
							ref={composer}
							send={send}
							where={writes}
						/>
					</div>
				</TranscriptColumn>
			</AttachDrop>
		</div>
	);
}

function LearnStreamView({ session }: { readonly session: SessionId }) {
	const [told, setTold] = useState<MainConversationTold>(NOT_TOLD);
	const main = told.main;
	const composer = useRef<SessionComposerHandle>(null);
	const { onShown } = useMarkRead(session);
	const quote = useCallback((quoted: Quote) => composer.current?.quote(quoted), []);
	const pickModel = useCallback(() => composer.current?.pickModel(), []);
	const [failuresKnown, setFailuresKnown] = useState(false);

	return (
		<div className={styles.streamPane} data-learn-failures={failuresKnown ? "card" : undefined}>
			<MainConversationOf onTold={setTold} session={session} />
			<AttachDrop to={composer}>
				<div className={styles.streamScroll}>
					<Transcript
						conversation={main}
						onPickModel={pickModel}
						onQuote={quote}
						onShown={onShown}
						session={session}
					/>
					<TranscriptDock>
						{main !== undefined ? (
							<>
								<LessonFailure
									conversation={main}
									onKnown={setFailuresKnown}
									onPickModel={pickModel}
									session={session}
								/>
								<SessionComposer conversation={main} ref={composer} session={session} />
							</>
						) : null}
					</TranscriptDock>
				</div>
			</AttachDrop>
		</div>
	);
}

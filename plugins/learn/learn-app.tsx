// The Learn app view (`chrisbyboston.learn.app`): a calm, single-column explorable-explanation
// studio backed by the reader's own `LearnLibrary` workspace (`Learn → <lessons>`, where `useOwnPlace` says).

import { type ChildRow, type Context, type SessionId, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { type SendPart, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	AppCannotShow,
	type AppProps,
	ErrorLine,
	MenuIcon,
	navigate,
	useLinks,
	useMakeIn,
	useMessages,
	useNarrowViewport,
	useSheet,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useChrome } from "@earendil-works/pi-roam/v1/web/chrome";
import { firstOffered, ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { FirstLogin, useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AttachDrop,
	Composer,
	type ComposerHandle,
	type HandOver,
	type SendHow,
	TranscriptColumn,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useMemo, useRef, useState } from "react";
import { useAboveKeyboard } from "./above-keyboard.ts";
import { LearnApp, LearnLibrary, TutorKind } from "./contract.ts";
import styles from "./learn.module.css";
import { DRAWER, LearnDrawer, LearnSidebar, useRailCollapsed } from "./learn-rail.tsx";
import { LessonView } from "./lesson-view.tsx";
import { messages } from "./messages.ts";
import { useOwnPlace, useStartPath } from "./own-place.ts";
import { shortTitleFromParts } from "./short-title.ts";
import { useWhenKnown } from "./when-known.ts";

const PARENT_READ = ["info", "children"] as const;
const LIBRARY_READ = ["children"] as const;
const SESSION_INFO = ["info"] as const;
/** The width (px) from which the sidebar, a lesson and what is open beside it all fit. */
const ROOM_FOR_ALL = 1280;

function isPresentSession(
	row: ChildRow,
): row is ChildRow & { readonly presence: Extract<ChildRow["presence"], { readonly kind: "present" }> } {
	return row.kind === SessionWorkspace.name && row.presence.kind === "present";
}

function isPresentLibrary(row: ChildRow): boolean {
	return row.kind === LearnLibrary.name && row.presence.kind === "present";
}

/** The Learn app: its sidebar (a drawer under a slim bar on a phone) beside the start or the lesson. */
export function LearnAppView({ root, path, focus }: AppProps) {
	// Hide Pi Roam's outer global top bar while Learn is mounted.
	useChrome(false);
	const app = useRef<HTMLDivElement>(null);
	useAboveKeyboard(app);

	const { t } = useMessages(messages);
	const links = useLinks();
	const narrow = useNarrowViewport();
	const scope = useOwnPlace();
	const startPath = useStartPath();
	const parent = useWorkspace(scope ?? undefined, PARENT_READ);
	const [kept, setKept] = useRailCollapsed();
	// While something is open beside a lesson and both need the room, the sidebar is its icons.
	const [tucked, setTucked] = useState(false);
	const collapsed = kept || tucked;
	const setCollapsed = useCallback(
		(next: boolean) => {
			setTucked(false);
			setKept(next);
		},
		[setKept],
	);
	const onSide = useCallback((open: boolean) => setTucked(open && window.innerWidth < ROOM_FOR_ALL), []);
	const sheet = useSheet();
	const main = useRef<HTMLElement>(null);

	const libraryRow = useMemo(() => {
		if (parent.kind !== "ready") return undefined;
		return parent.held.data.children.rows.find(isPresentLibrary);
	}, [parent]);

	const libraryId = libraryRow?.workspace;
	const library = useWorkspace(libraryId, LIBRARY_READ);

	const lessons = useMemo(() => {
		if (library.kind !== "ready") return undefined;
		return library.held.data.children.rows
			.filter(isPresentSession)
			.sort((a, b) => b.presence.touchedAt - a.presence.touchedAt);
	}, [library]);

	const focusLast = path.at(-1);
	const activeSessionId: SessionId | undefined =
		focus?.kind === "workspace" && focusLast?.kind === SessionWorkspace.name ? sessionOf(focus.workspace) : undefined;

	const sessionInfo = useWorkspace(activeSessionId, SESSION_INFO);

	if (
		root === null &&
		focus !== null &&
		activeSessionId === undefined &&
		focusLast?.kind !== LearnLibrary.name &&
		focusLast?.kind !== Project.name
	) {
		return <AppCannotShow app={LearnApp} target={focus} />;
	}

	const parentId = parent.kind === "ready" ? parent.held.data.info.workspace : undefined;
	const lessonTitle =
		sessionInfo.kind === "ready" && sessionInfo.held.data.info.present ? sessionInfo.held.data.info.name : "";

	// Make sessions directly inside the dedicated LearnLibrary when it exists (else create it first in `useOwnPlace`'s).
	const startParentId = libraryId ?? parentId;
	const libraryMake = library.kind === "ready" ? library.held.can.make : undefined;
	const parentMake = parent.kind === "ready" ? parent.held.can.make : undefined;
	const rail = {
		parent: parentId,
		library: libraryId,
		lessons,
		shown: activeSessionId,
		error: parent.kind === "unavailable" || library.kind === "unavailable" ? t("piUnavailable") : undefined,
		sheet,
	};

	return (
		<div className={styles.app} data-learn-app="" ref={app}>
			{narrow ? (
				<header className={styles.topBar}>
					<button
						type="button"
						className={styles.iconBtn}
						aria-label={t("showChats")}
						onClick={() => sheet.open(DRAWER)}
					>
						<MenuIcon />
					</button>
					<div className={styles.topTitle}>{activeSessionId === undefined ? t("app") : lessonTitle}</div>
					{activeSessionId === undefined ? null : (
						<button
							type="button"
							className={styles.iconBtn}
							aria-label={t("newChat")}
							onClick={() => navigate(startPath)}
						>
							<AddIcon />
						</button>
					)}
				</header>
			) : null}

			<div className={styles.body}>
				{narrow ? (
					<LearnDrawer {...rail} within={main} />
				) : (
					<LearnSidebar {...rail} collapsed={collapsed} setCollapsed={setCollapsed} />
				)}

				<div className={styles.page}>
					<main className={styles.main} ref={main}>
						{activeSessionId !== undefined ? (
							<LessonView
								key={activeSessionId}
								onSide={onSide}
								session={activeSessionId}
								// The open sidebar marks the lesson shown; without it a line above the lesson names it, as in Coding.
								title={!narrow && collapsed ? lessonTitle : undefined}
							/>
						) : scope === null ? (
							<ErrorLine text={t("chooseProject")} />
						) : parent.kind === "failed" ? (
							<div className={styles.startWrap}>
								<ErrorLine text={parent.error} />
							</div>
						) : parent.kind === "ready" && startParentId !== undefined ? (
							<StartChatView
								key={scope}
								scope={scope}
								defaultsPlace={startParentId}
								libraryId={libraryId}
								libraryMake={libraryMake}
								parentMake={parentMake}
								onStarted={(session) => {
									links.open({ kind: "workspace", workspace: session }, { kind: "app", app: LearnApp });
								}}
							/>
						) : null}
					</main>
				</div>
			</div>
		</div>
	);
}

type MakeHandle = Extract<
	ReturnType<typeof useWorkspace<typeof LIBRARY_READ>>,
	{ kind: "ready" }
>["held"]["can"]["make"];

function StartChatView({
	scope,
	defaultsPlace,
	libraryId,
	libraryMake,
	parentMake,
	onStarted,
}: {
	readonly scope: WorkspaceId | null | undefined;
	readonly defaultsPlace: WorkspaceId;
	readonly libraryId: WorkspaceId | undefined;
	readonly libraryMake: MakeHandle;
	readonly parentMake: MakeHandle;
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

	const make = useWhenKnown(libraryMake);
	const canStart = libraryId !== undefined ? libraryMake !== undefined : parentMake !== undefined;

	const send = async (parts: readonly SendPart[], _how: SendHow, context: Context, handOver?: HandOver) => {
		if (shownModel == null) {
			setAskedModel(true);
			throw new Error(t("chooseModelFirst"));
		}

		if (!canStart) throw new Error(t("cantStartHere"));
		if (libraryId === undefined)
			await parentMake?.makeWorkspace({ kind: LearnLibrary.name, name: t("app"), input: {} }, context);
		// A library just made is held a moment later.
		const { workspace } = await (await make(context)).makeWorkspace(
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
							draft={scope ? `learn/start/${scope}` : "learn/start"}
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

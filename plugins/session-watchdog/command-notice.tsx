// Running commands shown under a session's composer: a quiet line after 60 s of output, a warning notice once a command
// has gone quiet, and an interrupt popover with optional steering guidance. One CommandRow per task owns the popover so
// it and its typed guidance survive transitions between quiet line, warning, and ended states.

import { Button, Field, Notice, TextArea } from "@earendil-works/elanor-react";
import { type SessionId, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Access,
	ErrorLine,
	Popover,
	type Popup,
	useAction,
	useHeld,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import {
	type ComposerButtonProps,
	type SessionSide,
	StepsPane,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	createContext,
	memo,
	type ReactNode,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import styles from "./command-notice.module.css";
import { durationParts, nextTickDelay, singleLineCommand, visibleCommands } from "./command-timing.ts";
import { Commands, type RunningCommand } from "./contract.ts";
import { messages } from "./messages.ts";

/** Injectable clock for deterministic tests; defaults to `Date.now`. */
export const WatchdogClock = createContext<() => number>(() => Date.now());

const RUNNING_READ = ["running"] as const;
const NO_READ = [] as const;
const EMPTY: readonly RunningCommand[] = [];

type StopAccess = Access<typeof Commands, "stop">;
type SendAccess = Access<typeof AgentConversation, "send">;

/**
 * Composer part in the `below` slot: shows long-running and quiet commands for the composer's session conversation.
 * Renders nothing outside a session or when no command has run for 60 s or gone quiet.
 */
export function RunningCommands({ where }: ComposerButtonProps) {
	if (where.session === undefined || where.conversation === undefined) return null;
	return (
		<SessionRunningCommands
			conversation={where.conversation}
			key={`${where.session}/${where.conversation}`}
			session={where.session}
		/>
	);
}

function SessionRunningCommands({
	session,
	conversation,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
}) {
	const params = useMemo(() => ({ session, conversation }), [session, conversation]);
	const hold = useHeld(Commands, params, RUNNING_READ);
	const running = hold.kind === "ready" ? hold.held.data.running : EMPTY;
	const stop = hold.kind === "ready" ? hold.held.can.stop : undefined;
	const now = useRunningClock(running);
	const { shown, more } = useMemo(() => visibleCommands(running, now), [running, now]);
	const { t } = useMessages(messages);
	const [openTask, setOpenTask] = useState<number>();

	const onPopoverOpenChange = useCallback((task: number, open: boolean) => {
		setOpenTask((current) => (open ? task : current === task ? undefined : current));
	}, []);

	// Keep the row whose interrupt popover is open mounted even if the command drops out of `shown` or ends.
	const rows = useMemo((): readonly { readonly task: number; readonly command: RunningCommand | undefined }[] => {
		const list: { readonly task: number; readonly command: RunningCommand | undefined }[] = shown.map((command) => ({
			task: command.task,
			command,
		}));
		if (openTask !== undefined && !shown.some((command) => command.task === openTask)) {
			const live = running.find((command) => command.task === openTask);
			list.push({ task: openTask, command: live });
		}
		return list;
	}, [shown, running, openTask]);

	switch (hold.kind) {
		case "loading":
		case "unavailable":
		case "failed":
			return null;
		case "ready":
			if (rows.length === 0) return null;
			return (
				<VisibleCommands
					conversation={conversation}
					moreText={more > 0 ? t("andMore", more) : undefined}
					now={now}
					onPopoverOpenChange={onPopoverOpenChange}
					rows={rows}
					session={session}
					stop={stop}
				/>
			);
	}
}

/**
 * Holds `AgentConversation` (no state read) only while at least one row shows and the reader has `stop`, so Send is
 * known as soon as the interrupt popover opens without starting holds while idle.
 */
function VisibleCommands({
	session,
	conversation,
	rows,
	moreText,
	now,
	stop,
	onPopoverOpenChange,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly rows: readonly { readonly task: number; readonly command: RunningCommand | undefined }[];
	readonly moreText: string | undefined;
	readonly now: number;
	readonly stop: StopAccess | undefined;
	readonly onPopoverOpenChange: (task: number, open: boolean) => void;
}) {
	const side = useSessionSide();
	const conversationParams = useMemo(
		() => (stop === undefined ? undefined : { session, conversation }),
		[stop, session, conversation],
	);
	const feed = useHeld(AgentConversation, conversationParams, NO_READ);
	const sender = feed.kind === "ready" ? feed.held.can.send : undefined;

	return (
		<div className={styles.list} data-watchdog-commands="">
			{rows.map(({ task, command }) => (
				<CommandRow
					command={command}
					conversation={conversation}
					key={task}
					now={now}
					onPopoverOpenChange={onPopoverOpenChange}
					sender={sender}
					side={side}
					stop={stop}
					task={task}
				/>
			))}
			{moreText === undefined ? null : (
				<div className={styles.more} data-watchdog-more="">
					{moreText}
				</div>
			)}
		</div>
	);
}

/** One shared timer while any command is running: ticks by the minute (or second under a minute). */
function useRunningClock(running: readonly RunningCommand[]): number {
	const clock = useContext(WatchdogClock);
	const [tick, setTick] = useState(0);
	const now = clock();
	const delay = nextTickDelay(running, now);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `tick` forces re-arming when consecutive ticks share the same `delay`.
	useEffect(() => {
		if (delay === undefined) return undefined;
		const timer = setTimeout(() => setTick((count) => count + 1), delay);
		return () => clearTimeout(timer);
	}, [delay, tick]);

	return now;
}

/** Formats `ms` using the plugin's messages. */
function useDurationText(): (ms: number) => string {
	const { t } = useMessages(messages);
	return useCallback(
		(ms: number) => {
			const parts = durationParts(ms);
			switch (parts.kind) {
				case "seconds":
					return t("durationSeconds", parts.seconds);
				case "minutes":
					return t("durationMinutes", parts.minutes);
				case "hours":
					return parts.minutes === 0
						? t("durationHours", parts.hours)
						: t("durationHoursMinutes", parts.hours, parts.minutes);
			}
		},
		[t],
	);
}

/**
 * One running command row and its interrupt popover. Owning the popover here keeps an open popover and its guidance
 * text mounted when the command flips between quiet line and warning, or ends before the person submits.
 */
const CommandRow = memo(function CommandRow({
	task,
	command,
	conversation,
	now,
	stop,
	sender,
	side,
	onPopoverOpenChange,
}: {
	readonly task: number;
	/** `undefined` once the command has ended while its interrupt popover was open. */
	readonly command: RunningCommand | undefined;
	readonly conversation: ConversationKey;
	readonly now: number;
	readonly stop: StopAccess | undefined;
	readonly sender: SendAccess | undefined;
	readonly side: SessionSide | undefined;
	readonly onPopoverOpenChange: (task: number, open: boolean) => void;
}) {
	const { t } = useMessages(messages);
	const formatDuration = useDurationText();
	const keepAction = useAction(stop);
	const popup = usePopup();
	const running = useRef<AbortController | undefined>(undefined);
	const anchorRef = useRef<HTMLDivElement>(null);
	const anchor = useRef<HTMLButtonElement>(null);
	const frame = useRef<HTMLDivElement>(null);
	const fieldRef = useRef<HTMLTextAreaElement>(null);
	const cancelRef = useRef<HTMLButtonElement>(null);
	const [opening, setOpening] = useState(0);
	const { open, onOpenChange } = popup;
	const ended = command === undefined;

	const asked = useMemo<Popup>(
		() => ({
			...popup,
			onOpenChange: (next: boolean) => {
				if (next || running.current === undefined) {
					onOpenChange(next);
					onPopoverOpenChange(task, next);
				}
			},
		}),
		[popup, onOpenChange, onPopoverOpenChange, task],
	);

	// Sync close triggered externally (e.g. history Back traversal) and abort any in-flight call.
	useEffect(() => {
		onPopoverOpenChange(task, open);
		if (!open) running.current?.abort();
	}, [open, onPopoverOpenChange, task]);

	useEffect(() => () => onPopoverOpenChange(task, false), [onPopoverOpenChange, task]);

	const closePopover = useCallback(() => {
		onOpenChange(false);
		onPopoverOpenChange(task, false);
	}, [onOpenChange, onPopoverOpenChange, task]);

	const onTriggerClick = () => setOpening((count) => count + 1);
	const finalFocus = (): HTMLElement | false => backTo(anchor.current, frame.current);

	const onKeepWaiting = () => {
		if (stop === undefined || command === undefined) return;
		void keepAction.run((ctx) => stop.keepWaiting({ task: command.task }, ctx));
	};

	const onInspect = () => {
		if (side === undefined || command === undefined || command.toolCall === "") return;
		side.open(StepsPane, { conversation, run: command.toolCall, step: command.toolCall });
	};

	let content: ReactNode = null;
	if (command !== undefined) {
		const runTime = formatDuration(now - command.startedAt);
		const line = singleLineCommand(command.command);
		if (command.quietSince === null) {
			content = (
				<div className={styles.quietRow} data-watchdog-quiet-line={command.task}>
					<code className={styles.quietCommand} title={command.command}>
						{line}
					</code>
					<span className={styles.quietDuration}>{t("runningFor", runTime)}</span>
					{stop === undefined ? null : (
						<Popover.Trigger
							onClick={onTriggerClick}
							ref={anchor}
							render={
								<Button
									className={styles.quietButton}
									data-watchdog-interrupt=""
									density="compact"
									hierarchy="tertiary"
								>
									{t("interrupt")}
								</Button>
							}
						/>
					)}
				</div>
			);
		} else {
			const quietTime = formatDuration(now - command.quietSince);
			const showInspect = side !== undefined && command.toolCall !== "";
			const hasActions = stop !== undefined || showInspect;
			content = (
				<Notice.Root
					className={styles.warning}
					data-watchdog-warning={command.task}
					defaultOpen
					live
					semantic="warning"
				>
					<Notice.Icon />
					<Notice.Title className={styles.warningTitle}>
						<span className={styles.warningPhrase}>{t("commandRunningFor", runTime)}</span>
						<span aria-hidden="true" className={styles.separator}>
							{" · "}
						</span>
						<span className={styles.warningPhrase}>{t("noOutputFor", quietTime)}</span>
					</Notice.Title>
					<Notice.Detail className={styles.warningDetail}>
						<code className={styles.warningCommand} title={command.command}>
							{line}
						</code>
						<ErrorLine text={keepAction.error} />
					</Notice.Detail>
					{hasActions ? (
						<Notice.Actions className={styles.warningActions}>
							{stop === undefined ? null : (
								<>
									<Popover.Trigger
										onClick={onTriggerClick}
										ref={anchor}
										render={
											<Notice.Action className={styles.warningAction} data-watchdog-interrupt="">
												{t("interruptCommand")}
											</Notice.Action>
										}
									/>
									<Notice.Action
										aria-busy={keepAction.pending || undefined}
										className={styles.warningAction}
										data-watchdog-keep-waiting=""
										disabled={keepAction.pending}
										onClick={onKeepWaiting}
									>
										{t("keepWaiting")}
									</Notice.Action>
								</>
							)}
							{showInspect ? (
								<Notice.Action className={styles.warningAction} data-watchdog-inspect="" onClick={onInspect}>
									{t("inspect")}
								</Notice.Action>
							) : null}
						</Notice.Actions>
					) : null}
				</Notice.Root>
			);
		}
	}

	return (
		<div className={styles.row}>
			<div aria-hidden="true" className={styles.anchor} ref={anchorRef} />
			<Popover.Root modal="trap-focus" popup={asked}>
				{content}
				{stop === undefined && !open ? null : (
					<Popover.Portal>
						<Popover.Positioner align="start" anchor={anchorRef} side="top" sideOffset={6}>
							<Popover.Popup
								className={styles.popover}
								data-watchdog-popover=""
								finalFocus={finalFocus}
								initialFocus={sender !== undefined ? fieldRef : cancelRef}
								key={opening}
								ref={frame}
							>
								<InterruptForm
									cancelRef={cancelRef}
									close={closePopover}
									ended={ended}
									fieldRef={fieldRef}
									running={running}
									sender={sender}
									stop={stop}
									task={task}
								/>
							</Popover.Popup>
						</Popover.Positioner>
					</Popover.Portal>
				)}
			</Popover.Root>
		</div>
	);
});

/** Keeps the request id stable across retries of the same guidance text. */
type SteerAttempt = {
	readonly text: string;
	readonly requestId: string;
	sent: boolean;
};

function InterruptForm({
	task,
	stop,
	sender,
	ended,
	fieldRef,
	cancelRef,
	running,
	close,
}: {
	readonly task: number;
	readonly stop: StopAccess | undefined;
	readonly sender: SendAccess | undefined;
	readonly ended: boolean;
	readonly fieldRef: RefObject<HTMLTextAreaElement | null>;
	readonly cancelRef: RefObject<HTMLButtonElement | null>;
	readonly running: RefObject<AbortController | undefined>;
	readonly close: () => void;
}) {
	const { t } = useMessages(messages);
	const sendAction = useAction(sender);
	const interruptAction = useAction(stop);
	const [guidance, setGuidance] = useState("");
	const [error, setError] = useState<string>();
	const [alreadyEnded, setAlreadyEnded] = useState(false);
	const steerAttempt = useRef<SteerAttempt | undefined>(undefined);
	const pending = sendAction.pending || interruptAction.pending;
	const gone = ended || alreadyEnded;

	const go = () => {
		if (running.current !== undefined || gone || stop === undefined) return;
		const abort = new AbortController();
		running.current = abort;
		setError(undefined);

		void (async () => {
			try {
				const trimmed = guidance.trim();
				if (trimmed !== "" && sender !== undefined) {
					if (steerAttempt.current === undefined || steerAttempt.current.text !== trimmed)
						steerAttempt.current = { text: trimmed, requestId: uuidv7(), sent: false };
					const attempt = steerAttempt.current;
					if (!attempt.sent) {
						const sent = await sendAction.run((ctx) =>
							sender.submit(
								{ parts: [trimmed], whenBusy: "steer", to: "agent", requestId: attempt.requestId },
								withAbortSignal(abort.signal, ctx),
							),
						);
						if (abort.signal.aborted) return;
						if (sent.kind === "failed") {
							setError(sent.error);
							return;
						}
						if (sent.kind !== "done") return;
						attempt.sent = true;
					}
				}

				const result = await interruptAction.run((ctx) =>
					stop.interrupt({ task }, withAbortSignal(abort.signal, ctx)),
				);
				if (abort.signal.aborted) return;
				if (result.kind === "failed") {
					setError(result.error);
					return;
				}
				if (result.kind !== "done") return;
				if (!result.value.interrupted) {
					setAlreadyEnded(true);
					return;
				}
				close();
			} finally {
				running.current = undefined;
			}
		})();
	};

	const shownError = gone ? t("alreadyEnded") : error;
	const showField = sender !== undefined || guidance !== "";

	return (
		<>
			<Popover.Title className={styles.popoverTitle}>{t("interruptCommand")}</Popover.Title>
			<Popover.Description className={styles.popoverDescription}>{t("interruptDescription")}</Popover.Description>
			{showField ? (
				<Field.Root className={styles.field}>
					<Field.Label className={styles.fieldLabel}>{t("guidanceLabel")}</Field.Label>
					<TextArea
						className={styles.textarea}
						data-watchdog-guidance=""
						disabled={pending}
						onKeyDown={(event) => {
							if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
								event.preventDefault();
								go();
							}
						}}
						onValueChange={setGuidance}
						ref={fieldRef}
						rows={2}
						value={guidance}
					/>
				</Field.Root>
			) : null}
			<ErrorLine text={shownError} />
			<div className={styles.popoverButtons}>
				<Popover.Close
					render={<Button data-watchdog-cancel="" disabled={pending} hierarchy="secondary" ref={cancelRef} />}
				>
					{gone ? t("close") : t("cancel")}
				</Popover.Close>
				{gone || stop === undefined ? null : (
					<Button data-watchdog-confirm="" onClick={go} pending={pending} semantic="negative">
						{t("interrupt")}
					</Button>
				)}
			</div>
		</>
	);
}

/** Returns focus to the trigger when the popover closes, unless it left the page or focus already moved elsewhere. */
function backTo(trigger: HTMLElement | null, frame: HTMLElement | null): HTMLElement | false {
	if (trigger === null || !trigger.isConnected) return false;
	const { activeElement, body } = trigger.ownerDocument;
	const movedOn = activeElement !== null && activeElement !== body && frame?.contains(activeElement) !== true;
	return movedOn ? false : trigger;
}

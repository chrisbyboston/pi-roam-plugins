// Running commands shown under a session's composer: a quiet line after 60 s of output, a warning notice once a command
// has gone quiet, and an interrupt popover with optional steering guidance.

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
	type ReactElement,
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
	return <SessionRunningCommands conversation={where.conversation} session={where.session} />;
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

	switch (hold.kind) {
		case "loading":
		case "unavailable":
		case "failed":
			return null;
		case "ready":
			if (shown.length === 0) return null;
			return (
				<VisibleCommands
					conversation={conversation}
					more={more}
					now={now}
					session={session}
					shown={shown}
					stop={stop}
					moreText={more > 0 ? t("andMore", more) : undefined}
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
	shown,
	moreText,
	now,
	stop,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly shown: readonly RunningCommand[];
	readonly more: number;
	readonly moreText: string | undefined;
	readonly now: number;
	readonly stop: StopAccess | undefined;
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
			{shown.map((command) =>
				command.quietSince === null ? (
					<QuietLine command={command} key={command.task} now={now} sender={sender} stop={stop} />
				) : (
					<QuietWarning
						command={command}
						conversation={conversation}
						key={command.task}
						now={now}
						quietSince={command.quietSince}
						sender={sender}
						side={side}
						stop={stop}
					/>
				),
			)}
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
	const [, setTick] = useState(0);
	const now = clock();
	const delay = nextTickDelay(running, now);

	useEffect(() => {
		if (delay === undefined) return undefined;
		const timer = setTimeout(() => setTick((count) => count + 1), delay);
		return () => clearTimeout(timer);
	}, [delay]);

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

/** One quiet line for a command that has run at least 60 s and is still producing output. */
const QuietLine = memo(function QuietLine({
	command,
	now,
	stop,
	sender,
}: {
	readonly command: RunningCommand;
	readonly now: number;
	readonly stop: StopAccess | undefined;
	readonly sender: SendAccess | undefined;
}) {
	const { t } = useMessages(messages);
	const formatDuration = useDurationText();
	const runTime = formatDuration(now - command.startedAt);
	const line = singleLineCommand(command.command);

	return (
		<div className={styles.quietRow} data-watchdog-quiet-line={command.task}>
			<code className={styles.quietCommand} title={command.command}>
				{line}
			</code>
			<span className={styles.quietDuration}>{t("runningFor", runTime)}</span>
			{stop === undefined ? null : (
				<InterruptPopover
					sender={sender}
					stop={stop}
					task={command.task}
					trigger={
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
});

/** Warning notice for a command that has printed nothing since `quietSince`. */
const QuietWarning = memo(function QuietWarning({
	command,
	quietSince,
	conversation,
	now,
	stop,
	sender,
	side,
}: {
	readonly command: RunningCommand;
	readonly quietSince: number;
	readonly conversation: ConversationKey;
	readonly now: number;
	readonly stop: StopAccess | undefined;
	readonly sender: SendAccess | undefined;
	readonly side: SessionSide | undefined;
}) {
	const { t } = useMessages(messages);
	const formatDuration = useDurationText();
	const keepAction = useAction(stop);
	const runTime = formatDuration(now - command.startedAt);
	const quietTime = formatDuration(now - quietSince);
	const line = singleLineCommand(command.command);

	const onKeepWaiting = () => {
		if (stop === undefined) return;
		void keepAction.run((ctx) => stop.keepWaiting({ task: command.task }, ctx));
	};

	const onInspect = () => {
		if (side === undefined || command.toolCall === "") return;
		side.open(StepsPane, { conversation, run: command.toolCall, step: command.toolCall });
	};

	const showInspect = side !== undefined && command.toolCall !== "";
	const hasActions = stop !== undefined || showInspect;

	return (
		<Notice.Root className={styles.warning} data-watchdog-warning={command.task} defaultOpen live semantic="warning">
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
							<InterruptPopover
								sender={sender}
								stop={stop}
								task={command.task}
								trigger={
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
});

/**
 * Interrupt confirmation popover (follows Pi Roam's ConfirmPopover pattern): optional steering message when the caller
 * holds Send, sent before calling `interrupt` with a stable `requestId` across retries of the same text.
 */
function InterruptPopover({
	task,
	stop,
	sender,
	trigger,
}: {
	readonly task: number;
	readonly stop: StopAccess;
	readonly sender: SendAccess | undefined;
	readonly trigger: ReactElement;
}) {
	const popup = usePopup();
	const running = useRef<AbortController | undefined>(undefined);
	const anchor = useRef<HTMLButtonElement>(null);
	const frame = useRef<HTMLDivElement>(null);
	const fieldRef = useRef<HTMLTextAreaElement>(null);
	const cancelRef = useRef<HTMLButtonElement>(null);
	const [opening, setOpening] = useState(0);
	const { open, onOpenChange } = popup;

	const asked = useMemo<Popup>(
		() => ({
			...popup,
			onOpenChange: (next: boolean) => {
				if (next || running.current === undefined) onOpenChange(next);
			},
		}),
		[popup, onOpenChange],
	);

	// Back closes every popup when history traverses and cannot wait for an in-flight call.
	useEffect(() => {
		if (!open) running.current?.abort();
	}, [open]);

	const finalFocus = (): HTMLElement | false => backTo(anchor.current, frame.current);

	return (
		<Popover.Root modal="trap-focus" popup={asked}>
			<Popover.Trigger onClick={() => setOpening((count) => count + 1)} ref={anchor} render={trigger} />
			<Popover.Portal>
				<Popover.Positioner align="start" side="top" sideOffset={6}>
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
							close={() => onOpenChange(false)}
							fieldRef={fieldRef}
							running={running}
							sender={sender}
							stop={stop}
							task={task}
						/>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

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
	fieldRef,
	cancelRef,
	running,
	close,
}: {
	readonly task: number;
	readonly stop: StopAccess;
	readonly sender: SendAccess | undefined;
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
	const steerAttempt = useRef<SteerAttempt | undefined>(undefined);
	const pending = sendAction.pending || interruptAction.pending;

	const go = () => {
		if (running.current !== undefined) return;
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
				if (result.kind === "failed") {
					setError(result.error);
					return;
				}
				if (result.kind !== "done") return;
				if (!result.value.interrupted) {
					setError(t("alreadyEnded"));
					return;
				}
				close();
			} finally {
				running.current = undefined;
			}
		})();
	};

	return (
		<>
			<Popover.Title className={styles.popoverTitle}>{t("interruptCommand")}</Popover.Title>
			<Popover.Description className={styles.popoverDescription}>{t("interruptDescription")}</Popover.Description>
			{sender === undefined ? null : (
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
			)}
			<ErrorLine text={error} />
			<div className={styles.popoverButtons}>
				<Popover.Close
					render={<Button data-watchdog-cancel="" disabled={pending} hierarchy="secondary" ref={cancelRef} />}
				>
					{t("cancel")}
				</Popover.Close>
				<Button data-watchdog-confirm="" onClick={go} pending={pending} semantic="negative">
					{t("interrupt")}
				</Button>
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

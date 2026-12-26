// The microphone in the composer: a press records, the next one puts what was said where the caret is, Escape forgets
// it. A right-click, or Shift and a press, opens the options; what went wrong shows in the same place.

import { IconButton, Link, Tooltip } from "@earendil-works/elanor-react";
import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	Popover,
	useAction,
	useLinks,
	useMessages,
	useNarrowViewport,
	usePopup,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { Clean, type Dictated, Engine, ServiceKind, type SttEngine } from "./contract.ts";
import styles from "./dictation.module.css";
import { messages } from "./messages.ts";
import { MicIcon } from "./mic-icon.tsx";
import { dictated, serviceStatus } from "./page-requests.ts";
import { letGo, microphone, record, type Take } from "./recorder.ts";
import { ServiceLine, useFailureWords } from "./service-status.tsx";

type Phase = "idle" | "asking" | "recording" | "transcribing";

/** One dictation, from the press that starts it: `ending` aborts once it is forgotten. */
type Run = { readonly ending: AbortController; take?: Take };

/** What the popover shows: the options, or what went wrong. */
type Shown =
	| { readonly kind: "options" }
	| { readonly kind: "problem"; readonly text: string; readonly service: boolean };

type Heard = Extract<Dictated, { readonly text: string }>;

export function MicButton({ where, insert, focus }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const words = useFailureWords();
	const narrow = useNarrowViewport();
	const popup = usePopup();
	const [engine] = usePreference(Engine);
	const [clean] = usePreference(Clean);
	const [phase, setPhase] = useState<Phase>("idle");
	const [seconds, setSeconds] = useState(0);
	const [shown, setShown] = useState<Shown>({ kind: "options" });
	const [last, setLast] = useState<Heard>();
	const run = useRef<Run>(undefined);
	const group = useRef<HTMLSpanElement>(null);

	/** Ends dictation `of`, whatever it was doing: the microphone goes, and a later answer finds it over. */
	const end = useCallback((of: Run | undefined) => {
		if (of === undefined || run.current !== of) return;
		run.current = undefined;
		of.ending.abort();
		of.take?.drop();
		setPhase("idle");
	}, []);
	// The composer went, or writes in another chat now: nobody waits for this one.
	const { session, conversation } = where;
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when where the words would go changes.
	useEffect(() => () => end(run.current), [end, session, conversation]);

	const show = (next: Shown) => {
		setShown(next);
		popup.onOpenChange(true);
	};
	const fail = (of: Run, text: string, service: boolean) => {
		if (run.current !== of) return;
		end(of);
		show({ kind: "problem", text, service });
	};

	const start = async () => {
		const own: Run = { ending: new AbortController() };
		run.current = own;
		setSeconds(0);
		setPhase("asking");
		popup.onOpenChange(false);
		let stream: MediaStream | undefined;
		try {
			stream = await microphone();
		} catch (error) {
			const denied = error instanceof DOMException && error.name === "NotAllowedError";
			return fail(own, t(denied ? "denied" : "noMicrophone"), false);
		}
		if (stream === undefined) return fail(own, t("noMicrophone"), false);
		// Forgotten while the browser asked for permission.
		if (run.current !== own) return letGo(stream);
		try {
			own.take = record(stream, (level) => group.current?.style.setProperty("--dictation-level", level.toFixed(2)));
		} catch {
			letGo(stream);
			return fail(own, t("recorderFailed"), false);
		}
		setPhase("recording");
		// Said now, not after a minute of talking: nothing would hear it.
		const status = await serviceStatus(own.ending.signal).catch(() => undefined);
		if (
			status !== undefined &&
			"failed" in status &&
			(status.failed === "notSetUp" || status.failed === "refusedToken")
		)
			fail(own, words(status), true);
	};

	const finish = async (own: Run) => {
		if (own.take === undefined) return;
		setPhase("transcribing");
		const recording = await own.take.finish();
		const query = new URLSearchParams({ engine, clean: String(clean), session: session ?? "" });
		// Rejects only once forgotten.
		const heard = await dictated(recording, query, own.ending.signal).catch(() => undefined);
		if (heard === undefined || run.current !== own) return;
		if ("failed" in heard) return fail(own, words(heard), true);
		end(own);
		setLast(heard);
		if (heard.silent || heard.text === "") return show({ kind: "problem", text: t("nothingHeard"), service: false });
		insert(heard.text);
		focus();
	};

	useEffect(() => {
		if (phase !== "recording") return;
		const timer = setInterval(() => setSeconds((now) => now + 1), 1000);
		return () => clearInterval(timer);
	}, [phase]);
	// Before the page's own Escape, which stops the agent.
	useEffect(() => {
		if (phase === "idle") return;
		const forget = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			end(run.current);
		};
		window.addEventListener("keydown", forget, true);
		return () => window.removeEventListener("keydown", forget, true);
	}, [phase, end]);

	const press = (event: MouseEvent) => {
		if (event.shiftKey) return show({ kind: "options" });
		const now = run.current;
		if (now === undefined) void start();
		else if (phase === "recording") void finish(now);
	};
	const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
	const label = phase === "recording" ? t("stop", time) : t(phase === "transcribing" ? "transcribing" : "dictate");
	return (
		<span className={styles.group} data-dictation="" ref={group}>
			<Popover.Root popup={popup}>
				<Tooltip.Root disabled={narrow || popup.open}>
					<Tooltip.Trigger
						render={
							<IconButton
								aria-busy={phase === "transcribing" || undefined}
								aria-label={label}
								aria-pressed={phase === "recording"}
								className={styles.mic}
								data-dictation-mic={phase}
								hierarchy="tertiary"
								semantic={phase === "recording" ? "negative" : "neutral"}
								onClick={press}
								onContextMenu={(event) => {
									event.preventDefault();
									show({ kind: "options" });
								}}
							/>
						}
					>
						{phase === "transcribing" ? <span className={styles.spinner} /> : <MicIcon />}
					</Tooltip.Trigger>
					<Tooltip.Portal>
						<Tooltip.Positioner side="top">
							<Tooltip.Popup>{label}</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
				<Popover.Portal>
					<Popover.Positioner align="start" anchor={group} side="top">
						{/* A notice leaves the focus in the message: the person may type on. */}
						<Popover.Popup
							className={styles.popover}
							data-dictation-popover={shown.kind}
							finalFocus={shown.kind === "options" ? undefined : false}
							initialFocus={shown.kind === "options" ? undefined : false}
						>
							{shown.kind === "options" ? (
								<Options last={last} />
							) : (
								<>
									<span data-dictation-problem="" role="alert">
										{shown.text}
									</span>
									{shown.service ? <ServiceLink /> : null}
								</>
							)}
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
			{phase === "recording" ? (
				<span className={styles.time} data-dictation-time="">
					{time}
				</span>
			) : null}
		</span>
	);
}

const ENGINES = [
	{ engine: "qwen3-asr", title: "qwen", hint: "qwenHint" },
	{ engine: "cohere-transcribe-2", title: "cohere", hint: "cohereHint" },
] as const satisfies readonly { readonly engine: SttEngine; readonly title: string; readonly hint: string }[];

/** How the person dictates, saved as they pick, and how the service is. */
function Options({ last }: { readonly last: Heard | undefined }) {
	const { t } = useMessages(messages);
	const [chosen, choose] = usePreference(Engine);
	const [clean, setClean] = usePreference(Clean);
	const action = useAction();
	return (
		<>
			<strong>{t("options")}</strong>
			<ServiceLine />
			<fieldset className={styles.engines}>
				<legend className={styles.hidden}>{t("engine")}</legend>
				{ENGINES.map(({ engine, title, hint }) => (
					<label className={styles.engine} key={engine}>
						<input
							checked={chosen === engine}
							data-dictation-engine={engine}
							name="dictation-engine"
							onChange={() => action.overlap((ctx) => choose(engine, ctx))}
							type="radio"
						/>
						<span>
							{t(title)}
							<span className={styles.hint}>{t(hint)}</span>
						</span>
					</label>
				))}
			</fieldset>
			<label className={styles.engine}>
				<input
					checked={clean}
					data-dictation-clean=""
					onChange={() => action.overlap((ctx) => setClean(!clean, ctx))}
					type="checkbox"
				/>
				{t("clean")}
			</label>
			<ErrorLine text={action.error} />
			{last === undefined ? null : (
				<span className={styles.hint} data-dictation-last="">
					{last.terms > 0
						? t("lastTerms", last.engine, last.inferenceMs, last.terms)
						: t("last", last.engine, last.inferenceMs)}
				</span>
			)}
			<ServiceLink />
		</>
	);
}

/** The way to the service's settings, for whoever may see them. */
function ServiceLink() {
	const pi = useWorkspace(PI_WORKSPACE, ["info"]);
	const info = pi.kind === "ready" ? pi.held.data.info : undefined;
	return info?.present ? <ServiceLinkIn pi={info.workspace} /> : null;
}

function ServiceLinkIn({ pi }: { readonly pi: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const listed = useThings(pi, { kind: ServiceKind });
	const row = listed.kind === "ready" ? listed.rows[0] : undefined;
	if (row === undefined || !row.available) return null;
	return (
		<Link
			data-dictation-settings=""
			href={links.href({ kind: "thing", workspace: pi, thing: row.thing }, { kind: "settings" })}
		>
			{t("setUp")}
		</Link>
	);
}

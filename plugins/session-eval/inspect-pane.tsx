// A first question opens a normal, private session. Before that the pane is just a draft, never a model call.
import { Button, IconButton, TextArea } from "@earendil-works/elanor-react";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { LockIcon, OpenInFullIcon, useAction, useHeld, useLinks, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { SessionInfoPane } from "@earendil-works/pi-roam/v1/web/debug";
import { firstOffered, ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useMainConversation, useNearestDefaults, useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AttachDrop,
	OpenConversationProvider,
	type Quote,
	SessionComposer,
	type SessionComposerHandle,
	SessionSideProvider,
	type SidePartProps,
	Transcript,
	TranscriptDock,
	useMarkRead,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_PROMPT_LENGTH } from "./contract.ts";
import styles from "./inspect.module.css";
import { Inspector } from "./inspect-contract.ts";

const EMPTY = {};
const NONE = [] as const;
const INFO = ["info"] as const;
const RUN = ["main", "conversations"] as const;
const questions = [
	"What’s happening right now? Is anything stuck?",
	"What went wrong here, and what’s the root cause?",
	"What’s taking up the most context?",
	"Which instructions shaped the last answer?",
];

export function InspectorPane({ session }: SidePartProps<undefined>) {
	return <Inspection key={session} source={session} />;
}
function Inspection({ source }: { source: SessionId }) {
	const hold = useHeld(Inspector, EMPTY, NONE);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(service);
	const workspace = useWorkspace(source, INFO);
	const info = workspace.kind === "ready" ? workspace.held.data.info : undefined;
	const agent = useSessionAgent(source, RUN);
	const main = agent.kind === "ready" ? agent.held.data.main : undefined;
	const run =
		agent.kind === "ready" ? agent.held.data.conversations.rows.find((c) => c.conversation === main)?.run : undefined;
	const links = useLinks();
	const side = useSessionSide();
	const [chat, setChat] = useState<SessionId | null>();
	const [busy, setBusy] = useState(false);
	const [tries, retry] = useState(0);
	useEffect(() => {
		void tries; // Retry a failed lookup without leaving the pane.
		if (!service) return;
		let current = true;
		void action
			.overlap((ctx) => service.plain.find({ source }, ctx))
			.then((r) => {
				if (current && r.kind === "done") setChat(r.value);
			});
		return () => {
			current = false;
		};
	}, [source, service, action.overlap, tries]);
	const ask = async (text: string, model: ModelChoice, request: string) => {
		if (!service || busy) return;
		setBusy(true);
		try {
			const result = await action.run((ctx) => service.plain.ask({ source, model, text, request }, ctx));
			if (result.kind === "done") setChat(result.value);
		} finally {
			setBusy(false);
		}
	};
	const error =
		action.error ??
		(hold.kind === "failed"
			? hold.error
			: hold.kind === "unavailable"
				? (hold.why ?? "Inspector unavailable")
				: undefined);
	return (
		<section className={styles.pane} data-session-inspector={source}>
			<header className={styles.top}>
				<div className={styles.source}>
					<span className={styles.caption}>
						<span className={styles.dot} data-state={run?.kind} />
						Source {run && `· ${run.kind === "busy" ? "running" : run.kind}`}
					</span>
					<strong title={info?.name}>{info?.name ?? "Current session"}</strong>
				</div>
				{side && (
					<>
						<Button
							hierarchy="tertiary"
							density="compact"
							data-inspect-trace=""
							onClick={() => side.open(SessionInfoPane, { section: "trace" })}
						>
							Trace
						</Button>
						<Button
							hierarchy="tertiary"
							density="compact"
							onClick={() => side.open(SessionInfoPane, { section: "prompt" })}
						>
							Prompt
						</Button>
					</>
				)}
				{chat && (
					<IconButton
						density="compact"
						hierarchy="tertiary"
						aria-label="Open inspector as a full session"
						title="Open inspector as a full session"
						onClick={() => links.open({ kind: "workspace", workspace: chat })}
					>
						<OpenInFullIcon />
					</IconButton>
				)}
			</header>
			{error && (
				<div role="alert" className={styles.error}>
					{error}{" "}
					{chat === undefined && (
						<Button density="compact" onClick={() => retry((n) => n + 1)}>
							Retry
						</Button>
					)}
				</div>
			)}
			{chat ? (
				<Chat key={chat} session={chat} />
			) : chat === null && info?.parent ? (
				<FirstQuestion parent={info.parent} busy={busy} ask={ask} />
			) : (
				!error && <p className={styles.note}>Opening inspector…</p>
			)}
		</section>
	);
}

function FirstQuestion({
	parent,
	busy,
	ask,
}: {
	parent: WorkspaceId;
	busy: boolean;
	ask: (text: string, model: ModelChoice, request: string) => Promise<void>;
}) {
	const [text, setText] = useState("");
	const [picked, pick] = useState<ModelChoice>();
	const request = useRef<string | undefined>(undefined);
	const offered = useSessionModels(parent, "new");
	const models = offered.kind === "ready" ? offered.rows : undefined;
	const defaults = useNearestDefaults(parent);
	const model =
		picked ??
		(defaults.kind === "loading"
			? null
			: ((defaults.kind === "ready" ? defaults.defaults?.model : null) ?? firstOffered(models) ?? null));
	const change = (value: string) => {
		setText(value);
		request.current = undefined;
	};
	const submit = () => {
		if (!model || !text.trim() || busy) return;
		request.current ??= crypto.randomUUID();
		void ask(text.trim(), model, request.current);
	};
	return (
		<form
			className={styles.draft}
			onSubmit={(e) => {
				e.preventDefault();
				submit();
			}}
		>
			<div className={styles.intro}>
				<h3>Ask about this session</h3>
				<p>
					Start a separate chat with access to the latest trace, prompt, context, tasks and usage. Your question
					won’t interrupt the source.
				</p>
				<div className={styles.examples}>
					{questions.map((q) => (
						<button key={q} type="button" disabled={busy} onClick={() => change(q)}>
							{q}
						</button>
					))}
				</div>
			</div>
			<div className={styles.bottom}>
				<span className={styles.caption}>
					<LockIcon /> Private chat · Normal tools plus session diagnostics
				</span>
				<TextArea
					aria-label="Inspector question"
					placeholder="Ask about a run, tool call or entry…"
					data-inspect-question=""
					value={text}
					onValueChange={change}
					rows={4}
					disabled={busy}
					maxLength={MAX_PROMPT_LENGTH}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
							e.preventDefault();
							submit();
						}
					}}
				/>
				{offered.kind === "failed" ? (
					<div role="alert">{offered.error}</div>
				) : (
					offered.kind !== "loading" && !model && <div role="alert">Choose a model to start.</div>
				)}
				<div className={styles.actions}>
					<div data-inspect-model="">
						<ModelPicker models={models} value={model} onChange={busy ? undefined : pick} />
					</div>
					<Button
						type="submit"
						density="compact"
						data-inspect-submit=""
						pending={busy}
						disabled={busy || !text.trim() || !model}
					>
						Ask
					</Button>
				</div>
			</div>
		</form>
	);
}

function Chat({ session }: { session: SessionId }) {
	const state = useMainConversation(session);
	const main = state.kind === "ready" ? state.main : undefined;
	const composer = useRef<SessionComposerHandle>(null);
	const { onShown } = useMarkRead(session);
	const quote = useCallback((value: Quote) => composer.current?.quote(value), []);
	const pick = useCallback(() => composer.current?.pickModel(), []);
	if (state.kind === "unavailable" || state.kind === "failed")
		return <p className={styles.note}>This inspector is unavailable. Reopen the pane to reconnect.</p>;
	return (
		<div className={styles.body} data-inspector-chat={session} data-transcript-session={session}>
			<SessionSideProvider value={undefined}>
				<OpenConversationProvider value={undefined}>
					<AttachDrop to={composer}>
						<div className={styles.body}>
							<Transcript
								session={session}
								conversation={main}
								onPickModel={pick}
								onQuote={quote}
								onShown={onShown}
							/>
							<TranscriptDock>
								{main && <SessionComposer session={session} conversation={main} ref={composer} key={main} />}
							</TranscriptDock>
						</div>
					</AttachDrop>
				</OpenConversationProvider>
			</SessionSideProvider>
		</div>
	);
}

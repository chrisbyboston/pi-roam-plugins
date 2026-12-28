// Web facet: the Session Inspector side pane and the Evaluate button (`order: 30`, after Fork and Handoff) in `AnswerActions`. It opens a
// popover holding the prompt, to send as it is or edit first, and the model and thinking level that evaluate; Evaluate
// opens the new session, at work on it.

import { Button, IconButton, Popover, TextArea, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	plugin,
	SearchIcon,
	TaskAltIcon,
	useAction,
	useHeld,
	useLinks,
	useNarrowViewport,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { firstOffered, ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { type FormEvent, useState } from "react";
import { type AnswerActionProps, answerAction } from "../answer-actions/contract.web.ts";
import { EvalService, MAX_PROMPT_LENGTH } from "./contract.ts";
import { InspectorPane } from "./inspect-pane.tsx";
import { sessionEvalPlugin } from "./plugin.ts";
import { EVAL_PROMPT } from "./prompt.ts";

const messages = sessionEvalPlugin.messages({ en: { inspector: "Session Inspector" } });
const pane = plugin("chrisbyboston.session-eval").sidePart<undefined>("inspector");

const EMPTY_PARAMS = {};
const NO_READ = [] as const;
const INFO_READ = ["info"] as const;
const LABEL = "Evaluate this session in a new one";

const quietStyle = { fontSize: "12px", color: "var(--semantic-color-text-secondary, #57606a)" } as const;
const errorStyle = { fontSize: "12px", color: "var(--semantic-color-text-danger, #c62828)" } as const;

/** Keep focus in the composer when pressing an action button (matches Copy, Quote, Fork and Handoff). */
const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(SessionParts, [
		sidePart({
			token: pane,
			title: messages.message("inspector"),
			icon: SearchIcon,
			component: InspectorPane,
			keepMounted: true,
		}),
	]);
	answerAction(self, { id: "chrisbyboston.session-eval.evaluate", order: 30, component: EvaluateButton });
});

function EvaluateButton({ session, conversation }: AnswerActionProps) {
	const narrow = useNarrowViewport();
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	// Kept while the popover is closed, so a press outside it loses no edits.
	const [prompt, setPrompt] = useState(EVAL_PROMPT);
	const [picked, setPicked] = useState<ModelChoice>();
	if (session === undefined) return null;
	return (
		<Popover.Root onOpenChange={(next) => (busy ? undefined : setOpen(next))} open={open}>
			<Tooltip.Root disabled={narrow || open}>
				<Tooltip.Trigger
					render={
						<Popover.Trigger
							render={
								<IconButton
									aria-label={LABEL}
									data-session-eval=""
									onMouseDown={keepFocus}
									onPointerDown={keepFocus}
								>
									<TaskAltIcon />
								</IconButton>
							}
						/>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>{LABEL}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			<Popover.Portal>
				<Popover.Positioner align="start" side="top" sideOffset={6}>
					<Popover.Popup
						aria-label={LABEL}
						data-session-eval-popover=""
						style={{
							width: "min(520px, calc(100vw - 24px))",
							padding: "12px",
							backgroundColor: "var(--semantic-color-background-canvas, #ffffff)",
							border: "1px solid var(--semantic-color-border-primary, rgba(0, 0, 0, 0.14))",
							borderRadius: "10px",
							boxShadow: "0 8px 24px rgba(0, 0, 0, 0.14)",
						}}
					>
						<EvaluateForm
							busy={busy}
							conversation={conversation}
							onBusy={setBusy}
							onClose={() => setOpen(false)}
							onPick={setPicked}
							onPrompt={setPrompt}
							picked={picked}
							prompt={prompt}
							session={session}
						/>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

type FormProps = {
	readonly session: SessionId;
	/** The subagent's conversation; `undefined`: the session's main one. */
	readonly conversation: ConversationKey | undefined;
	readonly prompt: string;
	readonly onPrompt: (prompt: string) => void;
	readonly picked: ModelChoice | undefined;
	readonly onPick: (model: ModelChoice) => void;
	readonly busy: boolean;
	readonly onBusy: (busy: boolean) => void;
	readonly onClose: () => void;
};

/** Mounted only while the popover is open, so a transcript's many buttons hold nothing. */
function EvaluateForm(props: FormProps) {
	const hold = useWorkspace(props.session, INFO_READ);
	const parent = hold.kind === "ready" ? hold.held.data.info.parent : undefined;
	if (hold.kind === "loading") return <span style={quietStyle}>Loading…</span>;
	if (parent === undefined || parent === null)
		return (
			<span role="alert" style={errorStyle}>
				This session can't be evaluated from here.
			</span>
		);
	return <EvaluateFields {...props} parent={parent} />;
}

/** The prompt, the model and Evaluate, for a new session in `parent`. */
function EvaluateFields({
	session,
	conversation,
	parent,
	prompt,
	onPrompt,
	picked,
	onPick,
	busy,
	onBusy,
	onClose,
}: FormProps & { readonly parent: WorkspaceId }) {
	const links = useLinks();
	const hold = useHeld(EvalService, EMPTY_PARAMS, NO_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(service);
	// What a new session there would run on, as the start screen has it, until the person picks.
	const offered = useSessionModels(parent, "new");
	const models = offered.kind === "ready" ? offered.rows : undefined;
	const nearest = useNearestDefaults(parent);
	const preset = nearest.kind === "loading" ? undefined : nearest.kind === "ready" ? nearest.defaults?.model : null;
	const model = picked ?? (nearest.kind === "loading" ? null : (preset ?? firstOffered(models) ?? null));

	const problem =
		action.error ??
		(hold.kind === "failed" ? hold.error : undefined) ??
		(offered.kind === "failed" ? offered.error : offered.kind === "unavailable" ? offered.why : undefined);
	const ready = service !== undefined && model !== null && prompt.trim() !== "" && !busy;

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!ready) return;
		onBusy(true);
		void action
			.run(async (ctx) => {
				const made = await service.plain.evaluate(
					{ session, prompt, model, ...(conversation === undefined ? {} : { conversation }) },
					ctx,
				);
				onPrompt(EVAL_PROMPT);
				onClose();
				links.open({ kind: "workspace", workspace: made.session });
			})
			.finally(() => onBusy(false));
	};

	return (
		<form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
			<TextArea
				aria-label="Evaluation prompt"
				autoFocus
				data-session-eval-prompt=""
				disabled={busy}
				maxLength={MAX_PROMPT_LENGTH}
				onValueChange={onPrompt}
				rows={12}
				style={{ width: "100%", maxHeight: "50vh", resize: "vertical" }}
				value={prompt}
			/>
			<span style={quietStyle}>A new session gets this, and where this session's full record is stored.</span>
			<div data-session-eval-model="" style={{ display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 }}>
				<span style={{ fontSize: "13px", fontWeight: 500 }}>Evaluate with</span>
				<ModelPicker models={models} onChange={busy ? undefined : onPick} value={model} />
			</div>
			{problem === undefined ? null : (
				<span role="alert" style={errorStyle}>
					{problem}
				</span>
			)}
			<div style={{ display: "flex", justifyContent: "flex-end", gap: "6px" }}>
				{prompt === EVAL_PROMPT ? null : (
					<Button
						density="compact"
						disabled={busy}
						hierarchy="tertiary"
						onClick={() => onPrompt(EVAL_PROMPT)}
						type="button"
					>
						Reset prompt
					</Button>
				)}
				<Button density="compact" disabled={busy} hierarchy="tertiary" onClick={onClose} type="button">
					Cancel
				</Button>
				<Button data-session-eval-submit="" density="compact" disabled={!ready} pending={busy} type="submit">
					Evaluate
				</Button>
			</div>
		</form>
	);
}

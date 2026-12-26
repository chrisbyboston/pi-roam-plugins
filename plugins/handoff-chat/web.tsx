// Web facet for Handoff Chat: contributes the Handoff button (`order: 20`, right beside Fork)
// to `AnswerActions`. Clicking opens a compact popover asking what the new chat should do (optional: the summary keeps
// what matters for it, and the new chat starts on it at once) and which model and thinking level it runs on.

import { Button, IconButton, Popover, TextArea, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
	SubdirectoryArrowRightIcon,
	useAction,
	useHeld,
	useLinks,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { answerAction, type AnswerActionProps } from "../answer-actions/contract.web.ts";
import { HandoffService, MAX_INSTRUCTIONS_LENGTH } from "./contract.ts";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;
const MODEL_READ = ["model"] as const;

const captionStyle = { fontSize: "13px", fontWeight: 500 } as const;
const quietStyle = { fontSize: "12px", color: "var(--semantic-color-text-secondary, #57606a)" } as const;

/** Keep focus in the composer when pressing an action button (matches Copy, Quote, and Fork). */
const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

export default defineFacet((_host, self) => {
	answerAction(self, {
		id: "chrisbyboston.handoff-chat.handoff",
		order: 20,
		component: HandoffButton,
	});
});

function HandoffButton({ session, conversation, timestamp }: AnswerActionProps) {
	const links = useLinks();
	const narrow = useNarrowViewport();
	const hold = useHeld(HandoffService, EMPTY_PARAMS, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const [open, setOpen] = useState(false);
	const [intent, setIntent] = useState("");
	// The person's pick for the new chat; none: what this conversation runs on.
	const [model, setModel] = useState<ModelChoice>();
	const field = useRef<HTMLTextAreaElement>(null);
	const [busy, setBusy] = useState(false);
	const [elapsedSec, setElapsedSec] = useState(0);
	const [errorText, setErrorText] = useState<string | undefined>(undefined);

	useEffect(() => {
		if (!busy) {
			setElapsedSec(0);
			return;
		}
		const startedAt = Date.now();
		const timer = window.setInterval(() => {
			setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
		}, 1000);
		return () => window.clearInterval(timer);
	}, [busy]);

	const runSubmit = useCallback(() => {
		if (held === undefined || session === undefined || timestamp === undefined || busy) return;
		const trimmed = intent.trim();
		setBusy(true);
		setElapsedSec(0);
		setErrorText(undefined);
		void action
			.run(async (ctx) => {
				const result = await held.plain.handoff(
					{
						session,
						timestamp,
						...(conversation === undefined ? {} : { conversation }),
						...(model === undefined ? {} : { model }),
						...(trimmed.length === 0 ? {} : { instructions: trimmed, start: true }),
					},
					ctx,
				);
				setOpen(false);
				setIntent("");
				setModel(undefined);
				links.open({ kind: "workspace", workspace: result.session });
			})
			.then((res) => {
				if (res.kind === "failed") {
					console.error("[handoff-chat] failed:", res.error);
					setErrorText(res.error);
				}
			})
			.finally(() => {
				setBusy(false);
			});
	}, [held, session, conversation, timestamp, busy, intent, model, action, links]);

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

	const focusField = useCallback(() => field.current?.focus(), []);

	if (session === undefined || timestamp === undefined || held === undefined) {
		return null;
	}

	const shownError = errorText ?? action.error;
	const tipLabel = busy ? `Summarizing… (${elapsedSec}s)` : "Hand off to new chat";

	return (
		<Popover.Root
			onOpenChange={(next) => {
				if (busy) return;
				setOpen(next);
				if (next) setErrorText(undefined);
			}}
			open={open}
		>
			<Tooltip.Root disabled={narrow || open}>
				<Tooltip.Trigger
					render={
						<Popover.Trigger
							render={
								<IconButton
									aria-busy={busy || undefined}
									aria-label={tipLabel}
									data-handoff-chat=""
									disabled={busy}
									onMouseDown={keepFocus}
									onPointerDown={keepFocus}
								>
									<SubdirectoryArrowRightIcon />
								</IconButton>
							}
						/>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>{tipLabel}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			<Popover.Portal>
				<Popover.Positioner align="start" side="top" sideOffset={6}>
					<Popover.Popup
						aria-label="Hand off to new chat"
						data-handoff-popover=""
						style={{
							width: "min(380px, calc(100vw - 24px))",
							padding: "12px",
							display: "flex",
							flexDirection: "column",
							gap: "8px",
							backgroundColor: "var(--semantic-color-background-canvas, #ffffff)",
							border: "1px solid var(--semantic-color-border-primary, rgba(0, 0, 0, 0.14))",
							borderRadius: "10px",
							boxShadow: "0 8px 24px rgba(0, 0, 0, 0.14)",
						}}
					>
						<form
							onSubmit={onSubmit}
							style={{ display: "flex", flexDirection: "column", gap: "8px" }}
						>
							<label htmlFor={`handoff-intent-${timestamp}`} style={captionStyle}>
								What should the new chat do? (optional)
							</label>
							<TextArea
								aria-describedby={`handoff-hint-${timestamp}`}
								aria-label="What should the new chat do? (optional)"
								autoFocus
								data-handoff-intent=""
								disabled={busy}
								id={`handoff-intent-${timestamp}`}
								maxLength={MAX_INSTRUCTIONS_LENGTH}
								onKeyDown={onKeyDown}
								onValueChange={(value: string) => setIntent(value)}
								placeholder="e.g. Fix the deploy bug we just diagnosed"
								ref={field}
								rows={3}
								style={{ width: "100%", resize: "vertical" }}
								value={intent}
							/>
							<span data-handoff-hint="" id={`handoff-hint-${timestamp}`} style={quietStyle}>
								{intent.trim().length === 0
									? "Left empty, the new chat waits for your first message."
									: "The new chat starts on this right away."}
							</span>
							<HandoffModel
								conversation={conversation}
								onPick={busy ? undefined : setModel}
								picked={model}
								returnFocus={focusField}
								session={session}
							/>
							{busy ? (
								<span aria-live="polite" data-handoff-status="" role="status" style={quietStyle}>
									Summarizing chat up to this answer… ({elapsedSec}s)
								</span>
							) : null}
							{shownError !== undefined ? (
								<span
									role="alert"
									style={{
										fontSize: "12px",
										color: "var(--semantic-color-text-danger, #c62828)",
									}}
								>
									{shownError}
								</span>
							) : null}
							<div style={{ display: "flex", justifyContent: "flex-end", gap: "6px" }}>
								<Button
									density="compact"
									disabled={busy}
									hierarchy="tertiary"
									onClick={() => setOpen(false)}
									type="button"
								>
									Cancel
								</Button>
								<Button
									data-handoff-submit=""
									density="compact"
									disabled={busy}
									pending={busy}
									type="submit"
								>
									{busy ? "Summarizing…" : "Start handoff"}
								</Button>
							</div>
						</form>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

/**
 * The new chat's model and thinking level, on the models `session` may use: what the conversation handed off runs on
 * until the person picks (`onPick`; none while the handoff is under way: plain text).
 */
function HandoffModel({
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
	// A subagent's own choice; the main conversation's is the session's.
	const agent = useSessionAgent(session, MODEL_READ);
	const of = useMemo(
		() => (conversation === undefined ? undefined : { session, conversation }),
		[session, conversation],
	);
	const own = useHeld(ConversationChoice, of, MODEL_READ);
	const main = agent.kind === "ready" ? agent.held.data.model : undefined;
	const ran = conversation === undefined ? main : own.kind === "ready" ? (own.held.data.model ?? main) : undefined;
	// Refused or failed: the handoff still runs, on the conversation's own model.
	if (offered.kind === "unavailable" || offered.kind === "failed") return null;
	const value = picked ?? ran;
	return (
		<div data-handoff-model="" style={{ display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 }}>
			<span style={captionStyle}>Model</span>
			<ModelPicker
				models={offered.kind === "ready" && value !== undefined ? offered.rows : undefined}
				onChange={onPick}
				// Enter then hands off; on a touch screen a focused field would raise the keyboard.
				returnFocus={matchMedia("(pointer: coarse)").matches ? undefined : returnFocus}
				value={value ?? null}
			/>
		</div>
	);
}

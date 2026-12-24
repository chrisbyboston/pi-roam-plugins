// Web facet for Handoff Chat: contributes the Handoff button (`order: 20`, right beside Fork)
// to `AnswerActions`. Clicking opens a compact popover asking for an optional one-line focus/intent
// so the compaction-style handoff summary keeps what matters and drops unrelated noise.

import { Button, IconButton, Popover, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import {
	SubdirectoryArrowRightIcon,
	useAction,
	useHeld,
	useLinks,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { type FormEvent, useCallback, useState } from "react";
import { answerAction, type AnswerActionProps } from "../answer-actions/contract.web.ts";
import { HandoffService, MAX_INSTRUCTIONS_LENGTH } from "./contract.ts";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;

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
	const [busy, setBusy] = useState(false);
	const [errorText, setErrorText] = useState<string | undefined>(undefined);

	const onSubmit = useCallback(
		(event: FormEvent) => {
			event.preventDefault();
			if (held === undefined || session === undefined || timestamp === undefined || busy) return;
			const trimmed = intent.trim();
			setBusy(true);
			setErrorText(undefined);
			void action
				.run(async (ctx) => {
					const result = await held.plain.handoff(
						{
							session,
							timestamp,
							...(conversation === undefined ? {} : { conversation }),
							...(trimmed.length === 0 ? {} : { instructions: trimmed }),
						},
						ctx,
					);
					setOpen(false);
					setIntent("");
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
		},
		[held, session, conversation, timestamp, busy, intent, action, links],
	);

	if (session === undefined || timestamp === undefined || held === undefined) {
		return null;
	}

	const shownError = errorText ?? action.error;
	const tipLabel = busy ? "Creating handoff…" : "Hand off to new chat";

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
							width: "320px",
							maxWidth: "calc(100vw - 24px)",
							padding: "12px",
							display: "flex",
							flexDirection: "column",
							gap: "8px",
						}}
					>
						<form
							onSubmit={onSubmit}
							style={{ display: "flex", flexDirection: "column", gap: "8px" }}
						>
							<label
								htmlFor={`handoff-intent-${timestamp}`}
								style={{ fontSize: "13px", fontWeight: 500 }}
							>
								Focus for the new chat (optional)
							</label>
							<input
								autoFocus
								data-handoff-intent=""
								disabled={busy}
								id={`handoff-intent-${timestamp}`}
								maxLength={MAX_INSTRUCTIONS_LENGTH}
								onChange={(event) => setIntent(event.target.value)}
								placeholder="e.g. Only keep auth migration decisions"
								style={{
									width: "100%",
									boxSizing: "border-box",
									padding: "6px 8px",
									borderRadius: "6px",
									border: "1px solid var(--semantic-color-border-primary, #d0d7de)",
									background: "var(--semantic-color-surface-primary, transparent)",
									color: "inherit",
									fontSize: "13px",
								}}
								type="text"
								value={intent}
							/>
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
									disabled={busy}
									onClick={() => setOpen(false)}
									size="small"
									type="button"
									variant="ghost"
								>
									Cancel
								</Button>
								<Button
									data-handoff-submit=""
									disabled={busy}
									pending={busy}
									size="small"
									type="submit"
								>
									Start handoff
								</Button>
							</div>
						</form>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

// Web facet for Fork Chat: contributes the Fork button to `AnswerActions` (no longer replaces `AnswerFoot`).

import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { CallSplitIcon, useAction, useHeld, useLinks, useNarrowViewport } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useState } from "react";
import { answerAction, type AnswerActionProps } from "../answer-actions/contract.web.ts";
import { ForkService } from "./contract.ts";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;

/** Keep focus in the composer when pressing an action button (matches Copy and Quote). */
const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

export default defineFacet((_host, self) => {
	answerAction(self, {
		id: "chrisbyboston.fork-chat.fork",
		order: 10,
		component: ForkButton,
	});
});

function ForkButton({ session, conversation, timestamp }: AnswerActionProps) {
	const links = useLinks();
	const narrow = useNarrowViewport();
	const hold = useHeld(ForkService, EMPTY_PARAMS, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const [busy, setBusy] = useState(false);
	const [errorText, setErrorText] = useState<string | undefined>(undefined);

	const onFork = useCallback(() => {
		if (held === undefined || session === undefined || timestamp === undefined || busy) return;
		setBusy(true);
		setErrorText(undefined);
		void action
			.run(async (ctx) => {
				const result = await held.plain.fork(
					{ session, timestamp, ...(conversation === undefined ? {} : { conversation }) },
					ctx,
				);
				links.open({ kind: "workspace", workspace: result.session });
			})
			.then((res) => {
				if (res.kind === "failed") {
					console.error("[fork-chat] failed:", res.error);
					setErrorText(res.error);
				}
			})
			.finally(() => {
				setBusy(false);
			});
	}, [held, session, conversation, timestamp, busy, action, links]);

	if (session === undefined || timestamp === undefined || held === undefined) {
		return null;
	}

	const shownError = errorText ?? action.error;
	const label = busy
		? "Forking chat…"
		: shownError !== undefined
			? `Fork failed: ${shownError}`
			: "Fork chat from here";

	return (
		<>
			<Tooltip.Root disabled={narrow}>
				<Tooltip.Trigger
					render={
						<IconButton
							aria-busy={busy || undefined}
							aria-label={label}
							data-fork-chat=""
							disabled={busy}
							onClick={onFork}
							onMouseDown={keepFocus}
							onPointerDown={keepFocus}
						>
							<CallSplitIcon />
						</IconButton>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>{label}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			{shownError !== undefined ? (
				<span
					role="alert"
					style={{ fontSize: "12px", color: "var(--semantic-color-text-danger, #c62828)", marginInline: "4px" }}
				>
					{shownError}
				</span>
			) : null}
		</>
	);
}

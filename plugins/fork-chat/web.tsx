// Web facet for Fork Chat: replaces `AnswerFoot` to place a matching CallSplitIcon button
// directly beside Copy under every finished answer.

import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import {
	CallSplitIcon,
	Components,
	componentOf,
	useAction,
	useHeld,
	useLinks,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { AnswerFoot, type AnswerFootProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useState } from "react";
import { ForkService } from "./contract.ts";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;
const ANSWER_KEY_PATTERN = /^a:(\d+)$/;

/** Keep focus in the composer when pressing an action button (matches Copy and Quote). */
const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

export default defineFacet((_host, self) => {
	self.contribute(Components, [componentOf(AnswerFoot, ForkAnswerFoot, { replaces: true })]);
});

function parseTimestamp(key: string): number | undefined {
	const match = ANSWER_KEY_PATTERN.exec(key);
	if (match === null) return undefined;
	const value = Number(match[1]);
	return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function ForkAnswerFoot(props: AnswerFootProps) {
	const { BuiltIn, copy, answer } = props;
	const route = useRoute();
	const links = useLinks();
	const narrow = useNarrowViewport();
	const hold = useHeld(ForkService, EMPTY_PARAMS, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const [busy, setBusy] = useState(false);
	const [errorText, setErrorText] = useState<string | undefined>(undefined);

	const session =
		(route.kind === "target" || route.kind === "at") && route.target.kind === "workspace"
			? (route.target.workspace as SessionId)
			: undefined;
	const timestamp = parseTimestamp(answer.key);

	const onFork = useCallback(() => {
		if (held === undefined || session === undefined || timestamp === undefined || busy) return;
		setBusy(true);
		setErrorText(undefined);
		void action
			.run(async (ctx) => {
				const result = await held.plain.fork({ session, timestamp }, ctx);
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
	}, [held, session, timestamp, busy, action, links]);

	if (session === undefined || timestamp === undefined || held === undefined) {
		return <BuiltIn {...props} />;
	}

	const shownError = errorText ?? action.error;
	const label = busy
		? "Forking chat…"
		: shownError !== undefined
			? `Fork failed: ${shownError}`
			: "Fork chat from here";

	const forkButton = (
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

	return (
		<BuiltIn
			{...props}
			copy={
				<>
					{copy}
					{forkButton}
				</>
			}
		/>
	);
}

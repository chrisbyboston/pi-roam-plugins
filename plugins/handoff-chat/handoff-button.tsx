// Under every finished answer (`order: 20`, right beside Fork): start a sidequest from here, and the sidequests
// started from here already, to open again.

import { IconButton, Popover, Tooltip } from "@earendil-works/elanor-react";
import type { SessionId, ViewId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	SubdirectoryArrowRightIcon,
	useHost,
	useLinks,
	useMessages,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import type { AnswerActionProps } from "../answer-actions/contract.web.ts";
import { askFocus } from "./ask-focus.ts";
import type { SidequestRow } from "./contract.ts";
import { SidequestPane } from "./contract.web.ts";
import { draftFor } from "./drafts.ts";
import { messages } from "./messages.ts";
import styles from "./sidequest.module.css";
import { useSidequestList } from "./sidequest-store.ts";

const MAIN_READ = ["main"] as const;
export const CODING_APP = "pi.coding.app" as ViewId;

/** Keep focus in the composer when pressing an action button (matches Copy, Quote, and Fork). */
const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

export function HandoffButton({ session, conversation, timestamp, answer }: AnswerActionProps) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const host = useHost();
	const links = useLinks();
	const side = useSessionSide();
	const { rows } = useSidequestList();
	if (session === undefined || timestamp === undefined) return null;
	const here = rows.filter((row) => row.parentSession === session && row.parentTimestamp === timestamp);
	const source = { session, conversation, timestamp, markdown: answer.markdown };
	const open = (id: string) => {
		if (side !== undefined) side.open(SidequestPane, id);
		// Where a chat shows without tabs beside it, it opens in the coding app, which has them.
		else
			links.open(
				{ kind: "workspace", workspace: session as unknown as WorkspaceId },
				{ kind: "app", app: CODING_APP, piece: ["~side", SidequestPane.part, id] },
			);
	};
	return (
		<>
			<Tooltip.Root disabled={narrow}>
				<Tooltip.Trigger
					render={
						<IconButton
							aria-label={t("open")}
							data-handoff-chat=""
							onClick={() => {
								const id = draftFor(host, source);
								open(id);
								askFocus(id);
							}}
							onMouseDown={keepFocus}
							onPointerDown={keepFocus}
						>
							<SubdirectoryArrowRightIcon />
						</IconButton>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>{t("open")}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			{here.length === 0 ? null : conversation === undefined ? (
				<StartedInMain onOpen={open} rows={here} session={session} />
			) : (
				<StartedHere onOpen={open} rows={here.filter((row) => row.parentConversation === conversation)} />
			)}
		</>
	);
}

type StartedProps = { readonly rows: readonly SidequestRow[]; readonly onOpen: (session: string) => void };

/** Those of `rows` started in `session`'s main conversation: a subagent may have answered at the same time. */
function StartedInMain({ session, rows, onOpen }: StartedProps & { readonly session: SessionId }) {
	const agent = useSessionAgent(session, MAIN_READ);
	const main = agent.kind === "ready" ? agent.held.data.main : undefined;
	return <StartedHere onOpen={onOpen} rows={rows.filter((row) => row.parentConversation === main)} />;
}

/** "1 sidequest", "3 sidequests": the one opens at once, several by their names. */
function StartedHere({ rows, onOpen }: StartedProps) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	const only = rows.length === 1 ? rows[0] : undefined;
	if (rows.length === 0) return null;
	if (only !== undefined)
		return (
			<button
				aria-label={t("openNamed", only.name)}
				className={styles.chip}
				data-sidequest-chip=""
				onClick={() => onOpen(only.session)}
				onMouseDown={keepFocus}
				onPointerDown={keepFocus}
				title={only.name}
				type="button"
			>
				{t("count", 1)}
			</button>
		);
	return (
		<Popover.Root onOpenChange={setOpen} open={open}>
			<Popover.Trigger
				render={
					<button
						className={styles.chip}
						data-sidequest-chip=""
						onMouseDown={keepFocus}
						onPointerDown={keepFocus}
						type="button"
					>
						{t("count", rows.length)}
					</button>
				}
			/>
			<Popover.Portal>
				<Popover.Positioner align="start" side="top" sideOffset={6}>
					<Popover.Popup aria-label={t("fromThisAnswer")} className={styles.started}>
						{rows.map((row) => (
							<button
								className={styles.startedItem}
								data-sidequest-chip-item={row.session}
								key={row.session}
								onClick={() => {
									setOpen(false);
									onOpen(row.session);
								}}
								type="button"
							>
								{row.name}
							</button>
						))}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

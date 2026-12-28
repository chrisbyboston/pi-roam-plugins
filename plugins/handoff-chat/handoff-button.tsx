// Answer action button (`order: 20`, right beside Fork) for Handoff Chat & Sidequests:
// - Clicking the Handoff icon immediately opens a new draft sidequest column to the right (no popover, no wait).
// - When one or more live sidequests were spawned from this exact answer, renders a compact chip right beside
//   the icon so you can reopen/focus any closed sidequest pane in one click.

import { IconButton, Popover, Tooltip } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SubdirectoryArrowRightIcon, useNarrowViewport, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo, useState } from "react";
import type { AnswerActionProps } from "../answer-actions/contract.web.ts";
import type { SidequestRow } from "./contract.ts";
import { SidequestPane } from "./contract.web.ts";
import styles from "./sidequest.module.css";
import { openDraftColumn, openSessionColumn, useSidequestList, useSidequestStrip } from "./sidequest-store.ts";

const INFO_READ = ["info"] as const;
const MAIN_READ = ["main"] as const;

/** Keep focus in the composer when pressing an action button (matches Copy, Quote, and Fork). */
const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

export function HandoffButton({ session, conversation, timestamp }: AnswerActionProps) {
	const narrow = useNarrowViewport();
	const side = useSessionSide();
	const strip = useSidequestStrip();
	const wsHold = useWorkspace(session, INFO_READ);
	const { rows } = useSidequestList();

	const parentName =
		wsHold.kind === "ready" && wsHold.held.data.info.present ? wsHold.held.data.info.name : undefined;

	if (session === undefined || timestamp === undefined) return null;

	const openNewDraft = () => {
		if (strip !== undefined) {
			strip.openDraft({
				parentSession: session,
				parentConversation: conversation,
				parentTimestamp: timestamp,
				parentName,
			});
			return;
		}
		openDraftColumn(session, {
			parentSession: session,
			parentConversation: conversation,
			parentTimestamp: timestamp,
			parentName,
		});
		side?.open(SidequestPane, undefined);
	};

	const openExisting = (row: SidequestRow) => {
		if (strip !== undefined) {
			strip.openSidequest(row);
			return;
		}
		openSessionColumn(session, row.session, {
			parentSession: row.parentSession,
			parentConversation: row.parentConversation,
			parentEntryId: row.parentEntryId,
		});
		side?.open(SidequestPane, row.session);
	};

	// Fast filter before resolving the main conversation key.
	const candidates = rows.filter((row) => row.parentSession === session && row.parentTimestamp === timestamp);

	return (
		<>
			<Tooltip.Root disabled={narrow}>
				<Tooltip.Trigger
					render={
						<IconButton
							aria-label="Open sidequest"
							data-handoff-chat=""
							onClick={openNewDraft}
							onMouseDown={keepFocus}
							onPointerDown={keepFocus}
						>
							<SubdirectoryArrowRightIcon />
						</IconButton>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>Open sidequest beside chat</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			{candidates.length === 0 ? null : conversation !== undefined ? (
				<SpawnedChip
					onOpen={openExisting}
					rows={candidates.filter((row) => row.parentConversation === conversation)}
				/>
			) : (
				<MainSpawnedChip candidates={candidates} onOpen={openExisting} session={session} />
			)}
		</>
	);
}

function MainSpawnedChip({
	session,
	candidates,
	onOpen,
}: {
	readonly session: SessionId;
	readonly candidates: readonly SidequestRow[];
	readonly onOpen: (row: SidequestRow) => void;
}) {
	const agentHold = useSessionAgent(session, MAIN_READ);
	const mainKey: ConversationKey | undefined = agentHold.kind === "ready" ? agentHold.held.data.main : undefined;
	const spawned = useMemo(
		() => (mainKey === undefined ? [] : candidates.filter((row) => row.parentConversation === mainKey)),
		[candidates, mainKey],
	);
	return <SpawnedChip onOpen={onOpen} rows={spawned} />;
}

function SpawnedChip({
	rows,
	onOpen,
}: {
	readonly rows: readonly SidequestRow[];
	readonly onOpen: (row: SidequestRow) => void;
}) {
	const [open, setOpen] = useState(false);
	if (rows.length === 0) return null;
	if (rows.length === 1) {
		const single = rows[0]!;
		return (
			<button
				aria-label={`Open sidequest: ${single.name}`}
				className={styles.answerChip}
				data-sidequest-chip=""
				onClick={() => onOpen(single)}
				onMouseDown={keepFocus}
				onPointerDown={keepFocus}
				title={single.name}
				type="button"
			>
				<span aria-hidden>↳</span>
				<span>1</span>
			</button>
		);
	}
	return (
		<Popover.Root onOpenChange={setOpen} open={open}>
			<Popover.Trigger
				render={
					<button
						aria-label={`${rows.length} sidequests from this answer`}
						className={styles.answerChip}
						data-sidequest-chip=""
						onMouseDown={keepFocus}
						onPointerDown={keepFocus}
						type="button"
					>
						<span aria-hidden>↳</span>
						<span>{rows.length}</span>
					</button>
				}
			/>
			<Popover.Portal>
				<Popover.Positioner align="start" side="top" sideOffset={6}>
					<Popover.Popup aria-label="Sidequests from this answer" className={styles.popover}>
						<span className={styles.caption}>Sidequests from this answer</span>
						<div className={styles.chipList}>
							{rows.map((row) => (
								<button
									className={styles.chipItem}
									key={row.session}
									onClick={() => {
										setOpen(false);
										onOpen(row);
									}}
									type="button"
								>
									<span className={styles.treeName}>{row.name}</span>
									{row.promoted ? <span className={styles.promotedBadge}>Promoted</span> : null}
								</button>
							))}
						</div>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

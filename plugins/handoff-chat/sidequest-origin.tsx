// Where a sidequest came from: "From <chat>", a link to the very answer it started from, or why there is none.

import type { EntryId } from "@earendil-works/pi-durable";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { TranscriptEntryLink } from "@earendil-works/pi-roam/v1/web/transcript";
import type { MouseEvent } from "react";
import type { SidequestRow } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./sidequest.module.css";

/** The origin of sidequest `row`; `onOpen` takes a plain press instead of the link, where a tab shows the chat. */
export function SidequestOrigin({
	row,
	onOpen,
}: {
	readonly row: SidequestRow;
	readonly onOpen?: (() => void) | undefined;
}) {
	const { t } = useMessages(messages);
	if (row.parentState !== "live" || row.parentName === null)
		return (
			<span className={styles.origin} data-sidequest-origin={row.parentState}>
				{t(
					row.parentState === "archived"
						? "fromArchived"
						: row.parentState === "deleted"
							? "fromDeleted"
							: "fromHidden",
				)}
			</span>
		);
	const name = row.parentName;
	return (
		<TranscriptEntryLink
			conversation={row.parentConversation}
			entry={row.parentEntryId as EntryId}
			session={row.parentSession}
		>
			{(href) => (
				<a
					className={styles.originLink}
					data-sidequest-origin="live"
					href={href}
					onClick={(event) => {
						if (onOpen === undefined || !plainPress(event)) return;
						event.preventDefault();
						onOpen();
					}}
					title={[name, row.parentSnippet === undefined ? "" : `“${row.parentSnippet}”`, t("jump")]
						.filter(Boolean)
						.join("\n")}
				>
					{t("from", name)}
				</a>
			)}
		</TranscriptEntryLink>
	);
}

/** Whether a press asks for the page's own move, not for a new tab or window. */
export function plainPress(event: MouseEvent): boolean {
	return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

// Placed session header item (`SessionParts`, slot `"header"`): displays the read-only origin breadcrumb
// and Promote action whenever a sidequest is rendered inside a placed `SessionFrame`.

import type { EntryId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT, type SessionId, withCancel } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useHeld } from "@earendil-works/pi-roam/v1/web";
import { type SessionPartProps, TranscriptEntryLink } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { type SidequestRow, SidequestView } from "./contract.ts";
import { PromoteButton } from "./promote-popover.tsx";
import styles from "./sidequest.module.css";

const EMPTY_PARAMS = {};
const VERSION_READ = ["version"] as const;

export function SidequestHeaderItem({ session }: SessionPartProps) {
	const hold = useHeld(SidequestView, EMPTY_PARAMS, VERSION_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const version = service?.data.version ?? 0;
	const [selfRow, setSelfRow] = useState<SidequestRow | null>(null);

	useEffect(() => {
		if (service === undefined) return;
		let cancelled = false;
		const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
		service.plain
			.lineage({ session }, context)
			.then((res) => {
				if (!cancelled) setSelfRow(res.self);
			})
			.catch(() => {
				if (!cancelled && !context.abortSignal?.aborted) setSelfRow(null);
			});
		return () => {
			cancelled = true;
			cancel();
		};
	}, [service, session, version]);

	if (selfRow === null) return null;

	return (
		<div className={styles.headerBar} data-sidequest-origin="">
			<OriginLink
				conversation={selfRow.parentConversation}
				entryId={selfRow.parentEntryId}
				parentName={selfRow.parentName}
				parentSession={selfRow.parentSession}
				parentState={selfRow.parentState}
			/>
			{selfRow.promoted ? (
				<span className={styles.promotedBadge}>Promoted</span>
			) : selfRow.canPromote ? (
				<PromoteButton
					currentName={selfRow.name}
					currentWorkspace={selfRow.parentWorkspace}
					onPromoted={(updated) => setSelfRow(updated)}
					session={selfRow.session}
				/>
			) : null}
		</div>
	);
}

function OriginLink({
	parentSession,
	parentName,
	parentState,
	conversation,
	entryId,
}: {
	readonly parentSession: SessionId;
	readonly parentName: string | null;
	readonly parentState: SidequestRow["parentState"];
	readonly conversation: ConversationKey;
	readonly entryId: EntryId;
}) {
	if (parentState !== "live" || parentName === null) {
		return (
			<span>
				{parentState === "archived"
					? "From an archived chat"
					: parentState === "deleted"
						? "From a deleted chat"
						: "From a parent chat"}
			</span>
		);
	}
	return (
		<TranscriptEntryLink conversation={conversation} entry={entryId} session={parentSession}>
			{(href) => (
				<a className={styles.crumbLink} href={href} title={`Jump to parent response in ${parentName}`}>
					From {parentName}
				</a>
			)}
		</TranscriptEntryLink>
	);
}

// Where a sidequest shown in another app's frame came from (`SessionParts`, slot `"header"`). The coding app draws no
// header items over its own screen: there the title bar says it (`sidequest-rail.tsx`).

import type { SessionPartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { PromoteButton } from "./promote-popover.tsx";
import styles from "./sidequest.module.css";
import { SidequestOrigin } from "./sidequest-origin.tsx";
import { useSidequestList } from "./sidequest-store.ts";

export function SidequestHeaderItem({ session }: SessionPartProps) {
	const { rows, refresh } = useSidequestList();
	const row = rows.find((each) => each.session === session);
	if (row === undefined) return null;
	return (
		<span className={styles.titleOrigin}>
			<SidequestOrigin row={row} />
			{row.promoted || !row.canPromote || row.status === "summarizing" ? null : (
				<PromoteButton
					currentName={row.name}
					currentWorkspace={row.parentWorkspace}
					onPromoted={refresh}
					session={session}
				/>
			)}
		</span>
	);
}

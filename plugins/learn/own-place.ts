// Where the reader's Learn library is, or is made: Global; for a guest, who has a role in places below Global and none there,
// the place that has theirs, else the first, by its path's names, they may make one in.

import { PI_WORKSPACE, type RolePlaceRow, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useRolePlaces, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { LearnLibrary } from "./contract.ts";

const INFO = ["info"] as const;
const MAKES = { makes: LearnLibrary } as const;

/** That place: `undefined` while it is looked for, Global also where there is none. */
export function useOwnPlace(): WorkspaceId | undefined {
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	const places = useRolePlaces(PI_WORKSPACE, MAKES);
	if (pi.kind === "loading") return undefined;
	if (pi.kind !== "ready" || pi.held.data.info.present) return PI_WORKSPACE;
	if (places.kind === "loading") return undefined;
	return (places.kind === "ready" ? ownOf(places.rows) : undefined) ?? PI_WORKSPACE;
}

function ownOf(rows: readonly RolePlaceRow[]): WorkspaceId | undefined {
	const names = (row: RolePlaceRow) => row.path.map((step) => step.name).join(" › ");
	const sorted = [...rows].sort((a, b) => names(a).localeCompare(names(b)));
	// Whoever may make sessions in one may make another in it, so it is among them.
	const kept = sorted.find((row) => row.kind === LearnLibrary.name);
	return kept === undefined ? sorted[0]?.workspace : kept.path.at(-2)?.workspace;
}

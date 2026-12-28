// The todos as the page reads them: the sessions in the reader's Todos place, newest first.

import { type ChildRow, type EpochMs, type SessionId, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ReadAt, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useMessages, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { markOf, type RowStatus, reasonOf, type SessionStatus } from "@earendil-works/pi-roam/v1/web/sessions";
import { useMemo } from "react";
import { TodosPlace } from "./contract.ts";
import { messages } from "./messages.ts";
import { useOwnPlace } from "./own-place.ts";

const PARENT_READ = ["info", "children"] as const;
const PLACE_READ = ["children"] as const;

export type Todo = {
	readonly session: SessionId;
	readonly name: string;
	readonly touchedAt: EpochMs;
	readonly status: SessionStatus;
	readonly reason: string | undefined;
};

type HeldPlace = Extract<ReturnType<typeof useWorkspace<typeof PLACE_READ>>, { kind: "ready" }>["held"];

export type Todos =
	| { readonly kind: "loading" }
	| { readonly kind: "failed"; readonly error: string }
	| {
			readonly kind: "ready";
			/** Where the Todos place is made (`useOwnPlace`), and what makes it for a reader who may. */
			readonly parent: WorkspaceId;
			readonly draft: string;
			readonly parentMake: HeldPlace["can"]["make"];
			/** The Todos place: none until the first todo makes it. */
			readonly at: WorkspaceId | undefined;
			/** What it holds and lets the reader do: `undefined` also while it loads. */
			readonly place: HeldPlace | undefined;
			/** `undefined` while they load. */
			readonly todos: readonly Todo[] | undefined;
	  };

export function useTodos(): Todos {
	const { t } = useMessages(messages);
	const scope = useOwnPlace();
	const parent = useWorkspace(scope ?? undefined, PARENT_READ);
	const row =
		parent.kind === "ready"
			? parent.held.data.children.rows.find((one) => one.kind === TodosPlace.name && one.presence.kind === "present")
			: undefined;
	const place = useWorkspace(row?.workspace, PLACE_READ);
	return useMemo(() => {
		if (scope === null) return { kind: "failed", error: t("chooseProject") };
		if (parent.kind === "failed") return { kind: "failed", error: parent.error };
		if (parent.kind !== "ready") return { kind: "loading" };
		const { held: within } = parent;
		const ready = {
			kind: "ready",
			parent: within.data.info.workspace,
			draft: scope ? `todos/new/${scope}` : "todos/new",
			parentMake: within.can.make,
		} as const;
		if (row === undefined) return { ...ready, at: undefined, place: undefined, todos: [] };
		if (place.kind === "failed") return { kind: "failed", error: place.error };
		// Still "ready": the first todo's send makes the place and goes on in the box, which has to stay meanwhile.
		const held = place.kind === "ready" ? place.held : undefined;
		return { ...ready, at: row.workspace, place: held, todos: held && todosIn(held.data.children.rows) };
	}, [parent, row, place, scope, t]);
}

function todosIn(rows: readonly ChildRow[]): readonly Todo[] {
	return (
		rows
			.flatMap((row) =>
				row.kind === SessionWorkspace.name && row.presence.kind === "present"
					? [
							{
								session: sessionOf(row.workspace),
								name: row.name,
								touchedAt: row.presence.touchedAt,
								status: statusOf(row.presence),
								reason: reasonOf(row.presence),
							},
						]
					: [],
			)
			// The ids are made in time order, so a todo keeps its place in the list while its agent works.
			.sort((a, b) => (a.session < b.session ? 1 : -1))
	);
}

/** As every list of sessions marks them, but that an answer in a todo never opened is unread too: that is what to look at. */
function statusOf(row: RowStatus): SessionStatus {
	const status = markOf(row);
	// `answeredAt` is 0 before the first answer.
	const neverRead = row.marks[ReadAt.name] === undefined && Number(row.summary?.answeredAt ?? 0) > 0;
	return status === "idle" && neverRead ? "unread" : status;
}

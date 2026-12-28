// The model Learn gives Coding's own sidebar row (`RailRowView`), so a lesson's row is a Coding session's: its time or
// status mark, its rename in place, its menu (a phone's sheet) and its link. Every row is a lesson of one place, so what
// Coding's rail has for things, folds and other places answers empty here.

import { BACKGROUND_CONTEXT, type ChildRow, type MessageData, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ArchiveIcon,
	ChatBubbleIcon,
	DeleteIcon,
	EditIcon,
	type Links,
	PersonAddIcon,
	preHoldLocate,
	useRegistry,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import {
	CodingRailRows,
	type LevelAnswer,
	type LevelFacts,
	type LevelSource,
	type MenuLevels,
	type RailMenus,
	type RailModel,
	type RailRow,
	type RowMenu,
} from "@earendil-works/pi-roam/v1/web/coding";
import { useMemo } from "react";
import { LearnApp } from "./contract.ts";
import { messages } from "./messages.ts";

const INFO = ["info"] as const;
const LOADING = { kind: "loading" } as const;
const IN_LEARN = { kind: "app", app: LearnApp } as const;

/** A lesson's row: `path` the ids from Pi down to its library. */
export function lessonRow(child: ChildRow, path: readonly WorkspaceId[]): RailRow {
	return {
		kind: "workspace",
		workspace: child.workspace,
		workspaceKind: child.kind,
		name: child.name,
		path: [...path, child.workspace],
		presence: child.presence,
		// No access mark: a list of one person's lessons, all alike.
		access: undefined,
	};
}

/** What the reader may do at `workspace`, held while its row's menu asks. */
function useFacts(workspace: WorkspaceId | undefined): LevelAnswer<LevelFacts> {
	const hold = useWorkspace(workspace, INFO);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const info = held?.data.info;
	const can = held?.can;
	const value = useMemo(
		(): LevelFacts | undefined =>
			info === undefined
				? undefined
				: {
						kind: info.kind,
						name: info.name,
						opensWith: info.opensWith,
						present: info.present,
						makes: [],
						may: { rename: can?.rename, move: can?.move, hide: undefined, share: can?.share !== undefined },
					},
		[info, can],
	);
	return useMemo(() => {
		if (hold.kind === "failed") return { kind: "failed", error: hold.error };
		if (hold.kind === "unavailable") return { kind: "unavailable", why: hold.why };
		return value === undefined ? LOADING : { kind: "ready", value };
	}, [hold, value]);
}

/** Only a row's facts are read; nothing opens below a lesson. */
const SOURCE: LevelSource = {
	useFacts,
	useLevel: () => LOADING,
	useRowLevel: () => LOADING,
	usePathLevel: () => LOADING,
	useName: () => LOADING,
	useThings: () => LOADING,
	useGrouping: () => undefined,
};

const word = (key: "rename" | "share" | "archive" | "remove"): MessageData => messages.message(key);

/**
 * A lesson's menu: Rename and Share, then Archive and Delete apart, each where the reader may. Not Coding's Move, which
 * would take a lesson out of Learn, nor its Settings, which open in Coding. `leave` runs before the lesson goes.
 */
export function lessonMenu(row: RailRow, { own, parent }: MenuLevels, leave: (lesson: WorkspaceId) => void): RowMenu {
	if (own.kind !== "ready") return own.kind === "unavailable" ? { kind: "unavailable" } : own;
	if (parent.kind === "failed") return parent;
	if (parent.kind === "loading") return LOADING;
	const { rename, share } = own.value.may;
	const move = parent.kind === "ready" ? parent.value.may.move : undefined;
	const { workspace, name } = row;
	return {
		kind: "ready",
		items: [
			...(rename === undefined
				? []
				: [
						{
							id: "learn.rename",
							title: word("rename"),
							icon: EditIcon,
							danger: false,
							kind: "dialog" as const,
							dialog: {
								kind: "rename" as const,
								name,
								rename: (next: string, ctx: Ctx) => rename.setName({ name: next }, ctx),
							},
						},
					]),
			...(share
				? [
						{
							id: "learn.share",
							title: word("share"),
							icon: PersonAddIcon,
							danger: false,
							kind: "dialog" as const,
							dialog: { kind: "share" as const, workspace, thing: undefined },
						},
					]
				: []),
		],
		end:
			move === undefined
				? []
				: [
						{
							id: "learn.archive",
							title: word("archive"),
							icon: ArchiveIcon,
							danger: false,
							kind: "run",
							run: (ctx) => {
								leave(workspace);
								return move.archiveWorkspace({ workspace, archived: true }, ctx);
							},
						},
						{
							id: "learn.remove",
							title: word("remove"),
							icon: DeleteIcon,
							danger: true,
							kind: "dialog",
							dialog: {
								kind: "remove",
								name,
								removing: "workspace",
								// Not the sheet's context: leaving the open lesson closes the sheet, which cancels it.
								remove: () => {
									leave(workspace);
									return move.removeWorkspace({ workspace }, BACKGROUND_CONTEXT);
								},
							},
						},
					],
	};
}

type Ctx = Parameters<NonNullable<LevelFacts["may"]["rename"]>["setName"]>[1];

/** The model over the lessons of `library`; `shown` the open one, `leave` called before one is archived or deleted. */
export function useLessonModel(
	library: WorkspaceId,
	shown: WorkspaceId | undefined,
	links: Links,
	leave: (lesson: WorkspaceId) => void,
): RailModel {
	const looks = useRegistry(CodingRailRows);
	return useMemo((): RailModel => {
		const look = looks?.get(SessionWorkspace.name);
		const menus: RailMenus = {
			source: SOURCE,
			levelsOf: (row) => ({ own: row.workspace, parent: library, sessions: undefined }),
			menu: (row, levels) => lessonMenu(row, levels, leave),
		};
		const target = (row: RailRow) => ({ kind: "workspace", workspace: row.workspace }) as const;
		return {
			root: library,
			rootPath: [library],
			sections: [],
			thingsShown: "none",
			showThings: () => {},
			state: { useSelected: (row) => row.workspace === shown, useOpening: () => "folded" },
			source: SOURCE,
			level: () => ({ workspace: library, sessions: [], places: [] }),
			things: () => LOADING,
			sessionThings: () => LOADING,
			toggle: () => {},
			folds: () => false,
			holdsOwn: () => false,
			look: () => ({
				lead: "none",
				icon: { kind: "kind", component: ChatBubbleIcon },
				mark: look?.mark,
				line: look?.line,
			}),
			linkOf: (row) => links.href(target(row), IN_LEARN),
			press: (row, preHold) => {
				preHoldLocate(preHold, target(row));
				look?.prehold?.(row, preHold);
			},
			addressOf: (href) => new URL(href, location.href).href,
			mentionOf: () => undefined,
			opensIn: () => undefined,
			menus,
			offersAny: () => true,
			settingsOf: () => undefined,
		};
	}, [library, shown, links, leave, looks]);
}

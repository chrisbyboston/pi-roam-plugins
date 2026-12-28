// A lesson beside the chat it is about (`LessonPane`), in the chat's own area of panes: a tab per lesson, under its
// name. The same lesson is in the Learn app.

import { checkValue, SessionId } from "@earendil-works/pi-roam/v1";
import { NotAvailable, type RouteShape, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import {
	OpenConversationProvider,
	type SidePartProps,
	type SideTabNameProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { LessonView } from "./lesson-view.tsx";

const NO_READ = [] as const;
const INFO_READ = ["info"] as const;

/** The pane's piece of the address: the lesson, checked, as anyone may write an address. */
export const lessonRoute: RouteShape<SessionId | undefined> = {
	// Every route has a start (no segments): here the pane without a lesson.
	parse: ([lesson, ...inner]) =>
		lesson !== undefined && checkValue(SessionId, lesson) !== undefined
			? undefined
			: { value: lesson as SessionId | undefined, inner },
	format: (lesson) => (lesson === undefined ? [] : [lesson]),
};

export function LessonPaneView({ route }: SidePartProps<SessionId | undefined>) {
	const lesson = route.value;
	const held = useWorkspace(lesson, NO_READ);
	if (lesson === undefined || held.kind === "unavailable") return <NotAvailable />;
	return (
		// The chat's opener opens the chat's subagents, not the lesson's.
		<OpenConversationProvider value={undefined}>
			<LessonView inPane key={lesson} session={lesson} />
		</OpenConversationProvider>
	);
}

export function LessonTabName({ value, onName }: SideTabNameProps<SessionId | undefined>) {
	const held = useWorkspace(value, INFO_READ);
	const info = held.kind === "ready" ? held.held.data.info : undefined;
	const name = info?.present ? info.name : undefined;
	useEffect(() => onName(name), [name, onName]);
	return null;
}

// The Learn button under a finished answer: opens the lesson about that answer in a pane beside the chat, a new one the
// first time. In a lesson it isn't shown: there the learner just asks.

import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	MenuBookIcon,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import type { AnswerActionProps } from "../answer-actions/contract.web.ts";
import { LearnApp, LessonService } from "./contract.ts";
import { LessonPane } from "./contract.web.ts";
import styles from "./learn.module.css";
import { useLearnInline } from "./learn-context.ts";
import { messages } from "./messages.ts";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;

/** Keep focus in the composer when pressing an action button (matches Copy, Quote, Fork and Handoff). */
const keepFocus = (event: { preventDefault(): void }): void => event.preventDefault();

export function LearnButton({ session, conversation, timestamp }: AnswerActionProps) {
	const inLesson = useLearnInline();
	if (inLesson || session === undefined || timestamp === undefined) return null;
	return <TeachButton conversation={conversation} session={session} timestamp={timestamp} />;
}

function TeachButton({
	session,
	conversation,
	timestamp,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey | undefined;
	readonly timestamp: number;
}) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const side = useSessionSide();
	const links = useLinks();
	const hold = useHeld(LessonService, EMPTY_PARAMS, NO_READ);
	const service = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(service);
	if (service === undefined) return null;

	const teach = () =>
		void action.run(async (ctx) => {
			const of = conversation === undefined ? {} : { conversation };
			const { lesson } = await service.plain.teach({ session, ...of, timestamp }, ctx);
			// A chat shown without room for panes: the lesson in the Learn app.
			if (side === undefined) links.open({ kind: "workspace", workspace: lesson }, { kind: "app", app: LearnApp });
			else side.open(LessonPane, lesson);
		});
	const label = action.pending ? t("learnAnswerStarting") : t("learnAnswer");
	return (
		<>
			<Tooltip.Root disabled={narrow}>
				<Tooltip.Trigger
					render={
						<IconButton
							aria-busy={action.pending || undefined}
							aria-label={label}
							data-learn-answer=""
							disabled={action.pending}
							onClick={teach}
							onMouseDown={keepFocus}
							onPointerDown={keepFocus}
						>
							<MenuBookIcon />
						</IconButton>
					}
				/>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>{label}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			{action.error === undefined ? null : (
				<span className={styles.answerError} role="alert">
					{action.error}
				</span>
			)}
		</>
	);
}

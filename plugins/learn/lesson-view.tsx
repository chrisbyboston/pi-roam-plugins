// A lesson as the Learn app and the Learn pane beside a chat both show it.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	MainConversationOf,
	type MainConversationTold,
	NOT_TOLD,
} from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AttachDrop,
	type Quote,
	SessionComposer,
	type SessionComposerHandle,
	Transcript,
	TranscriptDock,
	useMarkRead,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useRef, useState } from "react";
import styles from "./learn.module.css";
import { LearnInlineContext } from "./learn-context.ts";
import { LessonSide } from "./learn-side.tsx";
import { LessonFailure } from "./lesson-failure.tsx";

/** Lesson `session`'s words and visuals over its composer; `inPane`: in a pane beside another chat. */
export function LessonView({
	session,
	title,
	onSide,
	inPane = false,
}: {
	readonly session: SessionId;
	readonly title?: string | undefined;
	readonly onSide?: ((open: boolean) => void) | undefined;
	readonly inPane?: boolean;
}) {
	const [told, setTold] = useState<MainConversationTold>(NOT_TOLD);
	const main = told.main;
	const composer = useRef<SessionComposerHandle>(null);
	const { onShown } = useMarkRead(session);
	const quote = useCallback((quoted: Quote) => composer.current?.quote(quoted), []);
	const pickModel = useCallback(() => composer.current?.pickModel(), []);
	const [failuresKnown, setFailuresKnown] = useState(false);

	return (
		<LearnInlineContext.Provider value={true}>
			<div
				className={styles.streamPane}
				data-in-pane={inPane ? "" : undefined}
				data-learn-failures={failuresKnown ? "card" : undefined}
				// Named for what acts on an answer (Fork, Handoff): in a pane, the chat around it is another session.
				data-transcript-session={session}
			>
				<MainConversationOf onTold={setTold} session={session} />
				<LessonSide conversation={main} covers={inPane} onOpen={onSide} session={session}>
					{title === undefined ? null : <header className={styles.titleBar}>{title}</header>}
					<AttachDrop to={composer}>
						<div className={styles.streamScroll}>
							<Transcript
								conversation={main}
								onPickModel={pickModel}
								onQuote={quote}
								onShown={onShown}
								session={session}
							/>
							<TranscriptDock>
								{main !== undefined ? (
									<>
										<LessonFailure
											conversation={main}
											onKnown={setFailuresKnown}
											onPickModel={pickModel}
											session={session}
										/>
										<SessionComposer conversation={main} ref={composer} session={session} />
									</>
								) : null}
							</TranscriptDock>
						</div>
					</AttachDrop>
				</LessonSide>
			</div>
		</LearnInlineContext.Provider>
	);
}

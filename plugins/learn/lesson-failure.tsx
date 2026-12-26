// The one card for a lesson whose answer failed, above the composer: what happened, and the two ways on (another model,
// another try). It stands in for the transcript's failure rows, one per retry with the provider's raw error, which Learn
// hides only while this card can read the conversation (`onKnown`), so a failure is never hidden without being said here.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { ErrorIcon, ErrorLine, useAction, useHeld, useMessages, useWatch } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect } from "react";
import styles from "./learn.module.css";
import { messages } from "./messages.ts";
import { type FailureKind, failureOf } from "./run-failure.ts";

const NO_READ = [] as const;

const WORDS = {
	spending: "failedSpending",
	busy: "failedBusy",
	signIn: "failedSignIn",
	noModel: "chooseModelFirst",
	provider: "failedProvider",
	other: "failedOther",
} as const satisfies Record<FailureKind, string>;

export function LessonFailure({
	session,
	conversation,
	onPickModel,
	onKnown,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly onPickModel: () => void;
	readonly onKnown: (known: boolean) => void;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(AgentConversation, { session, conversation }, NO_READ);
	const feed = hold.kind === "ready" ? hold.held : undefined;
	const failure = failureOf(useWatch(feed?.can.read?.view));
	const known = failure !== undefined;
	useLayoutEffect(() => {
		onKnown(known);
		return () => onKnown(false);
	}, [known, onKnown]);
	const action = useAction(feed);
	if (failure === undefined || failure === null) return null;
	const sender = feed?.can.send;
	const again = () =>
		void action.run(async (ctx) => {
			await sender?.submit(
				{ parts: [t("tryAgainMessage")], whenBusy: "followUp", requestId: crypto.randomUUID() },
				ctx,
			);
		});
	return (
		<section aria-label={t("failedLabel")} className={styles.failure} data-learn-failure={failure.kind}>
			<div className={styles.failureWords}>
				<ErrorIcon />
				<p>{t(WORDS[failure.kind])}</p>
			</div>
			{failure.detail === undefined ? null : (
				<details className={styles.failureDetail}>
					<summary>{t("failedDetails")}</summary>
					<p>{failure.detail}</p>
				</details>
			)}
			{action.error === undefined ? null : <ErrorLine text={action.error} />}
			{sender === undefined ? null : (
				<div className={styles.failureActions}>
					<button className={styles.failurePrimary} onClick={onPickModel} type="button">
						{t("switchModel")}
					</button>
					<button className={styles.failureSecondary} disabled={action.pending} onClick={again} type="button">
						{t("tryAgain")}
					</button>
				</div>
			)}
		</section>
	);
}

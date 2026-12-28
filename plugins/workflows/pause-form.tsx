// Inbox request form for a paused workflow run (`WorkflowPauseRequest`): shows why the run paused and sends
// the verified person's text answer directly to Pi Roam's request store (with no agent in between).

import { Button } from "@earendil-works/elanor-react";
import { type RequestFormProps, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { PauseRequestAnswer, PauseRequestInput } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./workflows.module.css";

export function PauseForm({
	input,
	status,
	canAnswer,
	pending,
	draft,
	setDraft,
	answer,
	decline,
	mine,
}: RequestFormProps<PauseRequestInput, PauseRequestAnswer>) {
	const { t } = useMessages(messages);
	const text = draft?.text ?? "";
	const trimmed = text.trim();

	return (
		<div className={styles.pauseForm} data-workflows-pause-form={input.run}>
			<div className={styles.meta}>{t("pauseStepLabel", input.step, input.cause)}</div>
			<p className={styles.requestText}>{input.reason}</p>
			{status === "open" && canAnswer ? (
				<>
					<label className={styles.fieldGroup}>
						<span className={styles.fieldLabel}>{t("pauseAnswerLabel")}</span>
						<textarea
							className={styles.textarea}
							data-workflows-pause-input=""
							disabled={pending}
							onChange={(event) => setDraft({ text: event.target.value })}
							placeholder={t("pauseAnswerPlaceholder")}
							value={text}
						/>
					</label>
					<div className={styles.actionsRow}>
						<Button
							data-workflows-pause-submit=""
							disabled={pending || trimmed.length === 0}
							hierarchy="primary"
							onClick={() => {
								void answer({ text: trimmed });
							}}
						>
							{t("pauseSubmit")}
						</Button>
						<Button
							data-workflows-pause-decline=""
							disabled={pending}
							hierarchy="secondary"
							onClick={() => {
								void decline();
							}}
						>
							{t("pauseDecline")}
						</Button>
					</div>
				</>
			) : mine?.text ? (
				<p className={styles.stepSummary}>{mine.text}</p>
			) : null}
		</div>
	);
}

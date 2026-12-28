// What the chat says of a run. An end is an input to the agent, which the transcript frames as the plugin's message; a
// pause is only shown, so it brings the same frame along.

import { Message } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { SenderLine } from "@earendil-works/pi-roam/v1/web/transcript";
import type { RunNewsData } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./workflows.module.css";

const TITLES = { paused: "newsPaused", finished: "newsFinished", stopped: "newsStopped" } as const;

export function RunNewsView({ run, what, text }: RunNewsData) {
	const { t } = useMessages(messages);
	const said = (
		<div className={styles.news} data-workflows-news={what}>
			<strong>{t(TITLES[what], run)}</strong>
			<p className={styles.requestText}>{text}</p>
			{what === "paused" ? <p className={styles.newsAnswer}>{t("newsAnswer")}</p> : null}
		</div>
	);
	if (what !== "paused") return said;
	return (
		<Message.Root align="start">
			<Message.Bubble>
				<SenderLine sender={{ kind: "plugin", name: t("paneTitle") }} />
				{said}
			</Message.Bubble>
		</Message.Root>
	);
}

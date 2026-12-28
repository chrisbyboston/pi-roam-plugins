// What the chat says once a run is over: the body of the plugin's message, which the transcript frames.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { RunNewsData } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./workflows.module.css";

export function RunNewsView({ run, what, text }: RunNewsData) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.news} data-workflows-news={what}>
			<strong>{t(what === "finished" ? "newsFinished" : "newsStopped", run)}</strong>
			<p className={styles.requestText}>{text}</p>
		</div>
	);
}

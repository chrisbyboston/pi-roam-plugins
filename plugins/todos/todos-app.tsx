// The Todos app: the box and the list, and beside them the chat of the todo pressed. On a phone, one of them at a time.

import { IconButton } from "@earendil-works/elanor-react";
import { type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AppCannotShow,
	type AppProps,
	ArrowBackIcon,
	CloseIcon,
	ErrorLine,
	navigate,
	useMessages,
	useNarrowViewport,
} from "@earendil-works/pi-roam/v1/web";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { TodosApp, TodosPlace } from "./contract.ts";
import { messages } from "./messages.ts";
import { useStartPath } from "./own-place.ts";
import { TodoBox } from "./todo-box.tsx";
import { TodoList } from "./todo-list.tsx";
import styles from "./todos.module.css";
import { useTodos } from "./todos.ts";

export function TodosAppView({ root, path, focus }: AppProps) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const todos = useTodos();
	const startPath = useStartPath();
	const goHome = () => navigate(startPath);
	const last = path.at(-1);
	const shown =
		focus?.kind === "workspace" && last?.kind === SessionWorkspace.name ? sessionOf(focus.workspace) : undefined;
	if (
		root === null &&
		focus !== null &&
		shown === undefined &&
		last?.kind !== TodosPlace.name &&
		last?.kind !== Project.name
	)
		return <AppCannotShow app={TodosApp} target={focus} />;
	if (todos.kind === "loading") return <p className={styles.note}>{t("loading")}</p>;
	if (todos.kind === "failed") return <ErrorLine text={todos.error} />;
	const onDone = (todo: SessionId) => {
		if (todo === shown) goHome();
	};
	return (
		<div className={styles.app} data-todos-app="">
			{/* On a phone the list stays, hidden, so that Back finds it where it was. */}
			<div
				className={styles.side}
				data-alone={shown === undefined ? "" : undefined}
				hidden={narrow && shown !== undefined}
			>
				<div className={styles.column}>
					<TodoBox key={todos.parent} todos={todos} />
					<TodoList onDone={onDone} shown={shown} todos={todos} />
				</div>
			</div>
			{shown === undefined ? null : (
				<main className={styles.chat}>
					<div className={styles.chatHead}>
						<IconButton aria-label={t("back")} data-todos-back="" hierarchy="tertiary" onClick={goHome}>
							{narrow ? <ArrowBackIcon /> : <CloseIcon />}
						</IconButton>
					</div>
					<div className={styles.session}>
						<SessionFrame session={shown} />
					</div>
				</main>
			)}
		</div>
	);
}

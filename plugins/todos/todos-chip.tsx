// The title bar's button on every page but the app's own: how many todos are open, and a dot while an answer is unread.

import { TaskAltIcon, useMessages, usePageView } from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { TodosApp } from "./contract.ts";
import { QuickRoute } from "./contract.web.ts";
import { messages } from "./messages.ts";
import styles from "./todos.module.css";
import { useTodos } from "./todos.ts";

export function TodosChip() {
	const page = usePageView();
	return page.kind === "app" && page.app.id === TodosApp ? null : <Chip />;
}

function Chip() {
	const { t } = useMessages(messages);
	const todos = useTodos();
	if (todos.kind !== "ready" || todos.todos === undefined) return null;
	const mayAdd = todos.place === undefined ? todos.parentMake : todos.place.can.make;
	if (mayAdd === undefined) return null;
	const count = todos.todos.length;
	const unread = todos.todos.some((todo) => todo.status === "unread");
	const label = t("openTodos", count);
	return (
		<TitleBarItem id="chrisbyboston.todos.chip">
			<button
				aria-label={label}
				className={styles.chip}
				data-todos-chip={count}
				onClick={() => openModalRoute(QuickRoute)}
				title={label}
				type="button"
			>
				<TaskAltIcon />
				{count === 0 ? null : <span>{count}</span>}
				{unread ? <SessionMark status="unread" /> : null}
			</button>
		</TitleBarItem>
	);
}

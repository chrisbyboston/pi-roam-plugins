// The quick box over any page: type a todo and Enter closes it, back where you were; or press one to open its chat.

import { ErrorLine, RowNote, SheetFrame, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ModalRouteProps } from "@earendil-works/pi-roam/v1/web/kit";
import { messages } from "./messages.ts";
import { TodoBox } from "./todo-box.tsx";
import { TodoList } from "./todo-list.tsx";
import styles from "./todos.module.css";
import { useTodos } from "./todos.ts";

export function QuickBox({ close }: ModalRouteProps<undefined>) {
	const { t } = useMessages(messages);
	const todos = useTodos();
	return (
		<SheetFrame onClose={close} title={t("app")}>
			{todos.kind === "loading" ? (
				<RowNote>{t("loading")}</RowNote>
			) : todos.kind === "failed" ? (
				<ErrorLine text={todos.error} />
			) : (
				<div className={styles.quick} data-todos-quick="">
					<TodoBox key={todos.parent} focused onAdded={close} todos={todos} />
					<TodoList todos={todos} />
				</div>
			)}
		</SheetFrame>
	);
}

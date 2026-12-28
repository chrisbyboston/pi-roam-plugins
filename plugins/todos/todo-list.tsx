// The open todos, each a link to its chat with a checkbox that archives it, and the done ones behind a fold, where the
// checkbox brings a todo back.

import { Button, Checkbox } from "@earendil-works/elanor-react";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	KeyboardArrowDownIcon,
	useAction,
	useArchived,
	useLinks,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { SessionMark, TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, useState } from "react";
import { TodosApp } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./todos.module.css";
import type { Todo, Todos } from "./todos.ts";

type Ready = Extract<Todos, { kind: "ready" }>;
type Move = NonNullable<Ready["place"]>["can"]["move"];

const IN_TODOS = { kind: "app", app: TodosApp } as const;
const ARCHIVE_IN_TODOS = { screen: TodosApp } as const;

export function TodoList({
	todos,
	shown,
	onDone,
}: {
	readonly todos: Ready;
	/** The todo open beside the list. */
	readonly shown?: SessionId | undefined;
	/** `todo` is about to be marked done. */
	readonly onDone?: (todo: SessionId) => void;
}) {
	const { t } = useMessages(messages);
	const move = todos.place?.can.move;
	return (
		<div className={styles.lists}>
			{todos.todos === undefined ? (
				<p className={styles.note}>{t("loading")}</p>
			) : todos.todos.length === 0 ? (
				<p className={styles.note}>{t("empty")}</p>
			) : (
				<ul className={styles.list} data-todos-open={todos.todos.length}>
					{todos.todos.map((todo) => (
						<OpenTodo key={todo.session} move={move} onDone={onDone} shown={todo.session === shown} todo={todo} />
					))}
				</ul>
			)}
			{todos.at === undefined ? null : <Done move={move} place={todos.at} />}
		</div>
	);
}

function OpenTodo({
	todo,
	move,
	shown,
	onDone,
}: {
	readonly todo: Todo;
	readonly move: Move;
	readonly shown: boolean;
	readonly onDone: ((todo: SessionId) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { session, name, status, reason, touchedAt } = todo;
	return (
		<Row checked={false} label={t("markDone", name)} move={move} onToggle={() => onDone?.(session)} session={session}>
			<a
				aria-current={shown ? "page" : undefined}
				className={styles.open}
				data-todo={session}
				href={links.href({ kind: "workspace", workspace: session }, IN_TODOS)}
			>
				<span className={styles.name}>{name}</span>
				<SessionMark status={status} {...(reason === undefined ? {} : { reason })} />
				<TimeAgo at={touchedAt} className={styles.time} />
			</a>
		</Row>
	);
}

/** One todo's line: its checkbox archives it, or restores it once done. */
function Row({
	session,
	move,
	checked,
	label,
	onToggle,
	children,
}: {
	readonly session: WorkspaceId;
	readonly move: Move;
	readonly checked: boolean;
	readonly label: string;
	readonly onToggle?: () => void;
	readonly children: ReactNode;
}) {
	const action = useAction();
	const toggle = () => {
		onToggle?.();
		void action.run(async (ctx) => {
			await move?.archiveWorkspace({ workspace: session, archived: !checked }, ctx);
		});
	};
	return (
		<li>
			<div className={styles.row}>
				<Checkbox.Root
					aria-label={label}
					checked={checked !== action.pending}
					className={styles.check}
					data-todo-check={session}
					disabled={move === undefined || action.pending}
					onCheckedChange={toggle}
				>
					<Checkbox.Indicator />
				</Checkbox.Root>
				{children}
			</div>
			<ErrorLine text={action.error} />
		</li>
	);
}

function Done({ place, move }: { readonly place: WorkspaceId; readonly move: Move }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	return (
		<section>
			<button
				aria-expanded={open}
				className={styles.fold}
				data-todos-done=""
				onClick={() => setOpen(!open)}
				type="button"
			>
				<KeyboardArrowDownIcon className={styles.chevron} />
				{t("done")}
			</button>
			{open ? <DoneTodos move={move} place={place} /> : null}
		</section>
	);
}

function DoneTodos({ place, move }: { readonly place: WorkspaceId; readonly move: Move }) {
	const { t } = useMessages(messages);
	const done = useArchived(place, ARCHIVE_IN_TODOS);
	const more = useAction();
	if (done.kind === "loading") return <p className={styles.note}>{t("loading")}</p>;
	if (done.kind === "unavailable") return null;
	if (done.kind === "failed") return <ErrorLine text={done.error} />;
	if (done.rows.length === 0) return <p className={styles.note}>{t("noneDone")}</p>;
	return (
		<>
			<ul className={styles.list}>
				{done.rows.map((row) => (
					<Row checked key={row.workspace} label={t("reopen", row.name)} move={move} session={row.workspace}>
						<span className={styles.finished}>
							<span className={styles.name}>{row.name}</span>
							<TimeAgo at={row.archivedAt} className={styles.time} />
						</span>
					</Row>
				))}
			</ul>
			{done.moreAfter ? (
				<Button hierarchy="tertiary" onClick={() => more.run(done.more)}>
					{t("more")}
				</Button>
			) : null}
			<ErrorLine text={more.error} />
		</>
	);
}

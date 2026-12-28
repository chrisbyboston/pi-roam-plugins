// The box a todo is typed in: the session composer itself, so files, mentions and dictation work. Send makes the todo's
// session and hands the message over to it; the page sends it from then on, also once this box has closed.

import { awaitWithContext, type Context, sessionOf } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { type SendPart, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { firstOffered, ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { FirstLogin, useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	AttachDrop,
	Composer,
	type ComposerHandle,
	type HandOver,
	type SendHow,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TodosPlace } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./todos.module.css";
import type { Todos } from "./todos.ts";

type Ready = Extract<Todos, { kind: "ready" }>;

/** `onAdded`: the todo is made and its message on its way. `focused`: opened to type in, by a press or a key. */
export function TodoBox({
	todos,
	focused = false,
	onAdded,
}: {
	readonly todos: Ready;
	readonly focused?: boolean;
	readonly onAdded?: () => void;
}) {
	const { t } = useMessages(messages);
	const { place, parentMake } = todos;
	const at = todos.at ?? todos.parent;
	const composer = useRef<ComposerHandle>(null);
	const box = useRef<HTMLDivElement>(null);
	// The composer leaves the focus where the opening press put it.
	useEffect(() => {
		if (!focused) return;
		const soon = requestAnimationFrame(() => focusEnd(box.current?.querySelector<HTMLElement>("[data-message]")));
		return () => cancelAnimationFrame(soon);
	}, [focused]);
	// Back at the window (a desktop key shows and hides it): ready to type, unless a text is being written elsewhere.
	useEffect(() => {
		const onFocus = () => {
			// Not on a touch screen: it would raise the keyboard.
			if (!matchMedia("(pointer: fine)").matches) return;
			const at = document.activeElement;
			if (
				at instanceof HTMLElement &&
				(at.isContentEditable || at.matches("input:not([type=checkbox]), textarea, iframe"))
			)
				return;
			focusEnd(box.current?.querySelector<HTMLElement>("[data-message]"));
		};
		addEventListener("focus", onFocus);
		return () => removeEventListener("focus", onFocus);
	}, []);
	const offered = useSessionModels(at, "new");
	const models = offered.kind === "ready" ? offered.rows : undefined;
	const nearest = useNearestDefaults(at);
	const defaults = nearest.kind === "ready" ? nearest.defaults : undefined;
	const [picked, setPicked] = useState<ModelChoice | null>();
	const [askedModel, setAskedModel] = useState(false);
	const model = picked === undefined ? (defaults?.model ?? firstOffered(models)) : picked;
	const location = defaults?.location;
	const placeMake = place?.can.make;
	const make = useWhenKnown(placeMake);
	// Typed before the models and defaults arrived: the send waits for them.
	const start = useWhenKnown(
		nearest.kind === "loading" || offered.kind === "loading"
			? undefined
			: { model, shared: defaults?.shared, location },
	);
	const mayAdd = place === undefined ? todos.at !== undefined || parentMake !== undefined : placeMake !== undefined;

	const send = async (_parts: readonly SendPart[], _how: SendHow, context: Context, handOver?: HandOver) => {
		if (!mayAdd) throw new Error(t("cantStart"));
		const known = await start(context);
		if (known.model == null) {
			setAskedModel(true);
			throw new Error(t("chooseModelFirst"));
		}
		if (todos.at === undefined)
			await parentMake?.makeWorkspace({ kind: TodosPlace.name, name: t("app"), input: {} }, context);
		const { workspace } = await (await make(context)).makeWorkspace(
			{
				kind: SessionWorkspace.name,
				name: t("sessionName"),
				input: {
					model: known.model,
					...(known.shared === false ? { shared: false } : {}),
					...(known.location === undefined ? {} : { location: known.location }),
					nameFromFirstMessage: true,
				},
			},
			context,
		);
		handOver?.(sessionOf(workspace));
		onAdded?.();
	};

	const footer = useMemo(
		() => <ModelPicker addProvidersAt={at} models={models} onChange={setPicked} value={model} variant="ghost" />,
		[at, models, model],
	);
	const where = useMemo(() => ({ workspace: at }), [at]);
	return (
		<AttachDrop to={composer}>
			<div className={styles.box} data-todo-box="" ref={box}>
				{askedModel ? <FirstLogin workspace={at} /> : null}
				<Composer
					draft={todos.draft}
					footer={footer}
					location={location?.kind === "folder" ? location.location : location === undefined ? undefined : null}
					placeholder={t("placeholder")}
					ref={composer}
					send={send}
					where={where}
				/>
			</div>
		</AttachDrop>
	);
}

/** Focuses `field` with the caret after a draft kept from before. */
function focusEnd(field: HTMLElement | null | undefined): void {
	if (field == null) return;
	field.focus();
	const selection = getSelection();
	selection?.selectAllChildren(field);
	selection?.collapseToEnd();
}

/** Waits until a render knows `value`. */
function useWhenKnown<T>(value: T | undefined): (context: Context) => Promise<T> {
	const latest = useRef(value);
	const waiting = useRef(new Set<() => void>());
	useLayoutEffect(() => {
		latest.current = value;
		if (value !== undefined) for (const wake of waiting.current) wake();
	}, [value]);
	return useCallback(async (context: Context) => {
		while (latest.current === undefined) {
			const { promise, resolve } = Promise.withResolvers<void>();
			waiting.current.add(resolve);
			await awaitWithContext(promise, context).finally(() => waiting.current.delete(resolve));
		}
		return latest.current;
	}, []);
}

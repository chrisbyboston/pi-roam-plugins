// The speech service's Settings part: its address, token, language and words to expect, each saved on its own, and how
// the service answers with them. A reader without the right to change it sees them.

import { Button } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	InputRow,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { addressOf, languageOf, MAX_WORDS, wordsOf } from "./checked.ts";
import type { ServiceKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { ServiceLine } from "./service-status.tsx";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SERVICE_READ = ["address", "hasToken", "language", "words"] as const;

export function ServiceSettings({ held, readOnly }: ThingSettingsProps<typeof ServiceKind, typeof SERVICE_READ>) {
	const { t } = useMessages(messages);
	const { address, hasToken, language, words } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const token = hasToken ? t("tokenKept") : t("tokenNone");
	if (edit === undefined)
		return (
			<>
				<RowList>
					<ValueRow label={t("address")} value={address} />
					<ValueRow label={t("token")} value={token} />
					<ValueRow label={t("language")} value={language} />
					<ValueRow label={t("words")} value={words.join(", ")} />
				</RowList>
				<RowNote>
					<ServiceLine />
				</RowNote>
			</>
		);
	/** Saves with `call`; answers whether the server took it. */
	const save = async (call: (ctx: Context) => Promise<unknown>) => (await action.run(call)).kind === "done";
	return (
		<>
			<RowList>
				<Field
					check={(typed) => (typed === "" || addressOf(typed) !== undefined ? undefined : t("badAddress"))}
					label={t("address")}
					name="address"
					onSave={(typed) => save((ctx) => edit.setFields({ address: typed }, ctx))}
					pending={action.pending}
					placeholder="https://"
					value={address}
				/>
				<Field
					label={t("token")}
					name="token"
					onSave={(typed) => save((ctx) => edit.setToken({ token: typed }, ctx))}
					pending={action.pending}
					placeholder={token}
					secret
					value=""
				/>
				<Field
					check={(typed) => (languageOf(typed) === undefined ? t("badLanguage") : undefined)}
					label={t("language")}
					name="language"
					onSave={(typed) => save((ctx) => edit.setFields({ language: typed }, ctx))}
					pending={action.pending}
					value={language}
				/>
				<Field
					check={(typed) => (wordsOf(typed) === undefined ? t("badWords", MAX_WORDS) : undefined)}
					label={t("words")}
					name="words"
					onSave={(typed) => save((ctx) => edit.setFields({ words: wordsOf(typed) ?? [] }, ctx))}
					pending={action.pending}
					value={words.join(", ")}
				/>
			</RowList>
			<ErrorLine text={action.error} />
			<RowNote>{t("wordsHint")}</RowNote>
			<RowNote>
				<ServiceLine of={`${address} ${hasToken} ${action.pending}`} />
			</RowNote>
		</>
	);
}

/** A field saved by its button or Enter; what was typed stays until the server took it. */
function Field(props: {
	readonly name: string;
	readonly label: string;
	readonly value: string;
	readonly placeholder?: string;
	readonly secret?: boolean;
	readonly pending: boolean;
	/** Why `typed` can't be saved, if it can't. */
	readonly check?: (typed: string) => string | undefined;
	readonly onSave: (typed: string) => Promise<boolean>;
}) {
	const { t } = useMessages(messages);
	const [draft, setDraft] = useState<string>();
	const typed = draft?.trim();
	const changed = typed !== undefined && typed !== props.value;
	const problem = changed ? props.check?.(typed) : undefined;
	const store = async () => {
		if (!changed || problem !== undefined || props.pending) return;
		if (await props.onSave(typed)) setDraft((now) => (now === draft ? undefined : now));
	};
	return (
		<InputRow
			data={{ "data-dictation-field": props.name }}
			description={problem}
			end={
				changed ? (
					<Button
						data-dictation-save={props.name}
						disabled={problem !== undefined || props.pending}
						hierarchy="secondary"
						onClick={store}
					>
						{t("save")}
					</Button>
				) : undefined
			}
			label={props.label}
			onChange={setDraft}
			onSubmit={store}
			placeholder={props.placeholder}
			secret={props.secret}
			value={draft ?? props.value}
		/>
	);
}

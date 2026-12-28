// The settings thing's Settings part: quiet-warning delay and optional default command timeout, both edited in minutes
// (fractions allowed so any second value round-trips). Readers without Edit see the values only.

import { Button } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	InputRow,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useRef, useState } from "react";
import type { WatchdogKind } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./settings-page.module.css";

/** What the Settings part reads (`thingPage`'s `settings.read`). */
export const WATCHDOG_READ = ["quietAfter", "defaultTimeout"] as const;

const QUIET_AFTER_MIN = 10;
const QUIET_AFTER_MAX = 24 * 3600;
const DEFAULT_TIMEOUT_MIN = 1;
const DEFAULT_TIMEOUT_MAX = 7 * 24 * 3600;

/** The timeout (15 minutes) used when a person first turns the default timeout switch on. */
const INITIAL_TIMEOUT_SECONDS = 15 * 60;

/**
 * Formats `seconds` as minutes, keeping up to 4 decimal places so every integer second in the contract's range
 * round-trips losslessly through `parseMinutes`.
 */
export function formatMinutes(seconds: number): string {
	return String(Number((seconds / 60).toFixed(4)));
}

/** Parses a positive minutes string into rounded integer seconds within `[minSeconds, maxSeconds]`, or `undefined`. */
export function parseMinutes(raw: string, minSeconds: number, maxSeconds: number): number | undefined {
	const trimmed = raw.trim();
	if (!/^(\d+(\.\d+)?|\.\d+)$/.test(trimmed)) return undefined;
	const minutes = Number(trimmed);
	if (!Number.isFinite(minutes) || minutes <= 0) return undefined;
	const seconds = Math.round(minutes * 60);
	if (seconds < minSeconds || seconds > maxSeconds) return undefined;
	return seconds;
}

export function WatchdogSettings({ held, readOnly }: ThingSettingsProps<typeof WatchdogKind, typeof WATCHDOG_READ>) {
	const { t } = useMessages(messages);
	const { quietAfter, defaultTimeout } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const lastTimeout = useRef(defaultTimeout ?? INITIAL_TIMEOUT_SECONDS);
	if (defaultTimeout !== null) lastTimeout.current = defaultTimeout;

	if (edit === undefined) {
		return (
			<>
				<RowList data={{ "data-watchdog-settings": "" }}>
					<ValueRow
						data={{ "data-watchdog-value": "quietAfter" }}
						label={t("quietAfter")}
						value={t("minutesValue", formatMinutes(quietAfter))}
					/>
					<ValueRow
						data={{ "data-watchdog-value": "defaultTimeout" }}
						label={t("defaultTimeout")}
						value={defaultTimeout === null ? t("off") : t("minutesValue", formatMinutes(defaultTimeout))}
					/>
				</RowList>
				<RowNote>{t("defaultTimeoutNote")}</RowNote>
			</>
		);
	}

	/** Saves with `call`; answers whether the server accepted it. */
	const save = async (call: (ctx: Context) => Promise<unknown>) => (await action.run(call)).kind === "done";
	return (
		<>
			<RowList data={{ "data-watchdog-settings": "" }}>
				<MinutesField
					invalidText={t("badQuietAfter")}
					label={t("quietAfter")}
					maxSeconds={QUIET_AFTER_MAX}
					minSeconds={QUIET_AFTER_MIN}
					name="quietAfter"
					onSave={(seconds) => save((ctx) => edit.configure({ quietAfter: seconds }, ctx))}
					pending={action.pending}
					seconds={quietAfter}
				/>
				<SwitchRow
					checked={defaultTimeout !== null}
					data={{ "data-watchdog-switch": "defaultTimeout" }}
					disabled={action.pending}
					label={t("defaultTimeout")}
					onChange={(on) => {
						void save((ctx) => edit.configure({ defaultTimeout: on ? lastTimeout.current : null }, ctx));
					}}
				/>
				{defaultTimeout === null ? null : (
					<MinutesField
						invalidText={t("badDefaultTimeout")}
						label={t("defaultTimeoutMinutes")}
						maxSeconds={DEFAULT_TIMEOUT_MAX}
						minSeconds={DEFAULT_TIMEOUT_MIN}
						name="defaultTimeout"
						onSave={(seconds) => save((ctx) => edit.configure({ defaultTimeout: seconds }, ctx))}
						pending={action.pending}
						seconds={defaultTimeout}
					/>
				)}
			</RowList>
			<ErrorLine text={action.error} />
			<RowNote>{t("defaultTimeoutNote")}</RowNote>
		</>
	);
}

/** A minutes field saved by its Save button or Enter; typed text stays until the server accepts it. */
function MinutesField(props: {
	readonly name: string;
	readonly label: string;
	readonly seconds: number;
	readonly minSeconds: number;
	readonly maxSeconds: number;
	readonly invalidText: string;
	readonly pending: boolean;
	readonly onSave: (seconds: number) => Promise<boolean>;
}) {
	const { t } = useMessages(messages);
	const [draft, setDraft] = useState<string>();
	const formatted = formatMinutes(props.seconds);
	const raw = draft?.trim();
	const parsed = raw === undefined ? undefined : parseMinutes(raw, props.minSeconds, props.maxSeconds);
	const dirty = raw !== undefined && raw !== formatted;
	const problem = dirty && parsed === undefined ? props.invalidText : undefined;
	const changed = dirty && parsed !== props.seconds;
	const store = async () => {
		if (!changed || parsed === undefined || props.pending) return;
		if (await props.onSave(parsed)) setDraft((now) => (now === draft ? undefined : now));
	};
	return (
		<InputRow
			data={{ "data-watchdog-field": props.name }}
			description={problem}
			end={
				<>
					<span className={styles.unit}>{t("minutesUnit")}</span>
					{changed ? (
						<Button
							data-watchdog-save={props.name}
							disabled={problem !== undefined || props.pending}
							hierarchy="secondary"
							onClick={store}
						>
							{t("save")}
						</Button>
					) : null}
				</>
			}
			label={props.label}
			onChange={setDraft}
			onSubmit={store}
			value={draft ?? formatted}
		/>
	);
}

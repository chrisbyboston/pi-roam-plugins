// The named agent's page: what the sidebar item is, the role it holds and what deleting it takes away.

import { Text } from "@earendil-works/elanor-react";
import {
	RowHeading,
	RowList,
	RowNote,
	SheetFrame,
	TextRow,
	type ThingSettingsProps,
	useMessages,
	useSheet,
	useWatch,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { title } from "./choices.ts";
import { messages, type Selection, type SelectionKind } from "./contract.ts";
import { type Delegate, delegates } from "./delegates.ts";
import styles from "./picker.module.css";

const INSTRUCTIONS = "role-instructions";

export function RolePage({ held }: ThingSettingsProps<typeof SelectionKind>) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const selection = useWatch(held.can.read?.selection);
	if (!selection) return null;
	const { profile } = selection;
	return (
		<>
			<RowNote data={{ "data-role-page": profile.id }}>{t("about")}</RowNote>
			<RowList>
				<ValueRow label={t("role")} description={profile.description} value={title(profile.id)} />
				<ValueRow label={t("model")} description={`${profile.model} · ${profile.thinking}`} />
				{delegates.map((d) => (
					<ValueRow
						key={d.key}
						data={{ "data-role-worker": d.key }}
						label={d.label}
						value={worker(selection, d) ?? t("off")}
					/>
				))}
			</RowList>
			<RowHeading>{t("instructions")}</RowHeading>
			<RowList>
				<TextRow
					data={{ "data-role-instructions": "" }}
					empty=""
					onChoose={() => sheet.open(INSTRUCTIONS)}
					text={profile.instructions}
				/>
			</RowList>
			<RowNote>{t("copy")}</RowNote>
			{sheet.isOpen(INSTRUCTIONS) ? (
				<SheetFrame onClose={sheet.close} title={t("instructions")}>
					<Text className={styles.instructions}>{profile.instructions}</Text>
				</SheetFrame>
			) : null}
		</>
	);

	function worker(from: Selection, { key, pinKey }: Delegate) {
		if (!from[key]) return undefined;
		const pin = from[pinKey];
		return pin ? `${pin.model} · ${pin.thinking}` : t("machineDefault");
	}
}

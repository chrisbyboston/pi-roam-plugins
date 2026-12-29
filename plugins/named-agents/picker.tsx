import { Button, Dropdown, SearchableDropdown as Search } from "@earendil-works/elanor-react";
import { arr, checkValue, obj, str } from "@earendil-works/pi-roam/v1";
import type { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { useHeld, usePopup } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { type ModelPickerProps, shownChoice } from "@earendil-works/pi-roam/v1/web/providers";
import { memo, useMemo, useState } from "react";
import { filterOptions, type Option, options, type Shortlist, title } from "./choices.ts";
import type { Selection } from "./contract.ts";
import styles from "./picker.module.css";

// Optional Model Shortlist plugin: read its v1 preference, never change it or hide an agent's backing model.
const ShortlistSchema = arr(obj({ provider: str(), model: str() }));
const empty: Shortlist = [];
function useShortlist() {
	const held = useHeld(MyPreferences, { key: "chrisbyboston.model-shortlist.models" }, ["current"]);
	const setting = held.kind === "ready" ? held.held.data.current : undefined;
	return useMemo(
		() =>
			setting?.version === 1 && checkValue(ShortlistSchema, setting.value) === undefined
				? (setting.value as Shortlist)
				: empty,
		[setting],
	);
}
export type Pick = { choice: ModelChoice; agent: Selection; key: string };
export function Picker({
	picker,
	agents: catalog,
	pick,
	select,
}: {
	picker: ModelPickerProps;
	agents: readonly Selection[];
	pick: Pick | undefined;
	select: (value: Pick | undefined) => void;
}) {
	const { models, value, onChange } = picker;
	const shortlist = useShortlist();
	const [query, setQuery] = useState("");
	const popup = usePopup();
	const items = useMemo(() => options(models ?? [], catalog, shortlist, value), [models, catalog, shortlist, value]);
	const found = useMemo(() => filterOptions(items, query), [items, query]);
	const selected =
		items.find((o) =>
			pick ? o.key === pick.key : !o.agent && o.row.provider === value?.provider && o.model.model === value.model,
		) ?? null;
	const shown = value ? shownChoice(models, value) : null;
	const choose = (next: Option | null) => {
		if (!next || !onChange) return;
		const choice = {
			model: next.model.model,
			provider: next.row.provider,
			thinking: next.agent?.profile.thinking ?? value?.thinking ?? "medium",
		};
		select(next.agent ? { choice, agent: next.agent, key: next.key } : undefined);
		onChange(choice);
	};
	const row = (item: Option) => <OptionRow key={item.key} o={item} />;
	const agents = found.filter((o) => o.agent);
	const raw = found.filter((o) => !o.agent);
	return (
		<>
			<Search.Root
				items={items}
				filteredItems={found}
				value={selected}
				onValueChange={choose}
				itemToStringLabel={(o) => o.label}
				isItemEqualToValue={(a, b) => a.key === b.key}
				autoHighlight
				onInputValueChange={setQuery}
				open={popup.open}
				onOpenChange={(open, detail) => {
					if (open) setQuery("");
					popup.onOpenChange(open, detail);
				}}
			>
				<Search.Trigger
					variant="ghost"
					density="compact"
					className={styles.trigger}
					aria-label="Agent or model"
					data-agent-picker=""
					data-providers-model-trigger=""
				>
					<span className={styles.name}>
						{pick ? title(pick.agent.profile.id) : (selected?.label ?? shown?.name ?? "Choose agent or model")}
					</span>
					{pick || selected ? (
						<span className={styles.detail}>{pick ? "Agent" : `(${selected?.row.name})`}</span>
					) : null}
					<Search.Icon />
				</Search.Trigger>
				<Search.Portal>
					<Search.Positioner>
						<Search.Popup aria-label="Choose an agent or model" className={styles.panel}>
							<Search.InputGroup>
								<Search.Input
									aria-label="Search agents and models"
									placeholder="Search agents and models…"
									data-agent-search=""
								/>
							</Search.InputGroup>
							<Search.Empty>No matching agents or models</Search.Empty>
							<Search.List aria-label="Agents and models" className={styles.list}>
								{query.trim() ? (
									found.map(row)
								) : (
									<>
										{agents.length ? (
											<Search.Group>
												<Search.GroupLabel>Agents</Search.GroupLabel>
												{agents.map(row)}
											</Search.Group>
										) : null}
										{raw.length ? (
											<Search.Group>
												<Search.GroupLabel>Models</Search.GroupLabel>
												{raw.map(row)}
											</Search.Group>
										) : null}
									</>
								)}
							</Search.List>
							<div className={styles.manage}>
								<Button
									type="button"
									hierarchy="tertiary"
									density="compact"
									data-agent-manage=""
									onClick={() => {
										popup.onOpenChange(false);
										openModalRoute(MeModalRoute, meRoute.format({ kind: "section", name: "named-agents" }));
									}}
								>
									Manage agents…
								</Button>
							</div>
						</Search.Popup>
					</Search.Positioner>
				</Search.Portal>
			</Search.Root>
			{!pick && selected?.model.reasoning && value && shown ? (
				<Dropdown.Root
					value={shown.thinking}
					onValueChange={(next) => {
						if (next !== null) onChange?.({ ...value, thinking: next });
					}}
				>
					<Dropdown.Trigger
						variant="ghost"
						density="compact"
						aria-label="Thinking level"
						data-providers-thinking=""
					>
						<Dropdown.Value>{(level: ThinkingLevel) => level}</Dropdown.Value>
					</Dropdown.Trigger>
					<Dropdown.Portal>
						<Dropdown.Positioner>
							<Dropdown.Popup>
								<Dropdown.List>
									{selected.model.thinkingLevels.map((level) => (
										<Dropdown.Item key={level} value={level} data-providers-level={level}>
											<Dropdown.ItemText>{level}</Dropdown.ItemText>
											<Dropdown.ItemIndicator />
										</Dropdown.Item>
									))}
								</Dropdown.List>
							</Dropdown.Popup>
						</Dropdown.Positioner>
					</Dropdown.Portal>
				</Dropdown.Root>
			) : null}
		</>
	);
}

const OptionRow = memo(({ o }: { o: Option }) => (
	<Search.Item
		className={styles.option}
		title={o.agent ? o.agent.profile.description : o.hint}
		value={o}
		data-agent-id={o.agent?.profile.id}
		data-model-id={o.agent ? undefined : o.model.model}
	>
		<span className={styles.rowText}>
			<span className={styles.name}>{o.label}</span>
			<span className={styles.detail}>{o.hint}</span>
		</span>
		<Search.ItemIndicator />
	</Search.Item>
));

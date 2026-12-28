// "Models to pick from" in the person's settings: every model offered, by provider, each ticked onto the shortlist or
// off it, saved at once. The models are those of new chats in Global, and those of the place the page shows: a provider
// signed in at a project is listed while the settings are open over it or a thing in it.

import { Button } from "@earendil-works/elanor-react";
import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import {
	CheckRow,
	ErrorLine,
	RowHeading,
	RowList,
	RowNote,
	SearchField,
	useAction,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useMemo, useRef, useState } from "react";
import { Shortlist, type ShortlistedModel } from "./contract.ts";
import { messages } from "./messages.ts";
import { found, gone, listed, toggled } from "./shortlist.ts";

/** The section's name: its piece of the address. */
export const MODELS_SECTION = "models";

/** The shortlist as the person sees it, a tick shown before the server has it, and how they change it. */
function useShortlist() {
	const [stored, save] = usePreference(Shortlist);
	const [unsaved, setUnsaved] = useState<readonly ShortlistedModel[]>();
	const shown = unsaved ?? stored;
	// Two ticks in one moment: the second is made over the first, not over what this render showed.
	const latest = useRef(shown);
	latest.current = shown;
	const { overlap, error } = useAction();
	const change = (of: (now: readonly ShortlistedModel[]) => ShortlistedModel[]) => {
		const next = of(latest.current);
		latest.current = next;
		setUnsaved(next);
		// The newest change's answer settles what shows: what is stored then, also after a refusal.
		void overlap((ctx) => save(next, ctx)).then(() => setUnsaved((now) => (now === next ? undefined : now)));
	};
	return { shown, change, error };
}

const INFO = ["info"] as const;

/**
 * The models to choose from (see the file's head), by provider and name. Global's are asked for by its own id
 * (`PI_WORKSPACE` stands for it only where a workspace is read, and names no place whose models can be); someone let
 * into a chat or a project alone has none of Global's, and gets those of the place shown.
 */
function useOffered() {
	const route = useRoute();
	const here: WorkspaceId | undefined =
		route.kind === "target" || route.kind === "at" ? route.target.workspace : undefined;
	const root = useWorkspace(PI_WORKSPACE, INFO);
	const info = root.kind === "ready" ? root.held.data.info : undefined;
	const global = info?.present ? info.workspace : undefined;
	const pi = useSessionModels(global, "new");
	const there = useSessionModels(here, "new");
	const own = useSessionModels(here, "own");
	return useMemo(() => {
		// A list no one asked for (no such place here) loads for good: only those asked for are waited for.
		const asked = [...(here === undefined ? [] : [own, there]), ...(global === undefined ? [] : [pi])];
		if (root.kind === "loading" || asked.some((hold) => hold.kind === "loading")) return { kind: "loading" } as const;
		const ready = asked.flatMap((hold) => (hold.kind === "ready" ? [hold.rows] : []));
		if (ready.length === 0) return { kind: "unavailable" } as const;
		const rows = new Map(ready.flat().map((row): [string, ProviderRows] => [row.provider, row]));
		return {
			kind: "ready",
			rows: [...rows.values()]
				.filter((row) => row.models.length > 0)
				.map((row) => ({ ...row, models: row.models.toSorted((a, b) => a.name.localeCompare(b.name)) })),
		} as const;
	}, [root.kind, global, here, pi, there, own]);
}

export function ModelsSection() {
	const { t } = useMessages(messages);
	const offered = useOffered();
	const { shown, change, error } = useShortlist();
	const [query, setQuery] = useState("");
	if (offered.kind === "loading") return null;
	if (offered.kind === "unavailable") return <ErrorLine text={t("unavailable")} />;
	const { rows } = offered;
	if (rows.length === 0) return <RowNote>{t("noModels")}</RowNote>;
	const total = rows.reduce((sum, row) => sum + row.models.length, 0);
	const missing = gone(rows, shown);
	const count = shown.length - missing.length;
	const groups = rows
		.map((row) => ({
			...row,
			models: row.models.filter(({ name, model }) => found(query, name, model, row.name, row.providerName)),
		}))
		.filter((row) => row.models.length > 0);
	return (
		<div data-model-shortlist="" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
			<SearchField
				autoFocus={false}
				clearLabel={t("clearSearch")}
				data={{ "data-model-shortlist-search": "" }}
				onChange={setQuery}
				placeholder={t("search")}
				value={query}
			/>
			<RowNote
				data={{ "data-model-shortlist-note": "" }}
				end={
					shown.length === 0 ? undefined : (
						<Button data-model-shortlist-all="" hierarchy="tertiary" onClick={() => change(() => [])}>
							{t("showAll")}
						</Button>
					)
				}
			>
				{count === 0 ? t("allShown") : t("someShown", count, total)}
			</RowNote>
			<ErrorLine text={error} />
			{groups.length === 0 ? <RowNote>{t("noneFound")}</RowNote> : null}
			{groups.map((row) => (
				<section key={row.provider}>
					<RowHeading>{row.name}</RowHeading>
					<RowList>
						{row.models.map(({ model, name }) => {
							const named = { provider: row.provider, model };
							return (
								<CheckRow
									checked={listed(shown, named)}
									data={{ "data-model-shortlist-model": model }}
									key={model}
									label={name}
									onChange={(on) => change((now) => toggled(now, named, on))}
								/>
							);
						})}
					</RowList>
				</section>
			))}
			{missing.length === 0 || query !== "" ? null : (
				<section>
					<RowHeading>{t("notOffered")}</RowHeading>
					<RowList>
						{missing.map((named) => (
							<CheckRow
								checked
								data={{ "data-model-shortlist-gone": named.model }}
								key={`${named.provider}\n${named.model}`}
								label={named.model}
								onChange={() => change((now) => toggled(now, named, false))}
							/>
						))}
					</RowList>
				</section>
			)}
		</div>
	);
}

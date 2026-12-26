// The page's model pickers over the person's shortlist: the built-in picker, the menu's Change model… and its page of
// models, each given only the shortlisted models. The page's tokens hand a replacement no built-in to draw, so the
// built-ins are read from `Components` first and replaced only then: until then, and if one is ever missing, the
// built-in shows with every model. A built-in loaded anew (its plugin applied while the page is open) is taken up when
// the page reloads.

import { contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { Components, componentOf } from "@earendil-works/pi-roam/v1/web";
import type { ComponentEntry, ComponentToken } from "@earendil-works/pi-roam/v1/web/kit";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { ModelChoices, ModelCommands, ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import { type ComponentType, useMemo } from "react";
import { Shortlist } from "./contract.ts";
import { modelShortlistPlugin } from "./plugin.ts";
import { shortlisted } from "./shortlist.ts";

/** What the replaced components share: the models to list and the choice made. */
type Listing = { readonly models: readonly ProviderRows[] | undefined; readonly value: ModelChoice | null };

/** `models` as the person's shortlist leaves them for a picker showing `chosen`. */
function useShortlisted(
	models: readonly ProviderRows[] | undefined,
	chosen: ModelChoice | null,
): readonly ProviderRows[] | undefined {
	const [shortlist] = usePreference(Shortlist);
	return useMemo(
		() => (models === undefined ? undefined : shortlisted(models, shortlist, chosen)),
		[models, shortlist, chosen],
	);
}

/** `BuiltIn` listing only the shortlisted models. */
function shortlisting<Props extends Listing>(BuiltIn: ComponentType<Props>): ComponentType<Props> {
	return function Shortlisting(props: Props) {
		const models = useShortlisted(props.models, props.value);
		return <BuiltIn {...props} models={models} />;
	};
}

/** Puts the shortlist in front of the page's model pickers (see the file's head). */
export function shortlistPickers(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, modelShortlistPlugin.id("pickers"), (self) => {
		const components = self.registry(Components);
		const replaced = self.writable<readonly ComponentEntry[]>([]);
		self.contribute(Components, replaced);
		self.on(components, ({ value }) => {
			const done = new Set(replaced.value.map(({ token }) => token.name));
			const entries: ComponentEntry[] = [];
			const replace = <Props extends Listing>(token: ComponentToken<Props>) => {
				if (done.has(token.name)) return;
				// The entry was registered for this token's name with its props (`componentOf`).
				const builtIn = value.get(token.name)?.value.component as ComponentType<Props> | undefined;
				if (builtIn !== undefined) entries.push(componentOf(token, shortlisting(builtIn), { replaces: true }));
			};
			replace(ModelPicker);
			replace(ModelCommands);
			// Its `models` are never loading: what `useShortlisted` answers for rows is rows.
			replace(ModelChoices as ComponentToken<Listing>);
			if (entries.length > 0) replaced.set([...replaced.value, ...entries]);
		});
	});
}

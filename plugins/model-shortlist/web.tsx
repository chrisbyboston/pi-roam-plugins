// Web facet for Model Shortlist: the model pickers list the person's shortlist (`pickers.tsx`), which they keep in a
// section of their settings (`models-section.tsx`), also opened from the command menu.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { type Command, command, pageHold, SmartToyIcon, useCommand } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { messages } from "./messages.ts";
import { MODELS_SECTION, ModelsSection } from "./models-section.tsx";
import { shortlistPickers } from "./pickers.tsx";
import { modelShortlistPlugin } from "./plugin.ts";

/** Opens the section over the page shown. */
const ChooseModels: Command = {
	id: modelShortlistPlugin.id("choose"),
	title: messages.message("command"),
	searchTerms: [messages.message("shortlist")],
	icon: SmartToyIcon,
};

export default defineFacet((host, self) => {
	shortlistPickers(host);
	preferenceSection(self, {
		name: MODELS_SECTION,
		title: messages.message("section"),
		icon: SmartToyIcon,
		component: ModelsSection,
	});
	command(self, ChooseModels);
	pageHold(self, ChooseModelsHold);
	self.contribute(Translations, messages.translations);
});

/** Handles the command on every page. */
function ChooseModelsHold() {
	useCommand(ChooseModels, () =>
		openModalRoute(MeModalRoute, meRoute.format({ kind: "section", name: MODELS_SECTION })),
	);
	return null;
}

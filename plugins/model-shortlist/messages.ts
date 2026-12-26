// The texts people read.

import { modelShortlistPlugin } from "./plugin.ts";

export const messages = modelShortlistPlugin.messages({
	en: {
		section: "Models to pick from",
		command: "Choose models to pick from…",
		shortlist: "Shortlist models",
		allShown: "The model pickers list every model. Tick the ones you want, and they list only those.",
		someShown: (count: number, of: number) => `The model pickers list ${count} of ${of} models.`,
		showAll: "List all",
		search: "Search models",
		clearSearch: "Clear search",
		noneFound: "No models found.",
		noModels: "No model provider is signed in here.",
		unavailable: "The models can't be listed right now.",
		notOffered: "Not offered now",
	},
});

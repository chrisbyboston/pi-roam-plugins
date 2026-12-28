// The page: running commands under a session's composer, and the settings.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { commandsWeb } from "./commands-web.tsx";
import { messages } from "./messages.ts";
import { settingsWeb } from "./settings-web.tsx";

export default defineFacet((_host, self) => {
	commandsWeb(self);
	settingsWeb(self);
	self.contribute(Translations, messages.translations);
});

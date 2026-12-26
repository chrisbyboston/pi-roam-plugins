// Web facet for Voice Dictation: the microphone in every composer, and the speech service's settings.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { thingPage } from "@earendil-works/pi-roam/v1/web";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { ServiceKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { MicButton } from "./mic-button.tsx";
import { MicIcon } from "./mic-icon.tsx";
import { dictationPlugin } from "./plugin.ts";
import { SERVICE_READ, ServiceSettings } from "./service-settings.tsx";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "controls", part: dictationPlugin.id("mic"), component: MicButton });
	thingPage(self, ServiceKind, {
		title: messages.message("kindTitle"),
		icon: MicIcon,
		views: [],
		configuration: true,
		settings: { component: ServiceSettings, read: SERVICE_READ },
	});
	self.contribute(Translations, messages.translations);
});

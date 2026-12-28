// Web facet for Slack MCP: an account's settings.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { thingPage } from "@earendil-works/pi-roam/v1/web";
import { ACCOUNT_READ, AccountSettings } from "./account-settings.tsx";
import { AccountKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { SlackIcon } from "./slack-icon.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, AccountKind, {
		title: messages.message("kindTitle"),
		icon: SlackIcon,
		views: [],
		configuration: true,
		face: { manage: ["delete"] },
		settings: { component: AccountSettings, read: ACCOUNT_READ },
	});
	self.contribute(Translations, messages.translations);
});

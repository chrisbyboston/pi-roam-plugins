// Web facet for GitHub MCP: the account's settings.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { thingPage } from "@earendil-works/pi-roam/v1/web";
import { ACCOUNT_READ, AccountSettings } from "./account-settings.tsx";
import { AccountKind } from "./contract.ts";
import { GitHubIcon } from "./github-icon.tsx";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, AccountKind, {
		title: messages.message("kindTitle"),
		icon: GitHubIcon,
		views: [],
		configuration: true,
		settings: { component: AccountSettings, read: ACCOUNT_READ },
	});
	self.contribute(Translations, messages.translations);
});

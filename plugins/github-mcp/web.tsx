// Web facet for GitHub MCP: an account's settings.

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
		// Added where it applies, as its MCP server is: another project gets an account of its own.
		face: { manage: ["delete"] },
		settings: { component: AccountSettings, read: ACCOUNT_READ },
	});
	self.contribute(Translations, messages.translations);
});

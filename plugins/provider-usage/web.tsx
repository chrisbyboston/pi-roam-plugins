// Web facet for Provider Usage:
// - Shows each chat's own usage in the footer of its composer (`composerPart`).
// - Registers the Provider Usage modal route (`?modal=chrisbyboston.provider-usage.usage`).
// - Adds a "Provider usage…" command to the command menu (⌘K).

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { type Command, command, MonitoringIcon, pageHold, useCommand } from "@earendil-works/pi-roam/v1/web";
import { modalRouteView, openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { USAGE_MODAL_ROUTE } from "./contract.ts";
import { messages } from "./messages.ts";
import { providerUsagePlugin } from "./plugin.ts";
import { ComposerUsage } from "./usage-chip.tsx";
import { UsageModalRoute } from "./usage-modal.tsx";
import { usageRoute } from "./usage-route.ts";

const OpenProviderUsage: Command = {
	id: providerUsagePlugin.id("open"),
	title: messages.message("command"),
	searchTerms: [messages.message("searchQuota"), messages.message("searchLimits"), messages.message("searchResets")],
	icon: MonitoringIcon,
};

export default defineFacet((_host, self) => {
	modalRouteView(self, { id: USAGE_MODAL_ROUTE, component: UsageModalRoute, route: usageRoute });
	command(self, OpenProviderUsage);
	pageHold(self, ProviderUsageHold);
	composerPart(self, { slot: "footer", part: providerUsagePlugin.id("chip"), component: ComposerUsage });
	self.contribute(Translations, messages.translations);
});

/** Handles the command on every page. */
function ProviderUsageHold() {
	useCommand(OpenProviderUsage, () => openModalRoute(USAGE_MODAL_ROUTE));
	return null;
}

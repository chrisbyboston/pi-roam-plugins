// Web facet for Provider Usage:
// - Mounts a compact status chip in the title bar (`pageHold` + `TitleBarItem`).
// - Registers the Provider Usage modal route (`?modal=chrisbyboston.provider-usage.usage`).
// - Adds a "Provider usage…" command to the command menu (⌘K).

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	Components,
	command,
	componentOf,
	MonitoringIcon,
	pageHold,
	useCommand,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarView, type TitleBarViewProps } from "@earendil-works/pi-roam/v1/web/chrome";
import { modalRouteView, openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { USAGE_MODAL_ROUTE, USAGE_TITLE_BAR_ITEM } from "./contract.ts";
import { messages } from "./messages.ts";
import { providerUsagePlugin } from "./plugin.ts";
import { UsageChip } from "./usage-chip.tsx";
import { UsageModalRoute } from "./usage-modal.tsx";

const OpenProviderUsage: Command = {
	id: providerUsagePlugin.id("open"),
	title: messages.message("command"),
	searchTerms: [messages.message("searchQuota"), messages.message("searchLimits"), messages.message("searchResets")],
	icon: MonitoringIcon,
};

export default defineFacet((_host, self) => {
	modalRouteView(self, { id: USAGE_MODAL_ROUTE, component: UsageModalRoute });
	command(self, OpenProviderUsage);
	pageHold(self, ProviderUsageHold);
	self.contribute(Components, [componentOf(TitleBarView, UsageBar, { replaces: true })]);
	self.contribute(Translations, messages.translations);
});

/** Pin usage after the connection status, before the account. The shared phone menu has its own
 * position, so keep it intact and let the built-in bar measure usage with the other statuses. */
function UsageBar(model: TitleBarViewProps) {
	const { BuiltIn, items, connection } = model;
	const usage = items.find((item) => item.id === USAGE_TITLE_BAR_ITEM);
	if (!usage) return <BuiltIn {...model} />;
	return (
		<BuiltIn
			{...model}
			items={items.filter((item) => item !== usage)}
			connection={
				<>
					{connection}
					{usage.node}
				</>
			}
		/>
	);
}

/** Runs for the page's life: handles the ⌘K command and renders the title bar chip. */
function ProviderUsageHold() {
	useCommand(OpenProviderUsage, () => openModalRoute(USAGE_MODAL_ROUTE));
	return <UsageChip />;
}

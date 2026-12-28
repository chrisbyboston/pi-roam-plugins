// The settings thing's web registration: its title, icon and Settings part.

import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { MonitoringIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { WatchdogKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { WATCHDOG_READ, WatchdogSettings } from "./settings-page.tsx";

export function settingsWeb(self: FacetSelf): void {
	thingPage(self, WatchdogKind, {
		title: messages.message("kindTitle"),
		icon: MonitoringIcon,
		views: [],
		configuration: true,
		settings: { component: WatchdogSettings, read: WATCHDOG_READ },
		hiddenLine: messages.message("hiddenLine"),
	});
}

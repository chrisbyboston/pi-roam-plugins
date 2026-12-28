// Registers the running commands composer part in the composer's `below` slot.

import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { RunningCommands } from "./command-notice.tsx";
import { watchdogPlugin } from "./plugin.ts";

export function commandsWeb(self: FacetSelf): void {
	composerPart(self, { slot: "below", part: watchdogPlugin.id("running-commands"), component: RunningCommands });
}

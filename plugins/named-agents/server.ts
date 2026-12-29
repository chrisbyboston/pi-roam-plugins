import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { Library, Selection, SelectionKind, upgradeSelection } from "./contract.ts";
import { opie } from "./opie.generated.ts";
import { named } from "./plugin.ts";

const snapshot = named.thingValue(SelectionKind, "snapshot", {
	version: 4,
	migrate: upgradeSelection,
	schema: Selection,
	empty: { profile: opie, antigravity: false },
});
export default defineFacet((host, self) => {
	self.contribute(Preferences, [Library]);
	thingServer(host, SelectionKind, {
		values: [snapshot],
		accepts: {
			3: { state: { selection: ({ musePin: _, ...previous }) => previous } },
			2: {
				state: {
					selection: ({ profile, antigravity, muse }) => ({
						profile,
						antigravity,
						...(muse === undefined ? {} : { muse }),
					}),
				},
			},
			1: { state: { selection: ({ profile, antigravity }) => ({ profile, antigravity }) } },
		},
		making: async ({ thing, input }, ctx) => {
			await snapshot.start(thing, input, ctx);
		},
		implement: ({ thing, self }) => ({ selection: () => snapshot.at(self, thing).value }),
	});
});

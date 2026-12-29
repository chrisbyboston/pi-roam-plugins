import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { Selection, SelectionKind } from "./contract.ts";
import { opie } from "./opie.generated.ts";
import { named } from "./plugin.ts";

const snapshot = named.thingValue(SelectionKind, "snapshot", {
	version: 1,
	schema: Selection,
	empty: { profile: opie, antigravity: false },
});
export default defineFacet((host) => {
	thingServer(host, SelectionKind, {
		values: [snapshot],
		making: async ({ thing, input }, ctx) => {
			await snapshot.start(thing, input, ctx);
		},
		implement: ({ thing, self }) => ({ selection: () => snapshot.at(self, thing).value }),
	});
});

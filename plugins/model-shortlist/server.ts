// Server facet for Model Shortlist: declares the preference, so the server stores it per person.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { Shortlist } from "./contract.ts";

export default defineFacet((_host, self) => {
	self.contribute(Preferences, [Shortlist]);
});

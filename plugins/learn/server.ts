// The Learn plugin's server facet: serves the dedicated `LearnLibrary` container workspace
// (opening automatically in Learn) and the `TutorKind` marker thing.

import { constant, defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer, workspaceServer } from "@earendil-works/pi-roam/v1/server";
import { LearnApp, LearnLibrary, TutorKind } from "./contract.ts";

export default defineFacet((host, _self) => {
	workspaceServer(host, LearnLibrary, {
		making: async () => ({ opensWith: { kind: "app", app: LearnApp } }),
	});
	thingServer(host, TutorKind, {
		implement: () => ({
			enabled: () => constant(true),
		}),
	});
});

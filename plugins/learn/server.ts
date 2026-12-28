// The Learn plugin's server facet: serves the dedicated `LearnLibrary` container workspace
// (opening automatically in Learn), the `TutorKind` marker thing, and the lessons about an answer (`lesson-server.ts`).

import { constant, defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer, workspaceServer } from "@earendil-works/pi-roam/v1/server";
import { LearnApp, LearnLibrary, TutorKind } from "./contract.ts";
import { serveLessons } from "./lesson-server.ts";
import { serveLessonStore } from "./store.ts";

export default defineFacet((host, _self) => {
	serveLessonStore(host);
	serveLessons(host);
	workspaceServer(host, LearnLibrary, {
		making: async () => ({ opensWith: { kind: "app", app: LearnApp } }),
	});
	thingServer(host, TutorKind, {
		implement: () => ({
			enabled: () => constant(true),
		}),
	});
});

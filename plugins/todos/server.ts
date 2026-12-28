// The Todos plugin's server facet: a new Todos place opens in the Todos app and comes with its instructions.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import { workspaceServer } from "@earendil-works/pi-roam/v1/server";
import { TodosApp, TodosPlace } from "./contract.ts";
import { START_INSTRUCTIONS } from "./instructions.ts";

export default defineFacet((host) => {
	workspaceServer(host, TodosPlace, {
		making: async () => ({
			opensWith: { kind: "app", app: TodosApp },
			things: [
				{ kind: InstructionsKind, name: "How to handle todos", input: { text: START_INSTRUCTIONS }, fixed: false },
			],
		}),
	});
});

// The worker: the running commands of its session's conversations, and the default timeout the settings give them.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveCommands } from "./commands-worker.ts";
import { DEFAULT_QUIET_AFTER } from "./contract.ts";
import { QuietAfterHere } from "./contract.worker.ts";
import { serveSettingsPart } from "./settings-worker.ts";

export default defineFacet((host) => {
	host.serve(QuietAfterHere, { compose: (table) => [...table][0]?.value ?? DEFAULT_QUIET_AFTER });
	serveCommands(host);
	serveSettingsPart(host);
});

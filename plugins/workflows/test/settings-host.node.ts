// Node side of settings.browser.test.tsx: writes the host file of the case's own test server.

import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import { writeHostProfiles } from "./e2e-support.ts";

export async function writeCaseProfiles(repositories: Record<string, unknown>): Promise<void> {
	await writeHostProfiles(caseServer(), repositories);
}

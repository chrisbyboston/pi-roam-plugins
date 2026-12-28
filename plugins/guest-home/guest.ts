// Who a guest is: someone with a role in places below Global and none in Global itself.

import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { useWorkspace } from "@earendil-works/pi-roam/v1/web";

const INFO = ["info"] as const;

/** Whether the reader is a guest: `false` also until it is known. */
export function useGuest(): boolean {
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	return pi.kind === "ready" && !pi.held.data.info.present;
}

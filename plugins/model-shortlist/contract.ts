// The person's shortlist: a preference, so it is theirs alone and follows them to every browser they sign in on.

import { arr, obj, type Static, str } from "@earendil-works/pi-roam/v1";
import { modelShortlistPlugin } from "./plugin.ts";

/** A model on the shortlist: its model provider (the thing's id) and its id there. */
export const ShortlistedModel = obj({ provider: str({ min: 1, max: 200 }), model: str({ min: 1, max: 300 }) });
export type ShortlistedModel = Static<typeof ShortlistedModel>;

/** The models the pickers list; none: all of them. */
export const Shortlist = modelShortlistPlugin.preference("models", {
	version: 1,
	schema: arr(ShortlistedModel, { max: 1000 }),
	default: [],
});

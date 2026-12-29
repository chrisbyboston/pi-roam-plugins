import { admin, arr, bool, obj, type Static, str, viewer } from "@earendil-works/pi-roam/v1";
import { ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { named } from "./plugin.ts";

export const messages = named.messages({
	en: { section: "Named agents", title: "Named agent", read: "Read agent selection" },
	de: { section: "Benannte Agenten", title: "Benannter Agent", read: "Agentenauswahl lesen" },
});
export const Profile = obj({
	id: str({ min: 1, max: 80, pattern: "^[a-z0-9_-]+$" }),
	description: str({ min: 1, max: 1000 }),
	instructions: str({ min: 1, max: 80000 }),
	model: str({ min: 1, max: 200 }),
	provider: str({ min: 1, max: 200 }),
	thinking: ThinkingLevel,
	revision: str({ min: 1, max: 128 }),
});
export type Profile = Static<typeof Profile>;
export const Selection = obj({ profile: Profile, antigravity: bool() });
export const SelectionKind = named.thing("selection", {
	version: 1,
	make: { atLeast: admin, for: "people" },
	input: Selection,
	state: { selection: Selection },
	ticks: { read: { label: messages.message("read"), gives: ["selection"], atLeast: viewer } },
});

export type Selection = Static<typeof Selection>;
export const Library = named.preference("library", {
	version: 1,
	schema: obj({ opieAgy: bool(), roles: arr(Selection, { max: 100 }) }),
	default: { opieAgy: true, roles: [] },
});

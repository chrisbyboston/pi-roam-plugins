import { admin, arr, bool, checkValue, obj, opt, type Static, str, viewer } from "@earendil-works/pi-roam/v1";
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
export const SelectionV1 = obj({ profile: Profile, antigravity: bool() });
export const SelectionV1Kind = named.thing("selection", {
	version: 1,
	make: { atLeast: admin, for: "people" },
	input: SelectionV1,
	state: { selection: SelectionV1 },
	ticks: { read: { label: messages.message("read"), gives: ["selection"], atLeast: viewer } },
});

// V1 chats and pending makes never gain a new worker on upgrade.
export const Selection = obj({ profile: Profile, antigravity: bool(), muse: opt(bool()) });
export type Selection = Static<typeof Selection>;
export const SelectionKind = SelectionV1Kind.evolve((e) => e.state("selection", Selection), { input: Selection });
export function upgradeSelection(old: unknown): Selection {
	if (checkValue(SelectionV1, old) !== undefined) throw new Error("Invalid named agent selection");
	return { ...(old as Static<typeof SelectionV1>), muse: false };
}
export const LibraryV1 = obj({ opieAgy: bool(), roles: arr(SelectionV1, { max: 100 }) });
const Preferences = obj({ opieAgy: bool(), opieMuse: bool(), roles: arr(Selection, { max: 100 }) });
export const Library = named.preference("library", {
	version: 2,
	schema: Preferences,
	default: { opieAgy: true, opieMuse: false, roles: [] },
	migrate(old): Static<typeof Preferences> {
		if (checkValue(LibraryV1, old) !== undefined) throw new Error("Invalid named agent preferences");
		const saved = old as Static<typeof LibraryV1>;
		return { opieAgy: saved.opieAgy, opieMuse: false, roles: saved.roles.map(upgradeSelection) };
	},
});
export function rolesFor(library: Static<typeof Preferences>, builtin: Profile): Selection[] {
	return [{ profile: builtin, antigravity: library.opieAgy, muse: library.opieMuse }, ...library.roles];
}

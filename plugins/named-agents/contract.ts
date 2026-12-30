import { admin, arr, bool, checkValue, obj, opt, type Static, str, viewer } from "@earendil-works/pi-roam/v1";
import { ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { named } from "./plugin.ts";

export const messages = named.messages({
	en: {
		section: "Named agents",
		title: "Named agent",
		read: "Read agent selection",
		thingName: (role: string) => `${role} · Agent role`,
		about: "This session’s agent role. Deleting it keeps the chat but drops these instructions and any worker tools.",
		role: "Role",
		model: "Model preset",
		off: "Off",
		machineDefault: "On · machine default",
		instructions: "Instructions",
		copy: "A copy saved when the role was added. Later changes to your named agents don’t affect it.",
	},
	de: {
		section: "Benannte Agenten",
		title: "Benannter Agent",
		read: "Agentenauswahl lesen",
		thingName: (role: string) => `${role} · Agentenrolle`,
		about: "Die Agentenrolle dieser Sitzung. Beim Löschen bleibt der Chat erhalten, aber diese Anweisungen und die Worker-Tools entfallen.",
		role: "Rolle",
		model: "Modellvorgabe",
		off: "Aus",
		machineDefault: "An · Standard der Maschine",
		instructions: "Anweisungen",
		copy: "Eine Kopie vom Zeitpunkt des Hinzufügens. Spätere Änderungen an deinen benannten Agenten wirken sich nicht aus.",
	},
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

// Old chats keep the machine default. A pin always includes both settings.
export const SelectionV2 = obj({ profile: Profile, antigravity: bool(), muse: opt(bool()) });
export const SelectionV2Kind = SelectionV1Kind.evolve((e) => e.state("selection", SelectionV2), { input: SelectionV2 });
const AgyPin = obj({
	model: str({ min: 1, max: 128, pattern: "^[a-z0-9_-]+$" }),
	thinking: str({ min: 1, max: 16, pattern: "^[a-z]+$" }),
});
const MusePin = obj({
	model: str({ min: 1, max: 128, pattern: "^muse-[a-z0-9.-]+$" }),
	thinking: str({ min: 1, max: 16, pattern: "^[a-z]+$" }),
});
export type AgyPin = Static<typeof AgyPin>;
export type WorkerPin = AgyPin | Static<typeof MusePin>;
export const SelectionV3 = obj({ profile: Profile, antigravity: bool(), muse: opt(bool()), agyPin: opt(AgyPin) });
export const SelectionV3Kind = SelectionV2Kind.evolve((e) => e.state("selection", SelectionV3), { input: SelectionV3 });
export const Selection = obj({
	profile: Profile,
	antigravity: bool(),
	muse: opt(bool()),
	agyPin: opt(AgyPin),
	musePin: opt(MusePin),
});
export type Selection = Static<typeof Selection>;
export const SelectionKind = SelectionV3Kind.evolve((e) => e.state("selection", Selection), { input: Selection });
export function upgradeSelection(old: unknown, from: number): Selection {
	if (from === 3 && checkValue(SelectionV3, old) === undefined) return old as Static<typeof SelectionV3>;
	if (from === 2 && checkValue(SelectionV2, old) === undefined) return old as Static<typeof SelectionV2>;
	if (from !== 1 || checkValue(SelectionV1, old) !== undefined) throw new Error("Invalid named agent selection");
	return { ...(old as Static<typeof SelectionV1>), muse: false };
}
export const LibraryV1 = obj({ opieAgy: bool(), roles: arr(SelectionV1, { max: 100 }) });
export const LibraryV2 = obj({ opieAgy: bool(), opieMuse: bool(), roles: arr(SelectionV2, { max: 100 }) });
export const LibraryV3 = obj({
	opieAgy: bool(),
	opieMuse: bool(),
	opiePin: opt(AgyPin),
	roles: arr(SelectionV3, { max: 100 }),
});
const Preferences = obj({
	opieAgy: bool(),
	opieMuse: bool(),
	opiePin: opt(AgyPin),
	opieMusePin: opt(MusePin),
	roles: arr(Selection, { max: 100 }),
});
export const Library = named.preference("library", {
	version: 4,
	schema: Preferences,
	default: { opieAgy: true, opieMuse: false, roles: [] },
	migrate(old, from): Static<typeof Preferences> {
		if (from === 3 && checkValue(LibraryV3, old) === undefined) return old as Static<typeof LibraryV3>;
		if (from === 2 && checkValue(LibraryV2, old) === undefined) return old as Static<typeof LibraryV2>;
		if (from !== 1 || checkValue(LibraryV1, old) !== undefined) throw new Error("Invalid named agent preferences");
		const saved = old as Static<typeof LibraryV1>;
		return { opieAgy: saved.opieAgy, opieMuse: false, roles: saved.roles.map((r) => upgradeSelection(r, 1)) };
	},
});
export function rolesFor(library: Static<typeof Preferences>, builtin: Profile): Selection[] {
	return [
		{
			profile: builtin,
			antigravity: library.opieAgy,
			muse: library.opieMuse,
			...(library.opieMusePin ? { musePin: library.opieMusePin } : {}),
			...(library.opiePin ? { agyPin: library.opiePin } : {}),
		},
		...library.roles,
	];
}

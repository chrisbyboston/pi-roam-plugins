// Learn plugin contract: the Learn app view, its dedicated `LearnLibrary` container workspace,
// and the Visual tutor marker kind.

import { bool, editor, obj, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { learnPlugin } from "./plugin.ts";

/** The Learn app (`chrisbyboston.learn.app`), a single-column visual learning studio. */
export const LearnApp = learnPlugin.app("app");

/**
 * The dedicated container workspace (`chrisbyboston.learn.library`) holding all Learn chats
 * under `Root → Learn`, keeping Learn structurally separate from Coding sessions.
 * Opens automatically in the Learn app.
 */
export const LearnLibrary = learnPlugin.workspace("library", {
	leaf: false,
	make: { atLeast: editor, for: "people" },
	input: obj({}),
});

/**
 * Marks a session as a visual-first Learn tutor chat (`chrisbyboston.learn.tutor`).
 * Attached directly to sessions started in Learn before their first message runs,
 * so tutor mode activates on turn 1 without affecting ordinary Coding chats.
 */
export const TutorKind = learnPlugin.thing("tutor", {
	version: 1,
	make: { atLeast: editor },
	state: { enabled: bool() },
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["enabled"], atLeast: viewer },
	},
	input: obj({}),
});

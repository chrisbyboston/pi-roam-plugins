// Learn plugin contract: the Learn app view, its dedicated `LearnLibrary` container workspace,
// the Visual tutor marker kind, and what the Learn button under an answer calls:
// - `LessonService` runs on the server (people-only): gives the lesson about an answer, made on the first press.
// - `LessonWorker` runs on each session's worker (server-only): reads the chat a lesson is about, and gives the lesson
//   that chat to start from.

import {
	bool,
	editor,
	int,
	method,
	obj,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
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

/** The longest a chat gets in a lesson: about 25,000 tokens, sent again with every question asked in it. */
export const MAX_CHAT_LENGTH = 100_000;

/** An answer, and what its chat said before it, as text: together at most `MAX_CHAT_LENGTH`. */
export const AnswerInChat = obj({ earlier: str(), answer: str() });
export type AnswerInChat = Static<typeof AnswerInChat>;

export const LessonWorker = learnPlugin.remote("lesson-worker", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		/** The answer at `timestamp` of `conversation` (left out: the main one), and the chat before it. */
		readUpTo: method(obj({ conversation: opt(ConversationKey), timestamp: int({ min: 0 }) }), AnswerInChat),
		/** Starts this session's main conversation from `context`. */
		startFrom: method(obj({ context: str({ min: 1 }) })),
	},
});

export const LessonService = learnPlugin.remote("lesson-service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		/** The caller's lesson about the answer: the one they have, else a new one, already at work. */
		teach: method(
			obj({ session: SessionId, conversation: opt(ConversationKey), timestamp: int({ min: 0 }) }),
			obj({ lesson: SessionId }),
		),
	},
});

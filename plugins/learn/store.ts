// Which lesson is about which answer, per person, so Learn pressed again under an answer opens the lesson it has. It
// checks no caller: `LessonService` does.

import {
	type FacetHost,
	method,
	nul,
	obj,
	PersonId,
	type PiRoamPrincipal,
	SessionId,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { learnPlugin } from "./plugin.ts";

/** `answer`: its conversation and time (`answerKey`). */
const About = { person: PersonId, session: SessionId, answer: str() };

const Lessons = learnPlugin.table("answer-lessons", {
	version: 1,
	columns: { ...About, lesson: SessionId },
	key: ["person", "session", "answer"],
});

export const LessonStore = learnPlugin.local("lesson-store", {
	version: 1,
	params: {},
	members: {
		lessonOf: method(obj(About), union([SessionId, nul()])),
		keep: method(obj({ ...About, lesson: SessionId })),
	},
});

export function serveLessonStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(LessonStore, (_params, self) => {
		const lessons = self.table(Lessons);
		return {
			lessonOf: (about, ctx) => self.tx(async (tx) => (await tx.get(lessons, about))?.lesson ?? null, ctx),
			keep: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(lessons, row);
					return null;
				}, ctx),
		};
	});
}

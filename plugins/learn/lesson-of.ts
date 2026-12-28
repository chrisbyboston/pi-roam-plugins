// The lesson about an answer (`teach`): the one its reader has, else a new one. Pure, so its order and its cleanup are
// tested without a server.

export type LessonSteps<L, C> = {
	/** The lesson kept for this answer, if it is still there. */
	readonly kept: () => Promise<L | undefined>;
	/** The chat up to the answer. Read before anything is made, so an answer not found leaves nothing behind. */
	readonly chat: () => Promise<C>;
	readonly make: () => Promise<L>;
	/** Sets the lesson to work on `chat`. */
	readonly start: (lesson: L, chat: C) => Promise<void>;
	readonly keep: (lesson: L) => Promise<void>;
	readonly remove: (lesson: L) => Promise<void>;
	readonly report: (what: string, error: unknown) => void;
};

/** A lesson that failed to start is removed, and the next press makes another. */
export async function lessonOf<L, C>(steps: LessonSteps<L, C>): Promise<L> {
	const kept = await steps.kept();
	if (kept !== undefined) return kept;
	const chat = await steps.chat();
	const lesson = await steps.make();
	try {
		await steps.start(lesson, chat);
		await steps.keep(lesson);
	} catch (error) {
		await steps.remove(lesson).catch((failed: unknown) => steps.report("an empty lesson was left behind", failed));
		throw error;
	}
	return lesson;
}

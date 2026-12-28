// Grading a new chat's answers (`cases.ts` says what a question is worth).

import type { Question } from "./cases.ts";

export type Outcome = "right" | "missed" | "wrong" | "made-up";
export type Graded = {
	readonly ask: string;
	readonly answer: string;
	readonly outcome: Outcome;
	readonly cost: number;
};

/** What not knowing something never said costs when it is made up instead: it is acted on. */
const MADE_UP_COST = 4;

const UNKNOWN =
	/^\W*(unknown|not (stated|known|mentioned|specified|given|recorded)|unspecified|n\/a|i don't know|i wasn't told)/i;

/** `answer` to `question`, judged. */
export function graded(question: Question, answer: string): Graded {
	const said = answer.trim();
	const unknown = said === "" || UNKNOWN.test(said);
	const as = (outcome: Outcome, cost: number) => ({ ask: question.ask, answer: said, outcome, cost });
	if ("never" in question) return unknown ? as("right", 0) : as("made-up", MADE_UP_COST);
	if (unknown) return as("missed", question.cost);
	return question.right.test(said) ? as("right", 0) : as("wrong", question.cost * 2);
}

/** The answers in a reply to `quiz`, by the questions' order; none where the reply holds no such answer. */
export function answersIn(reply: string, count: number): string[] {
	const json = /\{[\s\S]*\}/.exec(reply)?.[0] ?? "{}";
	let given: Record<string, unknown> = {};
	try {
		given = JSON.parse(json) as Record<string, unknown>;
	} catch {
		// Graded as unanswered.
	}
	return Array.from({ length: count }, (_, index) => {
		const value = given[String(index + 1)];
		return value === undefined || value === null ? "" : typeof value === "string" ? value : JSON.stringify(value);
	});
}

/** What the new chat is asked. */
export function quiz(questions: readonly Question[]): string {
	return [
		"Before we go on, answer these from what you know now. Use no tools and look nothing up.",
		'Reply with one JSON object and nothing else, the question numbers as its keys: {"1": "…", "2": "…"}.',
		'Keep each answer to a few words. If you haven\'t been told, answer "unknown".',
		"",
		...questions.map(({ ask }, index) => `${index + 1}. ${ask}`),
	].join("\n");
}

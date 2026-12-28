// The lesson about an answer: found again, made once however often Learn is pressed, and never left half made.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type LessonSteps, lessonOf } from "../lesson-of.ts";
import { oneAtATime } from "../one-at-a-time.ts";

/** Lessons as the server keeps them, each step taking a turn of the event loop. */
function server(fails: Partial<Record<"chat" | "start" | "keep" | "remove", true>> = {}) {
	const state = {
		lessons: [] as string[],
		started: [] as string[],
		kept: undefined as string | undefined,
		reports: [] as string[],
	};
	const step = async (name: keyof typeof fails) => {
		await new Promise((resolve) => setImmediate(resolve));
		if (fails[name]) throw new Error(`${name} failed`);
	};
	const steps: LessonSteps<string, string> = {
		kept: async () => {
			await new Promise((resolve) => setImmediate(resolve));
			return state.kept !== undefined && state.lessons.includes(state.kept) ? state.kept : undefined;
		},
		chat: async () => {
			await step("chat");
			return "the chat";
		},
		make: async () => {
			const lesson = `lesson ${state.lessons.length + 1}`;
			state.lessons.push(lesson);
			return lesson;
		},
		start: async (lesson, chat) => {
			await step("start");
			state.started.push(`${lesson}: ${chat}`);
		},
		keep: async (lesson) => {
			await step("keep");
			state.kept = lesson;
		},
		remove: async (lesson) => {
			await step("remove");
			state.lessons.splice(state.lessons.indexOf(lesson), 1);
		},
		report: (what) => void state.reports.push(what),
	};
	return { state, steps };
}

test("Learn pressed twice at once, and again later, gives the one lesson", async () => {
	const { state, steps } = server();
	const inTurn = oneAtATime();
	const press = () => inTurn("answer", () => lessonOf(steps));
	assert.deepEqual(await Promise.all([press(), press()]), ["lesson 1", "lesson 1"]);
	assert.equal(await press(), "lesson 1");
	assert.deepEqual(state.started, ["lesson 1: the chat"]);
});

test("a deleted lesson is made anew", async () => {
	const { state, steps } = server();
	await lessonOf(steps);
	state.lessons.length = 0;
	state.started.length = 0;
	assert.equal(await lessonOf(steps), "lesson 1");
	assert.deepEqual(state.started, ["lesson 1: the chat"]);
});

test("an answer that isn't found makes nothing", async () => {
	const { state, steps } = server({ chat: true });
	await assert.rejects(lessonOf(steps), /chat failed/);
	assert.deepEqual(state.lessons, []);
});

for (const fails of ["start", "keep"] as const)
	test(`a lesson whose ${fails} fails is removed, with that error`, async () => {
		const { state, steps } = server({ [fails]: true });
		await assert.rejects(lessonOf(steps), new RegExp(`${fails} failed`));
		assert.deepEqual([state.lessons, state.kept, state.reports], [[], undefined, []]);
	});

test("a lesson that can't be removed either is reported, with the first error", async () => {
	const { state, steps } = server({ start: true, remove: true });
	await assert.rejects(lessonOf(steps), /start failed/);
	assert.deepEqual(state.reports, ["an empty lesson was left behind"]);
});

test("work of one key runs in turn past a failure, and doesn't hold up another key", async () => {
	const inTurn = oneAtATime();
	const ran: string[] = [];
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const first = inTurn("a", async () => {
		await gate;
		ran.push("a1");
		throw new Error("a1 failed");
	});
	const second = inTurn("a", async () => void ran.push("a2"));
	await inTurn("b", async () => void ran.push("b"));
	assert.deepEqual(ran, ["b"]);
	release();
	await assert.rejects(first, /a1 failed/);
	await second;
	assert.deepEqual(ran, ["b", "a1", "a2"]);
});

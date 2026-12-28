// Runs the handoff eval: `scripts/eval-handoff`. For each model, case and trial it makes the chat in a throwaway Pi,
// hands it off as a person would, asks the new chat what it needs to know (`cases.ts`), and grades the answers and the
// name the chat got.
//
//   --models a,b   what to run on (`<provider>/<model>[:<thinking>]`); the models of the baseline by default
//   --cases a,b    only these
//   --trials n     3 by default
//   --control      ask with no handoff: every answer should be "unknown", or the questions give themselves away
//   --save         keep the result as the baseline
//
// Whole transcripts go to ~/.local/state/pi-roam-plugins/evals, never into the repository.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { BACKGROUND_CONTEXT, type SessionId } from "@earendil-works/pi-roam/v1";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { makeChat, ownerOf, plugins, readChat, wordsOf } from "../../../test-support/chats.ts";
import { realModels } from "../../../test-support/real-models.ts";
import { HandoffService } from "../contract.ts";
import { CASES, type Case } from "./cases.ts";
import { answersIn, type Graded, graded, quiz } from "./grade.ts";

const ctx = BACKGROUND_CONTEXT;
const BASELINE = resolve(import.meta.dirname, "baseline.json");
/** One question left unanswered may take this long: a model thinking, a provider asking to wait. */
const ANSWER_MS = 5 * 60_000;
/** A run sent has begun by then. */
const BEGIN_MS = 20_000;
/** Chats going at once for one model. */
const AT_ONCE = 4;

type Trial = {
	readonly model: string;
	readonly case: string;
	readonly seconds: number;
	readonly title: string;
	readonly summary: string;
	readonly reply?: string;
	readonly answers: readonly Graded[];
	readonly failed?: string;
};
/** A case's trials on a model, summed up: how many were flawless, and the cost of the rest. */
type Row = { readonly flawless: number; readonly trials: number; readonly cost: number; readonly seconds: number };
type Baseline = { readonly date: string; readonly models: Record<string, Record<string, Row>> };

const { values: options } = parseArgs({
	options: {
		models: { type: "string" },
		cases: { type: "string" },
		trials: { type: "string", default: "3" },
		control: { type: "boolean", default: false },
		save: { type: "boolean", default: false },
	},
});

/** Says `text` to `session` and waits for the answer to it. */
async function ask(server: TestServer, session: SessionId, text: string): Promise<string> {
	return server.host.root(async (root) => {
		const control = await root.get(SessionControl, { session });
		const author = { kind: "plugin", plugin: "chrisbyboston.handoff-chat", name: "eval" } as const;
		await control.send({ text, author: author as never, requestId: "quiz" }, root);
		for (const end = Date.now() + ANSWER_MS; Date.now() < end; await sleep(250)) {
			const { state, answers } = await control.answer({ entries: 20 }, root);
			const last = answers.at(-1);
			if (state === "idle" && last !== undefined) return last.text;
			// A run that failed ends idle with no answer; one just sent may not have begun.
			if (state === "idle" && Date.now() > end - ANSWER_MS + BEGIN_MS) break;
		}
		throw new Error("the new chat gave no answer");
	}, ctx);
}

/** One trial of `which` on `model`. */
async function trial(
	server: TestServer,
	name: string,
	model: Awaited<ReturnType<typeof realModels>>[number],
	which: Case,
	nth: number,
): Promise<Trial> {
	const started = Date.now();
	let title = "";
	let summary = "";
	let seconds = 0;
	try {
		const label = `${which.name} ${nth} ${name}`.replace(/[()]/g, "");
		let asked: SessionId;
		if (options.control) asked = await makeChat(server, label, model, []);
		else {
			const at = 1_800_000_000_000;
			const last = which.steps.length - 1;
			const steps = which.steps.map((step, index) =>
				index === last ? { ...(step as { assistant: string }), at } : step,
			);
			const source = await makeChat(server, label, model, steps);
			const client = await server.client({ kind: "person", person: await ownerOf(server), name: "Owner" }, ctx);
			const focus = which.focus === undefined ? {} : { instructions: which.focus };
			// Not started on the focus: the new chat would set to work, with tools, before it is asked.
			const made = await client.root(
				async (c) => (await c.get(HandoffService, {})).handoff({ session: source, timestamp: at, ...focus }, c),
				ctx,
			);
			asked = made.session;
			title = made.name;
			seconds = (Date.now() - started) / 1000;
			summary = wordsOf(await readChat(server, asked))[0] ?? "";
		}
		const reply = await ask(server, asked, quiz(which.questions));
		const answers = answersIn(reply, which.questions.length).map((answer, index) =>
			graded(which.questions[index]!, answer),
		);
		if (!options.control) answers.push(graded({ ask: "(the new chat's name)", right: which.title, cost: 1 }, title));
		return { model: name, case: which.name, seconds, title, summary, reply, answers };
	} catch (error) {
		return { model: name, case: which.name, seconds, title, summary, answers: [], failed: String(error) };
	}
}

/** `jobs` run `AT_ONCE` at a time, their answers in order. */
async function pooled<T>(jobs: readonly (() => Promise<T>)[]): Promise<T[]> {
	const done: T[] = [];
	let next = 0;
	const worker = async () => {
		for (let at = next++; at < jobs.length; at = next++) done[at] = await jobs[at]!();
	};
	await Promise.all(Array.from({ length: AT_ONCE }, worker));
	return done;
}

const flawless = (one: Trial) => one.failed === undefined && one.answers.every(({ outcome }) => outcome === "right");
const baseline = await readFile(BASELINE, "utf8").then(
	(text) => JSON.parse(text) as Baseline,
	() => undefined,
);
const models = options.models?.split(",") ?? Object.keys(baseline?.models ?? {});
if (models.length === 0)
	throw new Error("no baseline yet: name the models, --models <provider>/<model>[:<thinking>],…");
const wanted = options.cases?.split(",");
const unknown = wanted?.filter((name) => !CASES.some((one) => one.name === name)) ?? [];
if (unknown.length > 0)
	throw new Error(`no case ${unknown.join(", ")}; there are ${CASES.map(({ name }) => name).join(", ")}`);
const cases = CASES.filter(({ name }) => wanted?.includes(name) ?? true);

const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "handoff-chat") }, ctx);
let trials: Trial[];
try {
	const choices = await realModels(server, models, ctx);
	// The models side by side: each has its own limits.
	const all = await Promise.all(
		models.map((name, index) =>
			pooled(
				cases.flatMap((which) =>
					Array.from(
						{ length: Number(options.trials) },
						(_, nth) => () => trial(server, name, choices[index]!, which, nth + 1),
					),
				),
			),
		),
	);
	trials = all.flat();
} finally {
	await server.close(ctx);
}

const state = join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "pi-roam-plugins/evals");
await mkdir(state, { recursive: true });
const raw = join(state, `handoff-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await writeFile(raw, JSON.stringify(trials, null, "\t"));

const result: Record<string, Record<string, Row>> = {};
for (const name of models) {
	console.log(`\n${name}${options.control ? " (no handoff)" : ""}`);
	for (const which of cases) {
		const ran = trials.filter((one) => one.model === name && one.case === which.name);
		const answers = ran.flatMap((one) => one.answers);
		const count = (outcome: string) => answers.filter((one) => one.outcome === outcome).length;
		const row: Row = {
			flawless: ran.filter(flawless).length,
			trials: ran.length,
			cost: answers.reduce((sum, { cost }) => sum + cost, 0),
			seconds: Math.round((ran.reduce((sum, { seconds }) => sum + seconds, 0) / ran.length) * 10) / 10,
		};
		result[name] ??= {};
		result[name][which.name] = row;
		const old = baseline?.models[name]?.[which.name];
		const was =
			old === undefined || options.control ? "" : `  (baseline ${old.flawless}/${old.trials}, cost ${old.cost})`;
		console.log(
			`  ${which.name.padEnd(24)} ${row.flawless}/${row.trials} flawless  cost ${String(row.cost).padStart(2)}  missed ${count("missed")}  wrong ${count("wrong")}  made up ${count("made-up")}  ${row.seconds}s${was}`,
		);
		const flaws = new Map<string, number>();
		for (const { ask: question, answer, outcome } of answers)
			if (outcome !== "right" && !options.control) {
				const line = `${outcome}: ${question} -> ${answer.slice(0, 120) || "(nothing)"}`;
				flaws.set(line, (flaws.get(line) ?? 0) + 1);
			}
		for (const [line, times] of flaws) console.log(`      ${times}x ${line}`);
		for (const { failed } of ran) if (failed !== undefined) console.log(`      failed: ${failed.slice(0, 300)}`);
	}
}
console.log(`\nWhole transcripts: ${raw}`);
if (options.save && !options.control) {
	if (wanted !== undefined) throw new Error("a baseline has every case: run without --cases to save");
	await writeFile(
		BASELINE,
		`${JSON.stringify({ date: new Date().toISOString().slice(0, 10), models: result } satisfies Baseline, null, "\t")}\n`,
	);
	console.log(`Saved as the baseline: ${BASELINE}`);
}
process.exit(0);

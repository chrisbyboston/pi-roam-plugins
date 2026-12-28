// Runs the root-cause eval: `scripts/eval-inspector`. For each model, case and trial it makes the session in a throwaway
// Pi, asks Session Inspector about it as a person would, and has another model judge whether the answer names what
// caused the problem (`cases.ts`) or stops at the symptom.
//
//   --models a,b    what inspects (`<provider>/<model>[:<thinking>]`)
//   --judge a       what judges
//   --cases a,b     only these
//   --trials n      3 by default
//   --plugin path   another copy of this plugin, to compare with: an older checkout's plugins/session-eval
//
// Whole answers and verdicts go to ~/.local/state/pi-roam-plugins/evals, never into the repository.

import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { BACKGROUND_CONTEXT, callerKeyOf, type SessionId, withTicks } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, type AgentThingId, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { addTo, entriesOf, makeChat, ownerOf } from "../../../test-support/chats.ts";
import { realModels } from "../../../test-support/real-models.ts";
import { FixtureWorker } from "../../../test-support/subagent-fixture/contract.ts";
import { type ForkEntry, ForkWorker } from "../../fork-chat/contract.ts";
import { Inspector } from "../inspect-contract.ts";
import { CASES, type Case } from "./cases.ts";

const ctx = BACKGROUND_CONTEXT;
const ANSWER_MS = 6 * 60_000;
/** Inspections going at once for one model. */
const AT_ONCE = 4;

const { values: options } = parseArgs({
	options: {
		models: { type: "string", default: "anthropic/claude-haiku-5-5:low,openai-codex/gpt-6.3-astra:high" },
		judge: { type: "string", default: "openai-codex/gpt-6.2-sol:low" },
		cases: { type: "string" },
		trials: { type: "string", default: "3" },
		plugin: { type: "string", default: resolve(import.meta.dirname, "..") },
	},
});

type Trial = {
	readonly model: string;
	readonly case: string;
	readonly seconds: number;
	readonly answer: string;
	readonly verdict: string;
	readonly found: boolean;
};

/** The newest answer in `session` once it rests, with a longer patience than a test's. */
async function answerOf(server: TestServer, session: SessionId): Promise<string> {
	return server.host.root(async (root) => {
		const control = await root.get(SessionControl, { session });
		for (const end = Date.now() + ANSWER_MS; Date.now() < end; await sleep(250)) {
			const { state, answers } = await control.answer({ entries: 20 }, root);
			if (state === "idle" && answers.length > 0) return answers.at(-1)!.text;
		}
		throw new Error("no answer");
	}, ctx);
}

/** The session of `which`, its finished subagent archived as Pi leaves them. */
async function sourceOf(server: TestServer, which: Case, name: string, model: ModelChoice): Promise<SessionId> {
	const source = await makeChat(server, name, model, []);
	const { sections, tool, failed = [], subagent } = which;
	const seed = (entries: ForkEntry[]) =>
		server.host.root(async (root) => {
			await (await root.get(ForkWorker, { session: source })).seedPage({ entries, idMap: [] }, root);
		}, ctx);
	const entries = entriesOf(which.steps);
	const starts = which.steps.map((_, index) =>
		which.steps.slice(0, index).reduce((n, step) => n + ("tool" in step ? 2 : 1), 0),
	);
	for (const step of failed) Object.assign((entries[starts[step]! + 1]!.model as object[])[0]!, { isError: true });
	if (sections || tool) {
		const told = {
			role: "system",
			timestamp: 1_699_999_999_000,
			content: "",
			sections: sections ?? {},
			toolsAdded: tool
				? [{ ...tool, parameters: { type: "object", properties: { limit: { type: "integer" } } } }]
				: [],
		};
		await seed([{ ...entries[0]!, kind: "pi.system", model: [told] } as ForkEntry]);
	}
	await seed(entries);
	if (subagent) {
		const callerKey = callerKeyOf({ kind: "person", person: await ownerOf(server) });
		const conversation = await server.host.root(async (root) => {
			const made = await (await root.get(FixtureWorker, { session: source })).makeConversation({}, root);
			const thing = (await root.get(SessionAccess, { session: source, callerKey })).answer.value!.agentThing;
			const agent = await root.get(AgentKind.contract, { workspace: source, thing: thing as AgentThingId });
			const own = { model, location: agent.location.value };
			await withTicks(agent, "spawn")!.addAgent({ conversation: made, name: "helper", ...own }, root);
			return made;
		}, ctx);
		await addTo(server, source, subagent, conversation);
		await server.host.root(async (root) => {
			const thing = (await root.get(SessionAccess, { session: source, callerKey })).answer.value!.agentThing;
			const agent = await root.get(AgentKind.contract, { workspace: source, thing: thing as AgentThingId });
			await withTicks(agent, "archive")!.archiveAgent({ conversation, archived: true }, root);
		}, ctx);
	}
	return source;
}

const judging = (which: Case, answer: string) => `Someone asked about a computer session: "${which.question}"

The cause: ${which.cause}
What only describes the symptom: ${which.symptom}

Does the answer below name that cause as the reason it happened, and say where to fix it? Naming only the symptom, or mentioning the cause in passing as one of several possible reasons, is a no. Judge only that, not style or other content. Reply with YES or NO, then one short sentence.

<answer>
${answer}
</answer>`;

async function trial(
	server: TestServer,
	model: string,
	choice: ModelChoice,
	judge: ModelChoice,
	which: Case,
	nth: number,
): Promise<Trial> {
	const started = Date.now();
	let answer = "";
	try {
		// Its name gives nothing away.
		const source = await sourceOf(server, which, `Session ${nth}`, choice);
		const client = await server.client({ kind: "person", person: await ownerOf(server), name: "Owner" }, ctx);
		const asked = { source, model: choice, text: which.question, request: "eval" };
		const inspector = await client.root(async (c) => (await c.get(Inspector, {})).ask(asked, c), ctx);
		answer = await answerOf(server, inspector);
		const seconds = (Date.now() - started) / 1000;
		const by = { kind: "plugin", plugin: "chrisbyboston.session-eval", name: "eval" } as const;
		const court = await makeChat(server, "Judge", judge, []);
		await server.host.root(async (root) => {
			const control = await root.get(SessionControl, { session: court });
			await control.send({ text: judging(which, answer), author: by as never, requestId: "judge" }, root);
		}, ctx);
		const verdict = await answerOf(server, court);
		return { model, case: which.name, seconds, answer, verdict, found: /^\W*yes/i.test(verdict) };
	} catch (error) {
		const seconds = (Date.now() - started) / 1000;
		return { model, case: which.name, seconds, answer, verdict: `failed: ${error}`, found: false };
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

const wanted = options.cases?.split(",");
const cases = CASES.filter(({ name }) => wanted?.includes(name) ?? true);
if (cases.length < (wanted?.length ?? 1))
	throw new Error(`there are these cases: ${CASES.map(({ name }) => name).join(", ")}`);
const models = options.models.split(",");
const fixture = resolve(import.meta.dirname, "../../../test-support/subagent-fixture");
// Its neighbours too: a plugin imports others only from its own checkout.
const inspected = ["answer-actions", "fork-chat", "session-eval"].map((name) => resolve(options.plugin, "..", name));
const server = await testServer({ plugins: [...inspected, fixture] }, ctx);
let trials: Trial[];
try {
	const [judge, ...choices] = await realModels(server, [options.judge, ...models], ctx);
	const count = Number(options.trials);
	const all = await Promise.all(
		models.map((name, index) =>
			pooled(
				cases.flatMap((which) =>
					Array.from(
						{ length: count },
						(_, nth) => () => trial(server, name, choices[index]!, judge!, which, nth + 1),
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
const raw = join(state, `inspector-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await writeFile(raw, JSON.stringify({ plugin: options.plugin, trials }, null, "\t"));

for (const name of models) {
	const of = trials.filter((one) => one.model === name);
	console.log(`\n${name}: ${of.filter((one) => one.found).length}/${of.length} root causes found`);
	for (const which of cases) {
		const ran = of.filter((one) => one.case === which.name);
		const seconds = Math.round(ran.reduce((sum, one) => sum + one.seconds, 0) / ran.length);
		console.log(`  ${which.name.padEnd(24)} ${ran.filter((one) => one.found).length}/${ran.length}  ${seconds}s`);
		for (const { found, verdict } of ran)
			if (!found) console.log(`      ${verdict.replace(/\s+/g, " ").slice(0, 220)}`);
	}
}
console.log(`\nWhole answers: ${raw}`);
process.exit(0);

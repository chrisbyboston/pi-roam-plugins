// Runs against settings that are missing, wrong or changed while a run works, on a real test Pi: an unknown CI profile, a
// changed target, moved folders, no repository at all, and an Inbox question that somebody declined.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { generateKeyPair } from "@dispatch/ci/receipt";
import {
	BACKGROUND_CONTEXT as ctx,
	Request,
	type RequestId,
	type SessionId,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { RequestOutcomeOf } from "@earendil-works/pi-roam/v1/server";
import { owner, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { type CapturedRequest, type StandInReply, standInProvider } from "../../../test-support/stand-in-provider.ts";
import { type RepositorySettings, WorkflowRuns, WorkflowsKind } from "../contract.ts";
import {
	allMessagesText,
	calls,
	changeSettings,
	configureWorkflowsInGlobal,
	createRepoFixture,
	finishes,
	gitSync,
	killWorker,
	lastMessageText,
	makeWorkflowSession,
	PLUGIN_ROOT,
	piOf,
	sendToSession,
	startsPlan,
	toolResultCount,
	waitForRuns,
	writeHostProfiles,
} from "./e2e-support.ts";

type Fixture = Awaited<ReturnType<typeof createRepoFixture>>;

/** A Pi whose main agent starts `definition`, and whose one role `coder` answers with `coder`. */
async function setUp(
	t: TestContext,
	definition: object,
	coder: (req: CapturedRequest, fixture: Fixture) => StandInReply,
	repository: (fixture: Fixture) => RepositorySettings | null = ({ repoSettings }) => repoSettings,
	started: (answer: string) => void = () => {},
	{ starts = true } = {},
) {
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	const main = startsPlan(definition);
	/** A script the main agent runs at its next message. */
	const agent: { runs?: string } = {};
	const provider = await standInProvider({
		models: [{ id: "main-model" }, { id: "coder-model" }],
		answer: (req) => {
			if (req.model !== "main-model") return coder(req, fixture);
			if (agent.runs !== undefined) {
				const code = agent.runs;
				delete agent.runs;
				return calls("codemode", { code });
			}
			if (toolResultCount(req) > 0) started(lastMessageText(req));
			return main(req);
		},
	});
	t.after(() => provider.close());
	const server = await testServer({ plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => server.close(ctx));
	const [mainModel, coderModel] = await provider.addTo(server);
	await writeHostProfiles(server, fixture.hostProfiles);
	const settings = await configureWorkflowsInGlobal(server, {
		repository: repository(fixture),
		policy: repository(fixture) === null ? null : { allows: ["repo.merge"], requires: [{ receipt: "ci.qualify" }] },
		roles: [{ name: "coder", instructions: "Work.", model: coderModel!, tools: ["bash"] }],
	});
	const session = await makeWorkflowSession(server, "Settings", mainModel!, fixture.checkout);
	if (starts) await sendToSession(server, session, "Go.", "go-1");
	return { fixture, provider, server, settings, session, agent };
}

/** How question `request` ended, once it has. */
const endOf = (server: TestServer, request: RequestId) =>
	server.host.root(async (root) => {
		const { outcome } = await root.get(RequestOutcomeOf, { request });
		return until(outcome, ({ kind }) => kind !== "open", within("the question to end", root));
	}, ctx);

/** The run paused on "Shall I?", with its question in the Inbox. */
const asked = async (server: TestServer, session: SessionId) => {
	const [run] = await waitForRuns(server, session, ([one]) => one?.paused?.request != null, "the question", 25_000);
	return { run: run!, turn: run!.paused!.turn, request: run!.paused!.request! };
};

const paused = async (server: TestServer, session: SessionId, reason: RegExp) => {
	const [run] = await waitForRuns(
		server,
		session,
		([first]) => first?.status === "finished" || (first?.paused != null && reason.test(first.paused.reason)),
		`a pause for ${reason}`,
		25_000,
	);
	assert.equal(run!.status, "paused");
	return run!;
};

/** Answers as the pane does, for the owner, or for a caller that is no person: the session's agents, or server code. */
async function answerRun(
	server: TestServer,
	session: SessionId,
	turn: number,
	text: string,
	as: "owner" | "agents" | "server",
) {
	const principal =
		as === "owner"
			? await owner(server, ctx)
			: as === "agents"
				? ({ kind: "worker", session } as const)
				: ({ kind: "server" } as const);
	await server.host.root(
		async (call) => {
			const ref = await call.get(WorkflowRuns, { session });
			await withTicks(ref, "send")!.answerRun({ run: "r1", turn, text }, call);
		},
		ctx,
		{ principal },
	);
}

/** Presses the pane's Stop as the owner. */
const stopRun = async (server: TestServer, session: SessionId) =>
	server.host.root(
		async (call) => withTicks(await call.get(WorkflowRuns, { session }), "stop")!.stopRun({ run: "r1" }, call),
		ctx,
		{ principal: await owner(server, ctx) },
	);

const LANDS = {
	description: "Change, check, merge",
	workspace: "git",
	artifacts: { change: "git.commit" },
	steps: [
		{ code: { agent: "coder", produces: "change" } },
		{ qualify: { action: "ci.qualify", uses: "change" } },
		{ merge: { action: "repo.merge", uses: "change" } },
	],
};
/** Commits, asks a person, and hands over once answered. */
const asksFirst = (req: CapturedRequest): StandInReply =>
	toolResultCount(req) === 0
		? calls("bash", { command: "echo good > answer.txt && git add answer.txt && git commit -qm change" })
		: allMessagesText(req).includes("Go ahead")
			? finishes("done", "Changed.")
			: finishes("blocked", "Shall I?");

it("refuses to start in a repository the host no longer offers, and names those it does", async (t) => {
	const answer = Promise.withResolvers<string>();
	const { fixture, provider, server, session, agent } = await setUp(t, LANDS, asksFirst, undefined, answer.resolve, {
		starts: false,
	});
	await writeHostProfiles(server, { other: fixture.hostProfiles.app });
	agent.runs = `return await tools.chrisbyboston__workflows__settings__start(${JSON.stringify({ definition: LANDS, request: "Do it." })});`;
	await sendToSession(server, session, "Go.", "go-1");
	assert.match(await answer.promise, /This host has no repository profile \\?"app\\?"\. It has: other\./);
	assert.ok(!provider.requests.some(({ model }) => model === "coder-model"), "no agent worked for nothing");
});

it("stops a run whose target the settings no longer name, and leaves its files where they are", async (t) => {
	const { fixture, server, settings, session } = await setUp(t, LANDS, asksFirst);
	const before = fixture.tip();
	gitSync(fixture.origin, "branch", "release", "main");
	const { turn } = (await paused(server, session, /Shall I/)).paused!;
	await changeSettings(server, settings, { repository: { ...fixture.repoSettings, base: "release" } });
	await killWorker(server, session);
	await answerRun(server, session, turn, "Go ahead", "owner");
	const run = await paused(server, session, /example\/app#main/);
	assert.match(run.paused!.reason, /the settings are now for example\/app#release/);
	assert.equal(fixture.tip(), before);
	assert.equal(gitSync(fixture.origin, "rev-parse", "release"), before, "nothing went to the other branch");

	const stopped = await stopRun(server, session);
	assert.match(stopped.message, /left as they are, because this run belongs to example\/app#main/);
	assert.match(gitSync(fixture.checkout, "worktree", "list"), /workflow\//);
});

it("answers Stop while the cleanup has to wait for a repository, and cleans up once there is one", async (t) => {
	const { fixture, server, settings, session } = await setUp(t, LANDS, asksFirst);
	await paused(server, session, /Shall I/);
	await changeSettings(server, settings, { repository: null });
	await killWorker(server, session);
	const stopped = await stopRun(server, session);
	assert.match(stopped.message, /cleanup waits: .*example\/app#main/);
	assert.equal(stopped.stopped, false, "a run whose cleanup waits is not reported as stopped");
	await changeSettings(server, settings, { repository: fixture.repoSettings });
	await waitForRuns(server, session, ([one]) => one?.cleaned === true, "the cleanup");
	assert.doesNotMatch(gitSync(fixture.checkout, "worktree", "list"), /workflow\//);
});

it("finishes a run in the folders it started with after the host file names others", async (t) => {
	const { fixture, server, session } = await setUp(t, LANDS, asksFirst);
	const { turn } = (await paused(server, session, /Shall I/)).paused!;
	const elsewhere = join(fixture.root, "second");
	gitSync(fixture.root, "clone", "--quiet", "--origin", "upstream", fixture.origin, elsewhere);
	await writeHostProfiles(server, {
		app: {
			...fixture.hostProfiles.app,
			checkout: elsewhere,
			remote: "upstream",
			worktrees: join(fixture.root, "other-runs"),
		},
	});
	await killWorker(server, session);
	await answerRun(server, session, turn, "Go ahead", "owner");
	const [run] = await waitForRuns(server, session, ([one]) => one?.cleaned === true, "the merge", 25_000);
	assert.equal(run!.status, "finished");
	assert.equal(fixture.tip(), run!.artifacts[0]!.revision);
	assert.doesNotMatch(gitSync(fixture.checkout, "worktree", "list"), /workflow\//, "its worktree is cleaned up");
	assert.ok(!existsSync(join(fixture.root, "other-runs")), "nothing was made in the new folder");
});

it("believes the keys and follows the policy of now, not of when the run started", async (t) => {
	const { fixture, server, settings, session } = await setUp(t, LANDS, asksFirst);
	const before = fixture.tip();
	const trusts = async (publicKey: string) => {
		const trustedKeys = { [fixture.workerName]: [publicKey] };
		await writeHostProfiles(server, { app: { ...fixture.hostProfiles.app, trustedKeys } });
	};
	const first = (await paused(server, session, /Shall I/)).paused!;
	await trusts(generateKeyPair().publicKeyPem);
	await answerRun(server, session, first.turn, "Go ahead", "owner");
	const doubted = (await paused(server, session, /signature/)).paused!;
	assert.equal(doubted.step, "qualify");

	await trusts(fixture.publicKeyPem);
	await changeSettings(server, settings, { policy: null });
	await killWorker(server, session);
	await answerRun(server, session, doubted.turn, "The key is right again.", "owner");
	assert.equal((await paused(server, session, /No policy covers this target/)).paused!.step, "merge");
	assert.equal(fixture.tip(), before);
});

it("runs a plan without a workspace in the session's own folder, with no repository configured", async (t) => {
	let where = "";
	const { fixture, server, session } = await setUp(
		t,
		{ description: "Look around", steps: [{ look: { agent: "coder" } }] },
		(req) => {
			if (toolResultCount(req) === 0) return calls("bash", { command: "pwd" });
			where = allMessagesText(req);
			return finishes("done", "Looked.");
		},
		() => null,
	);
	const [run] = await waitForRuns(
		server,
		session,
		([one]) => one !== undefined && one.status !== "running",
		"the end",
	);
	assert.equal(run!.status, "finished", run!.paused?.reason);
	assert.ok(where.includes(fixture.checkout), "it worked where the session works");
	assert.ok(!existsSync(join(fixture.worktrees, "work")));
});

it("refuses to start a plan that needs a repository where there is none, and says what is missing", async (t) => {
	const { workspace: _git, ...homeless } = LANDS;
	for (const [plan, says] of [
		[LANDS, /no git workspace/],
		[homeless, /git\.commit needs a workspace/],
		[{ description: "Merge", steps: [{ merge: { action: "repo.merge" } }] }, /repo\.merge needs a workspace/],
	] as const) {
		const answer = Promise.withResolvers<string>();
		await setUp(t, plan, asksFirst, () => null, answer.resolve);
		assert.match(await answer.promise, says);
	}
});

it("drops the merge policy when another target is saved, unless a new one comes with it", async (t) => {
	const { fixture, server, settings } = await setUp(t, LANDS, asksFirst);
	const workspace = await piOf(server);
	const principal = await owner(server, ctx);
	const policy = () =>
		server.host.root(
			async (call) => {
				const ref = await call.get(WorkflowsKind.contract, { workspace, thing: settings });
				return withTicks(ref, "read")!.policy.value;
			},
			ctx,
			{ principal },
		);
	const repository = fixture.repoSettings;
	await changeSettings(server, settings, { repository: { ...repository, requiredChecks: ["./bin/check"] } });
	assert.notEqual(await policy(), null, "the same target keeps its policy");
	await changeSettings(server, settings, { repository: { ...repository, base: "release" } });
	assert.equal(await policy(), null, "a rule for main is no rule for release");
	const rule = { allows: ["repo.merge"], requires: [{ receipt: "ci.qualify" }] };
	await changeSettings(server, settings, { repository, policy: rule });
	assert.deepEqual(await policy(), rule);
});

for (const [how, end] of [
	[
		"an answer in the pane",
		async ({ server, session }, { turn }) => {
			await answerRun(server, session, turn, "Go ahead", "owner");
			// Whatever this worker had not done yet is the next one's to do.
			await killWorker(server, session);
			await waitForRuns(server, session, ([one]) => one?.paused === null, "the run to go on");
		},
	],
	["Stop", async ({ server, session }) => void (await stopRun(server, session))],
	[
		"a new plan",
		async ({ server, session, agent }, { run }) => {
			const plan = {
				run: "r1",
				base: run.planDigest,
				definition: { ...LANDS, description: "Another" },
				reason: "Better.",
			};
			agent.runs = `return await tools.chrisbyboston__workflows__settings__change_plan(${JSON.stringify(plan)});`;
			await sendToSession(server, session, "Change the plan.", "replan-1");
			await waitForRuns(server, session, ([one]) => one?.paused?.turn !== run.paused!.turn, "the pause to end");
		},
	],
] as [string, (pi: Awaited<ReturnType<typeof setUp>>, question: Awaited<ReturnType<typeof asked>>) => Promise<void>][])
	it(`takes the question out of the Inbox after ${how}`, async (t) => {
		const pi = await setUp(t, LANDS, asksFirst);
		const question = await asked(pi.server, pi.session);
		await end(pi, question);
		assert.equal((await endOf(pi.server, question.request)).kind, "closed");
	});

it("keeps a run paused when its Inbox question is declined, and takes a person's answer in the pane", async (t) => {
	const { server, session } = await setUp(t, LANDS, asksFirst);
	const { paused: question } = await paused(server, session, /Shall I/);
	const [withRequest] = await waitForRuns(server, session, ([one]) => one?.paused?.request != null, "the question");
	await server.host.root(
		async (call) => {
			const ref = await call.get(Request, { request: withRequest!.paused!.request! });
			await withTicks(ref, "respond")!.decline({}, call);
		},
		ctx,
		{ principal: await owner(server, ctx) },
	);
	await assert.rejects(answerRun(server, session, question!.turn, "Go ahead", "agents"), /person|worker/);
	await assert.rejects(answerRun(server, session, question!.turn, "Go ahead", "server"), /only a person can answer/);
	const [still] = await waitForRuns(server, session, () => true, "the run");
	assert.equal(still!.status, "paused");
	await answerRun(server, session, question!.turn, "Go ahead", "owner");
	await waitForRuns(server, session, ([one]) => one?.status === "finished", "the answered run to finish", 25_000);
});

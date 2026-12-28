// Runs against settings that are missing, wrong or changed while a run works, on a real test Pi: an unknown CI profile, a
// changed target, moved folders, no repository at all, and an Inbox question that somebody declined.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { generateKeyPair } from "@dispatch/ci/receipt";
import { BACKGROUND_CONTEXT as ctx, Request, type SessionId, withTicks } from "@earendil-works/pi-roam/v1";
import { owner, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { type CapturedRequest, type StandInReply, standInProvider } from "../../../test-support/stand-in-provider.ts";
import { type RepositorySettings, WorkflowCiProfiles, WorkflowRuns } from "../contract.ts";
import {
	allMessagesText,
	calls,
	changeSettings,
	configureWorkflowsInGlobal,
	createRepoFixture,
	finishes,
	gitSync,
	killWorker,
	makeWorkflowSession,
	PLUGIN_ROOT,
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
) {
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	const main = startsPlan(definition);
	const provider = await standInProvider({
		models: [{ id: "main-model" }, { id: "coder-model" }],
		answer: (req) => (req.model === "main-model" ? main(req) : coder(req, fixture)),
	});
	t.after(() => provider.close());
	const server = await testServer({ plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => server.close(ctx));
	const [mainModel, coderModel] = await provider.addTo(server);
	await writeHostProfiles(server, fixture.hostProfiles);
	const settings = await configureWorkflowsInGlobal(server, {
		repository: repository(fixture),
		policy: { allows: ["repo.merge"], requires: [{ receipt: "ci.qualify" }] },
		roles: [{ name: "coder", instructions: "Work.", model: coderModel!, tools: ["bash"] }],
	});
	const session = await makeWorkflowSession(server, "Settings", mainModel!, fixture.checkout);
	await sendToSession(server, session, "Go.", "go-1");
	return { fixture, provider, server, settings, session };
}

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

it("pauses with the host's CI profiles when the settings name one it does not have", async (t) => {
	const { provider, server, session } = await setUp(t, LANDS, asksFirst, ({ repoSettings }) => ({
		...repoSettings,
		ciProfile: "elsewhere",
	}));
	const run = await paused(server, session, /elsewhere/);
	assert.match(run.paused!.reason, /This host has no CI profile "elsewhere"\. It has: local\./);
	assert.ok(!provider.requests.some(({ model }) => model === "coder-model"), "no agent worked for nothing");
});

it("stops a run whose target the settings no longer name, and cleans up once they do again", async (t) => {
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

	const stopped = await server.host.root(
		async (call) => withTicks(await call.get(WorkflowRuns, { session }), "stop")!.stopRun({ run: "r1" }, call),
		ctx,
		{ principal: await owner(server, ctx) },
	);
	assert.match(stopped.message, /example\/app#main/, "Stop answers and says what the cleanup waits for");
	const kept = gitSync(fixture.checkout, "worktree", "list");
	assert.match(kept, /workflow\//);
	await changeSettings(server, settings, { repository: fixture.repoSettings });
	await waitForRuns(server, session, ([one]) => one?.cleaned === true, "the cleanup");
	assert.doesNotMatch(gitSync(fixture.checkout, "worktree", "list"), /workflow\//);
});

it("finishes a run in the folders it started with after the settings name others", async (t) => {
	const { fixture, server, settings, session } = await setUp(t, LANDS, asksFirst);
	const { turn } = (await paused(server, session, /Shall I/)).paused!;
	const elsewhere = join(fixture.root, "second");
	gitSync(fixture.root, "clone", "--quiet", "--origin", "upstream", fixture.origin, elsewhere);
	await changeSettings(server, settings, {
		repository: {
			...fixture.repoSettings,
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
	const local = fixture.hostProfiles.local!;
	const trusts = async (publicKey: string) => {
		const trustedKeys = { [fixture.workerName]: [publicKey] };
		await writeHostProfiles(server, { local: { ...local, trustedKeys } });
		const limit = AbortSignal.timeout(10_000);
		await server.host.root(
			async (call) => {
				const profiles = await call.get(WorkflowCiProfiles, { session });
				// Asked again until the server, which follows the file in this process, has read it.
				for (;;) {
					const { profile } = await profiles.find({ name: "local" }, call);
					if (profile?.trustedKeys[fixture.workerName]?.[0] === publicKey) return;
					limit.throwIfAborted();
					await nextTurn();
				}
			},
			ctx,
			{ principal: { kind: "worker", session } },
		);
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

// Resilience, Inbox approval, and Stop E2E tests on a real test Pi:
// 1. Killing the session's worker during a real CI check and during a real merge still merges the exact commit once.
// 2. A paused run is answered directly from the Inbox by a verified person; `message` from an agent is refused.
// 3. Stopping a running workflow ends its subagent, cleans up its worktree, and leaves nothing working.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, withTicks } from "@earendil-works/pi-roam/v1";
import { owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { standInProvider } from "../../../test-support/stand-in-provider.ts";
import { type MergePolicy, type WorkflowRole, WorkflowRuns } from "../contract.ts";
import {
	allMessagesText,
	answerInboxRequest,
	configureWorkflowsInGlobal,
	createRepoFixture,
	gitSync,
	lastMessageText,
	makeWorkflowSession,
	PLUGIN_ROOT,
	sendToSession,
	toolResultCount,
	waitFor,
	waitForFile,
	waitForRuns,
	workerPidOf,
	writeHostProfiles,
} from "./e2e-support.ts";

it("survives worker SIGKILL during a CI check and during a merge, landing the exact commit once", async (t) => {
	const mergeStartedFile = join(
		await (async () => {
			const { mkdtemp } = await import("node:fs/promises");
			const { tmpdir } = await import("node:os");
			const dir = await mkdtemp(join(tmpdir(), "pi-wf-merge-gate-"));
			t.after(async () => {
				const { rm } = await import("node:fs/promises");
				await rm(dir, { recursive: true, force: true });
			});
			return dir;
		})(),
		"started",
	);
	const mergeReleaseFile = `${mergeStartedFile}.release`;

	const preReceiveHook = `#!/bin/sh
set -eu
echo "started" > ${JSON.stringify(mergeStartedFile)}
i=0
while [ ! -f ${JSON.stringify(mergeReleaseFile)} ] && [ "$i" -lt 750 ]; do
  sleep 0.02
  i=$((i + 1))
done
`;

	const fixture = await createRepoFixture({ preReceiveHook });
	t.after(() => fixture.cleanup());
	const initialCount = fixture.commitCount();
	let committedSha = "";

	// Hold the CI script in /opt/gate until we kill & restart the worker during qualify.
	await writeFile(join(fixture.gateDir, "hold"), "1");

	const provider = await standInProvider({
		models: [
			{ id: "main-model" },
			{ id: "test-lead-model" },
			{ id: "coder-model" },
			{ id: "reviewer-model" },
			{ id: "pr-maker-model" },
		],
		answer: (req) => {
			const results = toolResultCount(req);
			if (req.model === "main-model") {
				if (results === 0) {
					return {
						toolCalls: [
							{
								name: "codemode",
								arguments: {
									code: 'return await tools.chrisbyboston__workflows__settings__start({ workflow: "coding", request: "Survive crashes cleanly." });',
								},
							},
						],
					};
				}
				return "Started.";
			}
			if (req.model === "test-lead-model") {
				if (results === 0) {
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: { command: 'echo "t" > t.txt && git add t.txt && git commit -m "tests"' },
							},
						],
					};
				}
				return { toolCalls: [{ name: "finish_step", arguments: { result: "done", summary: "Tests ready." } }] };
			}
			if (req.model === "coder-model") {
				if (results === 0) {
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: {
									command:
										'echo "good" > answer.txt && git add answer.txt && git commit -m "code" && git rev-parse HEAD',
								},
							},
						],
					};
				}
				const lastTool = [...req.messages].reverse().find((m) => m.role === "tool");
				const text =
					typeof lastTool?.content === "string" ? lastTool.content : JSON.stringify(lastTool?.content ?? "");
				const m = /\b([0-9a-f]{40})\b/.exec(text);
				if (m) committedSha = m[1]!;
				return { toolCalls: [{ name: "finish_step", arguments: { result: "done", summary: "Code ready." } }] };
			}
			if (req.model === "reviewer-model") {
				return { toolCalls: [{ name: "finish_step", arguments: { result: "done", summary: "LGTM." } }] };
			}
			if (req.model === "pr-maker-model") {
				if (results === 0) {
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: {
									command:
										'gh pr create --repo example/app --head "$(git branch --show-current)" --title "Crash test" --body "PR"',
								},
							},
						],
					};
				}
				return { toolCalls: [{ name: "finish_step", arguments: { result: "done", summary: "PR opened." } }] };
			}
			return "ok";
		},
	});
	t.after(() => provider.close());

	const server = await testServer({ plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => server.close(ctx));

	const [mainModel, testLeadModel, coderModel, reviewerModel, prMakerModel] = await provider.addTo(server);
	const policy: MergePolicy = {
		allows: ["repo.merge"],
		requires: [{ receipt: "ci.qualify" }, { review: "code-reviewer", independent: true }],
	};
	const roles: WorkflowRole[] = [
		{ name: "test-lead", instructions: "Write tests.", model: testLeadModel!, tools: ["bash"] },
		{ name: "coder", instructions: "Write code.", model: coderModel!, tools: ["bash"] },
		{ name: "code-reviewer", instructions: "Review.", model: reviewerModel!, tools: ["read"] },
		{ name: "pr-maker", instructions: "Open PR.", model: prMakerModel!, tools: ["bash"] },
	];
	await writeHostProfiles(server, fixture.hostProfiles);
	await configureWorkflowsInGlobal(server, { repository: fixture.repoSettings, policy, roles });

	const session = await makeWorkflowSession(server, "Crash Resilience", mainModel!, fixture.checkout);
	await sendToSession(server, session, "Run coding workflow.", "crash-1");

	// 1. Wait until CI check (`qualify`) is running AND the detached CI job exists in ci-state.
	await waitForRuns(
		server,
		session,
		(list) => list[0]?.steps.some((s) => s.name === "qualify" && s.state === "running") === true,
		"qualify step running",
		25_000,
	);
	await waitForFile(join(fixture.ciStateDir, "jobs"), "dispatch-ci jobs directory", 15_000);

	// Kill ONLY this test's session worker during the CI check.
	const pidDuringCi = await workerPidOf(server, session);
	assert.ok(pidDuringCi !== undefined, "found session worker PID during CI check");
	process.kill(pidDuringCi, "SIGKILL");

	// Release the CI check gate so the detached CI worker completes and signs the receipt.
	await writeFile(join(fixture.gateDir, "release"), "1");

	// Re-holding WorkflowRuns restarts the worker and watches it progress to `merge`.
	await waitForRuns(
		server,
		session,
		(list) => list[0]?.steps.some((s) => s.name === "merge" && s.state === "running") === true,
		"merge step running after CI crash recovery",
		25_000,
	);
	await waitForFile(mergeStartedFile, "merge pre-receive hook to start", 25_000);

	// 2. Kill ONLY this test's session worker right during `git push` (inside pre-receive).
	const pidDuringMerge = await workerPidOf(server, session);
	assert.ok(pidDuringMerge !== undefined, "found session worker PID during merge");
	// Release the push right after SIGKILL so the commit lands on origin before the worker restarts and runs confirm().
	process.kill(pidDuringMerge, "SIGKILL");
	await writeFile(mergeReleaseFile, "1");

	// Wait for the restarted worker to confirm the merge and finish the run.
	const finished = await waitForRuns(
		server,
		session,
		(list) => list[0]?.status === "finished",
		"workflow to finish after CI and merge crashes",
		25_000,
	);
	assert.equal(finished[0]!.status, "finished");
	assert.ok(committedSha.length === 40, "captured committed SHA");
	assert.equal(fixture.tip(), committedSha, "exact commit landed on main");
	assert.equal(fixture.commitCount(), initialCount + 2, "tests + code commits landed once");
	const heardEnd = () => provider.requests.filter((r) => /Run r1 has finished/.test(lastMessageText(r)));
	await waitFor(() => heardEnd().length > 0, "the agent to hear of the end after both crashes");
	assert.equal(heardEnd().length, 1);
	// The killed worker's push lives on, so the next worker may push the same commit beside it. Git lets one of them in.
	const moves = gitSync(fixture.origin, "reflog", "show", "--format=%H", "main").split("\n");
	assert.equal(moves.length, 2, "main moved once after the fixture's first push");
	assert.equal(moves[0], committedSha);
});

it("answers a paused run directly from the Inbox and refuses agent message_workflow as a person", async (t) => {
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	const agentRefusal = Promise.withResolvers<string>();
	let sawVerifiedAnswer = false;
	let codeTurn = 0;

	const provider = await standInProvider({
		models: [{ id: "main-model" }, { id: "coder-model" }],
		answer: (req) => {
			const results = toolResultCount(req);
			const all = allMessagesText(req);
			if (req.model === "main-model") {
				if (all.includes("Try to answer as agent")) {
					const lastUserTool = [...req.messages].reverse().find((m) => m.role === "tool");
					const text =
						lastUserTool === undefined
							? ""
							: typeof lastUserTool.content === "string"
								? lastUserTool.content
								: JSON.stringify(lastUserTool.content);
					if (text.includes("REFUSED:") || text.includes("UNEXPECTED_SUCCESS")) {
						agentRefusal.resolve(text);
						return "Message was refused as expected.";
					}
					return {
						toolCalls: [
							{
								name: "codemode",
								arguments: {
									code: `try {
  await tools.chrisbyboston__workflows__settings__message({ run: "r1", message: "Spoofed agent answer" });
  return "UNEXPECTED_SUCCESS";
} catch (err) {
  return "REFUSED: " + String(err);
}`,
								},
							},
						],
					};
				}
				if (results === 0) {
					return {
						toolCalls: [
							{
								name: "codemode",
								arguments: {
									code: `return await tools.chrisbyboston__workflows__settings__start({
  definition: {
    description: "Small single-step workflow that pauses for a person",
    workspace: "git",
    artifacts: { change: "git.commit" },
    steps: [{ code: { agent: "coder", produces: "change" } }]
  },
  request: "Ask the person for the seat limit."
});`,
								},
							},
						],
					};
				}
				return "Started.";
			}
			if (req.model === "coder-model") {
				codeTurn++;
				if (all.includes("Use seat cap 50")) {
					sawVerifiedAnswer = true;
					if (!all.includes("Committed cap 50")) {
						return {
							toolCalls: [
								{
									name: "bash",
									arguments: {
										command: 'echo "50" > cap.txt && git add cap.txt && git commit -m "Committed cap 50"',
									},
								},
							],
						};
					}
					return {
						toolCalls: [{ name: "finish_step", arguments: { result: "done", summary: "Applied seat cap 50." } }],
					};
				}
				return {
					toolCalls: [
						{
							name: "finish_step",
							arguments: { result: "blocked", summary: "What seat cap should we enforce?" },
						},
					],
				};
			}
			return "ok";
		},
	});
	t.after(() => provider.close());

	const server = await testServer({ plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => server.close(ctx));

	const [mainModel, coderModel] = await provider.addTo(server);
	await writeHostProfiles(server, fixture.hostProfiles);
	await configureWorkflowsInGlobal(server, {
		repository: fixture.repoSettings,
		policy: null,
		roles: [{ name: "coder", instructions: "Implement or ask.", model: coderModel!, tools: ["bash"] }],
	});

	const session = await makeWorkflowSession(server, "Inbox Pause", mainModel!, fixture.checkout);
	await sendToSession(server, session, "Start the pause workflow.", "pause-start-1");

	// Wait until the run is paused AND its Pi Roam Inbox request has been raised.
	const pausedRuns = await waitForRuns(
		server,
		session,
		(list) => list[0]?.status === "paused" && list[0].paused?.request !== null,
		"paused run with Inbox request",
		25_000,
	);
	const requestId = pausedRuns[0]!.paused!.request!;
	assert.equal(pausedRuns[0]!.paused!.reason, "What seat cap should we enforce?");

	// Agent attempting to answer the paused run via message_workflow MUST be refused.
	await sendToSession(server, session, "Try to answer as agent", "pause-spoof-1");
	const refusedText = await agentRefusal.promise;
	assert.match(refusedText, /verified person/, "agent message to paused run was refused");

	// Run must STILL be paused (agent's call did not unpause it).
	const stillPaused = await waitForRuns(
		server,
		session,
		(list) => list[0]?.status === "paused",
		"run still paused after agent attempt",
		5_000,
	);
	assert.equal(stillPaused[0]!.status, "paused");

	// Now the verified Owner person answers directly from the Inbox (no agent in between).
	await answerInboxRequest(server, requestId, "Use seat cap 50");

	const doneRuns = await waitForRuns(
		server,
		session,
		(list) => list[0]?.status === "finished",
		"paused run to finish after Inbox answer",
		25_000,
	);
	assert.equal(doneRuns[0]!.status, "finished");
	assert.equal(sawVerifiedAnswer, true, "step received the verified person's Inbox answer");
	assert.ok(codeTurn >= 2);
});

it("stop leaves nothing working and cleans up the run's worktree", async (t) => {
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	const initialTip = fixture.tip();

	const provider = await standInProvider({
		models: [{ id: "main-model" }, { id: "coder-model" }],
		answer: (req) => {
			if (req.model === "main-model") {
				if (toolResultCount(req) === 0) {
					return {
						toolCalls: [
							{
								name: "codemode",
								arguments: {
									code: `return await tools.chrisbyboston__workflows__settings__start({
  definition: {
    description: "Stoppable workflow",
    workspace: "git",
    artifacts: { change: "git.commit" },
    steps: [{ code: { agent: "coder", produces: "change" } }]
  },
  request: "Work until stopped."
});`,
								},
							},
						],
					};
				}
				return "Started.";
			}
			return { toolCalls: [{ name: "finish_step", arguments: { result: "done", summary: "Done." } }] };
		},
	});
	t.after(() => provider.close());

	// Hold the coder subagent's model call so we can stop it cleanly mid-run.
	const heldCoder = provider.hold((req) => req.model === "coder-model");
	t.after(() => heldCoder.release());

	const server = await testServer({ plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => server.close(ctx));

	const [mainModel, coderModel] = await provider.addTo(server);
	await writeHostProfiles(server, fixture.hostProfiles);
	await configureWorkflowsInGlobal(server, {
		repository: fixture.repoSettings,
		policy: null,
		roles: [{ name: "coder", instructions: "Work.", model: coderModel!, tools: ["read"] }],
	});

	const session = await makeWorkflowSession(server, "Stop Test", mainModel!, fixture.checkout);
	await sendToSession(server, session, "Start work.", "stop-start-1");

	// Wait until the coder step is actively waiting on its model call.
	await heldCoder.entered;

	// Stop the run directly via WorkflowRuns.stopRun (the side pane's Stop button).
	const ownerPrincipal = await owner(server, ctx);
	const stopResult = await server.host.root(
		async (asOwner) => {
			const ref = await asOwner.get(WorkflowRuns, { session });
			const stopper = withTicks(ref, "stop");
			assert.ok(stopper !== undefined, "Owner has stop tick on WorkflowRuns");
			return stopper.stopRun({ run: "r1" }, asOwner);
		},
		ctx,
		{ principal: ownerPrincipal },
	);
	assert.equal(stopResult.stopped, true);

	const stoppedRuns = await waitForRuns(
		server,
		session,
		(list) => list[0]?.status === "stopped",
		"run stopped",
		15_000,
	);
	assert.equal(stoppedRuns[0]!.status, "stopped");
	assert.equal(fixture.tip(), initialTip, "main untouched after stop");

	// Worktree directory should have no remaining worktrees inside it.
	const remaining = existsSync(fixture.worktrees) ? await readdir(fixture.worktrees) : [];
	for (const entry of remaining) {
		assert.ok(!existsSync(join(fixture.worktrees, entry, "work")), "run worktree removed on stop");
	}
});

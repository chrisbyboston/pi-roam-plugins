// End-to-end test on a real test Pi with stand-in models, a local bare Git repo, the real dispatch-ci worker
// with a tiny check script, and a stand-in `gh`:
// - Runs @dispatch/workflow/workflows/coding.yaml unchanged (`workflow: "coding"`).
// - CI rejects commit 1; review rejects commit 2; commit 3 passes both CI and a fresh `review-2` subagent,
//   opens a PR, and lands as the exact commit on `main`.
// - Verifies every step agent is visible as a real Pi Roam subagent (`tests`, `code`, `review`, `review-2`, `open`).
// - Verifies the built worker facet contains no second copy of `@earendil-works/pi-durable`.

import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testServer, workerScripts } from "@earendil-works/pi-roam/v1/testing";
import { standInProvider } from "../../../test-support/stand-in-provider.ts";
import type { MergePolicy, WorkflowRole } from "../contract.ts";
import {
	allMessagesText,
	configureWorkflowsInGlobal,
	createRepoFixture,
	lastMessageText,
	makeWorkflowSession,
	PLUGIN_ROOT,
	sendToSession,
	subagentNamesOf,
	toolResultCount,
	waitFor,
	waitForRuns,
	writeHostProfiles,
} from "./e2e-support.ts";

it("runs coding.yaml end-to-end: CI rejects commit 1, review rejects commit 2, exact commit 3 lands on main, subagents visible", async (t) => {
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	let codeAttempt = 0;
	let reviewAttempt = 0;
	let secondCommitSha = "";
	let thirdCommitSha = "";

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
									code: 'return await tools.chrisbyboston__workflows__settings__start({ workflow: "coding", request: "Make answer.txt pass CI and review." });',
								},
							},
						],
					};
				}
				return "Workflow started.";
			}

			if (req.model === "test-lead-model") {
				if (results === 0) {
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: {
									command: 'echo "spec-v1" > spec.txt && git add spec.txt && git commit -m "Add spec"',
								},
							},
						],
					};
				}
				return {
					toolCalls: [
						{
							name: "finish_step",
							arguments: { result: "done", summary: "Added spec.txt test specification." },
						},
					],
				};
			}

			if (req.model === "coder-model") {
				const all = allMessagesText(req);
				// Determine which round of `code` this is from the feedback in the prompt.
				const round = all.includes("Add reviewed.txt")
					? 3
					: all.includes("FAIL: expected good in answer.txt")
						? 2
						: 1;
				if (round > codeAttempt) {
					codeAttempt = round;
					if (round === 1) {
						return {
							toolCalls: [
								{
									name: "bash",
									arguments: {
										command:
											'echo "bad" > answer.txt && git add answer.txt && git commit -m "Attempt 1 (bad)"',
									},
								},
							],
						};
					}
					if (round === 2) {
						return {
							toolCalls: [
								{
									name: "bash",
									arguments: {
										command:
											'echo "good" > answer.txt && git add answer.txt && git commit -m "Attempt 2 (good)" && git rev-parse HEAD',
									},
								},
							],
						};
					}
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: {
									command:
										'echo "ok" > reviewed.txt && git add reviewed.txt && git commit -m "Attempt 3 (reviewed)" && git rev-parse HEAD',
								},
							},
						],
					};
				}
				// Capture the committed SHAs from bash tool results for exact assertions.
				const lastTool = [...req.messages].reverse().find((m) => m.role === "tool");
				const text =
					typeof lastTool?.content === "string" ? lastTool.content : JSON.stringify(lastTool?.content ?? "");
				const shaMatch = /\b([0-9a-f]{40})\b/.exec(text);
				if (round === 2 && shaMatch) secondCommitSha = shaMatch[1]!;
				if (round === 3 && shaMatch) thirdCommitSha = shaMatch[1]!;
				return {
					toolCalls: [
						{
							name: "finish_step",
							arguments: { result: "done", summary: `Committed attempt ${round}.` },
						},
					],
				};
			}

			if (req.model === "reviewer-model") {
				if (results === 0) {
					reviewAttempt++;
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: { command: "test -f reviewed.txt && echo HAS_REVIEWED || echo MISSING_REVIEWED" },
							},
						],
					};
				}
				const lastTool = [...req.messages].reverse().find((m) => m.role === "tool");
				const text =
					typeof lastTool?.content === "string" ? lastTool.content : JSON.stringify(lastTool?.content ?? "");
				if (text.includes("HAS_REVIEWED")) {
					return {
						toolCalls: [
							{
								name: "finish_step",
								arguments: {
									result: "done",
									summary: "Reviewed exact commit: reviewed.txt present and clean.",
								},
							},
						],
					};
				}
				return {
					toolCalls: [
						{
							name: "finish_step",
							arguments: { result: "changes", summary: "Add reviewed.txt before merging." },
						},
					],
				};
			}

			if (req.model === "pr-maker-model") {
				if (results === 0) {
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: {
									command:
										'gh pr create --repo example/app --head "$(git branch --show-current)" --title "Fix answer" --body "Passes CI and review"',
								},
							},
						],
					};
				}
				return {
					toolCalls: [
						{
							name: "finish_step",
							arguments: { result: "done", summary: "Opened pull request for exact commit." },
						},
					],
				};
			}

			return "Unexpected model.";
		},
	});

	t.after(() => provider.close());

	const server = await testServer({ plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => server.close(ctx));
	{
		const [mainModel, testLeadModel, coderModel, reviewerModel, prMakerModel] = await provider.addTo(server);
		const policy: MergePolicy = {
			allows: ["repo.merge"],
			requires: [{ receipt: "ci.qualify" }, { review: "code-reviewer", independent: true }],
		};
		const roles: WorkflowRole[] = [
			{
				name: "test-lead",
				instructions: "Write tests and commit them.",
				model: testLeadModel!,
				tools: ["read", "bash"],
			},
			{
				name: "coder",
				instructions: "Implement the change and commit it.",
				model: coderModel!,
				tools: ["read", "edit", "write", "bash"],
			},
			{
				name: "code-reviewer",
				instructions: "Check the exact commit.",
				model: reviewerModel!,
				tools: ["read", "bash"],
			},
			{
				name: "pr-maker",
				instructions: "Open a PR for the branch.",
				model: prMakerModel!,
				tools: ["bash"],
			},
		];
		await writeHostProfiles(server, fixture.hostProfiles);
		await configureWorkflowsInGlobal(server, {
			repository: fixture.repoSettings,
			policy,
			roles,
		});

		const session = await makeWorkflowSession(server, "Coding E2E", mainModel!, fixture.checkout);
		await sendToSession(server, session, "Run the coding workflow.", "start-coding-1");

		let runs: Awaited<ReturnType<typeof waitForRuns>>;
		try {
			runs = await waitForRuns(
				server,
				session,
				(list) => list.some((r) => r.status === "finished"),
				"coding workflow to finish",
				25_000,
			);
		} catch (error) {
			const summary = provider.requests.map((r, i) => ({
				i,
				model: r.model,
				toolResults: toolResultCount(r),
				last: allMessagesText(r).slice(-300),
			}));
			throw new Error(
				`${error instanceof Error ? error.message : String(error)}\nProvider requests (${provider.requests.length}): ${JSON.stringify(summary, null, 2)}`,
			);
		}
		const mainRequests = () => provider.requests.filter(({ model }) => model === "main-model");
		const run = runs[0]!;
		assert.equal(run.name, "coding");
		assert.equal(run.status, "finished");
		assert.equal(codeAttempt, 3, "coder ran 3 rounds (initial, after CI reject, after review reject)");
		assert.equal(reviewAttempt, 2, "reviewer ran twice (reject commit 2, approve commit 3)");
		assert.ok(secondCommitSha.length === 40, "captured commit 2 SHA");
		assert.ok(thirdCommitSha.length === 40, "captured commit 3 SHA");
		assert.notEqual(secondCommitSha, thirdCommitSha);

		// The exact commit that passed both CI and review landed on main.
		assert.equal(fixture.tip(), thirdCommitSha, "exact commit 3 landed on origin main");

		// CI evidence shows commit 1 rejected and commit 2 + commit 3 passed.
		assert.equal(run.ci.length, 3, "3 CI runs recorded");
		assert.equal(run.ci[0]!.verdict, "fail");
		assert.match(run.ci[0]!.evidence ?? "", /expected good in answer\.txt/);
		assert.equal(run.ci[1]!.verdict, "pass");
		assert.equal(run.ci[1]!.commit, secondCommitSha);
		assert.equal(run.ci[2]!.verdict, "pass");
		assert.equal(run.ci[2]!.commit, thirdCommitSha);

		// Review findings show reject on commit 2 and pass on commit 3.
		assert.equal(run.reviews.length, 2);
		assert.equal(run.reviews[0]!.verdict, "fail");
		assert.match(run.reviews[0]!.summary, /Add reviewed\.txt/);
		assert.equal(run.reviews[1]!.verdict, "pass");
		assert.equal(run.reviews[1]!.revisions.change, thirdCommitSha);

		// The agent is told to end its turn, hears nothing between steps, and hears of the end once.
		await waitFor(() => mainRequests().length >= 3, "the agent to hear of the end");
		const [, startedAs, ended, ...more] = mainRequests();
		assert.match(lastMessageText(startedAs!), /End your turn now/);
		assert.doesNotMatch(lastMessageText(startedAs!), /[Pp]rogress and results will be posted/);
		assert.match(allMessagesText(ended!), /Run r1 has finished.*Merged [0-9a-f]{12} into main/s);
		assert.deepEqual(more, []);

		// All step agents are visible as real Pi Roam subagents, including review-2 for the non-reused review step.
		const subagents = await subagentNamesOf(server, session);
		for (const expected of ["tests", "code", "review", "review-2", "open"]) {
			assert.ok(
				subagents.includes(expected),
				`expected subagent "${expected}" in registered subagents: ${JSON.stringify(subagents)}`,
			);
		}
	}
});

it("builds the worker facet with zero second copy of @earendil-works/pi-durable", async () => {
	const scripts = await workerScripts(dirname(resolve(PLUGIN_ROOT)), ctx);
	const entry = scripts.find((s) => s.plugin.name === "workflows");
	assert.ok(entry !== undefined, "workflows found in workerScripts");
	assert.equal(
		entry.built.kind,
		"script",
		`worker facet built as a script: ${entry.built.kind === "failed" ? entry.built.errors.join("; ") : ""}`,
	);
	const { source } = entry.built;
	assert.ok(
		source.includes("@earendil-works/pi-roam/v1/worker"),
		"imports Pi Durable from Pi Roam's single /v1/worker host module",
	);
	assert.ok(
		!source.includes("@earendil-works/pi-durable"),
		"built worker facet contains no reference to @earendil-works/pi-durable",
	);
	assert.ok(!source.includes("StoreStorage"), "built worker facet does not inline a second copy of Pi Durable");
});

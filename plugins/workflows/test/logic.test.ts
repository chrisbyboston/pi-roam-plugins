// Unit tests for Workflows plugin logic: settings validation, unique subagent names, tools allowlist,
// run view projection (CI evidence, review findings, exact revisions, pause state), and coding.yaml parity.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { generateKeyPair, signReceipt } from "@dispatch/ci/receipt";
import { apply, DefinitionError, type Outcome, readDefinition, start } from "@dispatch/workflow";
import type { SavedRun, WorkflowDocState } from "@dispatch/workflow/durable";
import { workflows } from "@dispatch/workflow/workflows";
import type { RequestId } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import type { ConversationId, TaskId } from "@earendil-works/pi-roam/v1/worker";
import type { KnownSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { MergePolicy, RepositorySettings, WorkflowRole } from "../contract.ts";
import {
	buildRunViews,
	ciProfileProblem,
	FINISH_STEP_TOOL,
	stepToolsWithFinish,
	uniqueSubagentName,
	validateMergePolicy,
	validateRepositorySettings,
	validateRoles,
	validateWorkflowsChange,
} from "../validation.ts";

const keys = generateKeyPair();

const validRepo: RepositorySettings = {
	repository: "example/app",
	checkout: "/tmp/checkout",
	remote: "origin",
	base: "main",
	worktrees: "/tmp/worktrees",
	requiredChecks: ["./scripts/check"],
	ciProfile: "local",
};

const validPolicy: MergePolicy = {
	allows: ["repo.merge"],
	requires: [{ receipt: "ci.qualify" }, { review: "code-reviewer", independent: true }],
};

const model = {
	provider: "prov-1" as ProviderId,
	model: "mock-model" as ModelId,
	thinking: "low" as const,
};

const validRoles: WorkflowRole[] = [
	{ name: "test-lead", instructions: "Write tests.", model, tools: ["read", "edit", "write", "bash"] },
	{ name: "coder", instructions: "Implement the fix.", model, tools: null },
	{ name: "code-reviewer", instructions: "Review carefully.", model, tools: ["read", "bash"] },
	{ name: "pr-maker", instructions: "Open the PR.", model, tools: ["bash"] },
];

describe("settings validation", () => {
	it("accepts valid repository, policy, and roles", () => {
		assert.equal(
			validateWorkflowsChange({ repository: validRepo, policy: validPolicy, roles: validRoles }),
			undefined,
		);
		assert.equal(validateWorkflowsChange({ repository: null, policy: null, roles: [] }), undefined);
	});

	it("rejects malformed repository settings", () => {
		assert.match(validateRepositorySettings({ ...validRepo, repository: "no-slash" }) ?? "", /owner\/name/);
		assert.match(validateRepositorySettings({ ...validRepo, checkout: "  " }) ?? "", /checkout/);
		assert.match(validateRepositorySettings({ ...validRepo, ciProfile: " " }) ?? "", /CI profile/);
		assert.match(
			validateRepositorySettings({ ...validRepo, remote: "--upload-pack=x" }) ?? "",
			/name of a Git remote/,
		);
	});

	it("checks the operator's CI profiles", () => {
		const profile = { config: "/srv/ci.json", trustedKeys: { w: [keys.publicKeyPem] } };
		assert.equal(ciProfileProblem(profile), undefined);
		assert.match(ciProfileProblem({ ...profile, command: [] }) ?? "", /command/);
		assert.match(ciProfileProblem({ ...profile, config: "ci.json" }) ?? "", /full path/);
		assert.match(ciProfileProblem({ ...profile, trustedKeys: { w: ["not-a-pem"] } }) ?? "", /PEM/);
		assert.match(ciProfileProblem({ ...profile, trustedKeys: { w: [] } }) ?? "", /PEM/);
	});

	it("rejects malformed policies and roles", () => {
		assert.match(validateMergePolicy({ ...validPolicy, allows: [] }) ?? "", /allows/);
		assert.match(validateMergePolicy({ ...validPolicy, requires: [{ review: "  " }] }) ?? "", /review requirement/);
		assert.match(validateRoles([{ ...validRoles[0]!, name: "Main" }]) ?? "", /lower-case/);
		assert.match(validateRoles([{ ...validRoles[0]!, name: "main" }]) ?? "", /lower-case/);
		assert.match(validateRoles([validRoles[0]!, validRoles[0]!]) ?? "", /Duplicate/);
	});
});

describe("uniqueSubagentName and stepToolsWithFinish", () => {
	it("allocates readable unique subagent names across repeated steps", () => {
		const used = new Set<string>();
		assert.equal(uniqueSubagentName("review", used), "review");
		used.add("review");
		assert.equal(uniqueSubagentName("review", used), "review-2");
		used.add("review-2");
		assert.equal(uniqueSubagentName("review", used), "review-3");
	});

	it("preserves null allowlist and ensures finish_step is present on explicit allowlists", () => {
		assert.equal(stepToolsWithFinish(null), null);
		assert.deepEqual(stepToolsWithFinish(["read", "bash"]), ["read", "bash", FINISH_STEP_TOOL]);
		assert.deepEqual(stepToolsWithFinish(["read", FINISH_STEP_TOOL]), ["read", FINISH_STEP_TOOL]);
		assert.deepEqual(stepToolsWithFinish([]), [FINISH_STEP_TOOL]);
	});
});

describe("coding workflow parity and run view projection", () => {
	const catalog = {
		agents: new Set(["test-lead", "coder", "code-reviewer", "pr-maker"]),
		actions: new Set(["ci.qualify", "repo.merge"]),
		waits: new Set<string>(),
		artifacts: new Set(["git.commit", "github.pull-request"]),
		workspaces: new Set(["git"]),
	};

	it("loads @dispatch/workflow/workflows coding definition matching coding.yaml and refuses git workspace without repo", async () => {
		const yaml = await readFile(
			new URL("../node_modules/@dispatch/workflow/workflows/coding.yaml", import.meta.url),
			"utf8",
		);
		assert.match(yaml, /Change a repository, from its tests to main/);
		const def = readDefinition(workflows.coding, catalog);
		assert.equal(def.workspace, "git");
		assert.deepEqual(
			def.steps.map((s) => s.name),
			["tests", "code", "qualify", "review", "open", "merge"],
		);
		const { workspaces: _omitted, ...noWorkspaceCatalog } = catalog;
		assert.throws(() => readDefinition(workflows.coding, noWorkspaceCatalog), DefinitionError);
	});

	it("projects steps, exact revisions, CI evidence, review findings, subagent names, and pause request", () => {
		const def = readDefinition(workflows.coding, catalog);
		const commit1 = "a".repeat(40);
		const commit2 = "b".repeat(40);
		let { run } = start({
			id: "r1",
			key: "key-1",
			request: "Fix seat limit",
			definition: def,
			author: { kind: "agent", role: "coordinator" },
		});
		const settle = (outcome: Outcome) => {
			const next = apply(run, { type: "settled", turn: run.current!.turn, outcome });
			assert.equal(next.refused, undefined);
			run = next.run;
		};
		settle({ type: "done", summary: "Tests written", revision: commit1 });
		settle({ type: "done", summary: "Implemented", revision: commit2 });

		const failReceipt = signReceipt(
			{
				version: 1,
				worker: "worker-1",
				repository: "example/app",
				commit: commit2,
				tree: "c".repeat(40),
				checkIdentity: "d".repeat(64),
				checkSources: { "./scripts/check": "e".repeat(64) },
				outcome: "failed",
				stages: [{ command: "./scripts/check", exitCode: 1, ms: 42 }],
				evidence: "Command ./scripts/check failed (exit code 1).\n\nAssertionError: expected 2",
				log: { sha256: "f".repeat(64), bytes: 120 },
				attempt: 1,
				startedAt: 1_000,
				finishedAt: 1_042,
			},
			keys.privateKeyPem,
		);
		settle({
			type: "returned",
			cause: "failed",
			summary: "CI failed",
			data: { receipt: failReceipt } as never,
		});
		// Pause at code step via blocked
		settle({ type: "blocked", summary: "Need API seat limit from product" });

		const convTests = 2 as ConversationId;
		const convCode = 3 as ConversationId;
		const saved: SavedRun = {
			id: "r1",
			callTaskId: 1 as TaskId,
			taskId: 2 as TaskId<null>,
			originConversationId: 1 as ConversationId,
			name: "coding",
			run,
			effectSeq: 1,
			pendingEffects: [],
			wakeSeq: 1,
			wakeTarget: 2 as TaskId<null>,
			inbox: [],
			commands: {},
			conversations: { tests: convTests, code: convCode },
			allConversations: [convTests, convCode],
			posted: {},
		};
		const docState: WorkflowDocState = { last: 1, runs: { r1: saved } };
		const settings = {
			known: true,
			main: conversationKey(1 as ConversationId),
			model: null,
			location: null,
			conversations: new Map([
				[conversationKey(convTests), { name: "tests" }],
				[conversationKey(convCode), { name: "code" }],
			]),
		} as unknown as KnownSettings;
		const pauseReq = "req-123" as RequestId;
		const views = buildRunViews(docState, settings, new Map([[`r1:turn:${run.paused!.turn}`, pauseReq]]));

		assert.equal(views.length, 1);
		const view = views[0]!;
		assert.equal(view.status, "paused");
		assert.equal(view.request, "Fix seat limit");
		assert.equal(view.paused?.request, pauseReq);
		assert.equal(view.paused?.step, "code");
		assert.equal(view.paused?.reason, "Need API seat limit from product");
		assert.equal(view.ci.length, 1);
		assert.equal(view.ci[0]!.verdict, "fail");
		assert.equal(view.ci[0]!.commit, commit2);
		assert.match(view.ci[0]!.evidence ?? "", /AssertionError: expected 2/);
		assert.equal(view.steps.find((s) => s.name === "tests")?.agentName, "tests");
		assert.equal(view.steps.find((s) => s.name === "code")?.state, "paused");
		assert.equal(view.steps.find((s) => s.name === "code")?.agentName, "code");
	});
});

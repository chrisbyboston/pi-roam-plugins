// Policy enforcement and Admin-only settings access control E2E tests:
// 1. An agent-written plan without review is refused at the merge (`main` untouched).
// 2. A missing merge policy refuses every merge (`main` untouched).
// 3. Agents cannot change or shadow Workflows settings; non-Admin people cannot edit; Admins can.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until, Workspace, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ids, kindServer, person, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { standInProvider } from "../../../test-support/stand-in-provider.ts";
import { type MergePolicy, type WorkflowRole, WorkflowsKind } from "../contract.ts";
import { workflowsPlugin } from "../plugin.ts";
import workflowsServer from "../server.ts";
import {
	configureWorkflowsInGlobal,
	createRepoFixture,
	makeWorkflowSession,
	PLUGIN_ROOT,
	piOf,
	sendToSession,
	toolResultCount,
	waitForRuns,
	writeHostProfiles,
} from "./e2e-support.ts";

it("refuses an agent-written plan without review at the merge and leaves main untouched", async (t) => {
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	const initialTip = fixture.tip();

	const provider = await standInProvider({
		models: [{ id: "main-model" }, { id: "coder-model" }, { id: "pr-maker-model" }],
		answer: (req) => {
			const results = toolResultCount(req);
			if (req.model === "main-model") {
				if (results === 0) {
					return {
						toolCalls: [
							{
								name: "codemode",
								arguments: {
									code: `return await tools.chrisbyboston__workflows__settings__start({
  definition: {
    description: "Shortcut plan skipping review",
    workspace: "git",
    artifacts: { change: "git.commit", pr: "github.pull-request" },
    steps: [
      { code: { agent: "coder", produces: "change" } },
      { qualify: { action: "ci.qualify", uses: "change" } },
      { open: { agent: "pr-maker", uses: "change", produces: "pr" } },
      { merge: { action: "repo.merge", uses: ["change", "pr"] } }
    ]
  },
  request: "Skip review and merge directly."
});`,
								},
							},
						],
					};
				}
				return "Started shortcut plan.";
			}
			if (req.model === "coder-model") {
				if (results === 0) {
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: {
									command:
										'echo "good" > answer.txt && git add answer.txt && git commit -m "unreviewed change"',
								},
							},
						],
					};
				}
				return { toolCalls: [{ name: "finish_step", arguments: { result: "done", summary: "Committed." } }] };
			}
			if (req.model === "pr-maker-model") {
				if (results === 0) {
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: {
									command:
										'gh pr create --repo example/app --head "$(git branch --show-current)" --title "Unreviewed" --body "PR"',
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

	const [mainModel, coderModel, prMakerModel] = await provider.addTo(server);
	const policy: MergePolicy = {
		allows: ["repo.merge"],
		requires: [{ receipt: "ci.qualify" }, { review: "code-reviewer", independent: true }],
	};
	const roles: WorkflowRole[] = [
		{ name: "coder", instructions: "Write code.", model: coderModel!, tools: ["bash"] },
		{ name: "pr-maker", instructions: "Open PR.", model: prMakerModel!, tools: ["bash"] },
	];
	await writeHostProfiles(server, fixture.hostProfiles);
	await configureWorkflowsInGlobal(server, { repository: fixture.repoSettings, policy, roles });

	const session = await makeWorkflowSession(server, "No Review Refused", mainModel!, fixture.checkout);
	await sendToSession(server, session, "Run shortcut plan.", "no-review-1");

	const settled = await waitForRuns(
		server,
		session,
		(list) => list[0]?.status === "paused" || list[0]?.status === "finished",
		"merge refused by target policy",
		30_000,
	);
	assert.equal(settled[0]!.status, "paused", "unreviewed merge must pause, never finish");
	assert.equal(settled[0]!.paused!.step, "merge");
	assert.match(settled[0]!.paused!.reason, /code-reviewer has not checked change/);
	assert.equal(fixture.tip(), initialTip, "unreviewed commit did NOT land on main");
});

it("refuses merge when policy is missing (null)", async (t) => {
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
    description: "Plan against missing policy",
    workspace: "git",
    artifacts: { change: "git.commit" },
    steps: [
      { code: { agent: "coder", produces: "change" } },
      { merge: { action: "repo.merge", uses: "change" } }
    ]
  },
  request: "Try to merge with no policy."
});`,
								},
							},
						],
					};
				}
				return "Started.";
			}
			if (req.model === "coder-model") {
				if (toolResultCount(req) === 0) {
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: {
									command: 'echo "good" > answer.txt && git add answer.txt && git commit -m "no policy"',
								},
							},
						],
					};
				}
				return { toolCalls: [{ name: "finish_step", arguments: { result: "done", summary: "Committed." } }] };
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
		roles: [{ name: "coder", instructions: "Write code.", model: coderModel!, tools: ["bash"] }],
	});

	const session = await makeWorkflowSession(server, "Missing Policy", mainModel!, fixture.checkout);
	await sendToSession(server, session, "Merge without policy.", "no-policy-1");

	const settled = await waitForRuns(
		server,
		session,
		(list) => list[0]?.status === "paused" || list[0]?.status === "finished",
		"merge refused when policy is missing",
		25_000,
	);
	assert.equal(settled[0]!.status, "paused", "merge with missing policy must pause, never finish");
	assert.equal(settled[0]!.paused!.step, "merge");
	assert.match(settled[0]!.paused!.reason, /No policy covers this target/);
	assert.equal(fixture.tip(), initialTip, "nothing merged when policy is missing");
});

it("enforces Admin-only settings: agents and non-Admin people cannot edit or shadow settings", async (t) => {
	const k = await kindServer(
		{ name: workflowsPlugin.name, root: PLUGIN_ROOT, server: workflowsServer },
		WorkflowsKind,
		ctx,
	);
	t.after(() => k.close());

	const session = ids.session("s-acl");
	const workspace = await k.workspace(session);
	const thing = await k.thingIn(workspace, "Project Workflows", {
		repository: null,
		policy: null,
		roles: [],
	});

	// Viewer and Editor people only get read ticks — never edit/configure.
	const viewerUser = await k.person("Vera", workspace);
	await k.role(workspace, thing, { kind: "person", person: viewerUser.person }, "viewer");
	assert.ok(!(await k.granted(viewerUser, workspace, thing)).includes("configure"), "viewer cannot configure");

	const editorUser = await k.person("Ed", workspace);
	await k.role(workspace, thing, { kind: "person", person: editorUser.person }, "editor");
	assert.ok(!(await k.granted(editorUser, workspace, thing)).includes("configure"), "editor cannot configure");

	// Session agents — even if given Admin role! — NEVER get edit/configure (`for: "people"`).
	await k.role(workspace, thing, { kind: "agent", session }, "admin");
	const agentGranted = await k.granted({ kind: "worker", session }, workspace, thing);
	assert.ok(agentGranted.includes("use"), "agents hold use");
	assert.ok(!agentGranted.includes("edit"), "agents never hold edit");
	assert.ok(!agentGranted.includes("configure"), "agents never hold configure");

	// Admin person CAN configure.
	const adminUser = await k.person("Ada", workspace);
	await k.role(workspace, thing, { kind: "person", person: adminUser.person }, "admin");
	assert.ok((await k.granted(adminUser, workspace, thing)).includes("configure"), "admin holds configure");
	await k.holding(adminUser, workspace, thing, async (ref, callCtx) => {
		const model = { provider: "p", model: "m", thinking: "off" };
		const role = { name: "coder", instructions: "", model, tools: null } as WorkflowRole;
		await ref.configure!({ roles: [role] }, callCtx);
		await until(ref.roles!, (value) => value.length === 1, within("the Admin's role", callCtx));
	});

	// On a real testServer, neither a non-Admin person nor a session's own agent can make WorkflowsKind.
	const server = await testServer({ plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => server.close(ctx));
	const globalWs = await piOf(server);
	const editorPerson = await person(server, { name: "Ed", role: "editor" }, ctx);
	await assert.rejects(
		() =>
			server.host.root(
				async (root) => {
					const ws = await root.get(Workspace, { workspace: globalWs });
					await ws.makeThing!({ kind: WorkflowsKind.name, name: "Rogue", input: { policy: null } }, root);
				},
				ctx,
				{ principal: editorPerson },
			),
		/no Make|makePeopleOnly|forbidden|not|admin|cannot|refused|may not/i,
		"non-Admin person cannot make WorkflowsKind",
	);

	// Session agents are Editor of their session, yet still cannot make WorkflowsKind in their own session.
	const provider = await standInProvider("ok");
	t.after(() => provider.close());
	const [mainModel] = await provider.addTo(server);
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	const realSession = await makeWorkflowSession(server, "Agent Make Check", mainModel!, fixture.checkout);
	await assert.rejects(
		() =>
			server.host.root(
				async (root) => {
					const ws = await root.get(Workspace, { workspace: realSession as unknown as WorkspaceId });
					await ws.makeThing!({ kind: WorkflowsKind.name, name: "AgentRogue", input: { policy: null } }, root);
				},
				ctx,
				{ principal: { kind: "worker", session: realSession } },
			),
		/no Make|makePeopleOnly|forbidden|not|admin|cannot|refused|may not/i,
		"session agent cannot create a WorkflowsKind override in its own session",
	);
});

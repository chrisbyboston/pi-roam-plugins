// What a place's settings may not decide: the program that runs CI, its config and the keys it trusts are the operator's
// (`chrisbyboston.workflows.json`), and the merge policy's target is always the repository and branch configured.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { ids, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { WorkflowsKind } from "../contract.ts";
import { workflowsPlugin } from "../plugin.ts";
import workflowsServer from "../server.ts";
import { PLUGIN_ROOT } from "./e2e-support.ts";

const REPOSITORY = {
	repository: "example/app",
	checkout: "/srv/app",
	remote: "origin",
	base: "main",
	worktrees: "/srv/runs",
	requiredChecks: ["./scripts/check"],
	ciProfile: "local",
};

it("refuses a program, a CI config, trusted keys, an option as remote and a policy target from a place's Admin", async (t) => {
	const k = await kindServer(
		{ name: workflowsPlugin.name, root: PLUGIN_ROOT, server: workflowsServer },
		WorkflowsKind,
		ctx,
	);
	t.after(() => k.close());
	const place = await k.workspace(ids.session("s-host"));
	const thing = await k.thingIn(place, "Workflows", {});
	const ada = await k.person("Ada", place);
	await k.role(place, thing, { kind: "person", person: ada.person }, "admin");
	const old = { ciConfigPath: "/srv/ci.json", trustedKeys: {} };
	await k.holding(ada, place, thing, async (ref, call) => {
		const configure = (change: unknown) => ref.configure!(change as never, call);
		const refused = async (change: unknown, what: string) =>
			assert.rejects(() => configure(change), { code: "invalid" }, `${what} must be refused`);
		// Each on its own beside an otherwise complete repository, in the shape before the host file and after it.
		const { ciProfile: _profile, ...before } = REPOSITORY;
		await refused({ repository: { ...before, ...old, ciCommand: ["touch", "/tmp/owned"] } }, "a program");
		await refused({ repository: { ...before, ...old } }, "a CI config path");
		await refused({ repository: { ...REPOSITORY, ciCommand: ["touch"] } }, "a program beside a profile");
		await refused({ repository: { ...REPOSITORY, trustedKeys: {} } }, "trusted keys beside a profile");
		await refused({ repository: { ...REPOSITORY, remote: "--upload-pack=touch /tmp/owned" } }, "an option as remote");
		await refused({ policy: { target: "other/repo#main", allows: ["repo.merge"], requires: [] } }, "a typed target");
		await configure({ repository: REPOSITORY, policy: { allows: ["repo.merge"], requires: [] } });
	});
});

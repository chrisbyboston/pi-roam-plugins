// What a place's settings may not decide: the folder Git runs in, the program that runs CI and the keys it trusts are the
// operator's (`chrisbyboston.workflows.json`), and the merge policy's target is always the repository and branch configured.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until, withTicks } from "@earendil-works/pi-roam/v1";
import { owner, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { WorkflowsKind } from "../contract.ts";
import { configureWorkflowsInGlobal, PLUGIN_ROOT, piOf, writeHostProfiles } from "./e2e-support.ts";

const HOST = {
	repository: "example/app",
	checkout: "/srv/app",
	worktrees: "/srv/runs",
	ciConfig: "/srv/ci.json",
	trustedKeys: {},
};

it("lets a place's Admin pick a repository of the host, and nothing of what runs there or where", async (t) => {
	const server = await testServer({ plugins: [PLUGIN_ROOT] }, ctx);
	t.after(() => server.close(ctx));
	await writeHostProfiles(server, { app: HOST, broken: { ...HOST, remote: "--upload-pack=touch /tmp/owned" } });
	const thing = await configureWorkflowsInGlobal(server, { repository: null, policy: null, roles: [] });
	const workspace = await piOf(server);
	await server.host.root(
		async (call) => {
			const ref = withTicks(await call.get(WorkflowsKind.contract, { workspace, thing }), "edit")!;
			const profiles = await until(ref.profiles, (some) => some.length > 0, within("the host's profiles", call));
			assert.deepEqual(
				profiles,
				[{ name: "app", repository: "example/app" }],
				"names, and nothing else of the host",
			);

			const picked = { profile: "app", base: "main", requiredChecks: ["./scripts/check"] };
			const refused = (change: unknown, what: string, says: object) =>
				assert.rejects(() => ref.configure(change as never, call), says, `${what} must be refused`);
			for (const [key, value] of Object.entries({
				repository: "example/app",
				checkout: "/home/ann/trap",
				remote: "origin",
				worktrees: "/srv/elsewhere",
				ciCommand: ["touch", "/tmp/owned"],
				ciConfig: "/srv/other.json",
				trustedKeys: {},
			}))
				await refused({ repository: { ...picked, [key]: value } }, key, { code: "invalid" });
			await refused({ repository: { ...picked, profile: "nope" } }, "an unknown profile", /It has: app, broken/);
			await refused({ repository: { ...picked, profile: "broken" } }, "an option as remote", /name of a Git remote/);
			await refused({ policy: { target: "other/repo#main", allows: ["repo.merge"], requires: [] } }, "a target", {
				code: "invalid",
			});
			await refused({ policy: { allows: ["repo.merge"], requires: [] } }, "a policy for nothing", /pick one first/);
			await ref.configure({ repository: picked, policy: { allows: ["repo.merge"], requires: [] } }, call);
			assert.equal(ref.target.value, "example/app#main");
		},
		ctx,
		{ principal: await owner(server, ctx) },
	);
});

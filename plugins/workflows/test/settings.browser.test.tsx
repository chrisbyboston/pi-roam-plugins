// The settings page in a real Chromium: an Admin picks one of the host's repositories, sees the target the policy is for,
// and is told that another target starts without one.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { WorkflowsKind } from "../contract.ts";
import { writeCaseProfiles } from "./settings-host.node.ts";

const HOST = { checkout: "/srv/app", worktrees: "/srv/runs", ciConfig: "/srv/ci.json", trustedKeys: {} };

it("picks a repository of the host, and drops the policy with its target", async () => {
	const page = await componentPage({ as: "admin" });
	await writeCaseProfiles({
		app: { ...HOST, repository: "example/app" },
		site: { ...HOST, repository: "example/site" },
	});
	const thing = await page.make(WorkflowsKind, {
		name: "Workflows",
		input: {
			repository: { profile: "app", base: "main", requiredChecks: ["./scripts/check"] },
			policy: { allows: ["repo.merge"], requires: [{ receipt: "ci.qualify" }] },
		},
	});
	page.show(thing);
	const at = <T extends Element>(name: string) => document.querySelector<T & HTMLElement>(`[data-workflows-${name}]`);
	await waitFor(() => assert.match(at("target")?.textContent ?? "", /example\/app#main/));
	assert.match(at<HTMLTextAreaElement>("policy-input")!.value, /repo\.merge/);
	await page.screen.findByText(/Saving another repository or base branch removes the merge policy/);
	assert.ok(
		page.screen.queryByLabelText(/checkout|command|folder|key/i) === null,
		"nothing that says what runs where",
	);

	await page.user.click(await page.screen.findByText("app (example/app)"));
	await page.user.click(await page.screen.findByText("site (example/site)"));
	await page.user.click(at("save-repo")!);
	await waitFor(() => assert.match(at("target")?.textContent ?? "", /example\/site#main/));
	assert.equal(at<HTMLTextAreaElement>("policy-input")!.value, "", "the old rule is gone from the field too");
	assert.ok(page.screen.queryByText(/removes the merge policy/) === null);
});

it("asks to pick a repository while none is", async () => {
	const page = await componentPage({ as: "admin" });
	await writeCaseProfiles({ app: { ...HOST, repository: "example/app" } });
	page.show(await page.make(WorkflowsKind, { name: "Workflows", input: {} }));
	await page.user.click(await page.screen.findByText("Pick one"));
	await page.user.click(await page.screen.findByText("app (example/app)"));
	await waitFor(() => assert.ok(page.screen.queryByText("Pick one") === null));
});

// The settings page in a real Chromium: a CI profile is picked by name, and the policy shows the target it applies to.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { WorkflowsKind } from "../contract.ts";

it("offers no program to run, and derives the policy's target from the repository", async () => {
	const page = await componentPage({ as: "admin" });
	const thing = await page.make(WorkflowsKind, {
		name: "Workflows",
		input: {
			repository: {
				repository: "example/app",
				checkout: "/srv/app",
				remote: "origin",
				base: "main",
				worktrees: "/srv/runs",
				requiredChecks: ["./scripts/check"],
				ciProfile: "local",
			},
		},
	});
	page.show(thing);
	const base = (await page.screen.findByLabelText("Base branch")) as HTMLInputElement;
	const target = () => document.querySelector("[data-workflows-target]")?.textContent ?? "";
	assert.match(target(), /example\/app#main/);
	assert.equal(((await page.screen.findByLabelText("CI profile")) as HTMLInputElement).value, "local");
	assert.ok(page.screen.queryByLabelText(/command|public key/i) === null, "nothing that says what runs on the host");

	await page.user.clear(base);
	await page.user.type(base, "release");
	await page.user.click(document.querySelector<HTMLElement>("[data-workflows-save-repo]")!);
	await waitFor(() => assert.match(target(), /example\/app#release/));
});

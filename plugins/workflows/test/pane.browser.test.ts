// Page test for the Workflows side pane on a real test Pi in headless Chromium (`openPage`):
// - Opens the Workflows side pane from the session's "+" menu.
// - Verifies the live pane displays: request, each step with its state, exact revisions,
//   step agent button (clicking opens the subagent's tab), CI result with evidence, review findings,
//   the paused "Needs you" part with its answer field, and the Stop button (clicking stops the run).
// - Verifies layout at both desktop and phone widths with no horizontal overflow.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, Request, withTicks } from "@earendil-works/pi-roam/v1";
import { type Browser, DESKTOP, openPage, owner, PHONE, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { standInProvider } from "../../../test-support/stand-in-provider.ts";
import type { MergePolicy, WorkflowRole } from "../contract.ts";
import {
	allMessagesText,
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

async function waitPage(browser: Browser, server: TestServer, expr: string, label: string, timeoutMs = 20_000) {
	const deadline = Date.now() + timeoutMs;
	let last: unknown;
	while (Date.now() < deadline) {
		try {
			last = await browser.evaluate(expr);
			if (last) return last;
		} catch {
			// Navigation or render in progress.
		}
		await new Promise((r) => setTimeout(r, 40));
	}
	throw new Error(
		`Timed out waiting for ${label} (last=${JSON.stringify(last)}, pageErrors=${JSON.stringify(server.pageErrors)})`,
	);
}

it("renders the Workflows side pane from the session menu on desktop and phone, opens a step agent tab, and stops a run", async (t) => {
	const fixture = await createRepoFixture();
	t.after(() => fixture.cleanup());
	let codeAttempt = 0;

	const provider = await standInProvider({
		models: [{ id: "main-model" }, { id: "coder-model" }, { id: "reviewer-model" }],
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
    description: "Pane verification workflow",
    workspace: "git",
    artifacts: { change: "git.commit" },
    steps: [
      { code: { agent: "coder", produces: "change" } },
      { qualify: { action: "ci.qualify", uses: "change", sendBackTo: { failed: "code" }, maxRounds: 3 } },
      { review: { agent: "code-reviewer", checks: "change", sendBackTo: "code", maxRounds: 3 } }
    ]
  },
  request: "Demonstrate pane details for review and CI."
});`,
								},
							},
						],
					};
				}
				return "Started pane workflow.";
			}
			if (req.model === "coder-model") {
				const all = allMessagesText(req);
				if (all.includes("Please add docs note")) {
					return {
						toolCalls: [
							{
								name: "finish_step",
								arguments: { result: "blocked", summary: "Confirm whether docs note goes in README." },
							},
						],
					};
				}
				const round = all.includes("FAIL: expected good in answer.txt") ? 2 : 1;
				if (round > codeAttempt) {
					codeAttempt = round;
					const content = round === 1 ? "bad" : "good";
					return {
						toolCalls: [
							{
								name: "bash",
								arguments: {
									command: `echo "${content}" > answer.txt && git add answer.txt && git commit -m "pane commit ${round}"`,
								},
							},
						],
					};
				}
				return {
					toolCalls: [
						{ name: "finish_step", arguments: { result: "done", summary: `Coder round ${round} done.` } },
					],
				};
			}
			if (req.model === "reviewer-model") {
				return {
					toolCalls: [
						{
							name: "finish_step",
							arguments: { result: "changes", summary: "Please add docs note before merging." },
						},
					],
				};
			}
			return "ok";
		},
	});
	t.after(() => provider.close());

	const opened = await openPage({ as: owner, plugins: [PLUGIN_ROOT], viewport: DESKTOP }, ctx);
	t.after(() => opened.close(ctx));

	const [mainModel, coderModel, reviewerModel] = await provider.addTo(opened.server);
	const policy: MergePolicy = {
		allows: ["repo.merge"],
		requires: [{ receipt: "ci.qualify" }, { review: "code-reviewer", independent: true }],
	};
	const roles: WorkflowRole[] = [
		{ name: "coder", instructions: "Write code.", model: coderModel!, tools: ["bash"] },
		{ name: "code-reviewer", instructions: "Review.", model: reviewerModel!, tools: ["read"] },
	];
	await writeHostProfiles(opened.server, fixture.hostProfiles);
	await configureWorkflowsInGlobal(opened.server, { repository: fixture.repoSettings, policy, roles });

	const pi = await piOf(opened.server);
	const session = await makeWorkflowSession(opened.server, "Pane Session", mainModel!, fixture.checkout);
	await sendToSession(opened.server, session, "Start the pane workflow.", "pane-start-1");

	// Wait until the workflow has CI fail + CI pass + review finding + paused with Inbox request.
	await waitForRuns(
		opened.server,
		session,
		(list) => list[0]?.status === "paused" && list[0].paused?.request !== null,
		"workflow paused with CI evidence and review findings",
		35_000,
	);

	// Open the session in Coding and open Workflows from the session pane's "+" menu.
	await opened.open(`/w/${pi}/${session}?app=pi.coding.app`);
	await waitPage(
		opened.browser,
		opened.server,
		`document.querySelector('[data-coding-add]') !== null`,
		"session pane + menu button",
	);

	await opened.browser.click("[data-coding-add]");
	await waitPage(
		opened.browser,
		opened.server,
		`document.querySelector('[data-coding-add-item="chrisbyboston.workflows.pane"]') !== null`,
		"Workflows menu entry",
	);
	await opened.browser.click('[data-coding-add-item="chrisbyboston.workflows.pane"]');

	// Verify the Workflows side pane renders all required sections including the pane's own answer field.
	await waitPage(
		opened.browser,
		opened.server,
		`document.querySelector('[data-workflows-pane]') !== null && document.querySelector('[data-workflows-answer-input="r1"]') !== null`,
		"Workflows side pane populated with run r1 and its answer field",
	);

	const paneSnapshot = (await opened.browser.evaluate(`(() => {
		const pane = document.querySelector('[data-workflows-pane]');
		const text = pane?.textContent || '';
		return {
			text,
			hasRequest: Boolean(document.querySelector('[data-workflows-request="r1"]')?.textContent?.includes('Demonstrate pane details')),
			hasArtifacts: Boolean(document.querySelector('[data-workflows-artifacts="r1"]')),
			hasCodeStep: Boolean(document.querySelector('[data-workflows-step="r1:code"]')),
			hasQualifyStep: Boolean(document.querySelector('[data-workflows-step="r1:qualify"]')),
			hasReviewStep: Boolean(document.querySelector('[data-workflows-step="r1:review"]')),
			hasCiEvidence: Boolean(document.querySelector('[data-workflows-ci="r1"]')?.textContent?.includes('expected good in answer.txt')),
			hasReviewFindings: Boolean(document.querySelector('[data-workflows-reviews="r1"]')?.textContent?.includes('Please add docs note before merging.')),
			hasNeedsYou: Boolean(document.querySelector('[data-workflows-needs-you="r1"]')?.textContent?.includes('Confirm whether docs note goes in README.')),
			hasStop: Boolean(document.querySelector('[data-workflows-stop="r1"]')),
			hasAgentBtn: Boolean(document.querySelector('[data-workflows-open-agent="r1:code"]')),
			desktopOverflow: pane ? pane.scrollWidth > pane.clientWidth + 1 : true,
		};
	})()`)) as Record<string, unknown>;

	assert.equal(paneSnapshot.hasRequest, true, "shows request");
	assert.equal(paneSnapshot.hasArtifacts, true, "shows exact revisions");
	assert.equal(paneSnapshot.hasCodeStep, true, "shows code step");
	assert.equal(paneSnapshot.hasQualifyStep, true, "shows qualify step");
	assert.equal(paneSnapshot.hasReviewStep, true, "shows review step");
	assert.equal(paneSnapshot.hasCiEvidence, true, "shows CI result with evidence");
	assert.equal(paneSnapshot.hasReviewFindings, true, "shows review findings");
	assert.equal(paneSnapshot.hasNeedsYou, true, "shows what needs you");
	assert.equal(paneSnapshot.hasStop, true, "shows Stop button");
	assert.equal(paneSnapshot.hasAgentBtn, true, "shows step agent button");
	assert.equal(paneSnapshot.desktopOverflow, false, "no horizontal overflow at desktop width");

	// The chat shows the question's own card, and nothing beside it.
	const news = (what: string) =>
		`[...document.querySelectorAll('[data-workflows-news="${what}"]')].map((e) => e.textContent)`;
	await waitPage(
		opened.browser,
		opened.server,
		`document.querySelectorAll('[data-workflows-pause-form="r1"]').length === 1`,
		"the question's card in the chat",
	);
	assert.deepEqual(await opened.browser.evaluate(news("paused")), []);

	// Declining the Inbox question takes the question away, never the pane's answer field.
	const [asking] = await waitForRuns(opened.server, session, () => true, "the paused run");
	const turn = asking!.paused!.turn;
	await opened.server.host.root(
		async (call) => {
			const ref = await call.get(Request, { request: asking!.paused!.request! });
			await withTicks(ref, "respond")!.decline({}, call);
		},
		ctx,
		{ principal: opened.as },
	);
	await opened.browser.type('[data-workflows-answer-input="r1"]', "In the README.");
	await opened.browser.click('[data-workflows-answer-send="r1"]');
	const [asksAgain] = await waitForRuns(
		opened.server,
		session,
		([run]) => run?.paused != null && run.paused.turn > turn && run.paused.request !== null,
		"the answered run to go on, and to ask its next question",
	);
	// With the next question open, the pane's answer settles it in the Inbox too.
	await waitPage(
		opened.browser,
		opened.server,
		`document.querySelector('[data-workflows-answer-input="r1"]')?.value === ""`,
		"an empty field for the next question",
	);
	await opened.browser.type('[data-workflows-answer-input="r1"]', "Still in the README.");
	await opened.browser.click('[data-workflows-answer-send="r1"]');
	await waitForRuns(
		opened.server,
		session,
		([run]) => run?.paused != null && run.paused.turn > asksAgain!.paused!.turn,
		"the second answer to arrive",
	);
	const outcome = await opened.server.host.root(
		async (call) => {
			const ref = await call.get(Request, { request: asksAgain!.paused!.request! });
			return (await withTicks(ref, "view")!.read({}, call)).outcome?.kind;
		},
		ctx,
		{ principal: opened.as },
	);
	assert.equal(outcome, "resolved", "no question is left open in the Inbox");

	// Clicking a step's agent button opens its subagent tab.
	await opened.browser.click('[data-workflows-open-agent="r1:code"]');
	await waitPage(
		opened.browser,
		opened.server,
		`document.querySelector('[data-subagents-pane]') !== null`,
		"step subagent tab opened",
	);

	// Switch back to the Workflows tab in the pane strip and verify phone layout + Stop button.
	const clickedTab = await opened.browser.evaluate(`(() => {
		const tab = [...document.querySelectorAll('[role="tab"], button')].find((el) => el.textContent?.trim() === 'Workflows');
		if (!tab) return false;
		tab.click();
		return true;
	})()`);
	assert.equal(clickedTab, true, "found Workflows tab in strip");
	await waitPage(
		opened.browser,
		opened.server,
		`document.querySelector('[data-workflows-stop="r1"]') !== null`,
		"Stop button visible on Workflows pane",
	);

	// Check phone viewport has no horizontal overflow before clicking Stop.
	await opened.browser.size(PHONE);
	const phoneOverflow = await opened.browser.evaluate(`(() => {
		const pane = document.querySelector('[data-workflows-pane]');
		return pane ? pane.scrollWidth > pane.clientWidth + 1 : true;
	})()`);
	assert.equal(phoneOverflow, false, "no horizontal overflow at phone width");

	// Press Stop in the pane and wait until status updates to Stopped.
	await opened.browser.click('[data-workflows-stop="r1"]');
	await waitPage(
		opened.browser,
		opened.server,
		`document.querySelector('[data-workflows-run="r1"][data-workflows-status="stopped"]') !== null`,
		"run status transitions to stopped after pressing Stop",
	);
	await opened.browser.size(DESKTOP);
	// One message, with what the cleanup left behind.
	await waitPage(
		opened.browser,
		opened.server,
		`${news("stopped")}.some((text) => text.includes("was kept, because it is not merged"))`,
		"the chat to say it was stopped",
	);
	assert.equal(((await opened.browser.evaluate(news("stopped"))) as string[]).length, 1);
	assert.deepEqual(opened.browser.errors, [], "no browser errors");
	assert.deepEqual(opened.server.pageErrors, [], "no page errors");
});

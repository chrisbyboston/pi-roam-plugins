// Headless Chromium: a person adds a Slack account in a project's Settings, saves Client ID and Client Secret,
// clicks Sign in with Slack, completes OAuth against the stand-in server, verifies no secrets appear in the DOM,
// and signs out.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { DESKTOP, openPage, owner, PHONE, SHOTS, targetPath } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { AccountKind } from "../contract.ts";
import { DOTTEREL, standInSlack, TOKENS } from "./stand-in-slack.ts";

const ctx = BACKGROUND_CONTEXT;

for (const [name, viewport] of [
	["desktop", DESKTOP],
	["phone", PHONE],
] as const)
	test(`browser e2e: a project gets a Slack account in its Settings, signed in via OAuth and signed out (${name})`, async () => {
		const slack = await standInSlack();
		const opened = await openPage({ plugins: plugins("slack-mcp"), as: owner, viewport }, ctx);
		try {
			const { server, browser } = opened;
			const shot = (what: string) => browser.screenshot(join(SHOTS, `slack-mcp-${name}-${what}.png`));
			const pi = await piOf(server);
			const by = { kind: "person", person: await ownerOf(server) } as const;
			const { workspace } = await server.host.root(async (root) => {
				const made = { workspace: pi, name: "Dotterel", input: { folder: server.home }, by };
				return makeWorkspace(await root.get(Things, {}), Project, made, root);
			}, ctx);
			const settings = targetPath([pi, workspace], { kind: "workspace", workspace }, { kind: "settings" });
			await opened.open(settings);
			await browser.click("[data-things-new-here]");
			await browser.click(`[data-things-make="${AccountKind.name}"]`);
			await browser.wait(`document.querySelector('[data-slack-state="needsApp"]') !== null`);
			await browser.wait(`document.querySelector('[data-slack-copy-manifest]') !== null`);
			await shot("needs-app");

			await browser.type("[data-slack-client-id]", DOTTEREL.clientId);
			await browser.type("[data-slack-client-secret]", DOTTEREL.secret);
			await browser.click("[data-slack-save-app]");
			await browser.wait(`document.querySelector('[data-slack-state="signedOut"]') !== null`);
			await browser.wait(`document.querySelector('[data-slack-client-secret]')?.value === ""`);
			assert.equal(
				await browser.evaluate(`document.documentElement.outerHTML.includes("${DOTTEREL.secret}")`),
				false,
			);

			await browser.evaluate(`(() => {
				window.__openedSlackAuthUrl = "";
				window.open = () => ({ opener: null, close() {}, location: { set href(u) { window.__openedSlackAuthUrl = u; } } });
			})()`);
			await browser.click("[data-slack-sign-in]");
			await browser.wait(
				`window.__openedSlackAuthUrl && window.__openedSlackAuthUrl.includes('/oauth/v2_user/authorize')`,
			);
			const authHref = await browser.evaluate(`window.__openedSlackAuthUrl`);
			assert.equal(typeof authHref, "string");
			// Complete the OAuth redirect against the stand-in server just as the popup tab does.
			const callbackRes = await fetch(authHref as string, { redirect: "follow" });
			assert.equal(callbackRes.status, 200);

			await browser.wait(`document.querySelector('[data-slack-account="chris"]') !== null`);
			await browser.wait(
				`document.querySelector('[data-slack-workspace="T0DOTTER1"]')?.textContent.includes("Dotterel")`,
			);
			assert.equal(
				await browser.evaluate(
					`${JSON.stringify([DOTTEREL.secret, ...TOKENS])}.some((s) => document.documentElement.outerHTML.includes(s) || [...document.querySelectorAll("input")].some((el) => el.value.includes(s)))`,
				),
				false,
			);
			await shot("signed-in");

			await browser.click("[data-slack-sign-out]");
			await browser.wait(`document.querySelector('[data-slack-state="signedOut"]') !== null`);
			await opened.open(settings);
			await browser.wait(
				`["Slack account", "slack"].every((label) => [...document.querySelectorAll("[data-things-row]")].some((row) => row.textContent.startsWith(label) && !row.textContent.includes("from Global")))`,
			);
			assert.deepEqual(server.errors, []);
			assert.deepEqual(server.pageErrors, []);
			assert.deepEqual(browser.errors, []);
		} finally {
			await opened.close(ctx);
			await slack.close();
		}
	});

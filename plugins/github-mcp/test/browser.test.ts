// Headless Chromium: an admin signs in to GitHub in Settings with a token, sees whose it is and why a wrong one isn't
// taken, and signs out. The page never holds the token once it is sent.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { DESKTOP, openPage, owner, PHONE, SHOTS, targetPath } from "@earendil-works/pi-roam/v1/testing";
import { piOf, plugins } from "../../../test-support/chats.ts";
import { accountThing, standInGitHub, TOKEN } from "./stand-in-github.ts";

const ctx = BACKGROUND_CONTEXT;
const FIELD = "[data-github-token]";
const account = (login: string) => `document.querySelector('[data-github-account="${login}"]') !== null`;

for (const [name, viewport] of [
	["desktop", DESKTOP],
	["phone", PHONE],
] as const)
	test(`browser e2e: signing in to GitHub in Settings, and out (${name})`, async () => {
		const github = await standInGitHub();
		const opened = await openPage({ plugins: plugins("github-mcp"), as: owner, viewport }, ctx);
		try {
			const { server, browser } = opened;
			const shot = (what: string) => browser.screenshot(join(SHOTS, `github-mcp-${name}-${what}.png`));
			const pi = await piOf(server);
			const thing = await accountThing(server);
			await opened.open(targetPath([pi], { kind: "thing", workspace: pi, thing }, { kind: "settings" }));
			await browser.wait(account(""));
			await browser.wait(
				`document.querySelector('a[href^="https://github.com/settings/personal-access-tokens/new"]') !== null`,
			);
			await shot("signed-out");

			await browser.type(FIELD, "github_pat_nobody");
			await browser.click("[data-github-sign-in]");
			await browser.wait(`document.body.textContent.includes("GitHub refused that token")`);
			assert.equal(await browser.evaluate(account("")), true);
			await shot("refused");

			await browser.reload();
			await browser.type(FIELD, TOKEN);
			await browser.enter();
			await browser.wait(account("octocat"));
			await browser.wait(`document.querySelector("[data-github-expires]")?.textContent.includes("2027")`);
			await browser.wait(`document.querySelector("[data-github-sign-in]") === null`);
			assert.equal(
				await browser.evaluate(
					`document.documentElement.outerHTML.includes("${TOKEN}") || [...document.querySelectorAll("input")].some((one) => one.value.includes("${TOKEN}"))`,
				),
				false,
			);
			await shot("signed-in");

			await browser.click("[data-github-sign-out]");
			await browser.wait(account(""));
			assert.deepEqual(server.errors, []);
			assert.deepEqual(server.pageErrors, []);
			assert.deepEqual(browser.errors, []);
		} finally {
			await opened.close(ctx);
			await github.close();
		}
	});

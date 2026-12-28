// Headless Chromium: a person adds a GitHub account to a project in its Settings, signs in with a token, sees whose it is
// and why a wrong one isn't taken, and signs out. The page never holds the token once it is sent.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { DESKTOP, openPage, owner, PHONE, SHOTS, targetPath } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { AccountKind } from "../contract.ts";
import { standInGitHub, TOKEN } from "./stand-in-github.ts";

const ctx = BACKGROUND_CONTEXT;
const FIELD = "[data-github-token]";
const account = (login: string) => `document.querySelector('[data-github-account="${login}"]') !== null`;

for (const [name, viewport] of [
	["desktop", DESKTOP],
	["phone", PHONE],
] as const)
	test(`browser e2e: a project gets a GitHub account in its Settings, signed in and out (${name})`, async () => {
		const github = await standInGitHub();
		const opened = await openPage({ plugins: plugins("github-mcp"), as: owner, viewport }, ctx);
		try {
			const { server, browser } = opened;
			const shot = (what: string) => browser.screenshot(join(SHOTS, `github-mcp-${name}-${what}.png`));
			const pi = await piOf(server);
			const by = { kind: "person", person: await ownerOf(server) } as const;
			const { workspace } = await server.host.root(async (root) => {
				const made = { workspace: pi, name: "Kestrel", input: { folder: server.home }, by };
				return makeWorkspace(await root.get(Things, {}), Project, made, root);
			}, ctx);
			const settings = targetPath([pi, workspace], { kind: "workspace", workspace }, { kind: "settings" });
			await opened.open(settings);
			await browser.click("[data-things-new-here]");
			await browser.click(`[data-things-make="${AccountKind.name}"]`);
			await browser.wait(account(""));
			await browser.wait(
				`document.querySelector('a[href^="https://github.com/settings/personal-access-tokens/new"]') !== null`,
			);
			await shot("signed-out");

			await browser.type(FIELD, "github_pat_nobody");
			await browser.click("[data-github-sign-in]");
			await browser.wait(`document.body.textContent.includes("GitHub refused that token")`);
			assert.equal(await browser.evaluate(account("")), true);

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
			// The project lists the account and its MCP server as its own.
			await opened.open(settings);
			await browser.wait(
				`["GitHub account", "github"].every((name) => [...document.querySelectorAll("[data-things-row]")].some((row) => row.textContent.startsWith(name) && !row.textContent.includes("from Global")))`,
			);
			await shot("project");
			assert.deepEqual(server.errors, []);
			assert.deepEqual(server.pageErrors, []);
			assert.deepEqual(browser.errors, []);
		} finally {
			await opened.close(ctx);
			await github.close();
		}
	});

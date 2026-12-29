// Headless Chromium E2E test for Provider Usage:
// Verifies the title bar chip displays the tightest remaining %, clicking it opens the Provider Usage
// modal showing windows, extra usage and prepaid balances, Escape closes it, and ⌘K opens it.

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT,
	callerKeyOf,
	type PersonId,
	sessionOf,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { CredentialSignIn, flowOf } from "@earendil-works/pi-roam/v1/auth";
import { builtInKindOf, CompatibleKind, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { openPage, type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";

const ctx = BACKGROUND_CONTEXT;
const OPENROUTER_KEY = "sk-or-v1-browser-test-key";
const GOOGLE_KEY = "AIza-browser-test-key";

async function addApiKeyProvider(
	server: TestServer,
	person: PersonId,
	providerType: string,
	name: string,
	apiKey: string,
) {
	const Kind = providerType === "compatible" ? CompatibleKind : builtInKindOf(providerType)!;
	const pi = await piOf(server);
	const client = await server.client({ kind: "person", person, name: "Owner" }, ctx);
	return await client.root(async (asOwner) => {
		const signIn = await asOwner.get(CredentialSignIn, {});
		try {
			const attempt = await signIn.start({ flow: flowOf(Kind), method: "api_key" }, asOwner);
			const asked = await until(
				signIn.attempt,
				(a) =>
					a !== null &&
					a.attempt === attempt &&
					(a.status === "done" || (a.status === "working" && a.prompt !== null)),
				within(`${providerType} credential sign-in prompt`, asOwner),
			);
			assert.ok(asked !== undefined && asked !== null);
			if (asked.status === "working" && asked.prompt !== null) {
				await signIn.answer({ prompt: asked.prompt.prompt, value: apiKey }, asOwner);
			}
			const finished = await until(
				signIn.attempt,
				(a) => a !== null && a.attempt === attempt && a.status !== "working",
				within(`${providerType} credential sign-in completion`, asOwner),
			);
			assert.equal(finished?.status, "done");
			const ws = await asOwner.get(Workspace, { workspace: pi });
			try {
				return (
					await ws.makeThing!(
						{
							kind: Kind.name,
							name,
							input:
								providerType === "compatible"
									? {
											attempt,
											connection: { api: "openai-completions", baseUrl: "https://api.refuseless.com/v1" },
										}
									: { attempt },
						},
						asOwner,
					)
				).thing;
			} finally {
				ws.release();
			}
		} finally {
			signIn.release();
		}
	}, ctx);
}

test("browser e2e: usage stays beside the account on desktop, phone and Duo; chip and command open the modal", async () => {
	let asked = 0;
	const mockUpstream = createServer((req, res) => {
		if (req.url === "/api/v1/key") {
			asked += 1;
			res.writeHead(200, { "content-type": "application/json" }).end(
				JSON.stringify({
					data: {
						label: "browser-test-key",
						limit: 50,
						limit_remaining: 9,
						limit_reset: "monthly",
						usage: 41,
						usage_daily: 3.25,
						usage_monthly: 41,
						is_free_tier: false,
					},
				}),
			);
			return;
		}
		res.writeHead(404).end();
	});
	await new Promise<void>((resolve) => mockUpstream.listen(0, "127.0.0.1", resolve));
	const port = (mockUpstream.address() as AddressInfo).port;
	process.env.PI_ROAM_PROVIDER_USAGE_TEST_ORIGINS = JSON.stringify({
		openrouter: `http://127.0.0.1:${port}`,
	});

	const oldPath = process.env.PATH;
	const opened = await openPage(
		{
			plugins: plugins("provider-usage"),
			as: async (server) => ({ kind: "person", person: await ownerOf(server), name: "Owner" }),
			viewport: { width: 1280, height: 900, phone: false },
		},
		ctx,
	);
	try {
		const { server, browser } = opened;
		const owner = await ownerOf(server);
		const router = await addApiKeyProvider(server, owner, "openrouter", "OpenRouter", OPENROUTER_KEY);
		const provider = await addApiKeyProvider(server, owner, "google", "Google", GOOGLE_KEY);
		const compatible = await addApiKeyProvider(server, owner, "compatible", "Refuseless", "private-compatible-key");
		// Exercise the real server binding and CUA transport without a network or Chromium login.
		const bin = join(server.dataDir, "test-bin");
		await mkdir(bin);
		await writeFile(
			join(bin, "cua-desktop"),
			`#!/bin/sh
[ "$*" = "reserve personal-provider-usage cua sb exec --embedded -i --user cua direct:127.0.0.1:43174 -- desktop-env /usr/bin/python3 -I /home/cua/pi-dashboards.py" ] || exit 3
input=$(cat)
if [ "$input" = '{"site":"refuseless","email":"me@example.org"}' ]; then
 echo '{"balanceCents":2345,"monthCents":123}'
 exit 0
fi
[ "$input" = '{"email":"test@example.org","billing":"ABC123-123ABC-123456","project":"test-project"}' ] || exit 4
echo '{"balanceCents":4250,"autoReload":true,"monthly":{"spentCents":9000,"capCents":10000,"resetsAt":${Date.now() + 86400000}}}'
`,
			{ mode: 0o700 },
		);
		process.env.PATH = `${bin}:${oldPath}`;
		await writeFile(
			join(server.dataDir, "provider-usage-refuseless.json"),
			JSON.stringify({ provider: compatible, space: "direct:127.0.0.1:43174", email: "me@example.org" }),
		);
		await writeFile(
			join(server.dataDir, "provider-usage-google.json"),
			JSON.stringify({
				provider,
				space: "direct:127.0.0.1:43174",
				email: "test@example.org",
				billing: "ABC123-123ABC-123456",
				project: "test-project",
			}),
		);

		await opened.open(`/w/${await piOf(server)}?app=pi.home.app`);

		// Wait for the title bar chip to render the tightest remaining % (Google project cap: 10%, severity="warn").
		await browser.wait(`document.querySelector("[data-provider-usage-chip-pct]")?.textContent === "10%"`);
		const severity = await browser.evaluate<string | null>(
			`document.querySelector("[data-provider-usage-chip]")?.getAttribute("data-severity") ?? null`,
		);
		assert.equal(severity, "warn");

		async function checkBar(width: number, rightInset = 0) {
			const end = '[data-title-bar-slot="end"]';
			await browser.wait(`document.querySelector('${end} [data-provider-usage-chip-pct]')?.textContent === "10%"`);
			assert.equal(await browser.evaluate(`document.querySelectorAll('[data-provider-usage-chip]').length`), 1);
			const chip = await browser.box(`${end} [data-provider-usage-chip]`);
			const account = await browser.box(`${end} [data-account]`);
			assert.ok(chip.x >= 0 && chip.width > 0 && chip.x + chip.width <= account.x);
			const gap = width - account.x - account.width;
			assert.ok(account.width > 0 && gap >= rightInset && gap <= Math.max(32, rightInset), `right gap: ${gap}`);
		}
		await checkBar(1280);

		// Click the chip -> opens the Provider Usage modal with OpenRouter card + Google balance and monthly project cap.
		await browser.click("[data-provider-usage-chip]");
		await browser.wait(`document.querySelector("[data-provider-usage-modal]") !== null`);
		await browser.wait(`document.querySelector('[data-provider-usage-card="openrouter"]') !== null`);
		const modalText = await browser.text("[data-provider-usage-modal]");
		assert.match(modalText, /OpenRouter/);
		assert.match(modalText, /18% left/);
		assert.match(modalText, /Today \$3\.25/);
		assert.match(modalText, /Prepaid balance/i);
		assert.match(modalText, /\$42\.50 remaining · Auto-reload on/);
		assert.match(modalText, /\$90\.00 of \$100\.00 used · \$10\.00 left/);
		assert.match(modalText, /10% left/);
		assert.doesNotMatch(modalText, /test@example|ABC123/);
		assert.match(modalText, /Google/);
		assert.match(modalText, /Refuseless Billing/);
		assert.match(modalText, /\$23\.45 remaining · Spent this month: \$1\.23/);
		assert.doesNotMatch(modalText, /me@example|private-compatible-key/);

		// Refresh asks the provider again (pressed until the cache's gap between refreshes is over).
		const before = asked;
		for (let tries = 0; asked === before && tries < 30; tries += 1) {
			await browser.click("[data-provider-usage-refresh]");
			await sleep(500);
		}
		assert.ok(asked > before, "Refresh asked OpenRouter again");

		// Close with Escape.
		await browser.escape();
		await browser.wait(`document.querySelector("[data-provider-usage-modal]") === null`);

		// Open again via Command Menu on the Coding app (also confirms the chip renders there).
		await opened.open(`/w/${await piOf(server)}?app=pi.coding.app`);
		await browser.wait(`document.querySelector("[data-provider-usage-chip-pct]")?.textContent === "10%"`);
		await checkBar(1280);
		await browser.click("[data-command-menu-button]");
		await browser.wait(`document.querySelector("[data-command-menu] input") !== null`);
		await browser.type("[data-command-menu] input", "provider usage");
		await browser.wait(`document.querySelector("[data-command-row]")?.textContent.includes("Provider usage")`);
		await browser.enter();
		await browser.wait(`document.querySelector("[data-provider-usage-modal]") !== null`);

		await browser.size({ width: 320, height: 720, phone: true });
		await opened.open(`/w/${await piOf(server)}?app=pi.coding.app`);
		await browser.wait(`document.querySelector('[data-standalone-phone-bar]') !== null`);
		await checkBar(320);

		// A real session and its composer, with two different quotas. Never send a model request.
		await browser.size({ width: 1280, height: 900, phone: false });
		const workspace = await piOf(server);
		const { chat, other, gemini } = await server.host.root(async (root) => {
			const offered = await root.get(SessionModels, { workspace, agents: "new" });
			await until(offered.complete, (complete) => complete, within("session model catalog to load", root));
			const rows = await withTicks(offered, "worker")!.list({}, root);
			const initial = rows.find((row) => row.provider === router)!;
			const google = rows.find((row) => row.provider === provider)!;
			const model = { provider: initial.provider, model: initial.models[0]!.model, thinking: "off" as const };
			const make = async (name: string) =>
				sessionOf(
					(
						await makeWorkspace(
							await root.get(Things, {}),
							SessionWorkspace,
							{
								workspace,
								name,
								by: { kind: "person", person: owner },
								input: { shared: true, model, location: null, nameFromFirstMessage: false },
							},
							root,
						)
					).workspace,
				);
			return {
				chat: await make("Usage scope"),
				other: await make("Other chat"),
				gemini: { ...model, provider: google.provider, model: google.models[0]!.model },
			};
		}, ctx);
		await opened.open(`/w/${workspace}/${chat}?app=pi.coding.app`);
		const routerShown = `document.querySelector('[data-provider-usage-chip-pct]')?.textContent === '18%'`;
		await browser.wait(routerShown);
		// Change the saved choice exactly as the composer does, without reloading the page.
		await server.host.root(async (root) => {
			const callerKey = callerKeyOf({ kind: "person", person: owner });
			const access = await root.get(SessionAccess, { session: chat, callerKey });
			const agent = await root.get(AgentKind.contract, { workspace: chat, thing: access.answer.value!.agentThing });
			await withTicks(agent, "configure")!.setModel({ conversation: ROOT_MAIN, model: gemini }, root);
		}, ctx);
		await browser.wait(`document.querySelector('[data-provider-usage-chip] [data-provider-mark="google"]') !== null`);
		await checkBar(1280);
		await browser.click(`[data-coding-row="${other}"]`);
		await browser.wait(routerShown);
		await browser.click(`[data-coding-row="${chat}"]`);
		await checkBar(1280);
		await browser.click("[data-provider-usage-chip]");
		await browser.wait(
			`document.querySelector('[data-provider-usage-card]')?.textContent.includes('Google · This chat')`,
		);
		assert.match(await browser.text("[data-provider-usage-modal]"), /OpenRouter/);

		// Reproduce Duo's native bridge, including its zero-width titlebarArea and right camera inset.
		await browser.size({ width: 940, height: 660, phone: true });
		await browser.call("Page.addScriptToEvaluateOnNewDocument", {
			source: `window.webkit = { messageHandlers: { piHost: { postMessage(message) {
				if (message.kind !== 'hello') return;
				const style = document.createElement('style');
				style.id = 'roam-duo-native-overrides';
				document.head.append(style);
				const values = { titlebarArea: { x: 0, y: 0, width: 0, height: 0 },
					insets: { top: 0, right: 60, bottom: 0, left: 0 }, regions: [] };
				queueMicrotask(() => window.dispatchEvent(new CustomEvent('pi-host', { detail: {
					kind: 'hello', version: 1, sequence: 1, capabilities: [], values
				} })));
			} } } };`,
		});
		await opened.open(`/w/${workspace}/${chat}?app=pi.coding.app`);
		await browser.wait(`document.documentElement.style.getPropertyValue('--titlebar-area-width') === '0px'`);
		await checkBar(940, 60);
		assert.ok((await browser.text('[data-title-bar-slot="end"] [data-account]')).trim());
		assert.equal(await browser.evaluate(`document.querySelector('[data-title-bar-more]')?.offsetWidth ?? 0`), 0);
		await browser.click("[data-provider-usage-chip]");
		await browser.wait(`document.querySelector('[data-provider-usage-modal]') !== null`);

		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		process.env.PATH = oldPath;
		delete process.env.PI_ROAM_PROVIDER_USAGE_TEST_ORIGINS;
		await opened.close(ctx);
		mockUpstream.close();
	}
});

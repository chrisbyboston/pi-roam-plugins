// Headless Chromium E2E test for Provider Usage:
// Verifies each chat's message box shows the tightest remaining % of the model that chat is on, also with two side by side
// and on a narrow phone, pressing it opens the Provider Usage modal on that chat, and ⌘K opens the modal anywhere, showing
// windows, extra usage and prepaid balances.

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT,
	callerKeyOf,
	type PersonId,
	type SessionId,
	sessionOf,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { CredentialSignIn, flowOf } from "@earendil-works/pi-roam/v1/auth";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { builtInKindOf, CompatibleKind, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { openPage, type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { FixtureWorker } from "../../../test-support/subagent-fixture/contract.ts";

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

test("browser e2e: each chat shows the usage of its own model; its chip and the command open the modal", async () => {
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
			plugins: [
				...plugins("provider-usage"),
				resolve(import.meta.dirname, "../../../test-support/subagent-fixture"),
			],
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

		// Usage belongs to a chat: nothing of it in the title bar, on Home or in Coding. The command opens it anywhere.
		const commandMenu = async () => {
			await browser.click("[data-command-menu-button]");
			await browser.wait(`document.querySelector("[data-command-menu] input") !== null`);
			await browser.type("[data-command-menu] input", "provider usage");
			await browser.wait(`document.querySelector("[data-command-row]")?.textContent.includes("Provider usage")`);
			await browser.enter();
			await browser.wait(`document.querySelector("[data-provider-usage-modal]") !== null`);
		};
		const chips = (within = "") => `document.querySelectorAll('${within} [data-provider-usage-chip]').length`;
		await browser.wait(`document.querySelector("[data-title-bar] [data-account]") !== null`);
		assert.equal(await browser.evaluate(chips()), 0);
		await opened.open(`/w/${await piOf(server)}?app=pi.coding.app`);
		await commandMenu();
		assert.equal(await browser.evaluate(chips()), 0, "none in a new chat's message box either");

		// The modal shows the OpenRouter card and Google's balance and monthly project cap.
		await browser.wait(`document.querySelector('[data-provider-usage-card="openrouter"]') !== null`);
		await browser.wait(
			`document.querySelector("[data-provider-usage-modal]").textContent.includes("Refuseless Billing")`,
		);
		await browser.wait(
			`document.querySelector("[data-provider-usage-modal]").textContent.includes("Prepaid balance")`,
		);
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

		// A real session and its composer, with two different quotas. Never send a model request.
		const workspace = await piOf(server);
		const { chat, other, onRouter, gemini } = await server.host.root(async (root) => {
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
				onRouter: model,
				gemini: { ...model, provider: google.provider, model: google.models[0]!.model },
			};
		}, ctx);
		const setModel = (session: SessionId, conversation: ConversationKey, model: ModelChoice) =>
			server.host.root(async (root) => {
				const callerKey = callerKeyOf({ kind: "person", person: owner });
				const access = await root.get(SessionAccess, { session, callerKey });
				const agent = await root.get(AgentKind.contract, {
					workspace: session,
					thing: access.answer.value!.agentThing,
				});
				await withTicks(agent, "configure")!.setModel({ conversation, model }, root);
			}, ctx);
		const shows = (within: string, kind: string, percentage: string) =>
			browser.wait(`(() => {
				const found = document.querySelectorAll('${within} [data-composer-footer] [data-provider-usage-chip]');
				return found.length === 1 && found[0].querySelector('[data-provider-mark="${kind}"]') !== null &&
					found[0].querySelector('[data-provider-usage-chip-pct]')?.textContent === '${percentage}';
			})()`);
		/** The chip is whole in the footer's row, over nothing of it, and the footer no wider than its place. */
		const fits = async () => {
			const found = await browser.evaluate<{ over: string[]; wide: number; page: number }>(`(() => {
				const footer = document.querySelector('[data-composer-footer]');
				const chip = footer.querySelector('[data-provider-usage-chip]');
				const at = chip.getBoundingClientRect();
				const over = [...footer.querySelectorAll('button')].filter((one) => one !== chip).filter((one) => {
					const box = one.getBoundingClientRect();
					return box.width > 0 && box.left < at.right - 1 && at.left < box.right - 1 && box.top < at.bottom - 1 && at.top < box.bottom - 1;
				}).map((one) => one.outerHTML.slice(0, 120));
				if (at.left < 0 || at.right > innerWidth) over.push('the edge');
				return { over, wide: footer.scrollWidth - footer.clientWidth, page: document.documentElement.scrollWidth - innerWidth };
			})()`);
			assert.deepEqual(found.over, []);
			assert.ok(found.wide <= 8 && found.page <= 0, JSON.stringify(found));
		};

		// A chat's message box shows the usage of the model that chat is on, and follows a change of it without a reload.
		await opened.open(`/w/${workspace}/${chat}?app=pi.coding.app`);
		await shows("", "openrouter", "18%");
		await fits();
		await setModel(chat, ROOT_MAIN, gemini);
		await shows("", "google", "10%");
		assert.equal(
			await browser.evaluate(`document.querySelector("[data-provider-usage-chip]").getAttribute("data-severity")`),
			"warn",
		);
		await browser.click(`[data-coding-row="${other}"]`);
		await shows("", "openrouter", "18%");
		assert.equal(await browser.evaluate(chips("[data-title-bar]")), 0);

		// Two conversations side by side on different models: each message box shows its own, whichever is addressed, and
		// a press opens the modal on the one pressed.
		const helper = await server.host.root(async (root) => {
			const conversation = await (await root.get(FixtureWorker, { session: chat })).makeConversation({}, root);
			const callerKey = callerKeyOf({ kind: "person", person: owner });
			const access = await root.get(SessionAccess, { session: chat, callerKey });
			const agent = await root.get(AgentKind.contract, { workspace: chat, thing: access.answer.value!.agentThing });
			await withTicks(agent, "spawn")!.addAgent(
				{ conversation, name: "helper", model: onRouter, location: null },
				root,
			);
			return conversation;
		}, ctx);
		const pane = `[data-subagents-pane="${helper}"]`;
		const beside = `[data-composer]:not(${pane} *)`;
		await browser.size({ width: 1600, height: 900, phone: false });
		await opened.open(`/w/${workspace}/${chat}/-/~side/pi.subagents.pane/${helper}?app=pi.coding.app`);
		await shows(pane, "openrouter", "18%");
		await shows(beside, "google", "10%");
		assert.equal(await browser.evaluate(chips()), 2);
		const marked = (name: string) =>
			browser.wait(`(() => {
				const cards = [...document.querySelectorAll('[data-provider-usage-card]')].map((card) => card.textContent);
				return cards[0]?.includes('${name} · This chat') && cards.filter((text) => text.includes('This chat')).length === 1;
			})()`);
		await browser.click(`${beside} [data-provider-usage-chip]`);
		await marked("Google");
		await browser.escape();
		await browser.wait(`document.querySelector("[data-provider-usage-modal]") === null`);
		await browser.click(`${pane} [data-provider-usage-chip]`);
		await marked("OpenRouter");
		await browser.escape();
		await browser.wait(`document.querySelector("[data-provider-usage-modal]") === null`);

		// On the narrowest phone it fits. With the keyboard up the row goes with it, leaving no gap; both come back.
		await browser.size({ width: 320, height: 720, phone: true });
		await opened.open(`/w/${workspace}/${chat}?app=pi.coding.app`);
		await shows("", "google", "10%");
		await fits();
		const footer = `document.querySelector('[data-composer-footer]').getBoundingClientRect().height`;
		/** The room below the field with the keyboard up: the 6px Pi keeps there. */
		const room = `(() => {
			const [panel, field] = ['[data-composer]', '[data-composer-field]'].map((at) => document.querySelector(at).getBoundingClientRect().bottom);
			return Math.round(panel - field);
		})()`;
		const standsOnKeyboard = async () => {
			await browser.click("[data-message]");
			await browser.size({ width: 320, height: 400, phone: true });
			await browser.wait(`document.querySelector('[data-composer][data-keyboard-up]') !== null`);
			await browser.wait(`${footer} === 0`);
			assert.equal(await browser.evaluate(room), 6);
			await browser.size({ width: 320, height: 720, phone: true });
			await browser.wait(`${footer} > 0`);
		};
		await standsOnKeyboard();
		await shows("", "google", "10%");
		// Also a new chat's, which has no usage to show.
		await opened.open(`/w/${workspace}?app=pi.coding.app`);
		await browser.wait(`document.querySelector('[data-composer-footer] [data-providers-model-trigger]') !== null`);
		await standsOnKeyboard();

		assert.deepEqual(server.errors, []);
		assert.deepEqual(server.pageErrors, []);
	} finally {
		process.env.PATH = oldPath;
		delete process.env.PI_ROAM_PROVIDER_USAGE_TEST_ORIGINS;
		await opened.close(ctx);
		mockUpstream.close();
	}
});

// roam-test: server plugins/session-watchdog/test/notice-stand-in-server.ts
// Browser component tests for Session Watchdog's running command notices under a session's composer.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EpochMs, type PluginName, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import {
	Composer,
	type SessionSide,
	SessionSideProvider,
	StepsPane,
	type StepsSpot,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { useState } from "react";
import { RunningCommands, WatchdogClock } from "../command-notice.tsx";
import { Commands, GUIDANCE_MAX, type RunningCommand } from "../contract.ts";
import {
	configureStandIn,
	resetStandIn,
	setStandInCommands,
	setStandInTicks,
	standInCalls,
} from "./notice-stand-in.node.ts";

const BY = { kind: "plugin", plugin: "pi.testing" as PluginName } as const;
const CONVERSATION: ConversationKey = ROOT_CONVERSATION;
const NOW = 1_700_000_000_000;
const ts = (ms: number): EpochMs => ms as EpochMs;
const noop = () => {};

function cmd(overrides: Partial<RunningCommand> & { readonly task: number }): RunningCommand {
	return {
		toolCall: `call-${overrides.task}`,
		command: "npm run test -- --watch",
		startedAt: ts(NOW - 2 * 60_000),
		quietSince: null,
		...overrides,
	};
}

async function makeSession(page: ComponentPage): Promise<SessionId> {
	const ws = await page.things.makeWorkspace({
		kind: SessionWorkspace.name,
		workspace: page.team,
		name: "Watchdog test",
		input: {},
		by: BY,
	});
	return sessionOf(ws);
}

describe("running command notices", () => {
	it("draws nothing for a fresh command and hides the composer below slot", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [cmd({ task: 1, startedAt: ts(NOW - 15_000), quietSince: null })],
		});

		page.render(
			<WatchdogClock value={() => NOW}>
				<Composer
					draft={`draft-${session}`}
					send={async () => {}}
					slots={["below"]}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		assert.ok(document.querySelector("[data-watchdog-commands]") === null, "nothing drawn for fresh command");
		const below = document.querySelector("[data-composer-below]");
		assert.ok(below !== null, "composer below container exists");
		assert.equal(getComputedStyle(below).display, "none", "empty below slot hides cleanly");
		assert.equal(below.getBoundingClientRect().height, 0, "empty below slot takes no space");

		// Prove the same live Commands hold was actually bound: once a command reaches 60 s, the slot shows it.
		await setStandInCommands(session, [cmd({ task: 1, startedAt: ts(NOW - 60_000), quietSince: null })]);
		await waitFor(() => assert.ok(document.querySelector('[data-watchdog-quiet-line="1"]') !== null));
		assert.notEqual(getComputedStyle(below).display, "none", "below slot opens once a command becomes visible");

		// Outside a session composer (no session / conversation): draws nothing.
		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands focus={noop} insert={noop} where={{ workspace: page.team }} />
			</WatchdogClock>,
		);
		await page.loaded();
		assert.ok(document.querySelector("[data-watchdog-commands]") === null, "nothing drawn outside a session");
	});

	it("shows a quiet single line for a command running at least 60 s with output", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [cmd({ task: 7, command: "cargo build --release\n--all-targets", startedAt: ts(NOW - 2 * 60_000) })],
		});

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		const row = document.querySelector('[data-watchdog-quiet-line="7"]');
		assert.ok(row !== null, "quiet line rendered");
		assert.ok(document.querySelector("[data-watchdog-warning]") === null, "no warning notice");
		assert.equal(row.querySelector("code")?.textContent, "cargo build --release --all-targets");
		await page.screen.findByText("Running for 2 min");
		await page.screen.findByRole("button", { name: "Interrupt" });
		const list = document.querySelector("[data-watchdog-commands]")!;
		assert.equal(list.scrollHeight, list.clientHeight, "one line has nothing to scroll");
		assert.equal(list.scrollWidth, list.clientWidth, "nor sideways");
	});

	it("shows a warning notice for quiet commands (including under 60 s) and wires Inspect", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [
				cmd({
					task: 11,
					toolCall: "tc-11",
					command: "pytest tests/integration",
					startedAt: ts(NOW - 12 * 60_000),
					quietSince: ts(NOW - 10 * 60_000),
				}),
				cmd({
					task: 12,
					toolCall: "tc-12",
					command: "sleep 30",
					startedAt: ts(NOW - 25_000),
					quietSince: ts(NOW - 15_000),
				}),
			],
		});

		const opened: StepsSpot[] = [];
		const side: SessionSide = {
			area: "test-area",
			open: ((entry: unknown, value?: unknown) => {
				if (entry === StepsPane && value !== undefined) opened.push(value as StepsSpot);
			}) as SessionSide["open"],
		};

		page.render(
			<WatchdogClock value={() => NOW}>
				<SessionSideProvider value={side}>
					<RunningCommands
						focus={noop}
						insert={noop}
						where={{ workspace: session, session, conversation: CONVERSATION }}
					/>
				</SessionSideProvider>
			</WatchdogClock>,
		);
		await page.loaded();

		await page.screen.findByText("Command running for 12 min");
		await page.screen.findByText("No output for 10 min");
		await page.screen.findByText("pytest tests/integration");
		// Quiet before 60 s shows seconds.
		await page.screen.findByText("Command running for 25 sec");
		await page.screen.findByText("No output for 15 sec");

		const firstWarning = document.querySelector('[data-watchdog-warning="11"]');
		assert.ok(firstWarning !== null, "first warning present");
		const inspectBtn = firstWarning.querySelector("[data-watchdog-inspect]");
		assert.ok(inspectBtn instanceof HTMLElement, "Inspect button present inside session area");
		await page.user.click(inspectBtn);
		assert.deepEqual(opened, [{ conversation: CONVERSATION, run: "tc-11", step: "tc-11" }]);

		// Outside a session area: Inspect is omitted.
		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();
		assert.ok(document.querySelector("[data-watchdog-inspect]") === null, "Inspect omitted outside session area");
	});

	it("orders multiple running commands oldest first and expands/folds extra running lines by keyboard", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [
				cmd({ task: 4, command: "cmd-4-quiet", startedAt: ts(NOW - 90_000), quietSince: ts(NOW - 60_000) }),
				cmd({ task: 1, command: "cmd-1", startedAt: ts(NOW - 5 * 60_000) }),
				cmd({ task: 7, command: "cmd-fresh", startedAt: ts(NOW - 5_000) }),
				cmd({ task: 3, command: "cmd-3", startedAt: ts(NOW - 3 * 60_000) }),
				cmd({ task: 2, command: "cmd-2", startedAt: ts(NOW - 4 * 60_000) }),
				cmd({ task: 5, command: "cmd-5", startedAt: ts(NOW - 80_000) }),
				cmd({ task: 6, command: "cmd-6", startedAt: ts(NOW - 60_000) }),
			],
		});

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		// Every quiet command always shows even with three older running lines; oldest first within what shows.
		assert.ok(document.querySelector('[data-watchdog-warning="4"]') !== null, "4th quiet command is always shown");
		const foldedCodes = [...document.querySelectorAll("[data-watchdog-commands] code")].map((el) => el.textContent);
		assert.deepEqual(foldedCodes, ["cmd-1", "cmd-2", "cmd-3", "cmd-4-quiet"]);

		const toggle = await page.screen.findByRole("button", { name: "and 2 more" });
		assert.equal(toggle.getAttribute("aria-expanded"), "false");

		// Expand by keyboard.
		toggle.focus();
		await page.user.keyboard("{Enter}");
		await waitFor(() => assert.equal(toggle.getAttribute("aria-expanded"), "true"));
		assert.equal(toggle.textContent, "Show fewer");
		const expandedCodes = [...document.querySelectorAll("[data-watchdog-commands] code")].map((el) => el.textContent);
		assert.deepEqual(expandedCodes, ["cmd-1", "cmd-2", "cmd-3", "cmd-4-quiet", "cmd-5", "cmd-6"]);

		// Fold back by keyboard.
		await page.user.keyboard(" ");
		await waitFor(() => assert.equal(toggle.getAttribute("aria-expanded"), "false"));
		assert.equal(toggle.textContent, "and 2 more");
		const refoldedCodes = [...document.querySelectorAll("[data-watchdog-commands] code")].map((el) => el.textContent);
		assert.deepEqual(refoldedCodes, ["cmd-1", "cmd-2", "cmd-3", "cmd-4-quiet"]);
	});

	it("Interrupt without guidance calls interrupt once, shows busy, and waits for running state to clear", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [cmd({ task: 42, command: "npm run e2e", startedAt: ts(NOW - 3 * 60_000) })],
		});

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		await page.user.click(await page.screen.findByRole("button", { name: "Interrupt" }));
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") !== null));

		const held = page.calls.hold(Commands, "interrupt");
		const confirm = document.querySelector("[data-watchdog-confirm]");
		assert.ok(confirm instanceof HTMLElement);
		await page.user.click(confirm);
		await held.made;

		assert.equal(confirm.getAttribute("aria-busy"), "true", "Interrupt button shows busy while in flight");
		held.release();

		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") === null));
		// No optimistic removal: row stays until Commands.running says it ended.
		assert.ok(document.querySelector('[data-watchdog-quiet-line="42"]') !== null, "row stays until running updates");
		assert.deepEqual(await standInCalls(session), [{ kind: "interrupt", task: 42 }]);

		await setStandInCommands(session, []);
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-commands]") === null));
	});

	it("sends guidance through Commands.guide before interrupt, keeps text on failure, and reuses requestId on retry", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [
				cmd({
					task: 9,
					command: "docker compose up",
					startedAt: ts(NOW - 12 * 60_000),
					quietSince: ts(NOW - 10 * 60_000),
				}),
			],
			guideErrors: ["Conversation busy right now", null],
		});

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		await page.user.click(await page.screen.findByRole("button", { name: "Interrupt command" }));
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") !== null));

		const field = document.querySelector("[data-watchdog-guidance]");
		assert.ok(field instanceof HTMLTextAreaElement, "guidance textarea shown when caller has Send");
		assert.equal(field.maxLength, GUIDANCE_MAX, "guidance textarea enforces GUIDANCE_MAX");
		await page.user.type(field, "Run with --detach instead");

		// First attempt: guide fails -> interrupt is NOT called, guidance stays, error is shown.
		await page.user.click(document.querySelector("[data-watchdog-confirm]") as HTMLElement);
		await page.screen.findByText(/Conversation busy right now/);
		assert.equal(field.value, "Run with --detach instead", "text kept after guide failure");
		const afterFirst = await standInCalls(session);
		assert.equal(afterFirst.length, 1);
		assert.equal(afterFirst[0]?.kind, "guide");
		const firstRequestId = afterFirst[0].guidance.requestId;
		assert.deepEqual(afterFirst[0].guidance, {
			task: 9,
			text: "Run with --detach instead",
			requestId: firstRequestId,
		});

		// Second attempt: retries guide with the exact same requestId, then calls interrupt.
		await page.user.click(document.querySelector("[data-watchdog-confirm]") as HTMLElement);
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") === null));

		const allCalls = await standInCalls(session);
		assert.equal(allCalls.length, 3);
		assert.equal(allCalls[1]?.kind, "guide");
		assert.equal(allCalls[1].guidance.requestId, firstRequestId, "retry reuses exact requestId");
		assert.deepEqual(allCalls[2], { kind: "interrupt", task: 9 });
	});

	it("does not interrupt when guide answers { sent: false }, keeps text, and says nothing was sent", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [cmd({ task: 16, startedAt: ts(NOW - 3 * 60_000) })],
			guideResult: false,
		});

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		await page.user.click(await page.screen.findByRole("button", { name: "Interrupt" }));
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") !== null));
		const field = document.querySelector("[data-watchdog-guidance]");
		assert.ok(field instanceof HTMLTextAreaElement);
		await page.user.type(field, "Try a different flag");
		await page.user.click(document.querySelector("[data-watchdog-confirm]") as HTMLElement);

		await page.screen.findByText("The command had already ended. Your message was not sent.");
		assert.equal(field.value, "Try a different flag", "text kept when guide answered sent: false");
		assert.ok(document.querySelector("[data-watchdog-confirm]") === null, "Interrupt button dropped");
		const calls = await standInCalls(session);
		assert.equal(calls.length, 1, "interrupt must not be called when guide answered sent: false");
		assert.equal(calls[0]?.kind, "guide");
	});

	it("says the message was sent when guide answers { sent: true } and interrupt answers { interrupted: false }", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [cmd({ task: 17, startedAt: ts(NOW - 3 * 60_000) })],
			guideResult: true,
			interruptResult: false,
		});

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		await page.user.click(await page.screen.findByRole("button", { name: "Interrupt" }));
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") !== null));
		const field = document.querySelector("[data-watchdog-guidance]");
		assert.ok(field instanceof HTMLTextAreaElement);
		await page.user.type(field, "Skip the slow suite");
		await page.user.click(document.querySelector("[data-watchdog-confirm]") as HTMLElement);

		await page.screen.findByText("The command had already ended. Your message was sent to the agent.");
		assert.ok(document.querySelector("[data-watchdog-confirm]") === null, "Interrupt button dropped");
		const calls = await standInCalls(session);
		assert.equal(calls.length, 2);
		assert.equal(calls[0]?.kind, "guide");
		assert.deepEqual(calls[1], { kind: "interrupt", task: 17 });
	});

	it("says the command had already ended when interrupt answers { interrupted: false }", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [cmd({ task: 15, startedAt: ts(NOW - 3 * 60_000) })],
			interruptResult: false,
		});

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		await page.user.click(await page.screen.findByRole("button", { name: "Interrupt" }));
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") !== null));
		await page.user.click(document.querySelector("[data-watchdog-confirm]") as HTMLElement);
		await page.screen.findByText("The command had already ended.");
		assert.ok(
			document.querySelector("[data-watchdog-popover][data-open]") !== null,
			"popover stays open with message",
		);
	});

	it("omits guidance without Send and omits Interrupt and Keep waiting without stop", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [
				cmd({
					task: 21,
					command: "tail -f app.log",
					startedAt: ts(NOW - 8 * 60_000),
					quietSince: ts(NOW - 6 * 60_000),
				}),
			],
			commandsTicks: ["read", "stop"],
		});

		const side: SessionSide = { area: "a", open: noop as SessionSide["open"] };
		page.render(
			<WatchdogClock value={() => NOW}>
				<SessionSideProvider value={side}>
					<RunningCommands
						focus={noop}
						insert={noop}
						where={{ workspace: session, session, conversation: CONVERSATION }}
					/>
				</SessionSideProvider>
			</WatchdogClock>,
		);
		await page.loaded();

		// Has stop, lacks Send: popover opens without guidance textarea.
		await page.user.click(await page.screen.findByRole("button", { name: "Interrupt command" }));
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") !== null));
		assert.ok(document.querySelector("[data-watchdog-guidance]") === null, "no guidance field without Send");
		await page.user.keyboard("{Escape}");
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") === null));

		// Lose stop tick live: row and Inspect stay, Interrupt and Keep waiting disappear.
		await setStandInTicks(session, ["read"]);
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-interrupt]") === null));
		assert.ok(document.querySelector("[data-watchdog-keep-waiting]") === null, "no Keep waiting without stop");
		assert.ok(document.querySelector("[data-watchdog-warning='21']") !== null, "warning row still visible");
		assert.ok(document.querySelector("[data-watchdog-inspect]") !== null, "Inspect stays visible without stop");
	});

	it("Keep waiting calls keepWaiting and shows busy while in flight", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		const initial = cmd({
			task: 33,
			command: "make world",
			startedAt: ts(NOW - 12 * 60_000),
			quietSince: ts(NOW - 10 * 60_000),
		});
		await configureStandIn({ session, commands: [initial] });

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		const held = page.calls.hold(Commands, "keepWaiting");
		const keepBtn = await page.screen.findByRole("button", { name: "Keep waiting" });
		await page.user.click(keepBtn);
		await held.made;
		assert.equal(keepBtn.getAttribute("aria-busy"), "true", "Keep waiting shows busy");
		held.release();

		await waitFor(() => assert.equal(keepBtn.getAttribute("aria-busy"), null));
		assert.deepEqual(await standInCalls(session), [{ kind: "keepWaiting", task: 33 }]);

		// When server clears quietSince, warning transitions to quiet line.
		await setStandInCommands(session, [{ ...initial, quietSince: null }]);
		await waitFor(() => assert.ok(document.querySelector('[data-watchdog-quiet-line="33"]') !== null));
		assert.ok(document.querySelector("[data-watchdog-warning]") === null);
	});

	it("announces warning once politely (not on tick) and fits narrow phone width without overflow", async (t) => {
		const page = await componentPage({ viewport: PHONE });
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [
				cmd({
					task: 50,
					command: "pytest --maxfail=1 --disable-warnings tests/long/path/to/integration_suite.py",
					startedAt: ts(NOW - 12 * 60_000),
					quietSince: ts(NOW - 10 * 60_000),
				}),
			],
		});

		let setNow!: (next: number) => void;
		function TickingHarness() {
			const [current, setCurrent] = useState(NOW);
			setNow = setCurrent;
			return (
				<WatchdogClock value={() => current}>
					<div style={{ padding: "8px", boxSizing: "border-box", inlineSize: "100%" }}>
						<RunningCommands
							focus={noop}
							insert={noop}
							where={{ workspace: session, session, conversation: CONVERSATION }}
						/>
					</div>
				</WatchdogClock>
			);
		}

		const side: SessionSide = { area: "phone-area", open: noop as SessionSide["open"] };
		page.render(
			<SessionSideProvider value={side}>
				<TickingHarness />
			</SessionSideProvider>,
		);
		await page.loaded();
		await page.screen.findByText("Command running for 12 min");

		// Elanor's polite live region announces once on mount.
		const liveRegion = document.querySelector('[aria-live="polite"]');
		await waitFor(() =>
			assert.ok(liveRegion?.textContent?.includes("Command running for 12 min"), "warning announced politely once"),
		);

		// Advance clock by 1 minute: displayed time updates, polite announcement does NOT repeat.
		setNow(NOW + 60_000);
		await page.screen.findByText("Command running for 13 min");
		await page.screen.findByText("No output for 11 min");
		assert.ok(
			!liveRegion?.textContent?.includes("13 min"),
			"ticking time must not re-announce in the polite live region",
		);

		// Narrow phone width: no horizontal overflow.
		assert.ok(
			document.documentElement.scrollWidth <= window.innerWidth,
			`narrow width overflow: scrollWidth=${document.documentElement.scrollWidth} > innerWidth=${window.innerWidth}`,
		);
	});

	it("keeps many quiet commands within a phone's screen, the last one reachable by scrolling", async (t) => {
		const page = await componentPage({ viewport: PHONE });
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		const quietSince = ts(NOW - 10 * 60_000);
		await configureStandIn({
			session,
			commands: Array.from({ length: 12 }, (_, at) =>
				cmd({ task: 100 + at, startedAt: ts(NOW - 12 * 60_000 + at), quietSince }),
			),
		});
		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await waitFor(() => assert.equal(document.querySelectorAll("[data-watchdog-warning]").length, 12));

		const list = document.querySelector("[data-watchdog-commands]")!.getBoundingClientRect();
		assert.ok(list.height <= window.innerHeight * 0.35 + 1, `list ${list.height} of ${window.innerHeight}`);
		const first = document.querySelector("[data-watchdog-warning]")!.getBoundingClientRect();
		assert.ok(first.height > 60, `warnings keep their height, not squeezed: ${first.height}`);
		const last = document.querySelector<HTMLElement>('[data-watchdog-warning="111"] [data-watchdog-interrupt]')!;
		last.focus();
		const { top, bottom } = last.getBoundingClientRect();
		assert.ok(
			top >= list.top && bottom <= list.bottom + 1,
			"the last command's Interrupt scrolls into view on focus",
		);
	});

	it("keeps an open interrupt popover and typed guidance across quiet-line and warning switches", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		const running = cmd({ task: 61, command: "cargo test --workspace", startedAt: ts(NOW - 2 * 60_000) });
		await configureStandIn({ session, commands: [running] });

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		await page.user.click(await page.screen.findByRole("button", { name: "Interrupt" }));
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") !== null));
		const field = document.querySelector("[data-watchdog-guidance]");
		assert.ok(field instanceof HTMLTextAreaElement);
		await page.user.type(field, "Check the lockfile first");

		// Quiet line -> quiet warning while popover is open.
		await setStandInCommands(session, [{ ...running, quietSince: ts(NOW - 60_000) }]);
		await waitFor(() => assert.ok(document.querySelector('[data-watchdog-warning="61"]') !== null));

		assert.ok(
			document.querySelector("[data-watchdog-popover][data-open]") !== null,
			"popover stays open when command turns quiet",
		);
		const afterQuiet = document.querySelector("[data-watchdog-guidance]");
		assert.ok(afterQuiet instanceof HTMLTextAreaElement, "guidance textarea survives switch to warning");
		assert.equal(afterQuiet.value, "Check the lockfile first", "typed text preserved when turning quiet");
		await page.user.type(afterQuiet, " and retry");

		// Quiet warning -> quiet line (output resumed / Keep waiting) while popover is still open.
		await setStandInCommands(session, [{ ...running, quietSince: null }]);
		await waitFor(() => assert.ok(document.querySelector('[data-watchdog-quiet-line="61"]') !== null));

		assert.ok(
			document.querySelector("[data-watchdog-popover][data-open]") !== null,
			"popover stays open when output resumes",
		);
		const afterResume = document.querySelector("[data-watchdog-guidance]");
		assert.ok(afterResume instanceof HTMLTextAreaElement, "guidance textarea survives switch to quiet line");
		assert.equal(afterResume.value, "Check the lockfile first and retry", "typed text preserved when resuming");

		// Confirming interrupt still sends the preserved guidance before interrupting.
		await page.user.click(document.querySelector("[data-watchdog-confirm]") as HTMLElement);
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") === null));
		const calls = await standInCalls(session);
		assert.equal(calls.length, 2);
		assert.equal(calls[0]?.kind, "guide");
		assert.equal(calls[0].guidance.text, "Check the lockfile first and retry");
		assert.deepEqual(calls[1], { kind: "interrupt", task: 61 });
	});

	it("keeps an open interrupt popover with its text when the command ends and drops Interrupt", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [
				cmd({
					task: 72,
					command: "pytest tests/e2e",
					startedAt: ts(NOW - 12 * 60_000),
					quietSince: ts(NOW - 10 * 60_000),
				}),
			],
		});

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		await page.user.click(await page.screen.findByRole("button", { name: "Interrupt command" }));
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") !== null));
		const field = document.querySelector("[data-watchdog-guidance]");
		assert.ok(field instanceof HTMLTextAreaElement);
		await page.user.type(field, "Use the cached build instead");

		// Command finishes while popover is open.
		await setStandInCommands(session, []);
		await waitFor(() => assert.ok(document.querySelector('[data-watchdog-warning="72"]') === null));

		assert.ok(
			document.querySelector("[data-watchdog-popover][data-open]") !== null,
			"popover stays open after command ends",
		);
		await page.screen.findByText("The command had already ended.");
		const afterEnd = document.querySelector("[data-watchdog-guidance]");
		assert.ok(afterEnd instanceof HTMLTextAreaElement, "guidance textarea stays visible after command ends");
		assert.equal(afterEnd.value, "Use the cached build instead", "typed text preserved after command ends");
		assert.ok(
			document.querySelector("[data-watchdog-confirm]") === null,
			"Interrupt button is no longer offered after command ends",
		);

		// Closing the popover clears the leftover container completely.
		await page.user.click(document.querySelector("[data-watchdog-cancel]") as HTMLElement);
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") === null));
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-commands]") === null));
	});

	it("keeps ticking across consecutive equal delays from its own timer", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [
				cmd({
					task: 81,
					command: "tail -f build.log",
					startedAt: ts(NOW - 2 * 60_000),
					quietSince: null,
				}),
			],
		});

		let fakeNow = NOW;
		const armedDelays: number[] = [];
		const pending = new Set<number>();
		const origSetTimeout = window.setTimeout.bind(window);
		const origClearTimeout = window.clearTimeout.bind(window);
		t.after(() => {
			for (const id of pending) origClearTimeout(id);
			pending.clear();
		});
		t.mock.method(window, "setTimeout", ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
			if (timeout === 60_000 && typeof handler === "function") {
				armedDelays.push(timeout);
				const id = origSetTimeout(() => {
					pending.delete(id);
					fakeNow += 60_000;
					(handler as (...a: unknown[]) => void)(...args);
				}, 10);
				pending.add(id);
				return id;
			}
			return origSetTimeout(handler, timeout, ...args);
		}) as typeof window.setTimeout);

		page.render(
			<WatchdogClock value={() => fakeNow}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		// Must advance from 2 min through 5 min even though every tick computes the exact same 60 000 ms delay.
		await page.screen.findByText("Running for 5 min");
		assert.deepEqual(
			armedDelays.slice(0, 3),
			[60_000, 60_000, 60_000],
			"re-armed across three equal 60 000 ms delays",
		);
		page.render(null);
	});

	it("does not flash an error in the closing popover when Back aborts an in-flight call", async (t) => {
		const page = await componentPage();
		const session = await makeSession(page);
		t.after(() => resetStandIn(session));
		await configureStandIn({
			session,
			commands: [cmd({ task: 91, command: "sleep 999", startedAt: ts(NOW - 3 * 60_000) })],
		});

		history.pushState(null, "", "/watchdog-back-test");

		page.render(
			<WatchdogClock value={() => NOW}>
				<RunningCommands
					focus={noop}
					insert={noop}
					where={{ workspace: session, session, conversation: CONVERSATION }}
				/>
			</WatchdogClock>,
		);
		await page.loaded();

		await page.user.click(await page.screen.findByRole("button", { name: "Interrupt" }));
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") !== null));

		const seenErrors: string[] = [];
		const observer = new MutationObserver(() => {
			for (const line of document.querySelectorAll("[data-watchdog-popover] [data-error-line]")) {
				const text = line.textContent?.trim();
				if (text) seenErrors.push(text);
			}
		});
		observer.observe(document.body, { childList: true, subtree: true, characterData: true });
		t.after(() => observer.disconnect());

		const held = page.calls.hold(Commands, "interrupt");
		await page.user.click(document.querySelector("[data-watchdog-confirm]") as HTMLElement);
		await held.made;

		// Back closes the popover and aborts the in-flight call; release so the abort rejection settles while closing.
		history.back();
		await waitFor(() => assert.ok(document.querySelector("[data-watchdog-popover][data-open]") === null));
		held.release();
		await page.loaded();

		assert.deepEqual(seenErrors, [], "no aborted-call error flashed inside the closing popover");
	});
});

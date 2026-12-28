// ComponentServer setup (`// roam-test: server plugins/session-watchdog/test/notice-stand-in-server.ts`):
// builds a tiny temporary test plugin outside plugins/session-watchdog/ so Pi Roam never sees nested plugins, and
// intercepts WorkerRunnerWraps for configured sessions to run an in-process worker serving Commands & AgentConversation.

import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, "..");

const STAND_IN_PLUGIN_JSON = JSON.stringify(
	{
		name: "chrisbyboston.session-watchdog-stand-in",
		version: "0.1.0",
		title: "Session Watchdog Stand-in",
		description: "Test stand-in serving Commands and AgentConversation for Session Watchdog browser tests.",
		requires: ["pi.sessions"],
	},
	null,
	"\t",
);

const STAND_IN_SERVER_TS = `// roam-test: keeps state by thing (stand-in worker state keyed by session id and removed on reset/remove)
import {
	allow,
	arr,
	BACKGROUND_CONTEXT,
	constant,
	contribute,
	createHost,
	defineFacet,
	type Host,
	memoryLinkPair,
	type PiRoamPrincipal,
	plugin,
	Session,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { WorkerRunnerWraps } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { Commands, RunningCommand } from "./contract.ts";
import {
	CommandsTick,
	ConversationTick,
	type RecordedCall,
	type StandInConfig,
	StandInControl,
} from "./stand-in-contract.ts";

const standInPlugin = plugin("chrisbyboston.session-watchdog-stand-in");

const BoxState = standInPlugin.local("box-state", {
	version: 1,
	params: {},
	members: {
		running: arr(RunningCommand),
		commandsTicks: arr(CommandsTick),
		conversationTicks: arr(ConversationTick),
	},
});

type SessionBox = {
	commands: RunningCommand[];
	commandsTicks: readonly ("read" | "stop")[];
	conversationTicks: readonly ("read" | "send" | "stop" | "configure")[];
	interruptResult: boolean;
	interruptError: string | null;
	keepWaitingError: string | null;
	submitErrors: (string | null)[];
	calls: RecordedCall[];
	host: Host<PiRoamPrincipal> | undefined;
	listeners: Set<() => void>;
};

function notify(box: SessionBox): void {
	for (const listener of box.listeners) listener();
}

function principalKey(principal: PiRoamPrincipal): string {
	switch (principal.kind) {
		case "server":
			return "server";
		case "person":
			return \`person:\${principal.person}\`;
		case "worker":
			return \`worker:\${principal.session}\`;
	}
}

export default defineFacet((host) => {
	const boxes = new Map<SessionId, SessionBox>();

	const closeHost = async (box: SessionBox) => {
		const current = box.host;
		box.host = undefined;
		if (current !== undefined) await current.close(BACKGROUND_CONTEXT).catch(() => {});
	};

	host.serve(
		StandInControl,
		() => ({
			configure: async (config: StandInConfig) => {
				const existing = boxes.get(config.session);
				const box: SessionBox = existing ?? {
					commands: [],
					commandsTicks: ["read", "stop"],
					conversationTicks: ["read", "send", "stop"],
					interruptResult: true,
					interruptError: null,
					keepWaitingError: null,
					submitErrors: [],
					calls: [],
					host: undefined,
					listeners: new Set(),
				};
				box.commands = [...config.commands];
				box.commandsTicks = config.commandsTicks ?? ["read", "stop"];
				box.conversationTicks = config.conversationTicks ?? ["read", "send", "stop"];
				box.interruptResult = config.interruptResult ?? true;
				box.interruptError = config.interruptError ?? null;
				box.keepWaitingError = config.keepWaitingError ?? null;
				box.submitErrors = [...(config.submitErrors ?? [])];
				box.calls = [];
				boxes.set(config.session, box);
				notify(box);
				return null;
			},
			setCommands: async ({ session, commands }) => {
				const box = boxes.get(session);
				if (box === undefined) return null;
				box.commands = [...commands];
				notify(box);
				return null;
			},
			setTicks: async ({ session, commandsTicks, conversationTicks }) => {
				const box = boxes.get(session);
				if (box === undefined) return null;
				if (commandsTicks !== undefined) box.commandsTicks = [...commandsTicks];
				if (conversationTicks !== undefined) box.conversationTicks = [...conversationTicks];
				notify(box);
				return null;
			},
			calls: async ({ session }) => [...(boxes.get(session)?.calls ?? [])],
			reset: async ({ session }) => {
				const box = boxes.get(session);
				if (box === undefined) return null;
				boxes.delete(session);
				await closeHost(box);
				return null;
			},
		}),
		{ admit: () => constant(allow({ granted: [] })) },
	);

	contribute(host, standInPlugin.id("runner-wrap"), (own) => {
		own.contribute(WorkerRunnerWraps, (inner) => ({
			start: async (address, ctx) => {
				const box = boxes.get(address.params.session);
				if (box === undefined) return inner.start(address, ctx);
				await closeHost(box);
				const session = address.params.session;
				const workerHost = createHost<PiRoamPrincipal>({
					address: Session({ session }),
					principal: { kind: "worker", session },
					principalKey,
					onError: (error) => {
						console.error("notice-stand-in worker host error:", error);
					},
				});
				box.host = workerHost;
				const { failed } = await workerHost.load(
					[{ name: "chrisbyboston.session-watchdog-stand-in.worker", facet: standInWorkerFacet(box) }],
					ctx,
				);
				if (failed.length > 0) throw failed[0]?.error;
				const [up, down] = memoryLinkPair();
				workerHost.connect(up, { principal: { kind: "server" }, trusted: true }, ctx);
				return {
					link: down,
					refused: () => {
						void closeHost(box);
					},
				};
			},
			stop: async (session) => {
				const box = boxes.get(session);
				if (box !== undefined) {
					await closeHost(box);
					return;
				}
				return inner.stop(session);
			},
			retry: (session) => inner.retry(session),
			remove: async (session, ctx) => {
				const box = boxes.get(session);
				if (box !== undefined) {
					boxes.delete(session);
					await closeHost(box);
					return;
				}
				return inner.remove(session, ctx);
			},
			stored: (ctx) => inner.stored(ctx),
			state: () => inner.state(),
			pids: () => inner.pids(),
			reload: (ctx) => inner.reload(ctx),
		}));
	});
});

function standInWorkerFacet(box: SessionBox) {
	return defineFacet((workerHost) => {
		workerHost.serve(BoxState, (_params, self) => ({
			running: self.follow(async (observer) => {
				const push = () => {
					const next = [...box.commands];
					observer.advance({ kind: "value", value: next, ops: [["r", next]], retired: false }, BACKGROUND_CONTEXT);
				};
				box.listeners.add(push);
				return { value: [...box.commands], detach: () => void box.listeners.delete(push) };
			}),
			commandsTicks: self.follow(async (observer) => {
				const push = () => {
					const next = [...box.commandsTicks];
					observer.advance({ kind: "value", value: next, ops: [["r", next]], retired: false }, BACKGROUND_CONTEXT);
				};
				box.listeners.add(push);
				return { value: [...box.commandsTicks], detach: () => void box.listeners.delete(push) };
			}),
			conversationTicks: self.follow(async (observer) => {
				const push = () => {
					const next = [...box.conversationTicks];
					observer.advance({ kind: "value", value: next, ops: [["r", next]], retired: false }, BACKGROUND_CONTEXT);
				};
				box.listeners.add(push);
				return { value: [...box.conversationTicks], detach: () => void box.listeners.delete(push) };
			}),
		}));

		workerHost.serve(
			Commands,
			(_params, _principal, _admitted, self) => {
				const state = self.get(BoxState, {});
				return {
					running: () => state.running,
					interrupt: async ({ task }) => {
						box.calls.push({ kind: "interrupt", task });
						if (box.interruptError !== null) throw new Error(box.interruptError);
						return { interrupted: box.interruptResult };
					},
					keepWaiting: async ({ task }) => {
						box.calls.push({ kind: "keepWaiting", task });
						if (box.keepWaitingError !== null) throw new Error(box.keepWaitingError);
						return null;
					},
				};
			},
			{
				admit: (_params, _principal, self) => {
					const state = self.get(BoxState, {});
					return self.derive([state.commandsTicks], ([ticks]) => allow({ granted: [...ticks] }));
				},
			},
		);

		workerHost.serve(
			AgentConversation,
			() => ({
				view: () => constant(null),
				returned: () => constant([]),
				entries: async () => ({ items: [], more: false }),
				image: async () => new Uint8Array(),
				submit: async (send) => {
					box.calls.push({ kind: "submit", send });
					const nextError = box.submitErrors.shift();
					if (nextError !== undefined && nextError !== null) throw new Error(nextError);
					return null;
				},
				withdraw: async () => "gone" as const,
				take: async () => false,
				abort: async () => null,
				compact: async () => null,
				cancelCompaction: async () => null,
			}),
			{
				admit: (_params, _principal, self) => {
					const state = self.get(BoxState, {});
					return self.derive([state.conversationTicks], ([ticks]) => allow({ granted: [...ticks] }));
				},
			},
		);
	});
}
`;

export async function makeStandInPlugin(): Promise<{ readonly dir: string; close(): Promise<void> }> {
	const dir = await mkdtemp(join(tmpdir(), "watchdog-stand-in-"));
	await writeFile(join(dir, "plugin.json"), STAND_IN_PLUGIN_JSON);
	await copyFile(join(PLUGIN_ROOT, "plugin.ts"), join(dir, "watchdog-plugin.ts"));
	const messagesSource = (await readFile(join(PLUGIN_ROOT, "messages.ts"), "utf8")).replace(
		'from "./plugin.ts"',
		'from "./watchdog-plugin.ts"',
	);
	await writeFile(join(dir, "messages.ts"), messagesSource);
	const contractSource = (await readFile(join(PLUGIN_ROOT, "contract.ts"), "utf8")).replace(
		'from "./plugin.ts"',
		'from "./watchdog-plugin.ts"',
	);
	await writeFile(join(dir, "contract.ts"), contractSource);
	const controlSource = (await readFile(join(HERE, "notice-stand-in-contract.ts"), "utf8")).replace(
		'from "../contract.ts"',
		'from "./contract.ts"',
	);
	await writeFile(join(dir, "stand-in-contract.ts"), controlSource);
	await writeFile(join(dir, "server.ts"), STAND_IN_SERVER_TS);
	return {
		dir,
		close: () => rm(dir, { recursive: true, force: true }),
	};
}

export async function server() {
	const standIn = await makeStandInPlugin();
	return {
		options: { plugins: [standIn.dir] },
		reset: () => {},
		close: () => standIn.close(),
	};
}

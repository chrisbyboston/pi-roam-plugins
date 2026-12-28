// Shared hermetic E2E test support for chrisbyboston.workflows:
// local bare Git repo, checkout, worktrees, real dispatch-ci worker config + Ed25519 keys,
// stand-in `gh` binary, real testServer + standInProvider models, and worker PID discovery/kill.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { generateKeyPair } from "@dispatch/ci/receipt";
import {
	BACKGROUND_CONTEXT as ctx,
	type FolderPath,
	type PersonId,
	type RequestId,
	type SessionId,
	sessionOf,
	until,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, type TestServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import type { CapturedRequest, StandInReply } from "../../../test-support/stand-in-provider.ts";
import {
	type HostRepository,
	type MergePolicy,
	type RepositorySettings,
	WorkflowHostRepositories,
	type WorkflowRole,
	WorkflowRuns,
	type WorkflowRunView,
	type WorkflowsChange,
	type WorkflowsId,
	WorkflowsKind,
} from "../contract.ts";

export const PLUGIN_ROOT = fileURLToPath(new URL("../", import.meta.url));
export const CI_CLI_PATH = fileURLToPath(new URL("../node_modules/@dispatch/ci/dist/cli.js", import.meta.url));

const GIT_ENV: NodeJS.ProcessEnv = {
	PATH: process.env.PATH ?? "/usr/bin:/bin",
	HOME: "/nonexistent",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_TERMINAL_PROMPT: "0",
	GIT_AUTHOR_NAME: "Workflow Test",
	GIT_AUTHOR_EMAIL: "workflow-test@example.com",
	GIT_COMMITTER_NAME: "Workflow Test",
	GIT_COMMITTER_EMAIL: "workflow-test@example.com",
};

export function gitSync(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();
}

export type RepoFixture = {
	readonly root: string;
	readonly origin: string;
	readonly checkout: string;
	readonly worktrees: string;
	readonly gateDir: string;
	readonly ciConfigPath: string;
	readonly ciStateDir: string;
	readonly binDir: string;
	readonly ghStatePath: string;
	readonly workerName: string;
	readonly publicKeyPem: string;
	readonly repoSettings: RepositorySettings;
	readonly hostProfiles: Record<string, HostRepository>;
	readonly restorePath: () => void;
	readonly tip: () => string;
	readonly commitCount: () => number;
	readonly cleanup: () => Promise<void>;
};

const DEFAULT_CHECK_SCRIPT = `#!/bin/sh
set -eu
if [ -f /opt/gate/hold ]; then
  i=0
  while [ ! -f /opt/gate/release ] && [ "$i" -lt 750 ]; do
    sleep 0.02
    i=$((i + 1))
  done
fi
if [ ! -f answer.txt ]; then
  echo "FAIL: answer.txt is missing" >&2
  exit 1
fi
val="$(cat answer.txt)"
if [ "$val" != "good" ]; then
  echo "FAIL: expected good in answer.txt, got: $val" >&2
  exit 1
fi
echo "OK: answer.txt is good"
`;

/** Creates a local bare Git repo, checkout, worktrees dir, real dispatch-ci config, and stand-in `gh` on PATH. */
export async function createRepoFixture(options?: {
	readonly checkScript?: string;
	readonly preReceiveHook?: string;
}): Promise<RepoFixture> {
	const root = await mkdtemp(join(tmpdir(), "pi-workflows-e2e-"));
	const origin = join(root, "origin.git");
	const checkout = join(root, "checkout");
	const worktrees = join(root, "worktrees");
	const gateDir = join(root, "gate");
	const ciStateDir = join(root, "ci-state");
	const ciKeyFile = join(root, "ci-worker.key");
	const ciConfigPath = join(root, "ci-config.json");
	const binDir = join(root, "bin");
	const ghStatePath = join(root, "gh-prs.json");

	await mkdir(worktrees, { recursive: true });
	await mkdir(gateDir, { recursive: true });
	await mkdir(ciStateDir, { recursive: true });
	await mkdir(binDir, { recursive: true });

	gitSync(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
	// A bare repository keeps no log of its branches by itself; a test reads from it how often one moved.
	gitSync(origin, "config", "core.logAllRefUpdates", "true");
	gitSync(root, "clone", "--quiet", origin, checkout);
	gitSync(checkout, "config", "user.name", "Workflow Test");
	gitSync(checkout, "config", "user.email", "workflow-test@example.com");
	gitSync(checkout, "checkout", "--quiet", "-B", "main");

	await writeFile(join(checkout, "README.md"), "# Example App\n");
	await mkdir(join(checkout, "scripts"), { recursive: true });
	await writeFile(join(checkout, "scripts", "check"), options?.checkScript ?? DEFAULT_CHECK_SCRIPT, { mode: 0o755 });
	await chmod(join(checkout, "scripts", "check"), 0o755);
	gitSync(checkout, "add", "-A");
	gitSync(checkout, "commit", "--quiet", "-m", "Initial commit");
	gitSync(checkout, "push", "--quiet", "-u", "origin", "main");

	if (options?.preReceiveHook !== undefined) {
		const hookPath = join(origin, "hooks", "pre-receive");
		await writeFile(hookPath, options.preReceiveHook, { mode: 0o755 });
		await chmod(hookPath, 0o755);
	}

	const keys = generateKeyPair();
	await writeFile(ciKeyFile, keys.privateKeyPem, { mode: 0o600 });
	const workerName = "test-ci-worker";
	await writeFile(
		ciConfigPath,
		JSON.stringify(
			{
				worker: workerName,
				state: ciStateDir,
				keyFile: ciKeyFile,
				repositories: [{ name: "example/app", check: "./scripts/check" }],
				tools: { gate: gateDir },
				timeoutMs: 30_000,
				maxAttempts: 1,
				shareNet: false,
				useSystemdRun: false,
			},
			null,
			2,
		),
	);

	// Stand-in `gh` script handling `pr create` and `pr list` against a JSON file.
	const ghPath = join(binDir, "gh");
	await writeFile(
		ghPath,
		`#!${process.execPath}
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const STATE = ${JSON.stringify(ghStatePath)};
const args = process.argv.slice(2);
const load = () => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { next: 1, prs: [] });
const save = (data) => writeFileSync(STATE, JSON.stringify(data, null, 2));
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args[0] === "pr" && args[1] === "create") {
  const head = flag("--head") || execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim();
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const data = load();
  const existing = data.prs.find((p) => p.head === head && p.state === "OPEN");
  if (existing) {
    existing.headRefOid = sha;
    save(data);
    process.stdout.write(existing.url + "\\n");
    process.exit(0);
  }
  const number = data.next++;
  const pr = {
    number,
    url: "https://github.com/example/app/pull/" + number,
    head,
    headRefOid: sha,
    state: "OPEN",
  };
  data.prs.push(pr);
  save(data);
  process.stdout.write(pr.url + "\\n");
  process.exit(0);
}

if (args[0] === "pr" && args[1] === "list") {
  const head = flag("--head");
  const data = load();
  const matches = data.prs
    .filter((p) => !head || p.head === head)
    .reverse()
    .map(({ number, url, headRefOid, state }) => ({ number, url, headRefOid, state }));
  process.stdout.write(JSON.stringify(matches) + "\\n");
  process.exit(0);
}

process.stderr.write("stand-in gh: unsupported args: " + args.join(" ") + "\\n");
process.exit(1);
`,
		{ mode: 0o755 },
	);
	await chmod(ghPath, 0o755);

	const oldPath = process.env.PATH ?? "";
	process.env.PATH = `${binDir}:${oldPath}`;
	let restored = false;
	const restorePath = () => {
		if (!restored) {
			restored = true;
			process.env.PATH = oldPath;
		}
	};

	const repoSettings: RepositorySettings = {
		profile: "app",
		base: "main",
		requiredChecks: ["./scripts/check"],
	};
	const hostProfiles: Record<string, HostRepository> = {
		app: {
			repository: "example/app",
			checkout,
			worktrees,
			ciCommand: [process.execPath, CI_CLI_PATH],
			ciConfig: ciConfigPath,
			trustedKeys: { [workerName]: [keys.publicKeyPem] },
		},
	};

	return {
		root,
		origin,
		checkout,
		worktrees,
		gateDir,
		ciConfigPath,
		ciStateDir,
		binDir,
		ghStatePath,
		workerName,
		publicKeyPem: keys.publicKeyPem,
		repoSettings,
		hostProfiles,
		restorePath,
		tip: () => gitSync(origin, "rev-parse", "main"),
		commitCount: () => Number(gitSync(origin, "rev-list", "--count", "main")),
		cleanup: async () => {
			restorePath();
			await rm(root, { recursive: true, force: true });
		},
	};
}

export async function ownerOf(server: TestServer): Promise<PersonId> {
	return server.host.root(async (root) => (await (await root.get(Things, {})).owner({}, root)) as PersonId, ctx);
}

export async function piOf(server: TestServer): Promise<WorkspaceId> {
	return server.host.root(
		async (root) => (await root.get(Workspace, { workspace: "" as never })).info.value.workspace,
		ctx,
	);
}

export async function thisDeviceOf(server: TestServer): Promise<MachineId> {
	return server.host.root(async (root) => {
		const one = await root.get(OneThing, { kind: ThisDevice.name });
		return (await until(one.thing, (v) => v !== "", within("this device machine", root))) as MachineId;
	}, ctx);
}

/** Writes the host's repository profiles as its operator would, and waits until the server has read them. */
export async function writeHostProfiles(server: TestServer, repositories: Record<string, unknown>): Promise<void> {
	await writeFile(join(server.dataDir, "chrisbyboston.workflows.json"), JSON.stringify({ repositories }), {
		mode: 0o600,
	});
	const session = "host-file-reader" as SessionId;
	const limit = AbortSignal.timeout(10_000);
	await server.host.root(
		async (call) => {
			const host = await call.get(WorkflowHostRepositories, { session });
			const read = async () => {
				for (const [profile, entry] of Object.entries(repositories)) {
					const { found, problem } = await host.find({ profile }, call);
					if (!isDeepStrictEqual(found, entry) && !problem?.includes("can't be used")) return false;
				}
				// The names it lists are those of the file as it is now.
				const { problem } = await host.find({ profile: "?" }, call);
				return problem?.endsWith(`It has: ${Object.keys(repositories).join(", ")}.`) === true;
			};
			// The server follows the file in this process: each round lets it go on.
			while (!(await read())) {
				limit.throwIfAborted();
				await nextTurn();
			}
		},
		ctx,
		{ principal: { kind: "worker", session } },
	);
}

/** Creates a WorkflowsKind settings thing in Global as Owner (Admin). */
export async function configureWorkflowsInGlobal(
	server: TestServer,
	input: {
		readonly repository: RepositorySettings | null;
		readonly policy: MergePolicy | null;
		readonly roles: WorkflowRole[];
	},
): Promise<WorkflowsId> {
	const workspace = await piOf(server);
	const by = { kind: "person" as const, person: await ownerOf(server) };
	return server.host.root(async (root) => {
		const things = await root.get(Things, {});
		return (await makeThing(things, WorkflowsKind, { workspace, name: "Workflows", input, by }, root))
			.thing as WorkflowsId;
	}, ctx);
}

/** Creates a real Pi Roam session in Global working in `folder` on This device. */
export async function makeWorkflowSession(
	server: TestServer,
	name: string,
	model: ModelChoice,
	folder: string,
): Promise<SessionId> {
	const workspace = await piOf(server);
	const machine = await thisDeviceOf(server);
	const by = { kind: "person" as const, person: await ownerOf(server) };
	return server.host.root(async (root) => {
		const things = await root.get(Things, {});
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace,
				name,
				input: {
					shared: true,
					model,
					location: { kind: "folder", location: { machine, folder: folder as FolderPath } },
					nameFromFirstMessage: false,
				},
				by,
			},
			root,
		);
		return sessionOf(made.workspace);
	}, ctx);
}

/** Sends a user message to `session`'s main conversation via `SessionControl.send`. */
export async function sendToSession(
	server: TestServer,
	session: SessionId,
	text: string,
	requestId: string,
): Promise<void> {
	const ownerId = await ownerOf(server);
	await server.host.root(async (root) => {
		const control = await root.get(SessionControl, { session });
		await control.send(
			{
				text,
				author: { kind: "person", person: ownerId, name: "Owner" },
				requestId,
			},
			root,
		);
	}, ctx);
}

/** Watches `WorkflowRuns` on `session`'s worker until `predicate` returns truthy (no fixed sleeps). */
export async function waitForRuns(
	server: TestServer,
	session: SessionId,
	predicate: (runs: readonly WorkflowRunView[]) => boolean,
	label: string,
	timeoutMs = 35_000,
): Promise<readonly WorkflowRunView[]> {
	const ownerPrincipal = await owner(server, ctx);
	const bounded = withAbortSignal(AbortSignal.timeout(timeoutMs), ctx);
	let last: readonly WorkflowRunView[] = [];
	try {
		return await server.host.root(
			async (asOwner) => {
				const ref = await asOwner.get(WorkflowRuns, { session });
				const read = withTicks(ref, "read");
				assert.ok(read !== undefined, "Owner must have read tick on WorkflowRuns");
				return until(
					read.runs,
					(runs) => {
						last = runs;
						return predicate(runs);
					},
					bounded,
				);
			},
			bounded,
			{ principal: ownerPrincipal },
		);
	} catch (error) {
		throw new Error(
			`Timed out waiting for ${label}: ${error instanceof Error ? error.message : String(error)}\nLast runs: ${JSON.stringify(last, null, 2)}`,
		);
	}
}

/** Reads the unarchived subagent names currently registered on `session`'s `AgentKind`. */
export async function subagentNamesOf(server: TestServer, session: SessionId): Promise<string[]> {
	const store = await thingsStore(server.host, ctx);
	const rows = await store.placesIn(session as unknown as WorkspaceId, ctx);
	const agentRow = rows.find((row) => row.kind === AgentKind.name);
	assert.ok(agentRow !== undefined, "Session must have an AgentKind thing");
	const ownerPrincipal = await owner(server, ctx);
	return server.host.root(
		async (asOwner) => {
			const agent = await asOwner.get(AgentKind.contract, {
				workspace: session as unknown as WorkspaceId,
				thing: agentRow.thing,
			});
			const read = withTicks(agent, "read");
			assert.ok(read !== undefined, "Owner must have read tick on AgentKind");
			const subWatch = await read.subagents.watch(asOwner);
			await subWatch.stop();
			return subWatch.value.rows.map((row) => row.name);
		},
		ctx,
		{ principal: ownerPrincipal },
	);
}

/** Helper to read the last message text or tool result from a `CapturedRequest`. */
export function lastMessageText(req: CapturedRequest): string {
	const last = req.messages.at(-1);
	if (last === undefined) return "";
	if (typeof last.content === "string") return last.content;
	if (Array.isArray(last.content)) {
		return (last.content as { type?: string; text?: string }[])
			.filter((part) => part.type === "text" && typeof part.text === "string")
			.map((part) => part.text!)
			.join("\n");
	}
	return JSON.stringify(last.content);
}

export function allMessagesText(req: CapturedRequest): string {
	return req.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
}

export function hasToolResult(req: CapturedRequest): boolean {
	return req.messages.some((m) => m.role === "tool");
}

export function toolResultCount(req: CapturedRequest): number {
	return req.messages.filter((m) => m.role === "tool").length;
}

/** Returns the exact PID of `session`'s worker process from `server`'s runner (never touches any other process). */
export async function workerPidOf(server: TestServer, session: SessionId): Promise<number | undefined> {
	const workers = await server.workers(ctx);
	const state = workers[session];
	return state !== undefined && "pid" in state ? state.pid : undefined;
}

/** Waits until `done`, looking again at each turn of the event loop (bounded). */
export async function waitFor(done: () => boolean, label: string, timeoutMs = 15_000): Promise<void> {
	const end = Date.now() + timeoutMs;
	while (!done()) {
		if (Date.now() > end) throw new Error(`Timed out waiting for ${label}`);
		await nextTurn();
	}
}

/** Waits until a file appears on disk (event-driven via parent directory watch, bounded). */
export async function waitForFile(path: string, label: string, timeoutMs = 15_000): Promise<void> {
	const { existsSync } = await import("node:fs");
	const { watch } = await import("node:fs/promises");
	const { dirname, basename } = await import("node:path");
	if (existsSync(path)) return;
	const target = basename(path);
	const ac = new AbortController();
	const timer = setTimeout(() => ac.abort(), timeoutMs);
	try {
		const watcher = watch(dirname(path), { signal: ac.signal });
		if (existsSync(path)) return;
		for await (const event of watcher) {
			if (event.filename === target || existsSync(path)) return;
		}
	} catch (error) {
		if (existsSync(path)) return;
		throw new Error(
			`Timed out waiting for ${label} (${path}): ${error instanceof Error ? error.message : String(error)}`,
		);
	} finally {
		clearTimeout(timer);
	}
}

/** Answers a Pi Roam Request directly as the verified Owner person (simulating Inbox answer). */
export async function answerInboxRequest(server: TestServer, request: RequestId, text: string): Promise<void> {
	const { Request } = await import("@earendil-works/pi-roam/v1");
	const ownerPrincipal = await owner(server, ctx);
	await server.host.root(
		async (asOwner) => {
			const ref = await asOwner.get(Request, { request });
			await ref.answer!({ answer: { text } }, asOwner);
		},
		ctx,
		{ principal: ownerPrincipal },
	);
}

/** Changes the settings thing as its Admin. */
export async function changeSettings(server: TestServer, thing: WorkflowsId, change: WorkflowsChange): Promise<void> {
	const workspace = await piOf(server);
	await server.host.root(
		async (asOwner) => {
			const ref = await asOwner.get(WorkflowsKind.contract, { workspace, thing });
			await withTicks(ref, "edit")!.configure(change, asOwner);
		},
		ctx,
		{ principal: await owner(server, ctx) },
	);
}

/** Kills `session`'s worker; the next hold starts one that reads the settings as they are then. */
export async function killWorker(server: TestServer, session: SessionId): Promise<void> {
	const pid = await workerPidOf(server, session);
	assert.ok(pid !== undefined, "the session's worker runs");
	process.kill(pid, "SIGKILL");
}

/** The main agent's answers for a test that starts one plan and then does nothing more. */
export const startsPlan =
	(definition: object, request = "Do it.") =>
	(req: CapturedRequest): StandInReply =>
		toolResultCount(req) > 0
			? "Started."
			: {
					toolCalls: [
						{
							name: "codemode",
							arguments: {
								code: `return await tools.chrisbyboston__workflows__settings__start(${JSON.stringify({ definition, request })});`,
							},
						},
					],
				};

export const calls = (name: string, args: Record<string, unknown>): StandInReply => ({
	toolCalls: [{ name, arguments: args }],
});
export const finishes = (result: "done" | "blocked" | "changes", summary: string): StandInReply =>
	calls("finish_step", { result, summary });

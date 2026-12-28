// Worker side of chrisbyboston.workflows:
// - Runs @dispatch/workflow (`createWorkflows` + `createRepositoryHost`) on Pi Roam's single Pi Durable copy.
// - Registers every step conversation as a real Pi Roam subagent (`addAgent`) with its role's model, tools and folder,
//   and waits for the registration to apply in `readyAgent` before its first message goes out.
// - Exposes start, status, message, change_plan, and stop tools under the plugin's namespace (`scope: "main"`).
// - Bridges paused runs to Pi Roam Inbox requests so verified people answer directly with no agent in between.
// - Tells the conversation that started a run when it pauses, finishes or is stopped (`news.ts`).
// - Serves `WorkflowRuns` to the Workflows side pane with live steps, evidence, reviews, pause info, and Stop.

import { execFile } from "node:child_process";
import { createCliCiClient } from "@dispatch/ci/client";
import { over, type Policy, planOf, type Run, stepOf } from "@dispatch/workflow";
import {
	createWorkflows,
	type DurableApi,
	type SavedRun,
	type WorkflowBundle,
	type WorkflowDocState,
	type WorkflowHost,
} from "@dispatch/workflow/durable";
import type { Git } from "@dispatch/workflow/git";
import {
	commitKind,
	createRepositoryHost,
	githubPullRequests,
	merge,
	pullRequestKind,
	qualify,
	type RepositoryHost,
	repositoryCatalog,
} from "@dispatch/workflow/repository";
import { workflows } from "@dispatch/workflow/workflows";
import {
	agentTool,
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	contribute,
	defineFacet,
	described,
	forbidden,
	invalid,
	isChordError,
	type JsonValue,
	map,
	obj,
	opt,
	type PersonId,
	type RequestId,
	reportError,
	SessionRequestWrites,
	str,
	unknown,
	until,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Machines } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import {
	admitBySessionAccess,
	ConversationIdle,
	chord,
	defineDoc,
	defineExtension,
	defineSignal,
	defineTask,
	defineTool as durableDefineTool,
	type Extension,
	GenerationTask,
	hook,
	hookTask,
	InboxDoc,
	SubmissionSettled,
	section,
	type ToolExecutionApi,
	type ToolExecutionResult,
	type ToolPark,
	type ToolRegistration,
	ToolTask,
	type Tx,
	UserEntry,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	againAll,
	againWhen,
	answered,
	defineTool,
	HarnessPlugins,
	type OpenHarness,
	SessionHarness,
	type SessionObjects,
	SessionSettings,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { placeOf } from "@earendil-works/pi-roam/v1/worker/sessions";
import {
	type HostRepository,
	type MergePolicy,
	type PauseOutcome,
	type RepositorySettings,
	RunNews,
	WorkflowHostRepositories,
	WorkflowPauseOutcome,
	WorkflowPauseRequest,
	type WorkflowRole,
	WorkflowRuns,
	type WorkflowRunView,
	WorkflowsKind,
} from "./contract.ts";
import { Unsaid, type UnsaidNews } from "./news.ts";
import { workflowsPlugin } from "./plugin.ts";
import { type Question, Questions } from "./questions.ts";
import { buildRunViews, stepToolsWithFinish, uniqueSubagentName } from "./validation.ts";

/** Pi Durable API passed to `createWorkflows` strictly from Pi Roam's single host copy. */
const DURABLE_API: DurableApi = {
	defineDoc,
	defineTask,
	defineSignal,
	defineTool: durableDefineTool,
	defineExtension,
	hook,
	hookTask,
	GenerationTask,
	ToolTask,
	SubmissionSettled,
	InboxDoc,
	UserEntry,
	ConversationIdle,
};

type Place = { readonly checkout: string; readonly remote: string; readonly worktrees: string };

const folders = ({ checkout, remote = "origin", worktrees }: HostRepository): Place => ({
	checkout,
	remote,
	worktrees,
});

/** One question's work: `ended` once its pause has, `cancel` when this worker closes. */
type Asking = {
	readonly context: Context;
	readonly cancel: () => void;
	readonly ended: PromiseWithResolvers<void>;
};

/** The checkout, remote and worktrees folder each run started with: its files stay there when the profile changes. */
const RunPlaces = defineDoc<{ runs: Record<string, Place> }>({
	kind: workflowsPlugin.id("run-places"),
	version: 1,
	scope: "session",
	checkpointWhen: () => false,
	initial: () => ({ runs: {} }),
});

/** Whether `run` works in a repository; another works in the session's own folder and needs none. */
const inRepository = (run: Run): boolean => planOf(run).definition.workspace === "git";

const WORKFLOW_NAMESPACE = workflowsPlugin.name;
const PREDEFINED_WORKFLOWS: Readonly<Record<string, unknown>> = { coding: workflows.coding };

function runGit(cwd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		execFile(
			"git",
			args,
			{
				cwd,
				env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
				maxBuffer: 10 * 1024 * 1024,
				timeout: 60_000,
			},
			(error, stdout, stderr) => {
				const code = error ? (typeof error.code === "number" ? error.code : 128) : 0;
				resolve({ code, stdout: stdout ?? "", stderr: stderr ?? "" });
			},
		);
	});
}

function makeGhRunner(cwd: string) {
	return (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> =>
		new Promise((resolve) => {
			execFile(
				"gh",
				args,
				{
					cwd,
					env: { ...process.env, GH_PROMPT_DISABLED: "1" },
					maxBuffer: 10 * 1024 * 1024,
					timeout: 60_000,
				},
				(error, stdout, stderr) => {
					const code = error ? (typeof error.code === "number" ? error.code : 128) : 0;
					resolve({ code, stdout: stdout ?? "", stderr: stderr ?? "" });
				},
			);
		});
}

type LiveConfig = {
	objects: SessionObjects | undefined;
	repository: RepositorySettings | null;
	target: string | null;
	policy: MergePolicy | null;
	roles: readonly WorkflowRole[];
};

function buildRepoHost(
	host: HostRepository,
	{ base, requiredChecks }: RepositorySettings,
	place: Place,
	policy: Policy | undefined,
): RepositoryHost {
	const git: Git = runGit;
	return createRepositoryHost({
		repository: host.repository,
		...place,
		base,
		git,
		ci: createCliCiClient({
			configPath: host.ciConfig,
			...(host.ciCommand === undefined ? {} : { command: host.ciCommand }),
		}),
		trustedKeys: host.trustedKeys,
		requiredChecks: [...requiredChecks],
		...(policy === undefined ? {} : { policy }),
		pullRequest: githubPullRequests(makeGhRunner(place.checkout), host.repository),
	});
}

function toolByName(extension: Extension, name: string): ToolRegistration {
	const found = extension.tools?.find((tool) => tool.name === name);
	if (found === undefined) throw new Error(`workflows: missing tool ${name} from @dispatch/workflow`);
	return found;
}

function unwrapToolResult(result: ToolExecutionResult<JsonValue> | ToolPark<JsonValue>): {
	readonly text: string;
	readonly isError: boolean;
	readonly details: JsonValue | undefined;
} {
	if ("sleep" in result) {
		return { text: "", isError: true, details: undefined };
	}
	const text = (result.output ?? [])
		.filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join("\n");
	return { text, isError: result.isError === true, details: result.details };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const failed = (text: string) => ({ isError: true as const, output: [{ type: "text" as const, text }] });

function detailStr(details: JsonValue | undefined, key: string): string | undefined {
	if (typeof details !== "object" || details === null || Array.isArray(details)) return undefined;
	const value = details[key];
	return typeof value === "string" ? value : undefined;
}

export default defineFacet((host) => {
	// Shared coordinator state between the host-lifetime runtime object and `WorkflowRuns` remote instances.
	const listeners = new Set<(runs: readonly WorkflowRunView[]) => void>();
	let currentRuns: WorkflowRunView[] = [];
	let answerHandler:
		| ((answer: { run: string; turn: number; text: string }, person: PersonId, ctx: Context) => Promise<void>)
		| undefined;
	let stopHandler: ((runId: string, ctx: Context) => Promise<{ stopped: boolean; message: string }>) | undefined;

	const broadcastRuns = (next: WorkflowRunView[]): void => {
		currentRuns = next;
		for (const listener of listeners) listener(next);
	};

	contribute(host, workflowsPlugin.id("runtime"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		const sessionSettings = self.registry(SessionSettings);

		const live: LiveConfig = {
			objects: undefined,
			repository: null,
			target: null,
			policy: null,
			roles: [],
		};

		/** The operator's repository profile `profile`, as the host's file says it now. */
		const hostRepository = (profile: string): Promise<HostRepository> =>
			runtime.value.host.root(async (ctx) => {
				const profiles = await ctx.get(WorkflowHostRepositories, { session: runtime.value.session });
				const { found, problem } = await profiles.find({ profile }, ctx);
				if (found === null) throw new Error(problem ?? `This host has no repository profile "${profile}".`);
				return found;
			}, BACKGROUND_CONTEXT);

		const openHarness = async (): Promise<OpenHarness> => {
			const open = await until(harness, (value) => value !== undefined, BACKGROUND_CONTEXT);
			if (open === undefined || open.closing) throw new Error("workflows: session harness is not open");
			return open;
		};

		/** The repository for one call of `run`: its rules as they are now, in the folders the run started with. */
		const repositoryFor = async (run: Run): Promise<RepositoryHost> => {
			const { repository, policy, target } = live;
			if (repository === null)
				throw new Error(
					run.target === undefined
						? "No repository is configured in Workflows settings for this place."
						: `This run works on ${run.target}, but no repository is configured now. Set it back to finish or stop it.`,
				);
			const host = await hostRepository(repository.profile);
			const place = (await (await openHarness()).durable.snapshot(RunPlaces, BACKGROUND_CONTEXT))?.runs[run.key];
			// The policy goes with the target it was read for, so the package refuses it if the profile has changed since.
			const rules = policy === null || target === null ? undefined : { ...policy, target };
			return buildRepoHost(host, repository, place ?? folders(host), rules);
		};

		/** Keeps `run`'s folders before its first file exists; whether this call was the first. */
		const keepPlace = async (run: Run): Promise<boolean> => {
			if (live.repository === null) return false;
			const place = folders(await hostRepository(live.repository.profile));
			return (await openHarness()).durable.commit(async (tx) => {
				const places = await tx.doc(RunPlaces);
				if (places.runs[run.key] !== undefined) return false;
				places.runs[run.key] = place;
				return true;
			}, BACKGROUND_CONTEXT);
		};
		const forgetPlace = async (run: Run): Promise<void> => {
			await (await openHarness()).durable.commit(async (tx) => {
				delete (await tx.doc(RunPlaces)).runs[run.key];
			}, BACKGROUND_CONTEXT);
		};

		let bundle!: WorkflowBundle;
		let stopRun!: (
			runId: string,
			callKey: string,
			ctx: Context,
			commit: <T>(write: (tx: Tx) => Promise<T>) => Promise<T>,
		) => Promise<{ readonly known: boolean; readonly stopped: boolean; readonly message: string }>;

		/** Resolves a folder on the session's current machine (or fallback local machine if session works nowhere). */
		const resolveStepLocation = async (
			objects: SessionObjects,
			open: OpenHarness,
			originKey: ReturnType<typeof conversationKey>,
			folder: string,
			context: Context,
		) => {
			const currentLoc = (await open.location(originKey, context)) ?? null;
			return chord(async (ctx) => {
				if (currentLoc !== null) {
					return (await placeOf(objects.here, { folder }, currentLoc, ctx)).location;
				}
				const watch = await (
					await ctx.get(Machines, { workspace: objects.here.info.value.workspace })
				).machines.watch(ctx);
				await watch.stop();
				const first = watch.value.rows[0];
				if (first === undefined) {
					throw invalid("args", "workflows: no machine is available for the step worktree");
				}
				return { machine: first.machine, folder };
			}, context);
		};

		const workflowHost: WorkflowHost = {
			namespace: WORKFLOW_NAMESPACE,
			get catalog() {
				// Without a repository its kinds stay known and only the workspace is missing, so a refusal names what is wrong.
				const { artifacts, actions, workspaces, needWorkspace } = repositoryCatalog;
				return {
					agents: new Set(live.roles.map((r) => r.name)),
					actions: new Set<string>(actions),
					waits: new Set<string>(),
					artifacts: new Set<string>(artifacts),
					needWorkspace,
					...(live.repository === null ? {} : { workspaces }),
				};
			},
			get target() {
				return live.target ?? undefined;
			},
			workflows: PREDEFINED_WORKFLOWS,
			author: () => ({ kind: "agent", role: "coordinator" }),
			// Agents can NEVER answer a paused run as a person; answers come strictly from verified Inbox requests.
			verifyPerson: () => undefined,
			prepareAgent: async (input) => {
				if (!inRepository(input.run)) return;
				const first = await keepPlace(input.run);
				try {
					return await (await repositoryFor(input.run)).prepareAgent(input);
				} catch (error) {
					// Nothing was made there, so corrected settings may still give the run another place.
					if (first) await forgetPlace(input.run);
					throw error;
				}
			},
			// Must perform no table reads after conversation creation; Pi Roam configures model/tools/location via addAgent.
			configureAgent: () => {},
			readyAgent: async ({ step, role, context, conversationId, cwd }) => {
				const ctx = context as Context;
				const roleSpec = live.roles.find((r) => r.name === role);
				if (roleSpec === undefined) {
					throw new Error(`workflows: unknown role "${role}" (configure it in Workflows settings)`);
				}
				const open = await until(harness, (value) => value !== undefined, ctx);
				if (open === undefined || open.closing) throw new Error("workflows: session harness is not open");
				const objects = live.objects ?? open.objects;
				if (objects === undefined) throw new Error("workflows: session objects are not ready");
				const key = conversationKey(conversationId);
				const known = await until(sessionSettings, (value) => value !== undefined, ctx);
				if (known === null || known === undefined || !known.known) {
					throw new Error("workflows: session settings are unavailable");
				}

				if (known.conversations.get(key)?.name === undefined) {
					// A new conversation works where the one that started the run does, until it is given a folder.
					const location = cwd === undefined ? undefined : await resolveStepLocation(objects, open, key, cwd, ctx);
					const tools = stepToolsWithFinish(roleSpec.tools);
					const spawn = withTicks(objects.agent, "spawn");
					if (spawn === undefined) {
						throw forbidden("workflows: the session's agents cannot spawn subagents");
					}
					const existingNames = new Set<string>();
					for (const own of known.conversations.values()) {
						if (own.archived !== true && own.name !== undefined) existingNames.add(own.name);
					}
					const name = uniqueSubagentName(step.name, existingNames);
					try {
						await chord(
							(callCtx) =>
								spawn.addAgent(
									{
										conversation: key,
										name,
										model: roleSpec.model,
										...(location === undefined ? {} : { location }),
										...(tools === null ? {} : { tools }),
									},
									callCtx,
								),
							ctx,
						);
					} catch (error) {
						// Idempotent across a crash/retry if A already recorded this conversation.
						const latest = sessionSettings.value;
						if (latest?.known !== true || latest.conversations.get(key)?.name === undefined) {
							throw error;
						}
					}
					await until(
						sessionSettings,
						(now) => now?.known === true && now.conversations.get(key)?.name !== undefined,
						ctx,
					);
				}

				// Wait until ConversationSettings has reconciled model, thinking level, tools and location into Durable.
				await open.ready(ctx);
			},
			handOver: async (input) => (await repositoryFor(input.run)).handOver(input),
			actions: {
				[qualify]: {
					run: async (input, ctx) => (await repositoryFor(input.run)).actions[qualify]!.run(input, ctx),
					confirm: async (input, ctx) => (await repositoryFor(input.run)).actions[qualify]!.confirm(input, ctx),
				},
				[merge]: {
					run: async (input, ctx) => (await repositoryFor(input.run)).actions[merge]!.run(input, ctx),
					confirm: async (input, ctx) => (await repositoryFor(input.run)).actions[merge]!.confirm(input, ctx),
				},
			},
			policy: async (action, input) => (await repositoryFor(input.run)).policy(action, input),
			// Between steps nothing is said. The rest is only written down here: this runs inside the run's own commit.
			post: async (run, { kind, text }, { tx, conversationId, key }) => {
				// What the cleanup left behind comes as a post of its own; it is said with the end instead, in one message.
				if (kind === "progress" || key === `${run.id}:release`) return;
				const left = kind === "paused" ? undefined : (await tx.doc(bundle.doc)).runs[run.id]?.released?.report;
				const data = { run: run.id, what: kind, text: [text, left].filter(Boolean).join(" ").slice(0, 20_000) };
				(await tx.doc(Unsaid)).news.push({ key: `${run.key}:${key}`, conversation: conversationId, data });
			},
			release: async (run, ctx) => (inRepository(run) ? (await repositoryFor(run)).release(run, ctx) : undefined),
		};

		bundle = createWorkflows(DURABLE_API, workflowHost);

		// Install workflow tasks + step extension (finish_step marked direct: true) + step role instructions always,
		// so stored runs resume after restarts and step conversations keep finish_step and their role prompt.
		const roleSection = section("workflow-role", async ({ conversationId, read }, context) => {
			const state = await read.snapshot(bundle.doc, context);
			for (const saved of Object.values(state?.runs ?? {})) {
				const active = saved.activeStep;
				if (active?.kind !== "agent" || active.conversationId !== conversationId) continue;
				const step = stepOf(saved.run, active.step);
				if (step?.kind !== "agent") continue;
				const roleSpec = live.roles.find((r) => r.name === step.agent);
				if (roleSpec === undefined || !roleSpec.instructions.trim()) return undefined;
				return `Role: ${roleSpec.name}\n\n${roleSpec.instructions.trim()}`;
			}
			return undefined;
		});

		const tasksExtension = defineExtension({
			name: workflowsPlugin.id("tasks"),
			tasks: bundle.extension.tasks,
			sections: [roleSection],
		});

		const stepExtension = defineExtension({
			name: bundle.stepExtension.name,
			tasks: bundle.stepExtension.tasks,
			hooks: bundle.stepExtension.hooks,
			tools: bundle.stepExtension.tools?.map((tool) => ({ ...tool, direct: true })),
		});

		self.contribute(HarnessPlugins, [tasksExtension, stepExtension]);

		// Coordinator tools wrapped under the plugin's namespace (`chrisbyboston__workflows__settings__*`), scope: "main".
		const startInner = toolByName(bundle.extension, "start_workflow");
		const statusInner = toolByName(bundle.extension, "workflow_status");
		const messageInner = toolByName(bundle.extension, "message_workflow");
		const changePlanInner = toolByName(bundle.extension, "change_plan");

		const toolName = (verb: string) => agentTool(WorkflowsKind.name, verb);

		const startTool = defineTool({
			name: toolName("start"),
			description:
				"Starts a workflow run from a predefined workflow name (e.g. `coding`) or a full workflow `definition` you wrote. " +
				"Answers `{ text, run, digest }`.",
			scope: "main",
			replay: "safe",
			parameters: obj({
				workflow: opt(described(str({ min: 1 }), "Name of a predefined workflow (e.g. coding)")),
				definition: opt(described(map(unknown()), "A full workflow definition object you wrote")),
				request: described(str({ min: 1 }), "The complete request for the workflow run"),
			}),
			structuredOutputSchema: obj({
				text: str(),
				run: opt(str()),
				digest: opt(str()),
			}),
			execute: async (args, api, context) => {
				const plan = args.workflow === undefined ? args.definition : PREDEFINED_WORKFLOWS[args.workflow];
				if (live.repository !== null && live.target === null && isRecord(plan) && plan.workspace === "git")
					// The host lacks the profile, or has it by now; either way it says so before anything starts.
					try {
						await hostRepository(live.repository.profile);
						return failed("The host's repository profile has just changed. Start again.");
					} catch (error) {
						return failed(error instanceof Error ? error.message : String(error));
					}
				const res = unwrapToolResult(await startInner.execute(args as never, api as ToolExecutionApi, context));
				if (res.isError) return { isError: true, output: [{ type: "text", text: res.text }] };
				const run = detailStr(res.details, "run");
				const digest = detailStr(res.details, "digest");
				return answered({
					text:
						`Started ${args.workflow ?? "the workflow"} as run ${run} (plan ${digest}). It works on its own, and people see ` +
						"its progress in the Workflows pane. You get a message here once it has finished or was stopped; if it pauses, " +
						"the person is asked directly. End your turn now: do not wait for it or poll its status.",
					...(run === undefined ? {} : { run }),
					...(digest === undefined ? {} : { digest }),
				});
			},
		});

		const statusTool = defineTool({
			name: toolName("status"),
			description:
				"Reads the status, plan digest, steps, artifacts and pause reason of a workflow run, or lists all runs in this session. " +
				"For a question about a run, not to wait for one: a message tells you when it ends.",
			scope: "main",
			replay: "safe",
			parameters: obj({
				run: opt(described(str({ min: 1 }), "Run id to inspect; omit to list all runs")),
			}),
			structuredOutputSchema: obj({
				text: str(),
				run: opt(str()),
				status: opt(str()),
				digest: opt(str()),
			}),
			execute: async (args, api, context) => {
				const res = unwrapToolResult(await statusInner.execute(args as never, api as ToolExecutionApi, context));
				if (res.isError) return { isError: true, output: [{ type: "text", text: res.text }] };
				const run = detailStr(res.details, "run");
				const status = detailStr(res.details, "status");
				const digest = detailStr(res.details, "digest");
				return answered({
					text: res.text,
					...(run === undefined ? {} : { run }),
					...(status === undefined ? {} : { status }),
					...(digest === undefined ? {} : { digest }),
				});
			},
		});

		const messageTool = defineTool({
			name: toolName("message"),
			description:
				"Sends a steer message to a running agent step. Cannot answer a paused run (paused runs wait for a verified person in the Inbox).",
			scope: "main",
			replay: "safe",
			parameters: obj({
				run: described(str({ min: 1 }), "The run id"),
				message: described(str({ min: 1 }), "Message for the running agent step"),
			}),
			structuredOutputSchema: obj({ text: str() }),
			execute: async (args, api, context) => {
				const res = unwrapToolResult(await messageInner.execute(args as never, api as ToolExecutionApi, context));
				if (res.isError) return { isError: true, output: [{ type: "text", text: res.text }] };
				return answered({ text: res.text });
			},
		});

		const changePlanTool = defineTool({
			name: toolName("change-plan"),
			description: "Replaces the unfinished steps of a workflow run, based on its current plan digest.",
			scope: "main",
			replay: "safe",
			parameters: obj({
				run: described(str({ min: 1 }), "The run id"),
				base: described(str({ min: 1 }), "Digest of the current plan this change is based on"),
				definition: described(map(unknown()), "The replacement workflow definition"),
				reason: described(str({ min: 1 }), "Why the plan is changing"),
			}),
			structuredOutputSchema: obj({ text: str() }),
			execute: async (args, api, context) => {
				const res = unwrapToolResult(
					await changePlanInner.execute(args as never, api as ToolExecutionApi, context),
				);
				if (res.isError) return { isError: true, output: [{ type: "text", text: res.text }] };
				return answered({ text: res.text });
			},
		});

		const stopTool = defineTool({
			name: toolName("stop"),
			description: "Stops a workflow run, ends every conversation and task it owns, and cleans up its workspace.",
			scope: "main",
			replay: "safe",
			parameters: obj({
				run: described(str({ min: 1 }), "The run id"),
			}),
			structuredOutputSchema: obj({ text: str() }),
			execute: async (args, api, context) => {
				const { known, message } = await stopRun(args.run, String(api.taskId), context, (write) =>
					api.commit(write, context),
				);
				if (!known) return { isError: true, output: [{ type: "text", text: message }] };
				return answered({ text: message });
			},
		});

		const coordinatorSection = section("workflows", async ({ conversationId, read }, context) => {
			const state = await read.snapshot(bundle.doc, context);
			// Omit coordinator instructions inside active step conversations.
			for (const saved of Object.values(state?.runs ?? {})) {
				if (saved.activeStep?.kind === "agent" && saved.activeStep.conversationId === conversationId) {
					return undefined;
				}
			}
			const roles = live.roles.map((r) => r.name);
			const lines = [
				`Workflow tools (in namespace \`${WorkflowsKind.name.replaceAll(".", "__")}\`): ` +
					"`start`, `status`, `message`, `change_plan`, `stop`.",
				`Predefined workflows: ${Object.keys(PREDEFINED_WORKFLOWS).join(", ")}.`,
				roles.length > 0
					? `Configured roles: ${roles.join(", ")}. Actions: ${qualify}, ${merge}. Artifacts: ${commitKind}, ${pullRequestKind}.`
					: "No roles are configured yet in Workflows settings.",
			];
			const activeRuns = Object.values(state?.runs ?? {}).filter(
				(s) => s.run.status === "running" || s.run.status === "paused" || s.run.status === "stopping",
			);
			if (activeRuns.length > 0) {
				lines.push("Active runs:");
				for (const saved of activeRuns) {
					const { run } = saved;
					const detail = run.paused
						? `paused at ${run.paused.step} (${run.paused.cause}): ${run.paused.reason}`
						: run.current
							? `${run.status} on ${run.current.step} (turn ${run.current.turn})`
							: run.status;
					lines.push(
						`- ${saved.id}${saved.name ? ` (${saved.name})` : ""}: ${detail} [plan ${planOf(run).digest}]`,
					);
				}
			}
			return lines.join("\n");
		});

		const coordinatorTools = [startTool, statusTool, messageTool, changePlanTool, stopTool];

		thingHarness(self, WorkflowsKind, (things, objects) => {
			live.objects = objects;
			const nearest = things.at(-1);
			const use = nearest === undefined ? undefined : withTicks(nearest.ref, "use");
			if (nearest === undefined || use === undefined) {
				live.repository = null;
				live.target = null;
				live.policy = null;
				live.roles = [];
				return {};
			}
			const repo = use.repository.value;
			const policy = use.policy.value;
			const roles = use.roles.value;
			live.repository = repo;
			live.target = use.target.value;
			live.policy = policy;
			live.roles = roles;
			const again = againAll(
				againWhen([use.repository], (value) => JSON.stringify(value)),
				againWhen([use.target], (value) => value),
				againWhen([use.policy], (value) => JSON.stringify(value)),
				againWhen([use.roles], (value) => JSON.stringify(value)),
			);
			return {
				description: "Workflows: start, inspect, message, replan and stop durable repository workflows.",
				tools: coordinatorTools,
				prompt: [coordinatorSection],
				again,
			};
		});

		// Live document observation: drives both Inbox pause requests and the Workflows side pane (`WorkflowRuns`).
		const pauseRequests = new Map<string, RequestId>();
		/** The questions of this session not taken back yet, and the work under way on each. */
		const questions = new Map<string, Question>();
		const asked = new Map<string, Asking>();
		let lastDocState: Readonly<WorkflowDocState> | undefined;
		let docWatch: Awaited<ReturnType<OpenHarness["durable"]["watchDoc"]>>;
		let newsWatch: { stop(): unknown } | undefined;
		let watchedHarness: OpenHarness | undefined;
		const docListeners = new Set<() => void>();
		/** Stops keeping the runs of the harness under watch alive. */
		let detachRuns: (() => void) | undefined;

		const publishRuns = (): void => {
			broadcastRuns(buildRunViews(lastDocState, sessionSettings.value, pauseRequests));
		};

		/**
		 * Asks question `key` in the Inbox, takes a person's answer to the run, and withdraws it once the pause has ended,
		 * however that happened. It is written down first, so a worker that dies in between leaves it to the next one.
		 */
		const ask = async (open: OpenHarness, key: string, question: Question, asking: Asking): Promise<void> => {
			const session = runtime.value.session;
			const { run, turn, step, cause, reason, conversation, call } = question;
			const { context } = asking;
			await open.durable.commit(async (tx) => {
				(await tx.doc(Questions)).open[key] ??= question;
			}, context);
			const { request } = await runtime.value.host.root(
				async (ctx) =>
					(await ctx.get(SessionRequestWrites, { session })).raise(
						{
							type: WorkflowPauseRequest.name,
							input: { run, step, cause, reason },
							why: `Workflow ${run} paused at ${step} (${cause}) and needs a person's answer.`,
							origin: { conversation, toolCall: `workflow:${key}` },
							invocation: call,
						},
						ctx,
					),
				context,
			);
			pauseRequests.set(key, request);
			publishRuns();

			const watching = withCancel(context);
			void asking.ended.promise.then(() => watching.cancel());
			const outcome = await runtime.value.host
				.root(async (ctx) => {
					const tracker = await ctx.get(WorkflowPauseOutcome, { session, request });
					return until(tracker.outcome, (value: PauseOutcome) => value.kind !== "open", ctx);
				}, watching.context)
				.catch((error: unknown) => {
					if (watching.context.abortSignal?.aborted && !context.abortSignal?.aborted) return undefined;
					throw error;
				});
			if (outcome?.kind === "resolved") {
				const by = { kind: "person", id: outcome.person } as const;
				const answer = { runId: run, turn, by, message: outcome.text, callKey: `request:${request}` };
				await open.durable.commit((tx) => bundle.answer(tx, answer), context);
			}

			await asking.ended.promise;
			await runtime.value.host
				.root(async (ctx) => (await ctx.get(SessionRequestWrites, { session })).withdraw({ request }, ctx), context)
				.catch((error: unknown) => {
					// Refused: it has expired or is gone, so nobody can answer it any more.
					if (!isChordError(error, "invalid") && !isChordError(error, "forbidden") && !isChordError(error, "gone"))
						throw error;
				});
			await open.durable.commit(async (tx) => {
				delete (await tx.doc(Questions)).open[key];
			}, context);
			questions.delete(key);
		};

		/** Places one message in its conversation, unless a worker before this one has. */
		const say = async (open: OpenHarness, { key, conversation, data }: UnsaidNews): Promise<void> => {
			const to = await open.durable.conversation(conversation, BACKGROUND_CONTEXT);
			await open.durable.commit(async (tx) => {
				const unsaid = await tx.doc(Unsaid);
				const at = unsaid.news.findIndex((one) => one.key === key);
				if (at < 0) return;
				const requestId = `workflow-news:${key}`;
				if (data.what === "paused")
					// Only shown: a person answers it, and the agent's prompt names the paused run whenever it works next.
					await to?.admit(tx, { type: "write", requestId, entry: { kind: RunNews.kind, data } });
				else {
					const author = { kind: "plugin", plugin: workflowsPlugin.name, name: "Workflows" } as const;
					const said = `Run ${data.run} ${data.what === "finished" ? "has finished" : "was stopped"}. ${data.text}\n\nTell the person what came of it.`;
					const draft = inputDraft(author, said, [], { kind: RunNews.kind, data });
					await to?.admit(tx, { ...draft, requestId, whenBusy: "steer" });
				}
				unsaid.news.splice(at, 1);
			}, BACKGROUND_CONTEXT);
		};

		/** Says what `open`'s runs write down, in order, starting with what the last worker left. */
		const sayNews = async (open: OpenHarness): Promise<void> => {
			await open.durable.commit(async (tx) => void (await tx.doc(Unsaid)), BACKGROUND_CONTEXT);
			const watch = await open.durable.watchDoc(Unsaid, BACKGROUND_CONTEXT);
			if (watch === undefined) return;
			const over = () => watchedHarness !== open || open.closing;
			if (over()) return void watch.stop();
			newsWatch = watch;
			const sayAll = async (news: readonly UnsaidNews[]) => {
				try {
					if (news.length > 0) await open.ready(BACKGROUND_CONTEXT);
					for (const one of news) if (!over()) await say(open, one);
				} catch (error) {
					if (!over()) reportError("workflows: tell the chat about a run", error, BACKGROUND_CONTEXT);
				}
			};
			const left = sayAll(watch.value.news);
			watch.start(async (call) => {
				await left;
				if (call.kind === "value") await sayAll(call.value.news);
			});
		};

		const startAsking = (open: OpenHarness, key: string, question: Question): Asking => {
			const asking: Asking = { ...withCancel(BACKGROUND_CONTEXT), ended: Promise.withResolvers<void>() };
			asked.set(key, asking);
			void ask(open, key, question, asking)
				.catch((error: unknown) => {
					if (asking.context.abortSignal?.aborted || open.closing || runtime.value.ending) return;
					if (error instanceof Error && /host is closed|released/i.test(error.message)) return;
					reportError(`workflows: question ${key}`, error, BACKGROUND_CONTEXT);
				})
				.finally(() => {
					if (asked.get(key) === asking) {
						asked.delete(key);
						pauseRequests.delete(key);
					}
					asking.cancel();
				});
			return asking;
		};

		const syncPauses = (open: OpenHarness, state: Readonly<WorkflowDocState>): void => {
			const now = new Set<string>();
			for (const { id, run, originConversationId, callTaskId } of Object.values(state.runs)) {
				if (run.status !== "paused" || run.paused === undefined) continue;
				const { turn, step, cause, reason } = run.paused;
				const key = `${id}:turn:${turn}`;
				now.add(key);
				if (questions.has(key)) continue;
				const conversation = conversationKey(originConversationId);
				const call = String(callTaskId);
				questions.set(key, { run: id, turn, step, cause, reason: reason.slice(0, 20_000), conversation, call });
			}
			for (const [key, question] of questions) {
				const asking = asked.get(key) ?? startAsking(open, key, question);
				if (!now.has(key)) asking.ended.resolve();
			}
		};

		const detachDocWatch = (): void => {
			const current = docWatch;
			docWatch = undefined;
			watchedHarness = undefined;
			if (current !== undefined) void current.stop();
			void newsWatch?.stop();
			newsWatch = undefined;
			for (const { cancel } of asked.values()) cancel();
			asked.clear();
			questions.clear();
			pauseRequests.clear();
			detachRuns?.();
			detachRuns = undefined;
		};

		const attachDocWatch = (open: OpenHarness | undefined): void => {
			if (open === watchedHarness) return;
			detachDocWatch();
			if (open === undefined || open.closing) {
				lastDocState = undefined;
				publishRuns();
				return;
			}
			watchedHarness = open;
			void sayNews(open).catch((error: unknown) => {
				if (!open.closing) reportError("workflows: watch what the chat has to hear", error, BACKGROUND_CONTEXT);
			});
			// Keep this harness's runs alive while it is open, then materialize the session workflow document (so `watchDoc` always attaches even before the first run starts).
			void (async () => {
				try {
					const detach = await bundle.attach(open.durable, BACKGROUND_CONTEXT);
					if (watchedHarness !== open || open.closing) return detach();
					detachRuns = detach;
					await open.durable.commit(async (tx) => {
						await tx.doc(bundle.doc);
					}, BACKGROUND_CONTEXT);
					if (watchedHarness !== open || open.closing) return;
					const obs = await open.durable.watchDoc(bundle.doc, BACKGROUND_CONTEXT);
					if (watchedHarness !== open || open.closing) {
						if (obs !== undefined) void obs.stop();
						return;
					}
					if (obs === undefined) return;
					const left = await open.durable.snapshot(Questions, BACKGROUND_CONTEXT);
					if (watchedHarness !== open || open.closing) return void obs.stop();
					for (const [key, question] of Object.entries(left?.open ?? {})) questions.set(key, question);
					docWatch = obs;
					lastDocState = obs.value;
					syncPauses(open, obs.value);
					publishRuns();
					obs.start(async (call) => {
						if (watchedHarness !== open || open.closing) return;
						if (call.kind === "value") {
							lastDocState = call.value;
							for (const look of [...docListeners]) look();
							syncPauses(open, call.value);
							publishRuns();
						}
					});
				} catch (error: unknown) {
					if (!open.closing) reportError("workflows: watch workflow doc", error, BACKGROUND_CONTEXT);
				}
			})();
		};

		/** `runId` as saved, once it is over and its cleanup has ended or failed, or once nothing drives it any more. */
		const settledRun = async (runId: string, ctx: Context) => {
			const settled = Promise.withResolvers<SavedRun>();
			const look = () => {
				const saved = lastDocState?.runs[runId];
				const { released, lastError } = saved ?? {};
				if (saved === undefined || (!over(saved.run) && lastError === undefined)) return;
				if (released?.done === true || (released?.lastError ?? lastError) !== undefined) settled.resolve(saved);
			};
			docListeners.add(look);
			look();
			try {
				return await awaitWithContext(settled.promise, ctx);
			} finally {
				docListeners.delete(look);
			}
		};

		/** Stops `runId` for the pane or the agents' tool; "stopped" is said only of a run that left nothing to do. */
		stopRun = async (runId, callKey, ctx, commit) => {
			const queued = await commit((tx) => bundle.stop(tx, { runId, callKey }));
			if (queued === undefined) return { known: false, stopped: false, message: `Unknown run: ${runId}` };
			const { run, released, lastError } = await settledRun(runId, ctx);
			if (!over(run)) return { known: true, stopped: false, message: `Run ${runId} has not stopped. ${lastError}` };
			if (released?.done !== true)
				return {
					known: true,
					stopped: false,
					message: `Run ${runId} works on nothing any more, but its cleanup waits: ${released?.lastError}`,
				};
			if (run.status === "finished")
				return { known: true, stopped: false, message: `Run ${runId} had already finished.` };
			const more = released.report ? ` ${released.report}` : "";
			return { known: true, stopped: true, message: `Run ${runId} stopped.${more}` };
		};

		answerHandler = async ({ run, turn, text }, person, ctx) => {
			const open = harness.value;
			if (open === undefined || open.closing) throw invalid("args", "Session worker is not running.");
			const receipt = await open.durable.commit(
				(tx) =>
					bundle.answer(tx, {
						runId: run,
						turn,
						by: { kind: "person", id: person },
						message: text,
						callKey: `pane:turn:${turn}`,
					}),
				ctx,
			);
			if (receipt.status === "refused") throw invalid("args", receipt.message);
		};

		stopHandler = async (runId, ctx) => {
			const open = harness.value;
			if (open === undefined || open.closing) {
				return { stopped: false, message: "Session worker is not running." };
			}
			const { stopped, message } = await stopRun(runId, `ui-stop:${runId}:${Date.now()}`, ctx, (write) =>
				open.durable.commit(write, ctx),
			);
			return { stopped, message };
		};

		self.open(
			async () => {
				attachDocWatch(harness.value);
				return () => {
					answerHandler = undefined;
					stopHandler = undefined;
					detachDocWatch();
				};
			},
			(cleanup) => {
				cleanup();
			},
		);
		self.on(harness, ({ value }) => attachDocWatch(value));
		self.on(sessionSettings, () => publishRuns());
	});

	host.serve(
		WorkflowRuns,
		(_params, _principal, _admitted, runsSelf) => {
			const rows = runsSelf.writable<WorkflowRunView[]>(currentRuns);
			runsSelf.open(
				async () => {
					let open = true;
					rows.set(currentRuns);
					const onChange = (next: readonly WorkflowRunView[]) => {
						if (open) rows.set([...next]);
					};
					listeners.add(onChange);
					return () => {
						open = false;
						listeners.delete(onChange);
					};
				},
				(unsubscribe) => {
					unsubscribe();
				},
			);
			return {
				runs: () => runsSelf.derive([rows], ([runs]) => runs),
				answerRun: async (answer, ctx) => {
					// The session's agents hold every tick on their own worker, so the tick alone does not say a person asks.
					const { principal } = ctx;
					if (principal?.kind !== "person") throw forbidden("workflows: only a person can answer a paused run");
					if (answerHandler === undefined) throw invalid("args", "Session worker is not running.");
					await answerHandler(answer, principal.person, ctx);
					return null;
				},
				stopRun: async ({ run: runId }, ctx) => {
					if (stopHandler === undefined) {
						return { stopped: false, message: "Session worker is not running." };
					}
					return stopHandler(runId, ctx);
				},
			};
		},
		{ admit: admitBySessionAccess(WorkflowRuns) },
	);
});

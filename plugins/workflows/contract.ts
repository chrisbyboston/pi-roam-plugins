// Shared contracts of chrisbyboston.workflows:
// - WorkflowsKind: Admin-only settings on a place (Global or Project), read by agents and people.
// - WorkflowPauseRequest + WorkflowPauseOutcome: Inbox requests for paused runs.
// - WorkflowRuns: live session runs served by the worker for the Workflows side pane.

import {
	admin,
	arr,
	bool,
	type IdOf,
	int,
	lit,
	map,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	participant,
	type RequestId,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice, ToolsAllowlist } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { workflowsPlugin } from "./plugin.ts";

/** What a place says of its repository: which of this host's profiles, and what a change there must pass. */
export const RepositorySettings = obj({
	/** A profile of the host's `chrisbyboston.workflows.json`: where Git and CI run is the operator's to say, never a place's. */
	profile: str({ min: 1, max: 100 }),
	/** Target branch name. */
	base: str({ min: 1, max: 200 }),
	/** Commands a CI receipt must show as passed (`["./scripts/check"]`). */
	requiredChecks: arr(str({ min: 1, max: 500 })),
});
export type RepositorySettings = Static<typeof RepositorySettings>;

/** One repository profile as the host's operator writes it: everything that decides what runs on the host, and where. */
export const HostRepository = obj({
	/** `owner/name`, as CI and policies know it. */
	repository: str({ min: 1, max: 200 }),
	/** The full path of the operator's checkout. Runs work in worktrees outside it; Git runs its hooks and configuration. */
	checkout: str({ min: 1, max: 1_000 }),
	/** Git remote name; `origin` when left out. */
	remote: opt(str({ min: 1, max: 200 })),
	/** The full path of a folder outside the checkout, for the runs' worktrees. */
	worktrees: str({ min: 1, max: 1_000 }),
	/** The `dispatch-ci` command and its first arguments; `dispatch-ci` on PATH when left out. */
	ciCommand: opt(arr(str({ min: 1, max: 1_000 }))),
	/** The full path of the CI worker's configuration. */
	ciConfig: str({ min: 1, max: 1_000 }),
	/** CI workers whose receipts count, each with its Ed25519 public keys (PEM). */
	trustedKeys: map(arr(str({ min: 1, max: 4_000 }))),
});
export type HostRepository = Static<typeof HostRepository>;

/** This host's repository profiles, for a session's own worker. */
export const WorkflowHostRepositories = workflowsPlugin.remote("host-repositories", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server({}),
	admission: obj({}),
	methods: {
		find: method(
			obj({ profile: str({ min: 1, max: 100 }) }),
			obj({ found: union([HostRepository, nul()]), problem: union([str(), nul()]) }),
		),
	},
});

/** One requirement of a target merge policy (matches `@dispatch/workflow`'s `Requirement`). */
export const PolicyRequirement = union([
	obj({ receipt: str({ min: 1, max: 100 }) }),
	obj({ review: str({ min: 1, max: 100 }), independent: opt(bool()) }),
]);
export type PolicyRequirement = Static<typeof PolicyRequirement>;

/**
 * What a merge needs. Its target is always the repository and base branch configured beside it (`targetOf`), so nobody can
 * write a rule for one branch and have it used on another. A missing policy means nothing merges.
 */
export const MergePolicy = obj({
	allows: arr(str({ min: 1, max: 100 })),
	requires: arr(PolicyRequirement),
});
export type MergePolicy = Static<typeof MergePolicy>;

/** One named agent role a workflow step may assign. */
export const WorkflowRole = obj({
	name: str({ min: 1, max: 100 }),
	instructions: str({ max: 50_000 }),
	model: ModelChoice,
	tools: union([ToolsAllowlist, nul()]),
});
export type WorkflowRole = Static<typeof WorkflowRole>;

/** Partial update to a Workflows settings thing; omitted fields stay unchanged. */
export const WorkflowsChange = obj({
	/** Another profile or base branch drops the policy, unless `policy` brings the new one's. */
	repository: opt(union([RepositorySettings, nul()])),
	policy: opt(union([MergePolicy, nul()])),
	roles: opt(arr(WorkflowRole)),
});
export type WorkflowsChange = Static<typeof WorkflowsChange>;

/**
 * Workflows settings on a place (Global or a Project): changed only by Admins (`for: "people"`, `atLeast: admin`) and
 * never by the agents that run in it. Agents may neither create nor hide nor edit a settings thing.
 */
export const WorkflowsKind = workflowsPlugin.thing("settings", {
	version: 1,
	override: true,
	state: {
		repository: union([RepositorySettings, nul()]),
		/** `owner/name#base` of the profile and base branch; `null` with no repository, or while the host lacks the profile. */
		target: union([str(), nul()]),
		/** The policy for this target. */
		policy: union([MergePolicy, nul()]),
		roles: arr(WorkflowRole),
		/** The host's profiles an Admin may pick. */
		profiles: arr(obj({ name: str(), repository: str() })),
	},
	methods: {
		configure: method(WorkflowsChange),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["repository", "target", "policy", "roles"],
			atLeast: viewer,
		},
		use: { label: messages.message("tickUse"), for: "agents", gives: ["read"], atLeast: viewer },
		// Admins only, people only: agents can never weaken merge policy, keys, or roles.
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			atLeast: admin,
			gives: ["read", "profiles", "configure"],
		},
	},
	make: { atLeast: admin, for: "people" },
	placeAtLeast: admin,
	input: WorkflowsChange,
});

export type WorkflowsId = IdOf<typeof WorkflowsKind>;
export const WorkflowsId = str<WorkflowsId>();
const RequestIdSchema = str<RequestId>();

/** Input shown in the Inbox when a workflow run pauses and needs a person's decision. */
export const PauseRequestInput = obj({
	run: str({ min: 1, max: 100 }),
	step: str({ min: 1, max: 100 }),
	cause: str({ min: 1, max: 100 }),
	reason: str({ max: 20_000 }),
});
export type PauseRequestInput = Static<typeof PauseRequestInput>;

/** Answer a verified person submits from the Inbox. */
export const PauseRequestAnswer = obj({
	text: str({ min: 1, max: 20_000 }),
});
export type PauseRequestAnswer = Static<typeof PauseRequestAnswer>;

/**
 * A paused workflow run's question in the Inbox. `notice: false` keeps the answer from starting an agent turn:
 * the settlement goes straight to the paused run from the verified person who answered.
 */
export const WorkflowPauseRequest = workflowsPlugin.request("pause", {
	version: 1,
	input: PauseRequestInput,
	answer: PauseRequestAnswer,
	answeredBy: { atLeast: participant },
	// Raised by the session's worker, so that it can take the question back once the run has moved on.
	raisedBy: "agents",
	workerRaise: true,
	notice: false,
	title: messages.message("pauseRequestTitle"),
	describe: ({ run, step, reason }) => `${run} (${step}): ${reason}`,
	waiting: "Waiting for a person to answer the paused workflow",
});

/** Live outcome of a paused run's Inbox request, carrying the verified answering person's id. */
export const PauseOutcome = union([
	obj({ kind: lit("open") }),
	obj({ kind: lit("gone") }),
	obj({ kind: lit("resolved"), person: PersonId, text: str() }),
	obj({ kind: lit("declined"), by: PersonId, why: opt(str()) }),
	obj({ kind: lit("expired") }),
	obj({ kind: lit("closed"), why: str() }),
]);
export type PauseOutcome = Static<typeof PauseOutcome>;

/** Worker-to-server live watch of a paused run's request outcome. Worker-only admission. */
export const WorkflowPauseOutcome = workflowsPlugin.remote("pause-outcome", {
	version: 1,
	params: { session: SessionId, request: RequestIdSchema },
	hostAddress: () => Server({}),
	admission: obj({}),
	state: { outcome: PauseOutcome },
});

/** What the chat hears of a run it started; its data is stored, so a changed shape is a new entry kind. */
export type RunNewsData = { run: string; what: "paused" | "finished" | "stopped"; text: string };
export const RunNews = workflowsPlugin.entry<RunNewsData>("news");

/** One step of a workflow run as shown in the side pane. */
export const WorkflowStepView = obj({
	name: str(),
	kind: oneOf("agent", "action", "wait"),
	role: opt(str()),
	action: opt(str()),
	state: oneOf("pending", "running", "done", "paused", "failed"),
	turn: opt(int()),
	attempt: opt(int()),
	summary: opt(str()),
	revisions: map(str()),
	conversation: opt(ConversationKey),
	agentName: opt(str()),
});
export type WorkflowStepView = Static<typeof WorkflowStepView>;

/** One CI check result with its signed evidence. */
export const WorkflowCiView = obj({
	turn: int(),
	step: str(),
	verdict: oneOf("pass", "fail"),
	cause: opt(str()),
	commit: opt(str()),
	summary: str(),
	evidence: opt(str()),
	stages: opt(arr(obj({ command: str(), exitCode: union([int(), nul()]), ms: int() }))),
});
export type WorkflowCiView = Static<typeof WorkflowCiView>;

/** One reviewer verdict and its findings. */
export const WorkflowReviewView = obj({
	turn: int(),
	step: str(),
	role: str(),
	verdict: oneOf("pass", "fail"),
	cause: opt(str()),
	revisions: map(str()),
	summary: str(),
});
export type WorkflowReviewView = Static<typeof WorkflowReviewView>;

/** One artifact produced during the run. */
export const WorkflowArtifactView = obj({
	name: str(),
	revision: str(),
	step: str(),
	turn: int(),
});
export type WorkflowArtifactView = Static<typeof WorkflowArtifactView>;

/** What a paused run needs from a person, plus its Inbox request id once raised. */
export const WorkflowPausedView = obj({
	turn: int(),
	step: str(),
	cause: str(),
	reason: str(),
	request: union([RequestIdSchema, nul()]),
});
export type WorkflowPausedView = Static<typeof WorkflowPausedView>;

/** Complete snapshot of one workflow run in the session. */
export const WorkflowRunView = obj({
	id: str(),
	name: opt(str()),
	request: str(),
	status: oneOf("running", "paused", "stopping", "stopped", "finished"),
	planDigest: str(),
	description: str(),
	turn: int(),
	steps: arr(WorkflowStepView),
	artifacts: arr(WorkflowArtifactView),
	ci: arr(WorkflowCiView),
	reviews: arr(WorkflowReviewView),
	paused: union([WorkflowPausedView, nul()]),
	/** Whether what the run owned is cleaned up; it ends shortly before that. */
	cleaned: bool(),
	releaseReport: union([str(), nul()]),
});
export type WorkflowRunView = Static<typeof WorkflowRunView>;

/**
 * Live workflow runs of a session, served by its worker. Admitted via `admitBySessionAccess`:
 * anyone who can read the session sees runs; anyone who can stop the session can stop a run.
 */
export const WorkflowRuns = workflowsPlugin.remote("runs", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { runs: arr(WorkflowRunView) },
	methods: {
		stopRun: method(obj({ run: str({ min: 1, max: 100 }) }), obj({ stopped: bool(), message: str() })),
		/** A person's answer to run `run`, paused at `turn`, whether or not its Inbox question is still open. */
		answerRun: method(
			obj({ run: str({ min: 1, max: 100 }), turn: int({ min: 0 }), text: str({ min: 1, max: 20_000 }) }),
		),
	},
	ticks: {
		read: { gives: ["runs"] },
		send: { gives: ["answerRun"] },
		stop: { gives: ["stopRun"] },
	},
});

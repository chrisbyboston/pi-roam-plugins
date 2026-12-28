// Pure validation, subagent naming, tools allowlist, and run-view projection logic.

import { planOf } from "@dispatch/workflow";
import type { SavedRun, WorkflowDocState } from "@dispatch/workflow/durable";
import type { RequestId } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type {
	MergePolicy,
	RepositorySettings,
	WorkflowCiView,
	WorkflowReviewView,
	WorkflowRole,
	WorkflowRunView,
	WorkflowStepView,
	WorkflowsChange,
} from "./contract.ts";

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ROLE_NAME_RE = /^[a-z][a-z0-9-]*$/;
const RESERVED_NAMES = new Set(["constructor", "prototype", "main"]);

/** The tool name `@dispatch/workflow/durable` gives every step conversation. */
export const FINISH_STEP_TOOL = "finish_step";

/** Validates a partial `WorkflowsChange`; returns an error string or `undefined` if valid. */
export function validateWorkflowsChange(change: WorkflowsChange): string | undefined {
	if (change.repository !== undefined && change.repository !== null) {
		const err = validateRepositorySettings(change.repository);
		if (err !== undefined) return err;
	}
	if (change.policy !== undefined && change.policy !== null) {
		const err = validateMergePolicy(change.policy);
		if (err !== undefined) return err;
	}
	if (change.roles !== undefined) {
		const err = validateRoles(change.roles);
		if (err !== undefined) return err;
	}
	return undefined;
}

/** Validates repository settings. */
export function validateRepositorySettings(repo: RepositorySettings): string | undefined {
	if (!REPO_RE.test(repo.repository.trim())) {
		return "repository must be owner/name (letters, digits, ., _, -).";
	}
	if (!repo.checkout.trim()) return "checkout folder is required.";
	if (!repo.remote.trim()) return "remote is required.";
	if (!repo.base.trim()) return "base branch is required.";
	if (!repo.worktrees.trim()) return "worktrees folder is required.";
	if (!repo.ciConfigPath.trim()) return "dispatch-ci config path is required.";
	if (repo.ciCommand !== undefined && repo.ciCommand.length === 0) {
		return "dispatch-ci command, when set, must have at least one entry.";
	}
	for (const [worker, keys] of Object.entries(repo.trustedKeys)) {
		if (!worker.trim()) return "trustedKeys worker name must not be empty.";
		if (keys.length === 0) return `trustedKeys["${worker}"] must contain at least one public key PEM.`;
		for (const pem of keys) {
			if (!pem.includes("BEGIN PUBLIC KEY")) {
				return `trustedKeys["${worker}"] must contain PEM-encoded public keys.`;
			}
		}
	}
	return undefined;
}

/** Validates a target merge policy. */
export function validateMergePolicy(policy: MergePolicy): string | undefined {
	if (!policy.target.trim()) return "policy.target is required.";
	if (policy.allows.length === 0) return "policy.allows must list at least one action.";
	for (const req of policy.requires) {
		if ("receipt" in req) {
			if (!req.receipt.trim()) return "policy receipt requirement name must not be empty.";
		} else if (!req.review.trim()) {
			return "policy review requirement role must not be empty.";
		}
	}
	return undefined;
}

/** Validates role definitions (unique valid workflow agent names). */
export function validateRoles(roles: readonly WorkflowRole[]): string | undefined {
	const seen = new Set<string>();
	for (const role of roles) {
		if (!ROLE_NAME_RE.test(role.name) || RESERVED_NAMES.has(role.name)) {
			return `Role "${role.name}" must be a lower-case kebab name (not "main").`;
		}
		if (seen.has(role.name)) return `Duplicate role "${role.name}".`;
		seen.add(role.name);
		if (!role.model.provider || !role.model.model) {
			return `Role "${role.name}" must specify a provider and model.`;
		}
	}
	return undefined;
}

/**
 * Picks a readable, unique subagent name for a step whose conversation is not reused:
 * `base` if unused, else `base-2`, `base-3`, ...
 */
export function uniqueSubagentName(base: string, existing: ReadonlySet<string>): string {
	const clean = base.trim() || "step";
	if (!existing.has(clean)) return clean;
	let n = 2;
	while (existing.has(`${clean}-${n}`)) n++;
	return `${clean}-${n}`;
}

/**
 * Computes the subagent tools allowlist for a role: `null` stays `null` (all non-main-only tools, which already
 * includes `finish_step`); an explicit allowlist always includes `finish_step` so the step can report its outcome.
 */
export function stepToolsWithFinish(tools: readonly string[] | null): string[] | null {
	if (tools === null) return null;
	if (tools.includes(FINISH_STEP_TOOL)) return [...tools];
	return [...tools, FINISH_STEP_TOOL];
}

/** Extracts CI receipt evidence and stages from a `SavedRun` evidence entry's `data.receipt`, if present. */
function decodeReceiptPayload(data: unknown): {
	readonly evidence?: string;
	readonly stages?: readonly { readonly command: string; readonly exitCode: number | null; readonly ms: number }[];
} {
	if (typeof data !== "object" || data === null || !("receipt" in data)) return {};
	const signed = (data as { readonly receipt?: unknown }).receipt;
	if (typeof signed !== "object" || signed === null || !("payload" in signed)) return {};
	const payload = (signed as { readonly payload?: unknown }).payload;
	if (typeof payload !== "string") return {};
	try {
		const decoded = JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as {
			readonly evidence?: unknown;
			readonly stages?: unknown;
		};
		const evidence =
			typeof decoded.evidence === "string" && decoded.evidence.length > 0 ? decoded.evidence : undefined;
		const stages = Array.isArray(decoded.stages)
			? decoded.stages
					.filter(
						(s): s is { command: string; exitCode: number | null; ms: number } =>
							typeof s === "object" &&
							s !== null &&
							typeof (s as { command?: unknown }).command === "string" &&
							((s as { exitCode?: unknown }).exitCode === null ||
								typeof (s as { exitCode?: unknown }).exitCode === "number") &&
							typeof (s as { ms?: unknown }).ms === "number",
					)
					.map((s) => ({ command: s.command, exitCode: s.exitCode, ms: Math.round(s.ms) }))
			: undefined;
		return {
			...(evidence === undefined ? {} : { evidence }),
			...(stages === undefined ? {} : { stages }),
		};
	} catch {
		return {};
	}
}

/** Projects `WorkflowDocState` + `SessionSettings` + open pause request ids into `WorkflowRunView[]` (newest first). */
export function buildRunViews(
	state: Readonly<WorkflowDocState> | undefined,
	settings: SessionSettings | undefined | null,
	pauseRequests: ReadonlyMap<string, RequestId>,
): WorkflowRunView[] {
	if (state === undefined) return [];
	const known = settings?.known === true ? settings.conversations : undefined;
	return Object.values(state.runs)
		.toReversed()
		.map((saved) => buildOneRunView(saved, known, pauseRequests));
}

function buildOneRunView(
	saved: SavedRun,
	conversations: ReadonlyMap<ConversationKey, { readonly name?: string }> | undefined,
	pauseRequests: ReadonlyMap<string, RequestId>,
): WorkflowRunView {
	const { run } = saved;
	const plan = planOf(run);
	const steps: WorkflowStepView[] = plan.definition.steps.map((step) => {
		const isCurrent = run.current?.step === step.name;
		const isPaused = run.paused?.step === step.name;
		const result = run.results[step.name];
		const latestEvidence = run.evidence.findLast((ev) => ev.step === step.name);
		const convId =
			saved.activeStep?.kind === "agent" && saved.activeStep.step === step.name
				? saved.activeStep.conversationId
				: saved.conversations[step.name];
		const convKey = convId === undefined ? undefined : conversationKey(convId);
		const agentName = convKey === undefined ? undefined : conversations?.get(convKey)?.name;

		let state: WorkflowStepView["state"] = "pending";
		if (isPaused) state = "paused";
		else if (isCurrent) state = "running";
		else if (result !== undefined) state = "done";
		else if (latestEvidence?.verdict === "fail") state = "failed";

		const revisions: Record<string, string> = isCurrent
			? { ...run.current!.inputs }
			: result !== undefined
				? { ...result.inputs }
				: latestEvidence !== undefined
					? { ...latestEvidence.revisions }
					: {};
		if (step.kind === "agent" && step.produces !== undefined) {
			const produced = run.artifacts[step.produces];
			if (produced !== undefined && produced.step === step.name) {
				revisions[step.produces] = produced.revision;
			}
		}

		const summary = isPaused
			? run.paused!.reason
			: result !== undefined
				? result.summary
				: latestEvidence !== undefined
					? latestEvidence.summary
					: undefined;

		return {
			name: step.name,
			kind: step.kind,
			...(step.kind === "agent" ? { role: step.agent } : {}),
			...(step.kind === "action" ? { action: step.action } : {}),
			state,
			...(isCurrent
				? { turn: run.current!.turn, attempt: run.current!.attempt }
				: result !== undefined
					? { turn: result.turn }
					: {}),
			...(summary === undefined ? {} : { summary }),
			revisions,
			...(convKey === undefined ? {} : { conversation: convKey }),
			...(agentName === undefined ? {} : { agentName }),
		};
	});

	const artifacts = Object.entries(run.artifacts).map(([name, item]) => ({
		name,
		revision: item.revision,
		step: item.step,
		turn: item.turn,
	}));

	const ci: WorkflowCiView[] = [];
	const reviews: WorkflowReviewView[] = [];
	for (const ev of run.evidence) {
		if (ev.by.kind === "action" && ev.by.name.startsWith("ci.")) {
			const decoded = decodeReceiptPayload(ev.data);
			const commit = Object.values(ev.revisions)[0];
			ci.push({
				turn: ev.turn,
				step: ev.step,
				verdict: ev.verdict,
				...(ev.cause === undefined ? {} : { cause: ev.cause }),
				...(commit === undefined ? {} : { commit }),
				summary: ev.summary,
				...(decoded.evidence === undefined ? {} : { evidence: decoded.evidence }),
				...(decoded.stages === undefined ? {} : { stages: [...decoded.stages] }),
			});
		} else if (ev.by.kind === "agent") {
			reviews.push({
				turn: ev.turn,
				step: ev.step,
				role: ev.by.role,
				verdict: ev.verdict,
				...(ev.cause === undefined ? {} : { cause: ev.cause }),
				revisions: { ...ev.revisions },
				summary: ev.summary,
			});
		}
	}

	const pauseKey = run.paused === undefined ? undefined : `${saved.id}:turn:${run.paused.turn}`;
	const paused =
		run.paused === undefined
			? null
			: {
					turn: run.paused.turn,
					step: run.paused.step,
					cause: run.paused.cause,
					reason: run.paused.reason,
					request: pauseKey === undefined ? null : (pauseRequests.get(pauseKey) ?? null),
				};

	return {
		id: saved.id,
		...(saved.name === undefined ? {} : { name: saved.name }),
		request: run.request,
		status: run.status,
		planDigest: plan.digest,
		description: plan.definition.description,
		turn: run.turn,
		steps,
		artifacts,
		ci,
		reviews,
		paused,
		releaseReport: saved.released?.report ?? null,
	};
}

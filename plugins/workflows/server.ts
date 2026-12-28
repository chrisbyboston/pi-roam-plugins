// Server side of chrisbyboston.workflows:
// - Stores WorkflowsKind settings per place (Admin-only writes, validated before commit).
// - Serves WorkflowPauseRequest so paused runs ask verified people through the Inbox.
// - Tells a session's worker how its question in the Inbox ended, and whose answer it got.
// roam-test: keeps no state

import {
	allow,
	arr,
	constant,
	defineFacet,
	deny,
	eq,
	type FacetHost,
	invalid,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	type RequestId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import {
	ConfigFiles,
	configFile,
	RequestOutcomeOf,
	serveRequestTypes,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
	MergePolicy,
	type PauseOutcome,
	RepositorySettings,
	WorkflowPauseOutcome,
	WorkflowPauseRequest,
	WorkflowRole,
	WorkflowsChange,
	WorkflowsId,
	WorkflowsKind,
} from "./contract.ts";
import { findProfile, pickable, serveHostRepositories, targetIn, WorkflowsHostFile } from "./host-file.ts";
import { workflowsPlugin } from "./plugin.ts";
import { validateWorkflowsChange } from "./validation.ts";

/** One stored row per WorkflowsKind settings thing (JSON-serialized fields). */
const Rows = workflowsPlugin.table("settings", {
	version: 1,
	columns: {
		workflows: WorkflowsId,
		repositoryJson: opt(str()),
		policyJson: opt(str()),
		/** The target the policy was written for: it counts for no other, whoever changes what the settings point at. */
		policyFor: opt(str()),
		rolesJson: str({ default: "[]" }),
	},
	key: ["workflows"],
});

const WorkflowsValues = obj({
	repository: union([RepositorySettings, nul()]),
	policy: union([MergePolicy, nul()]),
	policyFor: union([str(), nul()]),
	roles: arr(WorkflowRole),
});
type WorkflowsValues = Static<typeof WorkflowsValues>;

const DEFAULTS: WorkflowsValues = { repository: null, policy: null, policyFor: null, roles: [] };

/** Server-only store for WorkflowsKind settings. */
export const WorkflowsStore = workflowsPlugin.local("settings-store", {
	version: 1,
	params: {},
	members: {
		values: queries(WorkflowsValues, { ofWorkflows: obj({ workflows: WorkflowsId }) }),
		configure: method(obj({ workflows: WorkflowsId, change: WorkflowsChange })),
		remove: method(obj({ workflows: WorkflowsId })),
	},
});

function parseJson<T>(raw: string | undefined, fallback: T): T {
	if (raw === undefined || raw === "") return fallback;
	return JSON.parse(raw) as T;
}

export default defineFacet((host, self) => {
	serveWorkflowsStore(host);
	serveRequestTypes(self, [WorkflowPauseRequest]);
	servePauseOutcome(host);
	self.contribute(ConfigFiles, [WorkflowsHostFile]);
	serveHostRepositories(host);

	thingServer(host, WorkflowsKind, {
		implement: ({ thing: workflows, self: thingSelf }) => {
			const store = thingSelf.get(WorkflowsStore, {});
			const file = thingSelf.follow(configFile(thingSelf, WorkflowsHostFile).attach);
			return {
				repository: () => {
					const row = thingSelf.liveQuery(store.values.ofWorkflows, { workflows }, { first: 1 });
					return thingSelf.derive([row], ([{ rows: found }]) => (found[0] ?? DEFAULTS).repository);
				},
				target: () => {
					const row = thingSelf.liveQuery(store.values.ofWorkflows, { workflows }, { first: 1 });
					return thingSelf.derive([row, file], ([{ rows: found }, state]) =>
						targetIn(state, (found[0] ?? DEFAULTS).repository),
					);
				},
				policy: () => {
					const row = thingSelf.liveQuery(store.values.ofWorkflows, { workflows }, { first: 1 });
					return thingSelf.derive([row, file], ([{ rows: found }, state]) => {
						const { repository, policy, policyFor } = found[0] ?? DEFAULTS;
						return policyFor !== null && policyFor === targetIn(state, repository) ? policy : null;
					});
				},
				profiles: () => thingSelf.derive([file], ([state]) => pickable(state)),
				roles: () => {
					const row = thingSelf.liveQuery(store.values.ofWorkflows, { workflows }, { first: 1 });
					return thingSelf.derive([row], ([{ rows: found }]) => (found[0] ?? DEFAULTS).roles);
				},
				configure: async (change, ctx) => {
					const problem = validateWorkflowsChange(change);
					if (problem !== undefined) throw invalid("args", problem);
					return store.configure({ workflows, change }, ctx);
				},
			};
		},
		making: async ({ thing: workflows, input }, ctx) => {
			const problem = validateWorkflowsChange(input);
			if (problem !== undefined) throw invalid("args", problem);
			await (await ctx.get(WorkflowsStore, {})).configure({ workflows, change: input }, ctx);
		},
		deleted: async (workflows, ctx) => {
			await (await ctx.get(WorkflowsStore, {})).remove({ workflows }, ctx);
		},
	});
});

function serveWorkflowsStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(WorkflowsStore, (_params, self) => {
		const rows = self.table(Rows);
		const file = self.follow(configFile(self, WorkflowsHostFile).attach);
		return {
			values: self.queries(
				rows,
				{
					map: ({ repositoryJson, policyJson, policyFor, rolesJson }) => ({
						repository: parseJson<RepositorySettings | null>(repositoryJson, null),
						policy: parseJson<MergePolicy | null>(policyJson, null),
						policyFor: policyFor ?? null,
						roles: parseJson<Static<typeof WorkflowRole>[]>(rolesJson, []),
					}),
					reads: ["repositoryJson", "policyJson", "policyFor", "rolesJson"],
				},
				{
					ofWorkflows: ({ workflows }: { workflows: WorkflowsId }) =>
						query(Rows).where((row) => eq(row.workflows, workflows)),
				},
			),
			configure: ({ workflows, change }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, { workflows });
					const nextRepo =
						change.repository === undefined
							? parseJson<RepositorySettings | null>(row?.repositoryJson, null)
							: change.repository;
					if (change.repository) {
						const found = findProfile(file.value, change.repository.profile);
						if ("problem" in found) throw invalid("args", found.problem);
					}
					const target = targetIn(file.value, nextRepo);
					// A rule for one branch must never be used on another, so another target starts with none.
					const kept =
						change.repository === undefined || row?.policyFor === target
							? parseJson<MergePolicy | null>(row?.policyJson, null)
							: null;
					const nextPolicy = change.policy === undefined ? kept : change.policy;
					const policyFor = change.policy === undefined ? row?.policyFor : target;
					if (change.policy && target === null)
						throw invalid("args", "A merge policy is for a repository: pick one first.");
					const nextRoles =
						change.roles === undefined
							? parseJson<Static<typeof WorkflowRole>[]>(row?.rolesJson, [])
							: change.roles;
					tx.put(rows, {
						workflows,
						...(nextRepo === null ? {} : { repositoryJson: JSON.stringify(nextRepo) }),
						...(nextPolicy === null || policyFor == null
							? {}
							: { policyJson: JSON.stringify(nextPolicy), policyFor }),
						rolesJson: JSON.stringify(nextRoles),
					});
					return null;
				}, ctx),
			remove: ({ workflows }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(rows, { workflows });
					return null;
				}, ctx),
		};
	});
}

function servePauseOutcome(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		WorkflowPauseOutcome,
		({ request }: { request: RequestId }, _principal, _admitted, self) => {
			const tracked = self.get(RequestOutcomeOf, { request });
			return {
				outcome: self.derive([tracked.outcome], ([raw]): PauseOutcome => {
					if (raw.kind === "open") return { kind: "open" };
					if (raw.kind === "gone") return { kind: "gone" };
					if (raw.kind === "resolved") {
						const first = raw.answers[0];
						const answerObj = raw.result;
						const text =
							typeof answerObj === "object" &&
							answerObj !== null &&
							!Array.isArray(answerObj) &&
							typeof answerObj.text === "string"
								? answerObj.text
								: "";
						if (first !== undefined && text.length > 0) {
							return { kind: "resolved", person: first.person, text };
						}
						return { kind: "closed", why: "invalid-answer" };
					}
					if (raw.kind === "declined") {
						return {
							kind: "declined",
							by: raw.by,
							...(raw.why === undefined ? {} : { why: raw.why }),
						};
					}
					if (raw.kind === "expired") return { kind: "expired" };
					return { kind: "closed", why: raw.why };
				}),
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? allow({})
						: deny("workflows: a session's own worker only"),
				),
		},
	);
}

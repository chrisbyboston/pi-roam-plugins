// Server side of chrisbyboston.workflows:
// - Stores WorkflowsKind settings per place (Admin-only writes, validated before commit).
// - Serves WorkflowPauseRequest so paused runs ask verified people through the Inbox.
// - Bridges worker-only WorkflowPauses / WorkflowPauseOutcome to Pi Roam's Things requests store.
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
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	ConfigFiles,
	RequestOutcomeOf,
	raiseAsServer,
	serveRequestTypes,
	Things,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
	MergePolicy,
	type PauseOutcome,
	RepositorySettings,
	WorkflowPauseOutcome,
	WorkflowPauseRequest,
	WorkflowPauses,
	WorkflowRole,
	WorkflowsChange,
	WorkflowsId,
	WorkflowsKind,
} from "./contract.ts";
import { serveCiProfiles, WorkflowsHostFile } from "./host-file.ts";
import { workflowsPlugin } from "./plugin.ts";
import { validateWorkflowsChange } from "./validation.ts";

/** One stored row per WorkflowsKind settings thing (JSON-serialized fields). */
const Rows = workflowsPlugin.table("settings", {
	version: 1,
	columns: {
		workflows: WorkflowsId,
		repositoryJson: opt(str()),
		policyJson: opt(str()),
		rolesJson: str({ default: "[]" }),
	},
	key: ["workflows"],
});

const WorkflowsValues = obj({
	repository: union([RepositorySettings, nul()]),
	policy: union([MergePolicy, nul()]),
	roles: arr(WorkflowRole),
});
type WorkflowsValues = Static<typeof WorkflowsValues>;

const DEFAULTS: WorkflowsValues = { repository: null, policy: null, roles: [] };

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
	servePauseBridges(host);
	self.contribute(ConfigFiles, [WorkflowsHostFile]);
	serveCiProfiles(host);

	thingServer(host, WorkflowsKind, {
		implement: ({ thing: workflows, self: thingSelf }) => {
			const store = thingSelf.get(WorkflowsStore, {});
			return {
				repository: () => {
					const row = thingSelf.liveQuery(store.values.ofWorkflows, { workflows }, { first: 1 });
					return thingSelf.derive([row], ([{ rows: found }]) => (found[0] ?? DEFAULTS).repository);
				},
				policy: () => {
					const row = thingSelf.liveQuery(store.values.ofWorkflows, { workflows }, { first: 1 });
					return thingSelf.derive([row], ([{ rows: found }]) => (found[0] ?? DEFAULTS).policy);
				},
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
		return {
			values: self.queries(
				rows,
				{
					map: ({ repositoryJson, policyJson, rolesJson }) => ({
						repository: parseJson<RepositorySettings | null>(repositoryJson, null),
						policy: parseJson<MergePolicy | null>(policyJson, null),
						roles: parseJson<Static<typeof WorkflowRole>[]>(rolesJson, []),
					}),
					reads: ["repositoryJson", "policyJson", "rolesJson"],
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
					const nextPolicy =
						change.policy === undefined ? parseJson<MergePolicy | null>(row?.policyJson, null) : change.policy;
					const nextRoles =
						change.roles === undefined
							? parseJson<Static<typeof WorkflowRole>[]>(row?.rolesJson, [])
							: change.roles;
					tx.put(rows, {
						workflows,
						...(nextRepo === null ? {} : { repositoryJson: JSON.stringify(nextRepo) }),
						...(nextPolicy === null ? {} : { policyJson: JSON.stringify(nextPolicy) }),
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

function servePauseBridges(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		WorkflowPauses,
		({ session }, _principal, _admitted, self) => {
			const things = self.get(Things, {});
			const workspace = session as unknown as WorkspaceId;
			return {
				ask: async ({ run, turn, step, cause, reason }, ctx) => {
					const raised = await raiseAsServer(
						things,
						WorkflowPauseRequest,
						{
							workspace,
							input: { run, step, cause, reason },
							why: `Workflow ${run} paused at ${step} (${cause}) and needs a person's answer.`,
							by: { kind: "plugin", plugin: workflowsPlugin.name, name: "Workflows" },
							key: `${session}:${run}:turn:${turn}`,
						},
						ctx,
					);
					return { request: raised.request };
				},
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

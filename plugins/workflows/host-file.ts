// The operator's `chrisbyboston.workflows.json`: the repositories of this host, as named profiles: the folder Git runs
// in, the CI command and whose receipts count. A place's Admin only picks one, because all of that runs as Pi's user. Read through Pi's config reader,
// so an edit applies at once; it lies in this Pi's config folder, or in the device policy's, which wins for the same name.

import {
	allow,
	checkValue,
	constant,
	contribute,
	deny,
	type FacetHost,
	map,
	obj,
	opt,
	type PiRoamPrincipal,
	type Static,
	unknown,
} from "@earendil-works/pi-roam/v1";
import {
	type ConfigEntryReport,
	type ConfigState,
	configFile,
	defineConfigFile,
	type LayerRead,
} from "@earendil-works/pi-roam/v1/server";
import { HostRepository, type RepositorySettings, WorkflowHostRepositories } from "./contract.ts";
import { workflowsPlugin } from "./plugin.ts";
import { targetOf } from "./target.ts";
import { hostRepositoryProblem } from "./validation.ts";

const REPORTER = workflowsPlugin.id("host-file");

/** Its entries arrive raw, so a bad profile is reported by itself and the others still work. */
const HostShape = obj({ repositories: opt(map(unknown())) });
type HostShape = Static<typeof HostShape>;

export const WorkflowsHostFile = defineConfigFile({
	name: "chrisbyboston.workflows.json",
	format: "jsonc",
	schema: HostShape,
	display: { "/repositories/*": "present" },
	reporters: [REPORTER],
});

export type HostState = ConfigState<HostShape, HostShape>;
type Entries = Readonly<Record<string, HostRepository | { readonly problem: string }>>;

/** A layer's profiles, each checked; a file that can't be read now keeps what it said last. */
function entriesOf(layer: LayerRead<HostShape>): Entries {
	const value = layer.kind === "read" ? layer.value : layer.kind === "unreadable" ? layer.held?.value : undefined;
	return Object.fromEntries(
		Object.entries(value?.repositories ?? {}).map(([name, entry]) => {
			const at = checkValue(HostRepository, entry);
			const problem =
				at === undefined ? hostRepositoryProblem(entry as HostRepository) : `not a repository profile (at ${at})`;
			return [name, problem === undefined ? (entry as HostRepository) : { problem }];
		}),
	);
}

function reportOf(state: HostState): ConfigEntryReport[] {
	return (["admin", "pi"] as const).flatMap((layer) =>
		Object.entries(entriesOf(state.layers[layer])).flatMap(([name, entry]): ConfigEntryReport[] =>
			"problem" in entry
				? [
						{
							at: `/repositories/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`,
							layer,
							status: "not-applied",
							text: entry.problem,
						},
					]
				: [],
		),
	);
}

/** Every profile by name; the device policy's wins. */
const profilesOf = ({ layers }: HostState): Entries => ({ ...entriesOf(layers.pi), ...entriesOf(layers.admin) });

/** Profile `name`, or why there is none. */
export function findProfile(state: HostState, name: string): HostRepository | { readonly problem: string } {
	const profiles = profilesOf(state);
	const found = Object.hasOwn(profiles, name) ? profiles[name] : undefined;
	const file = WorkflowsHostFile.name;
	if (found !== undefined)
		return "problem" in found
			? { problem: `The repository profile "${name}" in ${file} can't be used: ${found.problem}.` }
			: found;
	if (state.layers.pi.kind === "unreadable")
		return { problem: `${file} on this host can't be read, so there is no repository profile "${name}".` };
	const names = Object.keys(profiles);
	const has = names.length === 0 ? `Its operator adds one in ${file}.` : `It has: ${names.join(", ")}.`;
	return { problem: `This host has no repository profile "${name}". ${has}` };
}

/** What `settings` point at now; `null` for no repository, or none this host knows. */
export function targetIn(state: HostState, settings: RepositorySettings | null): string | null {
	const found = settings === null ? undefined : findProfile(state, settings.profile);
	return settings === null || found === undefined || "problem" in found
		? null
		: targetOf(found.repository, settings.base);
}

/** What an Admin picks from: the usable profiles, each with its `owner/name` and nothing else of the host. */
export const pickable = (state: HostState): { name: string; repository: string }[] =>
	Object.entries(profilesOf(state)).flatMap(([name, entry]) =>
		"problem" in entry ? [] : [{ name, repository: entry.repository }],
	);

/** Reports the file's bad profiles, and serves one at a time by name, to sessions' own workers alone. */
export function serveHostRepositories(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, REPORTER, (own) => {
		const file = configFile(own, WorkflowsHostFile);
		own.on(own.follow(file.attach), ({ value: state }) => {
			file.report({ generation: state.generation, reporter: REPORTER, entries: reportOf(state) });
		});
	});
	host.serve(
		WorkflowHostRepositories,
		(_params, _principal, _admitted, own) => {
			const state = own.follow(configFile(own, WorkflowsHostFile).attach);
			return {
				find: async ({ profile }) => {
					const found = findProfile(state.value, profile);
					return "problem" in found ? { found: null, problem: found.problem } : { found, problem: null };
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
}

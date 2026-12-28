// The operator's `chrisbyboston.workflows.json`: which CI commands this host runs and whose receipts it believes, as named
// profiles. A place's Admin only names one, because a command runs as the user Pi runs as. Read through Pi's config reader,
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
import { CiProfile, WorkflowCiProfiles } from "./contract.ts";
import { workflowsPlugin } from "./plugin.ts";
import { ciProfileProblem } from "./validation.ts";

const REPORTER = workflowsPlugin.id("host-file");

/** Its entries arrive raw, so a bad profile is reported by itself and the others still work. */
const HostShape = obj({ ci: opt(map(unknown())) });
type HostShape = Static<typeof HostShape>;

export const WorkflowsHostFile = defineConfigFile({
	name: "chrisbyboston.workflows.json",
	format: "jsonc",
	schema: HostShape,
	display: { "/ci/*": "present" },
	reporters: [REPORTER],
});

type HostState = ConfigState<HostShape, HostShape>;
type Entries = Readonly<Record<string, CiProfile | { readonly problem: string }>>;

/** A layer's profiles, each checked; a file that can't be read now keeps what it said last. */
function entriesOf(layer: LayerRead<HostShape>): Entries {
	const value = layer.kind === "read" ? layer.value : layer.kind === "unreadable" ? layer.held?.value : undefined;
	return Object.fromEntries(
		Object.entries(value?.ci ?? {}).map(([name, entry]) => {
			const at = checkValue(CiProfile, entry);
			const problem = at === undefined ? ciProfileProblem(entry as CiProfile) : `not a CI profile (at ${at})`;
			return [name, problem === undefined ? (entry as CiProfile) : { problem }];
		}),
	);
}

function reportOf(state: HostState): ConfigEntryReport[] {
	return (["admin", "pi"] as const).flatMap((layer) =>
		Object.entries(entriesOf(state.layers[layer])).flatMap(([name, entry]): ConfigEntryReport[] =>
			"problem" in entry
				? [
						{
							at: `/ci/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`,
							layer,
							status: "not-applied",
							text: entry.problem,
						},
					]
				: [],
		),
	);
}

/** Serves the profiles to sessions' own workers alone, one at a time by name. */
export function serveCiProfiles(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, REPORTER, (own) => {
		const file = configFile(own, WorkflowsHostFile);
		own.on(own.follow(file.attach), ({ value: state }) => {
			file.report({ generation: state.generation, reporter: REPORTER, entries: reportOf(state) });
		});
	});
	host.serve(
		WorkflowCiProfiles,
		(_params, _principal, _admitted, own) => {
			const state = own.follow(configFile(own, WorkflowsHostFile).attach);
			return {
				find: async ({ name }) => {
					const { admin, pi } = state.value.layers;
					const entries = { ...entriesOf(pi), ...entriesOf(admin) };
					const found = Object.hasOwn(entries, name) ? entries[name] : undefined;
					if (found !== undefined && !("problem" in found)) return { profile: found, problem: null };
					const names = Object.keys(entries);
					const why =
						found !== undefined
							? `The CI profile "${name}" in ${WorkflowsHostFile.name} can't be used: ${found.problem}.`
							: pi.kind === "unreadable"
								? `${WorkflowsHostFile.name} on this host can't be read, so there is no CI profile "${name}".`
								: `This host has no CI profile "${name}". ${
										names.length === 0
											? `Its operator adds one in ${WorkflowsHostFile.name}.`
											: `It has: ${names.join(", ")}.`
									}`;
					return { profile: null, problem: why };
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

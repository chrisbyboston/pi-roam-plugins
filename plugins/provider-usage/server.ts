// Server facet for Provider Usage:
// - Serves the caller-scoped `ProviderUsage` remote object (`snapshot` + `refresh`).
// - Discovers every `ModelProvider` thing the caller may see (at Global and optionally at `workspace`).
// - Resolves provider auth strictly on the server via `ModelProvider.authorize({})` (auto-refreshing OAuth
//   tokens under Pi Roam's lease), runs the matching adapter through the shared `UsageCache` (TTL + single-flight
//   + exponential backoff + `Retry-After`), and never sends tokens or raw error bodies to any client.
// - Also registers a `ServerCommands` command (`chrisbyboston.provider-usage.status`) on the Pi's private
//   socket for diagnostics and CLI inspection.

import { watch } from "node:fs";
import {
	type Admission,
	type Admit,
	allow,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	contribute,
	defineFacet,
	deny,
	type EpochMs,
	type JsonValue,
	type KindName,
	type PersonId,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	PluginError,
	type SessionId,
	type ThingId,
	type WorkspaceId,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { builtInModelProviders, CompatibleKind, ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { Gives, ServerCommands, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { adapterFor, unsupportedReasonFor } from "./adapters/index.ts";
import { credentialOf, readTestOrigins } from "./adapters/types.ts";
import { FRESH_TTL_MS, fingerprintToken, type ProviderDescriptor, UsageCache } from "./cache.ts";
import { type ProviderQuota, ProviderUsage, USAGE_COMMAND, type UsageSnapshot } from "./contract.ts";
import { readLinkedUsage } from "./linked.ts";
import { onMuseReport, readMuseReport } from "./muse-report.ts";
import { providerUsagePlugin } from "./plugin.ts";

/** Background refresh cadence while at least one client holds `ProviderUsage`. */
const FOLLOW_REFRESH_MS = FRESH_TTL_MS;

type AdmittedCaller =
	| { readonly kind: "person"; readonly id: string }
	| { readonly kind: "worker"; readonly id: string }
	| { readonly kind: "server"; readonly id: string };

const DENIED = deny("provider-usage: sign in to read provider usage");

const admitCaller: Admit<typeof ProviderUsage, PiRoamPrincipal> = (_params, principal) => {
	if (principal.kind === "person") {
		return constant(allow({ kind: "person", id: principal.person }) as Admission<AdmittedCaller>);
	}
	if (principal.kind === "worker") {
		return constant(allow({ kind: "worker", id: principal.session }) as Admission<AdmittedCaller>);
	}
	if (principal.kind === "server") {
		return constant(allow({ kind: "server", id: "server" }) as Admission<AdmittedCaller>);
	}
	return constant(DENIED);
};

type DiscoveredProvider = {
	readonly thing: ThingId;
	readonly workspace: WorkspaceId;
	readonly kind: KindName;
	readonly name: string;
	readonly depth: number;
};

/** Finds the built-in or compatible kind contract matching `kind`, or `undefined` for external kinds (e.g. Radius). */
function kindContractOf(kind: KindName) {
	if (kind === CompatibleKind.name) return CompatibleKind.contract;
	const builtIn = builtInModelProviders().find((entry) => entry.name === kind);
	return builtIn?.contract;
}

/**
 * Discovers all `ModelProvider` things visible to `caller` at Global (`pi`) and optionally `workspace`,
 * deduplicated by thing id and ordered deterministically (Global first, then alphabetical by name).
 */
async function discoverProviders(
	server: Ctx<PiRoamPrincipal>,
	caller: AdmittedCaller,
	workspace: WorkspaceId,
): Promise<DiscoveredProvider[]> {
	const things = await server.get(Things, {});
	let pi: WorkspaceId;
	let callerKey: ReturnType<typeof callerKeyOf>;
	try {
		pi = await things.pi({}, server);
		if (caller.kind === "person") {
			callerKey = callerKeyOf({ kind: "person", person: caller.id as PersonId });
		} else if (caller.kind === "worker") {
			callerKey = callerKeyOf({ kind: "agent", session: caller.id as SessionId });
		} else {
			const owner = await things.owner({}, server);
			callerKey = callerKeyOf({ kind: "person", person: owner });
		}
	} finally {
		things.release();
	}

	const requiredTick = caller.kind === "worker" ? "use" : "read";
	const workspacesToScan: WorkspaceId[] = [pi];
	if (workspace !== PI_WORKSPACE && workspace !== pi) {
		workspacesToScan.push(workspace);
	}

	const found = new Map<ThingId, DiscoveredProvider>();
	for (const ws of workspacesToScan) {
		let givesRef: Awaited<ReturnType<typeof server.get<typeof Gives>>> | undefined;
		try {
			givesRef = await server.get(Gives, { workspace: ws, callerKey });
			const answers = givesRef.answers.value;
			for (const [id, entry] of Object.entries(answers)) {
				if (entry.implements !== ModelProvider.name) continue;
				const hasTick =
					entry.ticks.includes(requiredTick) || (requiredTick === "read" && entry.ticks.includes("manage"));
				if (!hasTick) continue;
				const thing = id as ThingId;
				const prev = found.get(thing);
				// Keep the closest (smallest depth) workspace reference so opening the thing uses its home place.
				if (prev === undefined || entry.depth < prev.depth) {
					found.set(thing, {
						thing,
						workspace: ws,
						kind: entry.kind,
						name: entry.name,
						depth: entry.depth,
					});
				}
			}
		} catch {
			// A workspace the caller cannot reach or that was archived is simply skipped.
		} finally {
			givesRef?.release();
		}
	}

	return [...found.values()].sort(
		(a, b) => b.depth - a.depth || a.name.localeCompare(b.name) || a.thing.localeCompare(b.thing),
	);
}

/** Evaluates quota for a single discovered provider using server-side auth and the shared cache. */
async function readProviderQuota(
	server: Ctx<PiRoamPrincipal>,
	item: DiscoveredProvider,
	cache: UsageCache,
	options: {
		readonly force?: boolean;
		readonly dataDir: string;
		readonly linkedCache: UsageCache;
		readonly testOrigins: Readonly<Record<string, string>>;
	},
): Promise<ProviderQuota> {
	const contract = kindContractOf(item.kind);
	if (contract === undefined) {
		// Non-built-in ModelProvider kind (e.g. pi.radius.models) — no direct OAuth/API usage adapter.
		const inferredType = item.kind.startsWith("pi.radius.") ? "radius" : item.kind;
		return unsupportedQuota(
			{
				provider: item.thing,
				kind: item.kind,
				name: item.name || "Provider",
				providerType: inferredType,
				providerName: item.name || inferredType,
				method: "oauth",
			},
			unsupportedReasonFor(inferredType, "oauth"),
		);
	}

	const ref = await server.get(contract, { workspace: item.workspace, thing: item.thing as never });
	try {
		const info = ref.info.value;
		const desc: ProviderDescriptor = {
			provider: item.thing,
			kind: item.kind,
			name: item.name || info.providerName,
			providerType: info.providerType,
			providerName: info.providerName,
			method: info.method,
		};

		const adapter = await adapterFor(options.dataDir, item.thing, info.providerType, info.method);
		if (adapter === undefined) {
			cache.delete(item.thing);
			return unsupportedQuota(desc, unsupportedReasonFor(info.providerType, info.method));
		}

		if (info.status === "signInAgain") {
			cache.delete(item.thing);
			return {
				...desc,
				status: "needs_sign_in",
				reason: "This provider needs to be signed in again in its Settings.",
				plan: null,
				accountLabel: null,
				windows: [],
				extraUsage: null,
				resets: null,
				resetError: null,
				fetchedAt: null,
				retryAt: null,
				cached: false,
				error: { code: "sign_in_required", message: "Sign in again in provider settings." },
			};
		}

		const usable = withTicks(ref, "use");
		if (usable === undefined) {
			return unsupportedQuota(desc, "Server could not obtain Use access on this provider.");
		}

		const signal = server.abortSignal ?? new AbortController().signal;
		const primary = cache.getOrFetch(desc, { force: options.force, scope: adapter.cacheScope }, async () => {
			// A local reader uses its own login, not the model provider credential.
			if ("readLocal" in adapter) {
				return { tokenFingerprint: adapter.cacheScope, result: await adapter.readLocal(signal) };
			}
			let authResult: Awaited<ReturnType<typeof usable.authorize>>;
			try {
				authResult = await usable.authorize({}, server);
			} catch (error) {
				if (error instanceof PluginError && error.code === "pi.providers.needs-model") {
					return {
						tokenFingerprint: "",
						result: {
							kind: "error",
							error: {
								code: "configured_override",
								message:
									"This provider has custom model or connection configuration; automatic usage lookup is skipped.",
							},
						},
					};
				}
				return {
					tokenFingerprint: "",
					result: {
						kind: "error",
						error: { code: "auth_failed", message: "Could not resolve credentials for this provider." },
					},
				};
			}

			const apiKey = credentialOf(authResult.auth);
			if (apiKey === undefined) {
				return {
					tokenFingerprint: "",
					result: {
						kind: "error",
						error: { code: "no_credential", message: "No credential is stored for this provider." },
						needsSignIn: true,
					},
				};
			}

			const tokenFingerprint = fingerprintToken(apiKey);
			const cachedIdentity = cache.cachedIdentity(desc.provider, tokenFingerprint);
			const result = await adapter.fetch({
				providerType: desc.providerType,
				method: desc.method,
				auth: { apiKey, baseUrl: authResult.auth.baseUrl },
				signal,
				cachedIdentity,
				testOrigins: options.testOrigins,
			});

			return { tokenFingerprint, result };
		});
		if (!("linked" in adapter) || !adapter.linked) return await primary;
		const [quota, linkedUsage] = await Promise.all([
			primary,
			readLinkedUsage(adapter.linked, desc, options.linkedCache, options.dataDir, signal, options.force),
		]);
		return linkedUsage ? { ...quota, linkedUsage } : quota;
	} finally {
		ref.release();
	}
}

function unsupportedQuota(desc: ProviderDescriptor, reason: string): ProviderQuota {
	return {
		...desc,
		status: "unsupported",
		reason,
		plan: null,
		accountLabel: null,
		windows: [],
		extraUsage: null,
		resets: null,
		resetError: null,
		fetchedAt: null,
		retryAt: null,
		cached: false,
		error: null,
	};
}

/** Evaluates all providers visible to `caller` at `workspace`, optionally forcing a refresh for one or all. */
async function collectSnapshot(
	{ host, dataDir }: Pick<ServerRuntime, "host" | "dataDir">,
	caller: AdmittedCaller,
	workspace: WorkspaceId,
	cache: { primary: UsageCache; linked: UsageCache },
	options: { readonly provider?: ThingId; readonly force?: boolean },
	context: Context,
): Promise<UsageSnapshot> {
	await readMuseReport(cache.primary, dataDir);
	const testOrigins = readTestOrigins();
	return host.root(async (server) => {
		const discovered = await discoverProviders(server, caller, workspace);
		const providers = await Promise.all(
			discovered.map((item) => {
				const shouldForce =
					options.force === true && (options.provider === undefined || options.provider === item.thing);
				return readProviderQuota(server, item, cache.primary, {
					force: shouldForce,
					testOrigins,
					dataDir,
					linkedCache: cache.linked,
				});
			}),
		);
		// Supported providers first (sorted by providerName then name), unsupported last.
		providers.sort((a, b) => {
			const aUnsup = a.status === "unsupported" ? 1 : 0;
			const bUnsup = b.status === "unsupported" ? 1 : 0;
			if (aUnsup !== bUnsup) return aUnsup - bUnsup;
			return a.providerName.localeCompare(b.providerName) || a.name.localeCompare(b.name);
		});
		return {
			providers,
			refreshing: false,
			updatedAt: Date.now() as EpochMs,
		};
	}, context);
}

const INITIAL_SNAPSHOT: UsageSnapshot = {
	providers: [],
	refreshing: true,
	updatedAt: null,
};

export default defineFacet((host) => {
	// Shared across every caller and tab so concurrent viewers coalesce into a single upstream request.
	const cache = { primary: new UsageCache(), linked: new UsageCache() };

	host.serve(
		ProviderUsage,
		({ workspace }, _principal, admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const snapshot = self.writable<UsageSnapshot>(INITIAL_SNAPSHOT);
			let generation = 0;

			const runCollect = async (
				opts: { readonly provider?: ThingId; readonly force?: boolean },
				context: Context,
			): Promise<UsageSnapshot> => {
				const seq = ++generation;
				snapshot.set({ ...snapshot.value, refreshing: true });
				try {
					const next = await collectSnapshot(runtime.value, admitted, workspace, cache, opts, context);
					if (seq === generation) {
						snapshot.set(next);
					}
					return next;
				} catch {
					const fallback: UsageSnapshot = { ...snapshot.value, refreshing: false };
					if (seq === generation) snapshot.set(fallback);
					return fallback;
				}
			};

			// Lifecycle bound to active holders: runs an initial read and gentle periodic refresh
			// ONLY while at least one client holds this object; stops immediately when released.
			self.open(
				async () => {
					const controller = new AbortController();
					const bg = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
					void runCollect({}, bg);
					const update = () => void runCollect({}, bg);
					const unreport = onMuseReport(runtime.value.dataDir, update);
					const sync = () => void readMuseReport(cache.primary, runtime.value.dataDir);
					sync();
					let watcher: ReturnType<typeof watch> | undefined;
					try {
						watcher = watch(runtime.value.dataDir, { persistent: false }, (_event, file) => {
							if (
								file?.toString().startsWith("provider-usage-muse-report.") &&
								file?.toString().endsWith(".json")
							)
								sync();
						});
						watcher.on("error", () => {});
					} catch {
						/* The optional handoff may not exist on this installation. */
					}
					const timer = setInterval(() => {
						void runCollect({}, bg);
					}, FOLLOW_REFRESH_MS);
					timer.unref?.();
					return { controller, timer, watcher, unreport };
				},
				({ controller, timer, watcher, unreport }) => {
					clearInterval(timer);
					watcher?.close();
					unreport();
					controller.abort();
				},
			);

			return {
				snapshot: self.derive([snapshot], ([now]) => now),
				refresh: ({ provider, force }, ctx) => runCollect({ provider, force: force ?? true }, ctx),
			};
		},
		{ admit: admitCaller },
	);

	// Private socket command (`pi-roam` / diagnostics) returning the owner's live usage snapshot.
	contribute(host, providerUsagePlugin.id("command"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.contribute(ServerCommands, {
			name: USAGE_COMMAND,
			run: async (context, args): Promise<JsonValue> => {
				const force =
					args !== null &&
					typeof args === "object" &&
					"force" in args &&
					(args as { force?: unknown }).force === true;
				const snap = await collectSnapshot(
					runtime.value,
					{ kind: "server", id: "server" },
					PI_WORKSPACE,
					cache,
					{ force },
					context,
				);
				return snap as unknown as JsonValue;
			},
		});
	});
});

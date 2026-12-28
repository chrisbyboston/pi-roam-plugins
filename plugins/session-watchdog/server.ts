// The session watchdog on the server: the settings kind registered with the things layer (`thingServer`).
// Each settings thing is one row of `Rows`, written by `making` before the commit that creates it and removed with it.
// roam-test: keeps no state

import {
	defineFacet,
	eq,
	type FacetHost,
	int,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	DEFAULT_QUIET_AFTER,
	DefaultTimeout,
	QuietAfter,
	WatchdogChange,
	WatchdogId,
	WatchdogKind,
} from "./contract.ts";
import { watchdogPlugin } from "./plugin.ts";

/** Each settings thing's values, one row per thing. `defaultTimeout` omitted (`NULL`) means off. */
const Rows = watchdogPlugin.table("settings", {
	version: 1,
	columns: {
		watchdog: WatchdogId,
		quietAfter: int({ default: DEFAULT_QUIET_AFTER }),
		defaultTimeout: opt(int()),
	},
	key: ["watchdog"],
});

const WatchdogValues = obj({ quietAfter: QuietAfter, defaultTimeout: DefaultTimeout });
type WatchdogValues = Static<typeof WatchdogValues>;

/** Values while a thing has no row yet (or after removal): warning on, timeout off. */
const DEFAULTS: WatchdogValues = { quietAfter: DEFAULT_QUIET_AFTER, defaultTimeout: null };

/** The settings things' store. Server code of this plugin only: it checks no caller. */
export const WatchdogStore = watchdogPlugin.local("settings-store", {
	version: 1,
	params: {},
	members: {
		/** Watchdog `watchdog`'s settings (none: no such thing). */
		values: queries(WatchdogValues, { ofWatchdog: obj({ watchdog: WatchdogId }) }),
		/** Changes only the fields given of watchdog `watchdog` in one commit, keeping the others as stored. */
		configure: method(obj({ watchdog: WatchdogId, change: WatchdogChange })),
		/** Removes watchdog `watchdog`'s row. Safe to repeat. */
		remove: method(obj({ watchdog: WatchdogId })),
	},
});

export default defineFacet((host) => {
	serveWatchdogStore(host);
	thingServer(host, WatchdogKind, {
		implement: ({ thing: watchdog, self }) => {
			const store = self.get(WatchdogStore, {});
			return {
				quietAfter: () => {
					const row = self.liveQuery(store.values.ofWatchdog, { watchdog }, { first: 1 });
					return self.derive([row], ([{ rows: found }]) => (found[0] ?? DEFAULTS).quietAfter);
				},
				defaultTimeout: () => {
					const row = self.liveQuery(store.values.ofWatchdog, { watchdog }, { first: 1 });
					return self.derive([row], ([{ rows: found }]) => (found[0] ?? DEFAULTS).defaultTimeout);
				},
				configure: (change, ctx) => store.configure({ watchdog, change }, ctx),
			};
		},
		making: async ({ thing: watchdog, input }, ctx) => {
			await (await ctx.get(WatchdogStore, {})).configure({ watchdog, change: input }, ctx);
		},
		deleted: async (watchdog, ctx) => {
			await (await ctx.get(WatchdogStore, {})).remove({ watchdog }, ctx);
		},
	});
});

/** Serves the settings things' store on `host`. */
function serveWatchdogStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(WatchdogStore, (_params, self) => {
		const rows = self.table(Rows);
		return {
			values: self.queries(
				rows,
				{
					map: ({ quietAfter, defaultTimeout }) => ({ quietAfter, defaultTimeout: defaultTimeout ?? null }),
					reads: ["quietAfter", "defaultTimeout"],
				},
				{
					// The key.
					ofWatchdog: ({ watchdog }: { watchdog: WatchdogId }) =>
						query(Rows).where((row) => eq(row.watchdog, watchdog)),
				},
			),
			configure: ({ watchdog, change }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, { watchdog });
					const quietAfter = change.quietAfter ?? row?.quietAfter ?? DEFAULTS.quietAfter;
					const defaultTimeout =
						change.defaultTimeout === undefined
							? (row?.defaultTimeout ?? DEFAULTS.defaultTimeout)
							: change.defaultTimeout;
					tx.put(rows, {
						watchdog,
						quietAfter,
						...(defaultTimeout === null ? {} : { defaultTimeout }),
					});
					return null;
				}, ctx),
			remove: ({ watchdog }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(rows, { watchdog });
					return null;
				}, ctx),
		};
	});
}

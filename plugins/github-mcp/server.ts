// Server facet for GitHub MCP: the accounts' kind, over the sign-ins that keep their tokens (`sign-ins.ts`).

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { AccountKind } from "./contract.ts";
import { SignIns, serveSignIns } from "./sign-ins.ts";

export default defineFacet((host) => {
	serveSignIns(host);
	thingServer(host, AccountKind, {
		implement: ({ thing, self }) => {
			const signIns = self.get(SignIns, {});
			return {
				account: () => self.derive([signIns.accounts], ([accounts]) => accounts[thing]?.signedIn?.account ?? null),
				signIn: ({ token }, ctx) => signIns.signIn({ account: thing, token: token.trim() }, ctx),
				signOut: (_args, ctx) => signIns.signOut({ account: thing }, ctx),
			};
		},
		making: async ({ thing, workspace }, ctx) => {
			await (await ctx.get(SignIns, {})).add({ account: thing, home: workspace }, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(SignIns, {})).remove({ account: thing }, ctx);
		},
	});
});

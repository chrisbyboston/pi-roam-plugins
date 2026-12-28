// Server facet for Slack MCP: the accounts' kind, over the sign-ins that keep their credentials and tokens (`sign-ins.ts`).

import { constant, defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { OAUTH_CALLBACK_PATH } from "@earendil-works/pi-roam/v1/server/auth";
import { AccountKind, type Connection } from "./contract.ts";
import { SignIns, serveSignIns } from "./sign-ins.ts";

export default defineFacet((host) => {
	serveSignIns(host);
	thingServer(host, AccountKind, {
		implement: ({ thing, self }) => {
			const signIns = self.get(SignIns, {});
			return {
				connection: () =>
					self.derive([signIns.accounts, signIns.signingIn], ([accounts, signingIn]): Connection => {
						const row = accounts[thing];
						if (row === undefined || row.clientId === "" || row.secret === "") return { kind: "needsApp" };
						if (row.account !== null && row.grant !== "") return { kind: "signedIn", account: row.account };
						if (signingIn[thing] !== undefined) return { kind: "signingIn" };
						return { kind: "signedOut" };
					}),
				clientId: () => self.derive([signIns.accounts], ([accounts]) => accounts[thing]?.clientId ?? ""),
				hasSecret: () => self.derive([signIns.accounts], ([accounts]) => (accounts[thing]?.secret ?? "") !== ""),
				callback: () => constant(OAUTH_CALLBACK_PATH),
				problem: () => self.derive([signIns.problems], ([problems]) => problems[thing] ?? null),
				setApp: ({ clientId, secret }, ctx) => signIns.setApp({ account: thing, clientId, secret }, ctx),
				signIn: ({ origin }, ctx) => signIns.signIn({ account: thing, origin }, ctx),
				cancelSignIn: (_args, ctx) => signIns.cancelSignIn({ account: thing }, ctx),
				signOut: (_args, ctx) => signIns.signOut({ account: thing }, ctx),
				unreads: (args, ctx) => signIns.unreads({ account: thing, ...args }, ctx),
				conversationInfo: (args, ctx) => signIns.conversationInfo({ account: thing, ...args }, ctx),
				markRead: (args, ctx) => signIns.markRead({ account: thing, ...args }, ctx),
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

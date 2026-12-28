// Server facet for GitHub MCP: the account's kind, over the sign-in that keeps its token (`sign-in.ts`).

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { AccountKind } from "./contract.ts";
import { SignIn, serveSignIn } from "./sign-in.ts";

export default defineFacet((host) => {
	serveSignIn(host);
	thingServer(host, AccountKind, {
		implement: ({ thing, self }) => {
			const signIn = self.get(SignIn, {});
			return {
				account: () => signIn.account,
				signIn: ({ token }, ctx) => signIn.signIn({ thing, token: token.trim() }, ctx),
				signOut: (_args, ctx) => signIn.signOut({}, ctx),
			};
		},
	});
});

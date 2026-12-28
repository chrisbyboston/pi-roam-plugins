// A GitHub account agents use GitHub's MCP server as: any number, each at Global or in a project. Data only.

import { editor, type IdOf, method, nul, num, obj, type Static, str, union, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { githubPlugin } from "./plugin.ts";

/** Whom the token signs in as, and when GitHub ends it (epoch ms; `null`: it said no end). */
export const Account = obj({ login: str(), expiresAt: union([num(), nul()]) });
export type Account = Static<typeof Account>;

/**
 * A GitHub account, `null` while signed out. Its token goes in and never comes out. The agents where it is, and below,
 * act as this account. As with a model provider, people add one, and it is its maker's and admins' to sign in.
 */
export const AccountKind = githubPlugin.thing("account", {
	version: 1,
	make: { atLeast: editor, for: "people" },
	input: obj({}),
	state: { account: union([Account, nul()]) },
	methods: {
		/** Signs in with `token` in place of the last one, once GitHub said whose it is; makes the MCP server if missing. */
		signIn: method(obj({ token: str({ min: 1, max: 1000 }) })),
		/** Forgets the token. The MCP server stays where it is, signed out. */
		signOut: method(obj({})),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["account"], atLeast: viewer },
		edit: { label: messages.message("tickEdit"), for: "people", gives: ["read", "signIn", "signOut"] },
	},
});

/** An account's id. */
export type AccountId = IdOf<typeof AccountKind>;
export const AccountId = str<AccountId>();

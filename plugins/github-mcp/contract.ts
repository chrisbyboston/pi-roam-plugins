// The GitHub account agents use GitHub's MCP server as: one in Pi. Data only.

import { type IdOf, method, nul, num, obj, type Static, str, union, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { githubPlugin } from "./plugin.ts";

/** Whom the token signs in as, and when GitHub ends it (epoch ms; `null`: it said no end). */
export const Account = obj({ login: str(), expiresAt: union([num(), nul()]) });
export type Account = Static<typeof Account>;

/**
 * The account, `null` while signed out. Its token goes in and never comes out. Only an admin changes it: every agent the
 * MCP server reaches acts as this account.
 */
export const AccountKind = githubPlugin.thing("account", {
	version: 1,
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
	seed: { name: "GitHub", input: {} },
});

/** The account's id. */
export type AccountId = IdOf<typeof AccountKind>;
export const AccountId = str<AccountId>();

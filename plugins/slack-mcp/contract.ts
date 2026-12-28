// A Slack account agents use Slack's hosted MCP server as: any number, each at Global or in a project. Data only.

import {
	bool,
	editor,
	type IdOf,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { slackPlugin } from "./plugin.ts";

/** Whom the user token signs in as, which workspace it belongs to, and whether/when Slack expires it (epoch ms). */
export const Account = obj({
	user: str(),
	userId: str(),
	team: str(),
	teamId: str(),
	url: str(),
	expiresAt: union([num(), nul()]),
	hasRefresh: bool(),
	scopeCount: num(),
});
export type Account = Static<typeof Account>;

/** Current connection state shown in Settings (never carries secrets or tokens). */
export const Connection = union([
	obj({ kind: oneOf("needsApp") }),
	obj({ kind: oneOf("signedOut") }),
	obj({ kind: oneOf("signingIn") }),
	obj({ kind: oneOf("signedIn"), account: Account }),
]);
export type Connection = Static<typeof Connection>;

/**
 * A Slack account, configured with an internal Slack app's Client ID and Client Secret and authorized as a Slack user.
 * Client Secret, access token and refresh token go into Pi's vault and never come back out.
 */
export const AccountKind = slackPlugin.thing("account", {
	version: 1,
	make: { atLeast: editor, for: "people" },
	input: obj({}),
	state: {
		connection: Connection,
		clientId: str(),
		hasSecret: bool(),
		callback: str(),
		problem: union([str(), nul()]),
	},
	methods: {
		/** Saves the Slack app's Client ID and optional Client Secret (blank secret when omitted keeps the stored one). */
		setApp: method(obj({ clientId: str({ min: 1, max: 200 }), secret: opt(str({ min: 1, max: 1000 })) })),
		/** Starts Slack's user OAuth PKCE flow returning to `origin` + `/x/pi.auth/callback`; returns the URL to open. */
		signIn: method(obj({ origin: str({ min: 1, max: 500 }) }), obj({ url: str() })),
		/** Cancels an in-flight sign-in attempt. */
		cancelSignIn: method(obj({})),
		/** Forgets the user tokens while keeping the Slack app credentials; leaves the MCP server signed out. */
		signOut: method(obj({})),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["connection", "clientId", "hasSecret", "callback", "problem"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["read", "setApp", "signIn", "cancelSignIn", "signOut"],
		},
	},
});

/** An account's id. */
export type AccountId = IdOf<typeof AccountKind>;
export const AccountId = str<AccountId>();

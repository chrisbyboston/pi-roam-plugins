// A Slack account agents use Slack's hosted MCP server as: any number, each at Global or in a project. Data only.

import {
	arr,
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

/** One unread message returned by `unreads`. */
export const UnreadMessageSchema = obj({
	ts: str(),
	user: str(),
	text: str(),
	threadTs: union([str(), nul()]),
});

/** One conversation with unread messages (or unread DM badge). */
export const UnreadConversationSchema = obj({
	id: str(),
	name: str(),
	type: oneOf("public_channel", "private_channel", "im", "mpim"),
	isMuted: bool(),
	lastRead: union([str(), nul()]),
	unreadCount: union([num(), nul()]),
	unreadCountDisplay: union([num(), nul()]),
	unreadMessages: arr(UnreadMessageSchema),
	/** There are more unread messages than these; with none, Slack gave none in time. */
	hasMore: bool(),
});

/** What a check for unread messages found, and what it left out. */
export const UnreadsResultSchema = obj({
	checkedAt: str(),
	scanned: num(),
	unread: arr(UnreadConversationSchema),
	neverOpened: arr(obj({ id: str(), name: str(), type: str() })),
	errors: arr(obj({ id: str(), name: str(), error: str() })),
	/** By kind, since when every conversation with a message was looked for (`null`: not searched). */
	searchedBackTo: obj({ im: union([str(), nul()]), mpim: union([str(), nul()]), channels: union([str(), nul()]) }),
	/** The conversations not checked, by ID. */
	notChecked: arr(str()),
	/** Whether Slack listed every conversation in time; else there are some neither checked nor in `notChecked`. */
	listedAll: bool(),
});

/** How many days back `unreads` looks for active conversations. */
export const Days = num({ min: 1, max: 90 });

/** Read state of a single Slack conversation from `conversations.info`. */
export const ConversationReadStateSchema = obj({
	id: str(),
	name: str(),
	type: oneOf("public_channel", "private_channel", "im", "mpim"),
	isMember: bool(),
	isArchived: bool(),
	isMuted: bool(),
	lastRead: union([str(), nul()]),
	unreadCount: union([num(), nul()]),
	unreadCountDisplay: union([num(), nul()]),
});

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
		/** Lists the recently active conversations (or of the given `channels`) with unread messages after `last_read`. */
		unreads: method(
			obj({
				channels: opt(arr(str({ min: 1, max: 64 }))),
				types: opt(str()),
				excludeArchived: opt(bool()),
				excludeMuted: opt(bool()),
				messagesPerChannel: opt(num()),
				days: opt(Days),
			}),
			UnreadsResultSchema,
		),
		/** Reads `last_read` / `unread_count` / `unread_count_display` for one conversation. */
		conversationInfo: method(obj({ channel: str({ min: 1, max: 64 }) }), ConversationReadStateSchema),
		/** Moves the user's read cursor (`conversations.mark`) in `channel` to `ts`. */
		markRead: method(obj({ channel: str({ min: 1, max: 64 }), ts: str({ min: 1, max: 64 }) })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["connection", "clientId", "hasSecret", "callback", "problem"],
			atLeast: viewer,
		},
		use: {
			label: messages.message("tickUse"),
			gives: ["unreads", "conversationInfo", "markRead"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["read", "use", "setApp", "signIn", "cancelSignIn", "signOut"],
		},
	},
});

/** An account's id. */
export type AccountId = IdOf<typeof AccountKind>;
export const AccountId = str<AccountId>();

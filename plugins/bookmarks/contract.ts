// What every part of Bookmarks shares: the app, the place its chats are in, the account it reads from X, and how a post
// goes into a message. Data only.

import {
	admin,
	bool,
	listOf,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { messages } from "./messages.ts";
import { bookmarksPlugin } from "./plugin.ts";
import { Media, Post } from "./post.ts";
import { Translation } from "./translation.ts";

export const BookmarksApp = bookmarksPlugin.app("app");

/** The place holding the chats about posts, apart from Coding's sessions. */
export const BookmarksLibrary = bookmarksPlugin.workspace("library", {
	leaf: false,
	make: { atLeast: admin, for: "people" },
	input: obj({}),
});

/** Serves a picture or a video of X's: the page itself loads nothing from elsewhere. */
export const MEDIA_PATH = bookmarksPlugin.route("media");

/** Why X gave nothing: its sign-in ended, its prepaid credits ran out, too many requests, or no usable answer. */
export const Problem = obj({
	kind: oneOf("signIn", "refused", "credits", "busy", "unreachable", "other"),
	/** X's own words. */
	detail: opt(str()),
});
export type Problem = Static<typeof Problem>;

/** Where the sign-in to X stands: no X app named yet, none signed in, one on its way, or signed in. */
export const Connection = union([
	obj({ kind: lit("needsApp") }),
	obj({ kind: lit("signedOut") }),
	obj({ kind: lit("signingIn") }),
	obj({ kind: lit("signedIn"), username: str() }),
]);
export type Connection = Static<typeof Connection>;

/** Which chat is about which post. */
export const Chat = obj({ session: SessionId, post: str() });
export type Chat = Static<typeof Chat>;

const READ_V1 = [
	"connection",
	"clientId",
	"hasSecret",
	"callback",
	"posts",
	"chats",
	"older",
	"reading",
	"problem",
	"more",
	"post",
	"refresh",
	"readOlder",
	"noteChat",
] as const;

/**
 * The X account whose bookmarks this Pi reads: one in Pi. Its secret and its sign-in go in and never come out. Bookmarks
 * are private on X, so only an Admin of Pi sees them or signs in; no agent holds it.
 */
export const AccountKindV1 = bookmarksPlugin.thing("account", {
	version: 1,
	state: {
		connection: Connection,
		clientId: str(),
		hasSecret: bool(),
		/** The path of the callback address the X app must name, on the origin this Pi is opened at. */
		callback: str(),
		/** The bookmarks kept here, in X's order; more with `more`. */
		posts: listOf(Post),
		chats: listOf(Chat),
		/** Whether X has bookmarks older than those kept here. */
		older: bool(),
		/** Whether X is being asked now. */
		reading: bool(),
		problem: union([Problem, nul()]),
	},
	methods: {
		/** Shows one more page of the posts kept here. */
		more: method(obj({})),
		/** One post kept here, also one no longer bookmarked. */
		post: method(obj({ id: str() }), union([Post, nul()])),
		/** Asks X for what was bookmarked since; not again within a minute, unless `now`. */
		refresh: method(obj({ now: bool() })),
		/** Asks X for the next older bookmarks. */
		readOlder: method(obj({})),
		/** Notes that chat `session` is about `post`. */
		noteChat: method(Chat),
		/** Names the X app to sign in through; `secret`: left out, the kept one stays; empty, none. */
		setApp: method(obj({ clientId: str({ max: 200 }), secret: opt(str({ max: 500 })) })),
		/** Starts a sign-in to X; answers the address of X's page for it. */
		signIn: method(obj({}), obj({ url: str() })),
		signOut: method(obj({})),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			for: "people",
			gives: READ_V1,
			atLeast: admin,
		},
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["read", "setApp", "signIn", "signOut"],
			atLeast: admin,
		},
	},
	seed: { name: "X account", input: {} },
});

const READ_V2 = [...READ_V1, "mediaUrl"] as const;

/** Same-origin media URLs belong to a single sign-in. They never become part of a stored post or mention. */
export const AccountKindV2 = AccountKindV1.evolve((e) =>
	e.addMethod("mediaUrl", obj({ address: str() }), union([str(), nul()])).changeTick("read", { gives: READ_V2 }),
);

/** Bookmark `post`, or the post it quotes or answers, to be read in language `to`; `whole`: with all of its article. */
export const TranslationQuestion = obj({
	post: str(),
	part: oneOf("post", "quoted", "answers"),
	whole: bool(),
	to: str({ max: 35 }),
});
export type TranslationQuestion = Static<typeof TranslationQuestion>;

/** `same`: nothing to translate. `noModel`: no model provider that could. */
export const TranslationAnswer = union([
	obj({ kind: lit("translated"), translation: Translation }),
	obj({ kind: lit("same") }),
	obj({ kind: lit("noModel") }),
	obj({ kind: lit("failed") }),
]);
export type TranslationAnswer = Static<typeof TranslationAnswer>;

export const AccountKind = AccountKindV2.evolve((e) =>
	e
		.addMethod("translate", TranslationQuestion, TranslationAnswer)
		.changeTick("read", { gives: [...READ_V2, "translate"] }),
);

/** A post in a message: the whole of it travels with the mention, so nobody looks it up again. */
export const PostSubject = obj({ post: Post });
export type PostSubject = Static<typeof PostSubject>;
export const PostMention = defineMentionType(bookmarksPlugin.id("post"), PostSubject);

/** One more picture of a post (`post`: its address) in a message: a mention carries one picture, a message four. */
export const PictureSubject = obj({ post: str(), picture: Media });
export type PictureSubject = Static<typeof PictureSubject>;
export const PictureMention = defineMentionType(bookmarksPlugin.id("picture"), PictureSubject);

/** The most pictures a message takes from mentions. */
export const PICTURES_MAX = 4;

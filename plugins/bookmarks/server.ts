// The Bookmarks plugin's server facet: the X account (`store.ts` does its work), the place its chats are in, and X's
// pictures and videos.

import { constant, contribute, defineFacet, invalid } from "@earendil-works/pi-roam/v1";
import { thingServer, workspaceServer } from "@earendil-works/pi-roam/v1/server";
import { OAUTH_CALLBACK_PATH } from "@earendil-works/pi-roam/v1/server/auth";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { AccountKind, BookmarksApp, BookmarksLibrary } from "./contract.ts";
import { mediaPath, serveMedia } from "./media.ts";
import { messages } from "./messages.ts";
import { bookmarksPlugin } from "./plugin.ts";
import { BookmarksStore, serveStore } from "./store.ts";
import { languageOf } from "./translation.ts";
import { serveTranslations, TranslationsStore } from "./translations.ts";
import { mediaAt } from "./x-hosts.ts";

/** How many posts a page starts with, and how many more each `more` shows. */
const PAGE = 30;

export default defineFacet((host) => {
	serveStore(host);
	serveTranslations(host);
	contribute(host, bookmarksPlugin.id("http"), serveMedia);
	workspaceServer(host, BookmarksLibrary, {
		making: async () => ({ private: true, opensWith: { kind: "app", app: BookmarksApp } }),
	});
	thingServer(host, AccountKind, {
		accepts: { 1: {}, 2: {} },
		implement: ({ thing, self }) => {
			const store = self.get(BookmarksStore, {});
			const signIns = self.get(SignIns, {});
			const translations = self.get(TranslationsStore, {});
			let posts: ReturnType<typeof list> | undefined;
			const list = () => self.list("posts", [[store.posts.feed, {}]], { first: PAGE });
			const thePosts = () => {
				posts ??= list();
				return posts;
			};
			return {
				connection: () => store.connection,
				clientId: () => store.clientId,
				hasSecret: () => store.hasSecret,
				callback: () => constant(OAUTH_CALLBACK_PATH),
				posts: () => thePosts().value,
				chats: () => self.list("chats", [[store.chats.all, {}]]).value,
				older: () => store.older,
				reading: () => store.reading,
				problem: () => store.problem,
				more: (_args, ctx) => thePosts().more(ctx),
				post: (args, ctx) => store.post(args, ctx),
				mediaUrl: async ({ address }, ctx) => {
					// The account is shared across the person's devices. Bind to the calling sign-in, not the account's.
					const caller = ctx.principal;
					if (caller?.kind !== "person" || caller.signIn === undefined || mediaAt(address) === undefined)
						return null;
					// A lazy image can load much later; video players fetch a new range on each seek.
					return (await signIns.urlToken({ signIn: caller.signIn, path: mediaPath(address), lasts: "day" }, ctx))
						.url;
				},
				translate: async ({ to, ...question }, ctx) => {
					const language = languageOf(to);
					if (language === undefined) throw invalid("args", "bookmarks: no language to translate into");
					return translations.translate({ ...question, to: language }, ctx);
				},
				refresh: ({ now }, ctx) => store.refresh({ thing, now }, ctx),
				readOlder: (_args, ctx) => store.readOlder({ thing }, ctx),
				noteChat: (chat, ctx) => store.noteChat(chat, ctx),
				setApp: ({ clientId, secret }, ctx) =>
					store.setApp(
						{ thing, clientId: clientId.trim(), ...(secret === undefined ? {} : { secret: secret.trim() }) },
						ctx,
					),
				signIn: (_args, ctx) => {
					// X sends the person back to where they are now, so the page's own address decides.
					if (ctx.admittedOrigin === undefined)
						throw invalid("args", "bookmarks: a sign-in starts from a page", {
							message: messages.message("wrongOrigin"),
						});
					return store.signIn({ thing, origin: ctx.admittedOrigin }, ctx);
				},
				signOut: (_args, ctx) => store.signOut({ thing }, ctx),
			};
		},
	});
});

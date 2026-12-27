// The Bookmarks plugin's web facet: the app, how a post shows in a message, and the X account's settings.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, ForumIcon, ImageIcon, KeepIcon, thingPage, workspacePage } from "@earendil-works/pi-roam/v1/web";
import { mentionType } from "@earendil-works/pi-roam/v1/web/mentions";
import { appRoute } from "./app-route.ts";
import { BookmarksAppView } from "./bookmarks-app.tsx";
import { AccountKind, BookmarksApp, BookmarksLibrary, PictureMention, PostMention } from "./contract.ts";
import { messages } from "./messages.ts";
import { PostChip, PostLook } from "./post-chip.tsx";

export default defineFacet((_host, self) => {
	workspacePage(self, BookmarksLibrary, { title: messages.message("app"), icon: KeepIcon });
	appView(self, {
		id: BookmarksApp,
		title: messages.message("app"),
		icon: KeepIcon,
		component: BookmarksAppView,
		route: appRoute,
		chrome: "app",
	});
	thingPage(self, AccountKind, {
		title: messages.message("accountTitle"),
		icon: KeepIcon,
		views: [],
		configuration: true,
	});
	mentionType(self, PostMention, {
		title: messages.message("postTitle"),
		icon: ForumIcon,
		chip: PostChip,
		look: { shows: () => true, component: PostLook },
	});
	mentionType(self, PictureMention, { title: messages.message("pictureTitle"), icon: ImageIcon });
	self.contribute(Translations, messages.translations);
});

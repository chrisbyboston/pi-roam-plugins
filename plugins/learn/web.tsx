// The Learn plugin's web facet: registers the Learn app view, its Home tile beside Coding,
// its inline widget/board `ThingItem` replacement (active only inside Learn), the Coding rail
// filter that keeps Learn chats out of Coding's sidebar, and `TutorKind`.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	appView,
	AutoAwesomeIcon,
	Components,
	componentOf,
	MenuBookIcon,
	thingPage,
	workspacePage,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { ThingItem } from "@earendil-works/pi-roam/v1/web/transcript";
import { CodingRailFilter } from "./coding-filter.tsx";
import { LearnApp, LearnLibrary, TutorKind } from "./contract.ts";
import { LearnThingItem } from "./inline-item.tsx";
import { LearnAppView } from "./learn-app.tsx";
import { LearnHomeTile } from "./learn-tile.tsx";
import { messages } from "./messages.ts";
import { learnPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	workspacePage(self, LearnLibrary, {
		title: messages.message("app"),
		icon: MenuBookIcon,
	});
	thingPage(self, TutorKind, {
		title: messages.message("tutorTitle"),
		icon: AutoAwesomeIcon,
		views: [],
		configuration: true,
	});
	appView(self, {
		id: LearnApp,
		title: messages.message("app"),
		icon: MenuBookIcon,
		component: LearnAppView,
		chrome: "app",
	});
	self.contribute(Components, [componentOf(ThingItem, LearnThingItem, { replaces: true })]);
	self.contribute(CodingRailSections, [
		{
			part: learnPlugin.id("coding-filter"),
			slot: "header",
			order: 999,
			component: CodingRailFilter,
		},
	]);
	homePart(self, { slot: "tile", part: learnPlugin.id("tile"), component: LearnHomeTile });
	self.contribute(Translations, messages.translations);
});

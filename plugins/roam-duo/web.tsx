// Pi's title bar in the Roam Duo iPhone app. Pi leaves its Home mark out in every native app, as those draw a Home button
// of their own beside the page; Roam Duo draws none, so the Plugins page and every other page under the plain bar had no
// way back. Outside Roam Duo the bar is Pi's own, unchanged.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { HomeApp } from "@earendil-works/pi-roam/v1/home";
import {
	Components,
	componentOf,
	homePath,
	PiMark,
	useLinkHref,
	useMessages,
	usePageView,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarView, type TitleBarViewProps } from "@earendil-works/pi-roam/v1/web/chrome";
import { type PageShown, useDrawnPage } from "@earendil-works/pi-roam/v1/web/kit";
import styles from "./duo.module.css";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	// Pi takes one replacement of its bar: elsewhere it stays free for another plugin's.
	if (inRoamDuo()) self.contribute(Components, [componentOf(TitleBarView, DuoBar, { replaces: true })]);
	self.contribute(Translations, messages.translations);
});

/** Whether the page runs in Roam Duo: the message handler its web view gives every page before any script runs. */
function inRoamDuo(): boolean {
	const { webkit } = window as { webkit?: { messageHandlers?: { roamDuo?: unknown } } };
	return webkit?.messageHandlers?.roamDuo !== undefined;
}

function DuoBar(model: TitleBarViewProps) {
	const { BuiltIn } = model;
	return model.home === null && model.form !== "row" ? <BarWithHome {...model} /> : <BuiltIn {...model} />;
}

function BarWithHome(model: TitleBarViewProps) {
	const { BuiltIn } = model;
	const page = useDrawnPage(usePageView());
	return <BuiltIn {...model} home={hasOwnWay(page) ? null : <Home />} />;
}

/** Home itself, and the apps that draw their own way there: those sharing the top row (Coding's rail) or deciding on the
 * chrome (Learn, Bookmarks). A page that can't be shown is a dead end without one. */
function hasOwnWay(page: PageShown): boolean {
	return (
		page.kind === "app" &&
		(page.app.id === HomeApp || page.app.extendIntoTitleBar === true || page.app.chrome === "app")
	);
}

/** The Pi mark, as Pi's own bar has it in a browser. */
function Home() {
	const { t } = useMessages(messages);
	const href = useLinkHref();
	return (
		<a aria-label={t("home")} className={styles.home} data-roam-duo-home="" href={href(homePath([]))}>
			<PiMark size={20} />
		</a>
	);
}

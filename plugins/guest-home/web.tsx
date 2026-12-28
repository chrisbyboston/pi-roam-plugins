// Where a guest (`guest.ts`) starts: Coding at their place, in place of the built-in guest Home, which lists every app of
// the Pi whether or not they can use it. The apps they can use are in Coding's sidebar.

import { defineFacet, PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { HomeApp } from "@earendil-works/pi-roam/v1/home";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { homePath, pageHold, redirect, useLinks, usePageView, useRolePlaces } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { useLayoutEffect } from "react";
import { useGuest } from "./guest.ts";
import { guestHomePlugin } from "./plugin.ts";
import { RailApps } from "./rail-apps.tsx";

const MAKES_SESSION = { makes: SessionWorkspace } as const;

export default defineFacet((_host, self) => {
	pageHold(self, GuestStart);
	// Below Search (2).
	self.contribute(CodingRailSections, [
		{ slot: "header", part: guestHomePlugin.id("apps"), order: 5, component: RailApps },
	]);
});

/** Home, or Coding's start at Global, where a guest can't start a session either. */
function GuestStart() {
	const page = usePageView();
	if (page.kind !== "app" || page.target !== undefined || page.piece.length > 0) return null;
	if (page.app.id !== HomeApp && page.app.id !== CodingApp) return null;
	return <OpenPlace />;
}

/** Sends a guest on, in place of this step in the history, so Back doesn't come back to it. */
function OpenPlace() {
	const guest = useGuest();
	const places = useRolePlaces(PI_WORKSPACE, MAKES_SESSION);
	const links = useLinks();
	const ready = guest && places.kind === "ready";
	// By its path's names, so a place comes before those in it.
	const first = ready
		? places.rows
				.map((row) => ({ workspace: row.workspace, key: row.path.map((step) => step.name).join(" › ") }))
				.sort((a, b) => a.key.localeCompare(b.key))[0]?.workspace
		: undefined;
	useLayoutEffect(() => {
		if (first !== undefined) links.replace({ kind: "workspace", workspace: first }, { kind: "app", app: CodingApp });
		// With nowhere to start a session, Coding itself opens the first thing shared with them.
		else if (ready) redirect(homePath([], CodingApp));
	}, [ready, first, links]);
	return null;
}

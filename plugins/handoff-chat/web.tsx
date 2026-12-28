// Web facet for Handoff Chat & Sidequests:
// - Registers the Handoff button (`order: 20`, right beside Fork) with `AnswerActions`.
// - Registers `SidequestPane` (stacked vertical columns inside one Coding side pane) and
//   `SidequestHeaderItem` (read-only origin link + Promote for placed frames) on `SessionParts`.
// - Registers `SidequestRailTree` on `CodingRailSections` to nest unpromoted sidequests under their
//   parent session rows like a directory tree.
// - Registers `Promote sidequest` on `CodingRailActions`.

import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { MoveUpIcon, SubdirectoryArrowRightIcon, useHeld } from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { answerAction } from "../answer-actions/contract.web.ts";
import { SidequestView } from "./contract.ts";
import { SidequestPane } from "./contract.web.ts";
import { HandoffButton } from "./handoff-button.tsx";
import { messages } from "./messages.ts";
import { handoffChatPlugin } from "./plugin.ts";
import { SidequestHeaderItem } from "./sidequest-header.tsx";
import { SidequestPaneView, sidequestRoute } from "./sidequest-pane.tsx";
import { isPromotableRailRow, SidequestRailTree } from "./sidequest-rail.tsx";
import { getCachedSidequest } from "./sidequest-store.ts";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;

let latestPromote:
	| ((args: { readonly session: SessionId }, ctx: { readonly abortSignal?: AbortSignal }) => Promise<unknown>)
	| undefined;

function SidequestRailHost() {
	const hold = useHeld(SidequestView, EMPTY_PARAMS, NO_READ);
	useEffect(() => {
		latestPromote = hold.kind === "ready" ? (args, ctx) => hold.held.plain.promote(args, ctx) : undefined;
		return () => {
			latestPromote = undefined;
		};
	}, [hold]);
	return <SidequestRailTree />;
}

export default defineFacet((_host, self) => {
	answerAction(self, {
		id: handoffChatPlugin.id("handoff"),
		order: 20,
		component: HandoffButton,
	});
	self.contribute(SessionParts, [
		sidePart({
			token: SidequestPane,
			title: messages.message("sidequests"),
			icon: SubdirectoryArrowRightIcon,
			component: SidequestPaneView,
			route: sidequestRoute,
			opens: "open",
			tabs: "one",
			keepMounted: true,
		}),
		{
			slot: "header",
			part: handoffChatPlugin.id("origin"),
			component: SidequestHeaderItem,
		},
	]);
	self.contribute(CodingRailSections, [
		{
			part: handoffChatPlugin.id("rail-tree"),
			slot: "header",
			order: 998,
			component: SidequestRailHost,
		},
	]);
	self.contribute(CodingRailActions, [
		{
			id: handoffChatPlugin.id("promote"),
			title: messages.message("promote"),
			icon: MoveUpIcon,
			order: 74,
			appliesTo: (row) => isPromotableRailRow(row, getCachedSidequest),
			run: async (row, ctx) => {
				if (latestPromote === undefined) throw new Error("handoff-chat: sidequest service is not ready");
				await latestPromote({ session: row.workspace as SessionId }, ctx);
			},
		},
	]);
	self.contribute(Translations, messages.translations);
});

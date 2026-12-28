// Web facet for Handoff Chat & Sidequests:
// - the button under every finished answer, beside Fork (`AnswerActions`);
// - a sidequest's tab beside the chat it came from, and its origin in another app's frame (`SessionParts`);
// - the sidequests below their chats in Coding's sidebar (`CodingRailSections`), and Promote in a row's menu
//   (`CodingRailActions`).

import { type Context, defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { ArrowUpwardIcon, SubdirectoryArrowRightIcon, useHeld } from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions, CodingRailSections, type RailModel } from "@earendil-works/pi-roam/v1/web/coding";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { answerAction } from "../answer-actions/contract.web.ts";
import { SidequestView } from "./contract.ts";
import { SidequestPane } from "./contract.web.ts";
import { HandoffButton } from "./handoff-button.tsx";
import { messages } from "./messages.ts";
import { handoffChatPlugin } from "./plugin.ts";
import { SidequestHeaderItem } from "./sidequest-header.tsx";
import { SidequestPaneView, SidequestTabName, sidequestRoute } from "./sidequest-pane.tsx";
import { isPromotableRailRow, SidequestRail } from "./sidequest-rail.tsx";
import { getCachedSidequest } from "./sidequest-store.ts";

const EMPTY_PARAMS = {};
const NO_READ = [] as const;

/** A menu item's `run` is no component: the rail's section, mounted for the app's life, holds the service for it. */
let promote: ((session: SessionId, ctx: Context) => Promise<unknown>) | undefined;

function SidequestRailHost({ model }: { readonly model: RailModel }) {
	const hold = useHeld(SidequestView, EMPTY_PARAMS, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	useEffect(() => {
		promote = held === undefined ? undefined : (session, ctx) => held.plain.promote({ session }, ctx);
		return () => {
			promote = undefined;
		};
	}, [held]);
	return <SidequestRail model={model} />;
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
			title: messages.message("sidequest"),
			icon: SubdirectoryArrowRightIcon,
			component: SidequestPaneView,
			route: sidequestRoute,
			opens: "open",
			tabs: "each",
			tabName: SidequestTabName,
			// A draft waits for its session, and a chat keeps where it was scrolled, behind another tab too.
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
			icon: ArrowUpwardIcon,
			order: 74,
			appliesTo: (row) => isPromotableRailRow(row, getCachedSidequest),
			run: async (row, ctx) => {
				if (promote === undefined) throw new Error("handoff-chat: sidequest service is not ready");
				await promote(row.workspace as unknown as SessionId, ctx);
			},
		},
	]);
	self.contribute(Translations, messages.translations);
});

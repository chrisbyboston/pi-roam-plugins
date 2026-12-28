// The title bar and the modal follow the same saved model as the active chat's composer.
import { checkValue, PI_WORKSPACE, sessionOf } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ConversationChoice,
	ROOT_MAIN,
	type SessionSummary,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { useHeld, useMe, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { ProviderUsage } from "./contract.ts";
import type { ChipScope } from "./format.ts";

const PLACE = ["info", "activity"] as const;
const MODEL = ["model"] as const;
const READ = ["snapshot"] as const;

/** Coding addresses a subagent tab or an exact message by conversation key. Other tabs
 * belong to the session's current main conversation, which can change after a tree switch. */
function addressedConversation(piece: readonly string[]): ConversationKey | undefined {
	const [first, second, third] = piece;
	const key =
		first === "~side" && second === "pi.subagents.pane"
			? third
			: first === "~c" && third === "~entry"
				? second
				: undefined;
	return key !== undefined && checkValue(ConversationKey, key) === undefined ? (key as ConversationKey) : undefined;
}

export function useUsageContext() {
	const person = useMe()?.kind === "person";
	const route = useRoute();
	const target = route.kind === "target" || route.kind === "at" ? route : undefined;
	const workspace = target?.target.kind === "workspace" ? target.target.workspace : PI_WORKSPACE;
	const held = useHeld(ProviderUsage, person ? { workspace } : undefined, READ);
	const place = useWorkspace(workspace, PLACE);
	const data = place.kind === "ready" ? place.held.data : undefined;
	const session = data?.info.kind === SessionWorkspace.name ? sessionOf(workspace) : undefined;
	const addressed =
		target?.face.kind === "app" && target.face.app === "pi.coding.app"
			? addressedConversation(target.piece)
			: undefined;
	// SessionWorkspace validates its activity summary. As in useMainConversation, an initial
	// session with no report yet starts at ROOT_MAIN.
	const main = (data?.activity.summary as SessionSummary | null | undefined)?.main ?? ROOT_MAIN;
	const choice = useHeld(
		ConversationChoice,
		person && session ? { session, conversation: addressed ?? main } : undefined,
		MODEL,
	);
	// Never substitute another provider while the session, model or quota is unavailable.
	const scope: ChipScope = !data ? null : !session ? "all" : choice.kind === "ready" ? choice.held.data.model : null;
	const snapshot = held.kind === "ready" ? held.held.data.snapshot : undefined;
	const active = scope && scope !== "all" ? snapshot?.providers.find((p) => p.provider === scope.provider) : undefined;
	return { person, held, snapshot, scope, active };
}

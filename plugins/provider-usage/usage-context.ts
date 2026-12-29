// A chat's usage: the quotas visible in its session, and the provider of the model its composer has chosen.
import { checkValue, PI_WORKSPACE, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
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
import type { UsageChat } from "./usage-route.ts";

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

/** Where the page is and the chat it addresses, for the modal opened from the command menu. */
export function usePagePlace() {
	const route = useRoute();
	const target = route.kind === "target" || route.kind === "at" ? route : undefined;
	const workspace = target?.target.kind === "workspace" ? target.target.workspace : PI_WORKSPACE;
	const place = useWorkspace(workspace, PLACE);
	const data = place.kind === "ready" ? place.held.data : undefined;
	const addressed =
		target?.face.kind === "app" && target.face.app === "pi.coding.app"
			? addressedConversation(target.piece)
			: undefined;
	// SessionWorkspace validates its activity summary. As in useMainConversation, an initial
	// session with no report yet starts at ROOT_MAIN.
	const main = (data?.activity.summary as SessionSummary | null | undefined)?.main ?? ROOT_MAIN;
	const chat: UsageChat | undefined =
		data?.info.kind === SessionWorkspace.name
			? { session: sessionOf(workspace), conversation: addressed ?? main }
			: undefined;
	return { workspace, chat };
}

/** The quotas visible at `workspace`, and which of them `chat` uses: none while its session, model or quota is not
 * known, never another provider's in its place. */
export function useUsage(workspace: WorkspaceId, chat: UsageChat | undefined) {
	const person = useMe()?.kind === "person";
	const held = useHeld(ProviderUsage, person ? { workspace } : undefined, READ);
	const choice = useHeld(ConversationChoice, person ? chat : undefined, MODEL);
	const model = chat !== undefined && choice.kind === "ready" ? choice.held.data.model : null;
	const snapshot = held.kind === "ready" ? held.held.data.snapshot : undefined;
	const active = model ? snapshot?.providers.find((each) => each.provider === model.provider) : undefined;
	return { held, snapshot, model, active };
}

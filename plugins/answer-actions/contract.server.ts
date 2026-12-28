// Server helpers for actions on an answer (`@chrisbyboston/pi-roam-answer-actions/contract.server`).

import type { Ctx, PiRoamPrincipal, SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, Location, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { AgentKind, type AgentThingId, ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";

/** What a conversation works with: its model (`null`: none chosen) and its folder (`null`: nowhere). */
export type ConversationSetup = { readonly model: ModelChoice | null; readonly location: Location | null };

/**
 * What `conversation` of `session` works with, for a new chat to start with the same: the session's model and folder,
 * which its main conversation's always are (`conversation` left out), or a subagent's own where it has them.
 */
export async function setupOf(
	asked: {
		readonly session: SessionId;
		readonly agentThing: AgentThingId;
		readonly conversation?: ConversationKey | undefined;
	},
	server: Ctx<PiRoamPrincipal>,
): Promise<ConversationSetup> {
	const { session, agentThing, conversation } = asked;
	const agent = await server.get(AgentKind.contract, { workspace: session, thing: agentThing });
	try {
		const sessions = { model: agent.model.value, location: agent.location.value };
		if (conversation === undefined) return sessions;
		const settings = await agent.settings.watch(server);
		await settings.stop();
		const own = settings.value.rows.find((row) => row.conversation === conversation)?.location;
		const choice = await server.get(ConversationChoice, { session, conversation });
		try {
			return {
				model: choice.model.value ?? sessions.model,
				// Absent: it follows the session. `null`: it works nowhere, as chosen.
				location: own === undefined ? sessions.location : own,
			};
		} finally {
			choice.release();
		}
	} finally {
		agent.release();
	}
}

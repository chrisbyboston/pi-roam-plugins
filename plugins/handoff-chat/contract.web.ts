// Web-side names of Handoff Chat: the side tab a sidequest shows in, and what this device remembers of it.

import { bool, int, nullable, obj, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { plugin } from "@earendil-works/pi-roam/v1/web";

const handoffChatWeb = plugin("chrisbyboston.handoff-chat");

/**
 * A sidequest's tab beside a chat (`~side/chrisbyboston.handoff-chat.chat/<id>`), one tab per sidequest: Pi Roam's own
 * tabs, so a person drags, splits and closes them as any other. Its value is the sidequest's session, or the id of a
 * draft (`isDraftId`) whose first message isn't sent yet.
 */
export const SidequestPane = handoffChatWeb.sidePart<string>("chat");

/** A sidequest not started yet: the answer it starts from, and what the person chose and sent. */
export const SidequestDraft = obj({
	parentSession: SessionId,
	/** The subagent's conversation the answer is in; `null`: the main one. */
	parentConversation: nullable(ConversationKey),
	parentTimestamp: int({ min: 0 }),
	/** The start of the answer, in plain words. */
	snippet: str(),
	/** Names the request to the server, so a page loaded again picks up the same handoff, never a second one. */
	request: str(),
	/** The model picked; `null`: the one the chat runs on. */
	model: nullable(ModelChoice),
	/** The first message (`""`: none, the sidequest waits) and when it was sent; `null`: not sent. */
	sent: nullable(obj({ text: str(), at: int({ min: 0 }) })),
	/** The session it became. */
	session: nullable(SessionId),
});

/** A sidequest not started yet (see the schema). */
export type SidequestDraft = Static<typeof SidequestDraft>;

/** The drafts by id, kept per person on this device; their unsent words are the composer's own draft. */
export const Drafts = handoffChatWeb.pageSlot<SidequestDraft | null>("draft", {
	initial: null,
	stored: { version: 1, schema: nullable(SidequestDraft) },
});

/** Whether a chat's sidequests are folded away in the sidebar, by the chat's session. */
export const Folded = handoffChatWeb.pageSlot<boolean>("folded", {
	initial: false,
	stored: { version: 1, schema: bool() },
});

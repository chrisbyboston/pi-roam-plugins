// Web-side names for Handoff Chat's sidequest pane (`~side/chrisbyboston.handoff-chat.sidequest/<session>`).

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { plugin } from "@earendil-works/pi-roam/v1/web";

const handoffChatWeb = plugin("chrisbyboston.handoff-chat");

/** The stacked horizontal sidequest pane beside a chat. Piece is an optional focused sidequest SessionId. */
export const SidequestPane = handoffChatWeb.sidePart<SessionId | undefined>("sidequest");

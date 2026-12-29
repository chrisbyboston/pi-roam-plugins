// The usage modal's piece of the address: the chat whose composer opened it. Pane focus and the page's own address say
// nothing about which of several composers was pressed, so the press names it.

import { checkValue, SessionId } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";

export type UsageChat = { readonly session: SessionId; readonly conversation: ConversationKey };

/** No segments (the command menu, a link without a chat): the page's own chat. */
export const usageRoute: RouteShape<UsageChat | undefined> = {
	parse: (segments) => {
		if (segments.length === 0) return { value: undefined, inner: [] };
		const [session, conversation, ...rest] = segments;
		// Read back from the address: a trust boundary.
		if (rest.length > 0 || !session || checkValue(SessionId, session) !== undefined) return undefined;
		if (checkValue(ConversationKey, conversation) !== undefined) return undefined;
		return {
			value: { session: session as SessionId, conversation: conversation as ConversationKey },
			inner: [],
		};
	},
	format: (chat) => (chat === undefined ? [] : [chat.session, chat.conversation]),
};

// Test only: makes a bare conversation on a session's worker, for a test to register as a subagent.

import { int, method, obj, Session, SessionId } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { fixturePlugin } from "./plugin.ts";

export const FixtureWorker = fixturePlugin.remote("worker", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		makeConversation: method(obj({}), ConversationKey),
		/** A fork of the main conversation as it was at entry `at`. */
		fork: method(obj({ at: int({ min: 1 }) }), ConversationKey),
	},
});

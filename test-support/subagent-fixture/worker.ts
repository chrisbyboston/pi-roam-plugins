import { allow, constant, defineFacet, deny, until } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type EntryId, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { FixtureWorker } from "./contract.ts";

export default defineFacet((host) => {
	host.serve(
		FixtureWorker,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			return {
				makeConversation: async (_args, ctx) => {
					const opened = (await until(harness, (value) => value !== undefined, ctx))!;
					const made = await opened.durable.createConversation({ ownership: { kind: "ownerless" } }, ctx);
					return conversationKey(made.id);
				},
				fork: async ({ at }, ctx) => {
					const opened = (await until(harness, (value) => value !== undefined, ctx))!;
					const main = (await opened.durable.conversation(ROOT_CONVERSATION_ID, ctx))!;
					return conversationKey((await main.fork(at as EntryId, { ownership: { kind: "ownerless" } }, ctx)).id);
				},
			};
		},
		{ admit: (_params, principal) => constant(principal.kind === "server" ? allow({}) : deny("test: server only")) },
	);
});

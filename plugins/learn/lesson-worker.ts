// `LessonWorker` on a session's worker: on a chat's, what it said up to an answer; on a lesson's, that as its start.

import {
	type Admission,
	allow,
	type Context,
	constant,
	deny,
	type FacetHost,
	invalid,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { Conversation } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { answerAt } from "../answer-actions/contract.worker.ts";
import { answerInChat } from "./answer-lesson.ts";
import { LessonWorker, MAX_CHAT_LENGTH } from "./contract.ts";

const SERVER: Admission<Record<string, never>> = allow({});
const NOT_SERVER: Admission<never> = deny("learn: worker endpoint takes server only");

export function serveLessonWorker(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		LessonWorker,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const settings = self.registry(SessionSettings);
			/** `asked`, or the session's main conversation, once its harness is ready. */
			const conversationOf = async (asked: ConversationKey | undefined, ctx: Context): Promise<Conversation> => {
				const opened = (await until(harness, (value) => value !== undefined, ctx))!;
				if (opened.closing) throw invalid("args", "learn: session work has ended");
				await opened.ready(ctx);
				let key = asked;
				if (key === undefined) {
					const known = await until(settings, (value) => value !== undefined, ctx);
					if (known === null || known === undefined || !known.known || known.ended)
						throw invalid("args", "learn: no session settings here");
					key = known.main;
				}
				const found = await opened.durable.conversation(conversationId(key), ctx);
				if (found === undefined) throw invalid("args", `learn: conversation ${key} does not exist`);
				return found;
			};
			return {
				readUpTo: async ({ conversation, timestamp }, ctx) => {
					const source = await conversationOf(conversation, ctx);
					const at = await answerAt(source, timestamp, ctx);
					if (at === undefined) throw invalid("args", "learn: could not find that answer in this conversation");
					const { entries } = await source.context(ctx, { at });
					return answerInChat(entries, MAX_CHAT_LENGTH);
				},
				startFrom: async ({ context }, ctx) => {
					const main = await conversationOf(undefined, ctx);
					await main.reset(context, ctx);
					await main.waitForIdle(ctx);
					return null;
				},
			};
		},
		{ admit: (_params, principal: PiRoamPrincipal) => constant(principal.kind === "server" ? SERVER : NOT_SERVER) },
	);
}

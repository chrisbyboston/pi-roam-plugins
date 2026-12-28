// Worker facet for Handoff Chat:
// - `readContextUpTo`: resolves the target answer's EntryId, reads Durable's active fork-aware context
//   as of that entry (`conversation.context(ctx, { at })`), returns the resolved conversation key,
//   a short excerpt (`snippet`), and serializes the context to plain text.
// - `runHandoff`: runs a single-shot summarization turn in an unregistered helper conversation inside the
//   NEW session (keeping the original session untouched), then writes the resulting summary to the new
//   session's main conversation via `main.reset(handoffText)` ("Context handed off"), and answers the title it began with.

import {
	type Admission,
	type Admit,
	allow,
	type Context,
	constant,
	defineFacet,
	deny,
	invalid,
	type PiRoamPrincipal,
	type PluginName,
	until,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Conversation } from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { answerAt, chatText } from "../answer-actions/contract.worker.ts";
import { HandoffWorker, MAX_SNIPPET_LENGTH, MAX_TRANSCRIPT_LENGTH } from "./contract.ts";
import { makeSnippet } from "./lineage.ts";
import { buildHandoffPrompt, extractAssistantText, splitTitle, summaryThinkingLevelOf } from "./prompt.ts";

const SERVER: Admission<Record<string, never>> = allow({});
const NOT_SERVER: Admission<never> = deny("handoff-chat: worker endpoint takes server only");

const serverOnly: Admit<typeof HandoffWorker, PiRoamPrincipal> = (_params, principal) =>
	constant(principal.kind === "server" ? SERVER : NOT_SERVER);

export default defineFacet((host) => {
	host.serve(
		HandoffWorker,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const settings = self.registry(SessionSettings);

			const open = async (ctx: Context): Promise<OpenHarness> => {
				const opened = (await until(harness, (value) => value !== undefined, ctx))!;
				if (opened.closing) throw invalid("args", "handoff-chat: session work has ended");
				return opened;
			};

			const keyOf = async (asked: ConversationKey | undefined, ctx: Context): Promise<ConversationKey> => {
				if (asked !== undefined) return asked;
				const known = await until(settings, (value) => value !== undefined, ctx);
				if (known === null || known === undefined) throw invalid("args", "handoff-chat: no session settings here");
				if (!known.known || known.ended) throw invalid("args", "handoff-chat: session work has ended");
				return known.main;
			};

			const conversationOf = async (
				opened: OpenHarness,
				key: ConversationKey,
				ctx: Context,
			): Promise<Conversation> => {
				const found = await opened.durable.conversation(conversationId(key), ctx);
				if (found === undefined) throw invalid("args", `handoff-chat: conversation ${key} does not exist`);
				return found;
			};

			return {
				readContextUpTo: async ({ conversation, timestamp }, ctx) => {
					const opened = await open(ctx);
					const key = await keyOf(conversation, ctx);
					const target = await conversationOf(opened, key, ctx);

					const cutoff = await answerAt(target, timestamp, ctx);
					if (cutoff === undefined) {
						throw invalid("args", "handoff-chat: could not find that answer in this conversation");
					}

					const view = await target.context(ctx, { at: cutoff });
					const cutoffEntry = await target.commit((tx) => tx.entry(cutoff), ctx);
					const snippet = makeSnippet(extractAssistantText(cutoffEntry), MAX_SNIPPET_LENGTH);
					return {
						cutoff,
						conversation: key,
						...(snippet.length === 0 ? {} : { snippet }),
						transcriptText: chatText(view.entries, MAX_TRANSCRIPT_LENGTH),
					};
				},

				runHandoff: async ({ transcriptText, instructions }, ctx) => {
					const opened = await open(ctx);
					await opened.ready(ctx);

					const mainKey = await keyOf(undefined, ctx);
					const main = await conversationOf(opened, mainKey, ctx);
					const mainAgent = await main.agent(ctx);
					if (mainAgent.model === undefined) {
						throw invalid("args", "handoff-chat: no model is configured for this session");
					}

					// Create an unregistered ownerless helper conversation inside the NEW session.
					// It inherits the session's model/auth and stays hidden from the sidebar and subagent list,
					// with thinking capped at "low" (or kept "off") for fast summarization.
					const helperThinking = summaryThinkingLevelOf(mainAgent.thinkingLevel);
					const helper = await opened.durable.createConversation(
						{
							ownership: { kind: "ownerless" },
							agent: {
								model: mainAgent.model,
								thinkingLevel: helperThinking,
								// It only writes: no tools, whatever the chat it reads tells it to do, and none of an agent's
								// instructions either.
								extensions: [],
								tools: [],
								modelTools: [],
							},
						},
						ctx,
					);
					const prompt = buildHandoffPrompt(transcriptText, instructions);

					const submissionId = await opened.submit(
						conversationKey(helper.id),
						{
							text: prompt,
							requestId: `handoff:${helper.id}:${Date.now()}`,
							author: { kind: "plugin", plugin: "chrisbyboston.handoff-chat" as PluginName, name: "handoff" },
						},
						ctx,
					);

					const sub = await opened.durable.submission(submissionId, ctx);
					if (sub === undefined) {
						throw invalid("args", "handoff-chat: summary submission was not found");
					}
					const settled = await sub.wait(ctx);
					if (settled.type !== "input" || settled.status !== "done") {
						const detail = "detail" in settled && settled.detail !== undefined ? `: ${settled.detail}` : "";
						throw invalid(
							"args",
							`handoff-chat: summary generation did not complete (${settled.status}${detail})`,
						);
					}

					const answerEntry = await helper.commit((tx) => tx.entry(settled.answer), ctx);
					const { title, summary: handoffText } = splitTitle(extractAssistantText(answerEntry));
					if (handoffText.length === 0) {
						throw invalid("args", "handoff-chat: summary model returned an empty handoff");
					}

					// Write a native `pi.reset` marker on the new session's main conversation ("Context handed off").
					await main.reset(handoffText, ctx);
					await main.waitForIdle(ctx);
					return { chars: handoffText.length, title: title ?? null };
				},

				progress: async (_args, ctx) => {
					const opened = await open(ctx);
					const main = await conversationOf(opened, await keyOf(undefined, ctx), ctx);
					const page = await main.entries({ order: "ascending" }, 10, undefined, ctx);
					// A new conversation has no entry at all: whatever else is in one, of any kind and by anyone, is kept.
					return {
						summarized: page.items.some(({ kind }) => kind === "pi.reset"),
						worked: page.items.some(({ kind }) => kind !== "pi.reset"),
					};
				},
			};
		},
		{ admit: serverOnly },
	);
});

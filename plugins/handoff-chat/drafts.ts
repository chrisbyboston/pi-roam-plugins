// Sidequests not started yet. A draft is named by the answer it starts from, so opening the same answer again brings
// back what was being written; one already sent makes room for another. Sending asks the server once per `request`: a
// page that was loaded again, or came back from elsewhere, asks again under the same name and gets the same sidequest.

import { BACKGROUND_CONTEXT, isChordError, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type SlotHandle, slotOf, type useHost } from "@earendil-works/pi-roam/v1/web";
import type { HandoffRequest, HandoffResult } from "./contract.ts";
import { Drafts, type SidequestDraft } from "./contract.web.ts";
import { makeSnippet } from "./lineage.ts";

type PageHost = ReturnType<typeof useHost>;

const PREFIX = "new.";

/** Whether a tab's value names a draft, not a session. */
export const isDraftId = (value: string): boolean => value.startsWith(PREFIX);

/** The answer a sidequest starts from. */
export type DraftSource = {
	readonly session: SessionId;
	readonly conversation: ConversationKey | undefined;
	readonly timestamp: number;
	readonly markdown: string;
};

/** The id of the draft that starts from `source`: the one being written, else a new one beside those already sent. */
export function draftFor(host: PageHost, source: DraftSource): string {
	const base = `${PREFIX}${source.session}.${source.conversation ?? "main"}.${source.timestamp}`;
	for (let n = 1; ; n += 1) {
		const id = `${base}.${n}`;
		const slot = slotOf(host, Drafts, id);
		const known = slot.read();
		if (known !== null && known.sent !== null) continue;
		if (known === null)
			slot.set({
				parentSession: source.session,
				parentConversation: source.conversation ?? null,
				parentTimestamp: source.timestamp,
				snippet: makeSnippet(source.markdown),
				request: crypto.randomUUID(),
				model: null,
				sent: null,
				session: null,
			});
		return id;
	}
}

type Handoff = (request: HandoffRequest) => Promise<HandoffResult>;

/** The handoffs this page waits for, by draft. */
const waiting = new Map<string, Promise<void>>();

/** Whether this page waits for the handoff of draft `id`. */
export const isWaiting = (id: string): boolean => waiting.has(id);

/** Why `error` came, for the person: the server's errors start with the plugin's name, for its log. */
export function wordsOf(error: unknown): string {
	const words = (error instanceof Error ? error.message : String(error)).replace(/^handoff-chat: /, "");
	return `${words.charAt(0).toUpperCase()}${words.slice(1)}${/[.!?…]$/.test(words) ? "" : "."}`;
}

/** The page let go of the call (it went to another chat, its connection dropped): the server goes on without it. */
const letGo = (error: unknown): boolean => isChordError(error, "released") || isChordError(error, "aborted");

/**
 * Starts draft `id`, already marked `sent`, and notes the session it became. Rejects with why the server refused it, the
 * draft then unsent again; ends quietly where the page only let go, the draft staying sent, to be asked for again.
 */
export function startDraft(slot: SlotHandle<SidequestDraft | null>, id: string, handoff: Handoff): Promise<void> {
	const known = waiting.get(id);
	if (known !== undefined) return known;
	const draft = slot.read();
	if (draft === null || draft.sent === null || draft.session !== null) return Promise.resolve();
	const { text } = draft.sent;
	const run = handoff({
		session: draft.parentSession,
		timestamp: draft.parentTimestamp,
		clientRequestId: draft.request,
		...(draft.parentConversation === null ? {} : { conversation: draft.parentConversation }),
		...(draft.model === null ? {} : { model: draft.model }),
		...(text === "" ? {} : { instructions: text, start: true }),
	})
		.then(
			({ session }) => {
				slot.set((now) => (now === null ? now : { ...now, session }));
			},
			(error: unknown) => {
				if (letGo(error)) return;
				slot.set((now) => (now === null ? now : { ...now, sent: null }));
				throw new Error(wordsOf(error));
			},
		)
		.finally(() => waiting.delete(id));
	waiting.set(id, run);
	return run;
}

/** `HandoffService.handoff` as `startDraft` takes it: a call of the page's, outliving the tab that made it. */
export const handoffOf =
	(service: { readonly plain: { handoff(request: HandoffRequest, ctx: typeof BACKGROUND_CONTEXT): Promise<HandoffResult> } }): Handoff =>
	(request) =>
		service.plain.handoff(request, BACKGROUND_CONTEXT);

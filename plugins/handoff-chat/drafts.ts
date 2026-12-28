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
/** The drafts whose last call on this connection got no answer, to be asked for again: the server may have gone on. */
const unanswered = new Set<string>();
const listeners = new Set<() => void>();

function changed(): void {
	for (const listener of [...listeners]) listener();
}

/** Tells `listener` when a wait begins or ends. */
export function onWaiting(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Whether this page waits for the handoff of draft `id`. */
export const isWaiting = (id: string): boolean => waiting.has(id);

/** Whether draft `id` was asked for on this connection and got no answer. */
export const isUnanswered = (id: string): boolean => unanswered.has(id);

/** The connection is down: that is why no answer came to draft `id`, however often it was asked for. */
export const connectionDown = (id: string): boolean => unanswered.delete(id);

/** Why `error` came, for the person: the server's errors start with the plugin's name, for its log. */
export function wordsOf(error: unknown): string {
	const words = (error instanceof Error ? error.message : String(error)).replace(/^handoff-chat: /, "");
	return `${words.charAt(0).toUpperCase()}${words.slice(1)}${/[.!?…]$/.test(words) ? "" : "."}`;
}

/**
 * Whether `error` may be no answer of the server's: the page let go of the call (it went to another chat), or the
 * connection dropped. That says `unavailable`, as a fault of the server's own does: twice on one connection, it is one.
 */
function noAnswer(error: unknown, id: string): boolean {
	if (isChordError(error, "released") || isChordError(error, "aborted")) return true;
	return isChordError(error, "unavailable") && !unanswered.has(id);
}

/**
 * Starts draft `id`, already marked `sent`, and notes the session it became. Rejects with why the server refused it, the
 * draft then unsent again; ends quietly where no answer came, the draft staying sent, to be asked for again
 * (`isUnanswered`).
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
				unanswered.delete(id);
				slot.set((now) => (now === null ? now : { ...now, session }));
			},
			(error: unknown) => {
				if (noAnswer(error, id)) {
					unanswered.add(id);
					return;
				}
				unanswered.delete(id);
				slot.set((now) => (now === null ? now : { ...now, sent: null }));
				throw new Error(wordsOf(error));
			},
		)
		.finally(() => {
			waiting.delete(id);
			changed();
		});
	waiting.set(id, run);
	changed();
	return run;
}

/** `HandoffService.handoff` as `startDraft` takes it: a call of the page's, outliving the tab that made it. */
export const handoffOf =
	(service: {
		readonly plain: { handoff(request: HandoffRequest, ctx: typeof BACKGROUND_CONTEXT): Promise<HandoffResult> };
	}): Handoff =>
	(request) =>
		service.plain.handoff(request, BACKGROUND_CONTEXT);

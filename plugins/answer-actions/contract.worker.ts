// Worker helpers for actions on an answer (`@chrisbyboston/pi-roam-answer-actions/contract.worker`): finding the answer
// a button names, and the chat up to it as text.

import type { EntryId, EntryRecord } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { Conversation } from "@earendil-works/pi-roam/v1/worker";

const SCAN_PAGE = 64;

/** The answer of `conversation` whose message has the time `timestamp` (`AnswerActionProps`), the newest first. */
export async function answerAt(
	conversation: Pick<Conversation, "entries">,
	timestamp: number,
	ctx: Context,
): Promise<EntryId | undefined> {
	let cursor: Parameters<Conversation["entries"]>[2];
	do {
		const page = await conversation.entries({ order: "descending" }, SCAN_PAGE, cursor, ctx);
		for (const entry of page.items) {
			const message = entry.kind === "pi.assistant" ? entry.model?.[0] : undefined;
			if (message?.role === "assistant" && message.timestamp === timestamp) return entry.id;
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return undefined;
}

/** `text` in at most about `limit` characters: its start and its end, where a tool's output says most. */
function shortened(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const start = Math.ceil((limit * 2) / 3);
	const end = Math.floor(limit / 3);
	return `${text.slice(0, start)}\n[${text.length - start - end} characters left out]\n${text.slice(text.length - end)}`;
}

/**
 * Extract plain text from a message content string or content block array (omitting thinking blocks), a tool call's
 * arguments in at most about `limit` characters.
 */
function contentText(content: unknown, limit: number): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (block === null || typeof block !== "object") continue;
		const record = block as { type?: unknown; text?: unknown; name?: unknown; arguments?: unknown };
		if (record.type === "text" && typeof record.text === "string" && record.text.length > 0) {
			parts.push(record.text);
		} else if (record.type === "toolCall" && typeof record.name === "string") {
			const args = record.arguments === undefined ? "" : `(${shortened(JSON.stringify(record.arguments), limit)})`;
			parts.push(`[Tool call: ${record.name}${args}]`);
		}
	}
	return parts.join("\n");
}

/** What a tool's call and its result are shortened to, one step after another, until a chat fits. */
const TOOL_LIMITS = [Number.POSITIVE_INFINITY, 20_000, 5_000, 1_000, 200];

/**
 * Serialize Durable transcript entries into plain text for another model to read, in at most `max` characters.
 * System messages and thinking blocks are omitted so the reader gets a clean transcript
 * instead of continuing the conversation or exceeding the original context size.
 *
 * A chat too long gives up tool output first, never what was said: rules and decisions are often at its start. Only
 * when the words alone are too long is their middle left out.
 */
export function chatText(entries: readonly Pick<EntryRecord, "model">[], max = Number.POSITIVE_INFINITY): string {
	let text = "";
	for (const limit of TOOL_LIMITS) {
		text = serialized(entries, limit);
		if (text.length <= max) return text;
	}
	// Room for the note on what is left out.
	return shortened(text, max - 100);
}

/** The entries as text, each tool call's arguments and each result in at most about `limit` characters. */
function serialized(entries: readonly Pick<EntryRecord, "model">[], limit: number): string {
	const lines: string[] = [];
	for (const entry of entries) {
		const modelMessages = entry.model;
		if (!Array.isArray(modelMessages)) continue;
		for (const raw of modelMessages) {
			if (raw === null || typeof raw !== "object") continue;
			const message = raw as { role?: unknown; content?: unknown; toolName?: unknown };
			if (message.role === "system") continue;
			const text = contentText(message.content, limit).trim();
			if (text.length === 0) continue;
			if (message.role === "user") {
				lines.push(`[User]: ${text}`);
			} else if (message.role === "assistant") {
				lines.push(`[Assistant]: ${text}`);
			} else if (message.role === "toolResult") {
				const name = typeof message.toolName === "string" ? message.toolName : "tool";
				lines.push(`[Tool result (${name})]: ${shortened(text, limit)}`);
			}
		}
	}
	return lines.join("\n\n");
}

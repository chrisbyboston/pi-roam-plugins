// Pure prompt formatting, transcript serialization, assistant text extraction, and handoff naming helpers.

import type { EntryRecord } from "@earendil-works/pi-durable";

const MAX_NAME_LENGTH = 200;
/** The longest title a new chat gets from the summary: what a sidebar row shows. */
export const MAX_TITLE_LENGTH = 60;
const HANDOFF_SUFFIX = / \(handoff (\d+)\)$/;
const FORK_SUFFIX = / \((\d+)\)$/;

/** Pi Roam's structured compaction checkpoint format, adapted for handoff summaries. */
export const HANDOFF_CHECKPOINT_FORMAT = `The messages above are a conversation to summarize for a fresh session handoff. Create a structured context checkpoint summary that the next assistant will use to continue the work. If the conversation starts with an earlier summary, preserve its relevant information and fold the newer messages into it.

Do NOT call any tools. Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.

Use this EXACT format:

Title: [3 to 6 words naming what the next session is for, specific enough to find it in a list of chats, in the user's language; no quotes, no final period]

## Goal
[What is the user trying to accomplish?]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by the user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Exact file paths, commands, identifiers, error messages, and facts needed to continue]`;

/** Strip a trailing ` (handoff N)` or ` (N)` iterator suffix (only positive integers). */
export function baseNameForHandoff(name: string): string {
	const trimmed = name.trim();
	const h = HANDOFF_SUFFIX.exec(trimmed);
	if (h !== null) {
		const n = Number(h[1]);
		if (Number.isSafeInteger(n) && n >= 1) return trimmed.slice(0, h.index);
	}
	const f = FORK_SUFFIX.exec(trimmed);
	if (f !== null) {
		const n = Number(f[1]);
		if (Number.isSafeInteger(n) && n >= 1) return trimmed.slice(0, f.index);
	}
	return trimmed || "Chat";
}

/**
 * Compute the next handoff session name: `<base> (handoff 1)`, `<base> (handoff 2)`, etc.
 * Picks the smallest unused positive integer iterator among existing sibling names.
 */
export function nextHandoffName(sourceName: string, siblingNames: Iterable<string>, maxLength = MAX_NAME_LENGTH): string {
	const rawBase = baseNameForHandoff(sourceName);
	const prefix = `${rawBase} (handoff `;
	const used = new Set<number>();
	for (const sibling of siblingNames) {
		if (!sibling.startsWith(prefix) || !sibling.endsWith(")")) continue;
		const inner = sibling.slice(prefix.length, -1);
		if (!/^\d+$/.test(inner)) continue;
		const n = Number(inner);
		if (Number.isSafeInteger(n) && n >= 1) used.add(n);
	}
	let n = 1;
	while (used.has(n)) n += 1;
	const suffix = ` (handoff ${n})`;
	const base =
		rawBase.length + suffix.length > maxLength
			? rawBase.slice(0, Math.max(1, maxLength - suffix.length)).trimEnd()
			: rawBase;
	return `${base}${suffix}`;
}

const TITLE_LINE = /^[\s#*_]*title[\s*_]*:[\s*_]*(.*?)[\s*_]*$/i;

/**
 * The model's answer apart: the title it gave the new chat, cleaned to one short line (`undefined`: none), and the
 * summary without the title's line. A title counts only above the summary's first section.
 */
export function splitTitle(answer: string): { readonly title: string | undefined; readonly summary: string } {
	const lines = answer.split("\n");
	const section = lines.findIndex((line) => /^\s*##\s/.test(line));
	const head = section === -1 ? lines.length : section;
	const at = lines.findIndex((line, index) => index < head && TITLE_LINE.test(line));
	if (at === -1) return { title: undefined, summary: answer.trim() };
	const summary = [...lines.slice(0, at), ...lines.slice(at + 1)].join("\n").trim();
	return { title: cleanTitle(TITLE_LINE.exec(lines[at]!)![1]!), summary };
}

/** `raw` as a chat's name: one line, no quotes, brackets or final period around it, cut at a word. */
function cleanTitle(raw: string): string | undefined {
	const words = raw
		.replaceAll("`", "")
		.replace(/[\s\p{Cc}]+/gu, " ")
		.replace(/^[\s"'“”‘’«»[]+|[\s"'“”‘’«»\].]+$/gu, "");
	if (!/[\p{L}\p{N}]/u.test(words)) return undefined;
	const characters = [...words];
	if (characters.length <= MAX_TITLE_LENGTH) return words;
	const cut = characters.slice(0, MAX_TITLE_LENGTH).join("");
	const space = cut.lastIndexOf(" ");
	return (space > MAX_TITLE_LENGTH / 2 && characters[MAX_TITLE_LENGTH] !== " " ? cut.slice(0, space) : cut).trimEnd();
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
 * Serialize Durable transcript entries into plain text for the handoff summarizer, in at most `max` characters.
 * System messages and thinking blocks are omitted so the summarizer reads a clean transcript
 * instead of continuing the conversation or exceeding the original context size.
 *
 * A chat too long gives up tool output first, never what was said: rules and decisions are often at its start. Only
 * when the words alone are too long is their middle left out.
 */
export function serializeForHandoff(entries: readonly Pick<EntryRecord, "model">[], max = Number.POSITIVE_INFINITY): string {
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

/**
 * Build the single-shot prompt sent to the helper conversation.
 * When `instructions` is non-blank, adds an explicit keep-vs-drop focus directive.
 */
export function buildHandoffPrompt(transcriptText: string, instructions?: string): string {
	const focusText = instructions?.trim();
	const focusBlock =
		focusText === undefined || focusText.length === 0
			? ""
			: `\n\nHandoff intent: ${focusText}\nPrioritize information, file paths, decisions, constraints, and open questions that matter for this intent. Drop unrelated dead ends, superseded explorations, and verbose tool output that are not needed for it. The title names this intent.`;
	return `<conversation>\n${transcriptText}\n</conversation>\n\n${HANDOFF_CHECKPOINT_FORMAT}${focusBlock}`;
}

/** Extract visible assistant text from a committed assistant entry. */
export function extractAssistantText(entry: Pick<EntryRecord, "model"> | undefined): string {
	const message = entry?.model?.[0];
	if (message === undefined || message === null || message.role !== "assistant") return "";
	if (!Array.isArray(message.content)) return "";
	return message.content
		.flatMap((part) => (part !== null && typeof part === "object" && part.type === "text" && typeof part.text === "string" ? [part.text] : []))
		.join("")
		.trim();
}

/**
 * Pick a fast thinking level for the helper summarization conversation:
 * keep `"off"` when the session already runs with thinking disabled; otherwise cap at `"low"`
 * so handoffs don't spend `xhigh`/`high` reasoning time on pure summarization.
 */
export function summaryThinkingLevelOf(level: string | undefined): "off" | "low" {
	return level === "off" ? "off" : "low";
}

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

Title: [3 to 6 words naming what the next session is for, specific enough to find it in a list of chats, its most telling words first since a list cuts the end, in the user's language; no quotes, no final period, never the word "handoff"]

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
export function nextHandoffName(
	sourceName: string,
	siblingNames: Iterable<string>,
	maxLength = MAX_NAME_LENGTH,
): string {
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

/** What a new chat is called until its summary names it: the start of what the person asked for (`undefined`: no words). */
export function nameFromPrompt(prompt: string | undefined): string | undefined {
	const line = prompt?.split("\n").find((each) => each.trim().length > 0);
	return line === undefined ? undefined : cleanTitle(line);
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

/**
 * Build the single-shot prompt sent to the helper conversation.
 * When `instructions` is non-blank, adds an explicit keep-vs-drop focus directive.
 */
export function buildHandoffPrompt(transcriptText: string, instructions?: string): string {
	const focusText = instructions?.trim();
	const focusBlock =
		focusText === undefined || focusText.length === 0
			? ""
			: `\n\nHandoff intent: ${focusText}\nPrioritize information, file paths, decisions, constraints, and open questions that matter for this intent. Drop unrelated dead ends, superseded explorations, and verbose tool output that are not needed for it. The title names this intent alone: leave out the project and the conversation it comes from, which the list shows beside it.`;
	return `<conversation>\n${transcriptText}\n</conversation>\n\n${HANDOFF_CHECKPOINT_FORMAT}${focusBlock}`;
}

/** Extract visible assistant text from a committed assistant entry. */
export function extractAssistantText(entry: Pick<EntryRecord, "model"> | undefined): string {
	const message = entry?.model?.[0];
	if (message === undefined || message === null || message.role !== "assistant") return "";
	if (!Array.isArray(message.content)) return "";
	return message.content
		.flatMap((part) =>
			part !== null && typeof part === "object" && part.type === "text" && typeof part.text === "string"
				? [part.text]
				: [],
		)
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

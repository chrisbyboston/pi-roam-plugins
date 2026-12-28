// Generates an immediate, clean short lesson title from the user's first prompt.
// The tutor agent then refines it once on turn 1 via `pi__things__workspace__rename` with a
// crisp 2–5 word topic title.

import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";

const MAX_WORDS = 6;
const MAX_CHARS = 42;

const LEAD_IN =
	/^(?:(?:hey|hi|ok|okay|please|so)\s+,?\s*)*(?:can you\s+|could you\s+|would you\s+)?(?:i(?:'d| would)?\s+(?:like|want)\s+to\s+learn(?:\s+(?:about|how|why|the))?\s+|help me\s+(?:understand|learn)(?:\s+(?:about|how|why|the))?\s+|teach me(?:\s+(?:about|how|why|the))?\s+|explain(?:\s+(?:to me|about|how|why|what))?\s+|walk me through\s+|show me(?:\s+(?:how|why))?\s+|what(?:'s| is| are)\s+|how(?:\s+(?:does|do|did|is|are|to))?\s+|why(?:\s+(?:does|do|did|is|are))?\s+)+/i;

const ARTICLES = /^(?:a|an|the)\s+/i;
const TRAILING_FILLER = /\s+(?:works|work|working|in detail|please|for me)[.?!]*$/i;
const TRAILING_STOP = /\s+(?:a|an|the|of|in|on|at|to|for|and|or|with|about|from|into|by)$/i;

function textOf(parts: readonly SendPart[]): string {
	return parts
		.map((part) => (typeof part === "string" ? part : part.label))
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();
}

export function shortTitleFromText(raw: string, fallback: string): string {
	let text = raw.replace(/\s+/g, " ").trim();
	if (!text) return fallback;

	text = text.replace(LEAD_IN, "").trim();
	text = text.replace(ARTICLES, "").trim();
	text = text.replace(TRAILING_FILLER, "").trim();
	text = text.replace(/[.?!,:;]+$/g, "").trim();
	if (!text) text = raw.replace(/[.?!]+$/g, "").trim();
	if (!text) return fallback;

	const words = text.split(" ");
	const kept: string[] = [];
	let length = 0;
	for (const word of words) {
		if (kept.length >= MAX_WORDS) break;
		const next = kept.length === 0 ? word.length : length + 1 + word.length;
		if (kept.length > 0 && next > MAX_CHARS) break;
		kept.push(word);
		length = next;
	}

	let title = kept
		.join(" ")
		.replace(/[,:;—-]+$/g, "")
		.trim();
	while (TRAILING_STOP.test(title) && title.includes(" ")) {
		title = title.replace(TRAILING_STOP, "").trim();
	}
	if (title.length > MAX_CHARS) {
		title = title.slice(0, MAX_CHARS).trim();
	}
	if (!title) return fallback;
	return title[0]!.toUpperCase() + title.slice(1);
}

export function shortTitleFromParts(parts: readonly SendPart[], fallback: string): string {
	return shortTitleFromText(textOf(parts), fallback);
}

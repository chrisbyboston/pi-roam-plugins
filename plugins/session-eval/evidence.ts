// A result as JSON, and the pages the model reads it in. What is left out says so in its place: an image's or a
// buffer's bytes, and a provider's opaque data for resuming a response (signatures, encrypted reasoning).
import { invalid } from "@earendil-works/pi-roam/v1";
import { PAGE } from "./inspect-contract.ts";

/** The content blocks that carry a provider's opaque data. */
const BLOCKS = new Set(["text", "thinking", "reasoning", "redacted_thinking", "toolCall"]);
const OPAQUE = /^(signature|(thinking|text|thought)_?signature|encrypted_?content|redacted_?(data|content))$/i;

export function toJson(value: unknown): string {
	return (
		JSON.stringify(value, (_key, item) => {
			if (typeof item === "bigint") return String(item);
			if (item instanceof Uint8Array) return { bytes: item.byteLength };
			if (item?.type === "image" && typeof item.data === "string")
				return { ...item, data: `[image: ${Math.floor((item.data.length * 3) / 4)} bytes]` };
			if (typeof item?.type === "string" && BLOCKS.has(item.type))
				return Object.fromEntries(
					Object.entries(item).map(([key, held]) => [
						key,
						typeof held === "string" &&
						(OPAQUE.test(key) || (item.type === "redacted_thinking" && key === "data"))
							? `[provider data: ${held.length} characters]`
							: held,
					]),
				);
			return item;
		}) ?? "null"
	);
}

/** `json` from `offset`: itself when it fits a page, else one as `{ fragment, nextOffset, total }`. */
function pageOf(json: string, offset: number): string {
	if (json.length <= PAGE && offset === 0) return json;
	// Every page is valid JSON. Allow for quotes and backslashes when encoding the fragment, and don't split a
	// surrogate pair across two results.
	let end = Math.min(offset + PAGE, json.length);
	for (;;) {
		if (end < json.length && /[\uD800-\uDBFF]/.test(json.charAt(end - 1))) end--;
		const page = JSON.stringify({
			fragment: json.slice(offset, end),
			nextOffset: end < json.length ? end : null,
			total: json.length,
		});
		if (page.length <= PAGE) return page;
		end -= Math.min(page.length - PAGE, Math.ceil((end - offset) / 2));
	}
}

/** How many results are kept for the pages after the first: a model reads a few at a time. */
const KEPT = 8;

/**
 * A result for who asked: a script takes it as one value, a model a page of it. All pages of a result are of one
 * reading (`read`), as a running session changes between two; once it is gone, the model starts over.
 */
export function pager() {
	const kept = new Map<string, string>();
	return async (query: object, offset: number, caller: "model" | "tools", read: () => Promise<string>) => {
		if (caller === "tools") return { text: "", value: JSON.parse(await read()) };
		const key = JSON.stringify(query);
		const earlier = offset > 0 ? kept.get(key) : undefined;
		if (offset > 0 && earlier === undefined)
			throw invalid("args", "That result is no longer kept. Read it again from the start, without offset.");
		const json = earlier ?? (await read());
		kept.delete(key);
		kept.set(key, json);
		if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
		const text = pageOf(json, offset);
		return { text, value: JSON.parse(text) };
	};
}

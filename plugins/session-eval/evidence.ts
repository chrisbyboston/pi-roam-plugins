// All inspector reads have the same output budget. Never include image bytes, provider state used to resume a
// response, or private reasoning. This is a diagnostic view, not an export of the session database.
import { PAGE } from "./inspect-contract.ts";

export function evidence(value: unknown, offset = 0): string {
	const json =
		JSON.stringify(value, (key, item) => {
			if (typeof item === "bigint") return String(item);
			if (key === "thinking" && typeof item === "string" && /^(off|minimal|low|medium|high|xhigh|max)$/.test(item))
				return item;
			if (item instanceof Uint8Array) return { bytes: item.byteLength };
			if (
				/^(thinking|thinkingSignature|textSignature|signature|encrypted_content|encryptedContent|reasoning_content|apiKey|authorization|password|accessToken|refreshToken|headers)$/i.test(
					key,
				)
			)
				return undefined;
			if (item?.type === "image") return { image: item.mimeType ?? true };
			if (item?.type === "thinking" || item?.type === "reasoning" || item?.type === "redacted_thinking")
				return { omitted: item.type };
			if (item?.type === "toolCall") return { ...item, thoughtSignature: undefined };
			return item;
		}) ?? "null";
	if (json.length <= PAGE && offset === 0) return json;
	// Every page is valid JSON for scripts too. Allow for quotes and backslashes when encoding the
	// fragment, and don't split a surrogate pair across two results.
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

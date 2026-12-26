// Pure helpers for extracting concise, high-signal technical context terms
// to feed into Qwen3-ASR's structured "Technical terms: ..." prompt.

const STOP_WORDS = new Set([
	"the",
	"and",
	"for",
	"with",
	"from",
	"that",
	"this",
	"into",
	"over",
	"under",
	"new",
	"chat",
	"session",
	"main",
	"work",
	"task",
	"fix",
	"add",
	"update",
	"check",
	"test",
	"help",
	"need",
	"want",
	"make",
	"using",
	"used",
	"about",
	"global",
	"home",
	"default",
	"general",
	"handoff",
]);

/** Maximum session-derived terms sent ahead of the M4 Max base dictionary. */
export const MAX_CONTEXT_TERMS = 24;

/** Split workspace/project/folder names into clean candidate vocabulary terms. */
export function extractTermsFromNames(names: readonly (string | undefined | null)[]): string[] {
	const out: string[] = [];
	const seen = new Set<string>();

	const push = (raw: string) => {
		const cleaned = raw.replace(/[\r\n\t]+/g, " ").trim();
		if (cleaned.length < 2 || cleaned.length > 48) return;
		const key = cleaned.toLowerCase();
		if (STOP_WORDS.has(key) || seen.has(key)) return;
		if (/^\d+$/.test(cleaned)) return;
		seen.add(key);
		out.push(cleaned);
	};

	for (const name of names) {
		if (!name) continue;
		const trimmed = name.trim();
		if (!trimmed) continue;
		// Keep compound hyphen/camel/Pascal names intact (e.g., "pi-mono", "Pi Roam", "FastConformer")
		// when they are concise (1–3 words, <= 36 chars).
		const words = trimmed.split(/\s+/).filter(Boolean);
		if (words.length <= 3 && trimmed.length <= 36 && /[a-zA-Z]/.test(trimmed)) {
			// Skip handoff/fork suffixes like "(1)" or "(handoff 2)"
			const stripped = trimmed.replace(/\s*\((?:handoff\s+)?\d+\)\s*$/i, "").trim();
			if (stripped) push(stripped);
		}
		// Also extract individual distinctive tokens (camelCase, hyphenated, acronyms, repo names).
		for (const token of trimmed.split(/[\s/\\:,;()[\]{}]+/)) {
			if (!token || token.length < 2) continue;
			if (STOP_WORDS.has(token.toLowerCase())) continue;
			if (
				token.includes("-") ||
				token.includes("_") ||
				/[a-z][A-Z]/.test(token) ||
				/^[A-Z]{2,}$/.test(token) ||
				/^[A-Z][a-z]+[A-Z]/.test(token) ||
				token.length >= 5
			) {
				push(token);
			}
		}
		if (out.length >= MAX_CONTEXT_TERMS) break;
	}
	return out.slice(0, MAX_CONTEXT_TERMS);
}

/** Merge client-provided terms, session-derived terms, and config terms with deduplication. */
export function mergeContextTerms(
	groups: readonly (readonly string[])[],
	limit = MAX_CONTEXT_TERMS,
): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const group of groups) {
		for (const raw of group) {
			const cleaned = raw.replace(/[\r\n\t]+/g, " ").trim();
			if (!cleaned || cleaned.length > 64) continue;
			const key = cleaned.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(cleaned);
			if (out.length >= limit) return out;
		}
	}
	return out;
}

/** Parse a comma-separated or JSON-array `terms` query param safely. */
export function parseTermsParam(raw: string | null): string[] {
	if (!raw) return [];
	const trimmed = raw.trim();
	if (!trimmed) return [];
	if (trimmed.startsWith("[")) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (Array.isArray(parsed)) {
				return parsed.filter((v): v is string => typeof v === "string");
			}
		} catch {
			return [];
		}
	}
	return trimmed
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

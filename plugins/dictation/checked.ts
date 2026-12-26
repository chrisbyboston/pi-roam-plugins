// What a person types into the service's settings, or version 0.1 read from its file, checked and in one spelling.

/** The most words and names a Pi may tell the service to expect, and the longest. */
export const MAX_WORDS = 50;
export const MAX_WORD = 64;

/** The service's address without a trailing slash; `undefined` for anything else than a plain web address. */
export function addressOf(typed: string): string | undefined {
	const url = URL.parse(typed.trim());
	if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined;
	if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return undefined;
	return url.href.replace(/\/+$/, "");
}

/** A language's code (`en`, `pt-BR`); `undefined` for what can't be one. */
export function languageOf(typed: string): string | undefined {
	try {
		return Intl.getCanonicalLocales(typed.trim())[0];
	} catch {
		return undefined;
	}
}

/** The words typed in `text`, each once whatever its case; `undefined` for too many or too long ones. */
export function wordsOf(text: string): string[] | undefined {
	const words = new Map<string, string>();
	for (const each of text.split(/[,\n]/)) {
		const word = each.replace(/\s+/g, " ").trim();
		if (word !== "" && !words.has(word.toLowerCase())) words.set(word.toLowerCase(), word);
	}
	const found = [...words.values()];
	return found.length > MAX_WORDS || found.some((word) => word.length > MAX_WORD) ? undefined : found;
}

/** The settings in 0.1's `stt.json`; `undefined` for a file that set up no service. */
export function earlierSettings(file: string) {
	let read: Record<string, unknown>;
	try {
		read = Object(JSON.parse(file));
	} catch {
		return undefined;
	}
	const text = (name: string) => (typeof read[name] === "string" ? read[name].trim() : "");
	const address = addressOf(text("url"));
	const token = text("token");
	if (address === undefined || token === "") return undefined;
	const terms = Array.isArray(read.terms) ? read.terms.filter((term) => typeof term === "string") : [];
	return { address, token, language: languageOf(text("language")) ?? "en", words: wordsOf(terms.join("\n")) ?? [] };
}

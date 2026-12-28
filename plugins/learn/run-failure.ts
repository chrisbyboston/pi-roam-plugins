// Why a lesson's run failed, in words a learner can act on. A provider's error arrives as text, often JSON in JSON
// (`{"error":{"message":"{\\n \\"error\\": …`): the innermost message is found, the reason told from it.

/** What went wrong, as far as the person can do something about it. */
export type FailureKind = "spending" | "busy" | "signIn" | "noModel" | "provider" | "other";

export type RunFailure = { readonly kind: FailureKind; readonly detail: string | undefined };

/** `pi.live`'s failure of the newest run, as far as it is read. */
type LiveFailure = { readonly reason: string; readonly detail?: string };

/**
 * What a conversation's view says of its newest run: `undefined` for a view of a shape not known here (the transcript's
 * own rows then stay), `null` for no failure (also while a run goes on, and for one the person stopped).
 */
export function failureOf(view: unknown): RunFailure | null | undefined {
	const live = field(field(view, "docs"), "pi.live");
	if (typeof live !== "object" || live === null) return undefined;
	const failure = field(live, "runFailure") as LiveFailure | undefined;
	if (failure === undefined || field(live, "run") !== undefined) return null;
	if (typeof failure.reason !== "string") return undefined;
	if (failure.reason === "aborted" || failure.reason === "reset") return null;
	const detail = typeof failure.detail === "string" ? innermost(failure.detail) : undefined;
	return { kind: failure.reason === "no_model" ? "noModel" : kindOf(failure.detail ?? ""), detail };
}

/** What `text` (a provider's raw error) is about. The order matters: a spending cap also answers 429. */
export function kindOf(text: string): FailureKind {
	if (
		/spend(ing)?[ _-]?(cap|limit)|billing|insufficient[ _](quota|funds|credit)|credit balance|exceeded your current quota/i.test(
			text,
		)
	)
		return "spending";
	if (/\b429\b|rate[ _-]?limit|too many requests|overloaded|\b529\b|usage limit/i.test(text)) return "busy";
	if (/\b401\b|\b403\b|unauthori[sz]ed|invalid.{0,12}(api.?key|token)|authentication|expired.{0,12}token/i.test(text))
		return "signIn";
	if (/\b50[0234]\b|internal server error|bad gateway|unavailable|timed? ?out|econn|fetch failed|network/i.test(text))
		return "provider";
	return "other";
}

/** The innermost message of an error that is JSON (in JSON), else the text itself; at most 300 characters. */
export function innermost(text: string): string {
	let shown = text.trim();
	for (let depth = 0; depth < 5; depth++) {
		const start = shown.indexOf("{");
		if (start < 0) break;
		let value: unknown;
		try {
			value = JSON.parse(shown.slice(start));
		} catch {
			break;
		}
		const error = field(value, "error");
		const message = field(error, "message") ?? field(value, "message") ?? error;
		if (typeof message !== "string" || message.trim() === "") break;
		shown = message.trim();
	}
	return shown.length > 300 ? `${shown.slice(0, 299)}…` : shown;
}

function field(value: unknown, key: string): unknown {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

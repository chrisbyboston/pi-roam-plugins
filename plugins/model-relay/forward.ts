// A relayed request, less the sending: the stand-in key callers hold, where a request may go, and what of it changes on
// the way. Pure, so its rules are tested alone.

/** The ChatGPT account a stand-in token names. */
const STAND_IN_ACCOUNT = "relayed-account";

/** Where a ChatGPT token names its account (OpenAI's claim). */
const OPENAI_CLAIM = "https://api.openai.com/auth";

/**
 * The key a caller gives the provider's own request code in place of the login's. It is no secret and opens nothing.
 * Its shape is the login's, since that code reads it: Anthropic's speaks its subscription dialect to an `sk-ant-oat` key,
 * and Codex takes its account from the token.
 */
export function standInKey(provider: string, method: "api_key" | "oauth"): string {
	if (provider === "openai-codex") {
		const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
		return `${part({ alg: "none" })}.${part({ [OPENAI_CLAIM]: { chatgpt_account_id: STAND_IN_ACCOUNT } })}.relayed`;
	}
	return provider === "anthropic" && method === "oauth" ? "sk-ant-oat-relayed" : "relayed-key";
}

/** `path` below `base`, or `undefined` when it leads anywhere else: a login's key goes to its own provider only. */
export function targetOf(base: string, path: string): URL | undefined {
	const root = new URL(base.endsWith("/") ? base : `${base}/`);
	const local = /^127\.0\.0\.1$|^localhost$/.test(root.hostname);
	if (root.protocol !== "https:" && !local) return undefined;
	let target: URL;
	try {
		target = new URL(`.${path}`, root);
	} catch {
		return undefined;
	}
	return target.origin === root.origin && target.pathname.startsWith(root.pathname) ? target : undefined;
}

/** Headers of the caller's connection, not of the request; `fetch` writes its own. */
const CONNECTION = new Set(["host", "connection", "content-length", "transfer-encoding", "accept-encoding", "cookie"]);

/** The request's headers with the login's `key` where the caller put the stand-in. */
export function headersWith(
	sent: Readonly<Record<string, string>>,
	standIn: string,
	key: string,
): Record<string, string> {
	const account = accountOf(key);
	return Object.fromEntries(
		Object.entries(sent).flatMap(([name, value]) => {
			if (CONNECTION.has(name.toLowerCase())) return [];
			if (value === STAND_IN_ACCOUNT) return account === undefined ? [] : [[name, account]];
			return [[name, value.replaceAll(standIn, key)]];
		}),
	);
}

/** The headers of an answer worth passing on: `fetch` decoded its body, and a cookie is the login's. */
export function answerHeaders(headers: Headers): Record<string, string> {
	const kept = ["content-type", "retry-after", "retry-after-ms", "request-id", "x-request-id"];
	return Object.fromEntries(
		kept.flatMap((name) => {
			const value = headers.get(name);
			return value === null ? [] : [[name, value]];
		}),
	);
}

/** The ChatGPT account `token` names, if it is such a token. */
function accountOf(token: string): string | undefined {
	try {
		const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as {
			readonly [OPENAI_CLAIM]?: { readonly chatgpt_account_id?: string };
		};
		return claims[OPENAI_CLAIM]?.chatgpt_account_id;
	} catch {
		return undefined;
	}
}

// The requests to X's API: signing in (OAuth 2.0 with PKCE), and reading the signed-in person's bookmarks. Every failure
// is an `XFailure` saying what a person can do about it.

import { createHash, randomBytes } from "node:crypto";
import type { Problem } from "./contract.ts";
import { apiOrigin, pagesOrigin } from "./x-hosts.ts";
import { articleTextOf, type Page, pageOf, withArticleText } from "./x-post.ts";

export class XFailure extends Error {
	readonly problem: Problem;
	constructor(problem: Problem) {
		super(`X: ${problem.kind}${problem.detail === undefined ? "" : `: ${problem.detail}`}`);
		this.problem = problem;
	}
}

/** The app at X, as its owner named it. */
export type XApp = { readonly clientId: string; readonly secret: string };

/** What X gave at a sign-in: a token for some hours, and one to get the next with, good once. */
export type Grant = { readonly access: string; readonly refresh: string; readonly until: number };

/** Reading only: the person's bookmarks (which takes posts and accounts), and staying signed in. */
const SCOPES = "tweet.read users.read bookmark.read offline.access";

const TIMEOUT_MS = 20_000;

/** Max single-post article body fallbacks per page so a burst of Articles cannot stall a sync. */
const MAX_ARTICLE_HYDRATIONS = 5;

/** One sign-in's address at X, and what the exchange of its answer needs. */
export function newSignIn({ clientId }: XApp, redirect: string) {
	const [state, verifier] = [randomBytes(24).toString("base64url"), randomBytes(48).toString("base64url")];
	const url = new URL("/i/oauth2/authorize", pagesOrigin());
	url.search = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: redirect,
		scope: SCOPES,
		state,
		code_challenge: createHash("sha256").update(verifier).digest("base64url"),
		code_challenge_method: "S256",
	}).toString();
	return { url: url.href, state, verifier };
}

export const exchange = (app: XApp, code: string, verifier: string, redirect: string): Promise<Grant> =>
	grant(app, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect });

export const refreshed = (app: XApp, refresh: string): Promise<Grant> =>
	grant(app, { grant_type: "refresh_token", refresh_token: refresh });

async function grant({ clientId, secret }: XApp, fields: Record<string, string>): Promise<Grant> {
	// RFC 6749 §2.3 & X OAuth 2.0 docs: confidential clients authenticate via Basic header (without client_id in body);
	// public clients pass client_id in the form body without an Authorization header.
	const confidential = secret !== "";
	const { status, body, headers } = await ask("/2/oauth2/token", {
		method: "POST",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
			...(confidential
				? {
						Authorization: `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(secret)}`).toString("base64")}`,
					}
				: {}),
		},
		body: new URLSearchParams(confidential ? fields : { ...fields, client_id: clientId }).toString(),
	});
	const { access_token: access, refresh_token: refresh, expires_in: seconds } = body;
	if (status === 200 && typeof access === "string" && typeof refresh === "string")
		return { access, refresh, until: Date.now() + (typeof seconds === "number" ? seconds : 7200) * 1000 };
	// A refused token is over for good; anything else (X down, too many requests) leaves the sign-in as it is.
	if (status === 400 || status === 401) throw new XFailure({ kind: "signIn", ...detailOf(body, headers) });
	throw failureOf(status, body, headers);
}

/** Who signed in. */
export async function whoAmI(access: string): Promise<{ readonly id: string; readonly username: string }> {
	const { data } = await get("/2/users/me", access);
	const { id, username } = (data ?? {}) as { id?: unknown; username?: unknown };
	if (typeof id !== "string" || typeof username !== "string") throw new XFailure({ kind: "other" });
	return { id, username };
}

/**
 * Cheap head probe: reads only the newest bookmark's ID with `max_results=1` and zero expansions (1 Owned Read resource),
 * so automatic refreshes do not re-bill 20 posts plus expanded authors/media when nothing new was bookmarked.
 */
export async function headBookmarkId(access: string, id: string): Promise<string | undefined> {
	const { data } = await get(`/2/users/${encodeURIComponent(id)}/bookmarks?max_results=1`, access);
	if (!Array.isArray(data) || data.length === 0) return undefined;
	const first = data[0] as { id?: unknown } | null;
	return typeof first?.id === "string" && first.id !== "" ? first.id : undefined;
}

/**
 * The fields asked for. X's live API and its OpenAPI schema disagree on parameter names (`tweet.fields` vs `post.fields`)
 * and on nested expansions (`referenced_tweets.id.attachments.media_keys`, `article.cover_media`), so a 400 rejecting a
 * field/expansion falls through to the next compatible set.
 */
const FIELDS = [
	{
		"tweet.fields":
			"article,attachments,author_id,conversation_id,created_at,entities,in_reply_to_user_id,lang,note_tweet,public_metrics,referenced_tweets",
		expansions:
			"article.cover_media,attachments.media_keys,attachments.poll_ids,author_id,in_reply_to_user_id,referenced_tweets.id,referenced_tweets.id.author_id,referenced_tweets.id.attachments.media_keys",
	},
	{
		"tweet.fields":
			"article,attachments,author_id,conversation_id,created_at,entities,in_reply_to_user_id,lang,note_tweet,public_metrics,referenced_tweets",
		expansions:
			"attachments.media_keys,attachments.poll_ids,author_id,in_reply_to_user_id,referenced_tweets.id,referenced_tweets.id.author_id",
	},
	{
		"post.fields":
			"article,article_title,attachments,conversation_id,created_at,entities,lang,note_post,public_metrics,text",
		expansions:
			"article.cover_media,attachments.media_keys,attachments.poll_ids,author_id,in_reply_to_user_id,referenced_posts",
	},
] as const;

const SHARED_FIELDS = {
	"user.fields": "name,profile_image_url,username,verified,verified_type",
	"media.fields": "alt_text,duration_ms,height,preview_image_url,type,url,variants,width",
	"poll.fields": "options,voting_status",
};

let understood = 0;

/** Resets the cached field-variant probe (for tests). */
export function resetFieldProbe(): void {
	understood = 0;
}

/** At most `count` (100 at most) of person `id`'s bookmarks, the newest first, or those after page mark `from`. */
export async function bookmarks(
	access: string,
	id: string,
	{ count, from }: { readonly count: number; readonly from: string | undefined },
): Promise<Page> {
	const read = (fields: object) =>
		get(
			`/2/users/${encodeURIComponent(id)}/bookmarks?${new URLSearchParams({
				max_results: String(count),
				...SHARED_FIELDS,
				...fields,
				...(from === undefined ? {} : { pagination_token: from }),
			})}`,
			access,
		);
	const order = [understood, ...FIELDS.map((_, at) => at).filter((at) => at !== understood)];
	let lastError: unknown;
	let page: Page | undefined;
	for (const at of order) {
		try {
			page = pageOf(await read(FIELDS[at]!));
			understood = at;
			break;
		} catch (error) {
			if (!(error instanceof RefusedRequest) || !/fields|expansions/.test(error.message)) throw error;
			lastError = error;
		}
	}
	if (page === undefined) throw lastError;
	return hydrateArticles(access, page);
}

/**
 * When X drops `article.plain_text` because `note_tweet` and `article` were requested together, fetch the body alone
 * (`tweet.fields=article`, without `note_tweet`) for those specific Article posts. Best-effort: failures leave the
 * title/preview intact rather than failing the page.
 */
async function hydrateArticles(access: string, page: Page): Promise<Page> {
	if (page.incompleteArticles.length === 0) return page;
	const bodies = new Map<string, string>();
	const param = understood === 2 ? "post.fields" : "tweet.fields";
	for (const postId of page.incompleteArticles.slice(0, MAX_ARTICLE_HYDRATIONS)) {
		try {
			const answer = await get(`/2/tweets/${encodeURIComponent(postId)}?${param}=article`, access);
			const body = articleTextOf(answer);
			if (body !== undefined) bodies.set(postId, body);
		} catch (error) {
			// Stop hydrating on auth, credit, or rate-limit errors, but still return the page we already paid for.
			if (
				error instanceof XFailure &&
				(error.problem.kind === "signIn" || error.problem.kind === "credits" || error.problem.kind === "busy")
			)
				break;
		}
	}
	if (bodies.size === 0) return page;
	return {
		...page,
		posts: page.posts.map((post) => {
			const body = bodies.get(post.id);
			return body === undefined ? post : withArticleText(post, body);
		}),
	};
}

/** X refused the request itself as malformed: its names, or a page mark it no longer takes. */
export class RefusedRequest extends XFailure {}

type Body = Readonly<Record<string, unknown>>;

async function get(path: string, access: string): Promise<Body> {
	const { status, body, headers } = await ask(path, { headers: { Authorization: `Bearer ${access}` } });
	if (status === 200) return body;
	throw failureOf(status, body, headers);
}

async function ask(
	path: string,
	init: RequestInit,
): Promise<{ readonly status: number; readonly body: Body; readonly headers: Headers }> {
	try {
		const response = await fetch(`${apiOrigin()}${path}`, {
			...init,
			redirect: "error",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		const body: unknown = await response.json().catch(() => ({}));
		return {
			status: response.status,
			body: (typeof body === "object" && body !== null ? body : {}) as Body,
			headers: response.headers,
		};
	} catch {
		throw new XFailure({ kind: "unreachable" });
	}
}

function failureOf(status: number, body: Body, headers: Headers): XFailure {
	const detail = detailOf(body, headers);
	const type = JSON.stringify([body.type, body.title, body.reason]);
	if (status === 402 || /credits|spend-cap|usage-capped/i.test(type))
		return new XFailure({ kind: "credits", ...detail });
	if (status === 401) return new XFailure({ kind: "signIn", ...detail });
	if (status === 429) return new XFailure({ kind: "busy", ...detail });
	if (status >= 500) return new XFailure({ kind: "unreachable", ...detail });
	return status === 400
		? new RefusedRequest({ kind: "other", ...detail })
		: new XFailure({ kind: "other", ...detail });
}

/** X's own words for a failure, cut to a line. */
function detailOf(body: Body, headers: Headers): { readonly detail?: string } {
	const errors = Array.isArray(body.errors) ? (body.errors as readonly Body[]) : [];
	const retryAfter = headers.get("retry-after");
	const wait = retryAfter !== null && /^\d+$/.test(retryAfter) ? `Retry in ${retryAfter}s` : undefined;
	const words = [
		...errors.map((error) => error?.message ?? error?.detail),
		body.error_description,
		body.detail,
		body.error,
		body.title,
		wait,
	];
	const said = words.find((word) => typeof word === "string" && word !== "") as string | undefined;
	return said === undefined ? {} : { detail: said.slice(0, 300) };
}

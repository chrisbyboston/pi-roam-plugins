// A stand-in for all of X: its sign-in page and token endpoint, a person's bookmarks, single-post article lookup, and
// its media. Its bookmarks are `x.saved`, the newest first; tokens and page marks behave as X's do.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateSync } from "node:zlib";

type Json = Record<string, unknown>;

export const CLIENT = { clientId: "a-client-of-this-test", secret: "a-secret-of-this-test" };
export const PUBLIC_CLIENT = { clientId: "a-public-client-of-this-test", secret: "" };
export const ME = { id: "77", username: "testreader", name: "Reader" };

export type Saved = {
	readonly tweet: Json;
	readonly includes?: Record<string, Json[]>;
	/** Full article plain_text returned only when `article` is requested without `note_tweet`. */
	readonly articleBody?: string;
};

/** A post as X gives it, `more` its other fields. */
export function saved(
	id: string,
	text: string,
	more: Json = {},
	includes: Record<string, Json[]> = {},
	articleBody?: string,
): Saved {
	return {
		tweet: {
			id,
			text,
			author_id: "12",
			created_at: "2026-12-20T14:03:00.000Z",
			public_metrics: {
				reply_count: 12,
				retweet_count: 340,
				quote_count: 5,
				like_count: 1234,
				impression_count: 456_789,
				bookmark_count: 900,
			},
			...more,
		},
		includes,
		...(articleBody === undefined ? {} : { articleBody }),
	};
}

export const AUTHOR = {
	id: "12",
	name: "Ada Quill",
	username: "adaquill",
	verified: true,
	verified_type: "blue",
	profile_image_url: "https://pbs.twimg.com/profile_images/1/ada_normal.jpg",
};
export const OTHER = {
	id: "13",
	name: "Finn & Co",
	username: "finnco",
	profile_image_url: "https://pbs.twimg.com/profile_images/2/finn_normal.jpg",
};

export const photo = (key: string, more: Json = {}) => ({
	media_key: key,
	type: "photo",
	url: `https://pbs.twimg.com/media/${key}.png`,
	width: 1200,
	height: 800,
	...more,
});

export async function standInX() {
	const x = {
		saved: [] as Saved[],
		/** Ids X says it can't show now. */
		unavailable: [] as string[],
		/** What the API was asked for, each a method and an address. */
		asked: [] as string[],
		/** What media was fetched. */
		media: [] as string[],
		/** Answers every API request but tokens with this, while set. */
		failing: undefined as { status: number; body: Json; headers?: Record<string, string> } | undefined,
		/** Which of X's two sets of field names it takes. */
		names: "tweet" as "tweet" | "post",
		/** Rejects nested `referenced_tweets.id.attachments.media_keys` expansion (tests tier-1 fallback). */
		rejectNestedMediaExpansion: false,
		/** Simulates X's Dec 2026 short-page bug: omits `meta.next_token` even when older bookmarks exist. */
		dropNextToken: false,
		/** Simulates `note_tweet` + `article` dropping `article.plain_text` in list calls. */
		dropArticleBodyWithNoteTweet: false,
		/** Expected client mode on `/2/oauth2/token`. */
		clientMode: "confidential" as "confidential" | "public",
		/** Specific expired page marks rejected once or while present. */
		forgotten: new Set<string>(),
		/** Rejects every `pagination_token` unconditionally (tests bounded termination). */
		rejectAllCursors: false,
		/** Refuses the next sign-ins' renewal. */
		revoked: false,
		access: "",
		refresh: "",
		challenge: "",
		renewals: 0,
		/** What the sign-in page answers the browser with. */
		allows: true,
	};
	let issued = 0;
	let cursorGen = 0;
	const grant = () => {
		issued += 1;
		x.access = `access-${issued}`;
		x.refresh = `refresh-${issued}`;
		return { access_token: x.access, refresh_token: x.refresh, expires_in: 7200, token_type: "bearer" };
	};
	const service = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://x");
		const say = (status: number, body: Json, headers: Record<string, string> = {}) =>
			response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
		if (url.pathname === "/i/oauth2/authorize") {
			x.challenge = url.searchParams.get("code_challenge") ?? "";
			const back = new URL(url.searchParams.get("redirect_uri") ?? "");
			back.searchParams.set("state", url.searchParams.get("state") ?? "");
			if (x.allows) back.searchParams.set("code", "the-code");
			else back.searchParams.set("error", "access_denied");
			return response.writeHead(302, { location: back.href }).end();
		}
		if (/^\/(?:media|profile_images|ext_tw_video|tweet_video|card_img|news_img)\//.test(url.pathname)) {
			x.media.push(url.pathname + url.search);
			return media(url.pathname, request.headers.range, response);
		}
		x.asked.push(`${request.method} ${url.pathname}${url.search}`);
		if (url.pathname === "/2/oauth2/token") {
			const parts: Buffer[] = [];
			for await (const part of request) parts.push(part);
			const form = new URLSearchParams(Buffer.concat(parts).toString());
			if (x.clientMode === "confidential") {
				const basic = `Basic ${Buffer.from(`${CLIENT.clientId}:${CLIENT.secret}`).toString("base64")}`;
				if (request.headers.authorization !== basic) return say(401, { error: "unauthorized_client" });
				// Verify RFC 6749 §2.3 compliance: confidential client should not duplicate client_id in form body.
				if (form.has("client_id"))
					return say(400, { error: "invalid_request", error_description: "duplicate client auth" });
			} else {
				if (request.headers.authorization !== undefined) return say(401, { error: "unauthorized_client" });
				if (form.get("client_id") !== PUBLIC_CLIENT.clientId) return say(401, { error: "unauthorized_client" });
			}
			if (form.get("grant_type") === "authorization_code") {
				const proof = createHash("sha256")
					.update(form.get("code_verifier") ?? "")
					.digest("base64url");
				return form.get("code") === "the-code" && proof === x.challenge
					? say(200, grant())
					: say(400, { error: "invalid_request" });
			}
			x.renewals += 1;
			// Good once, as X's are.
			if (x.revoked || form.get("refresh_token") !== x.refresh)
				return say(400, { error: "invalid_request", error_description: "Value passed for the token was invalid." });
			return say(200, grant());
		}
		if (x.failing !== undefined) return say(x.failing.status, x.failing.body, x.failing.headers);
		if (request.headers.authorization !== `Bearer ${x.access}`)
			return say(401, { title: "Unauthorized", status: 401 });
		if (url.pathname === "/2/users/me") return say(200, { data: ME });
		const single = /^\/2\/tweets\/(\d+)$/.exec(url.pathname);
		if (single !== null) {
			const found = x.saved.find((one) => String(one.tweet.id) === single[1]);
			if (found === undefined) return say(404, { title: "Not Found Error" });
			const fields = url.searchParams.get("tweet.fields") ?? url.searchParams.get("post.fields") ?? "";
			const hasNote = fields.includes("note_tweet") || fields.includes("note_post");
			const article = (found.tweet.article ?? {}) as Json;
			const data =
				found.articleBody !== undefined && fields.includes("article") && !hasNote
					? { ...found.tweet, article: { ...article, plain_text: found.articleBody } }
					: found.tweet;
			return say(200, { data });
		}
		if (url.pathname === `/2/users/${ME.id}/bookmarks`) {
			const wrong = x.names === "tweet" ? "post.fields" : "tweet.fields";
			if (url.searchParams.has(wrong))
				return say(400, {
					errors: [{ message: `The query parameter [${wrong}] is not one of [expansions, …]` }],
					title: "Invalid Request",
				});
			const expansions = url.searchParams.get("expansions") ?? "";
			if (x.rejectNestedMediaExpansion && expansions.includes("referenced_tweets.id.attachments.media_keys"))
				return say(400, {
					errors: [
						{
							message:
								"The `expansions` query parameter value [referenced_tweets.id.attachments.media_keys] is not valid",
						},
					],
					title: "Invalid Request",
				});
			const mark = url.searchParams.get("pagination_token");
			if (mark !== null && (x.rejectAllCursors || x.forgotten.has(mark)))
				return say(400, { errors: [{ message: "The `pagination_token` query parameter value is not valid" }] });
			const afterId = mark === null ? undefined : mark.split("after-")[1];
			const from = afterId === undefined ? 0 : x.saved.findIndex((one) => one.tweet.id === afterId) + 1;
			const page = x.saved.slice(from, from + Number(url.searchParams.get("max_results") ?? "10"));
			const includes: Record<string, Json[]> = { users: [AUTHOR, OTHER] };
			for (const one of page)
				for (const [name, rows] of Object.entries(one.includes ?? {}))
					includes[name] = [...(includes[name] ?? []), ...rows];
			const fields = url.searchParams.get("tweet.fields") ?? url.searchParams.get("post.fields") ?? "";
			const hasNote = fields.includes("note_tweet") || fields.includes("note_post");
			const data = page.map((one) => {
				if (
					x.dropArticleBodyWithNoteTweet &&
					hasNote &&
					one.tweet.article &&
					typeof one.tweet.article === "object"
				) {
					const { plain_text: _, ...rest } = one.tweet.article as Json;
					return { ...one.tweet, article: rest };
				}
				return one.tweet;
			});
			const last = page.at(-1)?.tweet.id;
			const hasMore = !x.dropNextToken && from + page.length < x.saved.length;
			cursorGen += 1;
			return say(200, {
				...(data.length === 0 ? {} : { data }),
				...(expansions === "" ? {} : { includes }),
				...(x.unavailable.length === 0
					? {}
					: { errors: x.unavailable.map((id) => ({ resource_id: id, title: "Not Found Error" })) }),
				meta: {
					result_count: data.length,
					...(hasMore ? { next_token: `g${cursorGen}-after-${last}` } : {}),
				},
			});
		}
		return say(404, {});
	});
	await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
	const origin = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
	return Object.assign(x, {
		origin,
		close: () => new Promise<void>((resolve) => void service.close(() => resolve())),
	});
}

export type StandInX = Awaited<ReturnType<typeof standInX>>;

// Real browser playback: ffmpeg -f lavfi -i color=blue:size=64x36:rate=8:duration=2 -c:v libvpx-vp9 -movflags +faststart -an clip.mp4
const CLIP = readFileSync(new URL("clip.mp4", import.meta.url));

/** A large file with known bytes for the multi-chunk range tests. */
export const VIDEO = Buffer.from(Array.from({ length: 700_000 }, (_, at) => at % 251));

function media(path: string, range: string | undefined, response: import("node:http").ServerResponse) {
	if (path.includes("missing")) return response.writeHead(404).end();
	if (path.includes("page"))
		return response.writeHead(200, { "content-type": "text/html" }).end("<script>alert(1)</script>");
	if (path.endsWith(".mp4")) {
		const bytes = path.endsWith("/clip.mp4") ? CLIP : VIDEO;
		const [, first, end] = /^bytes=(\d+)-(\d*)$/.exec(range ?? "") ?? [];
		if (first === undefined) return response.writeHead(200, { "content-type": "video/mp4" }).end(bytes);
		const part = bytes.subarray(Number(first), end === "" ? undefined : Number(end) + 1);
		return response
			.writeHead(206, {
				"content-type": "video/mp4",
				"content-length": part.length,
				"content-range": `bytes ${first}-${Number(first) + part.length - 1}/${bytes.length}`,
			})
			.end(part);
	}
	const name = path.split("/").at(-1) ?? "";
	return response.writeHead(200, { "content-type": "image/png" }).end(png(name));
}

/** A small PNG of one colour, its colour its name's. */
export function png(name: string): Buffer {
	const [r = 0, g = 0, b = 0] = createHash("sha256").update(name).digest();
	const [width, height] = [12, 8];
	const row = Buffer.concat([Buffer.from([0]), ...Array.from({ length: width }, () => Buffer.from([r, g, b]))]);
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const sized = Buffer.alloc(4);
		sized.writeUInt32BE(data.length);
		const check = Buffer.alloc(4);
		check.writeUInt32BE(crc(body));
		return Buffer.concat([sized, body, check]);
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(width, 0);
	head.writeUInt32BE(height, 4);
	head.set([8, 2, 0, 0, 0], 8);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", head),
		chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

function crc(bytes: Buffer): number {
	let value = 0xffffffff;
	for (const byte of bytes) {
		value ^= byte;
		for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
	}
	return (value ^ 0xffffffff) >>> 0;
}

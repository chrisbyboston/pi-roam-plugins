// X's answers as posts. X's own documents name its fields in two ways (`note_tweet` and `note_post`, `referenced_tweets`
// and `referenced_posts`), so both are read. Whatever X leaves out or shapes otherwise is left out here too: one odd post
// never costs the page it came in.

import type { Author, InnerPost, Media, Post, Run } from "./post.ts";

type Json = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const object = (value: unknown): Json => (isObject(value) ? value : {});
const list = (value: unknown): readonly Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number =>
	typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;

/** One page of bookmarks: its posts in X's order, ids X can't show now, articles missing their body, and the next cursor. */
export type Page = {
	readonly posts: readonly Post[];
	readonly unavailable: readonly string[];
	readonly incompleteArticles: readonly string[];
	readonly next: string | undefined;
	/** The language of each post X told it for, quoted and answered ones too, by id. */
	readonly languages: ReadonlyMap<string, string>;
};

/** X's answer to a request for bookmarks. */
export function pageOf(answer: unknown): Page {
	const { data, includes, errors, meta } = object(answer);
	const included = object(includes);
	const byKey = (rows: readonly Json[], key: string) => new Map(rows.map((row) => [text(row[key]), row]));
	const around: Around = {
		people: byKey(list(included.users), "id"),
		media: byKey(list(included.media), "media_key"),
		polls: byKey(list(included.polls), "id"),
		posts: byKey([...list(included.tweets), ...list(included.posts)], "id"),
	};
	const next = text(object(meta).next_token);
	const posts: Post[] = [];
	const incompleteArticles: string[] = [];
	for (const row of list(data)) {
		const id = text(row.id);
		if (id === "") continue;
		const post = postOf(row, around);
		posts.push(post);
		if (post.article !== undefined && !hasArticleBody(row)) incompleteArticles.push(id);
	}
	return {
		posts,
		unavailable: list(errors)
			.map((error) => text(error.resource_id) || text(error.value))
			.filter((id) => id !== ""),
		incompleteArticles,
		next: next === "" ? undefined : next,
		languages: new Map(
			[...list(data), ...around.posts.values()]
				.map((row) => [text(row.id), text(row.lang)] as const)
				.filter((one) => !one.includes("")),
		),
	};
}

/** Whether X's row already carries the Article's full text (not just title/preview_text). */
function hasArticleBody(row: Json): boolean {
	const article = { ...object(row.article_title), ...object(row.article) };
	return text(article.plain_text) !== "" || text(article.text) !== "";
}

/** Extracts an Article's full text from a single-post `tweet.fields=article` lookup response. */
export function articleTextOf(answer: unknown): string | undefined {
	const row = object(object(answer).data);
	const article = { ...object(row.article_title), ...object(row.article) };
	const body = text(article.plain_text) || text(article.text);
	return body === "" ? undefined : body;
}

/** Replaces a post's article text with a freshly fetched body, keeping title and cover image. */
export function withArticleText(post: Post, body: string): Post {
	return post.article === undefined ? post : { ...post, article: { ...post.article, text: body } };
}

type Around = Readonly<Record<"people" | "media" | "polls" | "posts", ReadonlyMap<string, Json>>>;

function postOf(row: Json, around: Around): Post {
	const referenced = list(row.referenced_tweets ?? row.referenced_posts);
	const other = (type: string) => text(referenced.find((one) => one.type === type)?.id);
	const [quotedId, answersId] = [other("quoted"), other("replied_to")];
	const [quoted, answers] = [around.posts.get(quotedId), around.posts.get(answersId)];
	const replyingTo =
		text(around.people.get(text(row.in_reply_to_user_id))?.username) ||
		(answers === undefined ? "" : authorOf(answers, around).username);
	const metrics = object(row.public_metrics);
	return {
		...innerOf(row, around, { quotedId, isReply: answersId !== "" }),
		...(quoted === undefined ? {} : { quoted: innerOf(quoted, around) }),
		...(quotedId !== "" && quoted === undefined ? { quotedGone: `https://x.com/i/status/${quotedId}` } : {}),
		...(answersId === "" || replyingTo === "" ? {} : { replyingTo }),
		...(answers === undefined ? {} : { answers: innerOf(answers, around) }),
		replies: count(metrics.reply_count),
		reposts: count(metrics.retweet_count ?? metrics.repost_count) + count(metrics.quote_count),
		likes: count(metrics.like_count),
		views: count(metrics.impression_count),
		bookmarks: count(metrics.bookmark_count),
	};
}

function innerOf(row: Json, around: Around, { quotedId = "", isReply = false } = {}): InnerPost {
	const id = text(row.id);
	const author = authorOf(row, around);
	const attached = object(row.attachments);
	const keys = Array.isArray(attached.media_keys) ? attached.media_keys : [];
	const media = keys.flatMap((key) => mediaOf(around.media.get(text(key))));
	const long = object(row.note_tweet ?? row.note_post);
	const entities = [object(long.entities), object(row.entities)];
	const links = linksOf(entities);
	const article = articleOf(row, around);
	const card = article === undefined ? cardOf(entities, media.length > 0 || quotedId !== "") : undefined;
	const poll = around.polls.get(text(Array.isArray(attached.poll_ids) ? attached.poll_ids[0] : ""));
	/** Whether the address `to` only says what is drawn below the text anyway. */
	const drawn = (to: string) => {
		const status = /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/[^/]+\/(?:status|article)\/(\d+)/.exec(to)?.[1];
		if (status !== undefined && status === quotedId) return true;
		if (status === id) return /\/(?:photo|video)\/\d+/.test(to) || article !== undefined;
		return article !== undefined && /\/i\/article\//.test(to);
	};
	return {
		id,
		url: `https://x.com/${author.username || "i"}/status/${id}`,
		at: Date.parse(text(row.created_at)) || 0,
		author,
		text: runsOf(text(long.text) || text(row.text), entities, links, { drawn, card: card?.url, isReply }),
		media,
		...(card === undefined ? {} : { card }),
		...(article === undefined ? {} : { article }),
		...(poll === undefined
			? {}
			: {
					poll: {
						options: list(poll.options).map((option) => ({
							label: text(option.label),
							votes: count(option.votes),
						})),
						closed: poll.voting_status === "closed",
					},
				}),
	};
}

function authorOf(row: Json, around: Around): Author {
	const person = object(around.people.get(text(row.author_id)));
	const type = text(person.verified_type);
	const badge =
		type === "business" || type === "government" || type === "blue"
			? type
			: person.verified === true
				? "blue"
				: "none";
	return {
		name: text(person.name) || text(person.username) || "X",
		username: text(person.username),
		// X gives the 48 px picture; screens want twice that.
		avatar: text(person.profile_image_url).replace(/_normal(\.\w+)$/, "_x96$1"),
		badge,
	};
}

function mediaOf(row: Json | undefined): Media[] {
	if (row === undefined) return [];
	const kind = row.type === "video" ? "video" : row.type === "animated_gif" ? "gif" : "photo";
	const image = text(kind === "photo" ? row.url : row.preview_image_url);
	const videos = list(row.variants)
		.filter((variant) => variant.content_type === "video/mp4" && text(variant.url) !== "")
		.sort((a, b) => count(b.bit_rate) - count(a.bit_rate));
	// The best that isn't needlessly large: 1080p runs to 10 Mbit/s and more.
	const video = text((videos.find((variant) => count(variant.bit_rate) <= 5_000_000) ?? videos.at(-1))?.url);
	if (image === "" && video === "") return [];
	const alt = text(row.alt_text);
	return [
		{
			kind,
			image,
			width: count(row.width),
			height: count(row.height),
			...(video === "" ? {} : { video }),
			...(alt === "" ? {} : { alt }),
			...(kind === "video" && count(row.duration_ms) > 0
				? { seconds: Math.round(count(row.duration_ms) / 1000) }
				: {}),
		},
	];
}

function articleOf(row: Json, around: Around): Post["article"] {
	const article = { ...object(row.article_title), ...object(row.article) };
	const title = text(article.title);
	if (title === "") return undefined;
	const image = mediaOf(around.media.get(text(article.cover_media)))[0]?.image;
	return {
		title,
		text: text(article.plain_text) || text(article.text) || text(article.preview_text),
		...(image === undefined || image === "" ? {} : { image }),
	};
}

type Link = { readonly to: string; readonly shown: string };

/** Every shortened address of a post, by what it stands for. */
function linksOf(entities: readonly Json[]): ReadonlyMap<string, Link> {
	const links = new Map<string, Link>();
	// The shorter text's links say more (the page behind them), so they come last.
	for (const one of entities)
		for (const url of list(one.urls)) {
			const to = webAddress(text(url.unwound_url)) ?? webAddress(text(url.expanded_url));
			if (to !== undefined) links.set(text(url.url), { to, shown: unescaped(text(url.display_url)) || to });
		}
	return links;
}

/** The card X draws for the last link that has one; none beside pictures or a quoted post, as on X. */
function cardOf(entities: readonly Json[], crowded: boolean): Post["card"] {
	if (crowded) return undefined;
	const url = entities.flatMap((one) => list(one.urls)).findLast((one) => text(one.title) !== "");
	const to = webAddress(text(url?.unwound_url)) ?? webAddress(text(url?.expanded_url));
	if (url === undefined || to === undefined) return undefined;
	const image = list(url.images).toSorted((a, b) => count(b.width) - count(a.width))[0];
	return {
		url: to,
		site: new URL(to).hostname.replace(/^www\./, ""),
		title: unescaped(text(url.title)),
		description: unescaped(text(url.description)),
		...(text(image?.url) === "" ? {} : { image: text(image?.url) }),
	};
}

/** What may be a link, in a post's text. */
const LINKED = /https?:\/\/t\.co\/\w+|@\w{1,15}|#[\p{L}\p{N}_]+|\$[A-Za-z][A-Za-z._]{0,9}/gu;

type Drawn = { readonly drawn: (to: string) => boolean; readonly card: string | undefined; readonly isReply: boolean };

/**
 * A post's text in runs. Links are found by their words: X counts their places in more than one way. Left out is
 * what X leaves out: addresses of what is drawn below, and the names a reply starts with.
 */
function runsOf(
	raw: string,
	entities: readonly Json[],
	links: ReadonlyMap<string, Link>,
	{ drawn, card, isReply }: Drawn,
): Run[] {
	const named = (list_: string, key: string) =>
		new Set(entities.flatMap((one) => list(one[list_])).map((one) => text(one[key]).toLowerCase()));
	const [people, hashtags, cashtags] = [
		named("mentions", "username"),
		named("hashtags", "tag"),
		named("cashtags", "tag"),
	];
	const source = isReply ? raw.replace(/^(?:@\w{1,15}\s+)+/, "") : raw;
	const runs: Run[] = [];
	const say = (words: string) => {
		if (words === "") return;
		const last = runs.at(-1);
		if (last !== undefined && last.href === undefined) runs[runs.length - 1] = { text: last.text + words };
		else runs.push({ text: words });
	};
	let from = 0;
	for (const match of source.matchAll(LINKED)) {
		const [word] = match;
		const rest = source.slice(match.index + word.length).trim();
		let run: Run | undefined;
		if (word.startsWith("http")) {
			const link = links.get(word) ?? { to: word, shown: word };
			const hidden = drawn(link.to) || (link.to === card && rest.replaceAll(LINKED, "").trim() === "");
			run = { text: hidden ? "" : link.shown, href: link.to };
		} else {
			// A word goes on before it (an email address, `a#b`): no link.
			if (/[\p{L}\p{N}_]$/u.test(source.slice(0, match.index))) continue;
			const name = word.slice(1);
			const key = name.toLowerCase();
			if (word.startsWith("@") && people.has(key)) run = { text: word, href: `https://x.com/${name}` };
			else if (word.startsWith("#") && hashtags.has(key))
				run = { text: word, href: `https://x.com/hashtag/${encodeURIComponent(name)}` };
			else if (word.startsWith("$") && cashtags.has(key))
				run = { text: word, href: `https://x.com/search?q=${encodeURIComponent(word)}` };
		}
		if (run === undefined) continue;
		say(unescaped(source.slice(from, match.index)));
		if (run.text !== "") runs.push(run);
		from = match.index + word.length;
	}
	say(unescaped(source.slice(from)));
	// Left-out addresses leave their spaces behind.
	const last = runs.at(-1);
	if (last !== undefined && last.href === undefined) {
		const kept = last.text.trimEnd();
		if (kept === "") runs.pop();
		else runs[runs.length - 1] = { text: kept };
	}
	return runs;
}

/** `value` when it is an address of the web: nothing else becomes a link (`javascript:`). */
export function webAddress(value: string): string | undefined {
	if (!URL.canParse(value)) return undefined;
	const { protocol, href } = new URL(value);
	return protocol === "https:" || protocol === "http:" ? href : undefined;
}

/** X writes three characters of its texts as HTML does. */
const unescaped = (value: string): string =>
	value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

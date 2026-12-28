// Slack Web API read-state helpers called with the account's vaulted `xoxp-` user token (since Slack's hosted MCP server
// doesn't expose `last_read`, `unread_count`, or `conversations.mark`).

import { SlackError, webApiOrigin } from "./slack.ts";

export type UnreadMessage = {
	ts: string;
	user: string;
	text: string;
	threadTs: string | null;
};

export type UnreadConversation = {
	id: string;
	name: string;
	type: "public_channel" | "private_channel" | "im" | "mpim";
	isMuted: boolean;
	lastRead: string | null;
	unreadCount: number | null;
	unreadCountDisplay: number | null;
	unreadMessages: UnreadMessage[];
	hasMore: boolean;
};

export type UnreadsResult = {
	checkedAt: string;
	scanned: number;
	unread: UnreadConversation[];
	neverOpened: { id: string; name: string; type: string }[];
	errors: { id: string; name: string; error: string }[];
	/** By kind, since when every conversation with a message was looked for (`null`: not searched). */
	searchedBackTo: { im: string | null; mpim: string | null; channels: string | null };
	/** The conversations not checked, by ID. */
	notChecked: string[];
	/** Whether Slack listed every conversation in time; else there are some neither checked nor in `notChecked`. */
	listedAll: boolean;
};

export type ConversationReadState = {
	id: string;
	name: string;
	type: "public_channel" | "private_channel" | "im" | "mpim";
	isMember: boolean;
	isArchived: boolean;
	isMuted: boolean;
	lastRead: string | null;
	unreadCount: number | null;
	unreadCountDisplay: number | null;
};

const apiUrl = (method: string) => `${webApiOrigin()}/api/${method}`;

/** Waits `ms` unless `signal` aborts first. */
const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
	new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason ?? new Error("aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});

/** Calls a Slack Web API method with abort-aware 429 `Retry-After` backoff (up to `retries`). */
async function slackApi(
	token: string,
	method: string,
	params: Record<string, string | number | boolean | undefined>,
	options: {
		readonly usePost?: boolean;
		readonly signal?: AbortSignal | undefined;
		readonly retries?: number;
	} = {},
): Promise<Record<string, unknown>> {
	const { retries = 3 } = options;
	const usePost = options.usePost === true;
	const callerSignal = options.signal;
	for (let attempt = 0; attempt <= retries; attempt += 1) {
		callerSignal?.throwIfAborted();
		const url = new URL(apiUrl(method));
		const form = new URLSearchParams();
		for (const [key, value] of Object.entries(params)) {
			if (value === undefined) continue;
			if (usePost) form.set(key, String(value));
			else url.searchParams.set(key, String(value));
		}
		const signal =
			callerSignal === undefined
				? AbortSignal.timeout(20_000)
				: AbortSignal.any([callerSignal, AbortSignal.timeout(20_000)]);
		const response = await fetch(url, {
			method: usePost ? "POST" : "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/json",
				...(usePost ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
			},
			...(usePost ? { body: form.toString() } : {}),
			signal,
		}).catch(() => {
			callerSignal?.throwIfAborted();
			throw new SlackError("unreachable", "Slack couldn't be reached. Check the connection and try again.");
		});
		if (response.status === 429 && attempt < retries) {
			const retryAfter = Number(response.headers.get("retry-after") ?? "2");
			const waitMs = Math.min(Math.max(Number.isFinite(retryAfter) ? retryAfter * 1000 : 2000, 500), 60_000);
			await sleep(waitMs, callerSignal);
			continue;
		}
		const body = (await response.json().catch(() => undefined)) as Record<string, unknown> | undefined;
		if (body?.ok !== true) {
			const code = typeof body?.error === "string" ? body.error : `http_${response.status}`;
			if (code === "ratelimited" && attempt < retries) {
				const retryAfter = Number(response.headers.get("retry-after") ?? "2");
				const waitMs = Math.min(Math.max(Number.isFinite(retryAfter) ? retryAfter * 1000 : 2000, 500), 60_000);
				await sleep(waitMs, callerSignal);
				continue;
			}
			const permanent =
				code === "invalid_auth" ||
				code === "token_revoked" ||
				code === "token_expired" ||
				code === "account_inactive";
			throw new SlackError(code, `Slack API ${method} failed (${code}).`, permanent);
		}
		return body;
	}
	throw new SlackError("ratelimited", `Slack API ${method} hit rate limits repeatedly.`);
}

type RawChannel = Record<string, unknown>;

const channelTypeOf = (ch: RawChannel): "public_channel" | "private_channel" | "im" | "mpim" => {
	if (ch.is_im === true) return "im";
	if (ch.is_mpim === true) return "mpim";
	if (ch.is_private === true) return "private_channel";
	return "public_channel";
};

async function resolveUserName(
	token: string,
	userId: string,
	cache: Map<string, string>,
	signal?: AbortSignal,
): Promise<string> {
	const cached = cache.get(userId);
	if (cached !== undefined) return cached;
	try {
		const res = await slackApi(token, "users.info", { user: userId }, { signal });
		const user = res.user as Record<string, unknown> | undefined;
		const profile = user?.profile as Record<string, unknown> | undefined;
		const name =
			(typeof profile?.display_name === "string" && profile.display_name) ||
			(typeof profile?.real_name === "string" && profile.real_name) ||
			(typeof user?.name === "string" && user.name) ||
			userId;
		cache.set(userId, name);
		return name;
	} catch {
		return userId;
	}
}

/** The conversations the person is in: all of them (`whole`), or those Slack listed until `signal`, `caller` waiting on. */
async function listMemberChannels(
	token: string,
	types: string,
	excludeArchived: boolean,
	signal: AbortSignal,
	caller: AbortSignal | undefined,
): Promise<{ readonly all: readonly RawChannel[]; readonly whole: boolean }> {
	const all: RawChannel[] = [];
	let cursor = "";
	do {
		const res = await slackApi(
			token,
			"users.conversations",
			{
				types,
				exclude_archived: excludeArchived,
				limit: 200,
				cursor: cursor === "" ? undefined : cursor,
			},
			{ signal },
		).catch((error: unknown) => {
			if (signal.aborted && caller?.aborted !== true) return undefined;
			throw error;
		});
		if (res === undefined) return { all, whole: false };
		const channels = Array.isArray(res.channels) ? (res.channels as RawChannel[]) : [];
		all.push(...channels);
		const meta = res.response_metadata as Record<string, unknown> | undefined;
		cursor = typeof meta?.next_cursor === "string" ? meta.next_cursor : "";
	} while (cursor !== "");
	return { all, whole: true };
}

type ChannelType = ReturnType<typeof channelTypeOf>;

/** The conversations searched together: their types, as Slack names them. */
const KINDS = {
	im: ["im"],
	mpim: ["mpim"],
	channels: ["public_channel", "private_channel"],
} as const satisfies Record<string, readonly ChannelType[]>;
type Kind = keyof typeof KINDS;

/** The kinds with any of `types`. */
const kindsOf = (types: ReadonlySet<string>): readonly Kind[] =>
	(Object.keys(KINDS) as Kind[]).filter((kind) => KINDS[kind].some((type) => types.has(type)));

const kindOf = (ch: RawChannel): Kind => {
	const type = channelTypeOf(ch);
	return type === "im" || type === "mpim" ? type : "channels";
};

/** Whether Slack answered a search it couldn't make: what is missing from its results then is no sign of quiet. */
const searchFailed = ({ warning, response_metadata: metadata, results }: Record<string, unknown>): boolean => {
	const warnings = (metadata as { readonly warnings?: unknown } | undefined)?.warnings;
	return (
		results === undefined ||
		`${warning},${Array.isArray(warnings) ? warnings : ""}`.includes("content_type_search_failed")
	);
};

/** Searches one check may make: Slack allows a person about ten a minute. */
const SEARCHES = 10;
const DAY_MS = 86_400_000;

/**
 * The conversations of `types` with messages in the last `days`, the latest active first, and when each last was, found
 * through Slack's search: each search leaves out the conversations found before it, so a busy one hides no other. `backTo`: since when each
 * kind's are all found; a kind Slack couldn't search is left out.
 */
async function recentlyActive(
	token: string,
	types: ReadonlySet<string>,
	excludeArchived: boolean,
	days: number,
	signal: AbortSignal,
): Promise<{ readonly found: ReadonlyMap<string, number>; readonly backTo: ReadonlyMap<Kind, number> }> {
	const start = Date.now() - days * DAY_MS;
	// `after:` a day starts with the next one, in the person's own time zone.
	const after = `after:${new Date(start - 2 * DAY_MS).toISOString().slice(0, 10)}`;
	const latest = new Map<string, number>();
	const backTo = new Map<Kind, number>();
	let left = SEARCHES;
	let open = kindsOf(types);
	while (open.length > 0 && left > 0) {
		const round = open.slice(0, left);
		left -= round.length;
		const goesOn = await Promise.all(
			round.map(async (kind) => {
				const seen = [...latest.keys()].map((id) => ` -in:<#${id}>`).join("");
				const params = {
					query: `${after}${seen}`,
					channel_types: KINDS[kind].filter((type) => types.has(type)).join(","),
					include_archived_channels: !excludeArchived,
					content_types: "messages",
					include_bots: true,
					sort: "timestamp",
					sort_dir: "desc",
					limit: 20,
				};
				try {
					const res = await slackApi(token, "assistant.search.context", params, {
						usePost: true,
						signal,
						retries: 0,
					});
					if (searchFailed(res)) return [];
					const results = res.results as { readonly messages?: unknown } | undefined;
					const messages = Array.isArray(results?.messages) ? (results.messages as Record<string, unknown>[]) : [];
					let oldest = Number.POSITIVE_INFINITY;
					let more = false;
					for (const { channel_id: id, message_ts: ts } of messages) {
						const at = Number(ts) * 1000;
						if (typeof id !== "string" || !Number.isFinite(at)) continue;
						oldest = Math.min(oldest, at);
						if (at < start) continue;
						if (!latest.has(id)) more = true;
						latest.set(id, Math.max(latest.get(id) ?? 0, at));
					}
					const whole = messages.length === 0 || oldest < start;
					backTo.set(kind, whole ? start : oldest);
					// Nothing new though there are messages: Slack didn't leave out what was found, so searching on is no use.
					return whole || !more ? [] : [kind];
				} catch (error) {
					if (error instanceof SlackError && error.permanent) throw error;
					// Slack won't search now: what was found stands.
					return [];
				}
			}),
		);
		open = [...goesOn.flat(), ...open.slice(round.length)];
	}
	return { found: new Map([...latest].sort(([, a], [, b]) => b - a)), backTo };
}

/** The `last_read` of a conversation never opened. */
const NEVER = "0000000000.000000";

const hasBadge = ({ unreadCount, unreadCountDisplay }: ConversationReadState): boolean =>
	(unreadCountDisplay ?? 0) > 0 || (unreadCount ?? 0) > 0;

/** Runs `worker` across `items` with bounded concurrency so Tier 3 rate limits stay smooth. */
async function mapPool<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let index = 0;
	const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (true) {
			const current = index;
			index += 1;
			if (current >= items.length) return;
			results[current] = await worker(items[current]!);
		}
	});
	await Promise.all(runners);
	return results;
}

/** Fetches read state (`last_read`, `unread_count`, `unread_count_display`) for a single conversation. */
export async function getConversationReadState(
	token: string,
	channelId: string,
	signal?: AbortSignal,
	userCache = new Map<string, string>(),
): Promise<ConversationReadState> {
	const res = await slackApi(token, "conversations.info", { channel: channelId }, { signal });
	const ch = (res.channel ?? {}) as RawChannel;
	const type = channelTypeOf(ch);
	const rawName = typeof ch.name === "string" ? ch.name : "";
	const userId = typeof ch.user === "string" ? ch.user : "";
	const name =
		type === "im" && userId !== "" ? await resolveUserName(token, userId, userCache, signal) : rawName || channelId;
	return {
		id: typeof ch.id === "string" ? ch.id : channelId,
		name,
		type,
		isMember: ch.is_member !== false,
		isArchived: ch.is_archived === true,
		isMuted: ch.is_muted === true,
		lastRead: typeof ch.last_read === "string" ? ch.last_read : null,
		unreadCount: typeof ch.unread_count === "number" ? ch.unread_count : null,
		unreadCountDisplay: typeof ch.unread_count_display === "number" ? ch.unread_count_display : null,
	};
}

/** Moves the user's read cursor in `channelId` to `ts`. */
export async function markConversationRead(
	token: string,
	channelId: string,
	ts: string,
	signal?: AbortSignal,
): Promise<void> {
	await slackApi(token, "conversations.mark", { channel: channelId, ts }, { usePost: true, signal });
}

/** How long one check may take: what isn't checked by then is told, never waited for. */
const CHECK_MS = 90_000;

/**
 * Checks the given `channels`, or else those of the person's conversations active in the last `days`, and reports every
 * one with unread messages after `last_read` (plus DMs reporting `unread_count` > 0). Slack tells the read state of one
 * conversation at a time, about fifty a minute, so checking hundreds takes too long: the others are `notChecked`. A
 * kind of conversation Slack can't search is checked as far as `ms` allows, direct messages first. Never-opened
 * channels (`last_read === "0000000000.000000"`) are returned separately because Slack doesn't distinguish "all
 * unread" from "never viewed".
 */
export async function findUnreads(
	token: string,
	options: {
		readonly channels?: readonly string[] | undefined;
		readonly types?: string | undefined;
		readonly excludeArchived?: boolean | undefined;
		readonly excludeMuted?: boolean | undefined;
		readonly messagesPerChannel?: number | undefined;
		readonly days?: number | undefined;
		readonly signal?: AbortSignal | undefined;
		readonly ms?: number;
	} = {},
): Promise<UnreadsResult> {
	const types = options.types ?? "public_channel,private_channel,im,mpim";
	const excludeArchived = options.excludeArchived ?? true;
	const excludeMuted = options.excludeMuted ?? false;
	const messagesPerChannel = Math.min(Math.max(options.messagesPerChannel ?? 25, 1), 100);
	const caller = options.signal;
	// What comes in from here on may be missing.
	const checkedAt = new Date().toISOString();
	const ms = options.ms ?? CHECK_MS;
	const late = AbortSignal.timeout(ms);
	const orCaller = (own: AbortSignal) => (caller === undefined ? own : AbortSignal.any([caller, own]));
	const signal = orCaller(late);
	const userCache = new Map<string, string>();

	const searchedBackTo: UnreadsResult["searchedBackTo"] = { im: null, mpim: null, channels: null };
	const notChecked: string[] = [];
	let listedAll = true;
	let latest: ReadonlyMap<string, number> = new Map();
	let members: RawChannel[];
	if (options.channels !== undefined) members = options.channels.map((id) => ({ id }));
	else {
		const asked = new Set(types.split(",").map((type) => type.trim()));
		// Finding what to check takes a third of the time at most.
		const finding = orCaller(AbortSignal.timeout(Math.floor(ms / 3)));
		const [{ all, whole }, { found, backTo }] = await Promise.all([
			listMemberChannels(token, types, excludeArchived, finding, caller),
			recentlyActive(token, asked, excludeArchived, options.days ?? 7, finding),
		]);
		listedAll = whole;
		latest = found;
		// An active one Slack didn't list is not told apart from one the person isn't in: then no kind is claimed whole.
		if (whole) for (const [kind, at] of backTo) searchedBackTo[kind] = new Date(at).toISOString();
		const byId = new Map(all.map((ch) => [ch.id, ch] as const));
		const active = [...found.keys()].map((id) => byId.get(id)).filter((ch) => ch !== undefined);
		const chosen = new Set(active);
		const unsearched = kindsOf(asked).filter((kind) => !backTo.has(kind));
		members = [
			...active,
			...unsearched.flatMap((kind) => all.filter((ch) => kindOf(ch) === kind && !chosen.has(ch))),
		];
		const checking = new Set(members);
		for (const ch of all) if (!checking.has(ch) && typeof ch.id === "string") notChecked.push(ch.id);
	}
	const skipped = notChecked.length;
	const unread: UnreadConversation[] = [];
	const neverOpened: { id: string; name: string; type: string }[] = [];
	const errors: { id: string; name: string; error: string }[] = [];

	/** Adds what is unread in `info`; `sure`: something is, whether or not Slack gives the messages in time. */
	const addUnread = async (info: ConversationReadState, sure: boolean): Promise<void> => {
		const neverRead = info.lastRead === null || info.lastRead === NEVER;
		let hist: Record<string, unknown> | undefined;
		try {
			// Fetch newest-first (no `oldest`) so active channels with many unreads always surface the latest messages.
			const params = { channel: info.id, limit: messagesPerChannel };
			hist = await slackApi(token, "conversations.history", params, { signal });
		} catch (error) {
			const refusing = error instanceof SlackError && /^(ratelimited|http_429)$/.test(error.code);
			if (!sure || !(late.aborted || refusing)) throw error;
		}
		const msgs = Array.isArray(hist?.messages) ? (hist.messages as Record<string, unknown>[]) : [];
		const newer = msgs.filter(
			({ ts }) => neverRead || (typeof ts === "string" && Number(ts) > Number(info.lastRead)),
		);
		if (hist !== undefined && newer.length === 0 && !hasBadge(info)) return;
		const unreadMessages: UnreadMessage[] = await Promise.all(
			newer.map(async (m) => {
				const userId = typeof m.user === "string" ? m.user : typeof m.bot_id === "string" ? m.bot_id : "";
				const user = userId.startsWith("U") ? await resolveUserName(token, userId, userCache, signal) : userId;
				return {
					ts: typeof m.ts === "string" ? m.ts : "",
					user,
					text: typeof m.text === "string" ? m.text : "",
					threadTs: typeof m.thread_ts === "string" ? m.thread_ts : null,
				};
			}),
		);
		const oldestChecked = msgs.length === 0 ? Number.POSITIVE_INFINITY : Number(msgs.at(-1)?.ts ?? 0);
		unread.push({
			id: info.id,
			name: info.name,
			type: info.type,
			isMuted: info.isMuted,
			lastRead: info.lastRead,
			unreadCount: info.unreadCount,
			unreadCountDisplay: info.unreadCountDisplay,
			unreadMessages,
			hasMore:
				hist === undefined || (hist.has_more === true && (neverRead || oldestChecked > Number(info.lastRead))),
		});
	};

	/** Slack refusing the token ends the whole check. */
	let refused: SlackError | undefined;
	const checkEach = async (id: string, name: string, check: () => Promise<void>): Promise<void> => {
		if (refused !== undefined) return;
		try {
			await check();
		} catch (error) {
			if (error instanceof SlackError && error.permanent) refused = error;
			else if (late.aborted) notChecked.push(id);
			else errors.push({ id, name, error: error instanceof Error ? error.message : String(error) });
		}
	};
	// Slack gives the messages of few conversations a minute beside searches (five, it says): that wait, in lanes of its
	// own, holds up no check of the others.
	const lanes = [Promise.resolve(), Promise.resolve(), Promise.resolve()];
	let turn = 0;
	await mapPool(members, 3, async (raw) => {
		const id = typeof raw.id === "string" ? raw.id : "";
		if (id === "") return;
		if (late.aborted) {
			notChecked.push(id);
			return;
		}
		const name = `${channelTypeOf(raw)}:${typeof raw.name === "string" && raw.name !== "" ? raw.name : id}`;
		await checkEach(id, name, async () => {
			const info = await getConversationReadState(token, id, signal, userCache);
			if (excludeMuted && info.isMuted) return;
			// For DMs Slack sometimes gives `unread_count > 0` with `last_read`; for channels it gives only `last_read`.
			const badge = hasBadge(info);
			if (info.lastRead === NEVER && !badge) {
				neverOpened.push({ id: info.id, name: info.name, type: info.type });
				return;
			}
			if (info.lastRead === null && !badge) return;
			const last = latest.get(id);
			const read = last !== undefined && last <= Number(info.lastRead) * 1000;
			if (read && !badge) return;
			const lane = turn++ % lanes.length;
			lanes[lane] = lanes[lane]!.then(() => checkEach(id, name, () => addUnread(info, badge || last !== undefined)));
		});
	});
	await Promise.all(lanes);
	caller?.throwIfAborted();
	if (refused !== undefined) throw refused;

	unread.sort((a, b) => {
		const aTs = Number(a.unreadMessages[0]?.ts ?? 0);
		const bTs = Number(b.unreadMessages[0]?.ts ?? 0);
		return bTs - aTs;
	});

	return {
		checkedAt,
		scanned: members.length - (notChecked.length - skipped),
		unread,
		neverOpened,
		errors,
		searchedBackTo,
		notChecked,
		listedAll,
	};
}

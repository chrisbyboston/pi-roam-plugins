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

/** Calls a Slack Web API method with abort-aware 429 `Retry-After` backoff (up to 3 retries). */
async function slackApi(
	token: string,
	method: string,
	params: Record<string, string | number | boolean | undefined>,
	options: { readonly usePost?: boolean; readonly signal?: AbortSignal | undefined } = {},
): Promise<Record<string, unknown>> {
	const usePost = options.usePost === true;
	const callerSignal = options.signal;
	for (let attempt = 0; attempt < 4; attempt += 1) {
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
		if (response.status === 429 && attempt < 3) {
			const retryAfter = Number(response.headers.get("retry-after") ?? "2");
			const waitMs = Math.min(Math.max(Number.isFinite(retryAfter) ? retryAfter * 1000 : 2000, 500), 60_000);
			await sleep(waitMs, callerSignal);
			continue;
		}
		const body = (await response.json().catch(() => undefined)) as Record<string, unknown> | undefined;
		if (body?.ok !== true) {
			const code = typeof body?.error === "string" ? body.error : `http_${response.status}`;
			if (code === "ratelimited" && attempt < 3) {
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
		signal?.throwIfAborted();
		return userId;
	}
}

async function listMemberChannels(
	token: string,
	types: string,
	excludeArchived: boolean,
	signal?: AbortSignal,
): Promise<RawChannel[]> {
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
		);
		const channels = Array.isArray(res.channels) ? (res.channels as RawChannel[]) : [];
		all.push(...channels);
		const meta = res.response_metadata as Record<string, unknown> | undefined;
		cursor = typeof meta?.next_cursor === "string" ? meta.next_cursor : "";
	} while (cursor !== "");
	return all;
}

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

/**
 * Scans the specified `channels` (or every conversation the user is a member of) and reports every conversation with
 * unread messages after `last_read` (plus DMs reporting `unread_count` > 0). Never-opened channels
 * (`last_read === "0000000000.000000"`) are returned separately because Slack doesn't distinguish "all unread" from
 * "never viewed".
 */
export async function findUnreads(
	token: string,
	options: {
		readonly channels?: readonly string[] | undefined;
		readonly types?: string | undefined;
		readonly excludeArchived?: boolean | undefined;
		readonly excludeMuted?: boolean | undefined;
		readonly messagesPerChannel?: number | undefined;
		readonly signal?: AbortSignal | undefined;
	} = {},
): Promise<UnreadsResult> {
	const types = options.types ?? "public_channel,private_channel,im,mpim";
	const excludeArchived = options.excludeArchived ?? true;
	const excludeMuted = options.excludeMuted ?? false;
	const messagesPerChannel = Math.min(Math.max(options.messagesPerChannel ?? 25, 1), 100);
	const signal = options.signal;
	const userCache = new Map<string, string>();

	const members: RawChannel[] =
		options.channels !== undefined
			? options.channels.map((id) => ({ id }))
			: await listMemberChannels(token, types, excludeArchived, signal);
	const unread: UnreadConversation[] = [];
	const neverOpened: { id: string; name: string; type: string }[] = [];
	const errors: { id: string; name: string; error: string }[] = [];

	await mapPool(members, 3, async (raw) => {
		signal?.throwIfAborted();
		const id = typeof raw.id === "string" ? raw.id : "";
		if (id === "") return;
		const fallbackType = channelTypeOf(raw);
		const fallbackName = typeof raw.name === "string" && raw.name !== "" ? raw.name : id;
		try {
			const info = await getConversationReadState(token, id, signal, userCache);
			if (excludeMuted && info.isMuted) return;
			const hasUnreadBadge = (info.unreadCountDisplay ?? 0) > 0 || (info.unreadCount ?? 0) > 0;
			if (info.lastRead === "0000000000.000000" && !hasUnreadBadge) {
				neverOpened.push({ id: info.id, name: info.name, type: info.type });
				return;
			}
			// For DMs Slack sometimes gives `unread_count > 0` with `last_read`; for channels it gives only `last_read`.
			if (info.lastRead === null && !hasUnreadBadge) return;
			// Fetch newest-first (no `oldest`) so active channels with many unreads always surface the latest messages.
			const hist = await slackApi(
				token,
				"conversations.history",
				{ channel: info.id, limit: messagesPerChannel },
				{ signal },
			);
			const msgs = Array.isArray(hist.messages) ? (hist.messages as Record<string, unknown>[]) : [];
			const newer = msgs.filter((m) => {
				const ts = typeof m.ts === "string" ? m.ts : "";
				if (info.lastRead === null || info.lastRead === "0000000000.000000") return true;
				return Number(ts) > Number(info.lastRead);
			});
			if (newer.length === 0 && !hasUnreadBadge) return;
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
			const hasMore =
				hist.has_more === true &&
				(info.lastRead === null || info.lastRead === "0000000000.000000" || oldestChecked > Number(info.lastRead));
			unread.push({
				id: info.id,
				name: info.name,
				type: info.type,
				isMuted: info.isMuted,
				lastRead: info.lastRead,
				unreadCount: info.unreadCount,
				unreadCountDisplay: info.unreadCountDisplay,
				unreadMessages,
				hasMore,
			});
		} catch (error) {
			signal?.throwIfAborted();
			if (error instanceof SlackError && error.permanent) throw error;
			errors.push({
				id,
				name: `${fallbackType}:${fallbackName}`,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	});

	unread.sort((a, b) => {
		const aTs = Number(a.unreadMessages[0]?.ts ?? 0);
		const bTs = Number(b.unreadMessages[0]?.ts ?? 0);
		return bTs - aTs;
	});

	return {
		checkedAt: new Date().toISOString(),
		scanned: members.length,
		unread,
		neverOpened,
		errors,
	};
}

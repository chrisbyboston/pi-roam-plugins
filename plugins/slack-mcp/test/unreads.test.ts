// Unread messages of a person in hundreds of conversations, with a stand-in for Slack's Web API that searches as Slack
// does and refuses more checks than Slack allows: the active conversations are all checked, within Slack's limits, and
// what isn't checked is told.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { findUnreads } from "../slack-api.ts";

const DAY = 86_400;
const now = Math.floor(Date.now() / 1000);
const ts = (seconds: number) => `${seconds}.000000`;

type Chat = {
	readonly id: string;
	readonly type: string;
	readonly joined: boolean;
	readonly read: number;
	readonly at: number[];
	readonly archived?: boolean;
};

let chats: Chat[] = [];
/** Calls by method, and how many `conversations.info` Slack answers before it refuses for a minute. */
let calls: Record<string, number> = {};
let checks = Number.POSITIVE_INFINITY;
let searches: "work" | "fail" | "warn" | "repeat" = "work";
/** How many pages of the person's conversations Slack answers before it refuses for a minute. */
let pages = Number.POSITIVE_INFINITY;
/** How many `conversations.history` it answers before it refuses for a minute: five beside searches. */
let histories = Number.POSITIVE_INFINITY;
/** How many seconds later Slack says to ask again. */
let retryAfter = "30";

const answerTo = (method: string, form: URLSearchParams): object | "limited" => {
	const chat = chats.find(({ id }) => id === form.get("channel"));
	switch (method) {
		case "users.conversations": {
			if (calls[method]! > pages) return "limited";
			const from = Number(form.get("cursor") ?? 0);
			const hidden = (each: Chat) => each.archived === true && form.get("exclude_archived") === "true";
			const joined = chats.filter(
				(each) => each.joined && !hidden(each) && form.get("types")!.split(",").includes(each.type),
			);
			const next = from + 200 < joined.length ? String(from + 200) : "";
			const flags = ({ id, type }: Chat) => ({
				id,
				is_im: type === "im",
				is_mpim: type === "mpim",
				is_private: type === "private_channel",
			});
			return { channels: joined.slice(from, from + 200).map(flags), response_metadata: { next_cursor: next } };
		}
		case "assistant.search.context": {
			if (searches === "fail") return { ok: false, error: "feature_not_enabled" };
			if (searches === "warn") {
				return { results: {}, failed_content_types: ["messages"], warning: "content_type_search_failed" };
			}
			const query = form.get("query")!;
			const day = Date.parse(/after:(\S+)/.exec(query)![1]!) / 1000 + DAY;
			const without = new Set(searches === "repeat" ? [] : [...query.matchAll(/-in:<#(\w+)>/g)].map(([, id]) => id));
			const messages = chats
				.filter(({ id, type }) => form.get("channel_types")!.split(",").includes(type) && !without.has(id))
				.filter(({ archived }) => archived !== true || form.get("include_archived_channels") === "true")
				.flatMap(({ id, at }) => at.map((each) => ({ channel_id: id, message_ts: ts(each) })))
				.filter((each) => Number(each.message_ts) >= day)
				.sort((a, b) => Number(b.message_ts) - Number(a.message_ts));
			return { results: { messages: messages.slice(0, Number(form.get("limit"))) } };
		}
		case "conversations.info":
			if (calls[method]! > checks) return "limited";
			return { channel: { id: chat!.id, name: chat!.id, is_im: chat!.type === "im", last_read: ts(chat!.read) } };
		case "conversations.history":
			if (calls[method]! > histories) return "limited";
			return {
				messages: [...chat!.at].sort((a, b) => b - a).map((each) => ({ ts: ts(each), user: "B1", text: "hi" })),
			};
		default:
			return { ok: false, error: "unknown_method" };
	}
};

const slack = createServer(async (request, response) => {
	const url = new URL(request.url!, "http://127.0.0.1");
	const parts: Buffer[] = [];
	for await (const part of request) parts.push(part);
	const form = request.method === "POST" ? new URLSearchParams(Buffer.concat(parts).toString()) : url.searchParams;
	const method = url.pathname.slice("/api/".length);
	calls[method] = (calls[method] ?? 0) + 1;
	const answer = answerTo(method, form);
	if (answer === "limited") response.writeHead(429, { "retry-after": retryAfter }).end();
	else response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, ...answer }));
});

before(async () => {
	await new Promise<void>((resolve) => slack.listen(0, "127.0.0.1", resolve));
	process.env.SLACK_MCP_STAND_IN = `http://127.0.0.1:${(slack.address() as AddressInfo).port}`;
});
after(() => {
	delete process.env.SLACK_MCP_STAND_IN;
	slack.closeAllConnections();
	slack.close();
});
beforeEach(() => {
	calls = {};
	checks = 50;
	searches = "work";
	pages = Number.POSITIVE_INFINITY;
	histories = Number.POSITIVE_INFINITY;
	retryAfter = "30";
});

/** `count` old, read conversations of each type. */
const quiet = (count: number) =>
	["im", "mpim", "private_channel", "public_channel"].flatMap((type) =>
		Array.from({ length: count }, (_, index) => {
			const at = now - (30 + (index % 300)) * DAY;
			return {
				id: `${type[0]!.toUpperCase()}${type[1]!.toUpperCase()}${index}`,
				type,
				joined: true,
				read: at,
				at: [at],
			};
		}),
	);

test("of 600 conversations, the active ones are checked, though one is far busier; the others are told", async () => {
	const busy = Array.from({ length: 300 }, (_, index) => now - index * 60);
	const active: Chat[] = [
		{ id: "CBUSY", type: "public_channel", joined: true, read: now - DAY, at: busy },
		{ id: "CNOTJOINED", type: "public_channel", joined: false, read: 0, at: busy },
		{ id: "CQUIETER", type: "private_channel", joined: true, read: now - 4 * DAY, at: [now - 3 * DAY] },
		{ id: "DNEW", type: "im", joined: true, read: now - 6 * DAY, at: [now - 5 * DAY] },
		{ id: "DREAD", type: "im", joined: true, read: now - DAY, at: [now - DAY] },
		{ id: "GNEW", type: "mpim", joined: true, read: now - 6 * DAY, at: [now - 2 * DAY] },
	];
	chats = [...quiet(150), ...active];
	const result = await findUnreads("xoxp-1");
	assert.deepEqual(result.unread.map(({ id }) => id).sort(), ["CBUSY", "CQUIETER", "DNEW", "GNEW"]);
	assert.equal(result.scanned, 5);
	assert.equal(calls["conversations.info"], 5);
	assert.ok(calls["assistant.search.context"]! <= 10);
	assert.deepEqual(
		[...result.notChecked].sort(),
		quiet(150)
			.map(({ id }) => id)
			.sort(),
	);
	for (const since of Object.values(result.searchedBackTo)) {
		assert.ok(since !== null && Math.abs(Date.parse(since) / 1000 - (now - 7 * DAY)) < 60);
	}
	checks = Number.POSITIVE_INFINITY;
	const far = await findUnreads("xoxp-1", { days: 60 });
	assert.ok(far.scanned > result.scanned);
});

test("property: every conversation active since `searchedBackTo` is checked, and none is left untold", async () => {
	checks = Number.POSITIVE_INFINITY;
	let seed = 7;
	const random = (below: number) => {
		seed = (seed * 48_271) % 2_147_483_647;
		return seed % below;
	};
	for (let run = 0; run < 25; run += 1) {
		calls = {};
		chats = Array.from({ length: 20 + random(150) }, (_, index) => {
			const at = Array.from({ length: 1 + random(30) }, () => now - 60 - random(12 * DAY));
			const type = ["im", "mpim", "private_channel", "public_channel"][random(4)]!;
			return { id: `C${index}`, type, joined: random(5) > 0, read: now - random(12 * DAY), at };
		});
		const result = await findUnreads("xoxp-1");
		const skipped = new Set(result.notChecked);
		const joined = chats.filter((chat) => chat.joined);
		assert.equal(result.scanned + skipped.size, joined.length);
		assert.ok(calls["assistant.search.context"]! <= 10);
		for (const { id, type, at, read } of joined) {
			const kind = type === "im" || type === "mpim" ? type : "channels";
			const latest = Math.max(...at);
			const since = Date.parse(result.searchedBackTo[kind]!) / 1000;
			if (latest > since) assert.ok(!skipped.has(id), `run ${run}: ${id}, active since then, was skipped`);
			const unread = result.unread.some((each) => each.id === id);
			assert.equal(unread, !skipped.has(id) && latest > read, `run ${run}: ${id}`);
		}
	}
});

test("search failing, direct messages come first; at the time limit, what was found is answered with the rest", async () => {
	searches = "fail";
	checks = 20;
	const fresh = { id: "DNEW", type: "im", joined: true, read: now - DAY, at: [now] };
	chats = [...quiet(30), fresh].sort((a, b) => Number(b.id === "DNEW") - Number(a.id === "DNEW"));
	const started = Date.now();
	const result = await findUnreads("xoxp-1", { ms: 1_000 });
	assert.ok(Date.now() - started < 5_000);
	assert.deepEqual(result.searchedBackTo, { im: null, mpim: null, channels: null });
	assert.deepEqual(
		result.unread.map(({ id }) => id),
		["DNEW"],
	);
	assert.equal(result.scanned, 20);
	assert.equal(result.notChecked.length, 121 - 20);
	assert.deepEqual(result.errors, []);
	const cancelled = AbortSignal.timeout(200);
	await assert.rejects(findUnreads("xoxp-1", { signal: cancelled }), { name: "TimeoutError" });
});

test("given conversations are checked without a search", async () => {
	chats = quiet(5);
	const result = await findUnreads("xoxp-1", { channels: ["IM1", "MP1"] });
	assert.equal(result.scanned, 2);
	assert.deepEqual(result.notChecked, []);
	assert.deepEqual(Object.keys(calls).sort(), ["conversations.history", "conversations.info"]);
});

test("a search that repeats what was found claims no more than it saw", async () => {
	searches = "repeat";
	const busy = Array.from({ length: 40 }, (_, index) => now - index * 60);
	chats = [
		{ id: "CBUSY", type: "public_channel", joined: true, read: now - DAY, at: busy },
		{ id: "CHIDDEN", type: "public_channel", joined: true, read: now - 4 * DAY, at: [now - 3 * DAY] },
	];
	const result = await findUnreads("xoxp-1", { types: "public_channel" });
	assert.deepEqual(result.notChecked, ["CHIDDEN"]);
	assert.equal(Date.parse(result.searchedBackTo.channels!) / 1000, now - 19 * 60);
	assert.equal(result.searchedBackTo.im, null);
});

test("a search Slack answers without having searched counts as none: the conversations are checked one by one", async () => {
	searches = "warn";
	chats = [{ id: "DNEW", type: "im", joined: true, read: now - DAY, at: [now - 60] }, ...quiet(3)];
	const result = await findUnreads("xoxp-1");
	assert.deepEqual(result.searchedBackTo, { im: null, mpim: null, channels: null });
	assert.deepEqual(
		result.unread.map(({ id }) => id),
		["DNEW"],
	);
	assert.equal(result.scanned, 13);
	assert.deepEqual(result.notChecked, []);
});

test("only the types asked for are searched: public channels use up none of a private one's searches", async () => {
	const loud = Array.from({ length: 40 }, (_, index) => ({
		id: `CLOUD${index}`,
		type: "public_channel",
		joined: true,
		read: 0,
		at: Array.from({ length: 30 }, (_, at) => now - index * 60 - at),
	}));
	chats = [
		...loud,
		{ id: "CQUIETER", type: "private_channel", joined: true, read: now - 4 * DAY, at: [now - 3 * DAY] },
		{ id: "DNEW", type: "im", joined: true, read: now - 4 * DAY, at: [now - 3 * DAY] },
		{ id: "GNEW", type: "mpim", joined: true, read: now - 4 * DAY, at: [now - 3 * DAY] },
	];
	const one = await findUnreads("xoxp-1", { types: "private_channel" });
	assert.deepEqual(
		one.unread.map(({ id }) => id),
		["CQUIETER"],
	);
	assert.deepEqual(one.notChecked, []);
	const groups = await findUnreads("xoxp-1", { types: "mpim" });
	assert.deepEqual(
		groups.unread.map(({ id }) => id),
		["GNEW"],
	);
	assert.equal(groups.searchedBackTo.im, null);
});

test("archived conversations are searched when asked for", async () => {
	const old = { type: "public_channel", joined: true, read: now - 4 * DAY, at: [now - 3 * DAY] };
	chats = [{ ...old, id: "CARCHIVED", archived: true }, ...quiet(1)];
	const without = await findUnreads("xoxp-1");
	assert.deepEqual(without.unread, []);
	assert.ok(!without.notChecked.includes("CARCHIVED"));
	const result = await findUnreads("xoxp-1", { excludeArchived: false });
	assert.deepEqual(
		result.unread.map(({ id }) => id),
		["CARCHIVED"],
	);
});

test("Slack listing only some conversations in time, those are told, and that there are more", async () => {
	pages = 1;
	chats = [{ id: "DNEW", type: "im", joined: true, read: now - DAY, at: [now - 60] }, ...quiet(75)];
	const result = await findUnreads("xoxp-1", { ms: 1_500 });
	assert.equal(result.listedAll, false);
	assert.equal(result.scanned + result.notChecked.length, 200);
	assert.deepEqual(
		result.unread.map(({ id }) => id),
		["DNEW"],
	);
	// What was searched may be in the rest: no kind is claimed whole.
	assert.deepEqual(result.searchedBackTo, { im: null, mpim: null, channels: null });
	pages = Number.POSITIVE_INFINITY;
	assert.equal((await findUnreads("xoxp-1")).listedAll, true);
});

test("messages are asked for of unread conversations alone, and Slack refusing them holds up no other check", async () => {
	histories = 5;
	const active = (id: string, index: number, read: number) => {
		return { id: `${id}${index}`, type: "public_channel", joined: true, read, at: [now - 60 - index * 60] };
	};
	const unread = Array.from({ length: 9 }, (_, index) => active("CNEW", index, now - DAY));
	const read = Array.from({ length: 30 }, (_, index) => active("CREAD", index, now - 60 - index * 60));
	chats = [...read, ...unread];
	const result = await findUnreads("xoxp-1", { ms: 1_500 });
	assert.equal(result.scanned, 39);
	assert.deepEqual(result.notChecked, []);
	assert.deepEqual(result.errors, []);
	assert.deepEqual(result.unread.map(({ id }) => id).sort(), unread.map(({ id }) => id).sort());
	const [told, untold] = [true, false].map((some) =>
		result.unread.filter((each) => each.unreadMessages.length > 0 === some),
	);
	assert.equal(told!.length, 5);
	assert.ok(untold!.every(({ hasMore }) => hasMore));
});

test("an unread conversation is told also when Slack goes on refusing its messages before the time is up", async () => {
	histories = 0;
	retryAfter = "0";
	chats = [{ id: "CNEW", type: "public_channel", joined: true, read: now - DAY, at: [now - 60] }];
	const result = await findUnreads("xoxp-1", { ms: 20_000 });
	assert.deepEqual(
		result.unread.map(({ id, unreadMessages, hasMore }) => ({ id, unreadMessages, hasMore })),
		[{ id: "CNEW", unreadMessages: [], hasMore: true }],
	);
	assert.deepEqual(result.errors, []);
});

test("no conversation last active before the days asked for is checked", async () => {
	const at = (id: string, days: number) => {
		return { id, type: "public_channel", joined: true, read: now - 9 * DAY, at: [now - days * DAY] };
	};
	chats = [at("CTODAY", 0.5), at("CBEFORE", 2)];
	const result = await findUnreads("xoxp-1", { days: 1 });
	assert.deepEqual(
		result.unread.map(({ id }) => id),
		["CTODAY"],
	);
	assert.deepEqual(result.notChecked, ["CBEFORE"]);
});

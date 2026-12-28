// Source-side snapshots. Never submit, configure or acquire a lasting watch on the inspected conversation.
import { readdir, stat } from "node:fs/promises";
// machine-paths: only the source worker’s own store, not a workspace file.
import { basename, join } from "node:path";
import { type Context, invalid } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	AgentDoc,
	type ContextView,
	type Conversation,
	type ConversationRecord,
	type EntryId,
	type EntryRecord,
	getCurrentSystemMessage,
	getCurrentSystemPrompt,
	type Harness,
	InboxDoc,
	LiveDoc,
	ProviderDoc,
	ROOT_CONVERSATION_ID,
	UsageDoc,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { Query } from "./inspect-contract.ts";
import {
	argsOf,
	callsOf,
	clip,
	estimate,
	failureOf,
	nestedOf,
	row,
	size,
	textOf,
	textsOf,
	thoughtOf,
	toolSize,
} from "./steps.ts";

/** What is read: a live session's open harness, or an archived one's copy, which runs nothing. */
export type Source = {
	readonly durable: Harness;
	/** The session's own folder: its store lives in it. */
	readonly dir: string;
	/** An archived session's conversations. */
	readonly records?: (ctx: Context) => Promise<readonly ConversationRecord[]>;
	readonly live?: {
		readonly open: OpenHarness;
		readonly settings: Extract<SessionSettings, { known: true }>;
		readonly runSettings: unknown;
	};
};
/** The conversation a query is about: an archived session's own choice of a main one is not in its record. */
export const conversationOf = (source: Source, q: Query) =>
	q.conversation ?? source.live?.settings.main ?? conversationKey(ROOT_CONVERSATION_ID);

/** The most entries one call goes through, and about how much it collects. */
const SCAN = 1024;
const COLLECT = 24_000;

/** Entries of `thread` after `q.after` and before `q.before`, newest first unless asked. */
async function* entriesOf(
	thread: Conversation,
	q: { readonly before?: number; readonly after?: number; readonly order?: "newest" | "oldest" },
	ctx: Context,
): AsyncGenerator<EntryRecord, void> {
	let { before, after } = q;
	const oldest = q.order === "oldest";
	for (;;) {
		const range = {
			...(before === undefined ? {} : { maxEntryId: (before - 1) as EntryId }),
			...(after === undefined ? {} : { minEntryId: (after + 1) as EntryId }),
		};
		if (before !== undefined && before <= Math.max(1, (after ?? 0) + 1)) return;
		const order = oldest ? "ascending" : "descending";
		const page = await thread.entries({ order, ...range }, 32, undefined, ctx);
		yield* page.items;
		const last = page.items.at(-1);
		if (page.next === undefined || last === undefined) return;
		if (oldest) after = last.id;
		else before = last.id;
	}
}

/**
 * Collects what `find` makes of the entries `q` asks about, a bounded pass on the worker instead of sending every entry
 * to the model. `before` (`after`, oldest first) resumes right past the last entry gone through, found there or not.
 */
async function scan<T>(
	thread: Conversation,
	q: Query,
	limit: number,
	find: (e: EntryRecord) => readonly T[],
	ctx: Context,
) {
	const found: T[] = [];
	let scanned = 0;
	let chars = 0;
	let last: number | undefined;
	let more = false;
	for await (const e of entriesOf(thread, q, ctx)) {
		if (found.length >= limit || chars >= COLLECT || scanned >= SCAN) {
			more = true;
			break;
		}
		scanned++;
		last = e.id;
		for (const item of find(e)) {
			found.push(item);
			chars += JSON.stringify(item).length;
		}
	}
	const cursor = more ? last! : null;
	return { scanned, found, next: q.order === "oldest" ? { after: cursor } : { before: cursor } };
}

/** The assistant message that made call `call`, at or before entry `before`. */
async function madeBy(thread: Conversation, call: string, before: number, ctx: Context) {
	let scanned = 0;
	for await (const e of entriesOf(thread, { before }, ctx)) {
		for (const m of e.model ?? [])
			if (m.role === "assistant") {
				const made = callsOf(m).find((c) => c.id === call);
				if (made) return { entry: e.id, message: m, call: made };
			}
		// Its result follows a call closely: only other calls' results and queued input come between.
		if (++scanned >= 256) return undefined;
	}
	return undefined;
}

/** Flagged failures, each with the call that failed and what the agent said and thought when it made it. */
async function failures(thread: Conversation, q: Query, ctx: Context) {
	const { scanned, found, next } = await scan(
		thread,
		q,
		q.limit ?? 20,
		(e) =>
			(e.model ?? []).flatMap((m) => {
				const failure = m.role === "toolResult" ? failureOf(m) : undefined;
				return failure === undefined ? [] : [{ entry: e.id, ...failure }];
			}),
		ctx,
	);
	const traced = [];
	for (const failure of found) {
		const made = await madeBy(thread, failure.call, failure.entry, ctx);
		traced.push({
			...failure,
			...(made === undefined
				? {}
				: {
						calledAt: made.entry,
						args: clip(argsOf(made.call.arguments), 400),
						said: clip(textOf(made.message), 300) || undefined,
						thought: clip(thoughtOf(made.message), 300) || undefined,
					}),
		});
	}
	return { scanned, failures: traced, ...next };
}

/** Where any of `q.text` appears, ignoring case: in what was said, thought, called, returned or instructed. */
async function search(thread: Conversation, q: Query, ctx: Context) {
	const words = (q.text ?? []).filter((word) => word.trim() !== "");
	if (words.length === 0) throw invalid("args", 'search needs text: ["words to find", "or these"].');
	const { scanned, found, next } = await scan(
		thread,
		q,
		q.limit ?? 20,
		(e) =>
			(e.model ?? []).flatMap((m) =>
				textsOf(m).flatMap(({ where, text }) => {
					const lower = text.toLowerCase();
					const hits = words.flatMap((match) => {
						const at = lower.indexOf(match.toLowerCase());
						return at < 0 ? [] : [{ match, at }];
					});
					if (hits.length === 0) return [];
					const { at } = hits[0]!;
					const tool = m.role === "toolResult" ? m.toolName : undefined;
					const from = Math.max(0, at - 160);
					const excerpt = `${from > 0 ? "…" : ""}${clip(text.slice(from), 400)}`;
					return [{ entry: e.id, role: m.role, tool, where, matches: hits.map((h) => h.match), excerpt }];
				}),
			),
		ctx,
	);
	return { scanned, hits: found, ...next };
}

/**
 * How entry `q.at` came about: the call behind it with the agent's words and reasoning, what a person last asked, the
 * instructions in effect, and the steps before and after.
 */
async function around(thread: Conversation, q: Query, ctx: Context) {
	if (q.at === undefined) throw invalid("args", "around needs at (an entry ID from failures, search or trace).");
	const entry = await entryAt(thread, q.at, ctx);
	const near = Math.min(q.limit ?? 8, 30);
	const steps = async (range: { before?: number; after?: number }) => {
		const rows = [];
		const order = range.after === undefined ? "newest" : "oldest";
		for await (const e of entriesOf(thread, { ...range, order }, ctx)) {
			rows.push(row(e));
			if (rows.length >= near) break;
		}
		return rows;
	};
	const result = entry.model?.find((m) => m.role === "toolResult");
	const made = result && (await madeBy(thread, result.toolCallId, entry.id, ctx));
	let asked: { entry: number; text: string } | undefined;
	let scanned = 0;
	for await (const e of entriesOf(thread, { before: entry.id + 1 }, ctx)) {
		const input = INPUTS.has(e.kind) ? e.model?.find((m) => m.role === "user") : undefined;
		if (input) asked = { entry: e.id, text: clip(textOf(input), 3000) };
		if (asked || ++scanned >= SCAN) break;
	}
	const { sections, tools } = summary(await thread.context(ctx, { at: entry.id }));
	return {
		entry,
		calledBy: made && {
			entry: made.entry,
			tool: made.call.name,
			args: clip(argsOf(made.call.arguments), 6000),
			said: textOf(made.message),
			thought: clip(thoughtOf(made.message), 6000),
		},
		asked,
		instructions: Object.entries(sections).map(([name, text]) => ({ name, chars: text?.length ?? 0 })),
		tools: tools.map((t) => t.name),
		before: (await steps({ before: entry.id })).reverse(),
		after: await steps({ after: entry.id }),
	};
}

/** How a person's or another agent's words reach a conversation. */
const INPUTS = new Set(["pi.harness.input", "pi.user"]);

async function entryAt(thread: Conversation, at: number, ctx: Context): Promise<EntryRecord> {
	const id = at as EntryId;
	const entry = (await thread.entries({ minEntryId: id, maxEntryId: id }, 1, undefined, ctx)).items[0];
	if (!entry) throw invalid("args", `No entry ${at} in this conversation.`);
	return entry;
}

/** Every conversation the session holds, archived subagents' too. */
async function conversationsOf(source: Source, ctx: Context) {
	const settings = source.live?.settings;
	if (settings) {
		const others = Array.from(settings.conversations, ([conversation, s]) => ({
			conversation,
			name: s.name,
			model: s.model,
			archived: s.archived,
		}));
		const main = others.find((c) => c.conversation === settings.main);
		return [
			{ conversation: settings.main, model: settings.model, ...main, name: "main" },
			...others.filter((c) => c !== main),
		];
	}
	// Names and models are kept on the server while a session is live; its record has the conversations themselves.
	return (await source.records!(ctx)).map(({ id }) => ({
		conversation: conversationKey(id),
		name: id === ROOT_CONVERSATION_ID ? "main" : undefined,
		model: undefined,
		archived: undefined,
	}));
}

/** One conversation measured: time, money, calls, failures and how full its context got. */
async function measure(thread: Conversation, detail: boolean, ctx: Context) {
	const tools: Record<string, { calls: number; failed: number; ms: number }> = {};
	const models: Record<string, number> = {};
	const slow: { entry: number; call: string; tool: string; ms: number }[] = [];
	const total = { requests: 0, calls: 0, failed: 0, nestedFailed: 0, modelMs: 0, inputs: 0, compactions: 0, cost: 0 };
	const running: [number, number][] = [];
	let [first, last, answeredAt, waited, peak, output]: (number | undefined)[] = [];
	const args = new Map<string, string>();
	for await (const e of entriesOf(thread, { order: "oldest" }, ctx)) {
		// A fork's history begins with its parent's: that work is the parent's.
		if (e.conversationId !== thread.id) continue;
		if (e.kind === "pi.compaction" || e.kind === "pi.reset") total.compactions++;
		for (const m of e.model ?? []) {
			if (m.role === "system") continue;
			// An answer's time is its request's start; a tool result's is its end.
			first ??= m.timestamp;
			last = Math.max(last ?? 0, m.timestamp + (m.role === "assistant" ? (m.durationMs ?? 0) : 0));
			if (m.role === "user" && INPUTS.has(e.kind)) {
				total.inputs++;
				if (answeredAt !== undefined) waited = (waited ?? 0) + Math.max(0, m.timestamp - answeredAt);
				answeredAt = undefined;
			}
			if (m.role === "assistant") {
				total.requests++;
				total.modelMs += m.durationMs ?? 0;
				total.cost += m.usage.cost.total;
				output = (output ?? 0) + m.usage.output;
				peak = Math.max(peak ?? 0, m.usage.totalTokens);
				const model = `${m.model} ${m.thinkingLevel ?? ""}`.trim();
				models[model] = (models[model] ?? 0) + 1;
				if (callsOf(m).length === 0) answeredAt = m.timestamp + (m.durationMs ?? 0);
				if (detail) for (const c of callsOf(m)) args.set(c.id, clip(argsOf(c.arguments), 240));
			}
			if (m.role === "toolResult") {
				const ms = m.durationMs ?? 0;
				const failed = m.isError ? 1 : 0;
				total.calls++;
				total.failed += failed;
				total.nestedFailed += nestedOf(m).filter((c) => c.status === "error").length;
				tools[m.toolName] ??= { calls: 0, failed: 0, ms: 0 };
				const tool = tools[m.toolName]!;
				tool.calls++;
				tool.failed += failed;
				tool.ms += ms;
				running.push([m.timestamp - ms, m.timestamp]);
				slow.push({ entry: e.id, call: m.toolCallId, tool: m.toolName, ms });
				slow.sort((a, b) => b.ms - a.ms).splice(8);
			}
		}
	}
	// Tools that ran at once count once.
	let toolMs = 0;
	let until = 0;
	for (const [from, to] of running.sort((a, b) => a[0] - b[0])) {
		toolMs += Math.max(0, to - Math.max(from, until));
		until = Math.max(until, to);
	}
	return {
		startedAt: first,
		endedAt: last,
		elapsedMs: first === undefined ? 0 : last! - first,
		waitingForInputMs: waited ?? 0,
		toolMs,
		...total,
		outputTokens: output ?? 0,
		peakContextTokens: peak ?? 0,
		models,
		...(detail ? { tools, slowest: slow.map(({ call, ...s }) => ({ ...s, args: args.get(call) })) } : {}),
	};
}

function summary(view: ContextView) {
	const prompt = getCurrentSystemMessage(view.messages);
	const tools = prompt?.toolsAdded ?? [];
	const sections = prompt?.sections ?? {};
	const counts = {
		system: getCurrentSystemPrompt(view.messages).length,
		tools: tools.reduce((sum, t) => sum + toolSize(t), 0),
		user: 0,
		assistant: 0,
		toolResult: 0,
	};
	for (const m of view.messages) if (m.role !== "system") counts[m.role] += size(m);
	const last = view.messages.findLast((m) => m.role === "assistant");
	const sizes = Object.fromEntries(Object.entries(counts).map(([role, n]) => [role, estimate(n)]));
	return {
		prompt,
		tools,
		sections,
		stats: {
			head: view.head?.id ?? null,
			lastEntry: view.entries.at(-1)?.id ?? null,
			entries: view.entries.length,
			messages: view.messages.length,
			estimatedTokens: sizes,
			lastRequest: last && { model: last.model, at: last.timestamp, usage: last.usage },
		},
	};
}
function changes(a: Record<string, unknown>, b: Record<string, unknown>) {
	return {
		added: Object.keys(b).filter((k) => !Object.hasOwn(a, k)),
		removed: Object.keys(a).filter((k) => !Object.hasOwn(b, k)),
		changed: Object.keys(b).filter((k) => Object.hasOwn(a, k) && JSON.stringify(a[k]) !== JSON.stringify(b[k])),
	};
}

export async function snapshot(source: Source, q: Query, ctx: Context): Promise<unknown> {
	const { durable, live, dir } = source;
	const main = live?.settings.main ?? conversationOf(source, { view: "overview" });
	const thread = await durable.conversation(conversationId(conversationOf(source, q)), ctx);
	if (!thread) throw invalid("args", "Conversation not found. overview lists this session's conversations.");
	const id = thread.id;
	const asOf = (at?: number) => thread.context(ctx, at === undefined ? {} : { at: at as EntryId });
	// An archived session has no server rows: its record says what there is.
	switch (q.view === "agent" && !live ? "overview" : q.view) {
		case "overview": {
			const state = await durable.inspect(ctx);
			const files = await Promise.all(
				(await readdir(dir)).map(async (name) => ({ name, bytes: (await stat(join(dir, name))).size })),
			);
			return {
				session: basename(dir),
				main,
				model: live?.settings.model,
				location: live?.settings.location,
				conversations: await conversationsOf(source, ctx),
				scheduling: live && state.scheduling,
				active: live?.open.active.value ?? false,
				wakeAt: live?.open.deadline.value.wakeAt,
				tasks: state.tasks.length,
				submissions: state.submissions.length,
				process: live && {
					pid: process.pid,
					node: process.version,
					platform: process.platform,
					arch: process.arch,
					uptimeSeconds: process.uptime(),
					memory: process.memoryUsage(),
				},
				storage: { dir, files },
				runSettings: live?.runSettings,
			};
		}
		case "summary": {
			const conversations: ({ conversation: string; name?: string; archived?: true } & Awaited<
				ReturnType<typeof measure>
			>)[] = [];
			for (const { conversation, name, archived } of await conversationsOf(source, ctx)) {
				if (q.conversation !== undefined && conversation !== q.conversation) continue;
				const found = await durable.conversation(conversationId(conversation), ctx);
				const detail = conversation === conversationOf(source, q);
				if (found) conversations.push({ conversation, name, archived, ...(await measure(found, detail, ctx)) });
			}
			const sum = (of: (c: (typeof conversations)[number]) => number) =>
				conversations.reduce((n, c) => n + of(c), 0);
			return {
				all: {
					conversations: conversations.length,
					calls: sum((c) => c.calls),
					failed: sum((c) => c.failed),
					nestedFailed: sum((c) => c.nestedFailed),
					cost: sum((c) => c.cost),
				},
				conversations,
			};
		}
		case "tasks": {
			const graph = await durable.observeTaskGraph({ advance() {}, end() {} }, ctx);
			try {
				return { scheduler: await durable.inspect(ctx), graph: graph.value };
			} finally {
				graph.detach();
			}
		}
		case "usage":
			return { session: await durable.usage(ctx), conversation: await durable.snapshot(UsageDoc, id, ctx) };
		case "data": {
			const record = await durable.commit((tx) => tx.conversation(id), ctx);
			const docs = {
				"pi.agent": await durable.snapshot(AgentDoc, id, ctx),
				"pi.usage": await durable.snapshot(UsageDoc, id, ctx),
				"pi.provider": { initialized: (await durable.snapshot(ProviderDoc, id, ctx)) !== undefined },
				"pi.live": await durable.snapshot(LiveDoc, id, ctx),
				"pi.inbox": await durable.snapshot(InboxDoc, id, ctx),
			};
			return q.section ? (Object.entries(docs).find(([name]) => name === q.section) ?? null) : { record, docs };
		}
		case "entry": {
			if (q.entries) {
				const found = [];
				for (const at of q.entries)
					found.push(await entryAt(thread, at, ctx).catch((error: Error) => ({ id: at, missing: error.message })));
				return found;
			}
			if (q.at === undefined) throw invalid("args", "entry needs at or entries (entry IDs from trace).");
			return entryAt(thread, q.at, ctx);
		}
		case "search":
			return search(thread, q, ctx);
		case "around":
			return around(thread, q, ctx);
		case "failures":
			return failures(thread, q, ctx);
		case "trace": {
			const { found, next } = await scan(thread, q, q.limit ?? 14, (e) => [row(e)], ctx);
			return q.order === "oldest" ? { ...next, oldestFirst: found } : { ...next, newestFirst: found };
		}
		case "context": {
			const view = await asOf(q.at);
			const { stats } = summary(view);
			const rows = view.entries.flatMap((entry, i) =>
				(view.contributions[i] ?? []).map((m) => ({
					entry: entry.id,
					role: m.role,
					tool: m.role === "toolResult" ? m.toolName : undefined,
					textTokens: estimate(size(m)),
					images: typeof m.content === "string" ? 0 : m.content.filter((p) => p.type === "image").length,
				})),
			);
			return {
				...stats,
				note: "Estimates use 4 characters per token, excluding image bytes. The last request's usage is provider-reported.",
				largestNonSystemMessages: rows
					.filter((r) => r.role !== "system")
					.sort((a, b) => b.textTokens - a.textTokens)
					.slice(0, 10),
				byEntry: rows,
			};
		}
		case "diff": {
			if (!q.from) throw invalid("args", "diff needs from (an earlier entry ID); at defaults to now.");
			const a = summary(await asOf(q.from)),
				b = summary(await asOf(q.at));
			const tools = (s: typeof a) => Object.fromEntries(s.tools.map((t) => [t.name, t]));
			return {
				before: a.stats,
				after: b.stats,
				sections: changes(a.sections, b.sections),
				tools: changes(tools(a), tools(b)),
				baseChanged: a.prompt?.content !== b.prompt?.content,
			};
		}
		case "prompt": {
			const view = await asOf(q.at);
			const { prompt, sections, tools, stats } = summary(view);
			if (q.section)
				return (
					Object.entries(sections).find(([name]) => name === q.section) ??
					tools.find((t) => t.name === q.section) ??
					null
				);
			// What is installed now: an archived session has nothing installed.
			const agent = live && (await thread.agent(ctx));
			return {
				systemEntries: view.entries
					.filter((_, i) => view.contributions[i]?.some((m) => m.role === "system"))
					.map((e) => e.id),
				estimatedTokens: stats.estimatedTokens,
				sections: Object.entries(sections).map(([name, text]) => ({ name, tokens: estimate(text?.length ?? 0) })),
				tools: tools.map((t) => ({ name: t.name, tokens: estimate(toolSize(t)) })),
				resolvedNow: agent && {
					model: agent.model && { provider: agent.model.provider, modelId: agent.model.modelId },
					thinkingLevel: agent.thinkingLevel,
					cwd: agent.cwd,
					maxTurns: agent.maxTurns,
					compaction: agent.compaction,
					extensions: agent.extensions.map((e) => ({
						name: e.name,
						namespace: e.namespace?.name,
						tasks: e.tasks?.map((t) => t.definition.name),
						sections: e.sections?.map((s) => s.key),
						tools: e.tools?.map((t) => t.name),
						hooks: e.hooks?.map((h) => ({ task: h.task, handlers: Object.keys(h.handlers) })),
					})),
					sections: agent.sections.map((s) => s.key),
					offered: agent.tools.map((t) => t.name),
					callable: agent.callable.map((t) => t.name),
					instructions: agent.instructions,
				},
				base: prompt?.content,
				sectionText: sections,
				declarations: tools,
			};
		}
		case "agent":
			throw invalid("args", "Agent rows are read on the server.");
	}
}

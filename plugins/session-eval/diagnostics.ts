// Source-side snapshots. Never submit, configure or acquire a lasting watch on the inspected conversation.
import { readdir, stat } from "node:fs/promises";
// machine-paths: only the source worker’s own store, not a workspace file.
import { join } from "node:path";
import { type Context, invalid } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import {
	AgentDoc,
	type ContextView,
	type Conversation,
	type EntryId,
	getCurrentSystemMessage,
	getCurrentSystemPrompt,
	InboxDoc,
	LiveDoc,
	type Message,
	ProviderDoc,
	type ToolResultMessage,
	UsageDoc,
	type WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { Query } from "./inspect-contract.ts";

function textOf(m: Message) {
	if (typeof m.content === "string") return m.content;
	return m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
}
const estimate = (n: number) => Math.ceil(n / 4);
function toolSize(tool: { description: string; parameters: unknown }) {
	return tool.description.length + JSON.stringify(tool.parameters).length;
}
function size(m: Message) {
	if (m.role === "system")
		return (
			textOf(m).length +
			Object.values(m.sections ?? {}).reduce((sum, text) => sum + (text?.length ?? 0), 0) +
			(m.toolsAdded ?? []).reduce((sum, t) => sum + toolSize(t), 0)
		);
	if (m.role === "assistant")
		return m.content.reduce(
			(n, p) =>
				n +
				(p.type === "thinking"
					? p.thinking.length
					: p.type === "toolCall"
						? JSON.stringify(p.arguments).length
						: p.text.length),
			0,
		);
	return textOf(m).length;
}
function step(m: Message) {
	const base = { role: m.role, at: m.timestamp, chars: size(m) };
	if (m.role === "system")
		return {
			...base,
			sections: Object.entries(m.sections ?? {})
				.filter(([, v]) => v !== null)
				.map(([k]) => k),
			sectionsRemoved: Object.entries(m.sections ?? {})
				.filter(([, v]) => v === null)
				.map(([k]) => k),
			toolsAdded: m.toolsAdded?.map((t) => t.name),
			toolsRemoved: m.toolsRemoved?.map((t) => t.name),
		};
	const preview = textOf(m).slice(0, 220);
	const images = typeof m.content === "string" ? 0 : m.content.filter((p) => p.type === "image").length;
	if (m.role === "assistant")
		return {
			...base,
			model: m.model,
			provider: m.provider,
			responseModel: m.responseModel,
			api: m.api,
			thinkingLevel: m.thinkingLevel,
			thinkingChars: m.content.reduce((n, p) => n + (p.type === "thinking" ? p.thinking.length : 0), 0),
			ms: m.durationMs,
			stop: m.stopReason,
			error: m.errorMessage,
			calls: m.content
				.filter((p) => p.type === "toolCall")
				.map((p) => ({ id: p.id, tool: p.name, argumentBytes: Buffer.byteLength(JSON.stringify(p.arguments)) })),
			usage: m.usage,
			preview,
		};
	if (m.role === "toolResult")
		return {
			...base,
			tool: m.toolName,
			call: m.toolCallId,
			ms: m.durationMs,
			error: m.isError,
			nested:
				m.nestedCalls?.calls.map((c) => ({ name: c.name, status: c.status, ms: c.durationMs, error: c.error })) ??
				(m.details as { calls?: unknown } | undefined)?.calls,
			nestedComplete: m.nestedCalls?.complete,
			images,
			preview,
		};
	return { ...base, images, preview };
}

// Code Mode records scripts' calls in details.calls; other tools can use nestedCalls. Even a successful
// outer call can contain failed calls. Don't guess from words like "error" in successful output.
function failureOf(m: ToolResultMessage) {
	type Call = { name: string; status: string; error?: string };
	const script = m.toolName === "codemode" ? (m.details as { calls?: Call[] } | undefined)?.calls : undefined;
	const calls: readonly Call[] = m.nestedCalls?.calls ?? (Array.isArray(script) ? script : []);
	const nested = calls.filter((c) => c?.status === "error");
	if (!m.isError && !nested.length) return;
	const output = textOf(m).trim();
	return {
		tool: m.toolName,
		call: m.toolCallId,
		at: m.timestamp,
		error: m.isError,
		// Shell exit codes and the final exception are often at the end of long output.
		excerpt: output.length <= 440 ? output : `${output.slice(0, 160)} … ${output.slice(-280)}`,
		nestedErrors: nested.length,
		nested: nested
			.slice(0, 4)
			.map((c) => ({ tool: c.name, error: typeof c.error === "string" ? c.error.slice(0, 180) : undefined })),
	};
}

// One bounded, cancellable pass on the source worker instead of sending every intervening trace page
// to the model. Resume strictly before the last entry examined, even when that entry wasn't a failure.
async function failures(thread: Conversation, q: Query, ctx: Context) {
	const failures = [];
	let before = q.before;
	let scanned = 0,
		chars = 0;
	for (;;) {
		const page = await thread.entries(
			{ order: "descending", ...(before === undefined ? {} : { maxEntryId: (before - 1) as EntryId }) },
			32,
			undefined,
			ctx,
		);
		for (const e of page.items) {
			scanned++;
			before = e.id;
			for (const m of e.model ?? []) {
				if (m.role !== "toolResult") continue;
				const item = failureOf(m);
				if (item) {
					failures.push({ entry: e.id, ...item });
					chars += JSON.stringify(item).length;
				}
			}
			if (failures.length >= (q.limit ?? 20) || chars >= 12000 || scanned >= 1024) {
				const more = e !== page.items.at(-1) || page.next !== undefined;
				return { scanned, failures, before: more ? before : null };
			}
		}
		if (page.next === undefined || !page.items.length) return { scanned, failures, before: null };
	}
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

export async function snapshot(
	open: OpenHarness,
	settings: Extract<SessionSettings, { known: true }>,
	runtime: WorkerRuntime,
	runSettings: unknown,
	q: Query,
	ctx: Context,
): Promise<unknown> {
	const key = q.conversation ?? settings.main;
	const { durable } = open;
	const thread = await durable.conversation(conversationId(key), ctx);
	if (!thread) throw invalid("args", "Conversation not found.");
	const id = thread.id;
	const asOf = (at?: number) => thread.context(ctx, at === undefined ? {} : { at: at as EntryId });
	switch (q.view) {
		case "overview": {
			const state = await durable.inspect(ctx);
			const { dir } = runtime;
			const files = await Promise.all(
				(await readdir(dir)).map(async (name) => ({ name, bytes: (await stat(join(dir, name))).size })),
			);
			return {
				session: runtime.session,
				main: settings.main,
				model: settings.model,
				location: settings.location,
				conversations: Array.from(settings.conversations, ([conversation, s]) => ({
					conversation,
					name: s.name,
					model: s.model,
					archived: s.archived,
				})),
				scheduling: state.scheduling,
				active: open.active.value,
				wakeAt: open.deadline.value.wakeAt,
				tasks: state.tasks.length,
				submissions: state.submissions.length,
				process: {
					pid: process.pid,
					node: process.version,
					platform: process.platform,
					arch: process.arch,
					uptimeSeconds: process.uptime(),
					memory: process.memoryUsage(),
				},
				storage: { dir, files },
				runSettings,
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
			if (q.at === undefined) throw invalid("args", "entry needs at (an entry ID from trace).");
			const at = q.at as EntryId;
			const entry = (await thread.entries({ minEntryId: at, maxEntryId: at }, 1, undefined, ctx)).items[0];
			if (!entry) throw invalid("args", "No such entry in this conversation.");
			return entry;
		}
		case "failures":
			return failures(thread, q, ctx);
		case "trace": {
			const page = await thread.entries(
				{ order: "descending", ...(q.before === undefined ? {} : { maxEntryId: (q.before - 1) as EntryId }) },
				q.limit ?? 14,
				undefined,
				ctx,
			);
			return {
				before: page.next ? page.items.at(-1)?.id : null,
				newestFirst: page.items.map((e) => ({
					entry: e.id,
					kind: e.kind,
					task: e.byTaskId,
					dataBytes: e.data === undefined ? 0 : Buffer.byteLength(JSON.stringify(e.data)),
					head: e.head,
					messages: e.model?.map(step),
				})),
			};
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
			const agent = await thread.agent(ctx);
			return {
				systemEntries: view.entries
					.filter((_, i) => view.contributions[i]?.some((m) => m.role === "system"))
					.map((e) => e.id),
				estimatedTokens: stats.estimatedTokens,
				sections: Object.entries(sections).map(([name, text]) => ({ name, tokens: estimate(text?.length ?? 0) })),
				tools: tools.map((t) => ({ name: t.name, tokens: estimate(toolSize(t)) })),
				resolvedNow: {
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

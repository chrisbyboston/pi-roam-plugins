// Deterministic server E2E tests for Session Inspector on a stand-in provider:
// - Authorization (owner, viewer denied, editor on live vs Admin required on archived, private-only Diagnostics)
// - Source isolation, system-entry delta replay, search/trace/around/entry/failures/summary views
// - Archived subagents, forked subagent accounting, archived-session private SQLite copy & byte-for-byte preservation
// - Real `inspect_session` and `codemode` tool calls executed through Pi Roam's worker pipeline and verified on
//   the captured tool-result turn sent back to the stand-in provider
// Real-model judgment (whether a model calls `inspect_session` unprompted across compaction) lives in
// `inspect.eval.test.ts` and `evals/run.ts`.

import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	callerKeyOf,
	BACKGROUND_CONTEXT as ctx,
	type PersonId,
	type SessionId,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, type AgentThingId, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import type { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	addTo,
	answered,
	entriesOf,
	makeChat,
	ownerOf,
	piOf,
	plugins,
	readChat,
	wordsOf,
} from "../../../test-support/chats.ts";
import { type CapturedRequest, standInProvider } from "../../../test-support/stand-in-provider.ts";
import { FixtureWorker } from "../../../test-support/subagent-fixture/contract.ts";
import { ForkWorker } from "../../fork-chat/contract.ts";
import { ArchivedStores } from "../archived-store.ts";
import { snapshot } from "../diagnostics.ts";
import { Diagnostics, Inspector, InspectWorker, type Query } from "../inspect-contract.ts";

/** Returns the text content of the newest tool message in `req`, or `undefined` if the last message is not a tool result. */
function lastToolResult(req: CapturedRequest): string | undefined {
	const last = req.messages.at(-1);
	if (last?.role !== "tool") return undefined;
	return typeof last.content === "string" ? last.content : JSON.stringify(last.content);
}

test("private inspection: authorization, source isolation, live snapshots, normal tools, reuse", async () => {
	const toolResults: string[] = [];
	const provider = await standInProvider({
		models: [{ id: "mock-inspector", reasoning: true, thinking: "low" }],
		answer: (req) => {
			const toolOut = lastToolResult(req);
			if (toolOut !== undefined) {
				toolResults.push(toolOut);
				return `Observed: ${toolOut.slice(0, 120)}`;
			}
			// First turn of each question calls the real `inspect_session` tool so the full pipeline runs end-to-end.
			return { toolCalls: [{ name: "inspect_session", arguments: { view: "trace", limit: 20 } }] };
		},
	});
	const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "session-eval") }, ctx);
	try {
		const [model] = await provider.addTo(server);
		const owner = await ownerOf(server);
		const source = await makeChat(server, "Importer", model!, [
			{ user: "Run the import." },
			{ tool: "bash", args: { command: "npm test" }, result: "Import failed: missing field blueberry-407" },
			{ assistant: "It worked.", thinking: "thinking-408" },
		]);
		const before = await readChat(server, source);
		// Real system-entry deltas in a different session: the first prompt must remain inspectable and
		// the live diff must use replay, not a fresh render of this test worker's own prompt.
		const comparison = await makeChat(server, "Prompt comparison", model!, [{ user: "First question" }]);
		await server.host.root(async (root) => {
			const seed = await root.get(ForkWorker, { session: comparison });
			const { added } = await seed.seedPage(
				{
					idMap: [],
					entries: [
						{
							oldId: before[0]!.oldId,
							kind: "pi.system",
							model: [
								{
									role: "system",
									timestamp: 100,
									content: "",
									sections: { guide: "original guide", older: "old text" },
									toolsAdded: [{ name: "old_tool", description: "Old", parameters: { type: "object" } }],
								},
							],
						},
						{
							oldId: before[1]!.oldId,
							kind: "pi.system",
							model: [
								{
									role: "system",
									timestamp: 200,
									content: "",
									sections: { guide: "revised guide", older: null, newer: "new text" },
									toolsRemoved: [{ name: "old_tool" }],
								},
							],
						},
					],
				},
				root,
			);
			const worker = await root.get(InspectWorker, { session: comparison });
			const at = added[0]!.newId;
			const previous = JSON.parse(await worker.read({ view: "prompt", at, section: "guide" }, root)).result;
			assert.deepEqual(previous, ["guide", "original guide"]);
			const diff = JSON.parse(await worker.read({ view: "diff", from: at }, root)).result;
			assert.deepEqual(diff.sections, { added: ["newer"], removed: ["older"], changed: ["guide"] });
			assert.deepEqual(diff.tools.removed, ["old_tool"]);
			const trace = JSON.parse(await worker.read({ view: "trace", limit: 1 }, root)).result;
			const older = JSON.parse(await worker.read({ view: "trace", limit: 1, before: trace.before }, root)).result;
			assert.equal(older.newestFirst[0].entry, at);
		}, ctx);
		const viewer = await server.client(
			{ kind: "person", person: "00000000-0000-4000-8000-000000000001" as PersonId, name: "Viewer" },
			ctx,
		);
		const first = {
			source,
			model: model!,
			text: "Use trace to identify why the import failed.",
			request: "first",
		};
		await viewer.root(async (c) => {
			const api = await c.get(Inspector, {});
			await assert.rejects(() => api.find({ source }, c));
			await assert.rejects(() => api.ask(first, c));
			await assert.rejects(() => c.get(Diagnostics, {}));
		}, ctx);
		const client = await server.client({ kind: "person", person: owner, name: "Owner" }, ctx);
		await client.root(async (c) => {
			const api = await c.get(Inspector, {});
			assert.equal(await api.find({ source }, c), null);
			await assert.rejects(() => c.get(InspectWorker, { session: source }));
			const [inspector, retry] = await Promise.all([api.ask(first, c), api.ask(first, c)]);
			assert.notEqual(inspector, source);
			assert.equal(inspector, retry);
			assert.equal(await api.find({ source }, c), inspector);
			const info = (await c.get(Workspace, { workspace: inspector })).info.value;
			assert.ok(info.present && info.private);
			await server.host.root(async (root) => {
				const worker = await root.get(InspectWorker, { session: source });
				for (const view of [
					"overview",
					"prompt",
					"trace",
					"tasks",
					"context",
					"data",
					"usage",
					"diff",
					"entry",
				] as const) {
					const json = await worker.read({ view, at: before.at(-1)!.oldId, from: before[0]!.oldId }, root);
					assert.equal(JSON.parse(json).view, view);
					// The reasoning, which Session Info shows too: why the agent did what it did.
					if (view === "entry" || view === "trace") assert.ok(json.includes("thinking-408"));
				}
				await assert.rejects(() => worker.read({ view: "entry", at: 400 }, root));
			}, ctx);
			await answered(server, inspector);
			assert.equal(toolResults.length, 1, "inspect_session tool ran and returned real trace");
			assert.match(toolResults[0]!, /blueberry-407/);
			assert.match(toolResults[0]!, /thinking-408/);

			const history = await readChat(server, inspector);
			assert.equal(wordsOf(history.filter((e) => e.kind === "pi.harness.input")).length, 1);
			const [system] = history.find((e) => e.kind === "pi.system")!.model as [{ toolsAdded: { name: string }[] }];
			const tools = system.toolsAdded.map((t) => t.name);
			for (const name of ["inspect_session", "bash", "edit", "codemode"]) assert.ok(tools.includes(name), name);
			assert.deepEqual(await readChat(server, source), before);

			await addTo(server, source, [{ user: "Progress: marker banana-821" }]);
			const updated = await readChat(server, source);
			// Let the worker exit before the follow-up, so persistence is exercised too.
			for (let i = 0; i < 80 && (await server.workers(ctx))[inspector]; i++) await sleep(100);
			assert.equal((await server.workers(ctx))[inspector], undefined);

			assert.equal(
				await api.ask({ ...first, request: "again", text: "Reread the trace for the new progress marker." }, c),
				inspector,
			);
			await answered(server, inspector);
			assert.equal(toolResults.length, 2, "reused inspector ran inspect_session after worker restart");
			assert.match(toolResults[1]!, /banana-821/);

			// Exercise the same server method independently of which views the model chose. Merely
			// having a worker or having been an inspector before sharing is not enough.
			const agentView = (session: SessionId) =>
				server.host.root(async (root) => (await root.get(Diagnostics, {})).read({ view: "agent" }, root), ctx, {
					principal: { kind: "worker", session },
				});
			const answer2 = await agentView(inspector);
			assert.ok("json" in answer2);
			const live = JSON.parse(answer2.json);
			assert.ok(live.conversations.some((row: { conversation: string }) => row.conversation === live.main));
			assert.ok(Array.isArray(live.settings));
			await assert.rejects(() => agentView(source), /No active private inspection/);
			const here = await c.get(Workspace, { workspace: inspector });
			await withTicks(here, "share")!.setPrivate({ private: false }, c);
			await assert.rejects(() => agentView(inspector), /No active private inspection/);
			assert.equal(await api.find({ source }, c), null);
			assert.deepEqual(await readChat(server, source), updated);
		}, ctx);
		assert.deepEqual(server.errors, []);
	} finally {
		if (server.errors.length) console.error(server.errors);
		await server.close(ctx);
		provider.close();
	}
});

test("root causes: the call, reasoning and instructions behind a failure, and where a wrong value began", async () => {
	const provider = await standInProvider("ok");
	const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "session-eval") }, ctx);
	try {
		const [model] = await provider.addTo(server);
		const long = "x".repeat(40_000);
		const source = await makeChat(server, "Deploy", model!, [
			{ user: "Deploy the site." },
			{ tool: "read", args: { path: "docs/deploy.md" }, result: "Deploy to host Harbor-Old, port 22." },
			{ assistant: "I'll use the documented host.", thinking: "docs say harbor-old" },
			{ tool: "bash", args: { command: "ssh harbor-old deploy" }, result: "Could not resolve hostname" },
			{ assistant: long },
			{ user: "Try again." },
		]);
		await server.host.root(async (root) => {
			const worker = await root.get(InspectWorker, { session: source });
			const read = async (q: Query) => JSON.parse(await worker.read(q, root)).result;
			// Oldest first: the doc, not the command that failed, is where the host comes from.
			const { hits } = await read({ view: "search", text: ["HARBOR-OLD", "nothing"], order: "oldest" });
			assert.deepEqual(
				hits.map((h: { where: string }) => h.where),
				["text", "reasoning", "arguments of bash"],
			);
			assert.deepEqual(hits[0].matches, ["HARBOR-OLD"]);
			// Paged either way, search finds the same.
			for (const order of ["oldest", "newest"] as const) {
				const paged = [];
				let at: number | null | undefined;
				do {
					const page = await read({
						view: "search",
						text: ["harbor-old"],
						order,
						limit: 1,
						...(at ? { [order === "oldest" ? "after" : "before"]: at } : {}),
					});
					paged.push(...page.hits.map((h: { entry: number }) => h.entry));
					at = order === "oldest" ? page.after : page.before;
				} while (at !== null);
				const expected = hits.map((h: { entry: number }) => h.entry);
				assert.deepEqual(paged, order === "oldest" ? expected : expected.reverse());
			}
			await assert.rejects(() => read({ view: "search" }), /needs text/);

			const trace = await read({ view: "trace", limit: 100, order: "oldest" });
			const ids = trace.oldestFirst.map((e: { entry: number }) => e.entry);
			assert.equal(trace.after, null);
			// The command itself, so nobody opens every entry to see what ran.
			assert.match(JSON.stringify(trace), /ssh harbor-old deploy/);
			// What is new since an entry, and nothing before it.
			const since = await read({ view: "trace", after: ids.at(-3), limit: 100 });
			assert.deepEqual(
				since.newestFirst.map((e: { entry: number }) => e.entry),
				ids.slice(-2).reverse(),
			);
			assert.deepEqual((await read({ view: "trace", after: ids.at(-1) })).newestFirst, []);

			const failed = hits[2].entry + 1;
			const behind = await read({ view: "around", at: failed, limit: 2 });
			assert.equal(behind.calledBy.args, "ssh harbor-old deploy");
			assert.equal(behind.asked.text, "Deploy the site.");
			assert.deepEqual(
				[...behind.before, ...behind.after].map((e: { entry: number }) => e.entry),
				[failed - 2, failed - 1, failed + 1, failed + 2],
			);

			const several = await read({ view: "entry", entries: [ids[0], 9999, failed] });
			assert.deepEqual(
				several.map((e: { id: number; missing?: string }) => [e.id, e.missing !== undefined]),
				[
					[ids[0], false],
					[9999, true],
					[failed, false],
				],
			);
			// Whole, however large.
			assert.equal((await read({ view: "entry", at: failed + 1 })).model[0].content[0].text, long);
		}, ctx);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(ctx);
		provider.close();
	}
});

test("archived: subagents and the session itself stay readable, unchanged, by an Admin", async () => {
	let subagentConversation: ConversationKey | undefined;
	const archivedToolResults: string[] = [];
	const provider = await standInProvider({
		models: [{ id: "mock-archive", reasoning: true, thinking: "low" }],
		answer: (req) => {
			const toolOut = lastToolResult(req);
			if (toolOut !== undefined) {
				archivedToolResults.push(toolOut);
				return "done";
			}
			if (req.raw.includes("Which key expired?") && subagentConversation !== undefined) {
				return {
					toolCalls: [
						{ name: "inspect_session", arguments: { view: "failures", conversation: subagentConversation } },
					],
				};
			}
			return "ready";
		},
	});
	const fixture = join(import.meta.dirname, "../../../test-support/subagent-fixture");
	const names = plugins("answer-actions", "fork-chat", "session-eval");
	const server = await testServer({ plugins: [...names, fixture] }, ctx);
	try {
		const [model] = await provider.addTo(server);
		const owner = await ownerOf(server);
		const pi = await piOf(server);
		const source = await makeChat(server, "Release", model!, [
			{ user: "Release it." },
			{ assistant: "Released.", thinking: "checked by the helper" },
		]);
		const by = { kind: "person", person: owner } as const;
		const { subagent, dir } = await server.host.root(async (root) => {
			const conversation = await (await root.get(FixtureWorker, { session: source })).makeConversation({}, root);
			const access = await root.get(SessionAccess, { session: source, callerKey: callerKeyOf(by) });
			const thing = access.answer.value!.agentThing as AgentThingId;
			const agent = await root.get(AgentKind.contract, { workspace: source, thing });
			const own = { model: model!, location: agent.location.value };
			await withTicks(agent, "spawn")!.addAgent({ conversation, name: "helper", ...own }, root);
			await withTicks(agent, "archive")!.archiveAgent({ conversation, archived: true }, root);
			const worker = await root.get(InspectWorker, { session: source });
			const overview = JSON.parse(await worker.read({ view: "overview" }, root)).result;
			return { subagent: conversation, dir: overview.storage.dir as string };
		}, ctx);
		subagentConversation = subagent;
		const fixtureSteps = [{ tool: "bash", args: { command: "sign" }, result: "signing key plum-318 expired" }];
		const seeded = entriesOf(fixtureSteps);
		Object.assign((seeded[1]!.model as object[])[0]!, { isError: true });
		await server.host.root(async (root) => {
			const seed = await root.get(ForkWorker, { session: source });
			await seed.seedPage({ conversation: subagent, entries: seeded, idMap: [] }, root);
		}, ctx);

		const client = await server.client({ ...by, name: "Owner" }, ctx);
		const ask = { source, model: model!, request: "first", text: "Reply with just: ready" };
		const inspector = await client.root(async (c) => (await c.get(Inspector, {})).ask(ask, c), ctx);
		await answered(server, inspector);
		const readAs = (session: SessionId, q: Query) =>
			server.host.root(async (root) => (await root.get(Diagnostics, {})).read(q, root), ctx, {
				principal: { kind: "worker", session },
			});
		const read = (q: Query) => readAs(inspector, q);
		const live = await read({ view: "failures", conversation: subagent });
		assert.ok("json" in live && live.json.includes("plum-318"), "an archived subagent of a live session");
		const mainFailures = await read({ view: "failures" });
		assert.ok("json" in mainFailures && !mainFailures.json.includes("plum-318"), "main conversation stays separate");

		// A fork inherits main's history, whose work is main's: only its own answer counts, two seconds long.
		await server.host.root(async (root) => {
			const forkedAt = (await readChat(server, source)).at(-1)!.oldId;
			const conversation = await (await root.get(FixtureWorker, { session: source })).fork({ at: forkedAt }, root);
			const access = await root.get(SessionAccess, { session: source, callerKey: callerKeyOf(by) });
			const thing = access.answer.value!.agentThing as AgentThingId;
			const agent = await root.get(AgentKind.contract, { workspace: source, thing });
			const own = { model: model!, location: agent.location.value, forkedAt };
			await withTicks(agent, "spawn")!.addAgent({ conversation, name: "branch", ...own }, root);
			const answer = entriesOf([{ assistant: "Looked at it." }]);
			Object.assign((answer[0]!.model as object[])[0]!, { durationMs: 2000 });
			const seed = await root.get(ForkWorker, { session: source });
			await seed.seedPage({ conversation, entries: answer, idMap: [] }, root);
			const worker = await root.get(InspectWorker, { session: source });
			const { conversations } = JSON.parse(await worker.read({ view: "summary", conversation }, root)).result;
			assert.deepEqual([conversations[0].requests, conversations[0].elapsedMs], [1, 2000]);
		}, ctx);
		await assert.rejects(
			() => read({ view: "trace", conversation: "9999" as ConversationKey }),
			/No conversation|not found/,
		);
		const summary = await read({ view: "summary" });
		assert.ok("json" in summary);
		const { all, conversations } = JSON.parse(summary.json).result;
		assert.deepEqual([all.conversations, all.failed, all.calls], [3, 1, 1]);
		assert.deepEqual(
			Object.fromEntries(conversations.map((c: { name: string; failed: number }) => [c.name, c.failed])),
			{ main: 0, helper: 1, branch: 0 },
		);

		// Someone who made an inspector as an Editor of Pi, and has since kept only the session itself.
		const editor = "00000000-0000-4000-8000-000000000002" as PersonId;
		const party = { kind: "person", person: editor } as const;
		await server.host.root(async (c) => {
			await withTicks(await c.get(Workspace, { workspace: pi }), "share")!.setRole({ party, role: "editor" }, c);
		}, ctx);
		const other = await server.client({ ...party, name: "Editor" }, ctx);
		const others = await other.root(async (c) => (await c.get(Inspector, {})).ask(ask, c), ctx);
		await server.host.root(async (c) => {
			await withTicks(await c.get(Workspace, { workspace: source }), "share")!.setRole({ party, role: "editor" }, c);
			await withTicks(await c.get(Workspace, { workspace: others }), "share")!.setRole({ party, role: "editor" }, c);
			await withTicks(await c.get(Workspace, { workspace: pi }), "share")!.unsetRole({ party }, c);
		}, ctx);
		assert.ok("json" in (await readAs(others, { view: "trace" })), "an Editor of the live session reads it");
		// An Editor of Pi, who could restore the source, but only a Viewer in it.
		const lesser = { kind: "person", person: "00000000-0000-4000-8000-000000000003" as PersonId } as const;
		const give = (workspace: WorkspaceId, role: "editor" | "viewer") =>
			server.host.root(async (c) => {
				const at = withTicks(await c.get(Workspace, { workspace }), "share")!;
				await at.setRole({ party: lesser, role }, c);
			}, ctx);
		await give(pi, "editor");
		const third = await server.client({ ...lesser, name: "Viewer" }, ctx);
		const viewers = await third.root(async (c) => (await c.get(Inspector, {})).ask(ask, c), ctx);
		await give(source, "viewer");
		await assert.rejects(() => readAs(viewers, { view: "trace" }), /needs Editor/);

		const archive = (archived: boolean) =>
			client.root(async (c) => {
				const at = withTicks(await c.get(Workspace, { workspace: pi }), "move")!;
				await at.archiveWorkspace({ workspace: source, archived }, c);
			}, ctx);
		await archive(true);
		for (let i = 0; i < 100 && (await server.workers(ctx))[source]; i++) await sleep(100);
		assert.deepEqual(await read({ view: "failures" }), { archived: source });
		await assert.rejects(() => readAs(others, { view: "failures" }), /Only an Admin/);
		await assert.rejects(() => readAs(viewers, { view: "failures" }), /Only an Admin/);
		const store = join(dir, "store.sqlite");
		const before = await readFile(store);
		const folder = await mkdtemp(join(dirname(dir), "inspector-"));
		// Only the folder is asked of the runtime.
		const stores = new ArchivedStores({ dir: folder } as WorkerRuntime);
		try {
			const kept = (q: Query) =>
				stores.read(source, async (from) => JSON.parse(JSON.stringify(await snapshot(from, q, ctx))));
			assert.match(JSON.stringify(await kept({ view: "failures", conversation: subagent })), /plum-318/);
			assert.match(JSON.stringify(await kept({ view: "trace" })), /checked by the helper/);
			for (const view of ["overview", "agent", "prompt", "context", "tasks", "data", "usage", "summary"] as const)
				assert.ok(await kept({ view }), view);
			assert.equal((await kept({ view: "summary" })).all.failed, 1);
			assert.equal((await stat(join(folder, "inspected.sqlite"))).mode & 0o077, 0, "the copy is private");
		} finally {
			await stores.close();
		}
		assert.deepEqual(await readdir(folder), [], "the copy goes with its reader");
		await rm(folder, { recursive: true });
		assert.ok(before.equals(await readFile(store)), "the archived record is untouched");

		// The person's own question, end to end, once the source is gone from every list.
		await server.host.root(async (root) => {
			const author = { ...by, name: "Owner" };
			const text = `Use inspect_session with view failures and conversation "${subagent}". Which key expired?`;
			await (await root.get(SessionControl, { session: inspector })).send(
				{ text, author, requestId: "later" },
				root,
			);
		}, ctx);
		await answered(server, inspector);
		assert.equal(archivedToolResults.length, 1, "inspector read archived subagent through inspect_session tool");
		assert.match(archivedToolResults[0]!, /plum-318/);
		await archive(false);
		assert.ok("json" in (await read({ view: "failures", conversation: subagent })), "read live again once restored");
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(ctx);
		provider.close();
	}
});

test("long investigation: explicit failures across compaction and real Code Mode calls", async () => {
	const toolResults: string[] = [];
	const scriptCode =
		'const all=await tools.inspect_session({view:"trace",limit:100}); if (JSON.stringify(all).length < 20000) throw new Error("too small to prove anything"); return all.result.newestFirst[0].messages[0].preview;';
	const provider = await standInProvider({
		models: [{ id: "mock-investigator", reasoning: true, thinking: "low" }],
		answer: (req) => {
			const toolOut = lastToolResult(req);
			if (toolOut !== undefined) {
				toolResults.push(toolOut);
				return `Found: ${toolOut.slice(0, 120)}`;
			}
			if (req.raw.includes("Run Code Mode script")) {
				return { toolCalls: [{ name: "codemode", arguments: { code: scriptCode } }] };
			}
			return { toolCalls: [{ name: "inspect_session", arguments: { view: "failures" } }] };
		},
	});
	const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "session-eval") }, ctx);
	try {
		const [model] = await provider.addTo(server);
		const owner = await ownerOf(server);
		const source = await makeChat(server, "Build", model!, [{ user: "Compile the report." }]);
		const fixture = entriesOf([
			{
				tool: "bash",
				args: { command: "compile" },
				result: `${"building modules\n".repeat(100)}Missing required module cobalt-729. Command exited with code 1`,
			},
			...Array.from({ length: 260 }, () => ({ assistant: "working" })),
			{ summary: "report so far" },
			{ tool: "codemode", args: {}, result: "Recovered from a nested read failure" },
			...Array.from({ length: 280 }, () => ({ assistant: "working" })),
			{ tool: "bash", args: { command: "echo 'error'" }, result: "error count: 0" },
		]);
		const [bash, script] = fixture.filter((e) => e.kind === "pi.tool_result");
		Object.assign((bash!.model as object[])[0]!, { isError: true });
		Object.assign((script!.model as object[])[0]!, {
			details: {
				calls: [{ name: "read", id: 1, status: "error", error: "file apricot-612 not found" }],
			},
		});
		await server.host.root(async (root) => {
			const seed = await root.get(ForkWorker, { session: source });
			await seed.seedPage({ entries: fixture, idMap: [] }, root);
			const worker = await root.get(InspectWorker, { session: source });
			const scan = async (limit?: number, before?: number) =>
				JSON.parse(await worker.read({ view: "failures", limit, before }, root)).result;
			const all = await scan();
			assert.equal(all.scanned, fixture.length + 1);
			assert.equal(all.before, null);
			assert.equal(all.failures.length, 2);
			assert.equal(all.failures[0].error, false);
			assert.equal(all.failures[0].nested[0].tool, "read");
			assert.match(all.failures[1].excerpt, /cobalt-729/);
			assert.equal(all.failures[1].args, "compile");
			assert.equal(all.failures[1].calledAt, all.failures[1].entry - 1);
			const newer = await scan(1),
				older = await scan(10, newer.before);
			assert.deepEqual([...newer.failures, ...older.failures], all.failures);
			assert.equal(newer.scanned + older.scanned, all.scanned);
			assert.equal(older.before, null);
		}, ctx);
		const client = await server.client({ kind: "person", person: owner, name: "Owner" }, ctx);
		await client.root(async (c) => {
			const api = await c.get(Inspector, {});
			const inspector = await api.ask(
				{ source, model: model!, request: "failure-summary", text: "Which tools failed, and what caused it?" },
				c,
			);
			await answered(server, inspector);
			assert.equal(toolResults.length, 1);
			assert.match(toolResults[0]!, /cobalt-729/i);
			assert.match(toolResults[0]!, /apricot-612/i);

			await addTo(server, source, [{ user: "Updated marker: kiwi-901" }]);
			const count = (await readChat(server, inspector)).length;
			await api.ask({ source, model: model!, request: "script-check", text: "Run Code Mode script" }, c);
			await answered(server, inspector);
			assert.equal(toolResults.length, 2);
			assert.match(toolResults[1]!, /kiwi-901/);

			const results = (await readChat(server, inspector)).slice(count).filter((e) => e.kind === "pi.tool-result");
			const messages = results.flatMap(
				(e) =>
					e.model as {
						toolName: string;
						isError: boolean;
						details?: { calls: { name: string; status: string }[] };
					}[],
			);
			assert.ok(
				messages.some(
					(m) =>
						m.toolName === "codemode" &&
						!m.isError &&
						m.details?.calls.some((call) => call.name === "inspect_session" && call.status === "ok"),
				),
				"a script really called inspect_session",
			);
		}, ctx);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(ctx);
		provider.close();
	}
});

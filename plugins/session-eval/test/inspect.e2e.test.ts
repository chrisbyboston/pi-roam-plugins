import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as ctx,
	type PersonId,
	type SessionId,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import {
	addTo,
	answered,
	entriesOf,
	makeChat,
	ownerOf,
	plugins,
	readChat,
	wordsOf,
} from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";
import { ForkWorker } from "../../fork-chat/contract.ts";
import { evidence } from "../evidence.ts";
import { Diagnostics, Inspector, InspectWorker, PAGE } from "../inspect-contract.ts";

test("private inspection: authorization, source isolation, live snapshots, normal tools, reuse", async () => {
	const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "session-eval") }, ctx);
	try {
		const [model] = await realModels(server, [MODEL], ctx);
		const owner = await ownerOf(server);
		const source = await makeChat(server, "Importer", model!, [
			{ user: "Run the import." },
			{ tool: "bash", args: { command: "npm test" }, result: "Import failed: missing field blueberry-407" },
			{ assistant: "It worked.", thinking: "hidden-thinking-408" },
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
			text: "Use trace to identify why the import failed. Include the exact missing field and tool result entry ID. One sentence.",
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
					assert.ok(!json.includes("hidden-thinking-408"));
					assert.equal(JSON.parse(json).view, view);
				}
				await assert.rejects(() => worker.read({ view: "entry", at: 400 }, root));
			}, ctx);
			const answer = await answered(server, inspector);
			if (process.env.SHOW) console.log(answer);
			assert.match(answer, /blueberry-407/);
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
				await api.ask(
					{
						...first,
						request: "again",
						text: "Reread the trace. Quote the new progress marker only.",
					},
					c,
				),
				inspector,
			);
			assert.match(await answered(server, inspector), /banana-821/);
			// Exercise the same server method independently of which views the model chose. Merely
			// having a worker or having been an inspector before sharing is not enough.
			const agentView = (session: SessionId) =>
				server.host.root(async (root) => (await root.get(Diagnostics, {})).read({ view: "agent" }, root), ctx, {
					principal: { kind: "worker", session },
				});
			const live = JSON.parse(await agentView(inspector));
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
	}
});

test("diagnostic pages can be reassembled without including private blocks or image payloads", () => {
	const body = 'some "output" 🪶'.repeat(PAGE / 4);
	const payload = {
		body,
		parts: [
			{ type: "thinking", thinking: "private" },
			{ type: "image", mimeType: "image/png", data: "binary" },
		],
		thinking: "medium",
		apiKey: "sensitive",
	};
	let joined = "";
	for (let offset = 0; ; ) {
		const page = evidence(payload, offset);
		assert.ok(page.length <= PAGE);
		const { fragment, nextOffset } = JSON.parse(page);
		assert.ok(fragment.length > 0 && fragment.isWellFormed());
		joined += fragment;
		if (nextOffset === null) break;
		assert.equal(nextOffset, joined.length);
		offset = nextOffset;
	}
	assert.deepEqual(JSON.parse(joined), {
		body,
		parts: [{ omitted: "thinking" }, { image: "image/png" }],
		thinking: "medium",
	});
});

test("long investigation: explicit failures across compaction and real Code Mode calls", async () => {
	const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "session-eval") }, ctx);
	try {
		const [model] = await realModels(server, [MODEL], ctx);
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
			const answer = await answered(server, inspector);
			if (process.env.SHOW) console.log(answer);
			assert.match(answer, /cobalt-729/i);
			assert.match(answer, /apricot-612/i);
			await addTo(server, source, [{ user: "Updated marker: kiwi-901" }]);
			const count = (await readChat(server, inspector)).length;
			await api.ask(
				{
					source,
					model: model!,
					request: "script-check",
					text: `Use Code Mode, not a direct tool call. Run this script exactly, then reply with just the new marker: const page=await tools.inspect_session({view:"trace",limit:1}); return page.result.newestFirst[0].messages[0].preview;`,
				},
				c,
			);
			const second = await answered(server, inspector);
			const results = (await readChat(server, inspector)).slice(count).filter((e) => e.kind === "pi.tool-result");
			if (process.env.SHOW)
				console.log(
					second,
					wordsOf(results).map((s) => s.slice(0, 260)),
				);
			assert.match(second, /kiwi-901/);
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
	}
});

// Live-model eval for Session Inspector's long cross-compaction investigation: scored over repeated trials (3 trials,
// requiring at least 2/3) because a real model occasionally answers without calling `inspect_session`.
// Root-cause cases with an LLM judge live in `evals/run.ts` (`scripts/eval-inspector`).
// Authorization, views, archive handling, Code Mode plumbing, and UI are covered deterministically in
// `inspect.e2e.test.ts` and `inspect.browser.test.ts`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import { answered, entriesOf, makeChat, ownerOf, plugins } from "../../../test-support/chats.ts";
import { MODEL, realModels } from "../../../test-support/real-models.ts";
import { ForkWorker } from "../../fork-chat/contract.ts";
import { Inspector } from "../inspect-contract.ts";

const TRIALS = 3;
const MIN_PASS = 2;

test(`eval: real model calls inspect_session across compaction and finds both failures (>= ${MIN_PASS}/${TRIALS} trials)`, async () => {
	const server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "session-eval") }, ctx);
	try {
		const [model] = await realModels(server, [MODEL], ctx);
		const owner = await ownerOf(server);
		const client = await server.client({ kind: "person", person: owner, name: "Owner" }, ctx);

		let passed = 0;
		const notes: string[] = [];
		for (let trial = 1; trial <= TRIALS; trial += 1) {
			const source = await makeChat(server, `Build ${trial}`, model!, [{ user: "Compile the report." }]);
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
				await (await root.get(ForkWorker, { session: source })).seedPage({ entries: fixture, idMap: [] }, root);
			}, ctx);

			const answer = await client.root(async (c) => {
				const inspector = await (await c.get(Inspector, {})).ask(
					{
						source,
						model: model!,
						request: `failure-summary-${trial}`,
						text: "Which tools failed, and what caused it?",
					},
					c,
				);
				return answered(server, inspector);
			}, ctx);

			const foundCobalt = /cobalt-729/i.test(answer);
			const foundApricot = /apricot-612/i.test(answer);
			if (foundCobalt && foundApricot) passed += 1;
			notes.push(`trial ${trial}: cobalt=${foundCobalt} apricot=${foundApricot}`);
		}

		assert.ok(
			passed >= MIN_PASS,
			`expected at least ${MIN_PASS}/${TRIALS} trials to find both failures, got ${passed}/${TRIALS} (${notes.join("; ")})`,
		);
	} finally {
		await server.close(ctx);
	}
});

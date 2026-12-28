import {
	allow,
	type Context,
	constant,
	deny,
	type FacetHost,
	invalid,
	method,
	obj,
	type PiRoamPrincipal,
	query,
	str,
	unknown,
	until,
} from "@earendil-works/pi-roam/v1";
import { chord, defineExtension, type Extension, section, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	defineTool,
	HarnessPlugins,
	HarnessSettings,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ArchivedStores } from "./archived-store.ts";
import { conversationOf, type Source, snapshot } from "./diagnostics.ts";
import { pager, toJson } from "./evidence.ts";
import { Diagnostics, InspectWorker, Query } from "./inspect-contract.ts";
import { instructions, toolDescription } from "./inspect-prompt.ts";
import { sessionEvalPlugin as plugin } from "./plugin.ts";

/** `q`'s result as JSON, whole, saying which conversation it is of and what the session was doing then. */
async function read(source: Source, q: Query, ctx: Context): Promise<string> {
	const state = source.live === undefined ? "archived" : source.live.open.active.value ? "running" : "idle";
	const result = await snapshot(source, q, ctx);
	return toJson({ conversation: conversationOf(source, q), view: q.view, state, result });
}

function readerOf(archives: ArchivedStores): Extension {
	const page = pager();
	const whole = async (q: Query, ctx: Context): Promise<string> => {
		const answer = await chord(async (c) => (await c.get(Diagnostics, {})).read(q, c), ctx);
		if ("json" in answer) return answer.json;
		return archives.read(answer.archived, (source) => read(source, q, ctx));
	};
	return defineExtension({
		name: plugin.id("reader"),
		tools: [
			defineTool({
				name: "inspect_session",
				direct: true,
				// Both paths go through the same source binding and permission checks.
				callers: ["model", "tools"],
				structuredOutputSchema: unknown(),
				replay: "safe",
				parameters: Query,
				description: toolDescription,
				execute: async ({ offset = 0, ...q }, api, ctx) => {
					const { text, value } = await page(q, offset, api.caller, () => whole(q, ctx));
					return { output: [{ type: "text", text }], structuredOutput: value };
				},
			}),
		],
		sections: [section("session_inspector", () => instructions)],
	});
}

// The marker belongs to this worker's own store. Only an inspector registers the diagnostic tool; the marker
// grants no authority. The server independently resolves the worker principal on every call.
const Markers = plugin.table("inspector-mode", { version: 1, columns: { mode: str() }, key: ["mode"] });
const Mode = plugin.local("mode", { version: 1, params: {}, members: { enable: method(obj({})) } });

export function serveInspectWorker(host: FacetHost<PiRoamPrincipal>) {
	host.serve(Mode, (_params, self) => {
		const markers = self.table(Markers);
		const enabled = self.query(markers, query(Markers), 1);
		const extensions = self.writable<readonly Extension[]>([]);
		const runtime = self.registry(WorkerRuntime);
		const archives = self.open(
			async () => new ArchivedStores(runtime.value),
			(stores) => stores.close(),
		);
		self.contribute(HarnessPlugins, extensions);
		const enable = () => {
			if (extensions.value.length) return;
			extensions.set([readerOf(archives.value)]);
		};
		self.onLive(async () => {
			if (enabled.value.length) enable();
		});
		return {
			enable: async (_args, ctx) => {
				await self.tx(async (tx) => {
					tx.put(markers, { mode: "inspect" });
				}, ctx);
				enable();
				return null;
			},
		};
	});
	host.serve(
		InspectWorker,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const session = self.registry(SessionSettings);
			const runtime = self.registry(WorkerRuntime);
			const runSettings = self.registry(HarnessSettings);
			const mode = self.get(Mode, {});
			return {
				prepare: (_args, ctx) => mode.enable({}, ctx),
				read: async (q, ctx) => {
					const open = (await until(harness, (v) => v !== undefined, ctx))!;
					await open.ready(ctx);
					const settings = session.value;
					if (!settings?.known || settings.ended || open.closing)
						throw invalid("args", "The source session is unavailable.");
					const { dir } = runtime.value;
					const live = { open, settings, runSettings: runSettings.value };
					return read({ durable: open.durable, dir, live }, q, ctx);
				},
			};
		},
		{ admit: (_params, principal) => constant(principal.kind === "server" ? allow({}) : deny("Server only")) },
	);
}

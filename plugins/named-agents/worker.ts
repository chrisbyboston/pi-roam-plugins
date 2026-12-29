import { arr, contribute, defineFacet, forbidden, obj, opt, str, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { CodingToolsKind } from "@earendil-works/pi-roam/v1/tools";
import { MachineProcesses } from "@earendil-works/pi-roam/v1/worker/environments";
import {
	defineTool,
	type HeldThing,
	HeldThings,
	SessionHarness,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { runAcp } from "./acp.ts";
import { SelectionKind } from "./contract.ts";
import { enabled } from "./delegates.ts";
import { readImages } from "./images.ts";
import { named } from "./plugin.ts";

export default defineFacet((host) => {
	contribute(host, named.id("worker"), (self) => {
		const starter = self.registry(MachineProcesses);
		const harness = self.registry(SessionHarness);
		const holding = self.registry(HeldThings);
		// Never resume a conversation supplied from a different chat or working folder.
		const workers = new Map<string, string>();
		const busy = new Set<string>();
		let active: string | undefined;
		thingHarness(self, SelectionKind, (things, { agent }) => {
			const pick = things.find((t) => t.depth === 0);
			active = pick?.thing;
			if (!pick) return {};
			const read = () =>
				active === pick.thing && pick.ref.state.value.kind === "live"
					? withTicks(pick.ref, "read")?.selection.value
					: undefined;
			const selected = read();
			if (!selected) return {};
			const available = enabled(selected);

			const role = [
				selected.profile.instructions,
				...available.flatMap(({ label, pinKey }) => {
					const pin = selected[pinKey];
					return pin ? [`${label} worker: ${pin.model} · ${pin.thinking} thinking.`] : [];
				}),
				...available.map(
					(d) =>
						`Use ${d.tool} to give ${d.label} a self-contained assignment. Pass its returned sessionId to the same tool to follow up. It cannot see this conversation. It runs with native permissions and may edit files. This plugin declines explicit approval requests.`,
				),
			].join("\n\n");
			const tools = available.map(({ key: flag, cli, label, tool, pinKey }) =>
				defineTool({
					name: tool,
					direct: true,
					scope: "main",
					description: `Run ${label} in this chat’s working folder. Specify scope and checks. It can edit files and run commands. Omit sessionId for a fresh worker, or pass one returned by this tool in this chat to continue. imagePaths may include up to four explicit PNG, JPEG or WebP paths on this machine (8 MiB total); include only images intended for this worker. Stop interrupts the call. Check stopReason, activity and evidence, not just the answer.`,
					parameters: obj({
						prompt: str({ min: 1, max: 50000 }),
						sessionId: opt(str({ min: 1, max: 512 })),
						imagePaths: opt(arr(str({ min: 1, max: 4096 }), { max: 4 })),
					}),
					structuredOutputSchema: obj({
						sessionId: str(),
						answer: str(),
						activity: arr(str()),
						stopReason: str(),
					}),
					execute: async ({ prompt, sessionId, imagePaths }, api, ctx) => {
						const key = conversationKey(api.conversationId);
						if (!read()?.[flag] || agent.main.value !== key) throw forbidden("Not available for this agent.");
						const env = api.env;
						const location = await harness.value?.location(key, ctx);
						if (!location || !env || location.folder !== env.cwd)
							throw new Error("Choose a working folder before delegating.");
						const tools = holding.value?.things.get(CodingToolsKind.name)?.at(-1) as
							| HeldThing<typeof CodingToolsKind>
							| undefined;
						const use = tools?.ref.state.value.kind === "live" ? withTicks(tools.ref, "use") : undefined;
						if (!use || use.disabled.value.some((tool) => tool !== "manage"))
							throw forbidden("Coding tools unavailable.");
						const origin = JSON.stringify([pick.thing, key, location.machine, env.cwd]);
						const workerKey = (id: string) => JSON.stringify([cli, id]);
						if (sessionId) {
							if (workers.get(workerKey(sessionId)) !== origin)
								throw new Error(
									"Worker unavailable here. Use a fresh assignment after moving folders or restarting Pi.",
								);
							if (busy.has(workerKey(sessionId))) throw new Error("This worker is already busy.");
							busy.add(workerKey(sessionId));
						}
						try {
							api.output(`Starting ${label}…\n`);
							const result = await runAcp({
								cli,
								pin: selected[pinKey],
								images: await readImages(env, imagePaths ?? [], ctx),
								start: (options) => starter.value.start(env, options, ctx),
								cwd: env.cwd,
								prompt,
								...(sessionId ? { sessionId } : {}),
								signal: ctx.abortSignal ?? new AbortController().signal,
								onProgress: (text) => api.output(`${text}\n`),
							});
							workers.set(workerKey(result.sessionId), origin);
							const value = {
								...result,
								answer:
									result.answer.length > 32000
										? `${result.answer.slice(0, 32000)}\n[truncated]`
										: result.answer,
							};
							return { output: [{ type: "text", text: JSON.stringify(value) }], structuredOutput: value };
						} finally {
							if (sessionId) busy.delete(workerKey(sessionId));
						}
					},
				}),
			);
			return {
				prompt: [
					{
						key: "named-agent",
						render: ({ conversationId }) =>
							conversationKey(conversationId) === agent.main.value && read() ? role : undefined,
					},
				],
				tools,
			};
		});
	});
});

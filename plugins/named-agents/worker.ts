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
import { runAgy } from "./acp.ts";
import { SelectionKind } from "./contract.ts";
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
			const useAgy = selected.antigravity;
			const role =
				selected.profile.instructions +
				(useAgy
					? "\n\nUse agy_delegate to give Antigravity a whole assignment. Pass the returned sessionId to follow up. It runs with its own native settings and can edit files. It cannot see this conversation. No actions are auto-approved by this plugin."
					: "");
			const delegate = defineTool({
				name: "agy_delegate",
				direct: true,
				scope: "main",
				description:
					"Run the real Antigravity agent in this chat’s working folder. Give a self-contained assignment with scope and checks. It can edit files and run commands under its own settings. Waits for the result. Omit sessionId for a fresh worker, or pass a sessionId returned here to continue that worker. Stop interrupts the running call. Check stopReason, activity and evidence, not just the answer.",
				parameters: obj({ prompt: str({ min: 1, max: 50000 }), sessionId: opt(str({ min: 1, max: 512 })) }),
				structuredOutputSchema: obj({ sessionId: str(), answer: str(), activity: arr(str()), stopReason: str() }),
				execute: async ({ prompt, sessionId }, api, ctx) => {
					const key = conversationKey(api.conversationId);
					if (!read()?.antigravity || agent.main.value !== key) throw forbidden("Not available for this agent.");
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
					if (sessionId) {
						if (workers.get(sessionId) !== origin)
							throw new Error(
								"Worker unavailable here. Use a fresh assignment after moving folders or restarting Pi.",
							);
						if (busy.has(sessionId)) throw new Error("This worker is already busy.");
						busy.add(sessionId);
					}
					try {
						api.output("Starting Antigravity…\n");
						const result = await runAgy({
							start: (options) => starter.value.start(env, options, ctx),
							cwd: env.cwd,
							prompt,
							...(sessionId ? { sessionId } : {}),
							signal: ctx.abortSignal ?? new AbortController().signal,
							onProgress: (text) => api.output(`${text}\n`),
						});
						workers.set(result.sessionId, origin);
						const value = {
							...result,
							answer:
								result.answer.length > 32000 ? `${result.answer.slice(0, 32000)}\n[truncated]` : result.answer,
						};
						return { output: [{ type: "text", text: JSON.stringify(value) }], structuredOutput: value };
					} finally {
						if (sessionId) busy.delete(sessionId);
					}
				},
			});
			return {
				prompt: [
					{
						key: "named-agent",
						render: ({ conversationId }) =>
							conversationKey(conversationId) === agent.main.value && read() ? role : undefined,
					},
				],
				tools: useAgy ? [delegate] : [],
			};
		});
	});
});

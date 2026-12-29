import type { MachineProcess, MachineProcessOptions } from "@earendil-works/pi-roam/v1/worker/environments";
import type { WorkerPin } from "./contract.ts";
import { type Delegate, museModels } from "./delegates.ts";

type Input = {
	cli: Delegate["cli"];
	pin?: WorkerPin;
	images?: readonly ImageBlock[];
	start: (options: MachineProcessOptions) => Promise<MachineProcess>;
	cwd: string;
	prompt: string;
	signal: AbortSignal;
	sessionId?: string;
	onProgress?: (text: string) => void;
	onUsage?: (usage: Record<string, unknown>) => Promise<void>;
	onUsageTask?: (task: Promise<void>) => void;
	reportStart?: Input["start"];
};

export type ImageBlock = { type: "image"; data: string; mimeType: string };
type Turn = { sessionId: string; answer: string; stopReason: string; activity: string[] };
type Packet = Record<string, unknown>;

function object(value: unknown): Packet {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Packet) : {};
}

function summary(value: unknown): string {
	return typeof value === "string" ? value.slice(0, 180).replace(/\s+/g, " ").trim() : "";
}

// One process, one outstanding client request at a time. Server request IDs are independent.
export async function runAcp(input: Input): Promise<Turn> {
	const { signal, cwd, prompt, cli } = input;
	signal.throwIfAborted();
	const turn = Promise.withResolvers<Turn>();
	const decoder = new TextDecoder("utf-8", { fatal: true });
	const activity: string[] = [];
	const titles = new Map<string, string>();
	let process: MachineProcess | undefined;
	let done = false;
	let bytes = 0;
	let partial = "";
	let requestId = 0;
	let pending = "";
	const pin = input.pin;
	let configuring: "model" | "thought_level" | undefined;
	let sessionId = input.sessionId;
	let answer = "";

	function fail(error: unknown) {
		if (done) return;
		done = true;
		turn.reject(error);
	}

	function send(packet: Packet) {
		if (!process) throw new Error(`${cli} sent an unexpected message before initialization`);
		process.write(`${JSON.stringify({ jsonrpc: "2.0", ...packet })}\n`);
	}

	function call(method: string, params: Packet) {
		pending = method;
		send({ id: ++requestId, method, params });
	}

	function progress(text: string) {
		activity.push(text);
		if (activity.length > 100) {
			// Keep denials visible even when a long tool run follows.
			const index = activity.findIndex((line) => !line.startsWith("Permission denied:"));
			activity.splice(Math.max(0, index), 1);
		}
		input.onProgress?.(text);
	}

	function sessionUpdate(update: Packet) {
		if (update.sessionUpdate === "agent_message_chunk") {
			const content = object(update.content);
			if (content.type !== "text" || typeof content.text !== "string") return;
			answer += content.text;
			if (answer.length > 1_000_000) throw new Error(`${cli} answer too large`);
		} else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
			const id = summary(update.toolCallId);
			const title = summary(update.title) || titles.get(id) || summary(update.kind) || "Tool";
			if (id && titles.size < 100) titles.set(id, title);
			const status = summary(update.status);
			if (status === "completed" || status === "failed") titles.delete(id);
			if (status || update.sessionUpdate === "tool_call") progress(`${title}: ${status || "started"}`);
		}
	}

	// AGY replaces the available thought levels when the model changes. Read back each
	// setting on new and resumed sessions before sending any of the assignment.
	function configureOrPrompt(result: Packet) {
		if (pin) {
			const options = Array.isArray(result.configOptions) ? result.configOptions.map(object) : [];
			const model = options.find((o) => o.id === "model");
			const level = options.find((o) => o.id === "thought_level");
			// Muse uses a process-local effort override. Most models expose no ACP
			// effort selector. Only claim confirmation when the server supplies it.
			if (cli === "muse") {
				if (model?.currentValue !== pin.model) throw new Error(`Muse did not confirm model ${pin.model}`);
				if (level && level.currentValue !== pin.thinking)
					throw new Error(`Muse did not confirm thinking ${pin.thinking}`);
				progress(`Muse: ${pin.model} · ${pin.thinking} ${level ? "confirmed" : "requested (CLI)"}`);
			} else {
				const set = (id: "model" | "thought_level", option: Packet | undefined, value: string) => {
					if (!Array.isArray(option?.options) || !option.options.some((o) => object(o).value === value))
						throw new Error(`agy: ${id} ${value} unavailable for ${pin.model} on this machine`);
					configuring = id;
					call("session/set_config_option", { sessionId, configId: id, value });
				};
				if (!configuring && model?.currentValue !== pin.model) return set("model", model, pin.model);
				if (model?.currentValue !== pin.model) throw new Error(`agy did not confirm model ${pin.model}`);
				if (configuring !== "thought_level" && level?.currentValue !== pin.thinking)
					return set("thought_level", level, pin.thinking);
				if (level?.currentValue !== pin.thinking) throw new Error(`agy did not confirm thinking ${pin.thinking}`);
				progress(`AGY: ${pin.model} · ${pin.thinking}`);
			}
		}
		call("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }, ...(input.images ?? [])] });
	}

	function receive(packet: Packet) {
		const { method, id } = packet;
		if (packet.jsonrpc !== "2.0") throw new Error(`Invalid ${cli} ACP message`);
		if (typeof method === "string") {
			const params = object(packet.params);
			if (method === "session/request_permission") {
				// Cancel rather than select an option: even a remembered rejection changes native permissions.
				if (id !== undefined) send({ id, result: { outcome: { outcome: "cancelled" } } });
				progress(`Permission denied: ${summary(object(params.toolCall).title) || "tool request"}`);
			} else if (id !== undefined) {
				send({ id, error: { code: -32601, message: "Method not supported" } });
			} else if (method === "session/update" && pending === "session/prompt" && params.sessionId === sessionId) {
				sessionUpdate(object(params.update));
			}
			return;
		}

		if (id !== requestId || !pending) throw new Error(`Unexpected ${cli} response ID`);
		if (packet.error) throw new Error(`${cli}: ${summary(object(packet.error).message) || "ACP request failed"}`);
		const result = object(packet.result);
		if (pending === "initialize") {
			if (input.images?.length && object(object(result.agentCapabilities).promptCapabilities).image !== true)
				throw new Error(`${cli} does not support images`);
			if (result.protocolVersion !== 1) throw new Error(`Unsupported ${cli} ACP version`);
			const options = { cwd, mcpServers: [] };
			if (sessionId === undefined) call("session/new", options);
			else call("session/resume", { ...options, sessionId });
		} else if (pending === "session/new" || pending === "session/resume") {
			if (sessionId === undefined && typeof result.sessionId === "string") sessionId = result.sessionId;
			if (
				!sessionId ||
				sessionId.length > 512 ||
				(result.sessionId !== undefined && result.sessionId !== sessionId)
			) {
				throw new Error(`Invalid ${cli} session ID`);
			}
			configureOrPrompt(result);
		} else if (pending === "session/set_config_option") {
			configureOrPrompt(result);
		} else {
			const stopReason = summary(result.stopReason);
			if (!stopReason || !sessionId) throw new Error(`Missing ${cli} stop reason`);
			done = true;
			turn.resolve({ sessionId, answer, stopReason, activity });
		}
	}

	function onStdout(chunk: Uint8Array) {
		if (done) return;
		try {
			bytes += chunk.byteLength;
			if (bytes > 8 * 1024 * 1024) throw new Error(`${cli} output too large`);
			const lines = decoder.decode(chunk, { stream: true }).split("\n");
			lines[0] = partial + lines[0];
			partial = lines.pop() ?? "";
			for (const line of lines) {
				if (done) break;
				if (line.trim()) receive(object(JSON.parse(line)));
			}
		} catch (error) {
			fail(error instanceof SyntaxError ? new Error(`Invalid ${cli} ACP JSON`) : error);
		}
	}

	const abort = () => fail(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	const timeout = setTimeout(() => fail(new Error(`${cli} timed out after 10 minutes`)), 600_000);
	try {
		(cli === "muse" ? startMuse(input, onStdout) : input.start({ argv: ["agy", "acp"], onStdout }))
			.then((child) => {
				child.exited.then((code) => fail(new Error(`${cli} exited early (${code})`)), fail);
				// Machine start can complete after an abort or timeout.
				if (done) return child.close();
				process = child;
				call("initialize", { protocolVersion: 1, clientCapabilities: {} });
			})
			.catch(fail);
		const result = await turn.promise;
		// The answer and ACP cleanup never wait for optional usage reporting.
		process?.close();
		process = undefined;
		if (cli === "muse" && input.onUsage) {
			const reporting = (async () => {
				// ACP drops usage/changed. Its successful turn makes Meta issue a fresh
				// observation, which the official CLI can read without another model call.
				const usage = await readMuseUsage({ ...input, signal: new AbortController().signal }).catch(
					() => undefined,
				);
				if (usage) await input.onUsage?.(usage);
			})();
			input.onUsageTask?.(reporting);
			void reporting.catch(() => {});
		}
		return result;
	} finally {
		clearTimeout(timeout);
		signal.removeEventListener("abort", abort);
		process?.close();
	}
}

// On machines without Palm's wrapper, also refuse an inherited or saved pay-as-you-go key.
async function readMuseUsage(input: Input, preflight = false): Promise<Record<string, unknown> | undefined> {
	const env = { META_API_KEY: "" };
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let raw = "";
	let overflow = false;
	const stopped = Promise.withResolvers<never>();
	const stop = () => stopped.reject(new Error("Muse subscription check interrupted"));
	const timeout = setTimeout(stop, 30000);
	input.signal.addEventListener("abort", stop, { once: true });
	let check: MachineProcess | undefined;
	let finished = false;
	try {
		const starting = (preflight ? input.start : (input.reportStart ?? input.start))
			.call(null, {
				argv: ["muse", "usage", "--json"],
				env,
				onStdout(chunk) {
					if (overflow) return;
					if (chunk.byteLength > 65536 || raw.length > 65536) {
						overflow = true;
						stop();
						return;
					}
					try {
						raw += decoder.decode(chunk, { stream: true });
					} catch {
						overflow = true;
						stop();
					}
				},
			})
			.then((child) => {
				// A remote machine may finish starting after the check has already timed out.
				child.exited.catch(() => {});
				if (finished) child.close();
				else check = child;
				return child;
			});
		const child = await Promise.race([starting, stopped.promise]);
		child.closeStdin();
		const code = await Promise.race([child.exited, stopped.promise]);
		const status = object(JSON.parse(raw + decoder.decode()));
		const emptyWindow = !preflight && status.reason === "server_sent_no_usage" && status.allowance === null;
		if (
			overflow ||
			raw.length > 65536 ||
			code !== 0 ||
			(!emptyWindow && (status.reason || !Object.keys(object(status.allowance)).length))
		)
			throw new Error();
		return status;
	} catch {
		input.signal.throwIfAborted();
		throw new Error(
			"Could not verify a Muse subscription. Run `muse usage --json` on the working machine. If signed out, run `muse login`. If usage or acp is unavailable, install or upgrade Muse Code (tested with 1.5.5). No API fallback.",
		);
	} finally {
		finished = true;
		clearTimeout(timeout);
		input.signal.removeEventListener("abort", stop);
		check?.close();
	}
	input.signal.throwIfAborted();
}

async function startMuse(input: Input, onStdout: MachineProcessOptions["onStdout"]) {
	await readMuseUsage(input, true);
	const argv = ["muse", "acp", "--provider", "meta"];
	const { pin } = input;
	if (pin) {
		if (
			!museModels.some(([model, , levels]) => model === pin.model && levels.some((level) => level === pin.thinking))
		)
			throw new Error("Unsupported Muse model or thinking level");
		argv.push("--model", pin.model, "-c", `reasoning_effort=${JSON.stringify(pin.thinking)}`);
	}
	return input.start({ argv, env: { META_API_KEY: "" }, onStdout });
}
